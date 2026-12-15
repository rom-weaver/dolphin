#!/bin/bash
# Builds the Dolphin libretro core for WebAssembly (Emscripten, pthreads) and merges the
# static libraries into <build-dir>/dolphin_libretro_emscripten.a, skipping the Catch2 and
# gtest/gmock test libraries.
#
# Usage: Tools/emscripten/build-libretro.sh <build-dir>
# Env:   EMSDK_VERSION (default 3.1.74), JOBS (default nproc), BUILD_TYPE (default Release)
# When EMSDK is unset and emcmake does not run, the script re-executes itself under
# `mise exec emsdk@$EMSDK_VERSION`.
set -euo pipefail

EMSDK_VERSION="${EMSDK_VERSION:-3.1.74}"
if [ -z "${EMSDK:-}" ] && ! emcmake --version >/dev/null 2>&1; then
  exec mise exec "emsdk@${EMSDK_VERSION}" -- "$0" "$@"
fi

[ $# -eq 1 ] || { echo "usage: $0 <build-dir>" >&2; exit 2; }
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
mkdir -p "$1"
BUILD="$(cd "$1" && pwd)"
JOBS="${JOBS:-$(nproc)}"
BUILD_TYPE="${BUILD_TYPE:-Release}"
OUT=dolphin_libretro_emscripten.a

# Reusable as a cores.json `"builder": "cmake"` cmake_args list (platform switches live in the
# top-level CMakeLists.txt under if(EMSCRIPTEN)).
CMAKE_ARGS=(
  "-DCMAKE_BUILD_TYPE=${BUILD_TYPE}"
  "-DCMAKE_C_FLAGS=-pthread -msimd128"
  "-DCMAKE_CXX_FLAGS=-pthread -msimd128"
  "-DLIBRETRO=ON"
  "-DENABLE_GENERIC=ON"
  "-DENABLE_HEADLESS=ON"
  "-DENABLE_QT=OFF"
  "-DENABLE_TESTS=OFF"
  "-DENABLE_VULKAN=OFF"
  "-DENABLE_CUBEB=OFF"
  "-DUSE_MGBA=OFF"
  "-DUSE_UPNP=OFF"
  "-DUSE_RETRO_ACHIEVEMENTS=OFF"
  "-DENABLE_LLVM=OFF"
  "-DENABLE_SDL=OFF"
  "-DUSE_SYSTEM_LIBS=OFF"
)
echo "cmake args (cores.json cmake_args):"
printf '  "%s"\n' "${CMAKE_ARGS[@]}"

cd "$BUILD"
emcmake cmake -G Ninja "$SRC" "${CMAKE_ARGS[@]}"
cmake --build . -j "$JOBS"

excludes=" libCatch2.a libCatch2Main.a libCatch2WithMain.a libgtest.a libgtest_main.a libgmock.a libgmock_main.a "
{
  echo "create $OUT"
  find . -name '*.a' -not -path './CMakeFiles/*' -not -name "$OUT" | sort | while read -r a; do
    case "$excludes" in *" ${a##*/} "*) continue ;; esac
    echo "addlib ${a#./}"
  done
  echo "save"
  echo "end"
} > merge.mri
rm -f "$OUT"
emar -M < merge.mri
ls -l "$BUILD/$OUT"
