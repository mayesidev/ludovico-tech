import { afterEach, describe, expect, it, vi } from "vitest";
import type { Movie } from "../api";
import {
  CURTAIN_CLOSE_MS,
  POSTER_REEL_INTERVAL_MS,
  POSTER_REEL_LIMIT,
  posterReelDurationMs,
  preloadPosterPath,
  preloadPosterReel,
  selectPosterReel,
} from "./poster-reel";

const movie = (id: string, posterPath: string | null): Movie => ({
  added_at: "2026-08-07T00:00:00.000Z",
  collection_id: null,
  id,
  imdb_id: null,
  poster_path: posterPath,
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

describe("random poster reel", () => {
  it("allows every poster its turn and leaves time to close the curtains", () => {
    for (let count = 1; count <= POSTER_REEL_LIMIT; count++) {
      const duration = posterReelDurationMs(count);
      expect(duration).toBeGreaterThanOrEqual(count * POSTER_REEL_INTERVAL_MS);
      expect(duration).toBeGreaterThanOrEqual(CURTAIN_CLOSE_MS);
    }
  });

  it("skips the shuffle when there are no posters", () => {
    expect(posterReelDurationMs(0)).toBe(0);
  });

  it("shuffles unique local titles regardless of poster availability", () => {
    const reel = selectPosterReel(
      [
        movie("one", "/one.jpg"),
        movie("two", "/two.jpg"),
        movie("missing", null),
      ],
      () => 0,
    );

    const ids = reel.map((entry) => entry.id);
    expect(ids).not.toEqual(["one", "two", "missing"]);
    expect(ids.sort()).toEqual(["missing", "one", "two"]);
  });

  it("can still animate with poster fallbacks when metadata is absent", () => {
    expect(selectPosterReel([movie("missing", null)])).toEqual([
      movie("missing", null),
    ]);
  });

  it("decodes only the bounded reel at its rendered image size", async () => {
    const load = vi.fn().mockResolvedValue(true);
    const reel = selectPosterReel(
      Array.from({ length: 20 }, (_, index) =>
        movie(String(index), `/${index}.jpg`),
      ),
      () => 0,
    );

    await expect(preloadPosterReel(reel, load)).resolves.toEqual(reel);
    expect(load).toHaveBeenCalledTimes(12);
    for (const entry of reel) {
      expect(load).toHaveBeenCalledWith(
        `https://image.tmdb.org/t/p/w342${entry.poster_path}`,
      );
    }
  });

  it("turns failed and missing poster loads into intentional fallbacks", async () => {
    const load = vi.fn().mockResolvedValue(false);

    await expect(
      preloadPosterReel(
        [movie("failed", "/failed.jpg"), movie("missing", null)],
        load,
      ),
    ).resolves.toEqual([movie("failed", null), movie("missing", null)]);
    expect(load).toHaveBeenCalledOnce();
    await expect(preloadPosterPath(null, load)).resolves.toBeNull();
  });

  it("uses the browser image decoder before making a poster eligible", async () => {
    const decode = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = decode;
      },
    );

    await expect(preloadPosterPath("/decoded.jpg")).resolves.toBe(
      "/decoded.jpg",
    );
    expect(decode).toHaveBeenCalledOnce();
  });

  it("stops waiting for a stalled image and uses the fallback", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = () => new Promise<void>(() => undefined);
      },
    );

    const posterPath = preloadPosterPath("/stalled.jpg");
    await vi.runAllTimersAsync();

    await expect(posterPath).resolves.toBeNull();
  });
});
