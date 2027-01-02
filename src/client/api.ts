import { isCreditsDescription } from "../shared/credits";

export interface Movie {
  id: string;
  title: string;
  added_at: string;
  release_date: string | null;
  poster_path: string | null;
  runtime_minutes: number | null;
  version: string | null;
  version_runtime: number | null;
  version_reference_url: string | null;
  imdb_id: string | null;
  tmdb_id: number | null;
  tmdb_collection_id?: number | null;
  tmdb_collection_name?: string | null;
  collection_id: string | null;
  collection_name?: string | null;
  collection_position?: number | null;
  collection_order_confirmed?: number | null;
  rating_score: number | null;
  rating_phrase: string | null;
  watched_at: string | null;
}

export interface AuditAttribution {
  at: string | null;
  by: string | null;
}

export interface MovieAudit {
  added: AuditAttribution;
  metadata: AuditAttribution;
  rating: AuditAttribution;
  updated: AuditAttribution;
}

export interface TmdbPersonReference {
  tmdbId: number;
  name: string;
}

export interface PersonalRating {
  id: number;
  by: string;
  mine: boolean;
  score: number;
  phrase: string | null;
}

export type MovieDetail = Movie & {
  personalRatings?: PersonalRating[];
  audit?: MovieAudit;
  cast: TmdbPersonReference[];
  directors: TmdbPersonReference[];
};

export interface NowShowing {
  added_at?: string | null;
  cast: TmdbPersonReference[];
  id: number;
  movie_id: string | null;
  collection_id: string | null;
  status: "empty" | "ready" | "watched";
  title: string | null;
  version: string | null;
  version_runtime?: number | null;
  release_date: string | null;
  poster_path: string | null;
  runtime_minutes?: number | null;
  rating_score: number | null;
  rating_phrase: string | null;
  watched_at: string | null;
  collection_name: string | null;
  directors: TmdbPersonReference[];
  audit?: {
    movie: MovieAudit | null;
    rolled: AuditAttribution;
  };
}

export interface CollectionDetail {
  audit?: {
    created: AuditAttribution;
    updated: AuditAttribution;
  };
  id: string;
  name: string;
}

export type HomeMovie = Pick<
  Movie,
  | "id"
  | "title"
  | "poster_path"
  | "version"
  | "rating_score"
  | "rating_phrase"
  | "watched_at"
>;

export interface HomeResponse {
  hasNextCollectionMovie: boolean;
  nowShowing: NowShowing | null;
  posterReelMovies: HomeMovie[];
  watchedMovies: HomeMovie[];
}

export interface LibraryQuery {
  direction: "asc" | "desc";
  page: number;
  pageSize: 25 | 50 | 100;
  search: string;
  sort: "title" | "collection" | "releaseDate" | "addedAt" | "rating";
  status: "all" | "watched" | "unwatched";
}

export interface LibraryResponse {
  counts: { total: number; unwatched: number };
  movies: (Movie & {
    my_rating_score?: number | null;
    my_rating_phrase?: string | null;
  })[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface TmdbResult {
  id: number;
  title: string;
  releaseDate: string | null;
  posterPath: string | null;
}
export type TmdbMovieDetail = TmdbResult & {
  collection: TmdbCollectionReference | null;
  runtimeMinutes: number | null;
};
export interface TmdbCollectionReference {
  id: number;
  name: string;
}
export interface AuthState {
  authenticated: boolean;
  user: { email: string; displayName: string } | null;
  local: boolean;
}
export interface CreditsResponse {
  description?: string[];
  version: string;
}

export interface TmdbRefreshItem {
  contractId: string | null;
  fetchedAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  lastResult: "failed" | "running" | "succeeded" | null;
  movieId: string;
  refreshAfter: string | null;
  state:
    | "current"
    | "due"
    | "expired"
    | "failed"
    | "never_fetched"
    | "unlinked"
    | "contract_stale";
  title: string;
  tmdbId: number | null;
}

export interface TmdbRefreshSchedule {
  audit?: { updated: AuditAttribution };
  batchSize: number;
  enabled: boolean;
  intervalMinutes: number;
  lastAttempted: number;
  lastCompletedAt: string | null;
  lastError: string | null;
  lastFailed: number;
  lastRateLimited: boolean;
  lastProcessingRetried: boolean | null;
  lastProcessingRowsRead: number | null;
  lastProcessingRowsWritten: number | null;
  lastRefreshed: number;
  lastRemaining: number;
  lastStartedAt: string | null;
  leaseExpiresAt: string | null;
  nextRunAt: string;
  running: boolean;
}

export interface TmdbRefreshSummary {
  currentContractId: string;
  counts: {
    current: number;
    failed: number;
    linked: number;
    pending: number;
    total: number;
    unlinked: number;
  };
  schedule: TmdbRefreshSchedule;
}

export interface TmdbRefreshRunStatus {
  schedule: TmdbRefreshSchedule;
}

export interface TmdbRefreshQueueQuery {
  dateSearch: string;
  direction: "asc" | "desc";
  page: number;
  pageSize: 25 | 50 | 100;
  search: string;
  sort:
    | "title"
    | "tmdbId"
    | "state"
    | "fetchedAt"
    | "lastAttemptAt"
    | "refreshAfter"
    | "contractId";
  state: TmdbRefreshItem["state"] | "all";
}

export interface TmdbRefreshQueueResponse {
  items: TmdbRefreshItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface TmdbRefreshOverview {
  queue: TmdbRefreshQueueResponse;
  summary: TmdbRefreshSummary;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const readApiError = async (response: Response) => {
  const body = (await response.json().catch(() => ({}))) as {
    error?: unknown;
    message?: unknown;
  };
  const message =
    typeof body.error === "string"
      ? body.error
      : typeof body.message === "string"
        ? body.message
        : body.error !== undefined || body.message !== undefined
          ? "Request validation failed"
          : "Something went wrong";
  return new ApiError(message, response.status);
};

const request = async <T>(path: string, options?: RequestInit): Promise<T> => {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  if (!response.ok) throw await readApiError(response);
  return (await response.json().catch(() => ({}))) as T;
};

const isCreditsResponse = (value: unknown): value is CreditsResponse =>
  typeof value === "object" &&
  value !== null &&
  "version" in value &&
  typeof value.version === "string" &&
  value.version.trim().length > 0 &&
  (!("description" in value) || isCreditsDescription(value.description));

const tmdbRefreshQueueParameters = (query: TmdbRefreshQueueQuery) =>
  new URLSearchParams({
    dateSearch: query.dateSearch,
    direction: query.direction,
    page: String(query.page),
    pageSize: String(query.pageSize),
    search: query.search,
    sort: query.sort,
    state: query.state,
  });

export const api = {
  credits: async (signal?: AbortSignal) => {
    const data = await request<unknown>("/api/credits", { signal });
    if (!isCreditsResponse(data)) throw new Error("Invalid credits response");
    return data;
  },
  authMe: () => request<AuthState>("/api/auth/me"),
  logout: () =>
    request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  home: () => request<HomeResponse>("/api/home"),
  library: (query: LibraryQuery) => {
    const parameters = new URLSearchParams({
      direction: query.direction,
      page: String(query.page),
      pageSize: String(query.pageSize),
      search: query.search,
      sort: query.sort,
      status: query.status,
    });
    return request<LibraryResponse>(`/api/library?${parameters.toString()}`);
  },
  movie: (id: string) =>
    request<{ movie: MovieDetail }>(`/api/movies/${encodeURIComponent(id)}`),
  collection: (id: string) =>
    request<{
      collection: CollectionDetail;
      movies: Movie[];
      tmdbCollections: TmdbCollectionReference[];
    }>(`/api/collections/${id}`),
  collectionSuggestions: (search: string) =>
    request<{ collections: { id: string; name: string }[] }>(
      `/api/collections/suggestions?search=${encodeURIComponent(search)}`,
    ),
  roll: () =>
    request<{
      rolledMovie: Movie;
      nowShowing: NowShowing;
    }>("/api/roll", { method: "POST" }),
  next: () =>
    request<{ nowShowing: NowShowing }>("/api/next", { method: "POST" }),
  rate: (id: string, score: number, phrase: string) =>
    request<{ nowShowing: NowShowing }>(`/api/movies/${id}/rate`, {
      method: "POST",
      body: JSON.stringify({ score, phrase }),
    }),
  ratePersonally: (id: string, score: number, phrase: string) =>
    request<{ score: number; phrase: string | null }>(
      `/api/movies/${encodeURIComponent(id)}/personal-rating`,
      { method: "POST", body: JSON.stringify({ score, phrase }) },
    ),
  order: (id: string, movieIds: string[]) =>
    request<{ nowShowing: NowShowing }>(`/api/collections/${id}/order`, {
      method: "POST",
      body: JSON.stringify({ movieIds }),
    }),
  addMovie: (movie: {
    title: string;
    collectionName?: string;
    imdbId?: string | null;
    tmdbId?: number | null;
    version?: string | null;
    versionRuntime?: number | null;
    versionReferenceUrl?: string | null;
  }) =>
    request<{ movie: MovieDetail }>("/api/movies", {
      method: "POST",
      body: JSON.stringify(movie),
    }),
  updateMovie: (
    id: string,
    movie: {
      collectionName?: string | null;
      imdbId?: string | null;
      title?: string;
      tmdbId?: number | null;
      version?: string | null;
      versionRuntime?: number | null;
      versionReferenceUrl?: string | null;
    },
  ) =>
    request<{ movie: Movie }>(`/api/movies/${id}`, {
      method: "PATCH",
      body: JSON.stringify(movie),
    }),
  deleteMovie: (id: string) =>
    request<{ deleted: true; id: string }>(`/api/movies/${id}`, {
      method: "DELETE",
    }),
  tmdbSearch: (query: string) =>
    request<{ results: TmdbResult[] }>(
      `/api/tmdb/search?query=${encodeURIComponent(query)}`,
    ),
  tmdbMovie: (id: number) =>
    request<{ movie: TmdbMovieDetail }>(`/api/tmdb/movies/${id}`),
  tmdbRefreshRunStatus: () =>
    request<TmdbRefreshRunStatus>("/api/tmdb-refresh/run-status"),
  tmdbRefreshOverview: (query: TmdbRefreshQueueQuery) => {
    const parameters = tmdbRefreshQueueParameters(query);
    return request<TmdbRefreshOverview>(
      `/api/tmdb-refresh/overview?${parameters.toString()}`,
    );
  },
  tmdbRefreshQueue: (query: TmdbRefreshQueueQuery) => {
    const parameters = tmdbRefreshQueueParameters(query);
    return request<TmdbRefreshQueueResponse>(
      `/api/tmdb-refresh/items?${parameters.toString()}`,
    );
  },
  queueTmdbRefetch: (movieId: string) =>
    request<{
      alreadyQueued: boolean;
      queued: true;
      refreshAfter: string;
    }>(`/api/tmdb-refresh/items/${encodeURIComponent(movieId)}/refetch`, {
      method: "POST",
    }),
  updateTmdbRefreshSchedule: (schedule: {
    batchSize?: number;
    enabled?: boolean;
    intervalMinutes?: number;
  }) =>
    request<{ updated: true }>("/api/tmdb-refresh/schedule", {
      method: "PATCH",
      body: JSON.stringify(schedule),
    }),
  runTmdbRefresh: () =>
    request<{ started: true }>("/api/tmdb-refresh/run", { method: "POST" }),
};
