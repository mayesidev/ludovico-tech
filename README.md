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

The first shared rating marks a movie watched. Each member can then add one
personal rating on the movie’s details page. Both ratings are final. Personal
ratings use the same 0–5 scale in half-point steps and default to the shared
phrase when the member leaves theirs blank. Signed-in members can see everyone’s
ratings on the details page and their own in the Library.

## Tech stack

The app is written in TypeScript. The client uses React and Vite, and the Hono API
runs on Cloudflare Workers. Cloudflare D1 stores the catalog and viewing state.

## Develop

Select Node.js using [`.node-version`](.node-version) and pnpm using the
`packageManager` field in [`package.json`](package.json).

```sh
pnpm install
pnpm exec cf d1 migrations apply 00000000-0000-4000-8000-000000000001 --local
pnpm backfill:collection-names -- --environment development --database 00000000-0000-4000-8000-000000000001 --persist-to .cloudflare/state --execute
pnpm dev
```

Open the local URL reported by `pnpm dev`. To update an existing local
database, rerun the migration and backfill commands.

For local TMDB searches, copy
[`.dev.vars.dev.example`](.dev.vars.dev.example) to `.dev.vars.dev` and
fill in the token.

## Deployment

To host your own catalog on Cloudflare Workers and D1, follow the
[release deployment guide](docs/deploy-release.md). Use the same
`ludovico-tech-worker.tar.gz` release asset for each environment with a
separate [target file](docs/target.example.json) and secrets. No checkout or
application build is required.

For [managed deployments](deployments/), select a published tag with a
verified Worker package in GitHub Actions. Source-only releases cannot be
deployed. When replacing a managed database, verify its name and UUID in
Cloudflare before updating both the target JSON and
[`deployments/managed.json`](deployments/managed.json).

For catalog imports and collection name backfills, `--database` requires the
exact D1 UUID. Check the target's `databaseId` against Cloudflare before
running either command on a remote database.

If publication fails after tagging, rerun the failed **Release** job while
the original CI artifact is available. Leave the tag and draft in place.
Do not rerun **CI** during recovery. It can replace the verified archive
that the failed job used. If neither a Git note nor a draft exists for the
tag, follow the
[missing note recovery procedure](docs/release-recovery.md) first.

Automatic staging only deploys the highest published stable version.
To deploy an older compatible package deliberately, run **Deploy Staging**
manually and specify its tag.

GitHub reruns reuse the original workflow. If a deployment stops because
the workflow predates UUID backfills, start a new deployment from `main`
with the same release tag and mode.

To load an existing library into an empty deployment, follow the
[catalog import runbook](docs/private-import.md).

## Contribute

The [contributor guide](CONTRIBUTING.md) covers checks and pull requests.
For vulnerability reporting, see the [security policy](SECURITY.md).
