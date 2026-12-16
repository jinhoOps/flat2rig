#!/usr/bin/env bash
# Cases D (dev server) and E (production build + vite preview), every scenario.
#   tools/perf/run-browser.sh [engineDir]
set -u
cd "$(dirname "$0")/../.."
engine=${1:-"$(cygpath -m "$LOCALAPPDATA")/studio.flat2rig.desktop/engines/langcore-5147056"}
work=$(cygpath -m "$TEMP")/f2r-perf; mkdir -p "$work" artifacts/perf-out
camera=$work/fake.y4m
node tools/perf/fake-camera.mjs "$engine/public/characters/${PERF_CHARACTER:-sori}/avatar.png" "$camera"
(cd "$engine" && node node_modules/vite/bin/vite.js build --config config/vite.config.ts --outDir "$work/dist" --emptyOutDir >/dev/null) || exit 1
for serve in dev prod; do
  prefix=D; [ $serve = prod ] && prefix=E
  for scenario in stage studio studio-track obs-track broadcast; do
    node tools/perf/browser-case.mjs "$prefix-$scenario" "$engine" $serve $scenario --dist "$work/dist" --camera "$camera" >/dev/null
    echo "done $prefix-$scenario"
  done
done
