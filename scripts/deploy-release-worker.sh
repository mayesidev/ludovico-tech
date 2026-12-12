#!/usr/bin/env bash
set -euo pipefail

target=$1
secrets_file=$(realpath -e "$2")
maintenance=$3
shift 3

case "$target" in
  production) mode=prod ;;
  staging|production-family-bonding) mode=$target ;;
  *) printf 'Unknown deployment target: %s\n' "$target" >&2; exit 1 ;;
esac
case "$maintenance" in
  true|false) ;;
  *) printf 'Invalid maintenance mode: %s\n' "$maintenance" >&2; exit 1 ;;
esac

cf="$PWD/node_modules/.bin/cf"
deployment=$(mktemp -d)
trap 'rm -rf -- "$deployment"' EXIT
mkdir "$deployment/.cloudflare"
cp -R .cloudflare/output "$deployment/.cloudflare/output"

# Add deployment values to a private copy so every phase uses the same build.
config="$deployment/.cloudflare/output/v1/workers/default/worker.config.json"
node "$(dirname "$0")/release-gates.ts" deployment-database "$config" "$target" >/dev/null
jq -e --arg worker "ludovico-tech-$target" --arg tag "$RELEASE_TAG" \
  --arg sha "$RELEASE_SHA" --arg maintenance "$maintenance" '
    if .name != $worker then error("Expected Worker " + $worker) else
      .env += {
        APP_VERSION: {type: "text", value: $tag},
        GIT_SHA: {type: "text", value: $sha},
        MAINTENANCE_MODE: {type: "text", value: $maintenance}
      }
    end
  ' "$config" > "$config.tmp"
mv "$config.tmp" "$config"

cd "$deployment"
"$cf" deploy --prebuilt --mode "$mode" --no-provision \
  --secrets-file "$secrets_file" "$@"
