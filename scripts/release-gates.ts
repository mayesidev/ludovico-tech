import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const releaseTagPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const gitShaPattern = /^[0-9a-f]{40}$/;
const deploymentTargets = {
  "production-family-bonding": {
    databaseId: "254e9677-810f-412c-b941-1052ca80cb50",
    origin: "https://familybonding.ludovicotech.com",
    runtimeEnvironment: "production",
    worker: "ludovico-tech-production-family-bonding",
  },
  production: {
    databaseId: "a93c4d94-63a6-48fd-8ce0-3e9cc8dd8987",
    origin: "https://ludovicotech.com",
    runtimeEnvironment: "production",
    worker: "ludovico-tech-production",
  },
  staging: {
    databaseId: "52c09893-fe99-4629-9150-ab642540171a",
    origin: "https://staging.ludovicotech.com",
    runtimeEnvironment: "staging",
    worker: "ludovico-tech-staging",
  },
} as const;
const deploymentSmokePath =
  "/api/library?direction=asc&page=1&pageSize=25&search=&sort=title&status=all";

type DeploymentTarget = keyof typeof deploymentTargets;

const isDeploymentTarget = (value: string): value is DeploymentTarget =>
  Object.hasOwn(deploymentTargets, value);

export const deploymentTarget = (value: string) => {
  if (!isDeploymentTarget(value)) {
    throw new Error("Deployment target is invalid");
  }
  return deploymentTargets[value];
};

export const deploymentDatabaseId = (source: string, target: string) => {
  const expected = deploymentTarget(target);
  const config = JSON.parse(source) as {
    name?: unknown;
    env?: Record<
      string,
      { type?: unknown; name?: unknown; id?: unknown } | null
    >;
  } | null;
  const database = config?.env?.DB;
  if (
    config?.name !== expected.worker ||
    database?.type !== "d1" ||
    database.name !== expected.worker ||
    database.id !== expected.databaseId ||
    Object.values(config.env ?? {}).filter((binding) => binding?.type === "d1")
      .length !== 1
  ) {
    throw new Error("Worker build does not identify the target D1 database");
  }
  return expected.databaseId;
};

export const isReleaseTag = (value: string) => releaseTagPattern.test(value);

const deploymentBaseUrl = (value: string) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Deployment base URL is invalid");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("Deployment base URL must be an HTTPS origin");
  }
  return url;
};

export const validateDeploymentTarget = (
  baseUrl: string,
  releaseTag: string,
  gitSha: string,
  expectedTarget: string,
) => {
  const target = deploymentTarget(expectedTarget);
  const url = deploymentBaseUrl(baseUrl);
  if (!isReleaseTag(releaseTag)) throw new Error("Release tag is invalid");
  if (!gitShaPattern.test(gitSha)) throw new Error("Commit SHA is invalid");
  if (url.origin !== target.origin) {
    throw new Error("Deployment origin does not match the target");
  }
  return url;
};

const d1MigrationQueryNames = (value: unknown) => {
  if (!Array.isArray(value) || value.length !== 1) {
    throw new Error("D1 migration response is invalid");
  }
  const result: unknown = value[0];
  if (
    !result ||
    typeof result !== "object" ||
    (result as Record<string, unknown>).success !== true ||
    !Array.isArray((result as Record<string, unknown>).results)
  ) {
    throw new Error("D1 migration query failed");
  }
  const names = (result as { results: unknown[] }).results.map((row) => {
    if (
      !row ||
      typeof row !== "object" ||
      typeof (row as Record<string, unknown>).name !== "string"
    ) {
      throw new Error("D1 migration response contains an invalid row");
    }
    return String((row as Record<string, unknown>).name);
  });
  if (new Set(names).size !== names.length) {
    throw new Error("D1 migration response contains duplicate names");
  }
  return names;
};

const validateReleaseMigrationNames = (expectedNames: string[]) => {
  if (
    !expectedNames.length ||
    expectedNames.some((name) => !/^\d+.*\.sql$/.test(name)) ||
    new Set(expectedNames).size !== expectedNames.length
  ) {
    throw new Error("Release migration set is invalid");
  }
};

const assertNoUnexpectedMigrations = (
  expectedNames: string[],
  applied: string[],
) => {
  const unexpected = applied.filter((name) => !expectedNames.includes(name));
  if (unexpected.length) {
    throw new Error(
      `Target database has ${unexpected.length} migration${unexpected.length === 1 ? "" : "s"} not present in release`,
    );
  }
};

export const assertReleaseMigrationsApplied = (
  expectedNames: string[],
  response: unknown,
) => {
  validateReleaseMigrationNames(expectedNames);
  const applied = d1MigrationQueryNames(response);
  const pending = expectedNames.filter((name) => !applied.includes(name));
  if (pending.length) {
    throw new Error(
      `Target database has ${pending.length} pending release migration${pending.length === 1 ? "" : "s"}`,
    );
  }
  assertNoUnexpectedMigrations(expectedNames, applied);
};

const queryD1Preflight = (databaseId: string, sql: string): unknown => {
  let output: string;
  try {
    output = execFileSync(
      process.execPath,
      [
        resolve("node_modules/cf/bin/cf"),
        "d1",
        "query",
        databaseId,
        "--sql",
        sql,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch {
    throw new Error("D1 migration preflight query failed");
  }
  try {
    return JSON.parse(output) as unknown;
  } catch {
    throw new Error("D1 migration preflight returned invalid JSON");
  }
};

const checkReleaseMigrationCompatibility = (
  expectedNames: string[],
  databaseId: string,
  mode: string,
) => {
  validateReleaseMigrationNames(expectedNames);
  // A fresh database has no migration ledger. Exclude SQLite and D1 internals
  // so bootstrap works, and require a ledger once application tables exist.
  const tables = d1MigrationQueryNames(
    queryD1Preflight(
      databaseId,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'",
    ),
  );
  const hasLedger = tables.includes("d1_migrations");
  if (!hasLedger && tables.length > 0) {
    throw new Error(
      "Target database has application tables without a migration ledger",
    );
  }
  const applied = hasLedger
    ? d1MigrationQueryNames(
        queryD1Preflight(
          databaseId,
          "SELECT name FROM d1_migrations ORDER BY id",
        ),
      )
    : [];
  assertNoUnexpectedMigrations(expectedNames, applied);
  if (mode === "deploy") return;
  if (
    mode === "prepare" &&
    tables.every((name) => name === "d1_migrations") &&
    !applied.length
  )
    return;
  if (mode === "activate" && applied.length !== expectedNames.length) {
    throw new Error(
      "Family Bonding activation requires an already migrated database",
    );
  }
  const state = queryD1Preflight(
    databaseId,
    `SELECT enabled, lease_expires_at,
    EXISTS(SELECT 1 FROM movies) AS has_movies,
    EXISTS(SELECT 1 FROM collections) AS has_collections,
    EXISTS(SELECT 1 FROM ratings) AS has_ratings,
    EXISTS(SELECT 1 FROM movie_tmdb_data) AS has_tmdb_links,
    (SELECT movie_id FROM now_showing WHERE id = 1) AS now_showing_movie_id
    FROM tmdb_refresh_schedule WHERE id = 1`,
  );
  if (mode === "prepare") {
    assertFamilyBondingEmpty(state);
    assertTmdbRefreshIdle(state);
  } else {
    assertFamilyBondingInitialCatalog(state);
    assertTmdbRefreshDisabled(state);
  }
};

export const assertTmdbRefreshIdle = (response: unknown) => {
  if (!Array.isArray(response) || response.length !== 1) {
    throw new Error("TMDB refresh schedule response is invalid");
  }
  const result: unknown = response[0];
  if (
    !result ||
    typeof result !== "object" ||
    (result as Record<string, unknown>).success !== true ||
    !Array.isArray((result as Record<string, unknown>).results) ||
    (result as { results: unknown[] }).results.length !== 1
  ) {
    throw new Error("TMDB refresh schedule query failed");
  }
  const row = (result as { results: unknown[] }).results[0];
  if (!row || typeof row !== "object") {
    throw new Error("TMDB refresh schedule row is invalid");
  }
  const schedule = row as Record<string, unknown>;
  if (schedule.lease_expires_at !== null) {
    throw new Error("TMDB refresh must have no active lease");
  }
};

export const assertTmdbRefreshDisabled = (response: unknown) => {
  assertTmdbRefreshIdle(response);
  const row = (response as { results: Record<string, unknown>[] }[])[0]
    .results[0];
  if (row?.enabled !== 0) {
    throw new Error("TMDB refresh schedule must be disabled");
  }
};

const familyBondingBootstrapState = (response: unknown) => {
  if (!Array.isArray(response) || response.length !== 1) {
    throw new Error("Family Bonding bootstrap response is invalid");
  }
  const result: unknown = response[0];
  if (
    !result ||
    typeof result !== "object" ||
    (result as Record<string, unknown>).success !== true ||
    !Array.isArray((result as Record<string, unknown>).results) ||
    (result as { results: unknown[] }).results.length !== 1
  ) {
    throw new Error("Family Bonding bootstrap query failed");
  }
  const row = (result as { results: unknown[] }).results[0];
  if (!row || typeof row !== "object") {
    throw new Error("Family Bonding bootstrap row is invalid");
  }
  const seed = row as Record<string, unknown>;
  return seed;
};

export const assertFamilyBondingEmpty = (response: unknown) => {
  const seed = familyBondingBootstrapState(response);
  if (
    seed.has_movies !== 0 ||
    seed.has_collections !== 0 ||
    seed.has_ratings !== 0 ||
    seed.has_tmdb_links !== 0 ||
    seed.now_showing_movie_id !== null
  ) {
    throw new Error("Family Bonding target is not empty");
  }
};

export const assertFamilyBondingPopulated = (response: unknown) => {
  const state = familyBondingBootstrapState(response);
  if (state.has_movies !== 1) {
    throw new Error("Family Bonding catalog is not populated");
  }
};

export const assertFamilyBondingInitialCatalog = (response: unknown) => {
  const state = familyBondingBootstrapState(response);
  if (state.has_movies !== 1 || state.now_showing_movie_id !== null) {
    throw new Error("Family Bonding initial catalog is not ready");
  }
};

type Fetcher = (url: URL, init?: RequestInit) => Promise<Response>;

type Sleep = (milliseconds: number) => Promise<void>;

const deploymentVerificationAttempts = 13;
const deploymentVerificationDelayMs = 5_000;

const json = async (response: Response) => {
  if (!response.ok) throw new Error("Deployment endpoint is not ready");
  try {
    return await response.json<unknown>();
  } catch {
    throw new Error("Deployment endpoint returned invalid JSON");
  }
};

const responseJson = async (response: Response) => {
  try {
    return await response.json<unknown>();
  } catch {
    throw new Error("Deployment endpoint returned invalid JSON");
  }
};

const record = (value: unknown, message: string) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(message);
  }
  return value as Record<string, unknown>;
};

export const verifyDeployment = async (
  fetcher: Fetcher,
  sleep: Sleep,
  baseUrl: string,
  releaseTag: string,
  gitSha: string,
  expectedTarget: string,
  attempts = deploymentVerificationAttempts,
) => {
  const origin = validateDeploymentTarget(
    baseUrl,
    releaseTag,
    gitSha,
    expectedTarget,
  );
  const expectedRuntimeEnvironment =
    deploymentTarget(expectedTarget).runtimeEnvironment;
  if (
    !Number.isInteger(attempts) ||
    attempts < 1 ||
    attempts > deploymentVerificationAttempts
  ) {
    throw new Error("Deployment verification attempt count is invalid");
  }

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const health = record(
        await json(
          await fetcher(new URL("/api/health", origin), {
            cache: "no-store",
            redirect: "error",
          }),
        ),
        "Deployment health response is invalid",
      );
      if (
        health.ok !== true ||
        health.environment !== expectedRuntimeEnvironment ||
        health.version !== releaseTag ||
        health.commit !== gitSha
      ) {
        throw new Error("Deployment health metadata does not match release");
      }

      const library = record(
        await json(
          await fetcher(new URL(deploymentSmokePath, origin), {
            cache: "no-store",
            redirect: "error",
          }),
        ),
        "Deployment library response is invalid",
      );
      const pagination = record(
        library.pagination,
        "Deployment library pagination is invalid",
      );
      if (
        !Array.isArray(library.movies) ||
        library.movies.length > 25 ||
        pagination.page !== 1 ||
        pagination.pageSize !== 25
      ) {
        throw new Error("Deployment library smoke check failed");
      }
      return;
    } catch (error) {
      if (attempt === attempts) throw error;
      await sleep(deploymentVerificationDelayMs);
    }
  }
};

export const verifyMaintenanceDeployment = async (
  fetcher: Fetcher,
  sleep: Sleep,
  baseUrl: string,
  releaseTag: string,
  gitSha: string,
  expectedTarget: string,
  attempts = deploymentVerificationAttempts,
) => {
  const origin = validateDeploymentTarget(
    baseUrl,
    releaseTag,
    gitSha,
    expectedTarget,
  );
  const expectedRuntimeEnvironment =
    deploymentTarget(expectedTarget).runtimeEnvironment;
  if (
    !Number.isInteger(attempts) ||
    attempts < 1 ||
    attempts > deploymentVerificationAttempts
  ) {
    throw new Error("Deployment verification attempt count is invalid");
  }

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const healthResponse = await fetcher(new URL("/api/health", origin), {
        cache: "no-store",
        redirect: "error",
      });
      const health = record(
        await responseJson(healthResponse),
        "Maintenance health response is invalid",
      );
      if (
        healthResponse.status !== 503 ||
        health.ok !== false ||
        health.maintenance !== true ||
        health.environment !== expectedRuntimeEnvironment ||
        health.version !== releaseTag ||
        health.commit !== gitSha
      ) {
        throw new Error(
          "Maintenance deployment metadata does not match release",
        );
      }

      const catalogResponse = await fetcher(
        new URL(deploymentSmokePath, origin),
        {
          cache: "no-store",
          redirect: "error",
        },
      );
      const catalog = record(
        await responseJson(catalogResponse),
        "Maintenance catalog response is invalid",
      );
      if (catalogResponse.status !== 503 || catalog.maintenance !== true) {
        throw new Error(
          "Maintenance deployment did not block application routes",
        );
      }
      return;
    } catch (error) {
      if (attempt === attempts) throw error;
      await sleep(deploymentVerificationDelayMs);
    }
  }
};

const migrationNames = (directory: string) =>
  readdirSync(resolve(directory))
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();

const usage = () => {
  throw new Error(
    "Usage: release-gates.ts <validate-tag|validate-target|deployment-database|check-migration-compatibility|check-migrations|check-refresh-idle|check-refresh-disabled|check-production-family-bonding-empty|check-production-family-bonding-initial|check-production-family-bonding-populated|verify-deployment|verify-maintenance> ...",
  );
};

export const runReleaseGate = async (args: string[]) => {
  const [command, ...values] = args;
  if (command === "validate-tag" && values.length === 1) {
    if (!isReleaseTag(values[0])) throw new Error("Release tag is invalid");
    return;
  }
  if (command === "validate-target" && values.length === 4) {
    validateDeploymentTarget(values[0], values[1], values[2], values[3]);
    return;
  }
  if (command === "deployment-database" && values.length === 2) {
    const [file, target] = values;
    console.log(
      deploymentDatabaseId(readFileSync(resolve(file), "utf8"), target),
    );
    return;
  }
  if (command === "check-migration-compatibility") {
    const [directory, target, databaseId, mode] = values;
    const family = target === "production-family-bonding";
    if (
      family
        ? values.length !== 4 ||
          !["prepare", "activate", "deploy"].includes(mode)
        : values.length !== 3
    )
      return usage();
    if (databaseId !== deploymentTarget(target).databaseId) {
      throw new Error(`D1 database ID does not match ${target}`);
    }
    checkReleaseMigrationCompatibility(
      migrationNames(directory),
      databaseId,
      mode ?? "deploy",
    );
    return;
  }
  if (command === "check-migrations" && values.length === 2) {
    assertReleaseMigrationsApplied(
      migrationNames(values[0]),
      JSON.parse(readFileSync(resolve(values[1]), "utf8")) as unknown,
    );
    return;
  }
  if (command === "check-refresh-idle" && values.length === 1) {
    assertTmdbRefreshIdle(
      JSON.parse(readFileSync(resolve(values[0]), "utf8")) as unknown,
    );
    return;
  }
  if (command === "check-refresh-disabled" && values.length === 1) {
    assertTmdbRefreshDisabled(
      JSON.parse(readFileSync(resolve(values[0]), "utf8")) as unknown,
    );
    return;
  }
  if (
    command === "check-production-family-bonding-populated" &&
    values.length === 1
  ) {
    assertFamilyBondingPopulated(
      JSON.parse(readFileSync(resolve(values[0]), "utf8")) as unknown,
    );
    return;
  }
  if (
    command === "check-production-family-bonding-initial" &&
    values.length === 1
  ) {
    assertFamilyBondingInitialCatalog(
      JSON.parse(readFileSync(resolve(values[0]), "utf8")) as unknown,
    );
    return;
  }
  if (
    command === "check-production-family-bonding-empty" &&
    values.length === 1
  ) {
    assertFamilyBondingEmpty(
      JSON.parse(readFileSync(resolve(values[0]), "utf8")) as unknown,
    );
    return;
  }
  if (command === "verify-deployment" && values.length === 4) {
    await verifyDeployment(
      fetch,
      (milliseconds) =>
        new Promise((resolvePromise) =>
          setTimeout(resolvePromise, milliseconds),
        ),
      values[0],
      values[1],
      values[2],
      values[3],
    );
    return;
  }
  if (command === "verify-maintenance" && values.length === 4) {
    await verifyMaintenanceDeployment(
      fetch,
      (milliseconds) =>
        new Promise((resolvePromise) =>
          setTimeout(resolvePromise, milliseconds),
        ),
      values[0],
      values[1],
      values[2],
      values[3],
    );
    return;
  }
  usage();
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  runReleaseGate(process.argv.slice(2)).catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Release gate failed",
    );
    process.exitCode = 1;
  });
}
