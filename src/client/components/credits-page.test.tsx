import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { CreditsPage } from "./credits-page";

describe("credits page", () => {
  it("presents the project and provider credits", async () => {
    vi.spyOn(api, "credits").mockResolvedValue({
      version: "v1.4.1",
    });
    render(<CreditsPage />);

    const article = screen.getByRole("article");
    expect(
      within(article).getByRole("heading", { level: 1, name: "Credits" }),
    ).toBeVisible();
    const background = await within(article).findByRole("region", {
      name: "Background",
    });
    expect(
      within(background).getByText(
        /shared movie watchlist for a group of friends/,
      ),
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
    expect(
      within(movieData).getByRole("link", { name: "The Movie Database" }),
    ).toHaveAttribute("href", "https://www.themoviedb.org/");
    expect(within(movieData).getByRole("img", { name: "TMDB" })).toBeVisible();
    const tmdbNotice = within(movieData).getByText(
      "This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.",
    );
    expect(tmdbNotice).toBeVisible();
  });

  it("shows only the deployment's paragraphs as plain text", async () => {
    const description = ["Family movie night", "Next up: <em>Jaws</em>"];
    vi.spyOn(api, "credits").mockResolvedValue({
      description,
      version: "v1.4.1",
    });

    render(<CreditsPage />);
    expect(screen.queryByText(/group of friends/)).not.toBeInTheDocument();
    const background = await screen.findByRole("region", {
      name: "Background",
    });
    expect(
      within(background)
        .getAllByRole("paragraph")
        .map((p) => p.textContent),
    ).toEqual(description);
    expect(screen.getByText("v1.4.1")).toBeVisible();
    expect(screen.getByRole("img", { name: "TMDB" })).toBeVisible();
  });

  it("keeps shared credits available when deployment details cannot be loaded", async () => {
    const credits = Promise.reject(new Error("Failed to load credits"));
    const load = vi.spyOn(api, "credits").mockReturnValue(credits);

    render(<CreditsPage />);
    expect(load).toHaveBeenCalledOnce();
    await act(() => credits.catch(() => undefined));

    expect(
      screen.queryByRole("region", { name: "Background" }),
    ).not.toBeInTheDocument();

    expect(screen.getByText("Version")).toBeVisible();
    expect(screen.getByText("Unavailable")).toBeVisible();
    expect(screen.getByRole("img", { name: "TMDB" })).toBeVisible();
    expect(screen.getByText(/This application uses TMDB/)).toBeVisible();
  });
});
