import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertFamilyBondingEmpty,
  assertFamilyBondingInitialCatalog,
  assertFamilyBondingPopulated,
  assertReleaseMigrationsApplied,
  assertTmdbRefreshDisabled,
  assertTmdbRefreshIdle,
  deploymentDatabaseId,
  deploymentTarget,
  isReleaseTag,
  runReleaseGate,
  validateDeploymentTarget,
  verifyDeployment,
  verifyMaintenanceDeployment,
} from "./release-gates";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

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
        "https://staging.ludovicotech.com",
        "v1.2.3",
        "a".repeat(40),
        "staging",
      ).origin,
    ).toBe("https://staging.ludovicotech.com");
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
        "https://ludovico-tech-staging.mayesidev.workers.dev",
        "v1.2.3",
        "a".repeat(40),
        "staging",
      ),
    ).toThrow("does not match");
    expect(
      validateDeploymentTarget(
        "https://familybonding.ludovicotech.com",
        "v1.2.3",
        "a".repeat(40),
        "production-family-bonding",
      ).origin,
    ).toBe("https://familybonding.ludovicotech.com");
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
        "https://staging.ludovicotech.com",
        "v1.2.3",
        "a".repeat(40),
        "staging",
      ]),
    ).resolves.toBeUndefined();

    const directory = mkdtempSync(join(tmpdir(), "release-gates-"));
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
  const worker = "ludovico-tech-staging";
  const id = deploymentTarget("staging").databaseId;
  const buildConfig = (
    name: string,
    databaseName = name,
    databaseId: string = id,
  ) =>
    JSON.stringify({
      name,
      env: { DB: { type: "d1", name: databaseName, id: databaseId } },
    });

  const targets = ["staging", "production", "production-family-bonding"];
  it.each(targets)("accepts only the pinned database for %s", (target) => {
    const expected = deploymentTarget(target);
    const valid = buildConfig(
      expected.worker,
      expected.worker,
      expected.databaseId,
    );
    expect(deploymentDatabaseId(valid, target)).toBe(expected.databaseId);
    for (const candidate of targets.filter((name) => name !== target)) {
      const config = buildConfig(
        expected.worker,
        expected.worker,
        deploymentTarget(candidate).databaseId,
      );
      expect(() => deploymentDatabaseId(config, target)).toThrow(
        "target D1 database",
      );
    }
  });

  it("rejects wrong names, unknown IDs and ambiguous D1 bindings", () => {
    for (const config of [
      buildConfig("ludovico-tech-production"),
      buildConfig(worker, "ludovico-tech-production"),
      buildConfig(worker, worker, "bad-id"),
      buildConfig(worker, worker, "6e577a86-176d-4121-b2cc-d05dd42813ad"),
      JSON.stringify({ name: worker, env: {} }),
      JSON.stringify({
        name: worker,
        env: {
          DB: { type: "d1", name: worker, id },
          EXTRA: { type: "d1", id: deploymentTarget("production").databaseId },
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
  const databaseId = deploymentTarget("staging").databaseId;
  const ledger = "d1_migrations";
  const initial = "0001_initial.sql";
  const next = "0002_next.sql";
  const queryResult = (...names: string[]) =>
    JSON.stringify([
      { success: true, results: names.map((name) => ({ name })) },
    ]);

  beforeEach(() => cf.mockReset());

  const preflight = async (
    names: string[],
    selectedId: string = databaseId,
    target = "staging",
    ...modes: string[]
  ) => {
    const directory = mkdtempSync(join(tmpdir(), "migration-preflight-"));
    try {
      for (const name of names) {
        writeFileSync(join(directory, name), "SELECT 1;\n");
      }
      await runReleaseGate([
        "check-migration-compatibility",
        directory,
        target,
        selectedId,
        ...modes,
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  const familyPreflight = (...modes: string[]) => {
    const target = "production-family-bonding";
    return preflight(
      [initial],
      deploymentTarget(target).databaseId,
      target,
      ...modes,
    );
  };

  const existingCatalog = (overrides: Record<string, unknown>) => {
    cf.mockReturnValueOnce(
      queryResult(ledger, "movies", "tmdb_refresh_schedule"),
    );
    cf.mockReturnValueOnce(queryResult(initial));
    cf.mockReturnValueOnce(
      JSON.stringify([
        {
          success: true,
          results: [
            {
              enabled: 0,
              lease_expires_at: null,
              has_movies: 0,
              has_collections: 0,
              has_ratings: 0,
              has_tmdb_links: 0,
              now_showing_movie_id: null,
              ...overrides,
            },
          ],
        },
      ]),
    );
  };

  it("requires an explicit Family Bonding mode before any query", async () => {
    await expect(familyPreflight()).rejects.toThrow("Usage:");
    await expect(familyPreflight("unknown")).rejects.toThrow("Usage:");
    expect(cf).not.toHaveBeenCalled();
  });

  it("allows initial preparation and an empty, idle retry", async () => {
    cf.mockReturnValueOnce(queryResult());
    await expect(familyPreflight("prepare")).resolves.toBeUndefined();
    existingCatalog({ enabled: 1 });
    await expect(familyPreflight("prepare")).resolves.toBeUndefined();
  });

  it.each([
    ["prepare", { has_movies: 1 }, "not empty"],
    ["prepare", { lease_expires_at: "occupied" }, "active lease"],
    ["activate", { has_movies: 0 }, "not ready"],
    ["activate", { has_movies: 1, enabled: 1 }, "disabled"],
    [
      "activate",
      { has_movies: 1, lease_expires_at: "occupied" },
      "active lease",
    ],
  ] as const)(
    "blocks %s for unsafe state %j before maintenance",
    async (mode, state, error) => {
      existingCatalog(state);
      await expect(familyPreflight(mode)).rejects.toThrow(error);
      expect(
        cf.mock.calls.map(([, args]) => (args as string[]).at(-1)),
      ).toEqual([
        expect.stringMatching(/^SELECT name FROM sqlite_master/),
        expect.stringMatching(/^SELECT name FROM d1_migrations/),
        expect.stringMatching(/^SELECT enabled, lease_expires_at/),
      ]);
    },
  );

  it("only activates an already migrated, populated, disabled target", async () => {
    cf.mockReturnValueOnce(queryResult());
    await expect(familyPreflight("activate")).rejects.toThrow(
      "already migrated",
    );
    existingCatalog({ has_movies: 1 });
    await expect(familyPreflight("activate")).resolves.toBeUndefined();
  });

  it("keeps normal Family Bonding releases independent of bootstrap checks", async () => {
    cf.mockReturnValueOnce(queryResult(ledger, "movies"));
    cf.mockReturnValueOnce(queryResult(initial));
    await expect(familyPreflight("deploy")).resolves.toBeUndefined();
    expect(cf).toHaveBeenCalledTimes(2);
  });

  it("rejects another target's ID before querying D1", async () => {
    await expect(
      preflight([initial], deploymentTarget("production").databaseId),
    ).rejects.toThrow("D1 database ID does not match staging");
    expect(cf).not.toHaveBeenCalled();
  });

  it("blocks an older release when the database has a newer applied migration", async () => {
    cf.mockReturnValueOnce(queryResult(ledger, "titles"));
    cf.mockReturnValueOnce(queryResult(initial, next));
    await expect(preflight([initial])).rejects.toThrow(
      "1 migration not present in release",
    );
    expect(cf).toHaveBeenCalledTimes(2);
    expect(cf).toHaveBeenLastCalledWith(
      process.execPath,
      [
        resolve("node_modules/cf/bin/cf"),
        "d1",
        "query",
        databaseId,
        "--sql",
        "SELECT name FROM d1_migrations ORDER BY id",
      ],
      expect.objectContaining({ encoding: "utf8" }),
    );
  });

  it("allows pending release migrations", async () => {
    cf.mockReturnValueOnce(queryResult(ledger, "titles"));
    cf.mockReturnValueOnce(queryResult(initial));
    await expect(preflight([initial, next])).resolves.toBeUndefined();
  });

  it("allows a fresh database with no migration ledger", async () => {
    cf.mockReturnValueOnce(queryResult());
    await expect(preflight([initial])).resolves.toBeUndefined();
    expect(cf).toHaveBeenCalledTimes(1);
  });

  it("rejects an application database with no migration ledger", async () => {
    cf.mockReturnValueOnce(queryResult("titles"));
    await expect(preflight([initial])).rejects.toThrow(
      "application tables without a migration ledger",
    );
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
    cf.mockReturnValueOnce(queryResult(ledger));
    cf.mockReturnValueOnce(output);
    await expect(preflight([initial])).rejects.toThrow(error);
  });

  it("fails closed when cf exits nonzero", async () => {
    cf.mockImplementationOnce(() => {
      throw new Error("cf failed");
    });
    await expect(preflight([initial])).rejects.toThrow(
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

  it("requires a populated catalog with no initial selection", () => {
    expect(() => assertFamilyBondingInitialCatalog(response())).not.toThrow();
    expect(() =>
      assertFamilyBondingInitialCatalog(response({ has_movies: 0 })),
    ).toThrow("not ready");
    expect(() =>
      assertFamilyBondingInitialCatalog(
        response({ now_showing_movie_id: "movie-1" }),
      ),
    ).toThrow("not ready");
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

  it("requires an empty initial import target", () => {
    expect(() =>
      assertFamilyBondingEmpty(
        response({
          has_movies: 0,
          has_ratings: 0,
        }),
      ),
    ).not.toThrow();
    expect(() => assertFamilyBondingEmpty(response())).toThrow("not empty");
  });
});

describe("deployed release verification", () => {
  const baseUrl = "https://staging.ludovicotech.com";
  const releaseTag = "v1.2.3";
  const gitSha = "b".repeat(40);

  it("checks exact health metadata and the public catalog", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("not ready", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          commit: gitSha,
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
      commit: "c".repeat(40),
      environment: "staging",
      ok: true,
      version: "v1.2.2",
    };
    const currentRelease = {
      commit: gitSha,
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

  it("fails after bounded mismatches without calling a real network", async () => {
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
        "preview",
        1,
      ),
    ).rejects.toThrow("Deployment target is invalid");
  });

  it("verifies Family Bonding as a distinct target with production runtime metadata", async () => {
    const baseUrl = "https://familybonding.ludovicotech.com";
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          commit: gitSha,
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
  const baseUrl = "https://ludovicotech.com";
  const releaseTag = "v5.0.3";
  const gitSha = "d".repeat(40);

  it("requires the exact release identity and blocks application routes", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          {
            commit: gitSha,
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
        commit: gitSha,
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
