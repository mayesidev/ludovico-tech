import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertFamilyBondingEmpty,
  assertFamilyBondingInitialCatalog,
  assertFamilyBondingPopulated,
  assertReleaseMigrationsApplied,
  assertTmdbRefreshDisabled,
  assertTmdbRefreshIdle,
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

  it("requires an exact stable Node.js pin for deployments", async () => {
    const directory = mkdtempSync(join(tmpdir(), "release-node-"));
    const versionFile = join(directory, ".node-version");
    const command = ["validate-node-version", versionFile];

    try {
      await expect(runReleaseGate(command)).rejects.toThrow("ENOENT");
      writeFileSync(versionFile, "26.14.0\n");
      await expect(runReleaseGate(command)).resolves.toBeUndefined();
      for (const value of ["", "26", "^26.13.1", "lts/*", "26.13.1-rc.1"]) {
        writeFileSync(versionFile, `${value}\n`);
        await expect(runReleaseGate(command)).rejects.toThrow(
          "Deployment requires an exact stable Node.js pin",
        );
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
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

describe("migration preflight CLI", () => {
  const wrangler = vi.mocked(execFileSync);
  const ledger = "d1_migrations";
  const initial = "0001_initial.sql";
  const next = "0002_next.sql";
  const queryResult = (...names: string[]) =>
    JSON.stringify([
      { success: true, results: names.map((name) => ({ name })) },
    ]);

  beforeEach(() => wrangler.mockReset());

  const preflight = async (names: string[]) => {
    const directory = mkdtempSync(join(tmpdir(), "migration-preflight-"));
    try {
      for (const name of names) {
        writeFileSync(join(directory, name), "SELECT 1;\n");
      }
      await runReleaseGate([
        "check-migration-compatibility",
        directory,
        "production-family-bonding",
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };

  it("blocks an older release when the database has a newer applied migration", async () => {
    wrangler.mockReturnValueOnce(queryResult(ledger, "titles"));
    wrangler.mockReturnValueOnce(queryResult(initial, next));
    await expect(preflight([initial])).rejects.toThrow(
      "1 migration not present in release",
    );
    expect(wrangler).toHaveBeenCalledTimes(2);
    expect(wrangler).toHaveBeenLastCalledWith(
      "pnpm",
      [
        "exec",
        "wrangler",
        "d1",
        "execute",
        "DB",
        "--config",
        "wrangler.jsonc",
        "--remote",
        "--env",
        "production-family-bonding",
        "--command",
        "SELECT name FROM d1_migrations ORDER BY id",
        "--json",
      ],
      expect.objectContaining({ encoding: "utf8" }),
    );
  });

  it("allows pending release migrations", async () => {
    wrangler.mockReturnValueOnce(queryResult(ledger, "titles"));
    wrangler.mockReturnValueOnce(queryResult(initial));
    await expect(preflight([initial, next])).resolves.toBeUndefined();
  });

  it("allows a fresh database with no migration ledger", async () => {
    wrangler.mockReturnValueOnce(queryResult());
    await expect(preflight([initial])).resolves.toBeUndefined();
    expect(wrangler).toHaveBeenCalledTimes(1);
  });

  it("rejects an application database with no migration ledger", async () => {
    wrangler.mockReturnValueOnce(queryResult("titles"));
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
    wrangler.mockReturnValueOnce(queryResult(ledger));
    wrangler.mockReturnValueOnce(output);
    await expect(preflight([initial])).rejects.toThrow(error);
  });

  it("fails closed when Wrangler exits nonzero", async () => {
    wrangler.mockImplementationOnce(() => {
      throw new Error("Wrangler failed");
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
