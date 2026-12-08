# Ludovico Tech

## Background

Ludovico Tech is a shared movie watchlist for a group of friends with more
recommendations than movie nights. It grew from the group repeatedly asking one
friend, “You haven't seen that?!” into a long-running, RiffTrax-esque pop-culture
re-education program. The group maintains the list and randomly chooses what to
watch next to keep things fair and interesting. After each movie, that one friend
has to rate it with a contextual reference to check it off the list before another
can be chosen. The name is a tongue-in-cheek nod to the Ludovico Technique in _A
Clockwork Orange_. After all, while the group tries to make movie nights enjoyable
for everyone, that one friend _is_ still being forced to watch a lot of movies...

## Features

The application provides a shared movie catalog, random selection, and viewing
history. It uses movie and collection data from
[TMDB](https://www.themoviedb.org/) for quick reference, visual context, and
categorization. Anyone can browse, while allowlisted members sign in with Google to
make changes.

## Tech stack

The TypeScript application combines a React and Vite client with a Hono API on
Cloudflare Workers. Cloudflare D1 stores the shared catalog and viewing state, while
Zod validates data at the application's boundaries. Vitest and Playwright cover the
unit, integration, component, and browser behavior.

## Develop

Use the latest release of the Node.js major in [`.node-version`](.node-version)
and the pnpm version declared in [`package.json`](package.json).

```sh
pnpm install
pnpm exec wrangler d1 migrations apply ludovico-tech-development --local --env development --persist-to .wrangler/state
pnpm backfill:collection-names -- --environment development --database ludovico-tech-development --persist-to .wrangler/state --execute
pnpm dev
```

Open the local URL reported by `pnpm dev`. When updating an existing local
database, rerun the migration and backfill commands against the same state
directory before starting the app. The backfill can be rerun safely.

For local TMDB searches, copy
[`.dev.vars.development.example`](.dev.vars.development.example) to
`.dev.vars.development` and set `TMDB_READ_ACCESS_TOKEN`.

## Contribute

See the [contributor guide](CONTRIBUTING.md) for checks and pull requests, the
[catalog import runbook](docs/private-import.md) to load an existing library,
and the [security policy](SECURITY.md) to report a vulnerability.
