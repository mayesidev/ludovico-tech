# Contributing

## Changes

Start from current `main` and open a focused pull request.

Add focused tests for behavior changes. Keep automated tests independent of
live external services.

Schema migrations must remain compatible with the currently deployed
application through rollout.

## Checks

The [CI workflow](.github/workflows/ci.yml) defines what runs. Open a failed
check on the pull request to see the GitHub Actions job log.

For a local check, follow the [README setup](README.md#develop) and run
`pnpm check`.
