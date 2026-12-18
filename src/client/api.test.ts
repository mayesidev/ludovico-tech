import { describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api";

const jsonResponse = (body: unknown = {}, status = 200) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    status,
  });

describe("client API", () => {
  it("uses the stable routes and request bodies", async () => {
    const fetchMock = vi
      .mocked(fetch)
      .mockImplementation(() => Promise.resolve(jsonResponse()));

    await api.authMe();
    await api.logout();
    await api.home();
    await api.library({
      direction: "desc",
      page: 2,
      pageSize: 25,
      search: "Movie & sequel",
      sort: "rating",
      status: "watched",
    });
    await api.collection("collection-id");
    await api.collectionSuggestions("Saga & sequels");
    await api.roll();
    await api.next();
    await api.rate("movie-id", 4.5, "Custom phrase");
    await api.order("collection-id", ["first", "second"]);
    await api.addMovie({
      collectionName: "Saga",
      imdbId: "tt0117509",
      title: "Movie",
      tmdbId: 42,
    });
    await api.updateMovie("movie-id", { imdbId: null, title: "New title" });
    await api.deleteMovie("movie-id");
    await api.tmdbSearch("A movie & sequel");
    await api.tmdbMovie(42);
    await api.tmdbRefreshRunStatus();
    await api.tmdbRefreshOverview({
      dateSearch: "",
      direction: "asc",
      page: 1,
      pageSize: 50,
      search: "",
      sort: "state",
      state: "all",
    });
    await api.tmdbRefreshQueue({
      dateSearch: "2026-08-23T18:45:00.000Z",
      direction: "desc",
      page: 2,
      pageSize: 25,
      search: "Current",
      sort: "fetchedAt",
      state: "current",
    });
    await api.queueTmdbRefetch("movie/id");
    await api.updateTmdbRefreshSchedule({
      batchSize: 50,
      intervalMinutes: 360,
    });
    await api.runTmdbRefresh();

    const requests = fetchMock.mock.calls.map(([url, options]) => {
      const { method = "GET", body } = options ?? {};
      const route = `${method} ${url instanceof Request ? url.url : url}`;
      return typeof body === "string"
        ? [route, JSON.parse(body) as unknown]
        : [route];
    });
    expect(requests).toEqual(
      expect.arrayContaining([
        ["GET /api/auth/me"],
        ["POST /api/auth/logout"],
        ["GET /api/home"],
        [
          "GET /api/library?direction=desc&page=2&pageSize=25&search=Movie+%26+sequel&sort=rating&status=watched",
        ],
        ["GET /api/collections/collection-id"],
        ["GET /api/collections/suggestions?search=Saga%20%26%20sequels"],
        ["POST /api/roll"],
        ["POST /api/next"],
        [
          "POST /api/movies/movie-id/rate",
          { phrase: "Custom phrase", score: 4.5 },
        ],
        [
          "POST /api/collections/collection-id/order",
          { movieIds: ["first", "second"] },
        ],
        [
          "POST /api/movies",
          {
            collectionName: "Saga",
            imdbId: "tt0117509",
            title: "Movie",
            tmdbId: 42,
          },
        ],
        ["PATCH /api/movies/movie-id", { imdbId: null, title: "New title" }],
        ["DELETE /api/movies/movie-id"],
        ["GET /api/tmdb/search?query=A%20movie%20%26%20sequel"],
        ["GET /api/tmdb/movies/42"],
        ["GET /api/tmdb-refresh/run-status"],
        [
          "GET /api/tmdb-refresh/overview?dateSearch=&direction=asc&page=1&pageSize=50&search=&sort=state&state=all",
        ],
        [
          "GET /api/tmdb-refresh/items?dateSearch=2026-08-23T18%3A45%3A00.000Z&direction=desc&page=2&pageSize=25&search=Current&sort=fetchedAt&state=current",
        ],
        ["POST /api/tmdb-refresh/items/movie%2Fid/refetch"],
        [
          "PATCH /api/tmdb-refresh/schedule",
          { batchSize: 50, intervalMinutes: 360 },
        ],
        ["POST /api/tmdb-refresh/run"],
      ]),
    );
  });

  it("returns parsed JSON and preserves a safe HTTP error status", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ authenticated: false, user: null, local: false }),
    );
    await expect(api.authMe()).resolves.toEqual({
      user: null,
      authenticated: false,
      local: false,
    });

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: "Authentication required" }, 401),
    );
    await expect(api.roll()).rejects.toEqual(
      expect.objectContaining<ApiError>({
        message: "Authentication required",
        name: "ApiError",
        status: 401,
      }),
    );

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("not json", { status: 502 }),
    );
    await expect(api.home()).rejects.toMatchObject({
      message: "Something went wrong",
      status: 502,
    });

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ error: { issues: [{ message: "Invalid UUID" }] } }, 400),
    );
    await expect(
      api.order("collection-id", ["movie-imported"]),
    ).rejects.toMatchObject({
      message: "Request validation failed",
      status: 400,
    });
  });
});
