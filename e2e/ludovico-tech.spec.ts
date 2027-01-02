import type { APIRequestContext, Page } from "@playwright/test";
import type { MovieDetail } from "../src/client/api";
import { creditsDescription } from "./credits";
import { expect, test } from "./fixtures";

const anonymousAuth = { user: null, authenticated: false, local: false };

async function seedMovie(
  request: APIRequestContext,
  title: string,
  {
    score,
    ...fields
  }: { collectionName?: string; imdbId?: string; score?: number } = {},
) {
  const created = await request.post("/api/movies", {
    data: { title, ...fields },
  });
  await expect(created).toBeOK();
  const { movie } = (await created.json()) as { movie: MovieDetail };
  if (score !== undefined) {
    await expect(
      await request.post(`/api/movies/${movie.id}/rate`, {
        data: { score, phrase: "tickets" },
      }),
    ).toBeOK();
  }
  return movie;
}

async function seedCollection(request: APIRequestContext) {
  const collectionName = "Browser Saga";
  const first = await seedMovie(request, "Browser Chapter One", {
    collectionName,
  });
  const second = await seedMovie(request, "Browser Chapter Two", {
    collectionName,
  });
  return { collectionName, first, second };
}

async function rateMovie(page: Page, score: string, phrase: string) {
  await page.getByRole("slider", { name: "Rating" }).fill(score);
  await page
    .getByRole("textbox", { name: "Custom rating phrase (required)" })
    .fill(phrase);
  await page.getByRole("button", { name: "Rate It", exact: true }).click();
}

async function rollMovie(
  page: Page,
  expectedTitle: string,
  { reducedMotion = false } = {},
) {
  if (reducedMotion) await page.emulateMedia({ reducedMotion: "reduce" });
  const release = Promise.withResolvers();
  await page.route(
    "**/api/roll",
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const reveal = page.getByRole("status");
  try {
    await page
      .getByRole("button", { name: "Roll What’s Next", exact: true })
      .click();
    await expect(reveal).toBeVisible();
    await expect(reveal).toContainText("Rolling...");
    if (reducedMotion) await expect(reveal).toHaveCSS("animation-name", "none");
  } finally {
    release.resolve(undefined);
  }
  await expect(reveal).toContainText(`Now showing: ${expectedTitle}`);
  await expect(reveal).toBeHidden();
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

  test("shows deployment Credits and keeps long URLs inside each paragraph", async ({
    page,
  }) => {
    await page.goto("/credits");
    const background = page.getByRole("region", { name: "Background" });
    const paragraphs = background.getByRole("paragraph");
    await expect(paragraphs).toHaveText(creditsDescription);

    for (const width of [375, 820, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const fits = await paragraphs.evaluateAll((items) =>
        items.every((item) => {
          const { left, right } = item.getBoundingClientRect();
          return (
            left >= 0 &&
            right <= window.innerWidth &&
            item.scrollWidth <= item.clientWidth
          );
        }),
      );
      expect.soft(fits, `Credits paragraphs at ${width}px`).toBe(true);
    }
  });

  test("dismisses an add conflict and retries without losing the title", async ({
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
    await addDialog.getByRole("button", { name: "Dismiss Error" }).click();
    await expect(addDialog.getByRole("alert")).toBeHidden();
    await imdb.click();
    await imdb.clear();
    await expect(imdb).toHaveValue("");
    await saveMovie.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "New Movie" }),
    ).toBeVisible();
  });

  test("saves a separate personal rating and shows it after reload and in the Library", async ({
    page,
    request,
  }) => {
    const movie = await seedMovie(request, "Encore", { score: 0 });
    await page.goto(`/movies/${movie.id}`);
    const personal = page.getByRole("region", { name: "Personal ratings" });
    await personal.getByRole("slider", { name: "Rating" }).fill("3.5");
    await personal.getByRole("button", { name: "Save My Rating" }).click();
    await expect(personal.getByText("3.5 tickets")).toBeVisible();
    await page.reload();
    await expect(personal.getByText("Local developer (you)")).toBeVisible();
    await expect(personal.getByRole("slider")).toHaveCount(0);
    await page.getByRole("link", { name: "Return to Library" }).click();
    const row = page.getByRole("row").filter({ hasText: "Encore" });
    await expect(row.getByText("0 tickets")).toBeVisible();
    await expect(row.getByText("3.5 tickets")).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(row.getByText("My Rating")).toBeVisible();
    await expect(row.getByText("3.5 tickets")).toBeInViewport({ ratio: 1 });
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

    await rollMovie(page, "Browser Test Feature");

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("button", { name: "Rate It", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await rateMovie(page, "4.5", "movie tickets");

    const watchedMovie = page
      .getByRole("region", { name: "Previously Shown" })
      .getByRole("link", { name: "View details for Browser Test Feature" });
    await expect(watchedMovie).toBeVisible();
    await page.reload();
    await expect(watchedMovie).toContainText("4.5 movie tickets");
    await watchedMovie.click();
    await expect(
      page.getByText("4.5 movie tickets", { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/movies\/[^?]+\?from=now-showing$/);
    await page.getByRole("link", { name: "Return to Now Showing" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("adds a movie to an existing collection selected from suggestions", async ({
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
    await collection.fill("Browser");
    await page.getByRole("option", { name: collectionName }).click();
    await expect(collection).toHaveValue(collectionName);
    await page.getByRole("button", { name: "Add Movie", exact: true }).click();
    await page.getByRole("link", { name: collectionName }).click();
    const members = page.getByRole("region", { name: "Collection Order" });
    await expect(members.getByRole("link")).toHaveText([
      "Browser Chapter One",
      "Browser Chapter Two",
    ]);
  });

  test("saving a new collection order updates Now Showing and survives reload", async ({
    page,
    request,
  }) => {
    const { collectionName, first, second } = await seedCollection(request);
    await expect(await request.post("/api/roll")).toBeOK();
    await page.goto("/");
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText(first.title);
    await page.getByRole("link", { name: collectionName }).click();
    await expect(page).toHaveURL(/\/collections\//);
    await page.getByRole("button", { name: `Move ${second.title} Up` }).click();
    await page.getByRole("button", { name: "Save Order" }).click();
    await expect(page.getByRole("status")).toHaveText("Order saved.");

    await page.reload();
    const members = page.getByRole("region", { name: "Collection Order" });
    await expect(members.getByRole("link")).toHaveText([
      second.title,
      first.title,
    ]);
    await page.getByRole("link", { name: "Return to Now Showing" }).click();
    await expect(title).toHaveText(second.title);
  });

  test("Continue Collection follows the saved order after rating a movie", async ({
    page,
    request,
  }) => {
    const { collectionName, first, second } = await seedCollection(request);
    const third = await seedMovie(request, "Browser Chapter Three", {
      collectionName,
    });
    await expect(
      await request.post(`/api/collections/${first.collection_id}/order`, {
        data: { movieIds: [first.id, third.id, second.id] },
      }),
    ).toBeOK();
    await expect(await request.post("/api/roll")).toBeOK();
    await page.goto("/");
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText(first.title);
    await rateMovie(page, "4", "On to the next chapter");
    await page.getByRole("button", { name: "Continue Collection" }).click();
    await expect(title).toHaveText(third.title);
  });

  test("rerolls after a rating without animating the reveal when motion is reduced", async ({
    page,
    request,
  }) => {
    const { first, second } = await seedCollection(request);
    await expect(await request.post("/api/roll")).toBeOK();
    await page.goto("/");
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText(first.title);
    await rateMovie(page, "3.5", "Back to chapter one");

    await rollMovie(page, second.title, { reducedMotion: true });
    await expect(title).toHaveText(second.title);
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

  test("cancels then confirms movie deletion on a narrow screen", async ({
    page,
    request,
  }) => {
    const candidateTitle = "Browser Deletion Candidate";
    const survivingTitle = "Browser Surviving Movie";
    await seedMovie(request, candidateTitle);
    await seedMovie(request, survivingTitle);
    await page.setViewportSize({ width: 390, height: 660 });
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
    await expect(confirmation).toBeInViewport({ ratio: 1 });
    const keepMovie = confirmation.getByRole("button", { name: "Keep Movie" });
    await expect(keepMovie).toBeFocused();
    await keepMovie.click();
    await expect(confirmation).toBeHidden();
    await expect(
      page.getByRole("heading", { level: 1, name: candidateTitle }),
    ).toBeVisible();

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

  test("keeps contributor navigation and actions on screen across header layouts", async ({
    page,
  }) => {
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

    const header = page.getByRole("banner");
    const controls = [
      header.getByRole("link", { name: "Ludovico Tech home" }),
      header.getByRole("link", { name: "Now Showing" }),
      header.getByRole("link", { name: "Manager's Office" }),
      header.getByRole("button", { name: "Add a Movie" }),
      header.getByRole("button", { name: "Sign Out Invited User" }),
    ];
    for (const width of [760, 800, 1280]) {
      await page.setViewportSize({ width, height: 700 });
      for (const control of controls) {
        await expect(control, `Header at ${width}px`).toBeInViewport({
          ratio: 1,
        });
        await control.click({ trial: true });
      }
    }

    await page.setViewportSize({ width: 320, height: 700 });
    const more = header.getByRole("button", { name: "More" });
    await expect(more).toBeInViewport({ ratio: 1 });
    await more.click();
    const menu = page.getByRole("dialog", { name: "More" });
    await expect(
      menu.getByRole("link", { name: "Manager's Office" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(menu.getByRole("button", { name: "Sign Out" })).toBeInViewport(
      { ratio: 1 },
    );
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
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

  test("returns focus to the title after removing a TMDB match by keyboard", async ({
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
    await page.getByRole("button", { name: /Chosen Movie/ }).click();
    await expect(page.getByRole("status")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Remove Match" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(title).toBeFocused();
  });
});

test.describe("phone workflows", () => {
  test.use({
    hasTouch: true,
    viewport: { width: 390, height: 660 },
  });

  test("keeps Library sorting, links and editing within a phone screen", async ({
    page,
    request,
  }) => {
    const title = "The Last Screening";
    await seedMovie(request, "Early Screening", { score: 3 });
    await seedMovie(request, "Midday Screening", { score: 1 });
    await seedMovie(request, title, {
      score: 5,
      collectionName: "Screen Series",
      imdbId: "tt0117509",
    });
    await page.goto("/library");
    const table = page.getByRole("table");
    const row = table
      .getByRole("row")
      .filter({ has: page.getByRole("link", { name: title }) });
    for (const name of [
      "Title",
      "Collection",
      "Release",
      "Date Added",
      "Rating",
    ]) {
      await expect(table.getByRole("button", { name })).toBeInViewport({
        ratio: 1,
      });
    }
    const titles = table.getByRole("link", { name: / Screening$/ });
    await expect(titles).toHaveText([
      "Early Screening",
      "Midday Screening",
      title,
    ]);
    const byRating = table.getByRole("button", { name: "Rating" });
    await byRating.tap();
    await expect(titles).toHaveText([
      title,
      "Early Screening",
      "Midday Screening",
    ]);
    await expect(
      table.getByRole("columnheader", { name: "Rating" }),
    ).toHaveAttribute("aria-sort", "descending");
    await expect(
      row.getByRole("link", { name: "Screen Series" }),
    ).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole("link", { name: "IMDb" })).toBeInViewport({
      ratio: 1,
    });
    const edit = row.getByRole("button", { name: "Edit" });
    await expect(edit).toBeInViewport({ ratio: 1 });
    await edit.tap();
    await expect(
      page
        .getByRole("dialog", { name: "Edit Movie" })
        .getByRole("textbox", { name: "Movie title" }),
    ).toHaveValue(title);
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
