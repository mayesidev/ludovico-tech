import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withD1Overrides } from "../../test/d1-overrides";
import {
  getMovieDetail,
  getPosterReelMovies,
  getRandomUnwatchedMovie,
  getWatchedHistory,
} from "./db";
import type { AppEnv } from "./env";
import {
  countDueTmdbData,
  purgeExpiredTmdbData,
  refreshDueTmdbData,
  tmdbCandidateOrphanCleanupStatements,
} from "./tmdb-data";

import { createApp } from "./index";

const explainQueries = async (
  run: (bindings: AppEnv["Bindings"]) => Promise<unknown>,
) => {
  const queries = new Map<string, D1PreparedStatement>();
  const database = withD1Overrides(env.DB, {
    prepare(sql) {
      const statement = env.DB.prepare(sql);
      const explain = env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`);
      queries.set(sql, explain);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values) => {
        queries.set(sql, explain.bind(...values));
        return bind(...values);
      };
      return statement;
    },
  });
  await run({ ...env, DB: database });
  expect(queries.size).toBeGreaterThan(0);
  const plans = await env.DB.batch<{ detail: string }>([...queries.values()]);
  return plans.flatMap(({ results }) => results.map(({ detail }) => detail));
};

const seedCatalog = async () => {
  await env.DB.prepare(
    `INSERT INTO movies (id, title, added_at) VALUES
    ('first', 'First', '2026-08-01'), ('second', 'Second', '2026-08-02'), ('third', 'Third', '2026-08-03')`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO ratings (movie_id, watched_at, score, phrase) VALUES
    ('first', '2026-08-04', 4, 'Good'), ('second', '2026-08-05', 5, 'Great')`,
  ).run();
};

describe("D1 query costs", () => {
  it("reads movie details, random candidates and history without full scans or sorts", async () => {
    await seedCatalog();
    const plan = await explainQueries(async (bindings) => {
      await getMovieDetail(bindings, "first");
      await getRandomUnwatchedMovie(bindings);
      await getPosterReelMovies(bindings);
      await getWatchedHistory(bindings);
    });
    expect(plan.filter((detail) => /^SCAN |TEMP B-TREE/.test(detail))).toEqual(
      [],
    );
  });

  it("serves the default Library page without sorting the catalog", async () => {
    await seedCatalog();
    const plan = await explainQueries(async (bindings) => {
      const response = await createApp().fetch(
        new Request("https://ludovico-tech.test/api/library"),
        bindings,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        movies: [{ id: "first" }, { id: "second" }, { id: "third" }],
      });
    });
    expect(plan).not.toContainEqual(expect.stringContaining("TEMP B-TREE"));
  });

  it("counts due titles and checks orphan references without scanning the catalog", async () => {
    const plan = await explainQueries(async (bindings) => {
      await countDueTmdbData(bindings);
      await purgeExpiredTmdbData(bindings);
      await bindings.DB.batch(
        tmdbCandidateOrphanCleanupStatements(bindings, {
          collectionIds: [1, 2],
          personIds: [3, 4],
        }),
      );
    });
    expect(plan.filter((detail) => /^SCAN |TEMP B-TREE/.test(detail))).toEqual(
      [],
    );
  });

  it("selects due titles in refresh order without a temporary sort", async () => {
    const plan = await explainQueries((bindings) =>
      refreshDueTmdbData(bindings),
    );
    expect(plan).not.toContainEqual(expect.stringContaining("TEMP B-TREE"));
  });
});
