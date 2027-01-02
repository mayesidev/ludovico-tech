import { env, exports } from "cloudflare:workers";
import { assert, describe, expect, it } from "vitest";
import { getWatchedHistory } from "./db";

const rate = (movieId: string, score: number, phrase: string) =>
  exports.default.fetch(
    new Request(`https://ludovico-tech.test/api/movies/${movieId}/rate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ score, phrase }),
    }),
  );

const readRating = (movieId: string) =>
  env.DB.prepare(
    "SELECT watched_at, score, phrase, recorded_at, recorded_by FROM ratings WHERE movie_id = ?",
  )
    .bind(movieId)
    .first<{
      watched_at: string | null;
      score: number;
      phrase: string;
      recorded_at: string | null;
      recorded_by: string | null;
    }>();

describe("rating watch history", () => {
  it.each([null, "2020-01-02T12:00:00.000Z"])(
    "preserves an existing watch time of %s when a new rating conflicts",
    async (watchedAt) => {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES ('historical', 'Historical Movie', '2020-01-01'),
                  ('latest', 'Latest Known Watch', '2021-01-01')`,
        ),
        env.DB.prepare(
          `INSERT INTO ratings (movie_id, watched_at, score, phrase)
           VALUES ('historical', ?, 2, 'Original'),
                  ('latest', '2021-01-02T12:00:00.000Z', 4, 'Latest')`,
        ).bind(watchedAt),
      ]);
      const before = await readRating("historical");
      const conflict = await rate("historical", 5, "Changed");
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({
        movie: {
          rating_score: 2,
          rating_phrase: "Original",
          watched_at: watchedAt,
        },
      });
      expect(await readRating("historical")).toEqual(before);
      expect((await getWatchedHistory(env))[0].id).toBe("latest");
    },
  );

  it("timestamps the first rating and accepts identical normalized retries", async () => {
    await env.DB.prepare(
      `INSERT INTO movies (id, title, added_at)
       VALUES ('first-watch', 'First Watch', '2020-01-01')`,
    ).run();
    const before = Date.now();
    expect((await rate("first-watch", 3, "First rating")).status).toBe(200);
    const first = await readRating("first-watch");
    assert.exists(first);
    assert.exists(first.watched_at);
    assert.exists(first.recorded_by);
    expect(first.watched_at).toBe(first.recorded_at);
    expect(Date.parse(first.watched_at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(first.watched_at)).toBeLessThanOrEqual(Date.now());
    expect((await rate("first-watch", 3, " First rating ")).status).toBe(200);
    expect(await readRating("first-watch")).toEqual(first);
  });

  it("keeps one shared rating when two submissions race", async () => {
    await env.DB.prepare(
      "INSERT INTO movies (id, title, added_at) VALUES ('race', 'Race', '2020-01-01')",
    ).run();
    const results = await Promise.all([
      rate("race", 1, "First"),
      rate("race", 5, "Second"),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await readRating("race")).toMatchObject(
      results[0].ok
        ? { score: 1, phrase: "First" }
        : { score: 5, phrase: "Second" },
    );
  });
});

describe("personal ratings", () => {
  const submit = (score: number, phrase?: string) =>
    exports.default.fetch(
      new Request(
        "https://ludovico-tech.test/api/movies/historical/personal-rating",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ score, phrase }),
        },
      ),
    );

  it("requires a shared rating and applies the same score and phrase limits", async () => {
    expect((await submit(3)).status).toBe(404);
    await env.DB.prepare(
      "INSERT INTO movies (id, title, added_at) VALUES ('historical', 'Movie', '2020-01-01')",
    ).run();
    expect((await submit(3)).status).toBe(409);
    await rate("historical", 0, "Shared");
    for (const score of [-0.5, 1.25, 5.5]) {
      expect((await submit(score)).status).toBe(400);
    }
    expect((await submit(3, "x".repeat(121))).status).toBe(400);
    expect((await submit(5, "x".repeat(120))).status).toBe(200);
    expect((await submit(5, "Another phrase")).status).toBe(409);
  });

  it("accepts a single personal rating for an imported movie with no watch date", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO movies (id, title, added_at) VALUES ('historical', 'Movie', '2020-01-01')",
      ),
      env.DB.prepare(
        "INSERT INTO ratings (movie_id, score, phrase) VALUES ('historical', 0, 'Shared')",
      ),
    ]);
    const before = await readRating("historical");
    const results = await Promise.all([submit(0), submit(4.5, "  Custom ")]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const winner = results[0].ok
      ? { score: 0, phrase: null }
      : { score: 4.5, phrase: "Custom" };
    expect((await submit(winner.score, winner.phrase ?? "   ")).status).toBe(
      200,
    );
    expect(
      (await env.DB.prepare("SELECT score, phrase FROM personal_ratings").all())
        .results,
    ).toEqual([winner]);
    expect(await readRating("historical")).toEqual(before);
  });
});
