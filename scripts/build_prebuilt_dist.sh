#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

calc_text_hash() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | awk '{print $1}'
  else
    cksum | awk '{print $1"-"$2}'
  fi
}

compute_frontend_hash() {
  local files
  files=$(
    find index.html vite.config.ts tsconfig.json package.json src public -type f \
      ! -path 'public/assets/aistudio/*' ! -name 'app-config.json' ! -name '*.apk' ! -name '.DS_Store' 2>/dev/null | LC_ALL=C sort
  )
  if [ -z "$files" ]; then
    echo "empty"
    return
  fi
  while IFS= read -r f; do
    [ -f "$f" ] && printf '%s ' "$f" && calc_text_hash < "$f"
  done <<< "$files" | calc_text_hash
}

MODE="${1:-dist}"
FRONTEND_HASH="$(compute_frontend_hash)"

if [ "$MODE" = "--hash-only" ]; then
  printf '%s\n' "$FRONTEND_HASH"
  exit 0
fi

pack_prebuilt_archive() {
  mkdir -p prebuilt
  PREBUILT_TMP="$(mktemp -d)"
  trap 'rm -rf "$PREBUILT_TMP"' RETURN
  mkdir -p "$PREBUILT_TMP/dist"
  cp -a dist/index.html "$PREBUILT_TMP/dist/"
  cp -a dist/assets "$PREBUILT_TMP/dist/"
  [ -f dist/app-config.json ] && cp -a dist/app-config.json "$PREBUILT_TMP/dist/"
  [ -f dist/manifest.json ] && cp -a dist/manifest.json "$PREBUILT_TMP/dist/"
  [ -f dist/manifest.webmanifest ] && cp -a dist/manifest.webmanifest "$PREBUILT_TMP/dist/"
  [ -f dist/sw.js ] && cp -a dist/sw.js "$PREBUILT_TMP/dist/"
  [ -f dist/registerSW.js ] && cp -a dist/registerSW.js "$PREBUILT_TMP/dist/"
  cp -a dist/workbox-*.js "$PREBUILT_TMP/dist/" 2>/dev/null || true
  cp -a dist/pwa-*.png dist/apple-touch-icon.png dist/pwa-icon.svg "$PREBUILT_TMP/dist/" 2>/dev/null || true
  [ -f dist/.frontend-hash ] && cp -a dist/.frontend-hash "$PREBUILT_TMP/dist/"
  [ -f dist/.git-sha ] && cp -a dist/.git-sha "$PREBUILT_TMP/dist/"
  tar -C "$PREBUILT_TMP" -czf prebuilt/dist-core.tar.gz dist
  echo "Updated prebuilt/dist-core.tar.gz ($(du -h prebuilt/dist-core.tar.gz | awk '{print $1}'))"
}

if [ "$MODE" = "--pack-dist" ]; then
  if [ ! -f "dist/index.html" ]; then
    echo "dist/index.html missing; building first..."
    rm -rf dist
    env -u SERVER_URL -u VITE_SERVER_URL -u URL -u APP_URL -u WEBHOOK_URL npx vite build
  fi
  rm -rf dist/assets/aistudio dist/*.apk
  printf '%s' "$FRONTEND_HASH" > dist/.frontend-hash
  if command -v git >/dev/null 2>&1 && git rev-parse HEAD >/dev/null 2>&1; then
    git rev-parse HEAD > dist/.git-sha
  fi
  pack_prebuilt_archive
  exit 0
fi

echo "=== Building clean frontend dist (hash: ${FRONTEND_HASH:0:12}...) ==="
rm -rf dist
env -u SERVER_URL -u VITE_SERVER_URL -u URL -u APP_URL -u WEBHOOK_URL npx vite build
rm -rf dist/assets/aistudio dist/*.apk

printf '%s' "$FRONTEND_HASH" > dist/.frontend-hash
if command -v git >/dev/null 2>&1 && git rev-parse HEAD >/dev/null 2>&1; then
  git rev-parse HEAD > dist/.git-sha
fi

if [ "$MODE" = "--prebuilt" ] || [ "$MODE" = "--all" ]; then
  pack_prebuilt_archive
fi

if [ "$MODE" = "--release-tar" ] || [ "$MODE" = "--all" ]; then
  rm -f dist.tar.gz
  tar -czf dist.tar.gz dist/
  echo "Created dist.tar.gz ($(du -h dist.tar.gz | awk '{print $1}'))"
fi
