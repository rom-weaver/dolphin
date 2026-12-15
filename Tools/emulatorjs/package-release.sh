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
# Read before copying, so a release directory inside the repository does not count as a change.
dirty=$(git -C "$repo" status --porcelain)

mkdir -p "$rel"
for name in dolphin-thread-wasm.data dolphin.json dolphin-sys.zip NOTICE THIRD_PARTY_NOTICES SHA256SUMS; do
  rm -f "$rel/$name"
done
cp "$data" "$rel/dolphin-thread-wasm.data"
cp "$report" "$rel/dolphin.json"
cp "$sys" "$rel/dolphin-sys.zip"
cp "$here/NOTICE" "$rel/NOTICE"
cp "$here/THIRD_PARTY_NOTICES" "$rel/THIRD_PARTY_NOTICES"

(cd "$rel" && sha256sum dolphin-thread-wasm.data dolphin.json dolphin-sys.zip NOTICE THIRD_PARTY_NOTICES >SHA256SUMS)

echo "release assets in $rel:"
cat "$rel/SHA256SUMS"
echo "source commit: $commit"
if [ -n "$dirty" ]; then
  echo "warning: the working tree has uncommitted changes; the binaries may not match $commit" >&2
fi
