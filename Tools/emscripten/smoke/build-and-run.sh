#!/bin/bash
# Links smoke.c against <build-dir>/dolphin_libretro_emscripten.a (-sERROR_ON_UNDEFINED_SYMBOLS=1)
# and runs it under Node on a .dol/.iso.
# Usage: build-and-run.sh <build-dir> <game.dol> [frames] [core-options, e.g. dolphin_cpu_core=5]
set -euo pipefail
EMSDK_VERSION="${EMSDK_VERSION:-3.1.74}"
if [ -z "${EMSDK:-}" ] && ! emcc --version >/dev/null 2>&1; then
  exec mise exec "emsdk@${EMSDK_VERSION}" -- "$0" "$@"
fi
[ $# -ge 2 ] || { echo "usage: $0 <build-dir> <game> [frames]" >&2; exit 2; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$(cd "$HERE/../../.." && pwd)"
BUILD="$(cd "$1" && pwd)"
[ -f "$2" ] || { echo "game not found: $2" >&2; exit 1; }
GAME="$(realpath "$2")"
FRAMES="${3:-300}"
OUTDIR="$BUILD/smoke"
mkdir -p "$OUTDIR/system/dolphin-emu" "$OUTDIR/save"
ln -sfn "$SRC/Data/Sys" "$OUTDIR/system/dolphin-emu/Sys"

rm -f "$OUTDIR/smoke.js" "$OUTDIR/smoke.wasm"
LINK_LOG="$OUTDIR/link.log"
emcc -O2 -pthread -I"$SRC/Externals/libretro-common/include" "$HERE/smoke.c" \
  "$BUILD/dolphin_libretro_emscripten.a" -o "$OUTDIR/smoke.js" \
  -sERROR_ON_UNDEFINED_SYMBOLS=1 -sPTHREAD_POOL_SIZE=32 -sALLOW_MEMORY_GROWTH=1 \
  -sALLOW_TABLE_GROWTH=1 -sWASM_BIGINT=1 -sINITIAL_MEMORY=1GB -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=1MB -sNODERAWFS=1 -sENVIRONMENT=node \
  -sASSERTIONS=${SMOKE_ASSERTIONS:-0} ${SMOKE_LDFLAGS:-} >"$LINK_LOG" 2>&1 \
  || { tail -n 60 "$LINK_LOG" >&2; echo "link failed" >&2; exit 1; }
node "$OUTDIR/smoke.js" "$OUTDIR/system" "$OUTDIR/save" "$GAME" "$FRAMES" "${4:-}"
