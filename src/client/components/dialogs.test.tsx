import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { api, type Movie } from "../api";
import type { RunAction } from "../types";
import { EditMovieDialog } from "./edit-movie-dialog";

const movie = (id: string, title: string): Movie => ({
  added_at: "2026-08-07T00:00:00.000Z",
  collection_id: "collection-id",
  collection_name: "Test Saga",
  collection_position: 1,
  id,
  imdb_id: null,
  poster_path: null,
  rating_phrase: null,
  rating_score: null,
  release_date: null,
  runtime_minutes: null,
  version: null,
  version_runtime: null,
  version_reference_url: null,
  title,
  tmdb_id: null,
  watched_at: null,
});

const run: RunAction = async (action, after) => {
  await action();
  after?.();
};

function EditHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open edit</button>
      {open && (
        <EditMovieDialog
          busy={false}
          movie={movie("movie-id", "Original Title")}
          onAuthExpired={vi.fn().mockResolvedValue(undefined)}
          onClose={() => setOpen(false)}
          run={run}
        />
      )}
    </>
  );
}

describe("accessible dialogs", () => {
  it("names the edit dialog, validates, focuses, escapes, and restores focus", async () => {
    vi.spyOn(api, "updateMovie").mockResolvedValue({
      movie: movie("movie-id", "Updated Title"),
    });
    const user = userEvent.setup();
    render(<EditHarness />);

    const trigger = screen.getByRole("button", { name: "Open edit" });
    await user.click(trigger);
    expect(screen.getByRole("dialog", { name: "Edit Movie" })).toBeVisible();
    const input = screen.getByRole("textbox", { name: "Movie title" });
    await waitFor(() => expect(input).toHaveFocus());
    await user.clear(input);
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(screen.getByText("Enter a movie title.")).toHaveRole("alert");
    expect(api.updateMovie).not.toHaveBeenCalled();

    await user.type(input, "Updated Title");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));
    expect(api.updateMovie).toHaveBeenCalledWith("movie-id", {
      collectionName: "Test Saga",
      imdbId: null,
      title: "Updated Title",
      tmdbId: null,
      version: null,
      versionReferenceUrl: null,
      versionRuntime: null,
    });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(trigger);
    const reopenedTitle = screen.getByRole("textbox", { name: "Movie title" });
    await waitFor(() => expect(reopenedTitle).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("searches again after a title change and updates collection membership", async () => {
    vi.spyOn(api, "tmdbSearch").mockResolvedValue({
      results: [
        {
          id: 42,
          posterPath: null,
          releaseDate: "2026-08-10",
          title: "Authoritative Title",
        },
        {
          id: 43,
          posterPath: null,
          releaseDate: null,
          title: "Another Title",
        },
      ],
    });
    vi.spyOn(api, "updateMovie").mockResolvedValue({
      movie: {
        ...movie("movie-id", "Authoritative Title"),
        collection_name: "New Saga",
        tmdb_id: 42,
      },
    });
    const checkId = vi.spyOn(api, "tmdbMovie");
    const user = userEvent.setup();
    render(<EditHarness />);

    await user.click(screen.getByRole("button", { name: "Open edit" }));
    const title = screen.getByRole("textbox", { name: "Movie title" });
    await waitFor(() => expect(title).toHaveFocus());
    await user.clear(title);
    await user.type(title, "Candidate Title");
    expect(
      screen.queryByText(/TMDB #[0-9]+ will be checked/),
    ).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    const result = await screen.findByRole("button", {
      name: /Authoritative Title/,
    });
    const search = screen.getByRole("button", { name: "Search TMDB" });
    const tmdbId = screen.getByRole("textbox", { name: /TMDB movie ID/ });
    await waitFor(() => expect(search).toBeEnabled());
    for (const target of [search, tmdbId, result]) {
      await user.tab();
      await waitFor(() => expect(target).toHaveFocus());
    }
    await user.keyboard("{Enter}");
    expect(
      screen.queryByRole("button", { name: /Authoritative Title/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Another Title/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Confirmed: Authoritative Title (TMDB #42)",
    );
    await waitFor(() => expect(screen.getByRole("status")).toHaveFocus());
    expect(
      screen.queryByRole("button", { name: "Check ID" }),
    ).not.toBeInTheDocument();
    expect(checkId).not.toHaveBeenCalled();
    const collection = screen.getByRole("combobox", {
      name: "Collection",
    });
    await user.clear(collection);
    await user.type(collection, "New Saga");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(api.updateMovie).toHaveBeenCalledWith("movie-id", {
      collectionName: "New Saga",
      imdbId: null,
      title: "Authoritative Title",
      tmdbId: 42,
      version: null,
      versionReferenceUrl: null,
      versionRuntime: null,
    });
  });

  it("loads an existing version and clears it when the toggle is unchecked", async () => {
    const versionedMovie: Movie = {
      ...movie("versioned-id", "Batman"),
      tmdb_id: 268,
      version: "Director's Cut",
      version_reference_url: "https://example.com/batman-directors-cut",
      version_runtime: 132,
    };
    vi.spyOn(api, "updateMovie").mockResolvedValue({
      movie: {
        ...versionedMovie,
        version: null,
        version_reference_url: null,
        version_runtime: null,
      },
    });
    const user = userEvent.setup();
    render(
      <EditMovieDialog
        busy={false}
        movie={versionedMovie}
        onAuthExpired={vi.fn().mockResolvedValue(undefined)}
        onClose={vi.fn()}
        run={run}
      />,
    );

    const toggle = screen.getByRole("checkbox", {
      name: /Specify a Version/,
    });
    expect(toggle).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Version" })).toHaveValue(
      "Director's Cut",
    );
    expect(
      screen.getByRole("spinbutton", {
        name: "Version Runtime (minutes)",
      }),
    ).toHaveValue(132);

    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(api.updateMovie).toHaveBeenCalledWith("versioned-id", {
      collectionName: "Test Saga",
      imdbId: null,
      title: "Batman",
      tmdbId: undefined,
      version: null,
      versionReferenceUrl: null,
      versionRuntime: null,
    });
  });

  it("loads and normalizes an edited IMDb reference", async () => {
    const linkedMovie: Movie = {
      ...movie("imdb-id", "The Rock"),
      imdb_id: "tt0117500",
    };
    vi.spyOn(api, "updateMovie").mockResolvedValue({
      movie: { ...linkedMovie, imdb_id: "tt0117509" },
    });
    const user = userEvent.setup();
    render(
      <EditMovieDialog
        busy={false}
        movie={linkedMovie}
        onAuthExpired={vi.fn().mockResolvedValue(undefined)}
        onClose={vi.fn()}
        run={run}
      />,
    );

    const imdbInput = screen.getByRole("textbox", {
      name: "IMDb ID or URL (optional)",
    });
    expect(imdbInput).toHaveValue("tt0117500");
    await user.clear(imdbInput);
    await user.type(
      imdbInput,
      "https://m.imdb.com/title/TT0117509/?ref_=fn_all_ttl_1",
    );
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    expect(api.updateMovie).toHaveBeenCalledWith("imdb-id", {
      collectionName: "Test Saga",
      imdbId: "tt0117509",
      title: "The Rock",
      tmdbId: undefined,
      version: null,
      versionReferenceUrl: null,
      versionRuntime: null,
    });
  });
});
