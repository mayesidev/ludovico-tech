import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  getPosterReelMovies,
  getRandomUnwatchedMovie,
  getWatchedHistory,
} from "./db";

const worker = exports.default;

const request = async <T>(path: string, init?: RequestInit) => {
  const response = await worker.fetch(
    new Request(`https://ludovico-tech.test${path}`, {
      headers: { "Content-Type": "application/json", ...init?.headers },
      ...init,
    }),
  );
  const body = (await response.json()) as T;
  return { response, body };
};

describe("Ludovico Tech Worker routes", () => {
  it("serves health and an empty public catalog", async () => {
    const health = await request<{
      ok: boolean;
      environment: string;
      version: string;
      commit: string;
    }>("/api/health");
    expect(health.response.status).toBe(200);
    expect(health.body).toEqual({
      ok: true,
      environment: "development",
      version: "unversioned",
      commit: "unknown",
    });

    const catalog = await request<{ movies: unknown[] }>("/api/library");
    expect(catalog.response.status).toBe(200);
    expect(catalog.body.movies).toEqual([]);
  });

  it("keeps development contributor authority within the local origin", async () => {
    const untrustedHeaders = {
      "Content-Type": "application/json",
      Origin: "https://attacker.example",
      "Sec-Fetch-Site": "cross-site",
    };
    const untrustedMutation = await request<{ error: string }>("/api/movies", {
      body: JSON.stringify({ title: "Cross-origin movie" }),
      headers: untrustedHeaders,
      method: "POST",
    });
    expect(untrustedMutation.response.status).toBe(401);
    expect(untrustedMutation.body).toEqual({
      error: "Authentication required",
    });
    expect(
      await env.DB.prepare("SELECT id FROM movies WHERE title = ?")
        .bind("Cross-origin movie")
        .first(),
    ).toBeNull();

    const untrustedProviderRead = await request<{ error: string }>(
      "/api/tmdb/search?query=Cross-origin",
      { headers: untrustedHeaders },
    );
    expect(untrustedProviderRead.response.status).toBe(401);
    expect(untrustedProviderRead.body).toEqual({
      error: "Authentication required",
    });

    const trustedMutation = await request<{ movie: { title: string } }>(
      "/api/movies",
      {
        body: JSON.stringify({ title: "Same-origin movie" }),
        headers: {
          "Content-Type": "application/json",
          Origin: "https://ludovico-tech.test",
          "Sec-Fetch-Site": "same-origin",
        },
        method: "POST",
      },
    );
    expect(trustedMutation.response.status).toBe(201);
    expect(trustedMutation.body.movie.title).toBe("Same-origin movie");
  });

  it("serves bounded Home data independently of catalog size", async () => {
    const movies = Array.from({ length: 16 }, (_, index) => ({
      id: `home-movie-${String(index).padStart(2, "0")}`,
      title: `Home Movie ${index}`,
    }));
    await env.DB.batch([
      ...movies.map((movie, index) =>
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES (?, ?, ?)`,
        ).bind(
          movie.id,
          movie.title,
          `2026-08-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        ),
      ),
      ...movies.map((movie, index) =>
        env.DB.prepare(
          `INSERT INTO movie_tmdb_data
           (movie_id, tmdb_id, poster_path, runtime_minutes, refresh_after)
           VALUES (?, ?, ?, ?, '1970-01-01T00:00:00.000Z')`,
        ).bind(movie.id, 10_000 + index, `/home-${index}.jpg`, 100 + index),
      ),
      ...movies.slice(0, 6).map((movie, index) =>
        env.DB.prepare(
          `INSERT INTO ratings (movie_id, watched_at, score, phrase)
           VALUES (?, ?, ?, ?)`,
        ).bind(
          movie.id,
          `2026-08-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
          index / 2,
          `History ${index}`,
        ),
      ),
      env.DB.prepare(
        `UPDATE now_showing
         SET movie_id = ?, rolled_at = datetime('now')
         WHERE id = 1`,
      ).bind(movies[15].id),
    ]);

    const home = await request<{
      hasNextCollectionMovie: boolean;
      nowShowing: {
        added_at: string;
        movie_id: string;
        runtime_minutes: number;
      };
      posterReelMovies: Array<{ id: string }>;
      watchedMovies: Array<{ id: string }>;
    }>("/api/home");

    expect(home.response.status).toBe(200);
    expect(home.body.nowShowing).toMatchObject({
      added_at: "2026-08-16T00:00:00.000Z",
      movie_id: movies[15].id,
      runtime_minutes: 115,
    });
    expect(home.body.hasNextCollectionMovie).toBe(false);
    expect(home.body.watchedMovies).toHaveLength(4);
    expect(home.body.watchedMovies[0].id).toBe(movies[5].id);
    expect(home.body.posterReelMovies).toHaveLength(10);
    expect(new Set(home.body.posterReelMovies.map(({ id }) => id))).toEqual(
      new Set(movies.slice(6).map(({ id }) => id)),
    );
  });

  it("retries a random rating row gap without duplicating titles", async () => {
    const movies = Array.from({ length: 6 }, (_, index) => ({
      id: `history-gap-${index}`,
      title: `History Gap ${index}`,
    }));
    await env.DB.batch([
      ...movies.map((movie) =>
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES (?, ?, '2026-08-01T00:00:00.000Z')`,
        ).bind(movie.id, movie.title),
      ),
      ...movies.map((movie, index) =>
        env.DB.prepare(
          `INSERT INTO ratings (movie_id, watched_at, score, phrase)
           VALUES (?, ?, 4, 'Watched')`,
        ).bind(movie.id, index === 0 ? "2026-08-31T00:00:00.000Z" : null),
      ),
    ]);
    await env.DB.prepare("DELETE FROM ratings WHERE movie_id = ?")
      .bind(movies[1].id)
      .run();
    const values = [0, 1, 2, 0];
    const randomIndex = (upperBound: number) => {
      const value = values.shift() ?? 0;
      expect(value).toBeLessThan(upperBound);
      return value;
    };

    const history = await getWatchedHistory(env, randomIndex);

    expect(history.map(({ id }) => id)).toEqual([
      movies[0].id,
      movies[2].id,
      movies[3].id,
      movies[5].id,
    ]);
  });

  it("rolls one exact slot from the dense unwatched pool", async () => {
    const movies = Array.from({ length: 4 }, (_, index) => ({
      id: `roll-sample-${index}`,
      title: `Roll Sample ${index}`,
    }));
    await env.DB.batch(
      movies.map((movie) =>
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES (?, ?, '2026-08-01T00:00:00.000Z')`,
        ).bind(movie.id, movie.title),
      ),
    );
    await env.DB.prepare("DELETE FROM movies WHERE id = ?")
      .bind(movies[1].id)
      .run();
    await env.DB.prepare(
      `INSERT INTO ratings (movie_id, watched_at, score, phrase)
       VALUES (?, '2026-08-02T00:00:00.000Z', 4, 'Watched')`,
    )
      .bind(movies[0].id)
      .run();
    const upperBounds: number[] = [];

    const rolled = await getRandomUnwatchedMovie(env, (upperBound) => {
      upperBounds.push(upperBound);
      return 0;
    });

    expect(rolled).toMatchObject({ id: movies[2].id, title: movies[2].title });
    expect(upperBounds).toEqual([2]);
  });

  it("samples distinct unwatched reel titles with exact candidate slots", async () => {
    const movies = Array.from({ length: 13 }, (_, index) => ({
      id: `poster-sample-${index}`,
      title: `Poster Sample ${index}`,
    }));
    await env.DB.batch([
      ...movies.map((movie) =>
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES (?, ?, '2026-08-01T00:00:00.000Z')`,
        ).bind(movie.id, movie.title),
      ),
      ...movies.slice(1).map((movie, index) =>
        env.DB.prepare(
          `INSERT INTO movie_tmdb_data
           (movie_id, tmdb_id, poster_path, refresh_after)
           VALUES (?, ?, ?, '1970-01-01T00:00:00.000Z')`,
        ).bind(movie.id, 20_000 + index, `/poster-${index}.jpg`),
      ),
      env.DB.prepare(
        `INSERT INTO ratings (movie_id, watched_at, score, phrase)
         VALUES (?, '2026-08-02T00:00:00.000Z', 4, 'Watched')`,
      ).bind(movies[0].id),
    ]);

    const reel = await getPosterReelMovies(env, () => 0);

    expect(reel).toHaveLength(12);
    expect(new Set(reel.map(({ id }) => id))).toEqual(
      new Set(movies.slice(1).map(({ id }) => id)),
    );
    const plan = (
      await env.DB.prepare(
        `EXPLAIN QUERY PLAN
         SELECT movies.id
         FROM roll_candidates
         JOIN movies ON movies.id = roll_candidates.movie_id
         LEFT JOIN movie_tmdb_data ON movie_tmdb_data.movie_id = movies.id
         WHERE roll_candidates.slot = ?`,
      )
        .bind(1)
        .all<{ detail: string }>()
    ).results.map(({ detail }) => detail);
    expect(plan).toContain(
      "SEARCH roll_candidates USING INTEGER PRIMARY KEY (rowid=?)",
    );
    expect(plan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
  });

  it("includes posterless titles in the random roll reel", async () => {
    const movies = Array.from({ length: 3 }, (_, index) => ({
      id: `poster-fallback-${index}`,
      title: `Poster Fallback ${index}`,
    }));
    await env.DB.batch(
      movies.map((movie) =>
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES (?, ?, '2026-08-01T00:00:00.000Z')`,
        ).bind(movie.id, movie.title),
      ),
    );

    const reel = await getPosterReelMovies(env, () => 0);

    expect(reel.map(({ id }) => id)).toHaveLength(3);
    expect(new Set(reel.map(({ id }) => id))).toEqual(
      new Set(movies.map(({ id }) => id)),
    );
  });

  it("suggests existing collection names from partial input", async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO collections
         (id, name, name_key, created_at, updated_at)
         VALUES (?, ?, ?, datetime('now'), datetime('now'))`,
      ).bind("suggestion-alpha", "Alpha Saga", "alpha saga"),
      env.DB.prepare(
        `INSERT INTO collections
         (id, name, name_key, created_at, updated_at)
         VALUES (?, ?, ?, datetime('now'), datetime('now'))`,
      ).bind("suggestion-middle", "The Alpha Stories", "the alpha stories"),
      env.DB.prepare(
        `INSERT INTO collections
         (id, name, name_key, created_at, updated_at)
         VALUES (?, ?, ?, datetime('now'), datetime('now'))`,
      ).bind("suggestion-percent", "100% Cinema", "100 cinema"),
    ]);

    const suggestions = await request<{
      collections: Array<{ id: string; name: string }>;
    }>("/api/collections/suggestions?search=alpha");

    expect(suggestions.response.status).toBe(200);
    expect(suggestions.body.collections).toEqual([
      { id: "suggestion-alpha", name: "Alpha Saga" },
      { id: "suggestion-middle", name: "The Alpha Stories" },
    ]);

    const punctuationOnly = await request<{ collections: unknown[] }>(
      "/api/collections/suggestions?search=%25",
    );
    expect(punctuationOnly.body.collections).toEqual([]);
  });

  it("paginates Library search and sorting before returning bounded rows", async () => {
    const movies = Array.from({ length: 30 }, (_, index) => ({
      id: `library-movie-${String(index).padStart(2, "0")}`,
      title: `Paged Movie ${String(index).padStart(2, "0")}`,
    }));
    await env.DB.batch([
      ...movies.map((movie, index) =>
        env.DB.prepare(
          `INSERT INTO movies (id, title, added_at)
           VALUES (?, ?, ?)`,
        ).bind(
          movie.id,
          movie.title,
          `2026-07-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        ),
      ),
      env.DB.prepare(
        `INSERT INTO ratings (movie_id, watched_at, score, phrase)
         VALUES (?, ?, 0, 'Zero elements')`,
      ).bind(movies[29].id, "2026-08-24T00:00:00.000Z"),
      env.DB.prepare(
        `INSERT INTO movie_tmdb_data
         (movie_id, tmdb_id, release_date, refresh_after)
         VALUES (?, 100001, '2026-01-02', '2027-01-01T00:00:00.000Z')`,
      ).bind(movies[0].id),
      env.DB.prepare(
        `INSERT INTO collections
         (id, name, name_key, created_at, updated_at)
         VALUES ('library-alpha', 'Alpha Collection', 'alpha collection', ?, ?)`,
      ).bind("2026-08-24T00:00:00.000Z", "2026-08-24T00:00:00.000Z"),
      env.DB.prepare(
        `INSERT INTO collection_memberships (collection_id, movie_id, position)
         VALUES ('library-alpha', ?, 1)`,
      ).bind(movies[1].id),
    ]);

    const secondPage = await request<{
      counts: { total: number; unwatched: number };
      movies: Array<{ id: string }>;
      pagination: {
        page: number;
        pageSize: number;
        total: number;
        totalPages: number;
      };
    }>("/api/library?page=2&pageSize=25&sort=title&direction=asc");
    expect(secondPage.body.counts).toEqual({ total: 30, unwatched: 29 });
    expect(secondPage.body.pagination).toEqual({
      page: 2,
      pageSize: 25,
      total: 30,
      totalPages: 2,
    });
    expect(secondPage.body.movies.map((movie) => movie.id)).toEqual(
      movies.slice(25).map((movie) => movie.id),
    );
    const titlePlan = (
      await env.DB.prepare(
        `EXPLAIN QUERY PLAN
         SELECT movies.id
         FROM movies
         LEFT JOIN movie_tmdb_data ON movie_tmdb_data.movie_id = movies.id
         LEFT JOIN collection_memberships ON collection_memberships.movie_id = movies.id
         LEFT JOIN ratings ON ratings.movie_id = movies.id
         ORDER BY movies.title COLLATE NOCASE ASC, movies.id ASC
         LIMIT 25`,
      ).all<{ detail: string }>()
    ).results.map(({ detail }) => detail);
    expect(titlePlan).toContain(
      "SCAN movies USING COVERING INDEX idx_movies_title_nocase",
    );
    expect(titlePlan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(
      false,
    );

    const searched = await request<{
      movies: Array<{ id: string }>;
      pagination: { page: number; total: number };
    }>("/api/library?page=2&pageSize=25&search=Paged%20Movie%2029");
    expect(searched.body.pagination).toMatchObject({ page: 1, total: 1 });
    expect(searched.body.movies.map((movie) => movie.id)).toEqual([
      movies[29].id,
    ]);

    const ratingOrder = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?pageSize=25&sort=rating&direction=asc",
    );
    expect(ratingOrder.body.movies[0].id).toBe(movies[29].id);

    const addedOrder = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?pageSize=25&sort=addedAt&direction=desc",
    );
    expect(addedOrder.body.movies[0].id).toBe(movies[29].id);

    const releaseOrder = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?pageSize=25&sort=releaseDate&direction=desc",
    );
    expect(releaseOrder.body.movies[0].id).toBe(movies[0].id);

    const collectionOrder = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?pageSize=25&sort=collection&direction=asc",
    );
    expect(collectionOrder.body.movies[0].id).toBe(movies[1].id);

    const invalid = await request("/api/library?pageSize=10");
    expect(invalid.response.status).toBe(400);
  });

  it("supports adding, rolling, rating, and watched-state filtering", async () => {
    const added = await request<{ movie: { id: string; title: string } }>(
      "/api/movies",
      {
        method: "POST",
        body: JSON.stringify({ title: "Integration Movie" }),
      },
    );
    expect(added.response.status).toBe(201);
    expect(added.body.movie.title).toBe("Integration Movie");

    const rolled = await request<{
      rolledMovie: { id: string };
      nowShowing: { movie_id: string; status: string };
    }>("/api/roll", { method: "POST" });
    expect(rolled.response.status).toBe(200);
    expect(rolled.body.rolledMovie.id).toBe(added.body.movie.id);
    expect(rolled.body.nowShowing).toMatchObject({
      movie_id: added.body.movie.id,
      status: "ready",
    });

    const rated = await request<{
      movie: {
        rating_score: number;
        rating_phrase: string;
        watched_at: string | null;
      };
    }>(`/api/movies/${added.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({
        score: 4.5,
        phrase: "A thoroughly testable delight",
      }),
    });
    expect(rated.response.status).toBe(200);
    expect(rated.body.movie).toMatchObject({
      rating_score: 4.5,
      rating_phrase: "A thoroughly testable delight",
    });
    expect(rated.body.movie.watched_at).toEqual(expect.any(String));

    const attribution = await env.DB.prepare(
      `SELECT movies.added_by, movies.updated_by, ratings.recorded_by,
              now_showing.rolled_by AS now_showing_rolled_by
       FROM movies
       JOIN ratings ON ratings.movie_id = movies.id
       JOIN now_showing ON now_showing.movie_id = movies.id
       WHERE movies.id = ?`,
    )
      .bind(added.body.movie.id)
      .first<{
        added_by: string;
        now_showing_rolled_by: string;
        recorded_by: string;
        updated_by: string;
      }>();
    expect(attribution?.added_by).toBeTruthy();
    expect(attribution?.updated_by).toBe(attribution?.added_by);
    expect(attribution?.recorded_by).toBe(attribution?.added_by);
    expect(attribution?.now_showing_rolled_by).toBe(attribution?.added_by);

    const watched = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?status=watched",
    );
    const unwatched = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?status=unwatched",
    );
    expect(watched.body.movies.map((movie) => movie.id)).toEqual([
      added.body.movie.id,
    ]);
    expect(unwatched.body.movies).toEqual([]);
  });

  it("uses date-added collection order until a custom order is saved", async () => {
    const first = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Integration Chapter One",
        collectionName: "Integration Saga",
      }),
    });
    const second = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Integration Chapter Two",
        collectionName: "Integration Saga",
      }),
    });

    const collectionAttribution = await env.DB.prepare(
      `SELECT collections.created_by, collections.updated_by
       FROM collections
       JOIN collection_memberships
         ON collection_memberships.collection_id = collections.id
       WHERE collection_memberships.movie_id = ?`,
    )
      .bind(second.body.movie.id)
      .first<{ created_by: string; updated_by: string }>();
    expect(collectionAttribution?.created_by).toBeTruthy();
    expect(collectionAttribution?.updated_by).toBe(
      collectionAttribution?.created_by,
    );

    await env.DB.batch([
      env.DB.prepare("UPDATE movies SET added_at = ? WHERE id = ?").bind(
        "2026-08-01T00:00:00.000Z",
        first.body.movie.id,
      ),
      env.DB.prepare("UPDATE movies SET added_at = ? WHERE id = ?").bind(
        "2026-08-02T00:00:00.000Z",
        second.body.movie.id,
      ),
    ]);

    const rolled = await request<{
      nowShowing: { movie_id: string; status: string };
    }>("/api/roll", { method: "POST" });
    expect(rolled.response.status).toBe(200);
    expect(rolled.body.nowShowing).toMatchObject({
      movie_id: first.body.movie.id,
      status: "ready",
    });

    const collectionId = (
      await request<{ movies: Array<{ id: string; collection_id: string }> }>(
        "/api/library",
      )
    ).body.movies[0].collection_id;
    const ordered = await request<{
      nowShowing: { movie_id: string; status: string };
    }>(`/api/collections/${collectionId}/order`, {
      method: "POST",
      body: JSON.stringify({
        movieIds: [second.body.movie.id, first.body.movie.id],
      }),
    });
    expect(ordered.response.status).toBe(200);
    expect(ordered.body.nowShowing).toMatchObject({
      movie_id: second.body.movie.id,
      status: "ready",
    });

    await request(`/api/movies/${second.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 3, phrase: "Sequels can work" }),
    });
    const next = await request<{ nowShowing: { movie_id: string } }>(
      "/api/next",
      { method: "POST" },
    );
    expect(next.response.status).toBe(200);
    expect(next.body.nowShowing.movie_id).toBe(first.body.movie.id);
  });

  it("moves and removes collection membership while keeping Now Showing consistent", async () => {
    const target = await request<{
      movie: { collection_id: string; id: string };
    }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Existing Replacement Chapter",
        collectionName: "Replacement Saga",
      }),
    });
    const added = await request<{
      movie: { collection_id: string; id: string };
    }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Editable Chapter",
        collectionName: "Original Saga",
      }),
    });
    const originalCollectionId = added.body.movie.collection_id;
    await env.DB.prepare(
      "UPDATE collections SET order_confirmed = 1 WHERE id = ?",
    )
      .bind(target.body.movie.collection_id)
      .run();
    await env.DB.prepare(
      `UPDATE now_showing
       SET movie_id = ?, rolled_at = datetime('now')
       WHERE id = 1`,
    )
      .bind(added.body.movie.id)
      .run();

    const moved = await request<{
      movie: { collection_id: string; collection_name: string };
    }>(`/api/movies/${added.body.movie.id}`, {
      method: "PATCH",
      body: JSON.stringify({ collectionName: "Replacement Saga" }),
    });
    expect(moved.response.status).toBe(200);
    expect(moved.body.movie.collection_name).toBe("Replacement Saga");
    expect(moved.body.movie.collection_id).toBe(
      target.body.movie.collection_id,
    );
    expect(
      await env.DB.prepare("SELECT id FROM collections WHERE id = ?")
        .bind(originalCollectionId)
        .first(),
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT movie_id FROM now_showing WHERE id = 1",
      ).first(),
    ).toEqual({
      movie_id: target.body.movie.id,
    });
    expect(
      (
        await env.DB.prepare(
          `SELECT movie_id, position FROM collection_memberships
           WHERE collection_id = ? ORDER BY position`,
        )
          .bind(target.body.movie.collection_id)
          .all()
      ).results,
    ).toEqual([
      { movie_id: target.body.movie.id, position: 1 },
      { movie_id: added.body.movie.id, position: 2 },
    ]);
    expect(
      await env.DB.prepare(
        "SELECT order_confirmed FROM collections WHERE id = ?",
      )
        .bind(target.body.movie.collection_id)
        .first(),
    ).toEqual({ order_confirmed: 1 });

    const removed = await request<{
      movie: { collection_id: null; collection_name: null };
    }>(`/api/movies/${added.body.movie.id}`, {
      method: "PATCH",
      body: JSON.stringify({ collectionName: "" }),
    });
    expect(removed.response.status).toBe(200);
    expect(removed.body.movie).toMatchObject({
      collection_id: null,
      collection_name: null,
    });
    expect(
      await env.DB.prepare(
        "SELECT movie_id FROM now_showing WHERE id = 1",
      ).first(),
    ).toEqual({
      movie_id: target.body.movie.id,
    });
    expect(
      await env.DB.prepare("SELECT id FROM collections WHERE id = ?")
        .bind(target.body.movie.collection_id)
        .first(),
    ).not.toBeNull();
  });

  it("rejects ratings that use quarter points", async () => {
    const added = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Invalid Rating Movie" }),
    });
    const result = await request<{ error: string }>(
      `/api/movies/${added.body.movie.id}/rate`,
      {
        method: "POST",
        body: JSON.stringify({ score: 4.25, phrase: "Not allowed" }),
      },
    );
    expect(result.response.status).toBe(400);
    expect(JSON.stringify(result.body)).toContain("whole or half points");
  });

  it("filters the complete public catalog and returns 404 for missing resources", async () => {
    const watchedMovie = await request<{ movie: { id: string } }>(
      "/api/movies",
      {
        method: "POST",
        body: JSON.stringify({ title: "A Watched Integration Movie" }),
      },
    );
    const unwatchedMovie = await request<{ movie: { id: string } }>(
      "/api/movies",
      {
        method: "POST",
        body: JSON.stringify({ title: "An Unwatched Integration Movie" }),
      },
    );
    await request(`/api/movies/${watchedMovie.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 0, phrase: "A deliberate zero" }),
    });

    const all = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?status=all",
    );
    const watched = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?status=watched",
    );
    const unwatched = await request<{ movies: Array<{ id: string }> }>(
      "/api/library?status=unwatched",
    );

    expect(all.body.movies.map((movie) => movie.id).sort()).toEqual(
      [watchedMovie.body.movie.id, unwatchedMovie.body.movie.id].sort(),
    );
    expect(watched.body.movies.map((movie) => movie.id)).toEqual([
      watchedMovie.body.movie.id,
    ]);
    expect(unwatched.body.movies.map((movie) => movie.id)).toEqual([
      unwatchedMovie.body.movie.id,
    ]);

    const missingCollection = await request("/api/collections/missing");
    const missingEdit = await request("/api/movies/missing", {
      method: "PATCH",
      body: JSON.stringify({ title: "Still missing" }),
    });
    const missingRating = await request("/api/movies/missing/rate", {
      method: "POST",
      body: JSON.stringify({ score: 5, phrase: "Still missing" }),
    });
    const missingDelete = await request("/api/movies/missing", {
      method: "DELETE",
    });
    expect([
      missingCollection.response.status,
      missingEdit.response.status,
      missingRating.response.status,
      missingDelete.response.status,
    ]).toEqual([404, 404, 404, 404]);
  });

  it("deletes only unwatched movies and cleans catalog references atomically", async () => {
    const candidate = await request<{
      movie: { collection_id: string; id: string };
    }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Deletion Candidate",
        collectionName: "Deletion Saga",
      }),
    });
    const sibling = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Deletion Sibling",
        collectionName: "Deletion Saga",
      }),
    });
    const collectionId = candidate.body.movie.collection_id;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tmdb_collections (tmdb_id, name, fetched_at)
         VALUES (9000, 'Deletion Provider Collection', datetime('now'))`,
      ),
      env.DB.prepare(
        `INSERT INTO tmdb_people (tmdb_id, name, fetched_at)
         VALUES (9001, 'Deletion Candidate Person', datetime('now'))`,
      ),
      env.DB.prepare(
        `INSERT INTO tmdb_people (tmdb_id, name, fetched_at)
         VALUES (9002, 'Deletion Shared Person', datetime('now'))`,
      ),
      env.DB.prepare(
        `INSERT INTO movie_tmdb_data
         (movie_id, tmdb_id, tmdb_collection_id, refresh_after)
         VALUES (?, 9001, 9000, '1970-01-01T00:00:00.000Z')`,
      ).bind(candidate.body.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_tmdb_data
         (movie_id, tmdb_id, tmdb_collection_id, refresh_after)
         VALUES (?, 9002, 9000, '1970-01-01T00:00:00.000Z')`,
      ).bind(sibling.body.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_credits
         (movie_id, tmdb_person_id, credit_type, position)
         VALUES (?, 9001, 'cast', 1)`,
      ).bind(candidate.body.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_credits
         (movie_id, tmdb_person_id, credit_type, position)
         VALUES (?, 9002, 'cast', 2)`,
      ).bind(candidate.body.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_credits
         (movie_id, tmdb_person_id, credit_type, position)
         VALUES (?, 9002, 'cast', 1)`,
      ).bind(sibling.body.movie.id),
      env.DB.prepare(
        `UPDATE now_showing
         SET movie_id = ?, rolled_at = datetime('now'), rolled_by = 'local-developer'
         WHERE id = 1`,
      ).bind(candidate.body.movie.id),
      env.DB.prepare(
        `UPDATE collections
         SET updated_at = '2020-01-01T00:00:00.000Z',
             updated_by = 'previous-user'
         WHERE id = ?`,
      ).bind(collectionId),
    ]);

    const deleted = await request<{ deleted: true; id: string }>(
      `/api/movies/${candidate.body.movie.id}`,
      { method: "DELETE" },
    );
    expect(deleted.response.status).toBe(200);
    expect(deleted.body).toEqual({
      deleted: true,
      id: candidate.body.movie.id,
    });
    expect(
      await env.DB.prepare("SELECT id FROM movies WHERE id = ?")
        .bind(candidate.body.movie.id)
        .first(),
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT movie_id, rolled_at, rolled_by FROM now_showing WHERE id = 1",
      ).first(),
    ).toEqual({
      movie_id: null,
      rolled_at: null,
      rolled_by: null,
    });
    expect(
      await env.DB.prepare(
        "SELECT id, updated_at, updated_by FROM collections WHERE id = ?",
      )
        .bind(collectionId)
        .first(),
    ).toEqual({
      id: collectionId,
      updated_at: expect.not.stringMatching(/^2020-01-01/) as unknown,
      updated_by: "local-developer",
    });
    expect(
      await env.DB.prepare(
        "SELECT tmdb_id FROM tmdb_people WHERE tmdb_id IN (9001, 9002) ORDER BY tmdb_id",
      ).all(),
    ).toMatchObject({ results: [{ tmdb_id: 9002 }] });
    expect(
      await env.DB.prepare(
        "SELECT tmdb_id FROM tmdb_collections WHERE tmdb_id = 9000",
      ).first(),
    ).toEqual({ tmdb_id: 9000 });

    const orphaned = await request(`/api/movies/${sibling.body.movie.id}`, {
      method: "DELETE",
    });
    expect(orphaned.response.status).toBe(200);
    expect(
      await env.DB.prepare("SELECT id FROM collections WHERE id = ?")
        .bind(collectionId)
        .first(),
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT tmdb_id FROM tmdb_people WHERE tmdb_id = 9002",
      ).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT tmdb_id FROM tmdb_collections WHERE tmdb_id = 9000",
      ).first(),
    ).toBeNull();

    const watched = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Protected Watched Movie" }),
    });
    await request(`/api/movies/${watched.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 3.5, phrase: "Must be retained" }),
    });
    const rejected = await request<{ error: string }>(
      `/api/movies/${watched.body.movie.id}`,
      { method: "DELETE" },
    );
    expect(rejected.response.status).toBe(409);
    expect(rejected.body.error).toBe("Watched movies cannot be deleted");
    expect(
      await env.DB.prepare("SELECT id FROM movies WHERE id = ?")
        .bind(watched.body.movie.id)
        .first(),
    ).not.toBeNull();
  });

  it("accepts rating boundaries and updates one shared watched rating", async () => {
    const first = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Boundary Zero" }),
    });
    const second = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Boundary Five" }),
    });

    for (const [movieId, score, phrase] of [
      [first.body.movie.id, 0, "Zero but watched"],
      [second.body.movie.id, 5, "Five and watched"],
      [first.body.movie.id, 5, "Updated shared rating"],
    ] as const) {
      const result = await request(`/api/movies/${movieId}/rate`, {
        method: "POST",
        body: JSON.stringify({ phrase, score }),
      });
      expect(result.response.status).toBe(200);
    }

    for (const invalid of [
      { phrase: "Below range", score: -0.5 },
      { phrase: "Above range", score: 5.5 },
      { phrase: "   ", score: 4 },
    ]) {
      const result = await request(`/api/movies/${first.body.movie.id}/rate`, {
        method: "POST",
        body: JSON.stringify(invalid),
      });
      expect(result.response.status).toBe(400);
    }

    const shared = await env.DB.prepare(
      "SELECT COUNT(*) AS count, score, phrase, watched_at FROM ratings WHERE movie_id = ?",
    )
      .bind(first.body.movie.id)
      .first<{
        count: number;
        phrase: string;
        score: number;
        watched_at: string | null;
      }>();
    expect(shared).toMatchObject({
      count: 1,
      phrase: "Updated shared rating",
      score: 5,
      watched_at: expect.any(String) as unknown,
    });
  });

  it("reports an empty catalog, selects only unwatched movies, and blocks rerolls", async () => {
    const empty = await request<{ error: string }>("/api/roll", {
      method: "POST",
    });
    expect(empty.response.status).toBe(409);
    expect(empty.body.error).toBe("There are no unwatched movies left");

    const watched = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Already Watched" }),
    });
    const eligible = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Only Eligible Movie" }),
    });
    await request(`/api/movies/${watched.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 3, phrase: "Already complete" }),
    });

    const rolled = await request<{
      rolledMovie: { id: string };
      nowShowing: { movie_id: string };
    }>("/api/roll", { method: "POST" });
    expect(rolled.body.rolledMovie.id).toBe(eligible.body.movie.id);
    expect(rolled.body.nowShowing.movie_id).toBe(eligible.body.movie.id);

    const blocked = await request<{ error: string }>("/api/roll", {
      method: "POST",
    });
    expect(blocked.response.status).toBe(409);
    expect(blocked.body.error).toBe(
      "Rate the current movie before rolling again",
    );

    await request(`/api/movies/${eligible.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 4, phrase: "Ready for another roll" }),
    });
    const fresh = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Freshly Eligible Movie" }),
    });
    const rerolled = await request<{
      rolledMovie: { id: string };
      nowShowing: { movie_id: string };
    }>("/api/roll", { method: "POST" });
    expect(rerolled.body.rolledMovie.id).toBe(fresh.body.movie.id);
    expect(rerolled.body.nowShowing.movie_id).toBe(fresh.body.movie.id);
  });

  it("rejects incomplete collection orders and reports completion", async () => {
    const first = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Order Chapter One",
        collectionName: "Order Saga",
      }),
    });
    const second = await request<{ movie: { id: string } }>("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Order Chapter Two",
        collectionName: "Order Saga",
      }),
    });
    const catalog = await request<{
      movies: Array<{ collection_id: string; id: string }>;
    }>("/api/library");
    const collectionId = catalog.body.movies[0].collection_id;
    const orderPath = `/api/collections/${collectionId}/order`;

    for (const movieIds of [
      [first.body.movie.id],
      [first.body.movie.id, first.body.movie.id],
      [first.body.movie.id, "00000000-0000-4000-8000-000000000001"],
    ]) {
      const invalid = await request(orderPath, {
        method: "POST",
        body: JSON.stringify({ movieIds }),
      });
      expect(invalid.response.status).toBe(400);
    }

    const invalidIdentifier = await request<{ error: string }>(orderPath, {
      method: "POST",
      body: JSON.stringify({ movieIds: [first.body.movie.id, ""] }),
    });
    expect(invalidIdentifier.response.status).toBe(400);
    expect(invalidIdentifier.body.error).toBe(
      "Order must contain valid movie identifiers",
    );

    const valid = await request(orderPath, {
      method: "POST",
      body: JSON.stringify({
        movieIds: [second.body.movie.id, first.body.movie.id],
      }),
    });
    expect(valid.response.status).toBe(200);

    const roll = await request<{ nowShowing: { movie_id: string } }>(
      "/api/roll",
      { method: "POST" },
    );
    expect(roll.body.nowShowing.movie_id).toBe(second.body.movie.id);
    await request(`/api/movies/${second.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 4, phrase: "First in user order" }),
    });
    const next = await request<{ nowShowing: { movie_id: string } }>(
      "/api/next",
      { method: "POST" },
    );
    expect(next.body.nowShowing.movie_id).toBe(first.body.movie.id);
    await request(`/api/movies/${first.body.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 4, phrase: "Collection complete" }),
    });
    const complete = await request<{ complete: boolean; error: string }>(
      "/api/next",
      { method: "POST" },
    );
    expect(complete.response.status).toBe(409);
    expect(complete.body).toEqual({
      complete: true,
      error: "This collection is complete",
    });
  });
});
