# Deploy a published Worker bundle

Use this guide to install or upgrade a catalog in your Cloudflare account.
You need a domain in that account, a D1 database, GitHub CLI (`gh`),
Cloudflare CLI (`cf`), Node.js and `tar`. Keep the same shell open throughout.

## Download and verify

Set `RELEASE_TAG` to the published tag you want to deploy. Start in a private
directory. Stop if the release has no Worker package or verification fails.

```sh
set -eu
tag=${RELEASE_TAG:?Set RELEASE_TAG to a published tag with a Worker package}
repository=mayesidev/ludovico-tech
archive=ludovico-tech-worker.tar.gz
sha=$(gh api "repos/$repository/commits/$tag" --jq .sha)
mkdir ludovico-release
cd ludovico-release
gh release download "$tag" --repo "$repository" --pattern "$archive"
gh attestation verify "$archive" --repo "$repository" \
  --signer-workflow "$repository/.github/workflows/ci.yml" \
  --source-ref refs/heads/main --source-digest "$sha" --deny-self-hosted-runners
test "$(tar -xOzf "$archive" commit)" = "$sha"
tar -xzf "$archive"
cat .node-version
```

## Configure your deployment

Select the Node.js version shown in the extracted `.node-version`. Copy
`target.example.json` to `../target.json`, outside the release.
Set `worker` to your Worker name, `domain` to a hostname in your account (no
scheme or path), and `databaseName` and `databaseId` to the verified D1 name
and UUID. The database and Worker names can differ. `environment` is the
runtime security profile (`production` or `staging`), not a deployment name.
Both profiles use Google sign-in. Never put secrets in the target file.

To customize **Credits → Background**, set `creditsDescription` in the target
file to an array of one or more nonblank, plain-text paragraphs. Each entry
appears in order. The serialized JSON array must fit within Cloudflare’s
[5 KB environment variable limit](https://developers.cloudflare.com/workers/platform/limits/#environment-variables)
(5,120 UTF-8 bytes, including brackets, quotes, commas, and escape sequences).
Omit the field to keep the original Ludovico Tech story.
The text is public. To change it, configure and redeploy that target with
the same release archive.

Use a fresh extraction for each target. Before proceeding, compare the printed
UUID and the dry-run bindings with the intended database in Cloudflare.

```sh
database_id=$(node deploy-worker.mjs configure ../target.json)
printf 'D1: %s\n' "$database_id"
node deploy-worker.mjs deploy ../target.json --tag "$tag" --dry-run
```

Create `../secrets.json` with `TMDB_READ_ACCESS_TOKEN`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `ALLOWED_EMAILS`. Set the
Google OAuth redirect URI to `https://YOUR_DOMAIN/api/auth/google/callback`
in both the file and your Google OAuth client. Use a comma-separated list of
email addresses for `ALLOWED_EMAILS`.

## Prepare D1

Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in the environment
using a secret manager. The backfill requires a token with D1 edit access.
Cloudflare CLI sign-in alone cannot authorize it. If using the same token for
deployment, grant it the Worker and domain permissions needed by `cf deploy`.

For a **new, empty database**, proceed to migration and backfill.

For an **existing database**, first verify that the applied migration names
match the beginning of the packaged migration history. Stop on any discrepancy.

```sh
cf d1 query "$database_id" --sql 'SELECT name FROM d1_migrations ORDER BY id'
```

Deploy the release in maintenance mode.

```sh
node deploy-worker.mjs deploy ../target.json --tag "$tag" --secrets-file ../secrets.json --maintenance
```

Confirm that `/api/health` returns HTTP 503 with `maintenance: true` and the
expected release version. Wait until the refresh lease is null, then save
the recovery bookmark before changing D1.

```sh
cf d1 query "$database_id" --sql 'SELECT lease_expires_at FROM tmdb_refresh_schedule WHERE id = 1'
cf d1 time-travel get-bookmark "$database_id"
```

## Migrate, backfill and activate

Run both steps even for an empty catalog. If either fails, keep maintenance
enabled and investigate before activating. You can safely retry the backfill.

```sh
cf d1 migrations apply "$database_id" --dir migrations
node deploy-worker.mjs backfill ../target.json --execute "$database_id"
```

After the backfill confirms completion, activate the same package. Check that
`/api/health` now returns HTTP 200 with the expected release version.

```sh
node deploy-worker.mjs deploy ../target.json --tag "$tag" --secrets-file ../secrets.json
```
