# Shared settings for the EmulatorJS scripts. Source this file; do not run it.
# Pinned RetroArch commit: see decisions in README.md ("Pinned RetroArch").
TOOLS_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)
REPO_ROOT=$(git -C "$TOOLS_DIR" rev-parse --show-toplevel)

RETROARCH_URL=${RETROARCH_URL:-https://github.com/EmulatorJS/RetroArch.git}
RETROARCH_COMMIT=${RETROARCH_COMMIT:-31ccb892522a7b0e914dc71731f0834c6495a218}
EMSDK_VERSION=${EMSDK_VERSION:-3.1.74}

# Defaults live in paths.mjs (outside the repo); DEPS_DIR / OUT_DIR env overrides win.
DEPS_DIR=$(node "$TOOLS_DIR/paths.mjs" deps)
OUT_DIR=$(node "$TOOLS_DIR/paths.mjs" out)

# Runs a command with the Emscripten SDK (emsdk) version EmulatorJS 4.2.3 cores use.
emsdk_run() {
  mise exec "emsdk@$EMSDK_VERSION" -- "$@"
}

die() {
  echo "error: $*" >&2
  exit 1
}
