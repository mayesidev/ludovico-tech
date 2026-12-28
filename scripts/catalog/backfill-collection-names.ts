import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { assertReleaseMigrationsApplied, migrationNames } from "../d1/d1-gates";
import {
  assertD1OperatorWrite,
  cfOperatorBin,
  configuredD1Database,
  D1ConfigurationError,
  d1OperatorArguments,
  d1OperatorScript,
  parseD1OperatorQuery,
} from "../d1/d1-operator";
import {
  backfillCollectionNames,
  CollectionNameBackfillError,
} from "./collection-name-backfill";

const usage =
  "Usage: pnpm backfill:collection-names -- --environment <configured-environment> --database <D1-UUID> [--persist-to <local-directory>] --execute";
// Reads contain at most 1,000 rows, including names that expand during NFKD.
export const COLLECTION_BACKFILL_MAX_BUFFER = 32 * 1024 * 1024;
interface Options {
  environment: string;
  database: string;
  persistTo: string | null;
}
type CommandRunner = (
  executable: string,
  arguments_: string[],
) => Promise<string>;

const validateTarget = (options: Options) => {
  const database = configuredD1Database(options.environment, options.database);
  if (
    !database ||
    (database.local ? !options.persistTo : options.persistTo !== null)
  )
    throw new CollectionNameBackfillError(
      "Collection name backfill target is invalid",
    );
  return database;
};

export const parseCollectionBackfillArguments = (
  arguments_: string[],
): Options => {
  try {
    const { values, tokens } = parseArgs({
      args: arguments_.filter((value) => value !== "--"),
      tokens: true,
      options: {
        environment: { type: "string" },
        database: { type: "string" },
        "persist-to": { type: "string" },
        execute: { type: "boolean" },
      },
    });
    const environment = values.environment;
    const database = values.database;
    const persistTo = values["persist-to"] ?? null;
    const names = tokens
      .filter((token) => token.kind === "option")
      .map((token) => token.name);
    if (
      !values.execute ||
      !environment ||
      !database ||
      new Set(names).size !== names.length
    )
      throw new Error();
    const options = { environment, database, persistTo };
    validateTarget(options);
    return options;
  } catch (error) {
    if (error instanceof D1ConfigurationError) throw error;
    throw new CollectionNameBackfillError(usage);
  }
};

const responseSchema = z
  .array(
    z.object({
      success: z.literal(true),
      results: z.array(z.record(z.string(), z.unknown())),
    }),
  )
  .nonempty();

export const runCollectionNameBackfill = async (
  options: Options,
  runner: CommandRunner,
) => {
  const database = validateTarget(options);
  const command = d1OperatorArguments(database, options.persistTo);
  const directory = mkdtempSync(join(tmpdir(), "ludovico-collection-names-"));
  const path = join(directory, "backfill.sql");
  const run = async (executable: string, arguments_: string[]) => {
    try {
      return await runner(executable, arguments_);
    } catch {
      throw new CollectionNameBackfillError(
        "Collection name backfill command failed; keep maintenance enabled",
      );
    }
  };
  const read = async (sql: string) => {
    const output = await run(process.execPath, [
      cfOperatorBin,
      ...command,
      "--sql",
      sql,
    ]);
    try {
      return responseSchema.parse(parseD1OperatorQuery(output, database.local));
    } catch {
      throw new CollectionNameBackfillError(
        "Collection name backfill query returned invalid data",
      );
    }
  };
  const query = async (sql: string) => {
    const response = await read(sql);
    if (response.length !== 1)
      throw new CollectionNameBackfillError(
        "Collection name backfill query returned invalid data",
      );
    return response[0].results;
  };
  try {
    const migrations = await read("SELECT name FROM d1_migrations ORDER BY id");
    try {
      assertReleaseMigrationsApplied(
        migrationNames(join(process.env.RELEASE_DIR ?? ".", "migrations")),
        migrations,
      );
    } catch {
      throw new CollectionNameBackfillError(
        "Collection name backfill requires the exact release migrations",
      );
    }
    return await backfillCollectionNames({
      query,
      execute: async (sql) => {
        writeFileSync(path, sql, { mode: 0o600 });
        const output = await run(process.execPath, [
          d1OperatorScript,
          path,
          ...command,
        ]);
        try {
          assertD1OperatorWrite(output);
        } catch {
          throw new CollectionNameBackfillError(
            "Collection name backfill command failed; keep maintenance enabled",
          );
        }
      },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const runCommand: CommandRunner = (executable, arguments_) =>
  new Promise((resolvePromise, rejectPromise) => {
    execFile(
      executable,
      arguments_,
      { encoding: "utf8", maxBuffer: COLLECTION_BACKFILL_MAX_BUFFER },
      (error, stdout) => {
        if (error) rejectPromise(new Error("Command failed"));
        else resolvePromise(stdout);
      },
    );
  });

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const main = async () => {
    const result = await runCollectionNameBackfill(
      parseCollectionBackfillArguments(process.argv.slice(2)),
      runCommand,
    );
    console.log(
      result.alreadyComplete
        ? "Collection name backfill was already verified"
        : `Verified collection name backfill (${result.updated} updated)`,
    );
  };
  main().catch((error: unknown) => {
    if (error instanceof D1ConfigurationError)
      console.error(error.operatorMessage);
    else if (error instanceof CollectionNameBackfillError)
      console.error(error.message);
    else
      console.error(
        "Collection name backfill failed; keep maintenance enabled",
      );
    process.exitCode = 1;
  });
}
