# Deploy a published Worker bundle

Use `ludovico-tech-worker.tar.gz`, not GitHub's source archives. It contains
Cloudflare Build Output, D1 migrations, the dependency lockfile for auditing,
the source `commit`, a deployment command and an example target. You do not
need a repository checkout, dependency installation or application build.

The repository's deployment workflows verify the package, audit its lockfile
and use the deployment tooling and target settings on `main`. They never
rebuild a missing package. For a separate Cloudflare account, follow the steps
below using Node.js 26, GitHub CLI, Cloudflare CLI (`cf` on `PATH`) and `tar`.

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

Sign in with the Cloudflare CLI and provision D1 in the account that will own
the Worker. Copy `target.example.json` to `../target.json`, outside the release.
Set `worker` to your Worker name, `domain` to a hostname in your account (no
scheme or path), and `databaseName` and `databaseId` to the verified D1 name
and UUID. The database and Worker names can differ. `environment` is the
runtime security profile (`production` or `staging`), not a deployment name.
Both profiles use Google sign-in. Never put secrets in the target file.

Use a fresh extraction for each target. Configure it once, then preview the
deployment without credentials. The first command prints the selected D1 UUID.
Check it against the intended database in Cloudflare before running migrations.

```sh
database_id=$(node deploy-worker.ts configure ../target.json)
printf 'D1: %s\n' "$database_id"
node deploy-worker.ts deploy ../target.json --tag "$tag" --dry-run
```

Create `../secrets.json` with `TMDB_READ_ACCESS_TOKEN`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `ALLOWED_EMAILS`. Set the
Google OAuth redirect URI to `https://YOUR_DOMAIN/api/auth/google/callback`
in both the file and your Google OAuth client. Use a comma-separated list of
email addresses for `ALLOWED_EMAILS`.

## Deploy

These commands are for a **new, empty database**. Check the target bindings
in the dry run before proceeding. Keep secrets outside the extracted directory.

```sh
cf d1 migrations apply "$database_id" --dir migrations
node deploy-worker.ts deploy ../target.json --tag "$tag" --secrets-file ../secrets.json
```

For an existing database, use a maintenance cutover instead. Verify the
database UUID and migration history, append `--maintenance` to the deployment
command, confirm maintenance and wait for refresh work to finish. Record a D1
recovery bookmark before migrating. Verify the migration ledger and collection
name backfill before deploying the same output with maintenance disabled.
