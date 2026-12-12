import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { z } from "zod";
import { renderSqlChunks, type CatalogImportPlan } from "./catalog-import-lib";
import {
  assertD1OperatorWrite,
  cfOperatorBin,
  configuredD1Database,
  d1OperatorArguments,
  d1OperatorScript,
  parseD1OperatorQuery,
} from "./d1-operator";
import { assertReleaseMigrationsApplied } from "./release-gates";

export class ImportOperatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportOperatorError";
  }
}

export interface ImportOperatorOptions {
  csvPath: string;
  database: string;
  environment: string;
  execute: boolean;
  persistTo: string | null;
}

export const parseImportOperatorArguments = (
  arguments_: string[],
): ImportOperatorOptions => {
  const values = new Map<string, string>();
  let execute = false;
  const valueFlags = new Set([
    "--csv",
    "--database",
    "--environment",
    "--persist-to",
  ]);
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument === "--") continue;
    if (argument === "--execute") {
      if (execute) {
        throw new ImportOperatorError("--execute was provided twice");
      }
      execute = true;
      continue;
    }
    if (!valueFlags.has(argument) || values.has(argument)) {
      throw new ImportOperatorError(`Unknown or repeated option ${argument}`);
    }
    const value = arguments_[index + 1];
    if (!value || value.startsWith("--")) {
      throw new ImportOperatorError(`${argument} requires a value`);
    }
    values.set(argument, value);
    index += 1;
  }

  const environment = values.get("--environment");
  const database = values.get("--database");
  const csvPath = values.get("--csv");
  if (!environment || !/^[a-z][a-z0-9-]{0,62}$/.test(environment)) {
    throw new ImportOperatorError("--environment is missing or invalid");
  }
  const expectedDatabase = configuredD1Database(environment)?.name;
  if (!expectedDatabase) {
    throw new ImportOperatorError(
      "Environment " + environment + " is not configured for catalog imports",
    );
  }
  if (!database || database !== expectedDatabase) {
    throw new ImportOperatorError(
      `Database confirmation must be ${expectedDatabase}`,
    );
  }
  if (!csvPath) {
    throw new ImportOperatorError("--csv is required");
  }
  const persistTo = values.get("--persist-to") ?? null;
  if (environment === "development" && execute && !persistTo) {
    throw new ImportOperatorError(
      "Development execution requires an isolated --persist-to directory",
    );
  }
  if (environment !== "development" && persistTo) {
    throw new ImportOperatorError(
      "--persist-to is available only for development",
    );
  }
  return {
    csvPath,
    database,
    environment,
    execute,
    persistTo,
  };
};

export type CommandRunner = (
  executable: string,
  arguments_: string[],
) => Promise<string>;

interface DatabaseSummary {
  collectionMemberships: number;
  collections: number;
  movies: number;
  nowShowingCollectionId: string | null;
  nowShowingMovieId: string | null;
  nowShowingStatus: "empty" | "ready" | "watched";
  ratings: number;
  tmdbLinks: number;
}

const databaseSummaryQuery = `SELECT
  (SELECT COUNT(*) FROM movies) AS movies,
  (SELECT COUNT(*) FROM collections) AS collections,
  (SELECT COUNT(*) FROM collection_memberships) AS collection_memberships,
  (SELECT COUNT(*) FROM ratings) AS ratings,
  (SELECT COUNT(*) FROM movie_tmdb_data) AS tmdb_links,
  (SELECT CASE
     WHEN now_showing.movie_id IS NULL THEN 'empty'
     WHEN EXISTS (
       SELECT 1 FROM ratings WHERE ratings.movie_id = now_showing.movie_id
     ) THEN 'watched'
     ELSE 'ready'
   END FROM now_showing WHERE id = 1) AS now_showing_status,
  (SELECT movie_id FROM now_showing WHERE id = 1) AS now_showing_movie_id,
  (SELECT collection_memberships.collection_id
   FROM now_showing
   LEFT JOIN collection_memberships ON collection_memberships.movie_id = now_showing.movie_id
   WHERE now_showing.id = 1) AS now_showing_collection_id`;
const migrationsQuery = "SELECT name FROM d1_migrations ORDER BY id";
const countSchema = z.number().int().nonnegative();
const d1ResponseSchema = z
  .array(
    z
      .object({
        results: z.array(z.record(z.string(), z.unknown())),
        success: z.literal(true),
      })
      .passthrough(),
  )
  .length(1);
const summaryRowSchema = z
  .object({
    collection_memberships: countSchema,
    collections: countSchema,
    movies: countSchema,
    now_showing_collection_id: z.string().nullable(),
    now_showing_movie_id: z.string().nullable(),
    now_showing_status: z.enum(["empty", "ready", "watched"]),
    ratings: countSchema,
    tmdb_links: countSchema,
  })
  .passthrough();

const parseDatabaseSummary = (value: unknown): DatabaseSummary => {
  const response = d1ResponseSchema.safeParse(value);
  const results = response.data?.[0].results;
  const row = summaryRowSchema.safeParse(results?.[0]);
  if (!row.success || results?.length !== 1) {
    throw new ImportOperatorError(
      "Database verification returned invalid data",
    );
  }
  return {
    collectionMemberships: row.data.collection_memberships,
    collections: row.data.collections,
    movies: row.data.movies,
    nowShowingCollectionId: row.data.now_showing_collection_id,
    nowShowingMovieId: row.data.now_showing_movie_id,
    nowShowingStatus: row.data.now_showing_status,
    ratings: row.data.ratings,
    tmdbLinks: row.data.tmdb_links,
  };
};

const assertEmptyDatabase = (summary: DatabaseSummary) => {
  if (
    summary.collectionMemberships !== 0 ||
    summary.collections !== 0 ||
    summary.movies !== 0 ||
    summary.ratings !== 0 ||
    summary.tmdbLinks !== 0 ||
    summary.nowShowingStatus !== "empty" ||
    summary.nowShowingMovieId !== null ||
    summary.nowShowingCollectionId !== null
  ) {
    throw new ImportOperatorError(
      "The selected database is not an empty migrated import target",
    );
  }
};

const assertImportedDatabase = (
  summary: DatabaseSummary,
  plan: CatalogImportPlan,
) => {
  const expected = plan.counts;
  if (
    summary.collectionMemberships !== expected.collectionMemberships ||
    summary.collections !== expected.collections ||
    summary.movies !== expected.movies ||
    summary.ratings !== expected.ratings ||
    summary.tmdbLinks !== expected.tmdbLinks ||
    summary.nowShowingStatus !== (plan.nowShowing ? "ready" : "empty") ||
    summary.nowShowingMovieId !== (plan.nowShowing?.movieId ?? null) ||
    summary.nowShowingCollectionId !== (plan.nowShowing?.collectionId ?? null)
  ) {
    throw new ImportOperatorError(
      "Post-import database verification did not match the CSV",
    );
  }
};

const migrationNames = () =>
  readdirSync("migrations")
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();

const formatCount = (value: number, singular: string) =>
  `${value} ${singular}${value === 1 ? "" : "s"}`;

export const importPreflightSummary = (plan: CatalogImportPlan) => {
  const counts = plan.counts;
  const nowShowing = plan.nowShowing
    ? "Now Showing selected"
    : "Now Showing empty";
  return `Preflight passed: ${formatCount(counts.movies, "movie")}, ${formatCount(counts.collections, "collection")}, ${formatCount(counts.collectionMemberships, "collection membership")}, ${formatCount(counts.ratings, "rating")}, ${formatCount(counts.tmdbLinks, "TMDB link")}, ${nowShowing}`;
};

export const executeCatalogImport = async (
  plan: CatalogImportPlan,
  options: ImportOperatorOptions,
  runner: CommandRunner,
  log: (message: string) => void,
) => {
  if (!options.execute) return;
  const database = configuredD1Database(options.environment);
  if (database?.name !== options.database) {
    throw new ImportOperatorError("Target configuration validation failed");
  }
  const command = d1OperatorArguments(database, options.persistTo);
  try {
    await runner(
      "pnpm",
      database.local
        ? ["config:check"]
        : [
            "exec",
            "tsx",
            "scripts/validate-cloudflare-config.ts",
            "--" + options.environment,
          ],
    );
  } catch {
    throw new ImportOperatorError("Target configuration validation failed");
  }

  const query = async (sql: string, failure: string) => {
    try {
      const source = await runner(process.execPath, [
        cfOperatorBin,
        ...command,
        "--sql",
        sql,
      ]);
      return parseD1OperatorQuery(source, database.local);
    } catch {
      throw new ImportOperatorError(failure);
    }
  };
  try {
    assertReleaseMigrationsApplied(
      migrationNames(),
      await query(migrationsQuery, "Migration verification failed"),
    );
  } catch {
    throw new ImportOperatorError("Migration verification failed");
  }

  const before = await query(
    databaseSummaryQuery,
    "Empty-target verification failed",
  );
  assertEmptyDatabase(parseDatabaseSummary(before));

  const chunks = renderSqlChunks(plan.statements);
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "ludovico-import-"));
  try {
    const paths = chunks.map((sql, index) => {
      const filename = `chunk-${String(index + 1).padStart(4, "0")}.sql`;
      const path = join(temporaryDirectory, filename);
      writeFileSync(path, sql, { flag: "wx", mode: 0o600 });
      return path;
    });
    for (const [index, path] of paths.entries()) {
      log(`Applying ${basename(path)} (${index + 1}/${chunks.length})`);
      try {
        const source = await runner(process.execPath, [
          d1OperatorScript,
          path,
          ...command,
        ]);
        assertD1OperatorWrite(source);
      } catch {
        throw new ImportOperatorError(
          `${basename(path)} failed; do not rerun against this target without a reviewed pre-release reset`,
        );
      }
    }
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }

  const verificationFailure =
    "Post-import database verification failed; do not rerun against this target without review";
  try {
    const after = await query(databaseSummaryQuery, verificationFailure);
    assertImportedDatabase(parseDatabaseSummary(after), plan);
  } catch {
    throw new ImportOperatorError(verificationFailure);
  }
  const counts = plan.counts;
  log(
    `Verified ${formatCount(counts.movies, "movie")}, ${formatCount(counts.collections, "collection")}, ${formatCount(counts.collectionMemberships, "collection membership")}, ${formatCount(counts.ratings, "rating")}, and ${formatCount(counts.tmdbLinks, "TMDB link")}`,
  );
};
