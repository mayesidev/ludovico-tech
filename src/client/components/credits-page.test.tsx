import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CreditsPage } from "./credits-page";

describe("credits page", () => {
  it("shows the default watchlist description and provider credits", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ version: "v1.4.1" }),
    );
    render(<CreditsPage />);

    const article = screen.getByRole("article");
    expect(
      within(article).getByRole("heading", { level: 1, name: "Credits" }),
    ).toBeVisible();
    const background = within(article).getByRole("region", {
      name: "Background",
    });
    expect(
      await within(background).findByText(/pick one at random for movie night/),
    ).toBeVisible();

    expect(
      within(background).getByText(/Ludovico Technique in A Clockwork Orange/),
    ).toBeVisible();

    const production = within(article).getByRole("region", {
      name: "Production",
    });
    const sourceLink = within(production).getByRole("link", {
      name: "Ludovico Tech on GitHub",
    });
    expect(sourceLink).toHaveAttribute(
      "href",
      "https://github.com/mayesidev/ludovico-tech",
    );
    const licenseLink = within(production).getByRole("link", {
      name: "MIT License",
    });
    expect(licenseLink).toHaveAttribute(
      "href",
      "https://github.com/mayesidev/ludovico-tech/blob/main/LICENSE",
    );
    expect(await within(production).findByText("v1.4.1")).toBeVisible();
    const productionTerms = within(production).getAllByRole("term");
    expect(productionTerms.map((term) => term.textContent)).toEqual([
      "Version",
      "Source Code",
      "License",
    ]);

    const movieData = within(article).getByRole("region", {
      name: "Movie Data",
    });
    expect(background).toAppearBefore(production);
    expect(background).toAppearBefore(movieData);
    expect(
      within(movieData).getByRole("link", { name: "The Movie Database" }),
    ).toHaveAttribute("href", "https://www.themoviedb.org/");
    expect(within(movieData).getByRole("img", { name: "TMDB" })).toBeVisible();
    const tmdbNotice = within(movieData).getByText(
      "This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.",
    );
    expect(tmdbNotice).toBeVisible();
  });

  it("shows shared credits immediately and fills in the deployment text when ready", async () => {
    const description = ["Family movie night", "Next up: <em>Jaws</em>"];
    const response = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValue(response.promise);

    render(<CreditsPage />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading credits");
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
    const background = screen.getByRole("region", { name: "Background" });
    expect(screen.getAllByRole("region")[0]).toBe(background);
    expect(background).toHaveAttribute("aria-busy", "true");
    expect(within(background).queryByRole("paragraph")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Ludovico Tech on GitHub" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "MIT License" })).toBeVisible();
    expect(
      screen.getByRole("link", { name: "The Movie Database" }),
    ).toBeVisible();
    expect(screen.getByText(/This application uses TMDB/)).toBeVisible();

    response.resolve(Response.json({ description, version: "v1.4.1" }));
    const first = await within(background).findByText(description[0]);
    const second = within(background).getByText(description[1]);
    expect(first).toBeVisible();
    expect(second).toBeVisible();
    expect(first).toAppearBefore(second);
    expect(background).toHaveAttribute("aria-busy", "false");
    expect(within(background).getAllByRole("paragraph")).toHaveLength(
      description.length,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("v1.4.1")).toBeVisible();
    expect(screen.getByRole("img", { name: "TMDB" })).toBeVisible();
  });

  it("shows shared credits when the request stalls and ignores a late response", async () => {
    vi.useFakeTimers();
    try {
      const response = Promise.withResolvers<Response>();
      vi.mocked(fetch).mockReturnValue(response.promise);
      render(<CreditsPage />);
      expect(screen.getByRole("status")).toHaveTextContent("Loading credits");

      await act(() => vi.runOnlyPendingTimersAsync());
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      const background = screen.getByRole("region", { name: "Background" });
      expect(within(background).getByRole("alert")).toBeVisible();
      expect(screen.getByText("Unavailable")).toBeVisible();
      expect(
        screen.getByRole("link", { name: "Ludovico Tech on GitHub" }),
      ).toBeVisible();
      expect(screen.getByRole("link", { name: "MIT License" })).toBeVisible();
      expect(screen.getByText(/This application uses TMDB/)).toBeVisible();

      await act(() => {
        response.resolve(
          Response.json({ version: "v1", description: ["Late story"] }),
        );
        return response.promise;
      });
      expect(screen.queryByText("Late story")).not.toBeInTheDocument();
      expect(within(background).getByRole("alert")).toBeVisible();
      expect(screen.getByText("Unavailable")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["HTTP error", Response.json({ error: "Maintenance" }, { status: 503 })],
    [
      "HTML with status 200",
      new Response("<!doctype html><title>Movie club</title>", {
        headers: { "Content-Type": "text/html" },
      }),
    ],
    ["null response", Response.json(null)],
    ["missing version", Response.json({})],
    ["blank version", Response.json({ version: " " })],
    ["invalid version", Response.json({ version: 42 })],
    [
      "string description",
      Response.json({ version: "v1", description: "A single string" }),
    ],
    ["null description", Response.json({ version: "v1", description: null })],
    ["empty description", Response.json({ version: "v1", description: [] })],
    [
      "blank paragraph",
      Response.json({ version: "v1", description: ["First", "  "] }),
    ],
    [
      "invalid paragraph",
      Response.json({ version: "v1", description: ["First", {}] }),
    ],
  ])(
    "shows a background error and keeps shared credits visible for %s",
    async (_, response) => {
      vi.mocked(fetch).mockResolvedValueOnce(response);
      render(<CreditsPage />);

      expect(await screen.findByText("Unavailable")).toBeVisible();
      const background = screen.getByRole("region", { name: "Background" });
      expect(background).toHaveAttribute("aria-busy", "false");
      expect(within(background).getByRole("alert")).toHaveTextContent(
        "Couldn’t load the background and version.",
      );
      expect(screen.getByRole("link", { name: "MIT License" })).toBeVisible();
      expect(screen.getByRole("img", { name: "TMDB" })).toBeVisible();
      expect(screen.getByText(/This application uses TMDB/)).toBeVisible();
    },
  );
});
