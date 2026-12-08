# Catalog import

Use the catalog importer to initialize an empty, migrated Ludovico Tech database
from an existing library. Source CSV files must remain under ignored `data/`
paths.

Never paste private catalog values into logs, commits, issues, or pull requests.
Validation failures report only diagnostic codes and CSV row numbers.

## Prepare the CSV

Start with [`catalog-import-template.csv`](catalog-import-template.csv). The
columns can be in any order. Only `title` is required. Include at least one
movie, with no duplicate normalized titles or TMDB IDs. Unknown and repeated
column names are rejected.

| Column                | Accepted values and behavior                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`               | Movie title, 1–200 characters.                                                                                                                                         |
| `added_at`            | UTC timestamp. Defaults to the import time.                                                                                                                            |
| `added_by_email`      | Email of an existing user to credit with adding the movie.                                                                                                             |
| `rating_score`        | 0–5 in half-point increments. Provide both score and phrase to mark a movie watched.                                                                                   |
| `rating_phrase`       | 1–120 characters. Required with a score.                                                                                                                               |
| `rating_recorded_at`  | UTC timestamp of the rating. Requires a rating.                                                                                                                        |
| `rating_by_email`     | Email of an existing user to credit with the rating. Requires a rating.                                                                                                |
| `collection`          | Collection name, 1–200 characters. A collection can contain up to 1,000 titles.                                                                                        |
| `collection_position` | Positions start at 1. For a confirmed order, give every member of the collection a unique consecutive position. Leave all positions blank for the default title order. |
| `tmdb_id`             | Positive integer. Links the movie for later metadata refresh.                                                                                                          |
| `now_showing`         | Blank or `false` for unselected movies. Use `true` on at most one unwatched movie.                                                                                     |

Write timestamps with milliseconds and a trailing `Z`, for example
`2026-01-15T19:30:00.000Z`. Attribution by email requires an account in the
target database before import.

## Rehearse locally

Install dependencies using the [README setup](../README.md#develop). Prepare a
fresh local database and preflight the CSV.

```sh
import_state=$(mktemp -d)
pnpm exec wrangler d1 migrations apply ludovico-tech-development \
  --local --env development --persist-to "$import_state"
pnpm import:catalog -- \
  --environment development \
  --database ludovico-tech-development \
  --csv data/catalog.csv \
  --persist-to "$import_state"
```

Preflight validates the CSV and reports counts without contacting the database.
Review the summary, then rerun the import command with `--execute` in the same
shell so it uses the prepared database. The importer checks the migration set
and empty catalog before writing, then verifies the counts and Now Showing
selection.

## Import into a deployed environment

Run the preflight with the target `--environment` and its exact `--database`
name from [`wrangler.jsonc`](../wrangler.jsonc). Omit `--persist-to` for remote
targets.

After review, an operator can add `--execute` against an empty target with the
same migrations as the checkout. Keep CSV processing out of CI and deployment
jobs. If execution fails, inspect the target before resetting or retrying it.
The application's normal refresh process fills in TMDB metadata when enabled.
