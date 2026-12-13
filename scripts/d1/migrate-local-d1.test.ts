import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { localDatabaseId } from "../../cloudflare.config";
import { migrateLocalD1 } from "./migrate-local-d1";

const cf = fileURLToPath(
  new URL("bin/cf", import.meta.resolve("cf/package.json")),
);

function query(databaseId: string, state: string, sql: string): unknown {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        cf,
        "d1",
        "raw",
        databaseId,
        "--local",
        "--persist-to",
        state,
        "--sql",
        sql,
      ],
      { encoding: "utf8" },
    ),
  );
}

it("copies the legacy D1 rows and migration ledger without altering either database on retry", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ludovico-d1-test-"));
  const source = join(directory, "legacy");
  const destination = join(directory, "new");
  try {
    query(
      "ludovico-tech-development-local",
      source,
      `
      CREATE TABLE catalog (title TEXT, detail BLOB);
      CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT, applied_at TEXT);
      INSERT INTO d1_migrations VALUES (1, '0001_initial.sql', '2026-01-01 00:00:00');
    `,
    );
    const databases = join(source, "v3/d1/miniflare-D1DatabaseObject");
    const [filename] = readdirSync(databases).filter((entry) =>
      /^[a-f0-9]{64}\.sqlite$/.test(entry),
    );
    expect(filename).toBeDefined();
    const sourceFile = join(databases, filename);
    const writer = new DatabaseSync(sourceFile);
    try {
      // Leave a committed BLOB and title in the WAL, outside the main file.
      writer.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA wal_autocheckpoint = 0;
        INSERT INTO catalog VALUES ('Legacy film', X'CAFE');
      `);
      const original = readFileSync(sourceFile);
      const originalWal = readFileSync(`${sourceFile}-wal`);

      await migrateLocalD1(source, destination);
      await expect(migrateLocalD1(source, destination)).rejects.toThrow(
        "Destination local D1 state already exists",
      );

      expect(readFileSync(sourceFile)).toEqual(original);
      expect(readFileSync(`${sourceFile}-wal`)).toEqual(originalWal);
      expect(
        query(
          localDatabaseId,
          destination,
          `
        SELECT title, hex(detail), id, name, applied_at FROM catalog, d1_migrations
      `,
        ),
      ).toMatchObject([
        {
          success: true,
          results: {
            rows: [
              [
                "Legacy film",
                "CAFE",
                1,
                "0001_initial.sql",
                "2026-01-01 00:00:00",
              ],
            ],
          },
        },
      ]);
    } finally {
      writer.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

it("rejects source state containing only an unrelated D1 database", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ludovico-d1-test-"));
  const source = join(directory, "legacy");
  const destination = join(directory, "new");
  try {
    query(localDatabaseId, source, "CREATE TABLE unrelated (id INTEGER)");
    await expect(migrateLocalD1(source, destination)).rejects.toThrow(
      "Legacy local D1 database file is missing",
    );
    expect(existsSync(destination)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
