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

The app is written in TypeScript. The client uses React and Vite, and the Hono API
runs on Cloudflare Workers. Cloudflare D1 stores the catalog and viewing state.

## Develop

Select Node.js using [`.node-version`](.node-version) and pnpm using the
`packageManager` field in [`package.json`](package.json).

```sh
pnpm install
```

To keep an existing local Wrangler database, stop the development server and
any local D1 commands. Run this one-time copy before initializing the new
database. It includes the migration history and requires an unused destination.

```sh
pnpm exec tsx scripts/migrate-local-d1.ts
```

Initialize or update the local database, then start the app.

```sh
pnpm exec cf d1 migrations apply 00000000-0000-4000-8000-000000000001 --local
pnpm backfill:collection-names -- --environment development --database ludovico-tech-development --persist-to .cloudflare/state --execute
pnpm dev
```

Open the local URL reported by `pnpm dev`. The app and local D1 commands use
`.cloudflare/state`. Rerun the migration apply and backfill commands when
updating an existing database.

For local TMDB searches, copy
[`.dev.vars.dev.example`](.dev.vars.dev.example) to `.dev.vars.dev` and
fill in the token. If you used `.dev.vars.development`, move your settings to
`.dev.vars.dev`.

## Deployment

**Breaking change:** The deployment workflows require a release with
`cloudflare.config.ts`. They no longer deploy Wrangler-only releases.

Each environment has a dedicated D1 database. The deployment gate on `main`
checks the built Worker's `DB` binding against an independent name and UUID
before migration or deployment. If a database is intentionally replaced,
verify its identity in Cloudflare before updating both
[`cloudflare.config.ts`](cloudflare.config.ts) and
[`scripts/release-gates.ts`](scripts/release-gates.ts).

To load an existing library into an empty deployment, follow the
[catalog import runbook](docs/private-import.md).

## Contribute

The [contributor guide](CONTRIBUTING.md) covers checks and pull requests.
For vulnerability reporting, see the [security policy](SECURITY.md).
