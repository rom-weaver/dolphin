#!/bin/sh
# Collects the flat release assets for the Dolphin EmulatorJS core and writes SHA256SUMS.
# Usage: package-release.sh <out-dir> <release-dir>
#   <out-dir>      the OUT_DIR build-dolphin.sh wrote to
#   <release-dir>  directory that receives the assets (created if missing)
# Offline: it only copies, hashes and runs git rev-parse/status.
set -eu

[ $# -eq 2 ] || { echo "usage: $0 <out-dir> <release-dir>" >&2; exit 2; }
out=$1
rel=$2
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)

missing=0
need() {
  [ -f "$1" ] || { echo "error: missing input: $1" >&2; missing=1; }
}
data=$out/cores/dolphin-thread-wasm.data
report=$out/cores/reports/dolphin.json
sys=$out/dolphin-sys.zip
need "$data"
need "$report"
need "$sys"
need "$here/NOTICE"
need "$here/THIRD_PARTY_NOTICES"
[ "$missing" -eq 0 ] || exit 1

commit=$(git -C "$repo" rev-parse HEAD) || { echo "error: cannot read the source commit" >&2; exit 1; }
# SOURCE names this commit as the corresponding source, so tracked changes would make it wrong.
if [ -n "$(git -C "$repo" status --porcelain --untracked-files=no)" ]; then
  echo "error: tracked files have uncommitted changes; commit them, rebuild, then package" >&2
  exit 1
fi

mkdir -p "$rel"
rel_abs=$(cd "$rel" && pwd)
# The old assets are removed before copying, which would delete an input that lives in the release directory.
for input in "$data" "$report" "$sys" "$here/NOTICE"; do
  if [ "$(cd "$(dirname "$input")" && pwd)" = "$rel_abs" ]; then
    echo "error: the release directory holds an input ($input); choose another directory" >&2
    exit 1
  fi
done

for name in dolphin-thread-wasm.data dolphin.json dolphin-sys.zip NOTICE THIRD_PARTY_NOTICES SOURCE SHA256SUMS; do
  rm -f "$rel/$name"
done
cp "$data" "$rel/dolphin-thread-wasm.data"
cp "$report" "$rel/dolphin.json"
cp "$sys" "$rel/dolphin-sys.zip"
cp "$here/NOTICE" "$rel/NOTICE"
cp "$here/THIRD_PARTY_NOTICES" "$rel/THIRD_PARTY_NOTICES"
printf 'Dolphin source: https://github.com/rom-weaver/dolphin/tree/%s\n' "$commit" >"$rel/SOURCE"
printf 'EmulatorJS/RetroArch source: the commit pinned in Tools/emulatorjs/env.sh at that tree\n' >>"$rel/SOURCE"

(cd "$rel" && sha256sum dolphin-thread-wasm.data dolphin.json dolphin-sys.zip NOTICE THIRD_PARTY_NOTICES SOURCE >SHA256SUMS)

echo "release assets in $rel:"
cat "$rel/SHA256SUMS"
echo "source commit: $commit"
