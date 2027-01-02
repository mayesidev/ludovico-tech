import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  type LibraryQuery,
  type LibraryResponse,
  type Movie,
} from "../api";
import { LibraryPage } from "./library-page";

const movies: Movie[] = [
  {
    added_at: "2026-08-08T00:00:00.000Z",
    collection_id: "collection-id",
    collection_name: "Test Saga",
    collection_position: 2,
    id: "second-id",
    imdb_id: null,
    poster_path: null,
    rating_phrase: null,
    rating_score: null,
    release_date: "2022-01-01",
    runtime_minutes: null,
    version: null,
    version_runtime: null,
    version_reference_url: null,
    title: "Zulu Movie",
    tmdb_id: null,
    watched_at: null,
  },
  {
    added_at: "2026-08-07T00:00:00.000Z",
    collection_id: null,
    id: "first-id",
    imdb_id: "tt0133093",
    poster_path: null,
    rating_phrase: "A favorite",
    rating_score: 5,
    release_date: "2020-01-01",
    runtime_minutes: null,
    version: null,
    version_runtime: null,
    version_reference_url: null,
    title: "Alpha Movie",
    tmdb_id: 603,
    watched_at: "2026-08-07T00:00:00.000Z",
  },
];

const response = (
  pageMovies: Movie[] = movies,
  overrides: Partial<LibraryResponse> = {},
): LibraryResponse => ({
  counts: { total: 2, unwatched: 1 },
  movies: pageMovies,
  pagination: { page: 1, pageSize: 50, total: 2, totalPages: 1 },
  ...overrides,
});

const renderLibrary = (canMutate = true) =>
  render(
    <LibraryPage
      canMutate={canMutate}
      onEdit={vi.fn()}
      onNavigate={vi.fn()}
      reloadToken={0}
    />,
  );

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("movie library", () => {
  it("does not replace a newer page with an out-of-order response", async () => {
    const earlier = Promise.withResolvers<LibraryResponse>();
    const load = vi
      .spyOn(api, "library")
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce(response([movies[0]]));
    const user = userEvent.setup();
    renderLibrary();
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: /Title/ }));
    expect(
      await screen.findByRole("link", { name: "Zulu Movie" }),
    ).toBeVisible();

    await act(async () => {
      earlier.resolve(response([movies[1]]));
      await earlier.promise;
    });
    expect(screen.getByRole("link", { name: "Zulu Movie" })).toBeVisible();
    expect(
      screen.queryByRole("link", { name: "Alpha Movie" }),
    ).not.toBeInTheDocument();
  });

  it("renders the bounded server page with catalog-wide totals and links", async () => {
    vi.spyOn(api, "library").mockResolvedValue(
      response([{ ...movies[1], title: "Batman", version: "Director's Cut" }]),
    );
    renderLibrary(false);

    expect(
      await screen.findByRole("link", { name: "Batman (Director's Cut)" }),
    ).toBeVisible();
    expect(screen.getByText("1 unwatched out of 2 movies")).toBeVisible();
    expect(screen.getByText("1–2 of 2 movies")).toBeVisible();
    expect(screen.getByRole("columnheader", { name: /Title/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    expect(screen.getByRole("link", { name: "TMDB" })).toHaveAttribute(
      "href",
      "https://www.themoviedb.org/movie/603",
    );
    expect(screen.getByRole("link", { name: "IMDb" })).toHaveAttribute(
      "href",
      "https://www.imdb.com/title/tt0133093/",
    );
    const table = screen.getByRole("table");
    const headers = within(table).getAllByRole("columnheader");
    const columnNames = [
      /^Title\b/,
      "Collection",
      "Release",
      "Date Added",
      "Rating",
      "Links",
    ];
    expect(headers).toHaveLength(columnNames.length);
    for (const [index, name] of columnNames.entries()) {
      expect(headers[index]).toHaveAccessibleName(name);
    }
  });

  it("debounces whole-library search and requests server sorting", async () => {
    vi.useFakeTimers();
    const load = vi
      .spyOn(api, "library")
      .mockImplementation((query: LibraryQuery) => {
        if (query.search === "Zulu")
          return Promise.resolve(response([movies[0]]));
        if (query.sort === "title" && query.direction === "desc") {
          return Promise.resolve(response(movies));
        }
        return Promise.resolve(response([...movies].reverse()));
      });
    renderLibrary();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Alpha Movie")).toBeVisible();
    load.mockClear();

    const search = screen.getByRole("textbox", {
      name: "Search movie library",
    });
    fireEvent.change(search, { target: { value: "Zu" } });
    await act(async () => vi.advanceTimersByTimeAsync(100));
    fireEvent.change(search, { target: { value: "Zulu" } });
    expect(load).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(load).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ page: 1, search: "Zulu" }),
    );
    expect(screen.getByText("Zulu Movie")).toBeVisible();
    expect(screen.queryByText("Alpha Movie")).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "" } });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(load).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "" }),
    );
    vi.useRealTimers();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /Title/ }));
    expect(load).toHaveBeenLastCalledWith(
      expect.objectContaining({ direction: "desc", sort: "title" }),
    );
    expect(screen.getByRole("columnheader", { name: /Title/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
  });

  it("selects a nonadjacent page and changes the server page size", async () => {
    const load = vi
      .spyOn(api, "library")
      .mockImplementation((query: LibraryQuery) =>
        Promise.resolve(
          response(query.page === 3 ? [movies[0]] : [movies[1]], {
            counts: { total: 151, unwatched: 75 },
            pagination: {
              page: query.page,
              pageSize: query.pageSize,
              total: 151,
              totalPages: Math.ceil(151 / query.pageSize),
            },
          }),
        ),
      );
    const user = userEvent.setup();
    renderLibrary(false);

    const pageSelector = await screen.findByRole("combobox", {
      name: "Library page",
    });
    expect(pageSelector).toHaveValue("1");
    await user.selectOptions(pageSelector, "3");
    await waitFor(() =>
      expect(load).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 3 }),
      ),
    );
    expect(pageSelector).toHaveValue("3");
    expect(screen.getByText("101–150 of 151 movies")).toBeVisible();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Library rows per page" }),
      "25",
    );
    await waitFor(() =>
      expect(load).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, pageSize: 25 }),
      ),
    );
  });

  it("keeps My Rating separate from shared scores and hides it after sign-out", async () => {
    const page = response();
    page.movies = [
      { ...movies[1], my_rating_score: 0, my_rating_phrase: "Personal" },
      {
        ...movies[1],
        id: "other",
        title: "Other Movie",
        my_rating_score: null,
      },
    ];
    vi.spyOn(api, "library").mockResolvedValue(page);
    const props = { onEdit: vi.fn(), onNavigate: vi.fn(), reloadToken: 0 };
    const { rerender } = render(<LibraryPage {...props} canMutate />);
    expect(await screen.findByText("0 Personal")).toBeVisible();
    const headers = screen.getAllByRole("columnheader");
    const column = headers.indexOf(
      screen.getByRole("columnheader", { name: "My Rating" }),
    );
    const other = screen.getByRole("row", { name: /Other Movie/ });
    expect(within(other).getAllByRole("cell")[column]).toBeEmptyDOMElement();
    rerender(<LibraryPage {...props} canMutate={false} />);
    expect(screen.queryByText("0 Personal")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("columnheader", { name: "My Rating" }),
    ).not.toBeInTheDocument();
  });

  it("keeps zero ratings visible and sends edits for the selected row", async () => {
    const zeroRatedMovie = {
      ...movies[1],
      id: "zero-id",
      rating_phrase: "Zero elements",
      rating_score: 0,
      title: "Zero Movie",
    };
    vi.spyOn(api, "library").mockResolvedValue(response([zeroRatedMovie]));
    const onEdit = vi.fn();
    const user = userEvent.setup();
    render(
      <LibraryPage
        canMutate
        onEdit={onEdit}
        onNavigate={vi.fn()}
        reloadToken={0}
      />,
    );

    expect(await screen.findByText("0 Zero elements")).toBeVisible();
    const table = screen.getByRole("table");
    expect(
      within(table).getByRole("columnheader", { name: "Actions" }),
    ).toBeVisible();
    const movieRow = within(table).getByRole("row", { name: /Zero Movie/ });
    await user.click(within(movieRow).getByRole("button", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledWith(zeroRatedMovie);
  });

  it("keeps the public catalog browse-only", async () => {
    vi.spyOn(api, "library").mockResolvedValue(response());
    renderLibrary(false);

    const table = await screen.findByRole("table");
    expect(
      within(table).queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
    expect(
      within(table).queryByRole("columnheader", { name: "Actions" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Library" }),
    ).toBeVisible();
    expect(screen.getByText("Test Saga")).toBeVisible();
  });
});
