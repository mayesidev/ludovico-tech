import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import {
  api,
  ApiError,
  type AuthState,
  type Movie,
  type MovieDetail,
  type NowShowing,
} from "./api";

const movie: Movie = {
  added_at: "2026-08-07T00:00:00.000Z",
  collection_id: "collection-id",
  collection_name: "Test Saga",
  collection_position: 1,
  id: "movie-id",
  imdb_id: null,
  poster_path: null,
  rating_phrase: null,
  rating_score: null,
  release_date: null,
  runtime_minutes: null,
  version: null,
  version_runtime: null,
  version_reference_url: null,
  title: "Test Movie",
  tmdb_id: null,
  watched_at: null,
};

const movieDetail: MovieDetail = { ...movie, cast: [], directors: [] };

const followHistory = (path: string) =>
  act(() => {
    window.history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

const anonymous: AuthState = {
  user: null,
  authenticated: false,
  local: false,
};

const authenticated: AuthState = {
  user: { displayName: "Invited User", email: "invited@example.test" },
  authenticated: true,
  local: false,
};

const currentNowShowing: NowShowing = {
  cast: [],
  collection_id: null,
  collection_name: null,
  directors: [],
  id: 1,
  movie_id: "current-id",
  poster_path: "/current.jpg",
  rating_phrase: "Already watched",
  rating_score: 4,
  release_date: null,
  status: "watched",
  title: "Current Movie",
  version: null,
  watched_at: "2026-08-19T00:00:00.000Z",
};

const arrange = (auth: AuthState) => {
  vi.spyOn(api, "authMe").mockResolvedValue(auth);
  vi.spyOn(api, "collectionSuggestions").mockResolvedValue({
    collections: [],
  });
  vi.spyOn(api, "movie").mockResolvedValue({
    movie: movieDetail,
  });
  vi.spyOn(api, "library").mockResolvedValue({
    counts: { total: 1, unwatched: 1 },
    movies: [movie],
    pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
  });
  vi.spyOn(api, "home").mockResolvedValue({
    hasNextCollectionMovie: false,
    nowShowing: null,
    posterReelMovies: [movie],
    watchedMovies: [movie],
  });
  vi.spyOn(api, "collection").mockResolvedValue({
    collection: { id: "collection-id", name: "Test Saga" },
    movies: [movie],
    tmdbCollections: [],
  });
};

describe("application authorization presentation", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("lets anonymous visitors browse without rendering mutation controls", async () => {
    arrange(anonymous);
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "No Movie Selected",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Sign In$/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sign In to Roll What’s Next" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Roll What’s Next" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add a Movie" }),
    ).not.toBeInTheDocument();
    expect(api.home).toHaveBeenCalledOnce();

    const library = screen.getByRole("link", { name: "Library" });
    await user.click(library);
    expect(window.location.pathname).toBe("/library");
    expect(library).toHaveAttribute("aria-current", "page");
    expect(api.library).toHaveBeenCalledOnce();
    await user.click(await screen.findByRole("link", { name: "Test Movie" }));
    expect(window.location.pathname).toBe("/movies/movie-id");
    expect(
      screen.getByRole("heading", { level: 1, name: "Test Movie" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Test Saga")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Order" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Return to Library" }),
    ).toHaveAttribute("href", "/library");

    await user.click(screen.getByRole("link", { name: "Ludovico Tech home" }));
    expect(screen.getByRole("link", { name: "Now Showing" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    const credits = screen.getByRole("link", { name: "Credits" });
    await user.click(credits);
    expect(window.location.pathname).toBe("/credits");
    expect(
      screen.getByRole("heading", { level: 1, name: "Credits" }),
    ).toBeVisible();
    expect(credits).toHaveAttribute("aria-current", "page");
    expect(
      screen.queryByRole("contentinfo", { hidden: true }),
    ).not.toBeInTheDocument();
  });

  it("shows contributor controls to an authenticated visitor and logs out safely", async () => {
    arrange(authenticated);
    vi.spyOn(api, "logout").mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("button", { name: "Roll What’s Next" }),
    ).toBeVisible();
    const addMovie = screen.getByRole("button", { name: "Add a Movie" });
    expect(addMovie).toBeVisible();
    await user.click(addMovie);
    expect(screen.getByRole("dialog", { name: "Add a Movie" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close Add Movie" }));
    await waitFor(() => expect(addMovie).toHaveFocus());

    await user.click(screen.getByRole("link", { name: "Library" }));
    expect(window.location.pathname).toBe("/library");
    expect(screen.getByRole("button", { name: "Add a Movie" })).toBeVisible();
    await user.click(await screen.findByRole("link", { name: "Test Movie" }));
    await user.click(screen.getByRole("button", { name: "Edit Movie" }));
    expect(screen.getByRole("dialog", { name: "Edit Movie" })).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("link", { name: "Return to Library" }));
    await user.click(
      screen.getByRole("button", { name: "Sign Out Invited User" }),
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Sign In$/ })).toBeVisible(),
    );
    expect(api.logout).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: "Roll What’s Next" }),
    ).not.toBeInTheDocument();
  });

  it("opens the newly added movie's details", async () => {
    arrange(authenticated);
    vi.spyOn(api, "addMovie").mockResolvedValue({ movie: movieDetail });
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Add a Movie" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Add a Movie" });
    await user.type(
      within(dialog).getByRole("textbox", { name: "Movie title" }),
      "Test Movie",
    );
    await user.click(within(dialog).getByRole("button", { name: "Add Movie" }));

    await waitFor(() =>
      expect(window.location.pathname).toBe("/movies/movie-id"),
    );
    expect(
      screen.queryByRole("dialog", { name: "Add a Movie" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Test Movie" }),
    ).toBeVisible();
    expect(api.movie).not.toHaveBeenCalled();
  });

  it("refreshes authentication and removes mutation controls after a 401", async () => {
    arrange(authenticated);
    vi.mocked(api.authMe)
      .mockResolvedValueOnce(authenticated)
      .mockResolvedValueOnce(anonymous);
    vi.spyOn(api, "roll").mockRejectedValue(
      new ApiError("Authentication required", 401),
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Roll What’s Next" }),
    );

    expect(
      await screen.findByRole("alert", {
        name: "",
      }),
    ).toHaveTextContent("Your session ended. Sign in again to make changes.");
    expect(screen.getByRole("button", { name: /^Sign In$/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Roll What’s Next" }),
    ).not.toBeInTheDocument();
    expect(api.authMe).toHaveBeenCalledTimes(2);
  });

  it("runs the poster reel before revealing the actual Now Showing movie", async () => {
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = vi.fn().mockResolvedValue(undefined);
      },
    );
    arrange(authenticated);
    vi.mocked(api.home).mockResolvedValue({
      hasNextCollectionMovie: false,
      nowShowing: currentNowShowing,
      posterReelMovies: [{ ...movie, poster_path: "/reel.jpg" }],
      watchedMovies: [movie],
    });
    vi.spyOn(api, "roll").mockResolvedValue({
      rolledMovie: { ...movie, id: "rolled-id", title: "Rolled Later Movie" },
      nowShowing: {
        cast: [],
        collection_id: "collection-id",
        collection_name: "Test Saga",
        directors: [],
        id: 1,
        movie_id: "actual-id",
        poster_path: "/actual.jpg",
        rating_phrase: null,
        rating_score: null,
        release_date: null,
        status: "ready",
        title: "Actual First Movie",
        version: null,
        watched_at: null,
      },
    });
    render(<App />);

    const rollButton = await screen.findByRole("button", {
      name: "Roll What’s Next",
    });
    vi.useFakeTimers();
    fireEvent.click(rollButton);

    const reveal = screen.getByRole("status");
    expect(reveal).toHaveTextContent("Rolling...");
    expect(
      within(reveal).getByAltText("Poster for Current Movie"),
    ).toBeVisible();

    await act(async () => {
      await vi.advanceTimersToNextTimerAsync();
    });
    expect(within(reveal).getByAltText("Poster for Test Movie")).toBeVisible();

    await act(async () => {
      await vi.advanceTimersToNextTimerAsync();
    });
    expect(reveal).toHaveTextContent("Now showing: Actual First Movie");
    const winner = within(reveal).getByAltText("Poster for Actual First Movie");
    expect(winner).toBeVisible();
    expect(winner).toHaveAttribute(
      "src",
      expect.stringContaining("/actual.jpg"),
    );

    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("prepares one bounded reel when Strict Mode replays effects", async () => {
    const decode = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = decode;
      },
    );
    arrange(authenticated);
    vi.mocked(api.home).mockResolvedValue({
      hasNextCollectionMovie: false,
      nowShowing: null,
      posterReelMovies: [{ ...movie, poster_path: "/reel.jpg" }],
      watchedMovies: [movie],
    });

    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await screen.findByRole("button", { name: "Roll What’s Next" });
    await waitFor(() => expect(decode).toHaveBeenCalledOnce());
  });

  it("loads movie URLs directly and follows browser history", async () => {
    arrange(anonymous);
    vi.mocked(api.movie).mockImplementation((id) => {
      if (id === "missing-id") {
        return Promise.reject(new ApiError("Movie not found", 404));
      }
      return Promise.resolve({
        movie: { ...movie, cast: [], directors: [], tmdb_id: 603 },
      });
    });
    window.history.replaceState(null, "", "/movies/movie-id");
    render(<App />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Test Movie" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "View on TMDB" })).toHaveAttribute(
      "href",
      "https://www.themoviedb.org/movie/603",
    );
    expect(api.home).not.toHaveBeenCalled();

    window.history.pushState(null, "", "/movies/missing-id");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Movie Not Found",
      }),
    ).toBeVisible();

    window.history.back();
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Test Movie" }),
    ).toBeVisible();
  });

  it("confirms deletion from details and returns to the library", async () => {
    arrange(authenticated);
    vi.spyOn(api, "deleteMovie").mockResolvedValue({
      deleted: true,
      id: movie.id,
    });
    window.history.replaceState(null, "", "/movies/movie-id?from=library");
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Delete Movie" }),
    );
    const confirmation = screen.getByRole("dialog", {
      name: "Delete Test Movie?",
    });
    expect(confirmation).toBeVisible();
    expect(
      screen.getAllByRole("button", { name: "Delete Movie" }),
    ).toHaveLength(1);
    await user.click(
      within(confirmation).getByRole("button", { name: "Delete Movie" }),
    );

    await waitFor(() => expect(window.location.pathname).toBe("/library"));
    expect(api.deleteMovie).toHaveBeenCalledWith("movie-id");
  });

  it("returns to Now Showing after deleting from that context", async () => {
    arrange(authenticated);
    vi.spyOn(api, "deleteMovie").mockResolvedValue({
      deleted: true,
      id: movie.id,
    });
    window.history.replaceState(null, "", "/movies/movie-id?from=now-showing");
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Delete Movie" }),
    );
    const confirmation = screen.getByRole("dialog", {
      name: "Delete Test Movie?",
    });
    await user.click(
      within(confirmation).getByRole("button", { name: "Delete Movie" }),
    );

    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("returns to the Manager's Office after deleting from that context", async () => {
    arrange(authenticated);
    vi.spyOn(api, "deleteMovie").mockResolvedValue({
      deleted: true,
      id: movie.id,
    });
    window.history.replaceState(
      null,
      "",
      "/movies/movie-id?from=manager-office",
    );
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      await screen.findByRole("button", { name: "Delete Movie" }),
    );
    const confirmation = screen.getByRole("dialog", {
      name: "Delete Test Movie?",
    });
    await user.click(
      within(confirmation).getByRole("button", { name: "Delete Movie" }),
    );

    await waitFor(() =>
      expect(window.location.pathname).toBe("/manager-office"),
    );
  });

  it("expires authorization safely while saving collection order", async () => {
    arrange(authenticated);
    vi.mocked(api.authMe)
      .mockResolvedValueOnce(authenticated)
      .mockResolvedValueOnce(anonymous);
    vi.spyOn(api, "order").mockRejectedValue(
      new ApiError("Authentication required", 401),
    );
    window.history.replaceState(null, "", "/collections/collection-id");
    const user = userEvent.setup();
    render(<App />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "Test Saga" }),
    ).toBeVisible();
    expect(api.collection).toHaveBeenCalledWith("collection-id");
    await user.click(screen.getByRole("button", { name: "Save Order" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session ended. Sign in again to make changes.",
    );
    expect(
      screen.getByRole("button", { name: "Sign In to Set the Order" }),
    ).toBeVisible();
    expect(api.order).toHaveBeenCalledWith("collection-id", ["movie-id"]);
  });
});

describe("active route responses", () => {
  const otherMovie: MovieDetail = {
    ...movieDetail,
    id: "other-movie",
    title: "Other Movie",
  };

  it.each(["success", "failure"])(
    "keeps the current movie and edit target after an older %s",
    async (outcome) => {
      arrange(authenticated);
      const old = Promise.withResolvers<{ movie: MovieDetail }>();
      vi.mocked(api.movie)
        .mockReturnValueOnce(old.promise)
        .mockResolvedValue({ movie: otherMovie });
      vi.spyOn(api, "updateMovie").mockResolvedValue({ movie: otherMovie });
      window.history.replaceState(null, "", "/movies/movie-id");
      render(<App />);
      await waitFor(() => expect(api.movie).toHaveBeenCalledWith("movie-id"));
      followHistory("/movies/other-movie");
      expect(
        await screen.findByRole("heading", { name: "Other Movie" }),
      ).toBeVisible();
      await act(() => {
        if (outcome === "success") old.resolve({ movie: movieDetail });
        else old.reject(new ApiError("Old request failed", 500));
        return old.promise.catch(() => undefined);
      });
      expect(
        screen.getByRole("heading", { name: "Other Movie" }),
      ).toBeVisible();
      expect(screen.queryByText("Old request failed")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Edit Movie" }));
      fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
      await waitFor(() =>
        expect(api.updateMovie).toHaveBeenCalledWith(
          "other-movie",
          expect.anything(),
        ),
      );
    },
  );

  it("keeps a newer movie loading when an old request finishes first", async () => {
    arrange(anonymous);
    const old = Promise.withResolvers<{ movie: MovieDetail }>();
    const current = Promise.withResolvers<{ movie: MovieDetail }>();
    vi.mocked(api.movie)
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    window.history.replaceState(null, "", "/movies/movie-id");
    render(<App />);
    await waitFor(() => expect(api.movie).toHaveBeenCalledWith("movie-id"));
    followHistory("/movies/other-movie");
    await waitFor(() => expect(api.movie).toHaveBeenCalledWith("other-movie"));
    await act(() => {
      old.resolve({ movie: movieDetail });
      return old.promise;
    });
    expect(
      screen.queryByRole("heading", {
        name: /Test Movie|Other Movie|Movie Not Found/,
      }),
    ).not.toBeInTheDocument();
    await act(() => {
      current.resolve({ movie: otherMovie });
      return current.promise;
    });
    expect(screen.getByRole("heading", { name: "Other Movie" })).toBeVisible();
  });

  it("does not clear the active route's error when an earlier request succeeds", async () => {
    arrange(anonymous);
    const old = Promise.withResolvers<{ movie: MovieDetail }>();
    vi.mocked(api.movie)
      .mockReturnValueOnce(old.promise)
      .mockRejectedValueOnce(new ApiError("Current request failed", 503));
    window.history.replaceState(null, "", "/movies/movie-id");
    render(<App />);
    await waitFor(() => expect(api.movie).toHaveBeenCalledWith("movie-id"));
    followHistory("/movies/other-movie");
    expect(await screen.findByText("Current request failed")).toBeVisible();
    await act(() => {
      old.resolve({ movie: movieDetail });
      return old.promise;
    });
    expect(screen.getByText("Current request failed")).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Test Movie" }),
    ).not.toBeInTheDocument();
  });

  it("clears a shared rating draft when a conflict reveals a different movie", async () => {
    arrange(authenticated);
    window.history.replaceState(null, "", "/");
    const ready = {
      ...currentNowShowing,
      status: "ready" as const,
      rating_score: null,
      rating_phrase: null,
      watched_at: null,
    };
    const home = {
      hasNextCollectionMovie: false,
      posterReelMovies: [],
      watchedMovies: [],
    };
    vi.mocked(api.home)
      .mockResolvedValueOnce({ ...home, nowShowing: ready })
      .mockResolvedValue({
        ...home,
        nowShowing: { ...ready, movie_id: "next-id", title: "Next Movie" },
      });
    const submit = vi
      .spyOn(api, "rate")
      .mockRejectedValue(
        new ApiError("The shared rating is already final", 409),
      );
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByText("Rating", { exact: true }));
    await user.keyboard("{ArrowRight}");
    const name = "Custom rating phrase (required)";
    await user.type(screen.getByRole("textbox", { name }), "First movie");
    await user.click(screen.getByRole("button", { name: "Rate It" }));

    expect(
      await screen.findByRole("heading", { name: "Next Movie" }),
    ).toBeVisible();
    expect(screen.getByRole("slider", { name: "Rating" })).toHaveValue("2.5");
    expect(screen.getByRole("textbox", { name })).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Rate It" }));
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      "current-id",
      3,
      "First movie",
    );
  });

  it("shows the saved personal rating after a conflict and hides attributed ratings on sign-out", async () => {
    arrange(authenticated);
    const watched = {
      ...movieDetail,
      rating_score: 0,
      rating_phrase: "Shared",
      personalRatings: [
        { id: 1, by: "Alex", score: 4, phrase: "Tickets", mine: false },
      ],
    };
    vi.mocked(api.movie)
      .mockResolvedValueOnce({ movie: watched })
      .mockResolvedValue({
        movie: {
          ...watched,
          personalRatings: [
            ...watched.personalRatings,
            { id: 2, by: "Invited User", score: 0, phrase: null, mine: true },
          ],
        },
      });
    const submit = vi
      .spyOn(api, "ratePersonally")
      .mockRejectedValue(
        new ApiError("Your personal rating is already final", 409),
      );
    vi.spyOn(api, "logout").mockResolvedValue({ ok: true });
    window.history.replaceState(null, "", "/movies/movie-id");
    const user = userEvent.setup();
    render(<App />);
    const ratings = await screen.findByRole("region", {
      name: "Personal ratings",
    });
    expect(within(ratings).getByText("4 Tickets")).toBeVisible();
    const input = within(ratings).getByRole("textbox", {
      name: "Custom rating phrase (optional)",
    });
    expect(input).toHaveAttribute("maxlength", "120");
    await user.type(input, "  Popcorn  ");
    await user.click(
      within(ratings).getByRole("button", { name: "Save My Rating" }),
    );
    expect(submit).toHaveBeenCalledWith(movie.id, 2.5, "Popcorn");
    expect(
      await screen.findByText("Your personal rating is already final"),
    ).toBeVisible();
    expect(within(ratings).getByText("0 Shared")).toBeVisible();
    expect(within(ratings).queryByRole("slider")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Sign Out Invited User" }),
    );
    expect(ratings).not.toBeInTheDocument();
    expect(screen.getByText("0 Shared")).toBeVisible();
  });

  it("clears a current movie error when a mutation refresh confirms it is missing", async () => {
    arrange(authenticated);
    const rating =
      Promise.withResolvers<Awaited<ReturnType<typeof api.rate>>>();
    vi.spyOn(api, "rate").mockReturnValue(rating.promise);
    vi.mocked(api.home).mockResolvedValue({
      hasNextCollectionMovie: false,
      nowShowing: {
        ...currentNowShowing,
        status: "ready",
        rating_score: null,
        rating_phrase: null,
      },
      posterReelMovies: [],
      watchedMovies: [],
    });
    vi.mocked(api.movie)
      .mockRejectedValueOnce(new ApiError("Temporary movie failure", 503))
      .mockRejectedValueOnce(new ApiError("Movie not found", 404));
    window.history.replaceState(null, "", "/");
    const user = userEvent.setup();
    render(<App />);
    await user.type(
      await screen.findByRole("textbox", {
        name: "Custom rating phrase (required)",
      }),
      "Group phrase",
    );
    await user.click(screen.getByRole("button", { name: "Rate It" }));
    followHistory("/movies/movie-id");
    expect(await screen.findByText("Temporary movie failure")).toBeVisible();
    await act(() => {
      rating.resolve({ nowShowing: currentNowShowing });
      return rating.promise;
    });
    await waitFor(() => expect(api.movie).toHaveBeenCalledTimes(2));
    expect(
      screen.getByRole("heading", { name: "Movie Not Found" }),
    ).toBeVisible();
    expect(
      screen.queryByText("Temporary movie failure"),
    ).not.toBeInTheDocument();
  });

  it.each(["success", "not found"])(
    "keeps a newer collection after an old collection %s",
    async (outcome) => {
      arrange(authenticated);
      const old =
        Promise.withResolvers<Awaited<ReturnType<typeof api.collection>>>();
      vi.mocked(api.collection)
        .mockReturnValueOnce(old.promise)
        .mockResolvedValue({
          collection: { id: "other-collection", name: "Other Saga" },
          movies: [
            {
              ...otherMovie,
              collection_id: "other-collection",
              collection_name: "Other Saga",
            },
          ],
          tmdbCollections: [],
        });
      vi.spyOn(api, "order").mockResolvedValue({
        nowShowing: currentNowShowing,
      });
      window.history.replaceState(null, "", "/collections/collection-id");
      render(<App />);
      await waitFor(() =>
        expect(api.collection).toHaveBeenCalledWith("collection-id"),
      );
      followHistory("/collections/other-collection");
      expect(
        await screen.findByRole("heading", { name: "Other Saga" }),
      ).toBeVisible();
      await act(() => {
        if (outcome === "success")
          old.resolve({
            collection: { id: "collection-id", name: "Test Saga" },
            movies: [movie],
            tmdbCollections: [],
          });
        else old.reject(new ApiError("Old collection missing", 404));
        return old.promise.catch(() => undefined);
      });
      expect(screen.getByRole("heading", { name: "Other Saga" })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Save Order" }));
      await waitFor(() =>
        expect(api.order).toHaveBeenCalledWith("other-collection", [
          "other-movie",
        ]),
      );
    },
  );

  it("refreshes the current route when a mutation finishes after navigation", async () => {
    arrange(authenticated);
    const mutation =
      Promise.withResolvers<Awaited<ReturnType<typeof api.updateMovie>>>();
    vi.spyOn(api, "updateMovie").mockReturnValue(mutation.promise);
    vi.mocked(api.movie)
      .mockResolvedValueOnce({ movie: movieDetail })
      .mockResolvedValueOnce({ movie: otherMovie })
      .mockResolvedValue({
        movie: { ...otherMovie, title: "Other Movie Refreshed" },
      });
    window.history.replaceState(null, "", "/movies/movie-id");
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Edit Movie" }));
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    followHistory("/movies/other-movie");
    expect(
      await screen.findByRole("heading", { name: "Other Movie" }),
    ).toBeVisible();
    await act(() => {
      mutation.resolve({ movie });
      return mutation.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Other Movie Refreshed" }),
    ).toBeVisible();
    expect(vi.mocked(api.movie).mock.calls.map(([id]) => id)).toEqual([
      "movie-id",
      "other-movie",
      "other-movie",
    ]);
  });
});
