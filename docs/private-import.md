# Catalog import

Use the importer to load an existing library into an empty, migrated database.
Keep source CSVs under ignored `data/` paths and private catalog values out of
logs, commits, issues, and pull requests.

## Prepare the CSV

Start with [`catalog-import-template.csv`](catalog-import-template.csv). The
columns can be in any order. Only `title` is required. Include at least one
movie.

| Column                | Accepted values and behavior                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `title`               | Movie title, 1–200 characters.                                                                                                |
| `added_at`            | UTC timestamp. Defaults to the import time.                                                                                   |
| `added_by_email`      | Email of an existing user to credit with adding the movie.                                                                    |
| `rating_score`        | 0–5 in half-point increments. Provide both score and phrase to mark a movie watched.                                          |
| `rating_phrase`       | 1–120 characters. Required with a score.                                                                                      |
| `rating_recorded_at`  | UTC timestamp of the rating. Requires a rating.                                                                               |
| `rating_by_email`     | Email of an existing user to credit with the rating. Requires a rating.                                                       |
| `collection`          | Collection name, 1–200 characters.                                                                                            |
| `collection_position` | Give every member a unique consecutive position starting at 1 to confirm an order. Leave all positions blank for title order. |
| `tmdb_id`             | Positive integer. Links the movie for later metadata refresh.                                                                 |
| `now_showing`         | Blank or `false` for unselected movies. Use `true` on at most one unwatched movie.                                            |

Write timestamps with milliseconds and a trailing `Z`, for example
`2026-01-15T19:30:00.000Z`.

## Rehearse locally

Install dependencies using the [README setup](../README.md#develop). Prepare a
fresh local database and preflight the CSV.

```sh
import_state=$(mktemp -d)
pnpm exec cf d1 migrations apply 00000000-0000-4000-8000-000000000001 \
  --local --mode dev --persist-to "$import_state"
pnpm import:catalog -- \
  --environment development \
  --database 00000000-0000-4000-8000-000000000001 \
  --csv data/catalog.csv \
  --persist-to "$import_state"
```

Preflight validates the CSV and reports counts or errors without contacting the
database. Review the summary, then rerun the import command with `--execute` in
the same shell so it uses the prepared database.

## Import into a deployed environment

Use the [managed target](../deployments/) filename without `.json` for
`--environment`. Verify its `databaseId` against the intended D1 database in
Cloudflare and pass that UUID to `--database`. Multiple deployments can share
the same `environment` security profile. Omit `--persist-to` for remote targets.

After review, an operator can add `--execute` against an empty target with the
same migrations as the checkout. Keep CSV processing out of CI and deployment
jobs. If execution fails, inspect the target before resetting or retrying it.
