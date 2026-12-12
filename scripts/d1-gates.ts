import { readdirSync } from "node:fs";

export const migrationNames = (directory: string) =>
  readdirSync(directory)
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();

export const d1MigrationQueryNames = (value: unknown) => {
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

export const validateReleaseMigrationNames = (expectedNames: string[]) => {
  if (
    !expectedNames.length ||
    expectedNames.some((name) => !/^\d+.*\.sql$/.test(name)) ||
    new Set(expectedNames).size !== expectedNames.length
  ) {
    throw new Error("Release migration set is invalid");
  }
};

export const assertNoUnexpectedMigrations = (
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
