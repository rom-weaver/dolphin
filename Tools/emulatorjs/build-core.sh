#!/usr/bin/env bash
# Links a libretro core archive with the pinned RetroArch.
# Packages it as <name>-thread-wasm.data for EmulatorJS 4.2.3.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"

usage() {
  echo "usage: $0 <core-archive.a> <name>" >&2
  echo "env: PTHREAD_POOL_SIZE STACK_SIZE INITIAL_HEAP HAVE_CHD HAVE_AL AUDIO ASYNC PROXY_TO_PTHREAD" >&2
  echo "     CORE_EXTENSIONS (comma list, default empty) CORE_SAVE_EXT (default srm) OUT_DIR DEPS_DIR" >&2
  echo "     EXTRA_EMCC_FLAGS (extra emcc flags, e.g. link settings, for this core only)" >&2
  exit 2
}
[ $# -eq 2 ] || usage
archive=$(realpath -m "$1")
name=$2
[ -f "$archive" ] || die "archive not found: $archive"
case "$name" in
  '' | *[!a-z0-9_]*) die "name must match [a-z0-9_]+: $name" ;;
esac

PTHREAD_POOL_SIZE=${PTHREAD_POOL_SIZE:-32}
STACK_SIZE=${STACK_SIZE:-8388608}
INITIAL_HEAP=${INITIAL_HEAP:-536870912}
HAVE_CHD=${HAVE_CHD:-0}
# HAVE_AL=1 makes the RetroArch Makefile force ASYNC=1 (asyncify), so keep it off.
# Audio comes from rwebaudio, which the patch in patches/ builds under EMULATORJS.
# AUDIO=none disables audio. See AUDIO.md.
HAVE_AL=${HAVE_AL:-0}
AUDIO=${AUDIO:-rwebaudio}
case "$AUDIO" in
  rwebaudio) HAVE_RWEBAUDIO=1 ;;
  none) HAVE_RWEBAUDIO=0 ;;
  *) die "AUDIO must be rwebaudio or none: $AUDIO" ;;
esac
ASYNC=${ASYNC:-0}
# PROXY_TO_PTHREAD=1 runs RetroArch and the core on a worker with the canvas as an OffscreenCanvas,
# so the page thread stays free. The core then needs --pre-js proxy-exports.js.
PROXY_TO_PTHREAD=${PROXY_TO_PTHREAD:-0}
case "$PROXY_TO_PTHREAD" in 0 | 1) ;; *) die "PROXY_TO_PTHREAD must be 0 or 1: $PROXY_TO_PTHREAD" ;; esac
# Read by emcc on every compile and link; "-s" link settings are ignored when compiling.
EXTRA_EMCC_FLAGS=${EXTRA_EMCC_FLAGS:-}
CORE_EXTENSIONS=${CORE_EXTENSIONS:-}
CORE_SAVE_EXT=${CORE_SAVE_EXT:-srm}

mkdir -p "$DEPS_DIR" "$OUT_DIR/cores/reports"
retroarch_repo=$DEPS_DIR/RetroArch
[ -d "$retroarch_repo/.git" ] || git clone --filter=blob:none --no-checkout "$RETROARCH_URL" "$retroarch_repo"
git -C "$retroarch_repo" cat-file -e "$RETROARCH_COMMIT^{commit}" 2>/dev/null ||
  git -C "$retroarch_repo" fetch origin "$RETROARCH_COMMIT"

# One work tree per core name keeps objects between relinks of a new archive.
tree=$OUT_DIR/build/$name/retroarch
if [ ! -e "$tree/.git" ]; then
  mkdir -p "$(dirname "$tree")"
  git -C "$retroarch_repo" worktree prune
  git -C "$retroarch_repo" worktree add --detach "$tree" "$RETROARCH_COMMIT"
fi
[ "$(git -C "$tree" rev-parse HEAD)" = "$RETROARCH_COMMIT" ] ||
  die "$tree is not at $RETROARCH_COMMIT; remove it and rerun"

make_args=(
  -f Makefile.emulatorjs
  HAVE_CHD="$HAVE_CHD" HAVE_THREADS=1 PTHREAD_POOL_SIZE="$PTHREAD_POOL_SIZE"
  ASYNC="$ASYNC" HAVE_AL="$HAVE_AL" HAVE_RWEBAUDIO="$HAVE_RWEBAUDIO" HAVE_OPENGLES3=1
  STACK_SIZE="$STACK_SIZE" INITIAL_HEAP="$INITIAL_HEAP" TARGET="${name}_libretro.js"
)
[ "$PROXY_TO_PTHREAD" = 0 ] || make_args+=(PROXY_TO_PTHREAD=1)

# Apply per file, so a reused tree with an older patch still gets new files.
for patch in "$TOOLS_DIR"/patches/*.patch; do
  for file in $(sed -n 's|^diff --git a/\(.*\) b/.*|\1|p' "$patch"); do
    if git -C "$tree" apply --check --reverse --include="$file" "$patch" 2>/dev/null; then
      continue
    fi
    git -C "$tree" apply --include="$file" "$patch" || die "cannot apply $patch to $file"
  done
done

# The Makefile does not track flag changes, so objects built with other flags are discarded.
stamp=$tree/.make-args
if [ "$(cat "$stamp" 2>/dev/null || true)" != "${make_args[*]}" ]; then
  rm -rf "$tree/obj-emscripten"
fi
echo "${make_args[*]}" >"$stamp"

cp -f "$archive" "$tree/libretro_emscripten.a"
rm -f "$tree/${name}_libretro.js" "$tree/${name}_libretro.wasm"
EMCC_CFLAGS="$EXTRA_EMCC_FLAGS" emsdk_run emmake make -C "$tree" "${make_args[@]}" -j"$(nproc)"
[ -f "$tree/${name}_libretro.wasm" ] || die "link produced no ${name}_libretro.wasm"

pack=$OUT_DIR/build/$name/pack
rm -rf "$pack"
mkdir -p "$pack"
cp "$tree/${name}_libretro.js" "$tree/${name}_libretro.wasm" "$pack/"
cp "$tree/COPYING" "$pack/license.txt"
printf '{\n    "minimumEJSVersion": "4.2.2",\n    "version": "2.0.2"\n}\n' >"$pack/build.json"
extensions_json=$(printf '%s' "$CORE_EXTENSIONS" | awk -F, 'BEGIN{ORS=""} {for(i=1;i<=NF;i++) if($i!="") printf "%s\"%s\"", (n++?",":""), $i}')
printf '{"name":"%s","extensions":[%s],"options":{},"save":"%s","license":"COPYING","repo":""}\n' \
  "$name" "$extensions_json" "$CORE_SAVE_EXT" >"$pack/core.json"

data=$OUT_DIR/cores/${name}-thread-wasm.data
rm -f "$data.tmp"
(cd "$pack" && 7z a -t7z "$data.tmp" core.json license.txt build.json "${name}_libretro.js" "${name}_libretro.wasm" >/dev/null)
mv "$data.tmp" "$data"

start=$(date -u -Is)
printf '{ "core": "%s", "buildStart": "%s", "buildEnd": "%s", "options": { "defaultWebGL2": true, "requireThreads": true } }\n' \
  "$name" "$start" "$(date -u -Is)" >"$OUT_DIR/cores/reports/$name.json"
echo "packaged $data"
