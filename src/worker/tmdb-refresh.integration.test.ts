import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTmdbMetadataContractId } from "../shared/tmdb-metadata-contract";
import { TMDB_REFRESH_ATTRIBUTION } from "./attribution";
import type { AppEnv } from "./env";
import { createApp } from "./index";
import { refreshDueTmdbData } from "./tmdb-data";
import {
  claimTmdbRefresh,
  executeTmdbRefreshClaim,
  getTmdbRefreshOverview,
  getTmdbRefreshQueue,
  getTmdbRefreshRunStatus,
  getTmdbRefreshSummary,
  runTmdbRefresh,
} from "./tmdb-refresh";

const timestamp = "2026-08-24T01:30:00.000Z";

const bindings = () =>
  ({
    ...env,
    APP_ENV: "development",
    AUTH_MODE: "development",
    TMDB_READ_ACCESS_TOKEN: "test-tmdb-token",
  }) as AppEnv["Bindings"];

const refreshOverview = () =>
  getTmdbRefreshOverview(
    bindings(),
    {
      dateSearch: "",
      direction: "asc",
      page: 1,
      pageSize: 25,
      search: "",
      sort: "state",
      state: "all",
    },
    timestamp,
  );

const insertLinkedMovie = async () => {
  await env.DB.prepare(
    `INSERT INTO movies (id, title, added_at)
     VALUES ('scheduled-status', 'Library Title', ?)`,
  )
    .bind(timestamp)
    .run();
  await env.DB.prepare(
    `INSERT INTO movie_tmdb_data
     (movie_id, tmdb_id, refresh_after)
     VALUES ('scheduled-status', 42, '1970-01-01T00:00:00.000Z')`,
  ).run();
};

const insertUnlinkedMovie = async () => {
  await env.DB.prepare(
    `INSERT INTO movies (id, title, added_at)
     VALUES ('unlinked-status', 'Unlinked Title', ?)`,
  )
    .bind(timestamp)
    .run();
};

const tmdbResponse = () =>
  new Response(
    JSON.stringify({
      belongs_to_collection: null,
      credits: {
        cast: [{ id: 101, name: "Status Actor", order: 0 }],
        crew: [{ id: 201, job: "Director", name: "Status Director" }],
      },
      id: 42,
      poster_path: "/status.jpg",
      release_date: "2025-01-02",
      runtime: 125,
      title: "Provider Title",
    }),
    { status: 200 },
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("TMDB refresh operations", () => {
  it("does not expose the retired unbounded status endpoint", async () => {
    const response = await createApp().fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh"),
      bindings(),
    );

    expect(response.status).toBe(404);
  });

  it("does no provider work when the internal schedule is not due", async () => {
    await env.DB.prepare(
      "UPDATE tmdb_refresh_schedule SET next_run_at = ? WHERE id = 1",
    )
      .bind("2026-08-24T02:00:00.000Z")
      .run();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(runTmdbRefresh(bindings(), { timestamp })).resolves.toEqual({
      report: null,
      remaining: null,
      started: false,
    });
    await env.DB.prepare(
      `UPDATE tmdb_refresh_schedule
       SET enabled = 0, next_run_at = '1970-01-01T00:00:00.000Z'
       WHERE id = 1`,
    ).run();
    await expect(runTmdbRefresh(bindings(), { timestamp })).resolves.toEqual({
      report: null,
      remaining: null,
      started: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("purges hard-expired metadata even while automatic refresh is paused", async () => {
    await insertLinkedMovie();
    await env.DB.prepare(
      `UPDATE movie_tmdb_data SET
         title = 'Expired Provider Title',
         fetched_at = '2026-01-01T00:00:00.000Z',
         refresh_after = '2026-05-31T00:00:00.000Z',
         expires_at = '2026-06-25T00:00:00.000Z',
         last_refresh_status = 'failed',
         last_refresh_error = 'TMDB could not be reached'
       WHERE movie_id = 'scheduled-status'`,
    ).run();
    await env.DB.prepare(
      `UPDATE tmdb_refresh_schedule
       SET enabled = 0, next_run_at = '1970-01-01T00:00:00.000Z'
       WHERE id = 1`,
    ).run();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(runTmdbRefresh(bindings(), { timestamp })).resolves.toEqual({
      report: null,
      remaining: null,
      started: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await env.DB.prepare(
        `SELECT title, tmdb_id, expired_at
         FROM movie_tmdb_data WHERE movie_id = 'scheduled-status'`,
      ).first(),
    ).toEqual({ expired_at: timestamp, title: null, tmdb_id: 42 });

    const status = await refreshOverview();
    expect(status.queue.items[0]).toMatchObject({
      lastError: "TMDB could not be reached",
      movieId: "scheduled-status",
      state: "expired",
    });
    expect(status.summary.counts).toMatchObject({ failed: 0, pending: 1 });
  });

  it("atomically prevents overlapping scheduled and manual claims", async () => {
    const [first, second] = await Promise.all([
      claimTmdbRefresh(bindings(), false, timestamp),
      claimTmdbRefresh(bindings(), true, timestamp),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);
  });

  it("persists run and per-title status after a bounded refresh", async () => {
    await insertLinkedMovie();
    await insertUnlinkedMovie();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(tmdbResponse()));
    const claim = await claimTmdbRefresh(bindings(), true, timestamp);
    expect(claim).not.toBeNull();

    await expect(
      executeTmdbRefreshClaim(bindings(), claim!),
    ).resolves.toMatchObject({
      remaining: 0,
      report: { attempted: 1, failed: 0, refreshed: 1 },
      started: true,
    });

    const status = await refreshOverview();
    expect(status.summary.counts).toEqual({
      current: 1,
      failed: 0,
      linked: 1,
      pending: 0,
      total: 2,
      unlinked: 1,
    });
    expect(status.summary.schedule).toMatchObject({
      intervalMinutes: 360,
      lastAttempted: 1,
      lastFailed: 0,
      lastProcessingRetried: false,
      lastProcessingRowsRead: expect.any(Number) as unknown,
      lastProcessingRowsWritten: expect.any(Number) as unknown,
      lastRefreshed: 1,
      lastRemaining: 0,
      nextRunAt: "2026-08-24T07:30:00.000Z",
      running: false,
    });
    expect(status.summary.schedule.lastProcessingRowsRead).toBeGreaterThan(0);
    expect(status.summary.schedule.lastProcessingRowsWritten).toBeGreaterThan(
      0,
    );
    expect(status.queue.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lastAttemptAt: timestamp,
          lastResult: "succeeded",
          movieId: "scheduled-status",
          state: "current",
          title: "Library Title",
          tmdbId: 42,
        }),
        expect.objectContaining({
          movieId: "unlinked-status",
          state: "unlinked",
          title: "Unlinked Title",
          tmdbId: null,
        }),
      ]),
    );
  });

  it("refreshes a mismatched contract even before its time window is due", async () => {
    await env.DB.prepare(
      `INSERT INTO movies (id, title, added_at)
       VALUES ('stale-contract', 'Stale Contract', ?)`,
    )
      .bind(timestamp)
      .run();
    await env.DB.prepare(
      `INSERT INTO movie_tmdb_data
       (movie_id, tmdb_id, fetched_at, refresh_after, expires_at, contract_id)
       VALUES ('stale-contract', 42, ?, '2027-01-20T00:00:00.000Z',
               '2027-02-20T00:00:00.000Z', ?)`,
    )
      .bind(timestamp, `sha256:${"b".repeat(64)}`)
      .run();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(tmdbResponse()));

    const before = await getTmdbRefreshQueue(
      bindings(),
      {
        dateSearch: "",
        direction: "asc",
        page: 1,
        pageSize: 25,
        search: "",
        sort: "state",
        state: "all",
      },
      timestamp,
    );
    expect(before.items[0]).toMatchObject({
      movieId: "stale-contract",
      state: "contract_stale",
    });
    await expect(
      refreshDueTmdbData(bindings(), timestamp),
    ).resolves.toMatchObject({ attempted: 1, failed: 0, refreshed: 1 });
    expect(
      await env.DB.prepare(
        "SELECT contract_id FROM movie_tmdb_data WHERE movie_id = 'stale-contract'",
      ).first(),
    ).toEqual({ contract_id: await getTmdbMetadataContractId() });
  });

  it("separates global refresh summary from the paginated title queue", async () => {
    const movies = Array.from({ length: 30 }, (_, index) => ({
      id: `queue-movie-${String(index).padStart(2, "0")}`,
      title: `Queue Movie ${String(index).padStart(2, "0")}`,
    }));
    await env.DB.batch(
      movies.map((movie) =>
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES (?, ?, ?)`,
        ).bind(movie.id, movie.title, timestamp),
      ),
    );
    await env.DB.prepare(
      `INSERT INTO movie_tmdb_data
       (movie_id, tmdb_id, fetched_at, refresh_after, expires_at, contract_id)
       VALUES (?, 90210, ?, '2027-01-20T18:45:00.000Z', '2027-02-20T18:45:00.000Z', ?)`,
    )
      .bind(
        movies[29].id,
        "2026-08-23T18:45:00.000Z",
        await getTmdbMetadataContractId(),
      )
      .run();

    const summary = await getTmdbRefreshSummary(bindings(), timestamp);
    expect(summary.counts).toEqual({
      current: 1,
      failed: 0,
      linked: 1,
      pending: 0,
      total: 30,
      unlinked: 29,
    });
    const firstPage = await getTmdbRefreshQueue(
      bindings(),
      {
        dateSearch: "",
        direction: "asc",
        page: 1,
        pageSize: 25,
        search: "",
        sort: "title",
        state: "all",
      },
      timestamp,
    );
    expect(firstPage.pagination).toEqual({
      page: 1,
      pageSize: 25,
      total: 30,
      totalPages: 2,
    });
    expect(firstPage.items).toHaveLength(25);

    const currentPage = await getTmdbRefreshQueue(
      bindings(),
      {
        dateSearch: "",
        direction: "asc",
        page: 1,
        pageSize: 25,
        search: "",
        sort: "title",
        state: "current",
      },
      timestamp,
    );
    expect(currentPage.pagination.total).toBe(1);
    expect(currentPage.items[0].movieId).toBe(movies[29].id);

    const unlinkedPage = await getTmdbRefreshQueue(
      bindings(),
      {
        dateSearch: "",
        direction: "asc",
        page: 1,
        pageSize: 25,
        search: "",
        sort: "title",
        state: "unlinked",
      },
      timestamp,
    );
    expect(unlinkedPage.pagination.total).toBe(29);

    const overview = await getTmdbRefreshOverview(
      bindings(),
      {
        dateSearch: "",
        direction: "asc",
        page: 2,
        pageSize: 25,
        search: "",
        sort: "state",
        state: "all",
      },
      timestamp,
    );
    expect(overview.summary).toEqual(summary);
    expect(overview.queue.pagination).toEqual({
      page: 2,
      pageSize: 25,
      total: 30,
      totalPages: 2,
    });
    expect(overview.queue.items).toHaveLength(5);
    expect(
      overview.queue.items
        .slice(0, 4)
        .every((item) => item.state === "unlinked"),
    ).toBe(true);
    expect(overview.queue.items[4]).toMatchObject({
      movieId: movies[29].id,
      state: "current",
    });

    const descendingOverview = await getTmdbRefreshOverview(
      bindings(),
      {
        dateSearch: "",
        direction: "desc",
        page: 1,
        pageSize: 25,
        search: "",
        sort: "state",
        state: "all",
      },
      timestamp,
    );
    expect(descendingOverview.queue.items[0]).toMatchObject({
      movieId: movies[29].id,
      state: "current",
    });
    expect(
      descendingOverview.queue.items
        .slice(1)
        .every((item) => item.state === "unlinked"),
    ).toBe(true);

    const dateResult = await getTmdbRefreshQueue(
      bindings(),
      {
        dateSearch: "2026-08-23T18:45:00.000Z",
        direction: "asc",
        page: 2,
        pageSize: 25,
        search: "Aug 23, 2026, 1:45 PM",
        sort: "fetchedAt",
        state: "all",
      },
      timestamp,
    );
    expect(dateResult.pagination).toMatchObject({ page: 1, total: 1 });
    expect(dateResult.items[0]).toMatchObject({
      contractId: await getTmdbMetadataContractId(),
      movieId: movies[29].id,
      state: "current",
      tmdbId: 90210,
    });

    const contractResult = await getTmdbRefreshQueue(
      bindings(),
      {
        dateSearch: "",
        direction: "asc",
        page: 1,
        pageSize: 25,
        search: (await getTmdbMetadataContractId()).slice(7, 15),
        sort: "contractId",
        state: "all",
      },
      timestamp,
    );
    expect(contractResult.pagination.total).toBe(1);
    expect(contractResult.items[0].movieId).toBe(movies[29].id);

    const queueResponse = await createApp().fetch(
      new Request(
        "https://ludovico-tech.test/api/tmdb-refresh/items?page=2&pageSize=25&sort=title",
      ),
      bindings(),
    );
    expect(queueResponse.status).toBe(200);
    expect(await queueResponse.json()).toMatchObject({
      pagination: { page: 2, pageSize: 25, total: 30, totalPages: 2 },
    });

    const invalidResponse = await createApp().fetch(
      new Request(
        "https://ludovico-tech.test/api/tmdb-refresh/items?pageSize=10",
      ),
      bindings(),
    );
    expect(invalidResponse.status).toBe(400);
  });

  it("keeps rate-limited work visible and eligible for retry", async () => {
    await insertLinkedMovie();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 429 })),
    );

    await expect(
      runTmdbRefresh(bindings(), { force: true, timestamp }),
    ).resolves.toMatchObject({
      remaining: 1,
      report: { attempted: 1, failed: 1, rateLimited: true, refreshed: 0 },
    });
    const status = await refreshOverview();
    expect(status.summary.schedule).toMatchObject({
      lastFailed: 1,
      lastRateLimited: true,
      lastRemaining: 1,
    });
    expect(status.queue.items[0]).toMatchObject({
      lastError: null,
      lastResult: null,
      state: "never_fetched",
    });
  });

  it("reports a shared provider failure as the run-level error", async () => {
    await insertLinkedMovie();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      runTmdbRefresh(bindings(), { force: true, timestamp }),
    ).resolves.toMatchObject({
      remaining: 1,
      report: {
        attempted: 1,
        failed: 1,
        haltedReason: "TMDB credentials were rejected (HTTP 401)",
        refreshed: 0,
      },
    });
    const status = await refreshOverview();
    expect(status.summary.schedule).toMatchObject({
      lastError: "TMDB credentials were rejected (HTTP 401)",
      lastFailed: 1,
      lastRemaining: 1,
    });
    expect(status.queue.items[0]).toMatchObject({
      lastError: null,
      lastResult: null,
      state: "never_fetched",
    });
  });

  it("runs immediately through the authenticated application endpoint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(timestamp));
    await insertLinkedMovie();
    await env.DB.prepare(
      `UPDATE tmdb_refresh_schedule
       SET enabled = 0, next_run_at = '2026-08-25T00:00:00.000Z'
       WHERE id = 1`,
    ).run();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(tmdbResponse()));
    const executionContext = createExecutionContext();
    const response = await createApp().fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/run", {
        method: "POST",
      }),
      bindings(),
      executionContext,
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ started: true });
    await waitOnExecutionContext(executionContext);

    const statusResponse = await createApp().fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/overview"),
      bindings(),
    );
    const status = (
      await statusResponse.json<{
        summary: {
          counts: { current: number; pending: number };
          schedule: {
            enabled: boolean;
            lastRefreshed: number;
            nextRunAt: string;
            running: boolean;
          };
        };
      }>()
    ).summary;
    expect(statusResponse.status).toBe(200);
    expect(status).toMatchObject({
      counts: { current: 1, pending: 0 },
      schedule: {
        enabled: false,
        lastRefreshed: 1,
        nextRunAt: "2026-08-24T07:30:00.000Z",
        running: false,
      },
    });
    await expect(
      getTmdbRefreshRunStatus(bindings(), timestamp),
    ).resolves.toEqual({ schedule: status.schedule });
    const runStatusResponse = await createApp().fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/run-status"),
      bindings(),
    );
    expect(runStatusResponse.status).toBe(200);
    expect(await runStatusResponse.json()).toEqual({
      schedule: status.schedule,
    });
    expect(
      await env.DB.prepare(
        "SELECT updated_by FROM tmdb_refresh_schedule WHERE id = 1",
      ).first(),
    ).toEqual({ updated_by: TMDB_REFRESH_ATTRIBUTION });
    expect(
      await env.DB.prepare(
        "SELECT updated_by FROM movie_tmdb_data WHERE movie_id = 'scheduled-status'",
      ).first(),
    ).toEqual({ updated_by: TMDB_REFRESH_ATTRIBUTION });
  });

  it("queues one current title for refetch without changing stored metadata", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(timestamp));
    await insertLinkedMovie();
    const contractId = await getTmdbMetadataContractId();
    const fetchedAt = "2026-08-23T01:30:00.000Z";
    const expiresAt = "2027-02-14T01:30:00.000Z";
    const originalRefreshAfter = "2027-01-20T01:30:00.000Z";
    await env.DB.prepare(
      `UPDATE movie_tmdb_data SET
         title = 'Stored Provider Title',
         fetched_at = ?,
         refresh_after = ?,
         expires_at = ?,
         contract_id = ?,
         last_refresh_status = 'succeeded'
       WHERE movie_id = 'scheduled-status'`,
    )
      .bind(fetchedAt, originalRefreshAfter, expiresAt, contractId)
      .run();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const app = createApp();

    const queued = await app.fetch(
      new Request(
        "https://ludovico-tech.test/api/tmdb-refresh/items/scheduled-status/refetch",
        { method: "POST" },
      ),
      bindings(),
    );

    expect(queued.status).toBe(200);
    expect(await queued.json()).toEqual({
      alreadyQueued: false,
      queued: true,
      refreshAfter: timestamp,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(
      await env.DB.prepare(
        `SELECT title, fetched_at, refresh_after, expires_at, contract_id,
                last_refresh_status, updated_by
         FROM movie_tmdb_data
         WHERE movie_id = 'scheduled-status'`,
      ).first(),
    ).toEqual({
      contract_id: contractId,
      expires_at: expiresAt,
      fetched_at: fetchedAt,
      last_refresh_status: "succeeded",
      refresh_after: timestamp,
      title: "Stored Provider Title",
      updated_by: expect.any(String) as unknown,
    });

    const repeated = await app.fetch(
      new Request(
        "https://ludovico-tech.test/api/tmdb-refresh/items/scheduled-status/refetch",
        { method: "POST" },
      ),
      bindings(),
    );
    expect(await repeated.json()).toEqual({
      alreadyQueued: true,
      queued: true,
      refreshAfter: timestamp,
    });
    expect(
      await env.DB.prepare(
        `SELECT updated_by FROM movie_tmdb_data
         WHERE movie_id = 'scheduled-status'`,
      ).first(),
    ).toEqual({ updated_by: expect.any(String) as unknown });

    await insertUnlinkedMovie();
    for (const movieId of ["unlinked-status", "missing-status"]) {
      const missing = await app.fetch(
        new Request(
          `https://ludovico-tech.test/api/tmdb-refresh/items/${movieId}/refetch`,
          { method: "POST" },
        ),
        bindings(),
      );
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({
        error: "TMDB-linked title not found",
      });
    }
  });

  it("attributes automatic refresh schedule controls", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(timestamp));
    const app = createApp();
    const pause = await app.fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/schedule", {
        body: JSON.stringify({ enabled: false }),
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
      }),
      bindings(),
    );

    expect(pause.status).toBe(200);
    expect(await pause.json()).toEqual({ updated: true });
    expect(
      await env.DB.prepare(
        "SELECT enabled FROM tmdb_refresh_schedule WHERE id = 1",
      ).first(),
    ).toEqual({ enabled: 0 });

    const resume = await app.fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/schedule", {
        body: JSON.stringify({ enabled: true }),
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
      }),
      bindings(),
    );
    expect(resume.status).toBe(200);
    expect(await resume.json()).toEqual({ updated: true });

    const invalid = await app.fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/schedule", {
        body: JSON.stringify({ intervalMinutes: 16 }),
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
      }),
      bindings(),
    );
    expect(invalid.status).toBe(400);

    await env.DB.prepare(
      `UPDATE tmdb_refresh_schedule
       SET last_completed_at = '2026-08-24T01:00:00.000Z' WHERE id = 1`,
    ).run();
    const update = await app.fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/schedule", {
        body: JSON.stringify({ batchSize: 50, intervalMinutes: 720 }),
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
      }),
      bindings(),
    );
    expect(update.status).toBe(200);
    expect(await update.json()).toEqual({ updated: true });
    expect(
      await env.DB.prepare(
        `SELECT batch_size, enabled, interval_minutes, next_run_at, updated_by
         FROM tmdb_refresh_schedule WHERE id = 1`,
      ).first(),
    ).toEqual({
      batch_size: 50,
      enabled: 1,
      interval_minutes: 720,
      next_run_at: "2026-08-24T13:00:00.000Z",
      updated_by: expect.any(String) as unknown,
    });
  });

  it("keeps a frequency change overdue when its completion anchor is old", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(timestamp));
    await env.DB.prepare(
      `UPDATE tmdb_refresh_schedule
       SET last_completed_at = '2026-08-22T01:30:00.000Z',
           next_run_at = '2026-08-30T00:00:00.000Z'
       WHERE id = 1`,
    ).run();

    const response = await createApp().fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/schedule", {
        body: JSON.stringify({ intervalMinutes: 720 }),
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
      }),
      bindings(),
    );

    expect(response.status).toBe(200);
    expect(
      await env.DB.prepare(
        `SELECT interval_minutes, lease_expires_at, next_run_at
         FROM tmdb_refresh_schedule WHERE id = 1`,
      ).first(),
    ).toEqual({
      interval_minutes: 720,
      lease_expires_at: null,
      next_run_at: "2026-08-22T13:30:00.000Z",
    });
  });

  it("keeps a never-completed schedule immediately due after a frequency change", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(timestamp));
    await env.DB.prepare(
      `UPDATE tmdb_refresh_schedule
       SET last_completed_at = NULL,
           next_run_at = '2026-08-30T00:00:00.000Z'
       WHERE id = 1`,
    ).run();

    const response = await createApp().fetch(
      new Request("https://ludovico-tech.test/api/tmdb-refresh/schedule", {
        body: JSON.stringify({ intervalMinutes: 720 }),
        headers: { "Content-Type": "application/json" },
        method: "PATCH",
      }),
      bindings(),
    );

    expect(response.status).toBe(200);
    expect(
      await env.DB.prepare(
        `SELECT interval_minutes, lease_expires_at, next_run_at
         FROM tmdb_refresh_schedule WHERE id = 1`,
      ).first(),
    ).toEqual({
      interval_minutes: 720,
      lease_expires_at: null,
      next_run_at: "1970-01-01T12:00:00.000Z",
    });
  });
});
