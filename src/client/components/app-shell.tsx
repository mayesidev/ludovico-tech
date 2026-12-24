import { Popover } from "@base-ui/react/popover";
import { ChevronDown, LoaderCircle, Ticket, X } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { AuthState, HomeMovie } from "../api";
import {
  CURTAIN_CLOSE_MS,
  CURTAIN_HOLD_MS,
  CURTAIN_OPEN_MS,
  POSTER_REEL_IMAGE_WIDTH,
  POSTER_REEL_INTERVAL_MS,
  posterReelDurationMs,
} from "../lib/poster-reel";
import { formatMovieTitle, type PosterImageWidth } from "../lib/utils";
import type { Navigate, Tab } from "../types";
import { AppLink } from "./app-link";
import { Poster } from "./poster";
import { Alert, AlertAction, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";

interface AppHeaderProps {
  action?: ReactNode;
  tab: Tab;
  auth: AuthState | null;
  onLogin: () => void;
  onNavigate: Navigate;
  onLogout: () => void;
  showTmdbStatus?: boolean;
}

export function AppHeader({
  action,
  tab,
  auth,
  onLogin,
  onNavigate,
  onLogout,
  showTmdbStatus = false,
}: AppHeaderProps) {
  return (
    <header className="relative z-10 border-b border-highlight/40 bg-canvas/95">
      <div className="mx-auto grid min-h-[88px] max-w-7xl grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-4 sm:px-5 lg:px-8 xl:grid-cols-[minmax(260px,1fr)_auto_minmax(260px,1fr)]">
        <AppLink
          aria-label="Ludovico Tech home"
          href="/"
          onNavigate={onNavigate}
          variant="brand"
        >
          <span className="grid size-9 shrink-0 place-items-center sm:size-10">
            <img
              alt=""
              aria-hidden="true"
              className="size-full"
              src="/favicon.svg"
            />
          </span>
          <span className="w-min min-w-0">
            <span className="block font-heading text-base font-semibold tracking-tight whitespace-nowrap text-ivory sm:text-xl">
              Ludovico Tech
            </span>
            <span
              aria-label="A Pop Culture Re-education Program"
              className="hidden text-xs leading-tagline font-normal tracking-wide text-billing md:block"
            >
              <span aria-hidden="true" className="block whitespace-nowrap">
                A Pop Culture
              </span>
              <span aria-hidden="true" className="block whitespace-nowrap">
                Re-education Program
              </span>
            </span>
          </span>
        </AppLink>

        <nav
          aria-label="Primary navigation"
          className="col-span-2 row-start-2 flex min-h-11 items-stretch justify-between border-t border-border-subtle sm:min-h-[50px] sm:justify-center xl:col-span-1 xl:col-start-2 xl:row-start-1 xl:min-h-[87px] xl:border-t-0"
        >
          <NavButton active={tab === "home"} href="/" onNavigate={onNavigate}>
            Now Showing
          </NavButton>
          <NavButton
            active={tab === "library"}
            href="/library"
            onNavigate={onNavigate}
          >
            Library
          </NavButton>
          <NavButton
            active={tab === "credits"}
            href="/credits"
            onNavigate={onNavigate}
          >
            Credits
          </NavButton>
          {showTmdbStatus && (
            <>
              <NavButton
                desktopOnly
                active={tab === "tmdb-status"}
                href="/manager-office"
                onNavigate={onNavigate}
              >
                Manager's Office
              </NavButton>
              <MobileMore
                active={tab === "tmdb-status"}
                auth={auth}
                onNavigate={onNavigate}
                onLogout={onLogout}
              />
            </>
          )}
        </nav>

        <div className="col-start-2 row-start-1 flex items-center gap-2 justify-self-end xl:col-start-3">
          {action}
          <AuthControls auth={auth} onLogin={onLogin} onLogout={onLogout} />
        </div>
      </div>
    </header>
  );
}

function NavButton({
  active,
  href,
  onNavigate,
  children,
  desktopOnly = false,
}: {
  desktopOnly?: boolean;
  active: boolean;
  href: string;
  onNavigate: Navigate;
  children: ReactNode;
}) {
  return (
    <AppLink
      aria-current={active ? "page" : undefined}
      href={href}
      onNavigate={onNavigate}
      className={desktopOnly ? "max-sm:hidden" : undefined}
      variant="navigation"
    >
      {children}
    </AppLink>
  );
}

function MobileMore({
  active,
  auth,
  onNavigate,
  onLogout,
}: Pick<AppHeaderProps, "auth" | "onNavigate" | "onLogout"> & {
  active: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className="nav-label flex items-center gap-1 rounded-sm focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none sm:hidden"
        aria-current={active ? "page" : undefined}
      >
        More <ChevronDown size={12} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align="end"
          sideOffset={4}
          className="z-30 sm:hidden"
        >
          <Popover.Popup
            className="surface-elevated flex min-w-44 flex-col rounded-md border p-2 text-text-primary shadow-xl"
            aria-label="More"
          >
            <AppLink
              aria-current={active ? "page" : undefined}
              className="mx-3 flex min-h-11 items-center"
              href="/manager-office"
              onNavigate={onNavigate}
              onClick={() => setOpen(false)}
              variant="accent"
            >
              Manager's Office
            </AppLink>
            {auth?.authenticated && !auth.local && (
              <Button
                variant="ghost"
                className="justify-start"
                size="header"
                labelStyle="header"
                onClick={() => {
                  setOpen(false);
                  onLogout();
                }}
              >
                Sign Out
              </Button>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AuthControls({
  auth,
  onLogin,
  onLogout,
}: {
  auth: AuthState | null;
  onLogin: () => void;
  onLogout: () => void;
}) {
  if (!auth || auth.local) return null;

  if (!auth.authenticated) {
    return (
      <Button
        className="shrink-0 whitespace-nowrap"
        labelStyle="header"
        variant="secondary"
        onClick={onLogin}
      >
        Sign In
      </Button>
    );
  }

  return (
    <Button
      aria-label={`Sign Out${auth.user?.displayName ? ` ${auth.user.displayName}` : ""}`}
      className="shrink-0 whitespace-nowrap max-sm:hidden"
      labelStyle="header"
      onClick={onLogout}
      size="header"
      variant="ghost"
    >
      Sign Out
    </Button>
  );
}

export function LoadingState() {
  return (
    <div className="grid min-h-[50vh] place-items-center">
      <LoaderCircle className="animate-spin text-highlight" />
    </div>
  );
}

export function ErrorNotice({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  return (
    <Alert
      aria-live="assertive"
      className="fixed top-4 left-1/2 z-[60] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2"
      variant="notice"
    >
      <AlertDescription>{message}</AlertDescription>
      <AlertAction>
        <Button
          aria-label="Dismiss Error"
          labelStyle="plain"
          onClick={onDismiss}
          size="bare"
          variant="plain"
        >
          <X size={16} />
        </Button>
      </AlertAction>
    </Alert>
  );
}

interface RevealMovie {
  posterPath: string | null;
  title: string;
}
type ReelPoster = RevealMovie & { imageWidth: PosterImageWidth; key: string };

const resolveReelPoster = (
  reelMovie: HomeMovie | undefined,
  starting: RevealMovie | null,
  selected: RevealMovie | null,
): ReelPoster | null => {
  if (selected) {
    return {
      ...selected,
      imageWidth: POSTER_REEL_IMAGE_WIDTH,
      key: selected.title,
    };
  }
  if (reelMovie) {
    return {
      imageWidth: POSTER_REEL_IMAGE_WIDTH,
      key: reelMovie.id,
      posterPath: reelMovie.poster_path,
      title: formatMovieTitle(reelMovie.title, reelMovie.version),
    };
  }
  return starting
    ? { ...starting, imageWidth: 500, key: starting.title }
    : null;
};

export function RollReveal({
  reel,
  starting,
  selected,
}: {
  reel: HomeMovie[];
  starting: RevealMovie | null;
  selected: RevealMovie | null;
}) {
  const [reelIndex, setReelIndex] = useState(0);

  useEffect(() => {
    if (
      selected ||
      reel.length < 2 ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const interval = window.setInterval(
      () => setReelIndex((index) => Math.min(index + 1, reel.length - 1)),
      POSTER_REEL_INTERVAL_MS,
    );
    return () => window.clearInterval(interval);
  }, [reel, selected]);

  const poster = resolveReelPoster(reel[reelIndex], starting, selected);
  const announcement = selected
    ? `Now showing: ${selected.title}`
    : "Rolling...";

  return (
    <div
      aria-atomic="true"
      aria-live="polite"
      className="reveal app-background fixed inset-0 z-50 grid place-items-center overflow-hidden p-5"
      role="status"
    >
      <span className="sr-only">{announcement}</span>
      <div aria-hidden="true" className="w-full max-w-4xl min-w-0 text-center">
        <div className="mx-auto mb-5 w-full max-w-[min(302px,36svh,52vw)]">
          {poster ? (
            <Poster
              imageWidth={poster.imageWidth}
              key={poster.key}
              large
              path={poster.posterPath}
              title={poster.title}
            />
          ) : (
            <div className="poster-frame mx-auto grid aspect-[2/3] w-full max-w-[220px] place-items-center text-highlight">
              <Ticket size={40} />
            </div>
          )}
        </div>
        <p className="reveal-label mb-4">
          {selected ? "Now Showing" : "Rolling..."}
        </p>
        <h2 className="reveal-title font-heading font-medium tracking-tight text-ivory">
          {poster?.title ?? "The Posters Are Shuffling"}
        </h2>
      </div>
      {reel.length > 0 && (
        <div
          aria-hidden="true"
          className="curtains"
          data-opening={selected !== null}
          style={
            {
              "--close-delay": `${posterReelDurationMs(reel.length) - CURTAIN_CLOSE_MS}ms`,
              "--close-time": `${CURTAIN_CLOSE_MS}ms`,
              "--hold-time": `${CURTAIN_HOLD_MS}ms`,
              "--open-time": `${CURTAIN_OPEN_MS}ms`,
            } as CSSProperties
          }
        />
      )}
    </div>
  );
}
