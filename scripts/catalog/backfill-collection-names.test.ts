import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { localDatabaseId } from "../../cloudflare.config";
import { normalizeCollectionName } from "../../src/shared/normalize-collection-name";
import { createCatalogDatabase } from "../../test/catalog-database";
import { hostedTargets } from "../../test/deployment-workers";
import { d1OperatorScript } from "../d1/d1-operator";
import * as managed from "../deploy/managed-config";
import * as targets from "../deploy/managed-targets";
import {
  COLLECTION_BACKFILL_MAX_BUFFER,
  parseCollectionBackfillArguments,
  runCollectionNameBackfill,
} from "./backfill-collection-names";
import {
  COLLECTION_NAME_BACKFILL_LIMIT,
  COLLECTION_NAME_READ_SIZE,
} from "./collection-name-backfill";
import { Buffer } from "./node-buffer";

const options = () =>
  parseCollectionBackfillArguments([
    "--environment",
    "development",
    "--database",
    localDatabaseId,
    "--persist-to",
    "data/synthetic-backfill",
    "--execute",
  ]);
const [remote, other] = hostedTargets;
const remoteOptions = () =>
  parseCollectionBackfillArguments([
    "--environment",
    remote.target,
    "--database",
    remote.databaseId,
    "--execute",
  ]);
const successfulWrite = JSON.stringify([{ success: true, results: [] }]);
const createDatabase = () => {
  const database = createCatalogDatabase();
  database.exec(`INSERT INTO collections (id, name, name_key, created_at, updated_at)
    VALUES ('private-id', '東宝', '', '2026-08-01', '2026-08-01');`);
  return database;
};
const queryOutput = (database: DatabaseSync, args: string[]) => {
  const command = args[args.indexOf("--sql") + 1];
  const results = database.prepare(command).all();
  if (!args.includes("--local"))
    return JSON.stringify([{ success: true, results }]);
  const columns = Object.keys(results[0] ?? {});
  return JSON.stringify([
    {
      success: true,
      results: {
        columns,
        rows: results.map((row) => columns.map((column) => row[column])),
      },
    },
  ]);
};

describe("collection backfill operator boundary", () => {
  it("rejects a duplicate UUID even when both target files match the registry", async () => {
    const selected = remoteOptions();
    const runner = vi.fn();
    const originalTarget = targets.deploymentTarget;
    const originalWorker = managed.managedWorker;
    const duplicate = remote.databaseId.toUpperCase();
    const settings = managed.managedSettings(other.target);
    settings.env.DB.id = duplicate;
    const registry = vi
      .spyOn(targets, "deploymentTarget")
      .mockImplementation((name) =>
        name === other.target
          ? { ...originalTarget(name), databaseId: duplicate }
          : originalTarget(name),
      );
    const worker = vi
      .spyOn(managed, "managedWorker")
      .mockImplementation((name) =>
        name === other.target
          ? { ...originalWorker(name), ...settings }
          : originalWorker(name),
      );
    try {
      await expect(runCollectionNameBackfill(selected, runner)).rejects.toThrow(
        "distinct D1 IDs",
      );
      expect(runner).not.toHaveBeenCalled();
    } finally {
      registry.mockRestore();
      worker.mockRestore();
    }
  });

  it("stops before reading D1 when the release selected a different database", async () => {
    const selected = remoteOptions();
    const runner = vi.fn();
    vi.stubEnv("DEPLOYMENT_DATABASE_ID", other.databaseId);
    try {
      await expect(runCollectionNameBackfill(selected, runner)).rejects.toThrow(
        "D1 operator database does not match the release build",
      );
      expect(runner).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("bounds each response for supported names with large Unicode expansions", () => {
    const name = `9999 ${"\ufdfa".repeat(195)}`;
    const key = normalizeCollectionName(name);
    expect(name).toHaveLength(200);
    expect(Buffer.byteLength(key)).toBe(6_440);
    const row = {
      id_hex: Buffer.from("00000000-0000-4000-8000-000000000000").toString(
        "hex",
      ),
      name_hex: Buffer.from(name).toString("hex"),
      key_hex: Buffer.from(key).toString("hex"),
    };
    expect(
      Buffer.byteLength(JSON.stringify(row)) * COLLECTION_NAME_BACKFILL_LIMIT,
    ).toBeGreaterThan(32 * 1024 * 1024);
    // At most 33 normalized UTF-8 bytes per input UTF-16 unit, doubled by hex.
    // Include UUID/name hex, row formatting and an additional MiB for metadata.
    const maximumRowBytes = 36 * 2 + 200 * 3 * 2 + 200 * 33 * 2 + 1024;
    expect(
      maximumRowBytes * COLLECTION_NAME_READ_SIZE + 1024 * 1024,
    ).toBeLessThan(COLLECTION_BACKFILL_MAX_BUFFER);
  });

  it("requires an explicit matching target and isolated local persistence", () => {
    expect(options()).toMatchObject({
      environment: "development",
      database: localDatabaseId,
    });
    for (const args of [
      [],
      [
        "--environment",
        remote.target,
        "--database",
        remote.databaseName,
        "--execute",
      ],
      [
        "--environment",
        remote.target,
        "--database",
        other.databaseId,
        "--execute",
      ],
      [
        "--environment",
        "development",
        "--database",
        localDatabaseId,
        "--execute",
      ],
      [
        "--environment",
        remote.target,
        "--database",
        remote.databaseId,
        "--persist-to",
        "data/test",
        "--execute",
      ],
      ["--environment", remote.target, "--database", remote.databaseId],
    ])
      expect(() => parseCollectionBackfillArguments(args)).toThrow("Usage:");
  });

  it.each(["local", "remote"])(
    "targets the selected %s database for reads and private writes and removes temporary files",
    async (target) => {
      const database = createDatabase();
      const files: { path: string; mode: number }[] = [];
      try {
        const runner = vi.fn((_executable: string, args: string[]) => {
          if (args[0] === d1OperatorScript) {
            const path = args[1];
            files.push({ path, mode: statSync(path).mode & 0o777 });
            database.exec(readFileSync(path, "utf8"));
            return Promise.resolve(successfulWrite);
          }
          return Promise.resolve(queryOutput(database, args));
        });
        const local = target === "local";
        const selectedOptions = local ? options() : remoteOptions();
        expect(
          await runCollectionNameBackfill(selectedOptions, runner),
        ).toEqual({
          alreadyComplete: false,
          updated: 1,
        });
        for (const [, args] of runner.mock.calls) {
          const { positionals, values } = parseArgs({
            args: args.slice(args[0] === d1OperatorScript ? 2 : 1),
            allowPositionals: true,
            options: {
              local: { type: "boolean", default: false },
              mode: { type: "string" },
              "persist-to": { type: "string" },
              sql: { type: "string" },
            },
          });
          expect(positionals).toEqual(
            local
              ? ["d1", "raw", localDatabaseId]
              : ["d1", "query", remote.databaseId],
          );
          expect(values.local).toBe(local);
          expect(values.mode).toBe(local ? "dev" : undefined);
          expect(values["persist-to"]).toBe(
            local ? resolve("data/synthetic-backfill") : undefined,
          );
          expect(args.join(" ")).not.toContain("private-id");
          expect(args.join(" ")).not.toContain("東宝");
        }
        expect(
          database.prepare("SELECT name_key FROM collections").get(),
        ).toEqual({ name_key: "東宝" });
        expect(
          database
            .prepare("SELECT completed FROM collection_name_backfill")
            .get(),
        ).toEqual({ completed: 1 });
        expect(new Set(files.map(({ path }) => path)).size).toBe(1);
        for (const { path, mode } of files) {
          expect(mode).toBe(0o600);
          expect(existsSync(path)).toBe(false);
        }
      } finally {
        database.close();
      }
    },
  );

  it.each(["keys", "marker"])(
    "rejects a failed %s write and can retry after rollback",
    async (failure) => {
      const database = createDatabase();
      const files = new Set<string>();
      let failOnce = true;
      try {
        const runner = vi.fn((_executable: string, args: string[]) => {
          if (!(args[0] === d1OperatorScript))
            return Promise.resolve(queryOutput(database, args));
          const path = args[1];
          files.add(path);
          const sql = readFileSync(path, "utf8");
          const phase = sql.includes("UPDATE collections") ? "keys" : "marker";
          // Simulate a failed remote import after SQL execution, with its
          // transaction rolled back before the child reports a nonzero exit.
          database.exec("BEGIN");
          try {
            database.exec(sql);
            if (failOnce && phase === failure) {
              failOnce = false;
              throw new Error("private failed command output");
            }
            database.exec("COMMIT");
          } catch (error) {
            database.exec("ROLLBACK");
            return Promise.reject(
              error instanceof Error
                ? error
                : new Error("Write failed", { cause: error }),
            );
          }
          return Promise.resolve(successfulWrite);
        });
        await expect(
          runCollectionNameBackfill(remoteOptions(), runner),
        ).rejects.toThrow(
          "Collection name backfill command failed; keep maintenance enabled",
        );
        expect(
          database
            .prepare("SELECT completed FROM collection_name_backfill")
            .get(),
        ).toEqual({ completed: 0 });
        expect(
          database.prepare("SELECT name_key FROM collections").get(),
        ).toEqual({ name_key: failure === "keys" ? "" : "東宝" });
        for (const path of files) expect(existsSync(path)).toBe(false);
        expect(
          await runCollectionNameBackfill(remoteOptions(), runner),
        ).toEqual({
          alreadyComplete: false,
          updated: failure === "keys" ? 1 : 0,
        });
        expect(
          database.prepare("SELECT name_key FROM collections").get(),
        ).toEqual({ name_key: "東宝" });
        expect(
          database
            .prepare("SELECT completed FROM collection_name_backfill")
            .get(),
        ).toEqual({ completed: 1 });
        for (const path of files) expect(existsSync(path)).toBe(false);
      } finally {
        database.close();
      }
    },
  );

  it.each(["keys", "marker"])(
    "does not accept successful %s output without persisted state",
    async (skipped) => {
      const database = createDatabase();
      try {
        const runner = vi.fn((_executable: string, args: string[]) => {
          if (!(args[0] === d1OperatorScript))
            return Promise.resolve(queryOutput(database, args));
          const sql = readFileSync(args[1], "utf8");
          const phase = sql.includes("UPDATE collections") ? "keys" : "marker";
          if (phase !== skipped) database.exec(sql);
          return Promise.resolve(successfulWrite);
        });
        await expect(
          runCollectionNameBackfill(remoteOptions(), runner),
        ).rejects.toThrow(
          skipped === "keys"
            ? "verification failed"
            : "completion could not be verified",
        );
        expect(
          database
            .prepare("SELECT completed FROM collection_name_backfill")
            .get(),
        ).toEqual({ completed: 0 });
      } finally {
        database.close();
      }
    },
  );

  it.each([
    "private malformed read output",
    JSON.stringify([{ success: true, results: {} }]),
    JSON.stringify([{ success: false, results: [] }]),
    JSON.stringify([]),
  ])(
    "rejects invalid read output without executing writes (%#)",
    async (output) => {
      const runner = vi.fn().mockResolvedValue(output);
      await expect(
        runCollectionNameBackfill(remoteOptions(), runner),
      ).rejects.toThrow("Collection name backfill query returned invalid data");
      expect(runner).toHaveBeenCalledTimes(1);
      expect(runner.mock.calls[0][1]).toContain("--sql");
    },
  );

  it("refuses incomplete migrations before reading or changing catalog data", async () => {
    const runner = vi
      .fn()
      .mockResolvedValue(
        JSON.stringify([
          { success: true, results: { columns: ["name"], rows: [] } },
        ]),
      );
    await expect(runCollectionNameBackfill(options(), runner)).rejects.toThrow(
      "exact release migrations",
    );
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("rejects a catalog matching the checkout but not the packaged migration ledger", async () => {
    using release = mkdtempDisposableSync(
      resolve(tmpdir(), "backfill-release-"),
    );
    mkdirSync(resolve(release.path, "migrations"));
    writeFileSync(
      resolve(release.path, "migrations/0001_other.sql"),
      "SELECT 1;",
    );
    using database = createCatalogDatabase();
    const runner = vi.fn((_executable: string, args: string[]) =>
      Promise.resolve(queryOutput(database, args)),
    );
    vi.stubEnv("RELEASE_DIR", release.path);
    try {
      await expect(
        runCollectionNameBackfill(remoteOptions(), runner),
      ).rejects.toThrow("exact release migrations");
      expect(runner).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not expose failed command output", async () => {
    const runner = vi
      .fn()
      .mockRejectedValue(new Error("private provider/catalog values"));
    await expect(runCollectionNameBackfill(options(), runner)).rejects.toThrow(
      "Collection name backfill command failed; keep maintenance enabled",
    );
  });
});
