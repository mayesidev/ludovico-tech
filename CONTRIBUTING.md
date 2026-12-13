# Contributing

## Changes

Start from current `main` and open a focused pull request.

Add focused tests for behavior changes. Keep automated tests independent of
live external services.

Schema migrations must remain compatible with the currently deployed
application through rollout.

## Repository tooling

Keep scripts with the task they support. Use [CI](scripts/ci/) for checks,
[release](scripts/release/) for packaging and publication, and
[deploy](scripts/deploy/) for target configuration and rollout. Put catalog
imports and backfills in [catalog](scripts/catalog/) and reusable database
operations in [D1](scripts/d1/).

Keep script tests beside the code they exercise. Put tests of SQL migration
history in [test/migrations](test/migrations/).

## Test scope

Use the smallest test that can catch the regression. Add coverage at another
layer only when it can catch a different failure.

- Use Vitest for business rules and component behavior, including validation,
  request arguments, loading states, and error handling.
- Use Worker and database integration tests for HTTP responses, migrations,
  persisted state, and transactions.
- Use Playwright for critical journeys through the running app and behavior
  that needs a real browser, such as focus trapping, touch, layout, and reloads.
  Set up unrelated data through the local API rather than repeating UI flows.

## Checks

The [CI workflow](.github/workflows/ci.yml) defines what runs. Open a failed
check on the pull request to see the GitHub Actions job log.

For a local check, follow the [README setup](README.md#develop) and run
`pnpm check`. Run `pnpm test:e2e` separately for the browser suite.
