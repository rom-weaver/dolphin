#!/usr/bin/env bash
# Builds the Dolphin libretro core for EmulatorJS 4.2.3 and packages only GameCube formats.
# Writes $OUT_DIR/cores/dolphin-thread-wasm.data and $OUT_DIR/dolphin-sys.zip.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"

[ $# -le 1 ] || { echo "usage: $0 [emscripten-build-dir]" >&2; exit 2; }
build_dir=${1:-$OUT_DIR/build/dolphin/emcc}
case "$build_dir" in /*) ;; *) build_dir=$PWD/$build_dir ;; esac

"$REPO_ROOT/Tools/emscripten/build-libretro.sh" "$build_dir"
archive=$build_dir/dolphin_libretro_emscripten.a
[ -f "$archive" ] || die "archive not found: $archive"

# GameCube formats from Main.cpp valid_extensions (no wbfs/wad: v1 is GameCube only).
# WasmJit adds translated blocks to the function table at run time (ALLOW_TABLE_GROWTH) and imports
# 64-bit load/store helpers into them (WASM_BIGINT makes their i64 signatures match).
CORE_EXTENSIONS=elf,dol,gcm,iso,tgc,ciso,gcz,rvz,wia \
  EXTRA_EMCC_FLAGS="-sALLOW_TABLE_GROWTH=1 -sWASM_BIGINT=1" \
  INITIAL_HEAP=${INITIAL_HEAP:-1073741824} \
  "$TOOLS_DIR/build-core.sh" "$archive" dolphin

# Sys files for EJS_externalFiles: dolphin-emu/Sys/... with no directory entries.
stage=$OUT_DIR/build/dolphin/sys-stage
rm -rf "$stage"
mkdir -p "$stage/dolphin-emu"
cp -r "$REPO_ROOT/Data/Sys" "$stage/dolphin-emu/Sys"
rm -f "$OUT_DIR/dolphin-sys.zip"
if command -v zip >/dev/null; then
  (cd "$stage" && zip -q -r -D "$OUT_DIR/dolphin-sys.zip" dolphin-emu)
else
  (cd "$stage" && python3 -I - "$OUT_DIR/dolphin-sys.zip" <<'PY'
import os, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk('dolphin-emu'):
        for f in sorted(files):
            z.write(os.path.join(root, f))
PY
  )
fi
echo "wrote $OUT_DIR/dolphin-sys.zip"
