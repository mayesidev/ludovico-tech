# Contributing

## Changes

Start each change from current `main` in a clean worktree. Keep the diff focused
and open a pull request using the repository template.

When behavior changes, cover it with the narrowest useful automated test. Use
fixtures or mocks for external services.

Schema changes must add a new numbered migration. Released migrations are
immutable, and migrations must remain compatible with the currently deployed
application until the new release finishes deploying.

## Checks

Install dependencies using the [README setup](README.md#develop), then run the
local checks and production build.

```sh
pnpm check
pnpm build
```

`pnpm format` applies the formatting rules checked in CI, including import
organization and Tailwind class ordering.

For changes to browser workflows, install the Playwright browsers and run the
end-to-end suite.

```sh
pnpm exec playwright install chromium firefox webkit
pnpm test:e2e
```

## Commits and delivery

Use Conventional Commits for commit messages and pull-request titles. Squash
merges use the title as the default commit subject. See the
[release configuration](release.config.mjs) for what triggers a release.

Required CI checks gate merges to `main`. After merge, maintainers check every
applicable [release and deployment workflow](.github/workflows) through completion.
Keep a rollback release that reports its Worker version in
`X-Ludovico-Worker-Version`, which the
[deployment verifier](scripts/verify-cloudflare-deployment.ts) uses to confirm
which upload is serving requests.
