# Recover a missing semantic-release Git note

Use this procedure only when the **Release** job pushed a tag but stopped
before pushing its Git note. Without a draft or a valid note, the job cannot
confirm that semantic-release selected the version and will stop.

1. Check the original Release log for the version semantic-release selected
   on `main`. Confirm the triggering CI run succeeded and its attested Worker
   archive is still available. Verify that GitHub has no release or draft
   for the tag. Stop if the evidence is incomplete or conflicting.
2. In a fresh clone with the release repository as `origin`, set
   `RELEASE_TAG` to that version including the `v` prefix and `RELEASE_SHA`
   to the full commit SHA from the triggering CI run. Use an account
   authorized to push Git notes.
3. Restore the default release channel note only if the remote tag matches
   that commit and the note ref is absent. Stop on any error. Never move
   the tag or overwrite an existing note.

```sh
set -eu
tag=${RELEASE_TAG:?Set RELEASE_TAG}
sha=${RELEASE_SHA:?Set RELEASE_SHA}
node scripts/deploy/release-gates.ts validate-tag "$tag"
git fetch --no-tags origin "refs/tags/$tag"
test "$(git rev-parse FETCH_HEAD)" = "$sha"
note="refs/notes/semantic-release-$tag"
existing=$(git ls-remote --refs origin "$note")
test -z "$existing"
git notes --ref="$note" add -m '{"channels":[null]}' "$sha"
git push origin "$note:$note"
```

Rerun only the original failed **Release** job. Rerunning **CI** can replace
the archive needed for recovery. Release verifies that archive again and
uses GitHub-generated release notes when recreating the draft.
Confirm the published release contains `ludovico-tech-worker.tar.gz` before
deploying.
