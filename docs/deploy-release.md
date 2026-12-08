# Deploy a published Worker bundle

Use `ludovico-tech-worker.tar.gz`, not GitHub's source archives. It contains
Cloudflare Build Output, D1 migrations, the dependency lockfile for auditing,
and a `commit` file. No application compilation is needed.

The repository's deployment workflows verify the package, audit its lockfile
and use the deployment tooling and target settings on `main`. They never
rebuild a missing package. For a separate Cloudflare account, follow the steps
below using GitHub CLI, Cloudflare CLI (`cf`), `jq` and `tar`.

## Download and verify

Set `tag` to the published release you want. These commands use GitHub CLI and
extract the archive into an empty directory.

```sh
set -eu
tag=${RELEASE_TAG:?Set RELEASE_TAG to a published tag with a Worker package}
repository=mayesidev/ludovico-tech
archive=ludovico-tech-worker.tar.gz
sha=$(gh api "repos/$repository/commits/$tag" --jq .sha)
mkdir ludovico-release
cd ludovico-release
gh release download "$tag" --repo "$repository" --pattern "$archive" &&
gh attestation verify "$archive" --repo "$repository" \
  --signer-workflow "$repository/.github/workflows/ci.yml" \
  --source-ref refs/heads/main --source-digest "$sha" --deny-self-hosted-runners &&
test "$(tar -xOzf "$archive" commit)" = "$sha" &&
tar -xzf "$archive"
```

## Configure your deployment

Sign in with the Cloudflare CLI and provision a D1 database in the account that
will own the Worker. Use the database's name and UUID, your Worker name, and a
custom domain in your account. This example uses `jq` to update the Worker
configuration in the extracted copy.

```sh
worker=ludovico-example
domain=movies.example.com
database_name=ludovico-example
database_id=YOUR_D1_UUID
config=.cloudflare/output/v1/workers/default/worker.config.json

jq --arg worker "$worker" --arg domain "$domain" \
  --arg db_name "$database_name" --arg db_id "$database_id" \
  --arg tag "$tag" --arg sha "$sha" '
    .name = $worker | .domains = [$domain] |
    .triggers = [{type: "scheduled", schedule: "*/15 * * * *"}] |
    .env += {
      DB: {type: "d1", name: $db_name, id: $db_id},
      CF_VERSION_METADATA: {type: "version-metadata"},
      APP_ENV: {type: "text", value: "production"},
      AUTH_MODE: {type: "text", value: "google"},
      APP_VERSION: {type: "text", value: $tag},
      GIT_SHA: {type: "text", value: $sha},
      MAINTENANCE_MODE: {type: "text", value: "false"},
      TMDB_READ_ACCESS_TOKEN: {type: "secret"},
      GOOGLE_CLIENT_ID: {type: "secret"},
      GOOGLE_CLIENT_SECRET: {type: "secret"},
      GOOGLE_REDIRECT_URI: {type: "secret"},
      ALLOWED_EMAILS: {type: "secret"}
    }
  ' "$config" > "$config.tmp" && mv "$config.tmp" "$config"
```

Create a private JSON file with `TMDB_READ_ACCESS_TOKEN`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `ALLOWED_EMAILS`. Set the
Google OAuth redirect URI to `https://YOUR_DOMAIN/api/auth/google/callback`
in both the file and your Google OAuth client. Use a comma-separated list of
email addresses for `ALLOWED_EMAILS`.

## Deploy

These commands are for a **new, empty database**. Check the target bindings
in the dry run before proceeding. Keep secrets outside the extracted directory.

```sh
cf deploy --prebuilt --no-provision --dry-run --secrets-file /path/to/private-secrets.json
cf d1 migrations apply "$database_id" --dir migrations
cf deploy --prebuilt --no-provision --secrets-file /path/to/private-secrets.json
```

For an existing database, use a maintenance cutover instead. Verify the
database UUID and migration history, deploy with `MAINTENANCE_MODE` set to
`true`, confirm maintenance and wait for refresh work to finish. Record a D1
recovery bookmark before migrating. Verify the migration ledger and collection
name backfill before deploying the same output with maintenance disabled.
