import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const anonymousAuth = { user: null, authenticated: false, local: false };

async function scrollPositionAfterWheel(page: Page, deltaY: number) {
  const wheel = await page.evaluateHandle(() => ({
    position: new Promise<number>((resolve) => {
      window.addEventListener(
        "wheel",
        () => {
          // Give the browser a chance to apply the wheel's default action.
          requestAnimationFrame(() => {
            requestAnimationFrame(() => resolve(window.scrollY));
          });
        },
        { capture: true, once: true, passive: true },
      );
    }),
  }));
  try {
    await page.mouse.wheel(0, deltaY);
    return await wheel.evaluate(({ position }) => position);
  } finally {
    await wheel.dispose();
  }
}

test.describe("Ludovico Tech browser workflows", () => {
  test("publishes a branded site favicon", async ({ page, request }) => {
    await page.goto("/");

    const favicon = page.locator('link[rel="icon"][type="image/svg+xml"]');
    await expect(favicon).toHaveAttribute("href", "/favicon.svg");

    const response = await request.get("/favicon.svg");
    await expect(response).toBeOK();
    expect(response.headers()["content-type"]).toContain("image/svg+xml");
    const artwork = await response.text();
    expect(artwork).toContain("Ludovico Tech film projector");
  });

  test("presents the project credits and required attribution", async ({
    page,
  }) => {
    await page.goto("/credits");

    await expect(page).toHaveURL(/\/credits$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Credits" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Ludovico Tech on GitHub" }),
    ).toHaveAttribute("href", "https://github.com/mayesidev/ludovico-tech");
    await expect(page.getByText("Version", { exact: true })).toBeVisible();
    await expect(page.getByText("unversioned", { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        "This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("contentinfo")).toHaveCount(0);
  });

  test("adds a movie, rolls it, and records its required rating", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page).toHaveTitle("Ludovico Tech");
    await expect(
      page.getByLabel("A Pop Culture Re-education Program"),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: "No Movie Selected" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add a Movie" }).click();
    await page
      .getByRole("textbox", { name: "Movie title" })
      .fill("Browser Test Feature");
    const addDialog = page.getByRole("dialog", { name: "Add a Movie" });
    const saveMovie = addDialog.getByRole("button", {
      name: "Add Movie",
      exact: true,
    });
    await page.route(
      "**/api/movies",
      (route) =>
        route.fulfill({
          status: 409,
          json: { error: "This movie could not be added" },
        }),
      { times: 1 },
    );
    await saveMovie.click();
    await expect(addDialog.getByRole("alert")).toHaveText(
      "This movie could not be added",
    );
    const dismissError = addDialog.getByRole("button", {
      name: "Dismiss Error",
    });
    await page.keyboard.press("Tab");
    await expect(dismissError).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(addDialog.getByRole("alert")).toBeHidden();
    await expect(addDialog).toBeVisible();
    await expect(
      addDialog.getByRole("textbox", { name: "Movie title" }),
    ).toHaveValue("Browser Test Feature");
    await saveMovie.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Test Feature" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/movies\/[^/]+$/);
    await page.getByRole("link", { name: "Now Showing" }).click();

    await page
      .getByRole("button", { name: "Roll What’s Next", exact: true })
      .click();
    const reveal = page.getByRole("status");
    await expect(reveal).toContainText("Rolling...");
    await expect(reveal).toBeHidden({
      timeout: 5_000,
    });

    const rating = page.getByRole("slider", { name: "Rating" });
    await rating.fill("4");
    await rating.press("ArrowRight");
    await expect(rating).toHaveValue("4.5");
    await page
      .getByRole("textbox", { name: "Custom rating phrase (required)" })
      .fill("A browser-tested classic");
    await page.getByRole("button", { name: "Rate It", exact: true }).click();

    const watchedMovie = page
      .getByRole("region", { name: "Watched Movies" })
      .getByRole("link", { name: "View details for Browser Test Feature" });
    await expect(watchedMovie).toContainText("4.5 · A browser-tested classic");

    await page
      .getByRole("link", { name: "Browser Test Feature", exact: true })
      .click();
    await expect(page).toHaveURL(/\/movies\/[^?]+\?from=now-showing$/);
    await page.getByRole("link", { name: "Return to Now Showing" }).click();
    await expect(page).toHaveURL(/\/$/);

    await watchedMovie.click();
    await expect(
      page.getByRole("link", { name: "Return to Now Showing" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Return to Now Showing" }).click();
  });

  test("orders and continues a collection, then rerolls with reduced motion", async ({
    page,
  }) => {
    await page.goto("/");

    for (const [index, title] of [
      "Browser Chapter One",
      "Browser Chapter Two",
      "Browser Chapter Three",
    ].entries()) {
      await page.getByRole("button", { name: "Add a Movie" }).click();
      await page.getByRole("textbox", { name: "Movie title" }).fill(title);
      const collection = page.getByRole("combobox", {
        name: "Collection (optional)",
      });
      if (index === 1) {
        await collection.pressSequentially("Browser");
        await expect(
          page.getByRole("option", { name: "Browser Saga" }),
        ).toBeVisible();
        await collection.press("ArrowDown");
        await collection.press("Enter");
        await expect(collection).toHaveValue("Browser Saga");
      } else {
        await collection.fill("Browser Saga");
      }
      await page
        .getByRole("button", { name: "Add Movie", exact: true })
        .click();
    }
    await page.getByRole("link", { name: "Now Showing" }).click();

    await page
      .getByRole("button", { name: "Roll What’s Next", exact: true })
      .click();
    await expect(page.getByRole("status")).toBeHidden({
      timeout: 5_000,
    });
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Chapter One" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Browser Saga" }).click();
    await expect(page).toHaveURL(/\/collections\//);
    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Saga" }),
    ).toBeVisible();
    await page.reload();
    await page
      .getByRole("button", { name: "Move Browser Chapter Two Up" })
      .click();
    await page.getByRole("button", { name: "Save Order" }).click();
    await expect(page.getByRole("status")).toHaveText("Order saved.");
    await page.getByRole("link", { name: "Return to Now Showing" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Chapter Two" }),
    ).toBeVisible();

    await page.getByRole("slider", { name: "Rating" }).fill("4");
    await page
      .getByRole("textbox", { name: "Custom rating phrase (required)" })
      .fill("The second one goes first");
    await page.getByRole("button", { name: "Rate It" }).click();
    await page.getByRole("button", { name: "Continue Collection" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Chapter One" }),
    ).toBeVisible();

    await page.getByRole("slider", { name: "Rating" }).fill("3.5");
    await page
      .getByRole("textbox", { name: "Custom rating phrase (required)" })
      .fill("Back to chapter one");
    await page.getByRole("button", { name: "Rate It" }).click();

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "Roll What’s Next" }).click();
    const reveal = page.getByRole("status");
    await expect(reveal).toBeVisible();
    await expect(reveal).toHaveCSS("animation-name", "none");
    await expect(reveal).toBeHidden({ timeout: 5_000 });
    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Chapter Three" }),
    ).toBeVisible();
  });

  test("edits a movie and collection from its details page", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Add a Movie" }).click();
    await page
      .getByRole("textbox", { name: "Movie title" })
      .fill("Browser Editable Movie");
    await page.getByRole("button", { name: "Add Movie", exact: true }).click();

    await page.getByRole("link", { name: "Library", exact: true }).click();
    await page
      .getByRole("link", { name: "Browser Editable Movie", exact: true })
      .click();
    await page.getByRole("button", { name: "Edit Movie" }).click();
    await page
      .getByRole("textbox", { name: "Movie title" })
      .fill("Browser Edited Movie");
    await page
      .getByRole("combobox", { name: "Collection" })
      .fill("Browser Edit Saga");
    await page.getByRole("button", { name: "Save Changes" }).click();

    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Edited Movie" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Browser Edit Saga" }),
    ).toBeVisible();
    await expect(page.getByText("Collection")).toBeVisible();
  });

  test("confirms deletion of an unwatched movie from its details", async ({
    page,
    request,
  }) => {
    const candidateTitle = "Browser Deletion Candidate";
    const survivingTitle = "Browser Surviving Movie";
    for (const title of [candidateTitle, survivingTitle]) {
      await expect(
        await request.post("/api/movies", { data: { title } }),
      ).toBeOK();
    }
    await page.goto("/library");
    const candidate = page.getByRole("link", {
      name: candidateTitle,
      exact: true,
    });
    await candidate.click();
    const deleteTrigger = page.getByRole("button", { name: "Delete Movie" });
    await deleteTrigger.click();
    const confirmation = page.getByRole("dialog", {
      name: `Delete ${candidateTitle}?`,
    });
    await expect(confirmation).toBeVisible();
    await expect(
      confirmation.getByRole("button", { name: "Keep Movie" }),
    ).toBeFocused();
    const close = confirmation.getByRole("button", {
      name: "Close Delete Dialog",
    });
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(
      confirmation.getByRole("button", { name: "Delete Movie" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeHidden();
    await expect(deleteTrigger).toBeFocused();

    await page.setViewportSize({ width: 390, height: 660 });
    await deleteTrigger.click();
    await expect(confirmation).toBeInViewport({ ratio: 1 });
    await expect(
      confirmation.getByRole("button", { name: "Keep Movie" }),
    ).toBeFocused();
    await page.mouse.move(5, 5);
    const lockedScroll = await page.evaluate(() => window.scrollY);
    expect(lockedScroll).toBeGreaterThan(0);
    expect(await scrollPositionAfterWheel(page, -600)).toBe(lockedScroll);
    await page.mouse.click(5, 5);
    await expect(confirmation).toBeHidden();
    await expect(deleteTrigger).toBeFocused();
    const unlockedScroll = await page.evaluate(() => window.scrollY);
    expect(await scrollPositionAfterWheel(page, -600)).toBeLessThan(
      unlockedScroll,
    );

    await deleteTrigger.click();
    await confirmation.getByRole("button", { name: "Delete Movie" }).click();

    await expect(page).toHaveURL(/\/library$/);
    await page.reload();
    await expect(
      page.getByRole("link", {
        name: survivingTitle,
        exact: true,
      }),
    ).toBeVisible();
    await expect(candidate).toHaveCount(0);
  });

  test("keeps the catalog browse-only when auth is anonymous", async ({
    page,
    request,
  }) => {
    const titles = ["Alpine Feature", "Midnight Feature", "Zephyr Feature"];
    const collectionName = "Browser Browse Saga";
    for (const title of [titles[1], titles[2], titles[0]]) {
      await expect(
        await request.post("/api/movies", { data: { title, collectionName } }),
      ).toBeOK();
    }
    await expect(await request.post("/api/roll")).toBeOK();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({ json: anonymousAuth }),
    );
    await page.goto("/");

    await expect(
      page.getByRole("heading", { level: 1, name: / Feature$/ }),
    ).toBeVisible();
    const home = page.getByRole("link", { name: "Ludovico Tech home" });
    const nowShowing = page.getByRole("link", { name: "Now Showing" });
    const library = page.getByRole("link", { name: "Library" });
    const signIn = page.getByRole("button", { name: "Sign In", exact: true });
    await expect(signIn).toBeInViewport({ ratio: 1 });
    await expect(library).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const [homeBox, nowShowingBox, signInBox] = await Promise.all([
          home.boundingBox(),
          nowShowing.boundingBox(),
          signIn.boundingBox(),
        ]);
        if (!homeBox || !nowShowingBox || !signInBox) return;
        return {
          homeFitsBesideSignIn: homeBox.x + homeBox.width <= signInBox.x,
          navigationWraps: nowShowingBox.y > homeBox.y,
          signInFits: signInBox.height <= 44,
        };
      })
      .toEqual({
        homeFitsBesideSignIn: true,
        navigationWraps: true,
        signInFits: true,
      });
    await expect(page.getByRole("button", { name: "Add a Movie" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Rate It" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Sign In to Rate This Movie" }),
    ).toBeVisible();
    await expect
      .poll(() =>
        nowShowing.evaluate((element) =>
          Number.parseFloat(getComputedStyle(element).fontSize),
        ),
      )
      .toBeGreaterThanOrEqual(18);
    await expect(page.getByText(/unwatched out of \d+ movies/)).toHaveCount(0);
    await library.click();
    await expect(page.getByText("3 unwatched out of 3 movies")).toBeVisible();
    const titleSort = page.getByRole("button", { name: "Title" });
    const titleHeader = page.getByRole("columnheader", { name: /Title/ });
    const catalog = page.getByRole("table");
    const renderedTitles = catalog.getByRole("link", { name: / Feature$/ });
    await expect(titleHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(renderedTitles).toHaveText(titles);
    await expect(catalog.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await titleSort.click();
    await expect(titleHeader).toHaveAttribute("aria-sort", "descending");
    await expect(renderedTitles).toHaveText([...titles].reverse());
    const movieLink = page.getByRole("link", { name: titles[0], exact: true });
    await movieLink.click();
    await expect(page).toHaveURL(/\/movies\//);
    const movieTitle = page.getByRole("heading", { level: 1, name: titles[0] });
    await expect(movieTitle).toBeVisible();
    await page.reload();
    await expect(movieTitle).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/library$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Library" }),
    ).toBeVisible();
    await catalog
      .getByRole("row")
      .filter({ has: movieLink })
      .getByRole("link", { name: collectionName, exact: true })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: collectionName }),
    ).toBeVisible();
    const order = page.getByRole("region", { name: "Collection Order" });
    await expect(
      order.getByRole("button", { name: "Sign In to Set the Order" }),
    ).toBeVisible();
    await expect(
      order.getByRole("button", { name: /^Move .+ (Up|Down)$/ }),
    ).toHaveCount(0);
    await expect(
      order.getByRole("button", { name: "Save Order", exact: true }),
    ).toHaveCount(0);
  });

  test("keeps header identity and actions intact at intermediate widths", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: {
          user: {
            displayName: "Invited User",
            email: "invited@example.test",
          },
          authenticated: true,
          local: false,
        },
      }),
    );
    await page.goto("/credits");

    const title = page.getByText("Ludovico Tech", { exact: true });
    const tagline = page.getByLabel("A Pop Culture Re-education Program");
    const credits = page.getByRole("link", { name: "Credits" });
    const nowShowing = page.getByRole("link", { name: "Now Showing" });
    const signOut = page.getByRole("button", { name: "Sign Out Invited User" });

    await expect(title).toHaveCSS("font-size", "20px");
    await expect(tagline).toHaveCSS("font-size", "14px");
    await expect(signOut).toHaveText("Sign Out");
    await expect
      .poll(async () => {
        const [titleBox, taglineBox, nowShowingBox, creditsBox] =
          await Promise.all([
            title.boundingBox(),
            tagline.boundingBox(),
            nowShowing.boundingBox(),
            credits.boundingBox(),
          ]);
        if (!titleBox || !taglineBox || !nowShowingBox || !creditsBox) return;
        return {
          taglineFitsUnderTitle: taglineBox.width <= titleBox.width + 1,
          navigationHasRoom:
            nowShowingBox.x - (titleBox.x + titleBox.width) >= 32,
          navigationOrder: nowShowingBox.x < creditsBox.x,
        };
      })
      .toEqual({
        taglineFitsUnderTitle: true,
        navigationHasRoom: true,
        navigationOrder: true,
      });
    await expect
      .poll(() =>
        signOut.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      )
      .toBe(true);

    await page.setViewportSize({ width: 760, height: 700 });
    await expect(tagline).toBeHidden();
    await expect(signOut).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => {
        const [titleBox, nowShowingBox, creditsBox] = await Promise.all([
          title.boundingBox(),
          nowShowing.boundingBox(),
          credits.boundingBox(),
        ]);
        if (!titleBox || !nowShowingBox || !creditsBox) return;
        return {
          navigationOrder: nowShowingBox.x < creditsBox.x,
          navigationWraps: creditsBox.y > titleBox.y,
        };
      })
      .toEqual({ navigationOrder: true, navigationWraps: true });
  });

  test("starts browser login through the Google authorization route", async ({
    page,
  }) => {
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({ json: anonymousAuth }),
    );
    await page.route(
      (url) => url.pathname === "/api/auth/google",
      (route) =>
        route.fulfill({
          contentType: "text/plain",
          body: "Google authorization request",
        }),
    );
    const moviePath = "/movies/movie-1?from=now-showing";
    await page.goto(moviePath);
    await page.getByRole("button", { name: "Sign In", exact: true }).click();

    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/api/auth/google" &&
        url.searchParams.get("returnTo") === moviePath,
    );
  });

  test("completes a TMDB result choice by keyboard without another lookup", async ({
    page,
  }) => {
    let detailLookups = 0;
    let submittedMovie: unknown;
    await page.route("**/api/tmdb/search?**", async (route) => {
      await route.fulfill({
        json: {
          results: [
            {
              id: 42,
              title: "Chosen Movie",
              releaseDate: null,
              posterPath: null,
            },
            {
              id: 43,
              title: "Another Movie",
              releaseDate: null,
              posterPath: null,
            },
          ],
        },
      });
    });
    await page.route("**/api/tmdb/movies/*", async (route) => {
      detailLookups += 1;
      await route.fulfill({
        status: 500,
        json: { error: "Unexpected extra lookup" },
      });
    });
    await page.route("**/api/movies", async (route) => {
      submittedMovie = route.request().postDataJSON();
      await route.fulfill({
        json: {
          movie: {
            id: "chosen-movie",
            title: "Chosen Movie",
            added_at: "2026-09-01T00:00:00.000Z",
            collection_id: null,
            imdb_id: null,
            tmdb_id: 42,
            poster_path: null,
            release_date: null,
            runtime_minutes: null,
            version: null,
            version_runtime: null,
            version_reference_url: null,
            rating_score: null,
            rating_phrase: null,
            watched_at: null,
            cast: [],
            directors: [],
          },
        },
      });
    });
    await page.goto("/credits");
    await page.getByRole("button", { name: "Add a Movie" }).click();
    await page.getByRole("textbox", { name: "Movie title" }).fill("Candidate");
    await page.getByRole("button", { name: "Search TMDB" }).click();
    const result = page.getByRole("button", { name: /Chosen Movie/ });
    await result.focus();
    await page.keyboard.press("Enter");
    await expect(result).toBeHidden();
    await expect(
      page.getByRole("button", { name: /Another Movie/ }),
    ).toBeHidden();
    await expect(page.getByRole("status")).toHaveText(
      "Confirmed: Chosen Movie (TMDB #42)",
    );
    await expect(page.getByRole("status")).toBeFocused();
    await expect(page.getByRole("button", { name: "Check ID" })).toBeHidden();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Remove Match" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "Add Movie", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Chosen Movie" }),
    ).toBeVisible();
    expect(submittedMovie).toMatchObject({ title: "Chosen Movie", tmdbId: 42 });
    expect(detailLookups).toBe(0);
  });
});

test.describe("collection suggestions on a phone", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 390, height: 660 },
  });

  test("selects a suggestion by touch inside the add dialog", async ({
    page,
  }) => {
    await page.route("**/api/collections/suggestions?search=*", (route) =>
      route.fulfill({
        json: { collections: [{ id: "moon", name: "Moon Saga" }] },
      }),
    );
    await page.goto("/");
    await page.getByRole("button", { name: "Add a Movie" }).tap();
    const dialog = page.getByRole("dialog", { name: "Add a Movie" });
    const collection = page.getByRole("combobox", {
      name: "Collection (optional)",
    });
    await collection.tap();
    await collection.pressSequentially("Moon");

    const suggestion = page.getByRole("option", { name: "Moon Saga" });
    await expect(suggestion).toBeInViewport({ ratio: 1 });
    await suggestion.tap();
    await expect(collection).toHaveValue("Moon Saga");
    await expect(collection).toHaveAttribute("aria-expanded", "false");
    await expect(dialog).toBeVisible();
  });
});
