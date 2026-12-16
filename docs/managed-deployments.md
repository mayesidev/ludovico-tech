# Reuse the managed deployment scripts

For a standalone installation, follow [Deploy a published Worker bundle](deploy-release.md).
The release includes its own deployment CLI and an example target. The following
steps are for operators who also want the repository's deployment checks.

## Register a target

1. Create `deployments/cinema.json` from [the example](target.example.json).
   Choose a target name using lowercase letters, digits and hyphens. Reserve
   `development` for local use, `managed` for the registry and `list` for the configuration CLI.
2. Set the Worker, domain, D1 name and UUID, and runtime environment. The
   Worker and D1 names can differ. Keep credentials outside both files.
3. Verify the identities independently in Cloudflare. Add a `cinema` entry
   to [the registry](../deployments/managed.json) with those five verified
   fields and `"bootstrap": false` for a standard deployment. Set it to
   `true` only for a workflow that explicitly selects `prepare`, `activate`
   or `deploy` for a staged catalog import.
4. Run `pnpm config:check`. CI dry-runs the registered targets and tests the
   standalone installer with a separate example database.

The registry is an independent check against accidental edits to a target
file. When replacing a database, verify its name and UUID in Cloudflare before
updating both files. Each target needs its own Worker, hostname and D1 UUID.
These files are visible in a public repository. They are excluded from the
published Worker archive.

## Rehearse with a verified release

From the repository root, use the project's Node.js version and install
dependencies with `pnpm install --frozen-lockfile`. Follow the
[download and verification steps](deploy-release.md#download-and-verify)
in a separate shell. Use a fresh extraction for each target. Set
`RELEASE_DIR` to its absolute path and `RELEASE_TAG` to the verified release tag.

```sh
set -eu
export RELEASE_DIR RELEASE_TAG
RELEASE_SHA=$(git rev-parse --verify "refs/tags/${RELEASE_TAG}^{commit}")
export RELEASE_SHA
DEPLOYMENT_DATABASE_ID=$(node scripts/deploy/managed-worker.ts configure cinema)
export DEPLOYMENT_DATABASE_ID
node scripts/deploy/managed-worker.ts deploy cinema --maintenance --dry-run
node scripts/deploy/managed-worker.ts deploy cinema --dry-run
```

Compare the printed bindings with the intended target. Registering a target
enables validation and dry runs. Live deployments and scheduled audits still
require explicit workflow configuration. Use the [production workflow](../.github/workflows/deploy.yml)
as a reference for environment approvals, secrets, migration checks and recovery.
