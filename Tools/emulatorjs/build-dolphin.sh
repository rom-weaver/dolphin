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
# WasmJit adds translated blocks to the function table at run time, so the link needs
# ALLOW_TABLE_GROWTH. memfs-own-disc.js keeps the disc array in MEMFS instead of copying it;
# idbfs-keep-saves.js keeps saves in IndexedDB when EmulatorJS unmounts them.
# PROXY_TO_PTHREAD=1 moves RetroArch, the GPU loop and WebGL off the page thread;
# proxy-exports.js sends EmulatorJS's calls there. PROXY_TO_PTHREAD=0 builds the old layout.
# The pthread pool must stay above the 12 threads a GameCube game runs at once.
PROXY_TO_PTHREAD=${PROXY_TO_PTHREAD:-1}
extra_flags="-sALLOW_TABLE_GROWTH=1 --pre-js $TOOLS_DIR/memfs-own-disc.js --pre-js $TOOLS_DIR/idbfs-keep-saves.js"
[ "$PROXY_TO_PTHREAD" = 0 ] || extra_flags="$extra_flags --pre-js $TOOLS_DIR/proxy-exports.js"
CORE_EXTENSIONS=elf,dol,gcm,iso,tgc,ciso,gcz,rvz,wia \
  EXTRA_EMCC_FLAGS="$extra_flags" PROXY_TO_PTHREAD="$PROXY_TO_PTHREAD" \
  INITIAL_HEAP=${INITIAL_HEAP:-1073741824} \
  PTHREAD_POOL_SIZE=${PTHREAD_POOL_SIZE:-16} \
  "$TOOLS_DIR/build-core.sh" "$archive" dolphin

# Sys files for EJS_externalFiles: dolphin-emu/Sys/... with no directory entries.
stage=$OUT_DIR/build/dolphin/sys-stage
rm -rf "$stage"
mkdir -p "$stage/dolphin-emu"
# Copy only what a GameCube boot reads, including the on-screen display (OSD) font (OnScreenUI.cpp).
# Themes, flags, title databases and Wii/ stay out. See NOTICE.
sys_dest=$stage/dolphin-emu/Sys
mkdir -p "$sys_dest/Resources"
cp -r "$REPO_ROOT/Data/Sys/GC" "$REPO_ROOT/Data/Sys/GameSettings" "$REPO_ROOT/Data/Sys/Shaders" \
  "$REPO_ROOT/Data/Sys/codehandler.bin" "$sys_dest/"
cp "$REPO_ROOT/Data/Sys/Resources/OSD_Font.ttf" "$REPO_ROOT/Data/Sys/Resources/OSD_Font_VeraMono_Copyright.txt" \
  "$sys_dest/Resources/"
cp "$TOOLS_DIR/NOTICE" "$stage/dolphin-emu/NOTICE"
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
