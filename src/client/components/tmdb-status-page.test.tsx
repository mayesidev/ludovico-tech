import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiError,
  type TmdbRefreshItem,
  type TmdbRefreshQueueQuery,
  type TmdbRefreshQueueResponse,
  type TmdbRefreshSummary,
} from "../api";
import { TmdbStatusPage } from "./tmdb-status-page";

const currentContractId = `sha256:${"a".repeat(64)}`;

const items: TmdbRefreshItem[] = [
  {
    contractId: null,
    fetchedAt: null,
    lastAttemptAt: null,
    lastError: null,
    lastResult: null,
    movieId: "pending-movie",
    refreshAfter: "1970-01-01T00:00:00.000Z",
    state: "never_fetched",
    title: "Pending Movie",
    tmdbId: 42,
  },
  {
    contractId: currentContractId,
    fetchedAt: "2026-08-23T18:45:00.000Z",
    lastAttemptAt: "2026-08-23T18:45:00.000Z",
    lastError: null,
    lastResult: "succeeded",
    movieId: "current-movie",
    refreshAfter: "2027-01-20T18:45:00.000Z",
    state: "current",
    title: "Current Movie",
    tmdbId: 7,
  },
  {
    contractId: null,
    fetchedAt: null,
    lastAttemptAt: null,
    lastError: null,
    lastResult: null,
    movieId: "unlinked-movie",
    refreshAfter: null,
    state: "unlinked",
    title: "Unlinked Movie",
    tmdbId: null,
  },
];

const summary: TmdbRefreshSummary = {
  counts: {
    current: 1,
    failed: 0,
    linked: 2,
    pending: 1,
    total: 3,
    unlinked: 1,
  },
  currentContractId,
  schedule: {
    audit: {
      updated: {
        at: "2026-08-24T01:00:00.000Z",
        by: "TMDB refresh automation",
      },
    },
    batchSize: 25,
    enabled: true,
    intervalMinutes: 330,
    lastAttempted: 1,
    lastCompletedAt: "2026-08-24T01:00:00.000Z",
    lastError: null,
    lastFailed: 0,
    lastRateLimited: false,
    lastProcessingRetried: false,
    lastProcessingRowsRead: 1_234,
    lastProcessingRowsWritten: 56,
    lastRefreshed: 1,
    lastRemaining: 1,
    lastStartedAt: "2026-08-24T00:59:00.000Z",
    leaseExpiresAt: null,
    nextRunAt: "2026-08-24T07:00:00.000Z",
    running: false,
  },
};

const queue = (
  pageItems: TmdbRefreshItem[] = items,
  pagination: TmdbRefreshQueueResponse["pagination"] = {
    page: 1,
    pageSize: 50,
    total: 3,
    totalPages: 1,
  },
): TmdbRefreshQueueResponse => ({ items: pageItems, pagination });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TMDB refresh status page", () => {
  it("shows an initial failure and retries the combined overview through the UI", async () => {
    let finishRetry!: (
      value: Awaited<ReturnType<typeof api.tmdbRefreshOverview>>,
    ) => void;
    const loadOverview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockRejectedValueOnce(new ApiError("Service unavailable", 503))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishRetry = resolve;
        }),
      );
    render(
      <StrictMode>
        <TmdbStatusPage canMutate onNavigate={vi.fn()} />
      </StrictMode>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Service unavailable",
    );
    expect(screen.queryByText("Loading refresh data…")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Retrying…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Retrying…" }));
    expect(loadOverview).toHaveBeenCalledTimes(2);
    await act(async () => finishRetry({ queue: queue(), summary }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Refresh status" }),
    ).toBeEnabled();
    expect(screen.getByRole("link", { name: "Current Movie" })).toBeVisible();
  });

  it.each(["overview", "queue"])(
    "refreshes session presentation after a %s read returns 401",
    async (stage) => {
      const overview = vi.spyOn(api, "tmdbRefreshOverview");
      if (stage === "overview")
        overview.mockRejectedValue(
          new ApiError("Authentication required", 401),
        );
      else overview.mockResolvedValue({ queue: queue(), summary });
      vi.spyOn(api, "tmdbRefreshQueue").mockRejectedValue(
        new ApiError("Authentication required", 401),
      );
      const onAuthExpired = vi.fn().mockResolvedValue(undefined);
      const view = render(
        <TmdbStatusPage
          canMutate
          onAuthExpired={onAuthExpired}
          onNavigate={vi.fn()}
        />,
      );
      if (stage === "queue") {
        fireEvent.change(
          await screen.findByRole("combobox", {
            name: "Filter refresh status",
          }),
          { target: { value: "failed" } },
        );
      }
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Your session ended. Sign in again to view Library refresh status.",
      );
      expect(onAuthExpired).toHaveBeenCalledOnce();
      view.rerender(
        <TmdbStatusPage
          canMutate={false}
          onAuthExpired={onAuthExpired}
          onNavigate={vi.fn()}
        />,
      );
      expect(
        screen.getByText("Sign in to view or run Library update operations."),
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Current Movie" })).toBeNull();
    },
  );

  it.each(["run", "schedule toggle", "schedule save", "title refetch"])(
    "refreshes session presentation after a %s mutation returns 401",
    async (stage) => {
      vi.spyOn(api, "tmdbRefreshOverview").mockResolvedValue({
        queue: queue(),
        summary,
      });
      vi.spyOn(api, "runTmdbRefresh").mockRejectedValue(
        new ApiError("Authentication required", 401),
      );
      vi.spyOn(api, "updateTmdbRefreshSchedule").mockRejectedValue(
        new ApiError("Authentication required", 401),
      );
      vi.spyOn(api, "queueTmdbRefetch").mockRejectedValue(
        new ApiError("Authentication required", 401),
      );
      const onAuthExpired = vi.fn().mockResolvedValue(undefined);
      const onNavigate = vi.fn();
      const view = render(
        <TmdbStatusPage
          canMutate
          onAuthExpired={onAuthExpired}
          onNavigate={onNavigate}
        />,
      );

      await screen.findByRole("button", { name: "Run now" });
      if (stage === "run") {
        fireEvent.click(screen.getByRole("button", { name: "Run now" }));
      } else if (stage === "schedule toggle") {
        fireEvent.click(
          screen.getByRole("button", { name: "Pause automatic updates" }),
        );
      } else if (stage === "schedule save") {
        fireEvent.change(screen.getByLabelText("Frequency (minutes)"), {
          target: { value: "720" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
      } else {
        fireEvent.click(
          screen.getByRole("button", {
            name: "Queue Current Movie for refetch",
          }),
        );
      }

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Your session ended. Sign in again to view Library refresh status.",
      );
      expect(onAuthExpired).toHaveBeenCalledOnce();
      view.rerender(
        <TmdbStatusPage
          canMutate={false}
          onAuthExpired={onAuthExpired}
          onNavigate={onNavigate}
        />,
      );
      expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
      expect(screen.getByText(/Sign in to view or run/)).toBeVisible();
    },
  );

  it("keeps loaded data visible after a queue failure and recovers with Refresh status", async () => {
    const overview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockResolvedValue({ queue: queue(), summary });
    vi.spyOn(api, "tmdbRefreshQueue").mockRejectedValue(
      new Error("Queue unavailable"),
    );
    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);
    fireEvent.change(
      await screen.findByRole("combobox", { name: "Filter refresh status" }),
      { target: { value: "failed" } },
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Queue unavailable",
    );
    expect(screen.getByRole("link", { name: "Current Movie" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(overview).toHaveBeenCalledTimes(2);
  });

  it("refreshes stale overview data with the current filters without resubscribing", async () => {
    let timestamp = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => timestamp);
    const addListener = vi.spyOn(window as Window, "addEventListener");
    const loadOverview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockResolvedValue({ queue: queue(), summary });
    const loadQueue = vi
      .spyOn(api, "tmdbRefreshQueue")
      .mockResolvedValue(queue());
    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);

    await waitFor(() => expect(loadOverview).toHaveBeenCalledTimes(1));
    expect(loadQueue).not.toHaveBeenCalled();
    const pageHeading = screen.getByRole("heading", {
      level: 1,
      name: "Manager's Office",
    });
    // eslint-disable-next-line testing-library/no-node-access -- Check alignment on the unnamed header layout wrapper.
    const headingLayout = pageHeading.parentElement?.parentElement;
    expect(headingLayout).toHaveClass("sm:items-start");
    expect(headingLayout).not.toHaveClass("sm:items-end");

    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    await waitFor(() => expect(loadOverview).toHaveBeenCalledTimes(2));
    expect(loadQueue).not.toHaveBeenCalled();

    fireEvent.focus(window);
    expect(loadOverview).toHaveBeenCalledTimes(2);
    expect(loadQueue).not.toHaveBeenCalled();

    fireEvent.change(
      screen.getByRole("combobox", { name: "Filter refresh status" }),
      {
        target: { value: "failed" },
      },
    );
    await waitFor(() => {
      expect(loadQueue).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ state: "failed" }),
      );
    });
    expect(
      addListener.mock.calls.filter(([type]) => type === "focus"),
    ).toHaveLength(1);

    timestamp += 60_000;
    fireEvent.focus(window);
    await waitFor(() => expect(loadOverview).toHaveBeenCalledTimes(3));
    expect(loadOverview).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "failed" }),
    );
    expect(loadQueue).toHaveBeenCalledTimes(1);
  });

  it("searches and sorts the complete queue through bounded requests", async () => {
    vi.spyOn(api, "tmdbRefreshOverview").mockResolvedValue({
      queue: queue(),
      summary,
    });
    const loadQueue = vi
      .spyOn(api, "tmdbRefreshQueue")
      .mockImplementation(async (query: TmdbRefreshQueueQuery) => {
        if (query.search === "aaaaaaaa" || query.dateSearch) {
          return queue([items[1]], {
            page: 1,
            pageSize: query.pageSize,
            total: 1,
            totalPages: 1,
          });
        }
        return queue(items, {
          page: query.page,
          pageSize: query.pageSize,
          total: 51,
          totalPages: Math.ceil(51 / query.pageSize),
        });
      });
    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);

    expect(await screen.findByText("Pending Movie")).toBeVisible();
    expect(
      screen.getByRole("columnheader", { name: /Status/ }),
    ).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByText("Current fetch contract:")).toBeVisible();
    expect(screen.getByText(/TMDB refresh automation/)).toBeVisible();
    expect(screen.getByText("Schedule last updated")).toBeVisible();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(
      screen.getByRole("columnheader", { name: "Fetch contract" }),
    ).toBeVisible();
    const table = screen.getByRole("table");
    expect(table).toHaveClass("min-w-[1180px]", "table-fixed");
    // eslint-disable-next-line testing-library/no-node-access -- Column widths are set on col elements, which have no accessible role.
    const columns = table.querySelectorAll("col");
    expect(Array.from(columns, (column) => column.className)).toEqual([
      "w-[220px]",
      "w-[90px]",
      "w-[160px]",
      "w-[130px]",
      "w-[130px]",
      "w-[130px]",
      "w-[140px]",
      "w-[180px]",
    ]);
    const currentRow = screen.getByRole("row", { name: /Current Movie/ });
    const splitTimestamps = within(currentRow).getAllByRole("time");
    expect(splitTimestamps).toHaveLength(3);
    for (const timestamp of splitTimestamps) {
      // eslint-disable-next-line testing-library/no-node-access -- The date and time must occupy separate block-level spans.
      const lines = timestamp.children;
      expect(lines).toHaveLength(2);
      expect(lines[0]).toHaveClass("block");
      expect(lines[1]).toHaveClass("block");
    }
    const search = screen.getByPlaceholderText("Search all fields…");
    fireEvent.change(search, { target: { value: "aaaaaaaa" } });
    await waitFor(() =>
      expect(loadQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, search: "aaaaaaaa" }),
      ),
    );
    expect(await screen.findByText("Current Movie")).toBeVisible();
    expect(screen.queryByText("Pending Movie")).toBeNull();

    const displayedDate = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date("2026-08-23T18:45:00.000Z"));
    fireEvent.change(search, { target: { value: displayedDate } });
    await waitFor(() =>
      expect(loadQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({
          dateSearch: "2026-08-23T18:45:00.000Z",
          search: displayedDate,
        }),
      ),
    );

    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() =>
      expect(loadQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "" }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Title" }));
    await waitFor(() =>
      expect(loadQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ direction: "asc", sort: "title" }),
      ),
    );
    expect(screen.getByRole("columnheader", { name: /Title/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );

    fireEvent.change(screen.getByLabelText("Filter refresh status"), {
      target: { value: "current" },
    });
    await waitFor(() =>
      expect(loadQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, state: "current" }),
      ),
    );
  });

  it("queues a current title and refreshes only the bounded queue", async () => {
    const dueItem: TmdbRefreshItem = {
      ...items[1],
      refreshAfter: "2026-08-24T01:30:00.000Z",
      state: "due",
    };
    const loadOverview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockResolvedValue({ queue: queue(), summary });
    const loadQueue = vi
      .spyOn(api, "tmdbRefreshQueue")
      .mockResolvedValue(queue([items[0], dueItem, items[2]]));
    const queueRefetch = vi.spyOn(api, "queueTmdbRefetch").mockResolvedValue({
      alreadyQueued: false,
      queued: true,
      refreshAfter: dueItem.refreshAfter!,
    });
    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);

    const currentRow = await screen.findByRole("row", {
      name: /Current Movie/,
    });
    fireEvent.click(
      within(currentRow).getByRole("button", {
        name: "Queue Current Movie for refetch",
      }),
    );

    await waitFor(() => expect(loadQueue).toHaveBeenCalledTimes(1));
    expect(queueRefetch).toHaveBeenCalledWith("current-movie");
    expect(loadOverview).toHaveBeenCalledTimes(1);
    const refreshedRow = screen.getByRole("row", { name: /Current Movie/ });
    expect(await within(refreshedRow).findByText("Queued")).toBeVisible();
    const pendingLabel = screen.getByText("Pending", { selector: "p" });
    const currentLabel = screen.getByText("Current", { selector: "p" });
    /* eslint-disable testing-library/no-node-access -- Each count must appear in the same unnamed summary card as its label. */
    expect(within(pendingLabel.parentElement!).getByText("2")).toBeVisible();
    expect(within(currentLabel.parentElement!).getByText("0")).toBeVisible();
    /* eslint-enable testing-library/no-node-access */
    const unlinkedRow = screen.getByRole("row", { name: /Unlinked Movie/ });
    expect(
      within(unlinkedRow).queryByRole("button", { name: /refetch/i }),
    ).toBeNull();
  });

  it("keeps a current title actionable when queueing fails", async () => {
    vi.spyOn(api, "tmdbRefreshOverview").mockResolvedValue({
      queue: queue(),
      summary,
    });
    vi.spyOn(api, "tmdbRefreshQueue").mockResolvedValue(queue());
    vi.spyOn(api, "queueTmdbRefetch").mockRejectedValue(
      new Error("Unable to queue title"),
    );
    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Queue Current Movie for refetch",
      }),
    );

    expect(await screen.findByText("Unable to queue title")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Queue Current Movie for refetch",
      }),
    ).toBeEnabled();
  });

  it("shows schedule controls and selects a page without reloading the summary", async () => {
    const loadOverview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockResolvedValue({
        queue: queue(items, {
          page: 1,
          pageSize: 50,
          total: 151,
          totalPages: 4,
        }),
        summary,
      });
    const loadQueue = vi
      .spyOn(api, "tmdbRefreshQueue")
      .mockImplementation(async (query) =>
        queue(query.page === 3 ? [items[1]] : items, {
          page: query.page,
          pageSize: query.pageSize,
          total: 151,
          totalPages: Math.ceil(151 / query.pageSize),
        }),
      );
    const run = vi
      .spyOn(api, "runTmdbRefresh")
      .mockResolvedValue({ started: true });
    const updateSchedule = vi
      .spyOn(api, "updateTmdbRefreshSchedule")
      .mockResolvedValue({ updated: true });
    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);

    expect(await screen.findByText(/every 5 hours 30 minutes/i)).toBeVisible();
    expect(screen.getByText("1,234 read, 56 written")).toBeVisible();
    expect(
      screen.getByText(/excludes scheduler, expiration maintenance/),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Manager's Office page"), {
      target: { value: "3" },
    });
    await waitFor(() =>
      expect(loadQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 3 }),
      ),
    );
    expect(screen.getByLabelText("Manager's Office page")).toHaveValue("3");
    expect(loadOverview).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    fireEvent.click(
      screen.getByRole("button", { name: "Pause automatic updates" }),
    );
    await waitFor(() =>
      expect(updateSchedule).toHaveBeenCalledWith({ enabled: false }),
    );

    fireEvent.change(screen.getByLabelText("Frequency (minutes)"), {
      target: { value: "720" },
    });
    fireEvent.change(screen.getByLabelText("Batch size"), {
      target: { value: "50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
    await waitFor(() =>
      expect(updateSchedule).toHaveBeenCalledWith({
        batchSize: 50,
        intervalMinutes: 720,
      }),
    );
  });

  it("refreshes a manual run until completion and then reloads the queue", async () => {
    vi.useFakeTimers();
    const runningSchedule = {
      ...summary.schedule,
      lastStartedAt: "2026-08-24T02:00:00.000Z",
      leaseExpiresAt: "2026-08-24T02:20:00.000Z",
      running: true,
    };
    const completedSummary: TmdbRefreshSummary = {
      ...summary,
      counts: { ...summary.counts, current: 2, pending: 0 },
      schedule: {
        ...summary.schedule,
        lastCompletedAt: "2026-08-24T02:00:10.000Z",
        lastRefreshed: 2,
        lastRemaining: 0,
      },
    };
    const loadOverview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockResolvedValueOnce({ queue: queue(), summary })
      .mockResolvedValueOnce({ queue: queue(), summary: completedSummary });
    const loadRunStatus = vi
      .spyOn(api, "tmdbRefreshRunStatus")
      .mockResolvedValueOnce({ schedule: runningSchedule })
      .mockResolvedValueOnce({ schedule: completedSummary.schedule });
    const loadQueue = vi
      .spyOn(api, "tmdbRefreshQueue")
      .mockResolvedValue(queue());
    const run = vi
      .spyOn(api, "runTmdbRefresh")
      .mockResolvedValue({ started: true });

    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadOverview).toHaveBeenCalledTimes(1);
    expect(loadQueue).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(loadOverview).toHaveBeenCalledTimes(1);
    expect(loadRunStatus).not.toHaveBeenCalled();
    expect(loadQueue).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Refresh running" }),
    ).toBeDisabled();

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(loadRunStatus).toHaveBeenCalledTimes(1);
    expect(loadOverview).toHaveBeenCalledTimes(1);
    expect(loadQueue).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(loadRunStatus).toHaveBeenCalledTimes(2);
    expect(loadOverview).toHaveBeenCalledTimes(2);
    expect(loadQueue).not.toHaveBeenCalled();
    expect(screen.getByText("2 refreshed, 0 failed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Run now" })).toBeEnabled();

    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(loadRunStatus).toHaveBeenCalledTimes(2);
    expect(loadOverview).toHaveBeenCalledTimes(2);
    expect(loadQueue).not.toHaveBeenCalled();
  });

  it("stops manual-run polling when the session expires", async () => {
    vi.useFakeTimers();
    const loadOverview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockResolvedValue({ queue: queue(), summary });
    const loadRunStatus = vi
      .spyOn(api, "tmdbRefreshRunStatus")
      .mockRejectedValue(new ApiError("Authentication required", 401));
    vi.spyOn(api, "runTmdbRefresh").mockResolvedValue({ started: true });
    const onAuthExpired = vi.fn().mockResolvedValue(undefined);

    render(
      <TmdbStatusPage
        canMutate
        onAuthExpired={onAuthExpired}
        onNavigate={vi.fn()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(loadRunStatus).toHaveBeenCalledOnce();
    expect(onAuthExpired).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your session ended. Sign in again to view Library refresh status.",
    );

    await act(async () => vi.advanceTimersByTimeAsync(2 * 60 * 1_000));
    expect(loadRunStatus).toHaveBeenCalledOnce();
    expect(loadOverview).toHaveBeenCalledOnce();
  });

  it("retries a transient manual-run status failure", async () => {
    vi.useFakeTimers();
    const loadOverview = vi
      .spyOn(api, "tmdbRefreshOverview")
      .mockResolvedValue({ queue: queue(), summary });
    const loadRunStatus = vi
      .spyOn(api, "tmdbRefreshRunStatus")
      .mockRejectedValueOnce(new Error("Status temporarily unavailable"))
      .mockResolvedValueOnce({ schedule: summary.schedule });
    vi.spyOn(api, "runTmdbRefresh").mockResolvedValue({ started: true });
    const onAuthExpired = vi.fn().mockResolvedValue(undefined);

    render(
      <TmdbStatusPage
        canMutate
        onAuthExpired={onAuthExpired}
        onNavigate={vi.fn()}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(loadRunStatus).toHaveBeenCalledOnce();
    expect(loadOverview).toHaveBeenCalledOnce();
    expect(onAuthExpired).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Status temporarily unavailable",
    );

    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(loadRunStatus).toHaveBeenCalledTimes(2);
    expect(loadOverview).toHaveBeenCalledTimes(2);

    await act(async () => vi.advanceTimersByTimeAsync(2 * 60 * 1_000));
    expect(loadRunStatus).toHaveBeenCalledTimes(2);
  });

  it("allows a manual run while automatic updates are paused", async () => {
    const pausedSummary: TmdbRefreshSummary = {
      ...summary,
      schedule: { ...summary.schedule, enabled: false },
    };
    vi.spyOn(api, "tmdbRefreshOverview").mockResolvedValue({
      queue: queue(),
      summary: pausedSummary,
    });
    const run = vi
      .spyOn(api, "runTmdbRefresh")
      .mockResolvedValue({ started: true });

    render(<TmdbStatusPage canMutate onNavigate={vi.fn()} />);

    const runNow = await screen.findByRole("button", { name: "Run now" });
    expect(runNow).toBeEnabled();
    expect(
      screen.getByText("Paused. No scheduled batches will start."),
    ).toBeVisible();
    fireEvent.click(runNow);
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it("does not request operational data for an anonymous visitor", () => {
    const loadOverview = vi.spyOn(api, "tmdbRefreshOverview");
    const loadRunStatus = vi.spyOn(api, "tmdbRefreshRunStatus");
    const loadQueue = vi.spyOn(api, "tmdbRefreshQueue");
    render(<TmdbStatusPage canMutate={false} onNavigate={vi.fn()} />);

    expect(
      screen.getByRole("heading", { name: "Manager's Office" }),
    ).toBeVisible();
    expect(screen.getByText(/Sign in to view/)).toBeVisible();
    expect(loadOverview).not.toHaveBeenCalled();
    expect(loadRunStatus).not.toHaveBeenCalled();
    expect(loadQueue).not.toHaveBeenCalled();
  });
});
