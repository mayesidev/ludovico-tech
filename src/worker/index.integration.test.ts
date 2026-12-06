import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  getPosterReelMovies,
  getRandomUnwatchedMovie,
  getWatchedHistory,
} from "./db";

const worker = exports.default;

const request = (path: string, init?: RequestInit) =>
  worker.fetch(
    new Request(`https://ludovico-tech.test${path}`, {
      headers: { "Content-Type": "application/json" },
      ...init,
    }),
  );

describe("Ludovico Tech Worker routes", () => {
  it("serves health and an empty public catalog", async () => {
    const health = await request("/api/health");
    const healthBody = await health.json<{
      ok: boolean;
      environment: string;
      version: string;
      commit: string;
    }>();
    expect(health.status).toBe(200);
    expect(healthBody).toEqual({
      ok: true,
      environment: "development",
      version: "unversioned",
      commit: "unknown",
    });

    const catalog = await request("/api/library");
    const catalogBody = await catalog.json<{ movies: unknown[] }>();
    expect(catalog.status).toBe(200);
    expect(catalogBody.movies).toEqual([]);
  });

  it("keeps development contributor authority within the local origin", async () => {
    const untrustedHeaders = {
      "Content-Type": "application/json",
      Origin: "https://attacker.example",
      "Sec-Fetch-Site": "cross-site",
    };
    const untrustedMutation = await request("/api/movies", {
      body: JSON.stringify({ title: "Cross-origin movie" }),
      headers: untrustedHeaders,
      method: "POST",
    });
    const untrustedMutationBody = await untrustedMutation.json<{
      error: string;
    }>();
    expect(untrustedMutation.status).toBe(401);
    expect(untrustedMutationBody).toEqual({
      error: "Authentication required",
    });
    expect(
      await env.DB.prepare("SELECT id FROM movies WHERE title = ?")
        .bind("Cross-origin movie")
        .first(),
    ).toBeNull();

    const untrustedProviderRead = await request(
      "/api/tmdb/search?query=Cross-origin",
      { headers: untrustedHeaders },
    );
    const untrustedProviderReadBody = await untrustedProviderRead.json<{
      error: string;
    }>();
    expect(untrustedProviderRead.status).toBe(401);
    expect(untrustedProviderReadBody).toEqual({
      error: "Authentication required",
    });

    const trustedMutation = await request("/api/movies", {
      body: JSON.stringify({ title: "Same-origin movie" }),
      headers: {
        "Content-Type": "application/json",
        Origin: "https://ludovico-tech.test",
        "Sec-Fetch-Site": "same-origin",
      },
      method: "POST",
    });
    const trustedMutationBody = await trustedMutation.json<{
      movie: { title: string };
    }>();
    expect(trustedMutation.status).toBe(201);
    expect(trustedMutationBody.movie.title).toBe("Same-origin movie");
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

    const home = await request("/api/home");
    const homeBody = await home.json<{
      hasNextCollectionMovie: boolean;
      nowShowing: {
        added_at: string;
        movie_id: string;
        runtime_minutes: number;
      };
      posterReelMovies: { id: string }[];
      watchedMovies: { id: string }[];
    }>();

    expect(home.status).toBe(200);
    expect(homeBody.nowShowing).toMatchObject({
      added_at: "2026-08-16T00:00:00.000Z",
      movie_id: movies[15].id,
      runtime_minutes: 115,
    });
    expect(homeBody.hasNextCollectionMovie).toBe(false);
    expect(homeBody.watchedMovies).toHaveLength(4);
    expect(homeBody.watchedMovies[0].id).toBe(movies[5].id);
    expect(homeBody.posterReelMovies).toHaveLength(10);
    expect(new Set(homeBody.posterReelMovies.map(({ id }) => id))).toEqual(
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

    const suggestions = await request(
      "/api/collections/suggestions?search=alpha",
    );
    const suggestionsBody = await suggestions.json<{
      collections: { id: string; name: string }[];
    }>();

    expect(suggestions.status).toBe(200);
    expect(suggestionsBody.collections).toEqual([
      { id: "suggestion-alpha", name: "Alpha Saga" },
      { id: "suggestion-middle", name: "The Alpha Stories" },
    ]);

    const punctuationOnly = await request(
      "/api/collections/suggestions?search=%25",
    );
    const punctuationOnlyBody = await punctuationOnly.json<{
      collections: unknown[];
    }>();
    expect(punctuationOnlyBody.collections).toEqual([]);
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

    const secondPage = await request(
      "/api/library?page=2&pageSize=25&sort=title&direction=asc",
    );
    const secondPageBody = await secondPage.json<{
      counts: { total: number; unwatched: number };
      movies: { id: string }[];
      pagination: {
        page: number;
        pageSize: number;
        total: number;
        totalPages: number;
      };
    }>();
    expect(secondPageBody.counts).toEqual({ total: 30, unwatched: 29 });
    expect(secondPageBody.pagination).toEqual({
      page: 2,
      pageSize: 25,
      total: 30,
      totalPages: 2,
    });
    expect(secondPageBody.movies.map((movie) => movie.id)).toEqual(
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

    const searched = await request(
      "/api/library?page=2&pageSize=25&search=Paged%20Movie%2029",
    );
    const searchedBody = await searched.json<{
      movies: { id: string }[];
      pagination: { page: number; total: number };
    }>();
    expect(searchedBody.pagination).toMatchObject({ page: 1, total: 1 });
    expect(searchedBody.movies.map((movie) => movie.id)).toEqual([
      movies[29].id,
    ]);

    const ratingOrder = await request(
      "/api/library?pageSize=25&sort=rating&direction=asc",
    );
    const ratingOrderBody = await ratingOrder.json<{
      movies: { id: string }[];
    }>();
    expect(ratingOrderBody.movies[0].id).toBe(movies[29].id);

    const addedOrder = await request(
      "/api/library?pageSize=25&sort=addedAt&direction=desc",
    );
    const addedOrderBody = await addedOrder.json<{
      movies: { id: string }[];
    }>();
    expect(addedOrderBody.movies[0].id).toBe(movies[29].id);

    const releaseOrder = await request(
      "/api/library?pageSize=25&sort=releaseDate&direction=desc",
    );
    const releaseOrderBody = await releaseOrder.json<{
      movies: { id: string }[];
    }>();
    expect(releaseOrderBody.movies[0].id).toBe(movies[0].id);

    const collectionOrder = await request(
      "/api/library?pageSize=25&sort=collection&direction=asc",
    );
    const collectionOrderBody = await collectionOrder.json<{
      movies: { id: string }[];
    }>();
    expect(collectionOrderBody.movies[0].id).toBe(movies[1].id);

    const invalid = await request("/api/library?pageSize=10");
    expect(invalid.status).toBe(400);
  });

  it("supports adding, rolling, rating, and watched-state filtering", async () => {
    const added = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Integration Movie" }),
    });
    const addedBody = await added.json<{
      movie: { id: string; title: string };
    }>();
    expect(added.status).toBe(201);
    expect(addedBody.movie.title).toBe("Integration Movie");

    const rolled = await request("/api/roll", { method: "POST" });
    const rolledBody = await rolled.json<{
      rolledMovie: { id: string };
      nowShowing: { movie_id: string; status: string };
    }>();
    expect(rolled.status).toBe(200);
    expect(rolledBody.rolledMovie.id).toBe(addedBody.movie.id);
    expect(rolledBody.nowShowing).toMatchObject({
      movie_id: addedBody.movie.id,
      status: "ready",
    });

    const rated = await request(`/api/movies/${addedBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({
        score: 4.5,
        phrase: "A thoroughly testable delight",
      }),
    });
    const ratedBody = await rated.json<{
      movie: {
        rating_score: number;
        rating_phrase: string;
        watched_at: string | null;
      };
    }>();
    expect(rated.status).toBe(200);
    expect(ratedBody.movie).toMatchObject({
      rating_score: 4.5,
      rating_phrase: "A thoroughly testable delight",
    });
    expect(ratedBody.movie.watched_at).toEqual(expect.any(String));

    const attribution = await env.DB.prepare(
      `SELECT movies.added_by, movies.updated_by, ratings.recorded_by,
              now_showing.rolled_by AS now_showing_rolled_by
       FROM movies
       JOIN ratings ON ratings.movie_id = movies.id
       JOIN now_showing ON now_showing.movie_id = movies.id
       WHERE movies.id = ?`,
    )
      .bind(addedBody.movie.id)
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

    const watched = await request("/api/library?status=watched");
    const watchedBody = await watched.json<{ movies: { id: string }[] }>();
    const unwatched = await request("/api/library?status=unwatched");
    const unwatchedBody = await unwatched.json<{ movies: { id: string }[] }>();
    expect(watchedBody.movies.map((movie) => movie.id)).toEqual([
      addedBody.movie.id,
    ]);
    expect(unwatchedBody.movies).toEqual([]);
  });

  it("uses date-added collection order until a custom order is saved", async () => {
    const first = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Integration Chapter One",
        collectionName: "Integration Saga",
      }),
    });
    const firstBody = await first.json<{ movie: { id: string } }>();
    const second = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Integration Chapter Two",
        collectionName: "Integration Saga",
      }),
    });
    const secondBody = await second.json<{ movie: { id: string } }>();

    const collectionAttribution = await env.DB.prepare(
      `SELECT collections.created_by, collections.updated_by
       FROM collections
       JOIN collection_memberships
         ON collection_memberships.collection_id = collections.id
       WHERE collection_memberships.movie_id = ?`,
    )
      .bind(secondBody.movie.id)
      .first<{ created_by: string; updated_by: string }>();
    expect(collectionAttribution?.created_by).toBeTruthy();
    expect(collectionAttribution?.updated_by).toBe(
      collectionAttribution?.created_by,
    );

    await env.DB.batch([
      env.DB.prepare("UPDATE movies SET added_at = ? WHERE id = ?").bind(
        "2026-08-01T00:00:00.000Z",
        firstBody.movie.id,
      ),
      env.DB.prepare("UPDATE movies SET added_at = ? WHERE id = ?").bind(
        "2026-08-02T00:00:00.000Z",
        secondBody.movie.id,
      ),
    ]);

    const rolled = await request("/api/roll", { method: "POST" });
    const rolledBody = await rolled.json<{
      nowShowing: { movie_id: string; status: string };
    }>();
    expect(rolled.status).toBe(200);
    expect(rolledBody.nowShowing).toMatchObject({
      movie_id: firstBody.movie.id,
      status: "ready",
    });

    const catalog = await request("/api/library");
    const collectionId = (
      await catalog.json<{ movies: { id: string; collection_id: string }[] }>()
    ).movies[0].collection_id;
    const ordered = await request(`/api/collections/${collectionId}/order`, {
      method: "POST",
      body: JSON.stringify({
        movieIds: [secondBody.movie.id, firstBody.movie.id],
      }),
    });
    const orderedBody = await ordered.json<{
      nowShowing: { movie_id: string; status: string };
    }>();
    expect(ordered.status).toBe(200);
    expect(orderedBody.nowShowing).toMatchObject({
      movie_id: secondBody.movie.id,
      status: "ready",
    });

    await request(`/api/movies/${secondBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 3, phrase: "Sequels can work" }),
    });
    const next = await request("/api/next", { method: "POST" });
    const nextBody = await next.json<{ nowShowing: { movie_id: string } }>();
    expect(next.status).toBe(200);
    expect(nextBody.nowShowing.movie_id).toBe(firstBody.movie.id);
  });

  it("moves and removes collection membership while keeping Now Showing consistent", async () => {
    const target = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Existing Replacement Chapter",
        collectionName: "Replacement Saga",
      }),
    });
    const targetBody = await target.json<{
      movie: { collection_id: string; id: string };
    }>();
    const added = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Editable Chapter",
        collectionName: "Original Saga",
      }),
    });
    const addedBody = await added.json<{
      movie: { collection_id: string; id: string };
    }>();
    const originalCollectionId = addedBody.movie.collection_id;
    await env.DB.prepare(
      "UPDATE collections SET order_confirmed = 1 WHERE id = ?",
    )
      .bind(targetBody.movie.collection_id)
      .run();
    await env.DB.prepare(
      `UPDATE now_showing
       SET movie_id = ?, rolled_at = datetime('now')
       WHERE id = 1`,
    )
      .bind(addedBody.movie.id)
      .run();

    const moved = await request(`/api/movies/${addedBody.movie.id}`, {
      method: "PATCH",
      body: JSON.stringify({ collectionName: "Replacement Saga" }),
    });
    const movedBody = await moved.json<{
      movie: { collection_id: string; collection_name: string };
    }>();
    expect(moved.status).toBe(200);
    expect(movedBody.movie.collection_name).toBe("Replacement Saga");
    expect(movedBody.movie.collection_id).toBe(targetBody.movie.collection_id);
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
      movie_id: targetBody.movie.id,
    });
    expect(
      (
        await env.DB.prepare(
          `SELECT movie_id, position FROM collection_memberships
           WHERE collection_id = ? ORDER BY position`,
        )
          .bind(targetBody.movie.collection_id)
          .all()
      ).results,
    ).toEqual([
      { movie_id: targetBody.movie.id, position: 1 },
      { movie_id: addedBody.movie.id, position: 2 },
    ]);
    expect(
      await env.DB.prepare(
        "SELECT order_confirmed FROM collections WHERE id = ?",
      )
        .bind(targetBody.movie.collection_id)
        .first(),
    ).toEqual({ order_confirmed: 1 });

    const removed = await request(`/api/movies/${addedBody.movie.id}`, {
      method: "PATCH",
      body: JSON.stringify({ collectionName: "" }),
    });
    const removedBody = await removed.json<{
      movie: { collection_id: null; collection_name: null };
    }>();
    expect(removed.status).toBe(200);
    expect(removedBody.movie).toMatchObject({
      collection_id: null,
      collection_name: null,
    });
    expect(
      await env.DB.prepare(
        "SELECT movie_id FROM now_showing WHERE id = 1",
      ).first(),
    ).toEqual({
      movie_id: targetBody.movie.id,
    });
    expect(
      await env.DB.prepare("SELECT id FROM collections WHERE id = ?")
        .bind(targetBody.movie.collection_id)
        .first(),
    ).not.toBeNull();
  });

  it("rejects ratings that use quarter points", async () => {
    const added = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Invalid Rating Movie" }),
    });
    const addedBody = await added.json<{ movie: { id: string } }>();
    const result = await request(`/api/movies/${addedBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 4.25, phrase: "Not allowed" }),
    });
    const resultBody = await result.json<{ error: string }>();
    expect(result.status).toBe(400);
    expect(JSON.stringify(resultBody)).toContain("whole or half points");
  });

  it("filters the complete public catalog and returns 404 for missing resources", async () => {
    const watchedMovie = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "A Watched Integration Movie" }),
    });
    const watchedMovieBody = await watchedMovie.json<{
      movie: { id: string };
    }>();
    const unwatchedMovie = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "An Unwatched Integration Movie" }),
    });
    const unwatchedMovieBody = await unwatchedMovie.json<{
      movie: { id: string };
    }>();
    await request(`/api/movies/${watchedMovieBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 0, phrase: "A deliberate zero" }),
    });

    const all = await request("/api/library?status=all");
    const allBody = await all.json<{ movies: { id: string }[] }>();
    const watched = await request("/api/library?status=watched");
    const watchedBody = await watched.json<{ movies: { id: string }[] }>();
    const unwatched = await request("/api/library?status=unwatched");
    const unwatchedBody = await unwatched.json<{ movies: { id: string }[] }>();

    expect(allBody.movies.map((movie) => movie.id).sort()).toEqual(
      [watchedMovieBody.movie.id, unwatchedMovieBody.movie.id].sort(),
    );
    expect(watchedBody.movies.map((movie) => movie.id)).toEqual([
      watchedMovieBody.movie.id,
    ]);
    expect(unwatchedBody.movies.map((movie) => movie.id)).toEqual([
      unwatchedMovieBody.movie.id,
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
      missingCollection.status,
      missingEdit.status,
      missingRating.status,
      missingDelete.status,
    ]).toEqual([404, 404, 404, 404]);
  });

  it("deletes only unwatched movies and cleans catalog references atomically", async () => {
    const candidate = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Deletion Candidate",
        collectionName: "Deletion Saga",
      }),
    });
    const candidateBody = await candidate.json<{
      movie: { collection_id: string; id: string };
    }>();
    const sibling = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Deletion Sibling",
        collectionName: "Deletion Saga",
      }),
    });
    const siblingBody = await sibling.json<{ movie: { id: string } }>();
    const collectionId = candidateBody.movie.collection_id;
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
      ).bind(candidateBody.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_tmdb_data
         (movie_id, tmdb_id, tmdb_collection_id, refresh_after)
         VALUES (?, 9002, 9000, '1970-01-01T00:00:00.000Z')`,
      ).bind(siblingBody.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_credits
         (movie_id, tmdb_person_id, credit_type, position)
         VALUES (?, 9001, 'cast', 1)`,
      ).bind(candidateBody.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_credits
         (movie_id, tmdb_person_id, credit_type, position)
         VALUES (?, 9002, 'cast', 2)`,
      ).bind(candidateBody.movie.id),
      env.DB.prepare(
        `INSERT INTO movie_credits
         (movie_id, tmdb_person_id, credit_type, position)
         VALUES (?, 9002, 'cast', 1)`,
      ).bind(siblingBody.movie.id),
      env.DB.prepare(
        `UPDATE now_showing
         SET movie_id = ?, rolled_at = datetime('now'), rolled_by = 'local-developer'
         WHERE id = 1`,
      ).bind(candidateBody.movie.id),
      env.DB.prepare(
        `UPDATE collections
         SET updated_at = '2020-01-01T00:00:00.000Z',
             updated_by = 'previous-user'
         WHERE id = ?`,
      ).bind(collectionId),
    ]);

    const deleted = await request(`/api/movies/${candidateBody.movie.id}`, {
      method: "DELETE",
    });
    const deletedBody = await deleted.json<{ deleted: true; id: string }>();
    expect(deleted.status).toBe(200);
    expect(deletedBody).toEqual({
      deleted: true,
      id: candidateBody.movie.id,
    });
    expect(
      await env.DB.prepare("SELECT id FROM movies WHERE id = ?")
        .bind(candidateBody.movie.id)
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

    const orphaned = await request(`/api/movies/${siblingBody.movie.id}`, {
      method: "DELETE",
    });
    expect(orphaned.status).toBe(200);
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

    const watched = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Protected Watched Movie" }),
    });
    const watchedBody = await watched.json<{ movie: { id: string } }>();
    await request(`/api/movies/${watchedBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 3.5, phrase: "Must be retained" }),
    });
    const rejected = await request(`/api/movies/${watchedBody.movie.id}`, {
      method: "DELETE",
    });
    const rejectedBody = await rejected.json<{ error: string }>();
    expect(rejected.status).toBe(409);
    expect(rejectedBody.error).toBe("Watched movies cannot be deleted");
    expect(
      await env.DB.prepare("SELECT id FROM movies WHERE id = ?")
        .bind(watchedBody.movie.id)
        .first(),
    ).not.toBeNull();
  });

  it("accepts rating boundaries and updates one shared watched rating", async () => {
    const first = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Boundary Zero" }),
    });
    const firstBody = await first.json<{ movie: { id: string } }>();
    const second = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Boundary Five" }),
    });
    const secondBody = await second.json<{ movie: { id: string } }>();

    for (const [movieId, score, phrase] of [
      [firstBody.movie.id, 0, "Zero but watched"],
      [secondBody.movie.id, 5, "Five and watched"],
      [firstBody.movie.id, 5, "Updated shared rating"],
    ] as const) {
      const result = await request(`/api/movies/${movieId}/rate`, {
        method: "POST",
        body: JSON.stringify({ phrase, score }),
      });
      expect(result.status).toBe(200);
    }

    for (const invalid of [
      { phrase: "Below range", score: -0.5 },
      { phrase: "Above range", score: 5.5 },
      { phrase: "   ", score: 4 },
    ]) {
      const result = await request(`/api/movies/${firstBody.movie.id}/rate`, {
        method: "POST",
        body: JSON.stringify(invalid),
      });
      expect(result.status).toBe(400);
    }

    const shared = await env.DB.prepare(
      "SELECT COUNT(*) AS count, score, phrase, watched_at FROM ratings WHERE movie_id = ?",
    )
      .bind(firstBody.movie.id)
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
    const empty = await request("/api/roll", {
      method: "POST",
    });
    const emptyBody = await empty.json<{ error: string }>();
    expect(empty.status).toBe(409);
    expect(emptyBody.error).toBe("There are no unwatched movies left");

    const watched = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Already Watched" }),
    });
    const watchedBody = await watched.json<{ movie: { id: string } }>();
    const eligible = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Only Eligible Movie" }),
    });
    const eligibleBody = await eligible.json<{ movie: { id: string } }>();
    await request(`/api/movies/${watchedBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 3, phrase: "Already complete" }),
    });

    const rolled = await request("/api/roll", { method: "POST" });
    const rolledBody = await rolled.json<{
      rolledMovie: { id: string };
      nowShowing: { movie_id: string };
    }>();
    expect(rolledBody.rolledMovie.id).toBe(eligibleBody.movie.id);
    expect(rolledBody.nowShowing.movie_id).toBe(eligibleBody.movie.id);

    const blocked = await request("/api/roll", {
      method: "POST",
    });
    const blockedBody = await blocked.json<{ error: string }>();
    expect(blocked.status).toBe(409);
    expect(blockedBody.error).toBe(
      "Rate the current movie before rolling again",
    );

    await request(`/api/movies/${eligibleBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 4, phrase: "Ready for another roll" }),
    });
    const fresh = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({ title: "Freshly Eligible Movie" }),
    });
    const freshBody = await fresh.json<{ movie: { id: string } }>();
    const rerolled = await request("/api/roll", { method: "POST" });
    const rerolledBody = await rerolled.json<{
      rolledMovie: { id: string };
      nowShowing: { movie_id: string };
    }>();
    expect(rerolledBody.rolledMovie.id).toBe(freshBody.movie.id);
    expect(rerolledBody.nowShowing.movie_id).toBe(freshBody.movie.id);
  });

  it("rejects incomplete collection orders and reports completion", async () => {
    const first = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Order Chapter One",
        collectionName: "Order Saga",
      }),
    });
    const firstBody = await first.json<{ movie: { id: string } }>();
    const second = await request("/api/movies", {
      method: "POST",
      body: JSON.stringify({
        title: "Order Chapter Two",
        collectionName: "Order Saga",
      }),
    });
    const secondBody = await second.json<{ movie: { id: string } }>();
    const catalog = await request("/api/library");
    const catalogBody = await catalog.json<{
      movies: { collection_id: string; id: string }[];
    }>();
    const collectionId = catalogBody.movies[0].collection_id;
    const orderPath = `/api/collections/${collectionId}/order`;

    for (const movieIds of [
      [firstBody.movie.id],
      [firstBody.movie.id, firstBody.movie.id],
      [firstBody.movie.id, "00000000-0000-4000-8000-000000000001"],
    ]) {
      const invalid = await request(orderPath, {
        method: "POST",
        body: JSON.stringify({ movieIds }),
      });
      expect(invalid.status).toBe(400);
    }

    const invalidIdentifier = await request(orderPath, {
      method: "POST",
      body: JSON.stringify({ movieIds: [firstBody.movie.id, ""] }),
    });
    const invalidIdentifierBody = await invalidIdentifier.json<{
      error: string;
    }>();
    expect(invalidIdentifier.status).toBe(400);
    expect(invalidIdentifierBody.error).toBe(
      "Order must contain valid movie identifiers",
    );

    const valid = await request(orderPath, {
      method: "POST",
      body: JSON.stringify({
        movieIds: [secondBody.movie.id, firstBody.movie.id],
      }),
    });
    expect(valid.status).toBe(200);

    const roll = await request("/api/roll", { method: "POST" });
    const rollBody = await roll.json<{ nowShowing: { movie_id: string } }>();
    expect(rollBody.nowShowing.movie_id).toBe(secondBody.movie.id);
    await request(`/api/movies/${secondBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 4, phrase: "First in user order" }),
    });
    const next = await request("/api/next", { method: "POST" });
    const nextBody = await next.json<{ nowShowing: { movie_id: string } }>();
    expect(nextBody.nowShowing.movie_id).toBe(firstBody.movie.id);
    await request(`/api/movies/${firstBody.movie.id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score: 4, phrase: "Collection complete" }),
    });
    const complete = await request("/api/next", { method: "POST" });
    const completeBody = await complete.json<{
      complete: boolean;
      error: string;
    }>();
    expect(complete.status).toBe(409);
    expect(completeBody).toEqual({
      complete: true,
      error: "This collection is complete",
    });
  });
});
