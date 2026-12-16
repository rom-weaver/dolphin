#!/usr/bin/env bash
# Builds perf-bench.dol with devkitPPC and libogc, for example in the devkitpro/devkitppc container:
#   docker run --rm -v "$PWD:/src" -w /src devkitpro/devkitppc Tools/emulatorjs/perf-bench/build.sh <out-dir>
set -euo pipefail
out=${1:-.}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
: "${DEVKITPRO:?set DEVKITPRO (the devkitpro/devkitppc image sets it)}"
DEVKITPPC=${DEVKITPPC:-$DEVKITPRO/devkitPPC}
mkdir -p "$out"
"$DEVKITPPC/bin/powerpc-eabi-gcc" -O2 -DGEKKO -mogc -mcpu=750 -meabi -mhard-float -Wall \
  -I"$DEVKITPRO/libogc/include" "$here/main.c" \
  -L"$DEVKITPRO/libogc/lib/cube" -logc -lm -o "$out/perf-bench.elf"
"$DEVKITPRO/tools/bin/elf2dol" "$out/perf-bench.elf" "$out/perf-bench.dol"
echo "wrote $out/perf-bench.dol"
