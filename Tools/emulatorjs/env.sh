# Shared settings for the EmulatorJS scripts. Source this file; do not run it.
# Pinned RetroArch commit: see decisions in README.md ("Pinned RetroArch").
TOOLS_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)
REPO_ROOT=$(git -C "$TOOLS_DIR" rev-parse --show-toplevel)

RETROARCH_URL=${RETROARCH_URL:-https://github.com/EmulatorJS/RetroArch.git}
RETROARCH_COMMIT=${RETROARCH_COMMIT:-31ccb892522a7b0e914dc71731f0834c6495a218}
EMSDK_VERSION=${EMSDK_VERSION:-3.1.74}

DEPS_DIR=${DEPS_DIR:-$HOME/.cache/agents/scratch/dolphin-emulatorjs-design/deps}
OUT_DIR=${OUT_DIR:-$REPO_ROOT/.cache/agents/emulatorjs}

# Runs a command with the emsdk version EmulatorJS 4.2.3 cores are built with.
emsdk_run() {
  mise exec "emsdk@$EMSDK_VERSION" -- "$@"
}

die() {
  echo "error: $*" >&2
  exit 1
}
