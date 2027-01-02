import { ArrowLeft, ExternalLink, Pencil, Trash2 } from "lucide-react";
import { imdbTitleUrl } from "../../shared/imdb";
import type { Movie, MovieDetail } from "../api";
import {
  formatDate,
  formatMovieTitle,
  formatRating,
  formatRuntime,
} from "../lib/utils";
import type { ReturnTarget, RunAction } from "../types";
import { AppLink } from "./app-link";
import { AuditDetails } from "./audit-details";
import { Poster } from "./poster";
import { RatingForm } from "./rating-form";
import { Button } from "./ui/button";
import { Link } from "./ui/link";

interface MovieDetailPageProps {
  busy?: boolean;
  run?: RunAction;
  canMutate?: boolean;
  movie: MovieDetail | null;
  onDelete?: (movie: Movie) => void;
  onEdit?: (movie: Movie) => void;
  onNavigate: (path: string) => void;
  returnTo: ReturnTarget;
}

export function MovieDetailPage({
  busy = false,
  run,
  canMutate = false,
  movie,
  onDelete,
  onEdit,
  onNavigate,
  returnTo,
}: MovieDetailPageProps) {
  const returnHref =
    returnTo === "now-showing"
      ? "/"
      : returnTo === "manager-office"
        ? "/manager-office"
        : "/library";
  const returnLabel =
    returnTo === "now-showing"
      ? "Return to Now Showing"
      : returnTo === "manager-office"
        ? "Return to Manager's Office"
        : "Return to Library";
  const returnQuery = returnTo === "library" ? "" : `?from=${returnTo}`;

  if (!movie) {
    return (
      <div className="mx-auto max-w-3xl py-12 text-center">
        <h1 className="font-heading text-4xl font-medium tracking-tight text-text-primary">
          Movie Not Found
        </h1>
        <p className="mt-3 text-text-muted">
          This movie is not in the catalog.
        </p>
        <AppLink
          className="mt-7"
          size="sm"
          withIcon
          variant="accent"
          href={returnHref}
          onNavigate={onNavigate}
        >
          <ArrowLeft size={16} />
          {returnLabel}
        </AppLink>
      </div>
    );
  }

  const title = formatMovieTitle(movie.title, movie.version);

  return (
    <div className="w-full">
      <AppLink
        className="mb-6"
        variant="muted"
        href={returnHref}
        onNavigate={onNavigate}
      >
        <ArrowLeft size={16} />
        {returnLabel}
      </AppLink>

      <article className="mt-5 grid items-start gap-10 sm:grid-cols-[minmax(220px,286px)_minmax(0,1fr)] lg:gap-movie-detail">
        <div className="mx-auto w-full max-w-[286px]">
          <Poster path={movie.poster_path} title={title} large />
        </div>
        <div className="min-w-0 pt-2">
          <div className="grid gap-5 border-b border-border-subtle pb-7 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
            <h1 className="font-heading text-5xl leading-display-tight font-medium tracking-display-tight wrap-anywhere text-ivory sm:text-6xl">
              {title}
            </h1>
            {movie.rating_score !== null && movie.rating_phrase !== null && (
              <div
                aria-label={`Rating: ${movie.rating_score} ${movie.rating_phrase}`}
                className="rating-surface min-w-0 border px-4 py-3 text-lg font-semibold wrap-anywhere text-highlight-soft lg:max-w-64 lg:justify-self-end"
              >
                {formatRating(movie.rating_score, movie.rating_phrase)}
              </div>
            )}
          </div>

          {canMutate &&
            movie.rating_score !== null &&
            movie.personalRatings && (
              <section
                aria-labelledby="personal-ratings"
                className="border-b border-border-subtle py-5"
              >
                <h2
                  id="personal-ratings"
                  className="font-heading text-2xl font-medium text-ivory"
                >
                  Personal ratings
                </h2>
                {movie.personalRatings.length > 0 && (
                  <ul className="mt-2 divide-y divide-border-subtle">
                    {movie.personalRatings.map((rating) => (
                      <li
                        key={rating.id}
                        className="flex flex-wrap justify-between gap-x-5 gap-y-1 py-2 wrap-anywhere"
                      >
                        <span className="text-text-secondary">
                          {rating.by}
                          {rating.mine && " (you)"}
                        </span>
                        <span className="font-semibold text-highlight-soft">
                          {formatRating(
                            rating.score,
                            rating.phrase ?? movie.rating_phrase,
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {run &&
                  !movie.personalRatings.some((rating) => rating.mine) && (
                    <>
                      <p className="mt-2 text-sm text-billing">
                        Your rating is final. Leave the phrase blank to use the
                        shared phrase.
                      </p>
                      <RatingForm
                        key={movie.id}
                        busy={busy}
                        movieId={movie.id}
                        personal
                        run={run}
                      />
                    </>
                  )}
              </section>
            )}

          <MovieMetadata
            movie={movie}
            onNavigate={onNavigate}
            returnQuery={returnQuery}
          />

          <MovieActions
            canMutate={canMutate}
            movie={movie}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        </div>
      </article>
    </div>
  );
}

function MovieMetadata({
  movie,
  onNavigate,
  returnQuery,
}: {
  movie: MovieDetail;
  onNavigate: (path: string) => void;
  returnQuery: string;
}) {
  const runtime = movie.version_runtime ?? movie.runtime_minutes;
  return (
    <dl className="movie-metadata">
      {movie.release_date && (
        <div>
          <dt className="ui-label text-text-muted">Release date</dt>
          <dd className="text-text-secondary">
            {formatDate(movie.release_date)}
          </dd>
        </div>
      )}
      {movie.version && (
        <div>
          <dt className="ui-label text-text-muted">Version</dt>
          <dd className="text-text-secondary">
            {movie.version_reference_url ? (
              <Link
                withIcon
                variant="accent"
                href={movie.version_reference_url}
                rel="noreferrer"
                target="_blank"
              >
                {movie.version}
                <ExternalLink size={13} />
              </Link>
            ) : (
              movie.version
            )}
          </dd>
        </div>
      )}
      {runtime !== null && (
        <div>
          <dt className="ui-label text-text-muted">Runtime</dt>
          <dd className="text-text-secondary">{formatRuntime(runtime)}</dd>
        </div>
      )}
      {movie.directors.length > 0 && (
        <div>
          <dt className="ui-label text-text-muted">Directed by</dt>
          <dd className="text-text-secondary">
            {movie.directors.map((person) => person.name).join(", ")}
          </dd>
        </div>
      )}
      {movie.cast.length > 0 && (
        <div>
          <dt className="ui-label text-text-muted">Starring</dt>
          <dd className="text-text-secondary">
            {movie.cast.map((person) => person.name).join(", ")}
          </dd>
        </div>
      )}
      <div>
        <dt className="ui-label text-text-muted">Date added</dt>
        <dd className="text-text-secondary">{formatDate(movie.added_at)}</dd>
      </div>
      {movie.collection_name && movie.collection_id && (
        <div>
          <dt className="ui-label text-text-muted">Collection</dt>
          <dd>
            <AppLink
              variant="accent"
              href={`/collections/${encodeURIComponent(movie.collection_id)}${returnQuery}`}
              onNavigate={onNavigate}
            >
              {movie.collection_name}
            </AppLink>
          </dd>
        </div>
      )}
      {movie.tmdb_collection_id != null &&
        movie.tmdb_collection_name != null && (
          <div>
            <dt className="ui-label text-text-muted">TMDB collection</dt>
            <dd>
              <Link
                withIcon
                variant="accent"
                href={`https://www.themoviedb.org/collection/${movie.tmdb_collection_id}`}
                rel="noreferrer"
                target="_blank"
              >
                {movie.tmdb_collection_name}
                <ExternalLink size={13} />
              </Link>
            </dd>
          </div>
        )}
    </dl>
  );
}

function MovieActions({
  canMutate,
  movie,
  onDelete,
  onEdit,
}: Pick<MovieDetailPageProps, "onDelete" | "onEdit"> & {
  canMutate: boolean;
  movie: MovieDetail;
}) {
  const watched = movie.rating_score !== null;
  const edit = canMutate ? onEdit : undefined;
  const remove = canMutate && !watched ? onDelete : undefined;
  const audit = canMutate ? movie.audit : undefined;
  const hasExternalLinks = movie.tmdb_id !== null || movie.imdb_id !== null;
  const hasActions = Boolean(edit ?? remove);
  if (!hasExternalLinks && !hasActions && !audit) return null;

  return (
    <div className="mt-6 space-y-4">
      {hasExternalLinks && (
        <MovieProviders tmdbId={movie.tmdb_id} imdbId={movie.imdb_id} />
      )}
      {(hasActions || audit) && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          {audit && (
            <AuditDetails
              entries={movieAuditEntries(
                audit,
                watched,
                movie.tmdb_id !== null,
              )}
            />
          )}
          {hasActions && (
            <MovieActionButtons movie={movie} onEdit={edit} onDelete={remove} />
          )}
        </div>
      )}
    </div>
  );
}

function MovieActionButtons({
  movie,
  onDelete,
  onEdit,
}: Pick<MovieDetailPageProps, "onDelete" | "onEdit"> & { movie: Movie }) {
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      {onEdit && (
        <Button onClick={() => onEdit(movie)} variant="secondary">
          <Pencil size={15} />
          Edit Movie
        </Button>
      )}
      {onDelete && (
        <Button onClick={() => onDelete(movie)} variant="danger">
          <Trash2 size={15} />
          Delete Movie
        </Button>
      )}
    </div>
  );
}

const movieAuditEntries = (
  audit: NonNullable<MovieDetail["audit"]>,
  watched: boolean,
  hasTmdb: boolean,
) => {
  const entries = [
    { attribution: audit.added, label: "Added" },
    { attribution: audit.updated, label: "Last updated" },
  ];
  if (watched)
    entries.push({ attribution: audit.rating, label: "Rating recorded" });
  if (hasTmdb)
    entries.push({ attribution: audit.metadata, label: "Metadata updated" });
  return entries;
};

function MovieProviders({
  imdbId,
  tmdbId,
}: {
  imdbId: string | null;
  tmdbId: number | null;
}) {
  return (
    <div className="flex flex-wrap items-center gap-4">
      {tmdbId !== null && (
        <Link
          size="sm"
          withIcon
          variant="accent"
          href={`https://www.themoviedb.org/movie/${tmdbId}`}
          rel="noreferrer"
          target="_blank"
        >
          View on TMDB
          <ExternalLink size={15} />
        </Link>
      )}
      {imdbId !== null && (
        <Link
          size="sm"
          withIcon
          variant="accent"
          href={imdbTitleUrl(imdbId)}
          rel="noreferrer"
          target="_blank"
        >
          View on IMDb
          <ExternalLink size={15} />
        </Link>
      )}
    </div>
  );
}
