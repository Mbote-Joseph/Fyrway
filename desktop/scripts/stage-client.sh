#!/usr/bin/env bash
# Builds the Angular client (production config) into an isolated output dir and stages it
# at desktop/build-out/client for packaging, so concurrent `ng build --watch` runs writing
# client/dist cannot leave the desktop package empty.
# FYRWAY_SKIP_CLIENT_BUILD=1 reuses client/dist/client/browser instead.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
CLIENT="$HERE/../client"
OUT="$HERE/build-out/client-dist"
if [ "${FYRWAY_SKIP_CLIENT_BUILD:-0}" = "1" ]; then
  SRC="$CLIENT/dist/client/browser"
else
  rm -rf "$OUT"
  (cd "$CLIENT" && npx ng build --configuration production --output-path "$OUT")
  SRC="$OUT/browser"
fi
if [ ! -f "$SRC/index.html" ] || ! ls "$SRC"/main-*.js >/dev/null 2>&1; then
  echo "client build missing or incomplete at $SRC" >&2
  exit 1
fi
rm -rf "$HERE/build-out/client"
cp -R "$SRC" "$HERE/build-out/client"
echo "staged $(find "$HERE/build-out/client" -type f | wc -l | tr -d ' ') client files from $SRC"
