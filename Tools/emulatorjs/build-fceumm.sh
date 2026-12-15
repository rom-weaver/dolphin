#!/usr/bin/env bash
# Builds EmulatorJS's fork of the NES core fceumm with the pinned Emscripten SDK (emsdk).
# Packages it as fceumm_local.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"

FCEUMM_URL=${FCEUMM_URL:-https://github.com/EmulatorJS/libretro-fceumm.git}
FCEUMM_COMMIT=${FCEUMM_COMMIT:-e1630de02074801eb96f3bc4ff33f69df9554c69}

mkdir -p "$DEPS_DIR"
[ -d "$DEPS_DIR/fceumm/.git" ] || git clone "$FCEUMM_URL" "$DEPS_DIR/fceumm"
git -C "$DEPS_DIR/fceumm" cat-file -e "$FCEUMM_COMMIT^{commit}" 2>/dev/null ||
  git -C "$DEPS_DIR/fceumm" fetch origin "$FCEUMM_COMMIT"

src=$OUT_DIR/build/fceumm_local/fceumm
if [ ! -e "$src/.git" ]; then
  mkdir -p "$(dirname "$src")"
  git -C "$DEPS_DIR/fceumm" worktree prune
  git -C "$DEPS_DIR/fceumm" worktree add --detach "$src" "$FCEUMM_COMMIT"
fi

rm -f "$src"/*.bc
emsdk_run emmake make -C "$src" -f Makefile.libretro platform=emscripten EMULATORJS_THREADS=1 -j"$(nproc)"
CORE_EXTENSIONS=fds,nes,unif,unf "$TOOLS_DIR/build-core.sh" "$src"/fceumm_libretro_emscripten.bc fceumm_local
