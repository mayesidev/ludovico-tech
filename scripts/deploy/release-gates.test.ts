import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCatalogDatabase } from "../../test/catalog-database";
import { deploymentWorkers } from "../../test/deployment-workers";
import { withDuplicateD1Id } from "../../test/duplicate-d1";
import {
  assertReleaseMigrationsApplied,
  assertTmdbRefreshIdle,
} from "../d1/d1-gates";
import {
  assertFamilyBondingInitialCatalog,
  assertFamilyBondingPopulated,
  assertTmdbRefreshDisabled,
  deploymentDatabaseId,
  isReleaseTag,
  runReleaseGate,
  validateDeploymentTarget,
  verifyDeployment,
  verifyMaintenanceDeployment,
} from "./release-gates";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

const stagingOrigin = `https://${deploymentWorkers.staging.domain}`;
const familyOrigin = `https://${deploymentWorkers["production-family-bonding"].domain}`;

describe("release input validation", () => {
  it("accepts only exact stable semantic-release tags", () => {
    expect(isReleaseTag("v0.2.3")).toBe(true);
    expect(isReleaseTag("v10.20.30")).toBe(true);
    for (const value of [
      "main",
      "v1.2",
      "v1.2.3-extra",
      "v1.2.3/other",
      "v01.2.3",
      "refs/tags/v1.2.3",
    ]) {
      expect(isReleaseTag(value)).toBe(false);
    }
  });

  it("requires the exact HTTPS origin for the deployment environment", () => {
    expect(
      validateDeploymentTarget(
        stagingOrigin,
        "v1.2.3",
        "a".repeat(40),
        "staging",
      ).origin,
    ).toBe(stagingOrigin);
    for (const baseUrl of [
      "http://movies.example.test",
      "https://user@movies.example.test",
      "https://movies.example.test/path",
    ]) {
      expect(() =>
        validateDeploymentTarget(baseUrl, "v1.2.3", "a".repeat(40), "staging"),
      ).toThrow();
    }
    expect(() =>
      validateDeploymentTarget(
        "https://unapproved.example.workers.dev",
        "v1.2.3",
        "a".repeat(40),
        "staging",
      ),
    ).toThrow("does not match");
    expect(
      validateDeploymentTarget(
        familyOrigin,
        "v1.2.3",
        "a".repeat(40),
        "production-family-bonding",
      ).origin,
    ).toBe(familyOrigin);
  });

  it("wires strict tag, target, and migration CLI commands", async () => {
    await expect(runReleaseGate(["validate-tag", "v1.2.3"])).resolves.toBe(
      undefined,
    );
    await expect(
      runReleaseGate(["validate-tag", "v1.2.3-extra"]),
    ).rejects.toThrow("Release tag is invalid");
    await expect(
      runReleaseGate([
        "validate-target",
        stagingOrigin,
        "v1.2.3",
        "a".repeat(40),
        "staging",
      ]),
    ).resolves.toBeUndefined();

    using workspace = mkdtempDisposableSync(join(tmpdir(), "release-gates-"));
    const directory = workspace.path;
    const report = join(directory, "applied.json");
    writeFileSync(join(directory, "0001_initial.sql"), "SELECT 1;\n");
    writeFileSync(
      report,
      JSON.stringify([
        { results: [{ name: "0001_initial.sql" }], success: true },
      ]),
    );
    await expect(
      runReleaseGate(["check-migrations", directory, report]),
    ).resolves.toBeUndefined();
    await expect(runReleaseGate(["unknown"])).rejects.toThrow("Usage:");
  });
});

describe("release migration gate", () => {
  const response = (names: string[]) => [
    {
      results: names.map((name) => ({ name })),
      success: true,
    },
  ];

  it("accepts an exact applied migration set", () => {
    expect(() =>
      assertReleaseMigrationsApplied(
        ["0001_initial.sql", "0002_next.sql"],
        response(["0002_next.sql", "0001_initial.sql"]),
      ),
    ).not.toThrow();
  });

  it("blocks migration sets that are behind, ahead, or malformed", () => {
    expect(() =>
      assertReleaseMigrationsApplied(
        ["0001_initial.sql", "0002_next.sql"],
        response(["0001_initial.sql"]),
      ),
    ).toThrow("1 pending release migration");
    expect(() =>
      assertReleaseMigrationsApplied(
        ["0001_initial.sql"],
        response(["0001_initial.sql", "0002_future.sql"]),
      ),
    ).toThrow("1 migration not present in release");
    expect(() => assertReleaseMigrationsApplied([], {})).toThrow();
    expect(() => assertReleaseMigrationsApplied([], response([]))).toThrow(
      "Release migration set is invalid",
    );
  });
});

describe("deployment database selection", () => {
  const { worker, databaseName, databaseId: id } = deploymentWorkers.staging;
  const buildConfig = (
    name: string,
    databaseName: string,
    databaseId: string = id,
  ) =>
    JSON.stringify({
      name,
      env: { DB: { type: "d1", name: databaseName, id: databaseId } },
    });

  it.each(Object.entries(deploymentWorkers))(
    "accepts only the configured database for %s",
    (target, { worker, databaseId, databaseName }) => {
      const valid = buildConfig(worker, databaseName, databaseId);
      expect(deploymentDatabaseId(valid, target)).toBe(databaseId);
      const other = target === "production" ? "staging" : "production";
      const swapped = buildConfig(
        worker,
        databaseName,
        deploymentWorkers[other].databaseId,
      );
      expect(() => deploymentDatabaseId(swapped, target)).toThrow(
        "target D1 database",
      );
    },
  );

  it.each([
    ["Worker", deploymentWorkers.production.worker, databaseName],
    ["database", worker, `${databaseName}-wrong`],
  ])(
    "rejects a mismatched %s name even with the correct D1 ID",
    (_, name, databaseName) => {
      const config = buildConfig(name, databaseName);
      expect(() => deploymentDatabaseId(config, "staging")).toThrow(
        "target D1 database",
      );
    },
  );

  it("rejects unknown IDs and missing or ambiguous D1 bindings", () => {
    for (const config of [
      buildConfig(worker, databaseName, "bad-id"),
      buildConfig(worker, databaseName, "6e577a86-176d-4121-b2cc-d05dd42813ad"),
      JSON.stringify({ name: worker, env: {} }),
      JSON.stringify({
        name: worker,
        env: {
          DB: { type: "d1", name: databaseName, id },
          EXTRA: { type: "d1", id: deploymentWorkers.production.databaseId },
        },
      }),
    ]) {
      expect(() => deploymentDatabaseId(config, "staging")).toThrow(
        "target D1 database",
      );
    }
  });
});

describe("migration preflight CLI", () => {
  const cf = vi.mocked(execFileSync);
  const family = "production-family-bonding";
  const movie =
    "INSERT INTO movies (id, title, added_at) VALUES ('old', 'Existing', '2026-08-01');";
  const collection = `INSERT INTO collections (id, name, name_key, created_at, updated_at)
    VALUES ('collection', 'Existing', 'existing', '2026-08-01', '2026-08-01');`;
  const selectMovie = "UPDATE now_showing SET movie_id = 'old' WHERE id = 1;";
  const disable = "UPDATE tmdb_refresh_schedule SET enabled = 0 WHERE id = 1;";
  const lease =
    "UPDATE tmdb_refresh_schedule SET lease_expires_at = '2099-01-01T00:00:00Z' WHERE id = 1;";
  const pending =
    "DELETE FROM d1_migrations WHERE id = (SELECT max(id) FROM d1_migrations);";

  beforeEach(() => {
    cf.mockReset();
  });

  const checkCompatibility = (
    target: keyof typeof deploymentWorkers = "staging",
    ...modes: string[]
  ) =>
    runReleaseGate([
      "check-migration-compatibility",
      "migrations",
      target,
      deploymentWorkers[target].databaseId,
      ...modes,
    ]);

  const preflight = (
    database: DatabaseSync,
    target: keyof typeof deploymentWorkers = "staging",
    ...modes: string[]
  ) => {
    const { databaseId } = deploymentWorkers[target];
    database.exec("PRAGMA query_only = ON");
    cf.mockImplementation((file, args = []) => {
      const [cli, resource, action, id, flag, sql] = args;
      if (
        file !== process.execPath ||
        cli !== resolve("node_modules/cf/bin/cf") ||
        resource !== "d1" ||
        action !== "query" ||
        id !== databaseId ||
        flag !== "--sql" ||
        args.length !== 6
      ) {
        throw new Error("Expected a query against the selected database");
      }
      return JSON.stringify([
        { success: true, results: database.prepare(sql).all() },
      ]);
    });
    return checkCompatibility(target, ...modes);
  };

  it("rejects duplicate UUIDs in direct preflight before querying D1", async () => {
    await withDuplicateD1Id(
      "production",
      deploymentWorkers.staging.databaseId,
      async () => {
        await expect(checkCompatibility()).rejects.toThrow("distinct D1 IDs");
        expect(cf).not.toHaveBeenCalled();
      },
    );
  });

  it("rejects another target's ID before querying D1", async () => {
    await expect(
      runReleaseGate([
        "check-migration-compatibility",
        "migrations",
        "staging",
        deploymentWorkers.production.databaseId,
      ]),
    ).rejects.toThrow("D1 database ID does not match staging");
    expect(cf).not.toHaveBeenCalled();
  });

  it("requires an explicit Family Bonding mode before any query", async () => {
    await expect(checkCompatibility(family)).rejects.toThrow("Usage:");
    await expect(checkCompatibility(family, "unknown")).rejects.toThrow(
      "Usage:",
    );
    expect(cf).not.toHaveBeenCalled();
  });

  it("permits first deployment and preparation but not activation on a fresh database", async () => {
    using database = new DatabaseSync(":memory:");
    database.exec(
      "CREATE TABLE _cf_metadata (id INTEGER PRIMARY KEY AUTOINCREMENT)",
    );
    await expect(preflight(database)).resolves.toBeUndefined();
    await expect(
      preflight(database, family, "prepare"),
    ).resolves.toBeUndefined();
    await expect(preflight(database, family, "activate")).rejects.toThrow(
      "already migrated",
    );
  });

  it("rejects an application database with no migration ledger", async () => {
    using database = createCatalogDatabase();
    database.exec("DROP TABLE d1_migrations");
    await expect(preflight(database)).rejects.toThrow(
      "application tables without a migration ledger",
    );
  });

  it("blocks a release missing an applied migration", async () => {
    using database = createCatalogDatabase();
    database.exec(
      "INSERT INTO d1_migrations (name) VALUES ('9999_future.sql')",
    );
    await expect(preflight(database)).rejects.toThrow(
      "1 migration not present in release",
    );
  });

  it("allows pending migrations on deploy but requires a complete ledger for activation", async () => {
    using database = createCatalogDatabase();
    database.exec(pending + movie + disable);
    await expect(preflight(database)).resolves.toBeUndefined();
    await expect(
      preflight(database, family, "deploy"),
    ).resolves.toBeUndefined();
    await expect(preflight(database, family, "activate")).rejects.toThrow(
      "already migrated",
    );
  });

  it("allows preparation to retry on an empty, idle catalog", async () => {
    using database = createCatalogDatabase();
    await expect(
      preflight(database, family, "prepare"),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["prepare", "an existing movie", movie, "not empty"],
    ["prepare", "a collection without movies", collection, "not empty"],
    ["prepare", "an active lease", lease, "active lease"],
    ["activate", "an empty catalog", disable, "not ready"],
    [
      "activate",
      "an existing selection",
      movie + disable + selectMovie,
      "not ready",
    ],
    ["activate", "refresh enabled", movie, "disabled"],
    ["activate", "an active lease", movie + disable + lease, "active lease"],
  ])("blocks %s with %s", async (mode, _, seed, error) => {
    using database = createCatalogDatabase();
    database.exec(seed);
    await expect(preflight(database, family, mode)).rejects.toThrow(error);
  });

  it("allows activation of a migrated, populated, idle catalog with refresh disabled", async () => {
    using database = createCatalogDatabase();
    database.exec(movie + disable);
    await expect(
      preflight(database, family, "activate"),
    ).resolves.toBeUndefined();
  });

  it("allows normal releases with an existing selection and refresh enabled", async () => {
    using database = createCatalogDatabase();
    database.exec(movie + selectMovie);
    await expect(
      preflight(database, family, "deploy"),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["invalid JSON", "unparseable", "returned invalid JSON"],
    [
      "an invalid row",
      '[{"success":true,"results":[{"name":null}]}]',
      "invalid row",
    ],
    ["a failed query", '[{"success":false,"results":[]}]', "query failed"],
  ])("rejects a migration query returning %s", async (_, output, error) => {
    cf.mockReturnValueOnce(output);
    await expect(checkCompatibility()).rejects.toThrow(error);
  });

  it("fails closed when cf exits nonzero", async () => {
    cf.mockImplementationOnce(() => {
      throw new Error("cf failed");
    });
    await expect(checkCompatibility()).rejects.toThrow(
      "preflight query failed",
    );
  });
});

describe("production refresh gate", () => {
  const response = (enabled: number, lease: string | null) => [
    {
      results: [{ enabled, lease_expires_at: lease }],
      success: true,
    },
  ];

  it("requires no active lease regardless of configured schedule state", () => {
    expect(() => assertTmdbRefreshIdle(response(0, null))).not.toThrow();
    expect(() => assertTmdbRefreshIdle(response(1, null))).not.toThrow();
    expect(() =>
      assertTmdbRefreshIdle(response(0, "2026-08-25T02:00:00.000Z")),
    ).toThrow("no active lease");
    expect(() => assertTmdbRefreshIdle([])).toThrow("invalid");
  });

  it("requires an idle disabled schedule during Family Bonding bootstrap", () => {
    expect(() => assertTmdbRefreshDisabled(response(0, null))).not.toThrow();
    expect(() => assertTmdbRefreshDisabled(response(1, null))).toThrow(
      "must be disabled",
    );
  });
});

describe("Family Bonding bootstrap gate", () => {
  const response = (overrides: Record<string, unknown> = {}) => [
    {
      results: [
        {
          has_collections: 0,
          has_movies: 1,
          has_ratings: 1,
          has_tmdb_links: 0,
          now_showing_movie_id: null,
          ...overrides,
        },
      ],
      success: true,
    },
  ];

  it("rejects a missing bootstrap response", () => {
    expect(() => assertFamilyBondingInitialCatalog([])).toThrow("invalid");
  });

  it("requires a populated catalog before any normal deployment", () => {
    expect(() => assertFamilyBondingPopulated(response())).not.toThrow();
    expect(() =>
      assertFamilyBondingPopulated(
        response({ now_showing_movie_id: "movie-1" }),
      ),
    ).not.toThrow();
    expect(() =>
      assertFamilyBondingPopulated(response({ has_movies: 0 })),
    ).toThrow("not populated");
  });
});

describe("deployed release verification", () => {
  const baseUrl = stagingOrigin;
  const releaseTag = "v1.2.3";
  const gitSha = "b".repeat(40);

  it("checks exact health metadata and the public catalog", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("not ready", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          environment: "staging",
          ok: true,
          version: releaseTag,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          movies: [],
          pagination: { page: 1, pageSize: 25 },
        }),
      );
    const sleep = vi.fn().mockResolvedValue(undefined);

    await verifyDeployment(
      fetcher,
      sleep,
      baseUrl,
      releaseTag,
      gitSha,
      "staging",
      2,
    );

    expect(sleep).toHaveBeenCalledWith(5_000);
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      new URL("/api/health", baseUrl),
      { cache: "no-store", redirect: "error" },
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      3,
      new URL(
        "/api/library?direction=asc&page=1&pageSize=25&search=&sort=title&status=all",
        baseUrl,
      ),
      { cache: "no-store", redirect: "error" },
    );
  });

  it("allows a bounded minute for a new release to reach the stable hostname", async () => {
    const previousRelease = {
      environment: "staging",
      ok: true,
      version: "v1.2.2",
    };
    const currentRelease = {
      environment: "staging",
      ok: true,
      version: releaseTag,
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json(previousRelease))
      .mockResolvedValueOnce(Response.json(previousRelease))
      .mockResolvedValueOnce(Response.json(previousRelease))
      .mockResolvedValueOnce(Response.json(previousRelease))
      .mockResolvedValueOnce(Response.json(previousRelease))
      .mockResolvedValueOnce(Response.json(previousRelease))
      .mockResolvedValueOnce(Response.json(currentRelease))
      .mockResolvedValueOnce(
        Response.json({
          movies: [],
          pagination: { page: 1, pageSize: 25 },
        }),
      );
    const sleep = vi.fn().mockResolvedValue(undefined);

    await verifyDeployment(
      fetcher,
      sleep,
      baseUrl,
      releaseTag,
      gitSha,
      "staging",
    );

    expect(sleep).toHaveBeenCalledTimes(6);
    expect(sleep).toHaveBeenCalledWith(5_000);
    expect(fetcher).toHaveBeenCalledTimes(8);
  });

  it("rejects conflicting commits from older releases after bounded retries", async () => {
    const fetcher = vi.fn().mockImplementation(() =>
      Promise.resolve(
        Response.json({
          commit: "c".repeat(40),
          environment: "staging",
          ok: true,
          version: releaseTag,
        }),
      ),
    );
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect(
      verifyDeployment(
        fetcher,
        sleep,
        baseUrl,
        releaseTag,
        gitSha,
        "staging",
        2,
      ),
    ).rejects.toThrow("health metadata");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed smoke responses", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(null));
    await expect(
      verifyDeployment(
        fetcher,
        vi.fn().mockResolvedValue(undefined),
        baseUrl,
        releaseTag,
        gitSha,
        "staging",
        1,
      ),
    ).rejects.toThrow("health response is invalid");
  });

  it("rejects an unknown deployment environment", async () => {
    await expect(
      verifyDeployment(
        vi.fn(),
        vi.fn(),
        baseUrl,
        releaseTag,
        gitSha,
        "development",
        1,
      ),
    ).rejects.toThrow("Deployment target is invalid");
  });

  it("verifies Family Bonding as a distinct target with production runtime metadata", async () => {
    const baseUrl = familyOrigin;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          environment: "production",
          ok: true,
          version: releaseTag,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          movies: [],
          pagination: { page: 1, pageSize: 25 },
        }),
      );

    await expect(
      verifyDeployment(
        fetcher,
        vi.fn(),
        baseUrl,
        releaseTag,
        gitSha,
        "production-family-bonding",
        1,
      ),
    ).resolves.toBeUndefined();
  });
});

describe("maintenance release verification", () => {
  const baseUrl = `https://${deploymentWorkers.production.domain}`;
  const releaseTag = "v5.0.3";
  const gitSha = "d".repeat(40);

  it("requires the exact release identity and blocks application routes", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          {
            environment: "production",
            maintenance: true,
            ok: false,
            version: releaseTag,
          },
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({ maintenance: true }, { status: 503 }),
      );

    await verifyMaintenanceDeployment(
      fetcher,
      vi.fn(),
      baseUrl,
      releaseTag,
      gitSha,
      "production",
      1,
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      new URL("/api/health", baseUrl),
      { cache: "no-store", redirect: "error" },
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      new URL(
        "/api/library?direction=asc&page=1&pageSize=25&search=&sort=title&status=all",
        baseUrl,
      ),
      { cache: "no-store", redirect: "error" },
    );
  });

  it("rejects a normal or mismatched deployment", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        environment: "production",
        ok: true,
        version: releaseTag,
      }),
    );
    await expect(
      verifyMaintenanceDeployment(
        fetcher,
        vi.fn(),
        baseUrl,
        releaseTag,
        gitSha,
        "production",
        1,
      ),
    ).rejects.toThrow("does not match release");
  });
});
