#!/usr/bin/env bash
# Builds mutool from the pinned MuPDF source tarball into src/bin/<platform>-<arch>/mutool.
# Used by CI (linux, macOS) and local development on unix hosts.
# Windows CI builds via MSBuild instead (see .github/workflows/release.yml).
#
# Usage: build/build-mutool.sh [jobs]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
JOBS="${1:-$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)}"

# Read the pin from checksums.json (single source of truth).
eval "$(node -e '
const c = require("'"$HERE"'/checksums.json");
console.log("MUPDF_VERSION=" + JSON.stringify(c.mupdf.version));
console.log("MUPDF_URL=" + JSON.stringify(c.mupdf.sourceUrl));
console.log("MUPDF_SHA256=" + JSON.stringify(c.mupdf.sha256));
')"

case "$(uname -s)-$(uname -m)" in
	Darwin-x86_64)   PLATKEY="darwin-x64" ;;
	Darwin-arm64)    PLATKEY="darwin-arm64" ;;
	Linux-x86_64)    PLATKEY="linux-x64" ;;
	Linux-aarch64)   PLATKEY="linux-arm64" ;;
	*) echo "unsupported platform: $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac

OUT_DIR="$ROOT/src/bin/$PLATKEY"
mkdir -p "$OUT_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "[fetch] $MUPDF_URL"
curl -sL --fail --retry 3 -o "$WORK/mupdf.tar.gz" "$MUPDF_URL"

echo "[verify] sha256"
if command -v sha256sum >/dev/null; then
	echo "$MUPDF_SHA256  $WORK/mupdf.tar.gz" | sha256sum -c -
else
	echo "$MUPDF_SHA256  $WORK/mupdf.tar.gz" | shasum -a 256 -c -
fi

echo "[unpack]"
tar xzf "$WORK/mupdf.tar.gz" -C "$WORK"
SRC_DIR="$(find "$WORK" -maxdepth 1 -mindepth 1 -type d -name 'mupdf-*' | head -1)"

echo "[build] make tools -j$JOBS (this takes a couple of minutes)"
make -C "$SRC_DIR" tools -j"$JOBS" >/dev/null

cp "$SRC_DIR/build/release/mutool" "$OUT_DIR/mutool"
chmod +x "$OUT_DIR/mutool"
echo "[done] $OUT_DIR/mutool ($("$OUT_DIR/mutool" -v | head -1))"
