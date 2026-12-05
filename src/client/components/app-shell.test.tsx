import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Movie } from "../api";
import { POSTER_REEL_INTERVAL_MS } from "../lib/poster-reel";
import { AppHeader, RollReveal } from "./app-shell";

const reelMovie = (id: string): Movie => ({
  added_at: "2026-08-07T00:00:00.000Z",
  collection_id: null,
  id,
  imdb_id: null,
  poster_path: `/${id}.jpg`,
  rating_phrase: null,
  rating_score: null,
  release_date: null,
  runtime_minutes: null,
  version: null,
  version_runtime: null,
  version_reference_url: null,
  title: `Movie ${id}`,
  tmdb_id: null,
  watched_at: null,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("site identity", () => {
  it("shows the Ludovico Tech name and program subtitle", () => {
    render(
      <AppHeader
        auth={null}
        onLogin={vi.fn()}
        onLogout={vi.fn()}
        onNavigate={vi.fn()}
        tab="home"
      />,
    );

    expect(screen.getByText("Ludovico Tech")).toBeVisible();
    expect(
      screen.getByLabelText("A Pop Culture Re-education Program"),
    ).toBeVisible();
    const brand = screen.getByRole("link", { name: "Ludovico Tech home" });
    const logo = within(brand).getByAltText("");
    expect(logo).toHaveAttribute("src", "/favicon.svg");
    expect(logo).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByText("The watch club")).not.toBeInTheDocument();
  });

  it("keeps Credits in the primary navigation before authentication controls", () => {
    render(
      <AppHeader
        auth={{ user: null, authenticated: false, local: false }}
        onLogin={vi.fn()}
        onLogout={vi.fn()}
        onNavigate={vi.fn()}
        tab="credits"
      />,
    );

    const primaryNavigation = screen.getByRole("navigation", {
      name: "Primary navigation",
    });
    const credits = within(primaryNavigation).getByRole("link", {
      name: "Credits",
    });
    const signIn = screen.getByRole("button", { name: "Sign In" });

    expect(credits).toHaveAttribute("aria-current", "page");
    expect(
      primaryNavigation.compareDocumentPosition(signIn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows TMDB operations only to authenticated contributors", () => {
    const { rerender } = render(
      <AppHeader
        auth={{ user: null, authenticated: false, local: false }}
        onLogin={vi.fn()}
        onLogout={vi.fn()}
        onNavigate={vi.fn()}
        tab="home"
      />,
    );
    expect(
      screen.queryByRole("link", { name: "Manager's Office" }),
    ).not.toBeInTheDocument();

    rerender(
      <AppHeader
        auth={{
          user: { displayName: "Contributor", email: "c@example.test" },
          authenticated: true,
          local: false,
        }}
        onLogin={vi.fn()}
        onLogout={vi.fn()}
        onNavigate={vi.fn()}
        showTmdbStatus
        tab="tmdb-status"
      />,
    );
    expect(
      screen.getByRole("link", { name: "Manager's Office" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      screen.getByRole("link", { name: "Manager's Office" }),
    ).toHaveAttribute("href", "/manager-office");
  });
});

describe("random selection reveal", () => {
  it("announces the roll while waiting for the first poster", () => {
    render(<RollReveal reel={[]} starting={null} selected={null} />);

    expect(screen.getByRole("status")).toHaveTextContent("Rolling...");
    expect(screen.queryByAltText(/Poster for/)).not.toBeInTheDocument();
  });

  it("shows the current movie until the decoded reel is available", () => {
    const { rerender } = render(
      <RollReveal
        reel={[]}
        starting={{ posterPath: "/current.jpg", title: "Current Movie" }}
        selected={null}
      />,
    );

    expect(screen.getByAltText("Poster for Current Movie")).toHaveAttribute(
      "src",
      "https://image.tmdb.org/t/p/w500/current.jpg",
    );

    rerender(
      <RollReveal
        reel={[reelMovie("one")]}
        starting={{ posterPath: "/current.jpg", title: "Current Movie" }}
        selected={null}
      />,
    );

    expect(screen.getByAltText("Poster for Movie one")).toHaveAttribute(
      "src",
      "https://image.tmdb.org/t/p/w342/one.jpg",
    );
    expect(
      screen.queryByAltText("Poster for Current Movie"),
    ).not.toBeInTheDocument();
  });

  it("cycles through the prepared poster reel without repeatedly announcing titles", async () => {
    vi.useFakeTimers();
    render(
      <RollReveal
        reel={[reelMovie("one"), reelMovie("two")]}
        starting={null}
        selected={null}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Rolling...");
    expect(screen.getByAltText("Poster for Movie one")).toBeInTheDocument();

    await act(() => vi.advanceTimersByTime(POSTER_REEL_INTERVAL_MS));

    expect(screen.getByAltText("Poster for Movie two")).toBeInTheDocument();
    expect(
      screen.getByText("Rolling...", { selector: ".sr-only" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Movie two", { selector: ".sr-only" }),
    ).not.toBeInTheDocument();

    await act(() => vi.advanceTimersByTime(POSTER_REEL_INTERVAL_MS));

    expect(screen.getByAltText("Poster for Movie two")).toBeInTheDocument();
    expect(
      screen.queryByAltText("Poster for Movie one"),
    ).not.toBeInTheDocument();
  });

  it("announces and displays the actual Now Showing result", () => {
    render(
      <RollReveal
        reel={[reelMovie("rolled")]}
        starting={null}
        selected={{ posterPath: "/actual.jpg", title: "Actual First Movie" }}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Now showing: Actual First Movie",
    );
    expect(
      screen.getByAltText("Poster for Actual First Movie"),
    ).toBeInTheDocument();
  });

  it("does not rapidly cycle posters when reduced motion is requested", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true })),
    );
    render(
      <RollReveal
        reel={[reelMovie("one"), reelMovie("two")]}
        starting={null}
        selected={null}
      />,
    );

    await act(() => vi.advanceTimersByTime(POSTER_REEL_INTERVAL_MS * 2));

    expect(screen.getByAltText("Poster for Movie one")).toBeInTheDocument();
    expect(
      screen.queryByAltText("Poster for Movie two"),
    ).not.toBeInTheDocument();
  });
});
