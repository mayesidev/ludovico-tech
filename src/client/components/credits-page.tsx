import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type CreditsResponse } from "../api";
import tmdbLogo from "../assets/tmdb-logo.svg";
import { Alert, AlertDescription } from "./ui/alert";
import { Link } from "./ui/link";
import { Skeleton } from "./ui/skeleton";

const CREDITS_TIMEOUT_MS = 5_000;
const DEFAULT_DESCRIPTION = [
  "Ludovico Tech is a shared movie watchlist. Add movies your group wants to see, pick one at random for movie night, and keep a record of what you’ve watched together.",
  "The name is a nod to the Ludovico Technique in A Clockwork Orange, where the protagonist is forced to watch films as a form of behavioral conditioning before being reintroduced to society. The random rolls and series keep hosting fair without breaking continuity, and provide an element of fun suspense between watches.",
];

export function CreditsPage() {
  const [credits, setCredits] = useState<CreditsResponse | null>();

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setCredits(null);
    }, CREDITS_TIMEOUT_MS);

    void api
      .credits(controller.signal)
      .catch(() => null)
      .then((data) => {
        window.clearTimeout(timeout);
        if (!controller.signal.aborted) setCredits(data);
      });
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  const loading = credits === undefined;

  return (
    <article className="w-full">
      <header className="flex items-center justify-center gap-4 text-center sm:gap-5">
        <span aria-hidden="true" className="block h-px w-12 bg-highlight/70" />
        <h1 className="font-heading text-3xl leading-none font-medium tracking-heading text-text-primary sm:text-4xl">
          Credits
        </h1>
        <span aria-hidden="true" className="block h-px w-12 bg-highlight/70" />
      </header>

      {loading && (
        <p className="sr-only" role="status">
          Loading credits…
        </p>
      )}
      <div className="mx-auto mt-10 max-w-5xl space-y-10 sm:mt-12 sm:space-y-12">
        <section aria-labelledby="credits-production">
          <h2
            className="text-center font-heading text-2xl leading-none font-medium tracking-tight text-text-primary"
            id="credits-production"
          >
            Production
          </h2>
          <dl className="mt-5 grid gap-6 text-center text-base leading-7 font-normal sm:grid-cols-3 sm:gap-10">
            <div>
              <dt className="text-text-muted">Version</dt>
              <dd aria-busy={loading} className="mt-1 text-text-primary">
                {loading ? (
                  <Skeleton className="inline-block h-3 w-16 align-middle" />
                ) : (
                  (credits?.version ?? "Unavailable")
                )}
              </dd>
            </div>
            <div>
              <dt className="text-text-muted">Source Code</dt>
              <dd className="mt-1">
                <Link
                  withIcon
                  variant="reference"
                  href="https://github.com/mayesidev/ludovico-tech"
                  rel="noreferrer"
                  target="_blank"
                >
                  Ludovico Tech on GitHub
                  <ExternalLink size={15} />
                </Link>
              </dd>
            </div>
            <div>
              <dt className="text-text-muted">License</dt>
              <dd className="mt-1">
                <Link
                  withIcon
                  variant="reference"
                  href="https://github.com/mayesidev/ludovico-tech/blob/main/LICENSE"
                  rel="noreferrer"
                  target="_blank"
                >
                  MIT License
                  <ExternalLink size={15} />
                </Link>
              </dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="credits-movie-data" className="text-center">
          <h2
            className="text-center font-heading text-2xl leading-none font-medium tracking-tight text-text-primary"
            id="credits-movie-data"
          >
            Movie Data
          </h2>
          <div className="mt-5">
            <Link
              aria-label="The Movie Database"
              className="inline-block"
              variant="inherit"
              href="https://www.themoviedb.org/"
              rel="noreferrer"
              target="_blank"
            >
              <img alt="TMDB" className="h-5 w-auto sm:h-6" src={tmdbLogo} />
            </Link>
            <p className="mx-auto mt-4 max-w-xl text-base leading-7 font-normal text-text-secondary">
              This application uses TMDB and the TMDB APIs but is not endorsed,
              certified, or otherwise approved by TMDB.
            </p>
          </div>
        </section>

        <section aria-busy={loading} aria-labelledby="credits-background">
          <h2
            className="text-center font-heading text-2xl leading-none font-medium tracking-tight text-text-primary"
            id="credits-background"
          >
            Background
          </h2>
          <div className="mt-5 grid gap-5 text-center text-base leading-7 font-normal wrap-anywhere text-text-secondary md:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] md:gap-8 [&>p]:mx-auto [&>p]:max-w-2xl">
            {loading ? (
              <DescriptionSkeleton />
            ) : credits === null ? (
              <Alert className="mx-auto max-w-fit" variant="destructive">
                <AlertDescription>
                  Couldn’t load the background and version.
                </AlertDescription>
              </Alert>
            ) : (
              (credits.description ?? DEFAULT_DESCRIPTION).map(
                (paragraph, index) => (
                  <p key={`${index}-${paragraph}`}>{paragraph}</p>
                ),
              )
            )}
          </div>
        </section>
      </div>
    </article>
  );
}

function DescriptionSkeleton() {
  return DEFAULT_DESCRIPTION.map((paragraph) => (
    <div key={paragraph} className="flex flex-col items-center gap-4 py-2">
      <Skeleton className="h-3 w-11/12" />
      <Skeleton className="h-3 w-full sm:hidden md:block" />
      <Skeleton className="hidden h-3 w-10/12 md:block" />
      <Skeleton className="hidden h-3 w-11/12 md:block" />
      <Skeleton className="h-3 w-2/3" />
    </div>
  ));
}
