import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const anonymousAuth = { user: null, authenticated: false, local: false };

async function seedMovie(
  request: APIRequestContext,
  title: string,
  fields: { collectionName?: string; imdbId?: string } = {},
) {
  await expect(
    await request.post("/api/movies", { data: { title, ...fields } }),
  ).toBeOK();
}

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
  test("loads release information and image assets on a direct Credits visit", async ({
    page,
  }) => {
    await page.goto("/credits");
    await expect(page.getByText("unversioned", { exact: true })).toBeVisible();
    const logo = page.getByRole("img", { name: "TMDB" });
    await expect(logo).toBeVisible();
    await logo.evaluate((image: HTMLImageElement) => image.decode());
    await page
      .locator('link[rel~="icon"]')
      .evaluate(async (link: HTMLLinkElement) => {
        const icon = new Image();
        icon.src = link.href;
        await icon.decode();
      });
  });

  test("dismisses an add conflict by keyboard and retries without losing the title", async ({
    page,
    request,
  }) => {
    await seedMovie(request, "Existing Movie", { imdbId: "tt0117509" });
    await page.goto("/");
    await page.getByRole("button", { name: "Add a Movie" }).click();
    const addDialog = page.getByRole("dialog", { name: "Add a Movie" });
    await addDialog
      .getByRole("textbox", { name: "Movie title" })
      .fill("New Movie");
    const imdb = addDialog.getByRole("textbox", { name: /IMDb ID/ });
    await imdb.fill("tt0117509");
    const saveMovie = addDialog.getByRole("button", {
      name: "Add Movie",
      exact: true,
    });
    await saveMovie.click();
    await expect(addDialog.getByRole("alert")).toContainText(
      "already in the catalog",
    );
    const dismissError = addDialog.getByRole("button", {
      name: "Dismiss Error",
    });
    await page.keyboard.press("Tab");
    await expect(dismissError).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(addDialog.getByRole("alert")).toBeHidden();
    await imdb.clear();
    await saveMovie.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "New Movie" }),
    ).toBeVisible();
  });

  test("adds a movie, rolls it, and persists its rating across reloads", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("Ludovico Tech");
    await page.getByRole("button", { name: "Add a Movie" }).click();
    await page
      .getByRole("textbox", { name: "Movie title" })
      .fill("Browser Test Feature");
    await page.getByRole("button", { name: "Add Movie", exact: true }).click();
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
    await expect(watchedMovie).toBeVisible();
    await page.reload();
    await expect(watchedMovie).toContainText("4.5 · A browser-tested classic");
    await watchedMovie.click();
    await expect(page).toHaveURL(/\/movies\/[^?]+\?from=now-showing$/);
    await page.getByRole("link", { name: "Return to Now Showing" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("orders and continues a collection, then rerolls with reduced motion", async ({
    page,
    request,
  }) => {
    const collectionName = "Browser Saga";
    await seedMovie(request, "Browser Chapter One", { collectionName });
    await page.goto("/");
    await page.getByRole("button", { name: "Add a Movie" }).click();
    await page
      .getByRole("textbox", { name: "Movie title" })
      .fill("Browser Chapter Two");
    const collection = page.getByRole("combobox", {
      name: "Collection (optional)",
    });
    await collection.pressSequentially("Browser");
    await expect(
      page.getByRole("option", { name: collectionName }),
    ).toBeVisible();
    await collection.press("ArrowDown");
    await collection.press("Enter");
    await page.getByRole("button", { name: "Add Movie", exact: true }).click();
    await expect(
      page.getByRole("link", { name: collectionName }),
    ).toBeVisible();
    await seedMovie(request, "Browser Chapter Three", { collectionName });
    await page.getByRole("link", { name: "Now Showing" }).click();

    await page
      .getByRole("button", { name: "Roll What’s Next", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Browser Chapter One" }),
    ).toBeVisible();
    await page.getByRole("link", { name: collectionName }).click();
    await expect(page).toHaveURL(/\/collections\//);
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
    request,
  }) => {
    await seedMovie(request, "Browser Editable Movie");
    await page.goto("/library");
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
    await page.reload();
    await page.getByRole("link", { name: "Browser Edit Saga" }).click();
    await expect(
      page.getByRole("link", { name: "Browser Edited Movie" }),
    ).toBeVisible();
  });

  test("confirms deletion of an unwatched movie from its details", async ({
    page,
    request,
  }) => {
    const candidateTitle = "Browser Deletion Candidate";
    const survivingTitle = "Browser Surviving Movie";
    await seedMovie(request, candidateTitle);
    await seedMovie(request, survivingTitle);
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
      await seedMovie(request, title, { collectionName });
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
    await library.click();
    const titleSort = page.getByRole("button", { name: "Title" });
    const catalog = page.getByRole("table");
    const renderedTitles = catalog.getByRole("link", { name: / Feature$/ });
    await expect(renderedTitles).toHaveText(titles);
    await expect(catalog.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await titleSort.click();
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

  test("moves keyboard focus from TMDB search through confirmation and back", async ({
    page,
  }) => {
    await page.route("**/api/tmdb/search?**", (route) =>
      route.fulfill({
        json: {
          results: [
            {
              id: 42,
              title: "Chosen Movie",
              releaseDate: null,
              posterPath: null,
            },
          ],
        },
      }),
    );
    await page.goto("/credits");
    await page.getByRole("button", { name: "Add a Movie" }).click();
    const title = page.getByRole("textbox", { name: "Movie title" });
    await expect(title).toBeFocused();
    await page.keyboard.type("Candidate");
    await page.keyboard.press("Enter");
    const result = page.getByRole("button", { name: /Chosen Movie/ });
    await expect(result).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(result).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Remove Match" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(title).toBeFocused();
  });
});

test.describe("collection suggestions on a phone", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 390, height: 660 },
  });

  test("selects a suggestion by touch inside the add dialog", async ({
    page,
    request,
  }) => {
    await seedMovie(request, "Moon One", { collectionName: "Moon Saga" });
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
