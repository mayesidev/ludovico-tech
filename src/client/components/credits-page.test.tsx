import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { CreditsPage } from "./credits-page";

describe("credits page", () => {
  it("presents the project and provider credits", async () => {
    vi.spyOn(api, "health").mockResolvedValue({
      commit: "release-commit",
      environment: "production",
      ok: true,
      version: "v1.4.1",
    });
    render(<CreditsPage />);

    const article = screen.getByRole("article");
    expect(
      within(article).getByRole("heading", { level: 1, name: "Credits" }),
    ).toBeVisible();
    const background = within(article).getByRole("region", {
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

  it("remains available when release health cannot be loaded", async () => {
    const health = Promise.reject(new Error("Failed to load health"));
    const load = vi.spyOn(api, "health").mockReturnValue(health);

    render(<CreditsPage />);
    expect(load).toHaveBeenCalledOnce();
    await act(() => health.catch(() => undefined));

    expect(screen.getByText("Version")).toBeVisible();
    expect(screen.getByText("Unavailable")).toBeVisible();
  });
});
