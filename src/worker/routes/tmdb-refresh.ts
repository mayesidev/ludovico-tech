import { zValidator } from "@hono/zod-validator";
import type { Hono } from "hono";
import { z } from "zod";
import { getTmdbMetadataContractId } from "../../shared/tmdb-metadata-contract";
import type { AppEnv } from "../env";
import { now } from "../env";
import { mutationUser } from "../middleware";
import {
  claimTmdbRefresh,
  executeTmdbRefreshClaim,
  getTmdbRefreshOverview,
  getTmdbRefreshQueue,
  getTmdbRefreshRunStatus,
} from "../tmdb-refresh";

const scheduleInput = z
  .object({
    batchSize: z.number().int().min(1).max(50).optional(),
    enabled: z.boolean().optional(),
    intervalMinutes: z
      .number()
      .int()
      .min(15)
      .max(10080)
      .multipleOf(15)
      .optional(),
  })
  .strict()
  .refine(
    ({ batchSize, enabled, intervalMinutes }) =>
      batchSize !== undefined ||
      enabled !== undefined ||
      intervalMinutes !== undefined,
    { error: "Provide at least one schedule setting" },
  );

const queueInput = z.object({
  dateSearch: z
    .string()
    .max(40)
    .refine((value) => value === "" || Number.isFinite(Date.parse(value)), {
      error: "Date search must be an ISO timestamp",
    })
    .default(""),
  direction: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .refine((value) => [25, 50, 100].includes(value), {
      error: "Page size must be 25, 50, or 100",
    })
    .default(50),
  search: z.string().trim().max(200).default(""),
  sort: z
    .enum([
      "title",
      "tmdbId",
      "state",
      "fetchedAt",
      "lastAttemptAt",
      "refreshAfter",
      "contractId",
    ])
    .default("state"),
  state: z
    .enum([
      "all",
      "current",
      "due",
      "expired",
      "failed",
      "never_fetched",
      "unlinked",
      "contract_stale",
    ])
    .default("all"),
});

export const registerTmdbRefreshRoutes = (app: Hono<AppEnv>) => {
  app.get("/tmdb-refresh/run-status", async (c) => {
    const user = await mutationUser(c);
    if (!user) {
      return c.json({ error: "Authentication required" }, 401);
    }
    return c.json(await getTmdbRefreshRunStatus(c.env));
  });

  app.get(
    "/tmdb-refresh/overview",
    zValidator("query", queueInput),
    async (c) => {
      const user = await mutationUser(c);
      if (!user) {
        return c.json({ error: "Authentication required" }, 401);
      }
      return c.json(await getTmdbRefreshOverview(c.env, c.req.valid("query")));
    },
  );

  app.get("/tmdb-refresh/items", zValidator("query", queueInput), async (c) => {
    const user = await mutationUser(c);
    if (!user) {
      return c.json({ error: "Authentication required" }, 401);
    }
    return c.json(await getTmdbRefreshQueue(c.env, c.req.valid("query")));
  });

  app.post("/tmdb-refresh/items/:movieId/refetch", async (c) => {
    const user = await mutationUser(c);
    if (!user) {
      return c.json({ error: "Authentication required" }, 401);
    }

    const movieId = c.req.param("movieId");
    const timestamp = now();
    const contractId = await getTmdbMetadataContractId();
    const [updated, stored] = await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE movie_tmdb_data
         SET refresh_after = ?, updated_at = ?, updated_by = ?
         WHERE movie_id = ?
           AND fetched_at IS NOT NULL
           AND expired_at IS NULL
           AND COALESCE(last_refresh_status, '') <> 'failed'
           AND contract_id = ?
           AND refresh_after > ?`,
      ).bind(timestamp, timestamp, user.id, movieId, contractId, timestamp),
      c.env.DB.prepare(
        `SELECT refresh_after
         FROM movie_tmdb_data
         WHERE movie_id = ?`,
      ).bind(movieId),
    ]);
    const row = stored.results[0] as { refresh_after: string } | undefined;
    if (!row) {
      return c.json({ error: "TMDB-linked title not found" }, 404);
    }
    return c.json({
      alreadyQueued: updated.meta.changes === 0,
      queued: true as const,
      refreshAfter: row.refresh_after,
    });
  });

  app.patch(
    "/tmdb-refresh/schedule",
    zValidator("json", scheduleInput),
    async (c) => {
      const user = await mutationUser(c);
      if (!user) {
        return c.json({ error: "Authentication required" }, 401);
      }

      const input = c.req.valid("json");
      const timestamp = now();
      await c.env.DB.prepare(
        `UPDATE tmdb_refresh_schedule
           SET enabled = COALESCE(?, enabled),
               interval_minutes = COALESCE(?, interval_minutes),
               batch_size = COALESCE(?, batch_size),
               next_run_at = CASE
                 WHEN ? IS NULL THEN next_run_at
                 ELSE strftime(
                   '%Y-%m-%dT%H:%M:%fZ',
                   COALESCE(last_completed_at, '1970-01-01T00:00:00.000Z'),
                   '+' || ? || ' minutes'
                 )
               END,
               updated_at = ?,
               updated_by = ?
         WHERE id = 1`,
      )
        .bind(
          input.enabled === undefined ? null : input.enabled ? 1 : 0,
          input.intervalMinutes ?? null,
          input.batchSize ?? null,
          input.intervalMinutes ?? null,
          input.intervalMinutes ?? null,
          timestamp,
          user.id,
        )
        .run();
      return c.json({ updated: true as const });
    },
  );

  app.post("/tmdb-refresh/run", async (c) => {
    const user = await mutationUser(c);
    if (!user) {
      return c.json({ error: "Authentication required" }, 401);
    }

    const claim = await claimTmdbRefresh(c.env, true, undefined, user.id);
    if (!claim) {
      return c.json({ error: "TMDB refresh is already running" }, 409);
    }
    c.executionCtx.waitUntil(
      executeTmdbRefreshClaim(c.env, claim).catch(() => {
        console.error("TMDB manual refresh failed");
      }),
    );
    return c.json({ started: true }, 202);
  });
};
