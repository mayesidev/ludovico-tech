import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { validateCloudflareConfig } from "../deploy/validate-cloudflare-config-lib.ts";
import { developmentTarget } from "../deploy/worker-defaults.ts";

export class D1ConfigurationError extends Error {
  readonly operatorMessage =
    "Target configuration validation failed. Run pnpm config:check for details.";
}

function validatedDatabases() {
  try {
    return validateCloudflareConfig();
  } catch (cause) {
    throw new D1ConfigurationError(
      cause instanceof Error
        ? cause.message
        : "Target configuration validation failed",
      { cause },
    );
  }
}

export const configuredD1Database = (
  environment: string,
  confirmedId: string,
) => {
  const database = validatedDatabases().get(environment);
  if (database?.id !== confirmedId) return undefined;
  const deploymentId = process.env.DEPLOYMENT_DATABASE_ID;
  if (deploymentId !== undefined && deploymentId !== database.id) {
    throw new Error("D1 operator database does not match the release build");
  }
  return database;
};

type Database = NonNullable<ReturnType<typeof configuredD1Database>>;

export const d1OperatorArguments = (
  database: Database,
  persistTo: string | null,
) => {
  if (!database.local && persistTo === null)
    return ["d1", "query", database.id];
  if (database.local && persistTo) {
    return [
      "d1",
      "raw",
      database.id,
      "--local",
      "--mode",
      developmentTarget.mode,
      "--persist-to",
      resolve(persistTo),
    ];
  }
  throw new Error("D1 operator persistence does not match the target");
};

const rawQuerySchema = z
  .array(
    z.object({
      success: z.literal(true),
      results: z.object({
        columns: z.array(z.string()),
        rows: z.array(z.array(z.unknown())),
      }),
    }),
  )
  .nonempty();

export const parseD1OperatorQuery = (
  source: string,
  local: boolean,
): unknown => {
  const value: unknown = JSON.parse(source);
  if (!local) return value;
  return rawQuerySchema.parse(value).map(({ results: { columns, rows } }) => ({
    success: true,
    results: rows.map((row) => {
      if (row.length !== columns.length)
        throw new Error("D1 row does not match its columns");
      return Object.fromEntries(
        columns.map((column, index) => [column, row[index]]),
      );
    }),
  }));
};

export const assertD1OperatorWrite = (source: string) => {
  z.array(z.object({ success: z.literal(true) }))
    .nonempty()
    .parse(JSON.parse(source));
};

export const d1OperatorScript = fileURLToPath(import.meta.url);
export const cfOperatorBin = fileURLToPath(
  new URL("bin/cf", import.meta.resolve("cf/package.json")),
);

if (process.argv[1] && resolve(process.argv[1]) === d1OperatorScript) {
  try {
    const [file, ...command] = process.argv.slice(2);
    const sql = readFileSync(file, "utf8");
    // Pass private SQL to cf in-process so it stays out of the OS argument list.
    const { runMain } = (await import(import.meta.resolve("cf"))) as {
      runMain: (args: string[]) => Promise<void>;
    };
    await runMain([...command, "--body", JSON.stringify({ sql })]);
  } catch {
    process.exitCode = 1;
  }
}
