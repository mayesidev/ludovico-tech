import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type CreditsResponse } from "../api";
import tmdbLogo from "../assets/tmdb-logo.svg";
import { Link } from "./ui/link";

const CREDITS_TIMEOUT_MS = 5_000;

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
                  <span
                    aria-hidden="true"
                    className="inline-block h-3 w-16 rounded-sm bg-border-subtle align-middle motion-safe:animate-pulse"
                  />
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

        {credits !== null && (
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
              ) : credits.description ? (
                credits.description.map((paragraph, index) => (
                  <p key={`${index}-${paragraph}`}>{paragraph}</p>
                ))
              ) : (
                <DefaultDescription />
              )}
            </div>
          </section>
        )}
      </div>
    </article>
  );
}

function DescriptionSkeleton() {
  return [1, 2, 3].map((paragraph) => (
    <div
      key={paragraph}
      aria-hidden="true"
      className="flex flex-col items-center gap-4 py-2 motion-safe:animate-pulse [&>span]:h-3 [&>span]:rounded-sm [&>span]:bg-border-subtle"
    >
      <span className="w-11/12" />
      <span className="w-full sm:hidden md:block" />
      <span className="hidden w-10/12 md:block" />
      <span className="hidden w-11/12 md:block" />
      <span className="w-2/3" />
    </div>
  ));
}

function DefaultDescription() {
  return (
    <>
      <p>
        Ludovico Tech is a shared movie watchlist for a group of friends with
        more recommendations than movie nights. It grew from the group
        repeatedly asking one friend, “You haven&apos;t seen that?!” into a
        long-running, RiffTrax-esque pop-culture re-education program.
      </p>
      <p>
        The group maintains the list and randomly chooses what to watch next to
        keep things fair and interesting. After each movie, that one friend has
        to rate it with a contextual reference to check it off the list before
        another can be chosen.
      </p>
      <p>
        The name is a tongue-in-cheek nod to the Ludovico Technique in{" "}
        <cite>A Clockwork Orange</cite>. After all, while the group tries to
        make movie nights enjoyable for everyone, that one friend <em>is</em>{" "}
        still being forced to watch a lot of movies...
      </p>
    </>
  );
}
