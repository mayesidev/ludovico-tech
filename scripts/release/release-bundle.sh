#!/usr/bin/env bash
set -euo pipefail

files=(.cloudflare/output/v1 migrations pnpm-lock.yaml)
asset=ludovico-tech-worker.tar.gz

verify() {
  gh attestation verify "$1" --repo "$GITHUB_REPOSITORY" \
    --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/ci.yml" \
    --source-ref refs/heads/main --source-digest "$2" --deny-self-hosted-runners
}

check_commit() {
  local commit
  commit=$(tar -xOzf "$1" commit)
  if [[ ! "$commit" =~ ^[0-9a-f]{40}$ || "$commit" != "$2" ]]; then
    printf '%s\n' 'Release bundle commit does not match the expected commit.' >&2
    exit 1
  fi
}

case "$1" in
  pack)
    archive=$2
    invalid_file=$(find "${files[@]}" \( -name '.dev.vars*' -o -name '.env*' -o \( ! -type f ! -type d \) \) -print -quit)
    if [[ -n "$invalid_file" ]]; then
      printf '%s\n' 'Release output contains an environment file or special entry.' >&2
      exit 1
    fi
    manifest=$(mktemp -d)
    trap 'rm -rf -- "$manifest"' EXIT
    git rev-parse HEAD > "$manifest/commit"
    cp docs/deploy-release.md "$manifest/DEPLOY.md"
    root=$(cd "$(dirname "$0")/../.." && pwd)
    node "$root/scripts/release/bundle-release-tool.ts" "$manifest"
    node "$root/scripts/release/production-licenses.ts" "$manifest/THIRD-PARTY-NOTICES.txt"
    cp "$root/LICENSE" "$root/docs/target.example.json" "$manifest/"
    # Keep the digest stable when CI repacks the same files on a fresh runner.
    timestamp=$(git log -1 --format=%ct)
    tar --sort=name --mtime="@$timestamp" --owner=0 --group=0 --numeric-owner \
      --mode='u=rwX,go=rX' -cf - -C "$manifest" \
      commit DEPLOY.md deploy-worker.mjs LICENSE THIRD-PARTY-NOTICES.txt target.example.json \
      -C "$PWD" .node-version "${files[@]}" | gzip -n > "$archive"
    ;;
  unpack)
    archive=$2
    destination=$3
    expected_commit=$4
    check_commit "$archive" "$expected_commit"
    mkdir "$destination"
    tar -xzf "$archive" -C "$destination" --no-same-owner --no-same-permissions commit "${files[@]}"
    ;;
  publish)
    sha=$2
    archive="dist/release-assets/$asset"
    test "$(git rev-parse HEAD)" = "$sha"
    verify "$archive" "$sha"
    check_commit "$archive" "$sha"
    digest=$(sha256sum "$archive")
    pnpm exec semantic-release
    # A retry can have an existing tag and no new semantic release.
    node scripts/release/ensure-release.ts "$sha" "$archive" "sha256:${digest%% *}"
    ;;
  download)
    node scripts/deploy/release-gates.ts validate-tag "$RELEASE_TAG"
    release=$(gh api "repos/$GITHUB_REPOSITORY/releases/tags/$RELEASE_TAG")
    jq -e --arg tag "$RELEASE_TAG" \
      '.tag_name == $tag and .draft == false and .prerelease == false' <<<"$release" >/dev/null
    sha=$(git rev-parse --verify "refs/tags/${RELEASE_TAG}^{commit}")
    if [[ -n "${RELEASE_SHA:-}" && "$sha" != "$RELEASE_SHA" ]]; then
      printf '%s\n' 'Release tag moved after resolution.' >&2
      exit 1
    fi
    directory=$(mktemp -d "$RUNNER_TEMP/release.XXXXXXXX")
    gh release download "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --pattern "$asset" --dir "$directory"
    verify "$directory/$asset" "$sha"
    bash "$0" unpack "$directory/$asset" "$directory/package" "$sha"
    printf 'RELEASE_SHA=%s\nRELEASE_DIR=%s\n' "$sha" "$directory/package" >> "$GITHUB_ENV"
    ;;
  *)
    printf '%s\n' 'Usage: release-bundle.sh pack ARCHIVE | unpack ARCHIVE DESTINATION COMMIT | publish COMMIT | download' >&2
    exit 1
    ;;
esac
