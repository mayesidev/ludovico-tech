import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localDatabaseId } from "../../cloudflare.config";
import { createCatalogDatabase } from "../../test/catalog-database";
import { hostedTargets } from "../../test/deployment-workers";
import { d1OperatorScript } from "../d1/d1-operator";
import * as managed from "../deploy/managed-config";
import { buildCatalogImportPlan, parseCatalogCsv } from "./catalog-import-lib";
import {
  ImportOperatorError,
  executeCatalogImport,
  importPreflightSummary,
  parseImportOperatorArguments,
  type CommandRunner,
  type ImportOperatorOptions,
} from "./import-operator-lib";

const createPlan = (selected = false) => {
  const parsed =
    parseCatalogCsv(`title,collection,rating_score,rating_phrase,tmdb_id,now_showing
Private First,Saga,4,Good,,false
Private Second,Saga,,,42,${selected}
`);
  return buildCatalogImportPlan(
    parsed.movies,
    parsed.nowShowingTitle,
    "2026-08-25T12:00:00.000Z",
  );
};

const [remote, other] = hostedTargets;
const remoteOptions = (): ImportOperatorOptions => ({
  csvPath: "data/catalog.csv",
  database: remote.databaseId,
  environment: remote.target,
  execute: true,
  persistTo: null,
});

describe("catalog import input and target confirmation", () => {
  it("reports durable counts without private values", () => {
    expect(importPreflightSummary(createPlan())).toBe(
      "Preflight passed: 2 movies, 1 collection, 2 collection memberships, 1 rating, 1 TMDB link, Now Showing empty",
    );
    expect(importPreflightSummary(createPlan(true))).toContain(
      "Now Showing selected",
    );
  });

  it.each([
    [remote.target, remote.databaseName],
    [remote.target, other.databaseId],
    ["managed", remote.databaseId],
  ])(
    "rejects an unconfirmed import into %s using %s",
    (environment, database) => {
      expect(() =>
        parseImportOperatorArguments([
          "--environment",
          environment,
          "--database",
          database,
          "--csv",
          "data/catalog.csv",
        ]),
      ).toThrow("exact D1 UUID");
    },
  );

  it.each(hostedTargets)(
    "accepts the approved database for $target",
    ({ target: environment, databaseId }) => {
      expect(
        parseImportOperatorArguments([
          "--environment",
          environment,
          "--database",
          databaseId,
          "--csv",
          "data/catalog.csv",
        ]),
      ).toMatchObject({ database: databaseId, environment, execute: false });
    },
  );

  it("requires isolated persistence for local execution", () => {
    expect(() =>
      parseImportOperatorArguments([
        "--environment",
        "development",
        "--database",
        localDatabaseId,
        "--csv",
        "data/catalog.csv",
        "--execute",
      ]),
    ).toThrow("Development execution requires an isolated --persist-to");
  });
});

describe("catalog import execution", () => {
  let database: ReturnType<typeof createCatalogDatabase>;
  let files: string[];
  beforeEach(() => {
    database = createCatalogDatabase();
    files = [];
  });
  afterEach(() => database.close());

  const runner: CommandRunner = (_executable, args) => {
    if (
      args.includes("--local") ||
      args[args.indexOf("query") + 1] !== remote.databaseId ||
      args.some((argument) => argument.includes("Private"))
    ) {
      throw new Error("Wrong database target");
    }
    if (args[0] === d1OperatorScript) {
      const path = args[1];
      files.push(path);
      database.exec(readFileSync(path, "utf8"));
      return Promise.resolve(JSON.stringify([{ success: true }]));
    }
    const results = database.prepare(args[args.indexOf("--sql") + 1]).all();
    return Promise.resolve(JSON.stringify([{ success: true, results }]));
  };

  it("rejects a swapped DB ID before invoking any command", async () => {
    const settings = managed.managedSettings(remote.target);
    settings.env.DB.id = other.databaseId;
    const original = managed.managedWorker;
    const mock = vi
      .spyOn(managed, "managedWorker")
      .mockImplementation((target) =>
        target === remote.target
          ? { ...original(target), ...settings }
          : original(target),
      );
    const command = vi.fn();
    try {
      await expect(
        executeCatalogImport(createPlan(), remoteOptions(), command, vi.fn()),
      ).rejects.toThrow(`D1 database ID does not match ${remote.target}`);
      expect(command).not.toHaveBeenCalled();
    } finally {
      mock.mockRestore();
    }
  });

  it("rechecks the confirmed UUID before execution", async () => {
    const command = vi.fn();
    await expect(
      executeCatalogImport(
        createPlan(),
        { ...remoteOptions(), database: other.databaseId },
        command,
        vi.fn(),
      ),
    ).rejects.toThrow("Target configuration validation failed");
    expect(command).not.toHaveBeenCalled();
  });

  it("imports into an empty target, removes private files and logs only counts", async () => {
    const log = vi.fn();
    await executeCatalogImport(createPlan(), remoteOptions(), runner, log);
    expect(
      database.prepare("SELECT title FROM movies ORDER BY title").all(),
    ).toEqual([{ title: "Private First" }, { title: "Private Second" }]);
    expect(files.length).toBeGreaterThan(0);
    for (const path of files) expect(existsSync(path)).toBe(false);
    expect(JSON.stringify(log.mock.calls)).not.toContain("Private");
    expect(log).toHaveBeenLastCalledWith(
      "Verified 2 movies, 1 collection, 2 collection memberships, 1 rating, and 1 TMDB link",
    );
  });

  it("verifies the selected title and collection, not just row counts", async () => {
    const plan = createPlan(true);
    await executeCatalogImport(plan, remoteOptions(), runner, vi.fn());
    expect(
      database
        .prepare(
          `SELECT movies.title, collections.name FROM now_showing
      JOIN movies ON movies.id = now_showing.movie_id
      JOIN collection_memberships AS membership ON membership.movie_id = movies.id
      JOIN collections ON collections.id = membership.collection_id`,
        )
        .get(),
    ).toEqual({ title: "Private Second", name: "Saga" });
  });

  it("does not contact the database without --execute", async () => {
    const options = { ...remoteOptions(), execute: false };
    const runner = vi.fn<CommandRunner>();
    await executeCatalogImport(createPlan(), options, runner, vi.fn());
    expect(runner).not.toHaveBeenCalled();
  });

  it.each([
    ["DELETE FROM d1_migrations", "Migration verification failed"],
    [
      "INSERT INTO movies (id, title, added_at) VALUES ('old', 'Existing', '2026-08-01')",
      "not an empty migrated import target",
    ],
  ])("refuses to write to an unsafe target: %s", async (setup, message) => {
    database.exec(setup);
    await expect(
      executeCatalogImport(createPlan(), remoteOptions(), runner, vi.fn()),
    ).rejects.toThrow(message);
    expect(files).toHaveLength(0);
  });

  it("removes the temporary file and warns against retrying a failed write", async () => {
    database.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON movies
      BEGIN SELECT RAISE(ABORT, 'private write failure'); END`);
    await expect(
      executeCatalogImport(createPlan(), remoteOptions(), runner, vi.fn()),
    ).rejects.toThrow("do not rerun against this target");
    expect(files.length).toBeGreaterThan(0);
    for (const path of files) expect(existsSync(path)).toBe(false);
  });

  it("rejects a wrong Now Showing selection even when all counts match", async () => {
    const plan = createPlan(true);
    plan.statements.push(
      "UPDATE ratings SET movie_id = (SELECT id FROM movies WHERE title = 'Private Second');",
      "UPDATE now_showing SET movie_id = (SELECT id FROM movies WHERE title = 'Private First');",
    );
    await expect(
      executeCatalogImport(plan, remoteOptions(), runner, vi.fn()),
    ).rejects.toThrow("Post-import database verification failed; do not rerun");
  });

  it("does not expose command failure details", async () => {
    const runner = vi
      .fn<CommandRunner>()
      .mockRejectedValue(new Error("private command detail"));
    await expect(
      executeCatalogImport(createPlan(), remoteOptions(), runner, vi.fn()),
    ).rejects.toEqual(new ImportOperatorError("Migration verification failed"));
  });
});
