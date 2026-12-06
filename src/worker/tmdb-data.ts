import {
  getTmdbMetadataContractId,
  tmdbMovieDetailSchema,
} from "../shared/tmdb-metadata-contract";
import { TMDB_REFRESH_ATTRIBUTION } from "./attribution";
import type { D1ProcessingUsage } from "./d1-usage";
import { recordD1BatchUsage, recordD1Usage } from "./d1-usage";
import type { AppEnv } from "./env";
import type { TmdbMovieCacheLookup, TmdbMovieResult } from "./tmdb";
import {
  fetchTmdbMovie,
  getTmdbMovieCacheKey,
  readTmdbMovieCacheBatch,
  tmdbMovieCachePersistenceStatements,
  TmdbServiceError,
} from "./tmdb";

const REFRESH_AFTER_MS = 150 * 24 * 60 * 60 * 1000;
const EXPIRES_AFTER_MS = 175 * 24 * 60 * 60 * 1000;
export const DEFAULT_TMDB_REFRESH_BATCH_SIZE = 25;
const TMDB_FETCH_CONCURRENCY = 6;
// Each cleanup candidate consumes one of D1's 100 bound parameters per statement.
const MAX_CLEANUP_IDS_PER_STATEMENT = 100;

const addMilliseconds = (timestamp: string, milliseconds: number) =>
  new Date(new Date(timestamp).getTime() + milliseconds).toISOString();

const currentSnapshotCondition = `EXISTS (
  SELECT 1 FROM movie_tmdb_data
  WHERE movie_id = ? AND tmdb_id = ? AND snapshot_revision IS ?
)`;

const uniqueIdBatches = (ids: number[]) => {
  const unique = [...new Set(ids)];
  const batches: number[][] = [];
  for (
    let offset = 0;
    offset < unique.length;
    offset += MAX_CLEANUP_IDS_PER_STATEMENT
  ) {
    batches.push(unique.slice(offset, offset + MAX_CLEANUP_IDS_PER_STATEMENT));
  }
  return batches;
};

export const tmdbCandidateOrphanCleanupStatements = (
  env: AppEnv["Bindings"],
  candidates: { collectionIds: number[]; personIds: number[] },
) => {
  const statements: D1PreparedStatement[] = [];
  for (const personIds of uniqueIdBatches(candidates.personIds)) {
    statements.push(
      env.DB.prepare(
        `DELETE FROM tmdb_people
         WHERE tmdb_id IN (${personIds.map(() => "?").join(", ")})
           AND NOT EXISTS (
             SELECT 1 FROM movie_credits
             WHERE movie_credits.tmdb_person_id = tmdb_people.tmdb_id
           )`,
      ).bind(...personIds),
    );
  }
  for (const collectionIds of uniqueIdBatches(candidates.collectionIds)) {
    statements.push(
      env.DB.prepare(
        `DELETE FROM tmdb_collections
         WHERE tmdb_id IN (${collectionIds.map(() => "?").join(", ")})
           AND NOT EXISTS (
             SELECT 1 FROM movie_tmdb_data
             WHERE movie_tmdb_data.tmdb_collection_id = tmdb_collections.tmdb_id
           )`,
      ).bind(...collectionIds),
    );
  }
  return statements;
};

export const purgeExpiredTmdbData = async (
  env: AppEnv["Bindings"],
  timestamp = new Date().toISOString(),
) => {
  const expired = await env.DB.prepare(
    `SELECT movie_id, tmdb_collection_id
     FROM movie_tmdb_data
     WHERE expires_at IS NOT NULL
       AND expires_at <= ?
       AND expired_at IS NULL
     ORDER BY expires_at, movie_id
     LIMIT (
       SELECT batch_size FROM tmdb_refresh_schedule WHERE id = 1
     )`,
  )
    .bind(timestamp)
    .all<{ movie_id: string; tmdb_collection_id: number | null }>();
  const movieIds = expired.results.map((row) => row.movie_id);
  if (movieIds.length === 0) {
    return 0;
  }

  const creditSnapshots = await getTmdbCreditSnapshots(env, movieIds);
  const orphanCandidates = {
    collectionIds: expired.results.flatMap((row) =>
      row.tmdb_collection_id === null ? [] : [row.tmdb_collection_id],
    ),
    personIds: movieIds.flatMap((movieId) =>
      (creditSnapshots.get(movieId) ?? []).map((credit) => credit.personId),
    ),
  };
  const placeholders = movieIds.map(() => "?").join(", ");
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE movie_tmdb_data SET
         title = NULL,
         release_date = NULL,
         poster_path = NULL,
         runtime_minutes = NULL,
         tmdb_collection_id = NULL,
         snapshot_revision = ?,
         expired_at = ?,
         updated_at = ?,
         updated_by = ?
       WHERE movie_id IN (${placeholders})
         AND expires_at IS NOT NULL
         AND expires_at <= ?
         AND expired_at IS NULL`,
    ).bind(
      crypto.randomUUID(),
      timestamp,
      timestamp,
      TMDB_REFRESH_ATTRIBUTION,
      ...movieIds,
      timestamp,
    ),
    env.DB.prepare(
      `DELETE FROM movie_credits
       WHERE movie_id IN (${placeholders})
         AND EXISTS (
           SELECT 1 FROM movie_tmdb_data
           WHERE movie_tmdb_data.movie_id = movie_credits.movie_id
             AND movie_tmdb_data.expired_at = ?
         )`,
    ).bind(...movieIds, timestamp),
    ...tmdbCandidateOrphanCleanupStatements(env, orphanCandidates),
  ]);
  return movieIds.length;
};

export interface TmdbCreditSnapshot {
  creditType: "cast" | "director";
  personId: number;
  position: number;
}

interface TmdbStoredSnapshot {
  collectionId: number | null;
  posterPath: string | null;
  releaseDate: string | null;
  runtimeMinutes: number | null;
  title: string | null;
  tmdbId: number;
}

interface TmdbRefreshSnapshot {
  movieId: string;
  revision: string | null;
  tmdbId: number;
}

interface TmdbSharedObservation {
  fetchedAt: string;
  name: string;
  snapshot?: TmdbRefreshSnapshot;
}

const sharedEntityStatement = (
  env: AppEnv["Bindings"],
  table: "tmdb_collections" | "tmdb_people",
  tmdbId: number,
  observations: TmdbSharedObservation[],
) => {
  const newest = observations.reduce((left, right) =>
    right.fetchedAt > left.fetchedAt ? right : left,
  );
  const conditional = newest.snapshot !== undefined;
  // One JSON binding keeps shared observations within D1's parameter limit
  // while selecting the newest still-current source in the persistence batch.
  const source = conditional
    ? `SELECT ?, json_extract(candidate.value, '$.name'),
                json_extract(candidate.value, '$.fetchedAt')
       FROM json_each(?) AS candidate
       JOIN movie_tmdb_data AS linked
         ON linked.movie_id = json_extract(candidate.value, '$.snapshot.movieId')
        AND linked.tmdb_id = json_extract(candidate.value, '$.snapshot.tmdbId')
        AND linked.snapshot_revision IS json_extract(candidate.value, '$.snapshot.revision')
       WHERE json_extract(candidate.value, '$.fetchedAt') >= COALESCE(linked.fetched_at, '')
       ORDER BY json_extract(candidate.value, '$.fetchedAt') DESC
       LIMIT 1`
    : "VALUES (?, ?, ?)";
  return env.DB.prepare(
    `INSERT INTO ${table} (tmdb_id, name, fetched_at)
     ${source}
     ON CONFLICT(tmdb_id) DO UPDATE SET
       name = excluded.name,
       fetched_at = excluded.fetched_at
     WHERE excluded.fetched_at > ${table}.fetched_at`,
  ).bind(
    ...(conditional
      ? [tmdbId, JSON.stringify(observations)]
      : [tmdbId, newest.name, newest.fetchedAt]),
  );
};

const tmdbSnapshotMatches = (
  snapshot: TmdbStoredSnapshot,
  result: TmdbMovieResult,
) =>
  snapshot.tmdbId === result.data.id &&
  snapshot.title === result.data.title &&
  snapshot.releaseDate === result.data.releaseDate &&
  snapshot.posterPath === result.data.posterPath &&
  snapshot.runtimeMinutes === result.data.runtimeMinutes &&
  snapshot.collectionId === (result.data.collection?.id ?? null);

export const tmdbSharedEntityStatements = (
  env: AppEnv["Bindings"],
  results: TmdbMovieResult[],
  refreshSnapshots?: Map<number, TmdbRefreshSnapshot>,
) => {
  const collections = new Map<number, TmdbSharedObservation[]>();
  const people = new Map<number, TmdbSharedObservation[]>();
  for (const result of results) {
    const data = tmdbMovieDetailSchema.parse(result.data);
    const snapshot = refreshSnapshots?.get(data.id);
    if (refreshSnapshots && !snapshot) {
      throw new Error("TMDB refresh snapshot is missing");
    }
    if (data.collection) {
      const observations = collections.get(data.collection.id) ?? [];
      observations.push({
        fetchedAt: result.fetchedAt,
        name: data.collection.name,
        snapshot,
      });
      collections.set(data.collection.id, observations);
    }
    for (const person of [...data.cast, ...data.directors]) {
      const observations = people.get(person.id) ?? [];
      observations.push({
        fetchedAt: result.fetchedAt,
        name: person.name,
        snapshot,
      });
      people.set(person.id, observations);
    }
  }

  return [
    ...[...collections.entries()].map(([tmdbId, observations]) =>
      sharedEntityStatement(env, "tmdb_collections", tmdbId, observations),
    ),
    ...[...people.entries()].map(([tmdbId, observations]) =>
      sharedEntityStatement(env, "tmdb_people", tmdbId, observations),
    ),
  ];
};

export const getTmdbCreditSnapshots = async (
  env: AppEnv["Bindings"],
  movieIds: string[],
  usage?: D1ProcessingUsage,
) => {
  const snapshots = new Map<string, TmdbCreditSnapshot[]>(
    movieIds.map((movieId) => [movieId, []]),
  );
  if (movieIds.length === 0) {
    return snapshots;
  }
  const rows = await env.DB.prepare(
    `SELECT movie_id, tmdb_person_id, credit_type, position
     FROM movie_credits
     WHERE movie_id IN (${movieIds.map(() => "?").join(", ")})
     ORDER BY movie_id, credit_type, position`,
  )
    .bind(...movieIds)
    .all<{
      credit_type: "cast" | "director";
      movie_id: string;
      position: number;
      tmdb_person_id: number;
    }>();
  recordD1Usage(usage, rows);
  for (const row of rows.results) {
    snapshots.get(row.movie_id)?.push({
      creditType: row.credit_type,
      personId: row.tmdb_person_id,
      position: row.position,
    });
  }
  return snapshots;
};

const creditSnapshotKey = (credit: TmdbCreditSnapshot) =>
  `${credit.creditType}:${credit.position}:${credit.personId}`;

export const replaceTmdbDataStatements = async (
  env: AppEnv["Bindings"],
  movieId: string,
  result: TmdbMovieResult | null,
  options: {
    attributedBy?: string;
    attemptedAt?: string;
    existingCollectionId?: number | null;
    existingCredits?: TmdbCreditSnapshot[];
    existingSnapshot?: TmdbStoredSnapshot;
    expectedRevision?: string | null;
    includeOrphanCleanup?: boolean;
    includeSharedEntities?: boolean;
    updatedAt?: string;
  } = {},
) => {
  const includeOrphanCleanup = options.includeOrphanCleanup ?? true;
  const includeSharedEntities = options.includeSharedEntities ?? true;
  const existingCredits =
    options.existingCredits ??
    (result !== null || includeOrphanCleanup
      ? ((await getTmdbCreditSnapshots(env, [movieId])).get(movieId) ?? [])
      : []);
  const existingCollectionId = !includeOrphanCleanup
    ? null
    : options.existingSnapshot
      ? options.existingSnapshot.collectionId
      : options.existingCollectionId !== undefined
        ? options.existingCollectionId
        : ((
            await env.DB.prepare(
              `SELECT tmdb_collection_id
               FROM movie_tmdb_data
               WHERE movie_id = ?`,
            )
              .bind(movieId)
              .first<{ tmdb_collection_id: number | null }>()
          )?.tmdb_collection_id ?? null);
  const orphanCandidates = {
    collectionIds: existingCollectionId === null ? [] : [existingCollectionId],
    personIds: existingCredits.map((credit) => credit.personId),
  };
  if (!result) {
    return [
      env.DB.prepare("DELETE FROM movie_credits WHERE movie_id = ?").bind(
        movieId,
      ),
      env.DB.prepare("DELETE FROM movie_tmdb_data WHERE movie_id = ?").bind(
        movieId,
      ),
      ...(includeOrphanCleanup
        ? tmdbCandidateOrphanCleanupStatements(env, orphanCandidates)
        : []),
    ];
  }

  const data = tmdbMovieDetailSchema.parse(result.data);
  const snapshotRevision = crypto.randomUUID();
  const { expectedRevision } = options;
  const refreshOnly = expectedRevision !== undefined;
  const { fetchedAt } = result;
  const updatedAt = options.updatedAt ?? options.attemptedAt ?? fetchedAt;
  const attributionKey = options.attributedBy ?? TMDB_REFRESH_ATTRIBUTION;
  const contractId = await getTmdbMetadataContractId();
  const refreshAfter = addMilliseconds(fetchedAt, REFRESH_AFTER_MS);
  const expiresAt = addMilliseconds(fetchedAt, EXPIRES_AFTER_MS);
  const desiredCredits: TmdbCreditSnapshot[] = [
    ...data.cast.map((person, index) => ({
      creditType: "cast" as const,
      personId: person.id,
      position: index + 1,
    })),
    ...data.directors.map((person, index) => ({
      creditType: "director" as const,
      personId: person.id,
      position: index + 1,
    })),
  ];
  const existingCreditKeys = new Set(existingCredits.map(creditSnapshotKey));
  const desiredCreditKeys = new Set(desiredCredits.map(creditSnapshotKey));
  const preservedCredits = existingCredits.filter((credit) =>
    desiredCreditKeys.has(creditSnapshotKey(credit)),
  );
  const creditsToInsert = desiredCredits.filter(
    (credit) => !existingCreditKeys.has(creditSnapshotKey(credit)),
  );
  const creditsNeedDelete = existingCredits.some(
    (credit) => !desiredCreditKeys.has(creditSnapshotKey(credit)),
  );
  const statements: D1PreparedStatement[] = [];

  if (includeSharedEntities) {
    statements.push(...tmdbSharedEntityStatements(env, [result]));
  }

  const metadataStatement =
    options.existingSnapshot &&
    tmdbSnapshotMatches(options.existingSnapshot, result)
      ? env.DB.prepare(
          `UPDATE movie_tmdb_data SET
             fetched_at = ?,
             refresh_after = ?,
             expires_at = ?,
             contract_id = ?,
             last_refresh_attempt_at = ?,
             last_refresh_status = 'succeeded',
             last_refresh_error = NULL,
             expired_at = NULL,
             snapshot_revision = ?,
             updated_at = ?,
             updated_by = ?
           WHERE movie_id = ?
             AND tmdb_id = ?
             ${refreshOnly ? "AND snapshot_revision IS ?" : ""}
             AND ? >= COALESCE(fetched_at, '')`,
        ).bind(
          fetchedAt,
          refreshAfter,
          expiresAt,
          contractId,
          options.attemptedAt ?? fetchedAt,
          snapshotRevision,
          updatedAt,
          attributionKey,
          movieId,
          data.id,
          ...(refreshOnly ? [expectedRevision] : []),
          fetchedAt,
        )
      : env.DB.prepare(
          `INSERT INTO movie_tmdb_data
         (movie_id, tmdb_id, title, release_date, poster_path, runtime_minutes,
          tmdb_collection_id, fetched_at, refresh_after, expires_at, contract_id,
          last_refresh_attempt_at, last_refresh_status, last_refresh_error,
          updated_at, updated_by, snapshot_revision)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'succeeded', NULL, ?, ?, ?
         WHERE ${refreshOnly ? currentSnapshotCondition : "1"}
         ON CONFLICT(movie_id) DO UPDATE SET
           tmdb_id = excluded.tmdb_id,
           title = excluded.title,
           release_date = excluded.release_date,
           poster_path = excluded.poster_path,
           runtime_minutes = excluded.runtime_minutes,
           tmdb_collection_id = excluded.tmdb_collection_id,
           fetched_at = excluded.fetched_at,
           refresh_after = excluded.refresh_after,
           expires_at = excluded.expires_at,
           contract_id = excluded.contract_id,
           last_refresh_attempt_at = excluded.last_refresh_attempt_at,
           last_refresh_status = excluded.last_refresh_status,
           last_refresh_error = excluded.last_refresh_error,
           expired_at = NULL,
           snapshot_revision = excluded.snapshot_revision,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by
         WHERE ${refreshOnly ? "" : "movie_tmdb_data.tmdb_id <> excluded.tmdb_id OR"}
           excluded.fetched_at >= COALESCE(movie_tmdb_data.fetched_at, '')`,
        ).bind(
          movieId,
          data.id,
          data.title,
          data.releaseDate,
          data.posterPath,
          data.runtimeMinutes,
          data.collection?.id ?? null,
          fetchedAt,
          refreshAfter,
          expiresAt,
          contractId,
          options.attemptedAt ?? fetchedAt,
          updatedAt,
          attributionKey,
          snapshotRevision,
          ...(refreshOnly ? [movieId, data.id, expectedRevision] : []),
        );
  statements.push(metadataStatement);

  if (creditsNeedDelete) {
    const preserveCondition = preservedCredits
      .map(() => "(credit_type = ? AND tmdb_person_id = ? AND position = ?)")
      .join(" OR ");
    statements.push(
      env.DB.prepare(
        `DELETE FROM movie_credits
         WHERE movie_id = ? AND ${currentSnapshotCondition}
         ${preserveCondition ? `AND NOT (${preserveCondition})` : ""}`,
      ).bind(
        movieId,
        movieId,
        data.id,
        snapshotRevision,
        ...preservedCredits.flatMap((credit) => [
          credit.creditType,
          credit.personId,
          credit.position,
        ]),
      ),
    );
  }

  for (const credit of creditsToInsert) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO movie_credits
         (movie_id, tmdb_person_id, credit_type, position)
         SELECT ?, ?, ?, ? WHERE ${currentSnapshotCondition}`,
      ).bind(
        movieId,
        credit.personId,
        credit.creditType,
        credit.position,
        movieId,
        data.id,
        snapshotRevision,
      ),
    );
  }
  if (includeOrphanCleanup) {
    statements.push(
      ...tmdbCandidateOrphanCleanupStatements(env, orphanCandidates),
    );
  }
  return statements;
};

export interface TmdbRefreshReport {
  attempted: number;
  failed: number;
  haltedReason?: string;
  refreshed: number;
  rateLimited: boolean;
  skipped?: number;
}

type TmdbFetchOutcome =
  | { lookup: TmdbMovieCacheLookup; result: TmdbMovieResult }
  | { error: TmdbServiceError; lookup: TmdbMovieCacheLookup };

const refreshErrorMessage = (error: TmdbServiceError) => {
  const upstreamStatus = error.upstreamStatus
    ? ` (HTTP ${error.upstreamStatus})`
    : "";
  switch (error.kind) {
    case "authentication":
      return `TMDB credentials were rejected${upstreamStatus}`;
    case "configuration":
      return "TMDB is not configured";
    case "invalid_response":
      return "TMDB returned an invalid response";
    case "network":
      return "TMDB could not be reached";
    case "not_found":
      return `TMDB title was not found${upstreamStatus}`;
    case "provider_rejected":
      return `TMDB rejected the refresh request${upstreamStatus}`;
    case "provider_unavailable":
      return `TMDB is temporarily unavailable${upstreamStatus}`;
    case "rate_limited":
      return "TMDB rate limited the refresh";
  }
};

export const countDueTmdbData = async (
  env: AppEnv["Bindings"],
  timestamp = new Date().toISOString(),
  usage?: D1ProcessingUsage,
) => {
  const contractId = await getTmdbMetadataContractId();
  const result = await env.DB.prepare(
    `SELECT COUNT(*) AS count
     FROM movie_tmdb_data
     WHERE contract_id IS NULL
        OR contract_id < ?
        OR contract_id > ?
        OR (contract_id = ? AND refresh_after <= ?)`,
  )
    .bind(contractId, contractId, contractId, timestamp)
    .all<{ count: number }>();
  recordD1Usage(usage, result);
  return result.results[0]?.count ?? 0;
};

export const refreshDueTmdbData = async (
  env: AppEnv["Bindings"],
  timestamp = new Date().toISOString(),
  batchSize = DEFAULT_TMDB_REFRESH_BATCH_SIZE,
  usage?: D1ProcessingUsage,
): Promise<TmdbRefreshReport> => {
  const contractId = await getTmdbMetadataContractId();
  const due = await env.DB.prepare(
    `SELECT movie_id, tmdb_id, title, release_date, poster_path,
            runtime_minutes, tmdb_collection_id, snapshot_revision
     FROM movie_tmdb_data
     WHERE refresh_after <= ? OR contract_id IS NULL OR contract_id <> ?
     ORDER BY refresh_after, movie_id
     LIMIT ?`,
  )
    .bind(timestamp, contractId, batchSize)
    .all<{
      movie_id: string;
      poster_path: string | null;
      release_date: string | null;
      runtime_minutes: number | null;
      snapshot_revision: string | null;
      tmdb_collection_id: number | null;
      tmdb_id: number;
      title: string | null;
    }>();
  recordD1Usage(usage, due);
  const report: TmdbRefreshReport = {
    attempted: 0,
    failed: 0,
    refreshed: 0,
    rateLimited: false,
  };

  const tmdbIds = [...new Set(due.results.map((row) => row.tmdb_id))];
  const lookups: TmdbMovieCacheLookup[] = await Promise.all(
    tmdbIds.map(async (tmdbId) => ({
      cacheKey: await getTmdbMovieCacheKey(contractId, tmdbId),
      tmdbId,
    })),
  );
  const cached = await readTmdbMovieCacheBatch(env, lookups, timestamp, usage);
  const creditSnapshots = await getTmdbCreditSnapshots(
    env,
    due.results.map((row) => row.movie_id),
    usage,
  );

  const fetched = new Map<number, TmdbMovieResult>();
  const failures = new Map<number, TmdbServiceError>();
  const sharedFailureIds = new Set<number>();
  const misses = lookups.filter((lookup) => !cached.results.has(lookup.tmdbId));
  for (
    let offset = 0;
    offset < misses.length && !report.rateLimited && !report.haltedReason;
    offset += TMDB_FETCH_CONCURRENCY
  ) {
    const chunk = misses.slice(offset, offset + TMDB_FETCH_CONCURRENCY);
    const outcomes: TmdbFetchOutcome[] = await Promise.all(
      chunk.map(async (lookup) => {
        try {
          return {
            lookup,
            result: await fetchTmdbMovie(env, lookup.tmdbId),
          };
        } catch (error) {
          if (!(error instanceof TmdbServiceError)) {
            throw error;
          }
          return { error, lookup };
        }
      }),
    );
    for (const outcome of outcomes) {
      if ("result" in outcome) {
        fetched.set(outcome.lookup.tmdbId, outcome.result);
      } else {
        failures.set(outcome.lookup.tmdbId, outcome.error);
        if (outcome.error.status === 429) {
          report.rateLimited = true;
          sharedFailureIds.add(outcome.lookup.tmdbId);
        }
      }
    }
    const chunkFailures = outcomes.flatMap((outcome) =>
      "error" in outcome ? [outcome.error] : [],
    );
    const sharedFailure =
      chunkFailures.length === outcomes.length &&
      chunkFailures.every((error) => error.batchScoped);
    if (sharedFailure) {
      const error = chunkFailures[0];
      for (const outcome of outcomes) {
        if ("error" in outcome) {
          sharedFailureIds.add(outcome.lookup.tmdbId);
        }
      }
      if (!report.rateLimited) {
        report.haltedReason = refreshErrorMessage(error);
      }
      console.error("TMDB refresh batch halted", {
        diagnostic: error.diagnostic,
        failureKind: error.kind,
        upstreamStatus: error.upstreamStatus,
      });
    }
  }

  const persistenceStatements = tmdbMovieCachePersistenceStatements(
    env,
    [],
    cached.invalidKeys,
    timestamp,
  );
  const orphanCandidates = {
    collectionIds: [] as number[],
    personIds: [] as number[],
  };

  const successfulResults = due.results.flatMap((row) => {
    const result = cached.results.get(row.tmdb_id) ?? fetched.get(row.tmdb_id);
    return result ? [result] : [];
  });
  persistenceStatements.push(
    ...tmdbSharedEntityStatements(
      env,
      successfulResults,
      new Map(
        due.results.map((row) => [
          row.tmdb_id,
          {
            movieId: row.movie_id,
            revision: row.snapshot_revision,
            tmdbId: row.tmdb_id,
          },
        ]),
      ),
    ),
  );
  const successfulWrites: number[] = [];
  const failedWrites: number[] = [];

  for (const row of due.results) {
    const result = cached.results.get(row.tmdb_id) ?? fetched.get(row.tmdb_id);
    const failure = failures.get(row.tmdb_id);
    if (result) {
      const desiredPersonIds = new Set(
        [...result.data.cast, ...result.data.directors].map(
          (person) => person.id,
        ),
      );
      orphanCandidates.personIds.push(
        ...(creditSnapshots.get(row.movie_id) ?? [])
          .map((credit) => credit.personId)
          .filter((personId) => !desiredPersonIds.has(personId)),
      );
      if (
        row.tmdb_collection_id !== null &&
        row.tmdb_collection_id !== (result.data.collection?.id ?? null)
      ) {
        orphanCandidates.collectionIds.push(row.tmdb_collection_id);
      }
      report.attempted += 1;
      successfulWrites.push(persistenceStatements.length);
      persistenceStatements.push(
        ...(await replaceTmdbDataStatements(env, row.movie_id, result, {
          attributedBy: TMDB_REFRESH_ATTRIBUTION,
          attemptedAt: timestamp,
          existingCredits: creditSnapshots.get(row.movie_id) ?? [],
          expectedRevision: row.snapshot_revision,
          existingSnapshot: {
            collectionId: row.tmdb_collection_id,
            posterPath: row.poster_path,
            releaseDate: row.release_date,
            runtimeMinutes: row.runtime_minutes,
            title: row.title,
            tmdbId: row.tmdb_id,
          },
          includeOrphanCleanup: false,
          includeSharedEntities: false,
          updatedAt: timestamp,
        })),
      );
    } else if (failure) {
      report.attempted += 1;
      report.failed += 1;
      if (sharedFailureIds.has(row.tmdb_id)) {
        continue;
      }
      failedWrites.push(persistenceStatements.length);
      persistenceStatements.push(
        env.DB.prepare(
          `UPDATE movie_tmdb_data SET
             last_refresh_attempt_at = ?,
             last_refresh_status = 'failed',
             last_refresh_error = ?,
             refresh_after = ?,
             updated_at = ?,
             updated_by = ?,
             snapshot_revision = ?
           WHERE movie_id = ? AND tmdb_id = ? AND snapshot_revision IS ?`,
        ).bind(
          timestamp,
          refreshErrorMessage(failure),
          timestamp,
          timestamp,
          TMDB_REFRESH_ATTRIBUTION,
          crypto.randomUUID(),
          row.movie_id,
          row.tmdb_id,
          row.snapshot_revision,
        ),
      );
    }
  }

  persistenceStatements.push(
    ...tmdbCandidateOrphanCleanupStatements(env, orphanCandidates),
  );
  const persisted = await env.DB.batch(persistenceStatements);
  recordD1BatchUsage(usage, persisted);
  report.refreshed = successfulWrites.filter(
    (index) => persisted[index].meta.changes > 0,
  ).length;
  const skippedFailures = failedWrites.filter(
    (index) => persisted[index].meta.changes === 0,
  ).length;
  report.failed -= skippedFailures;
  const skipped = successfulWrites.length - report.refreshed + skippedFailures;
  if (skipped > 0) {
    report.skipped = skipped;
  }
  return report;
};
