# Contributing

## Changes

Start each change from current `main` in a clean worktree. Keep the diff focused
and open a pull request using the repository template.

When behavior changes, cover it with the narrowest useful automated test. Use
fixtures or mocks for external services.

Schema migrations must remain compatible with the currently deployed
application through rollout.

## Checks

The [CI workflow](.github/workflows/ci.yml) defines what runs. Open a failed
check on the pull request to see the GitHub Actions job log.

For a local check, follow the [README setup](README.md#develop) and run
`pnpm check`.
