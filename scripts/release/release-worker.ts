import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { backfillCollectionNames } from "../catalog/collection-name-backfill";
import {
  assertReleaseMigrationsApplied,
  assertTmdbRefreshIdle,
  migrationNames,
} from "../d1/d1-gates";
import {
  configuredWorker,
  configureWorker,
  deployWorker,
  workerSettings,
} from "../deploy/deploy-worker";

const d1Response = z.object({
  success: z.literal(true),
  result: z
    .array(
      z.object({
        success: z.literal(true),
        results: z.array(z.record(z.string(), z.unknown())),
      }),
    )
    .nonempty(),
});

async function backfill(databaseId: string) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } =
    process.env;
  if (!account || !/^[a-f0-9]{32}$/.test(account) || !token?.trim())
    throw new Error(
      "Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN for D1 access",
    );

  // Keep private collection data out of command arguments and error output.
  const request = async (sql: string) => {
    try {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${databaseId}/query`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ sql }),
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (response.ok) {
        const parsed = d1Response.safeParse(await response.json());
        if (parsed.success) return parsed.data.result;
      }
    } catch {
      // Provider errors may include SQL or credentials.
    }
    throw new Error("D1 request failed. Keep maintenance enabled.");
  };

  assertReleaseMigrationsApplied(
    migrationNames(join(import.meta.dirname, "migrations")),
    await request("SELECT name FROM d1_migrations ORDER BY id"),
  );
  assertTmdbRefreshIdle(
    await request(
      "SELECT lease_expires_at FROM tmdb_refresh_schedule WHERE id = 1",
    ),
  );
  const result = await backfillCollectionNames({
    query: async (sql) => {
      const rows = await request(sql);
      if (rows.length !== 1)
        throw new Error("Unexpected D1 query result count");
      return rows[0].results;
    },
    execute: async (sql) => {
      await request(sql);
    },
  });
  console.log(
    result.alreadyComplete
      ? "Collection name backfill was already verified"
      : `Verified collection name backfill (${result.updated} updated)`,
  );
}

const [command, file, ...args] = process.argv.slice(2);
if (
  !file ||
  !["configure", "deploy", "backfill"].includes(command) ||
  (command === "configure" && args.length) ||
  (command === "backfill" && (args.length !== 2 || args[0] !== "--execute"))
)
  throw new Error(
    "Usage: deploy-worker.mjs configure TARGET.json | backfill TARGET.json --execute D1_UUID | deploy TARGET.json --tag TAG [--secrets-file FILE] [--maintenance] [--dry-run]",
  );
const settings = workerSettings(JSON.parse(readFileSync(file, "utf8")));
if (command === "configure") {
  console.log(configureWorker(import.meta.dirname, settings));
} else if (command === "backfill") {
  configuredWorker(import.meta.dirname, settings);
  if (args[1] !== settings.env.DB.id)
    throw new Error("Confirmed D1 UUID does not match the deployment target");
  await backfill(settings.env.DB.id);
} else {
  deployWorker(import.meta.dirname, settings, args);
}
