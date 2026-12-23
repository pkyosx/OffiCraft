#!/usr/bin/env bash
# Builds the browser's encrypted-channel client (channelwasm/, Go → WebAssembly)
# into public/channel/ so the Vite build ships it at /channel/:
#   occhannel.wasm.gz  pre-compressed; the server answers /channel/occhannel.wasm from it
#   wasm_exec.js       Go's glue for the same toolchain that built the wasm
#   build.js           the build hash; public/sw.js imports it, so a new wasm reinstalls the worker
# OC_CHANNEL_WASM=skip builds the console without it (push still works; a joined
# browser then gets the "channel client did not start" page).
set -euo pipefail
# Build each Go module from its own go.mod, never through the root go.work:
# in workspace mode Go picks dependency versions across all listed modules,
# which can differ from what this module's go.mod names (go.work is for editors).
export GOWORK=off
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$HERE/public/channel"
if [[ "${OC_CHANNEL_WASM:-}" == "skip" ]]; then
  echo "[build-channel-wasm] skipped (OC_CHANNEL_WASM=skip)"
  exit 0
fi
command -v go >/dev/null || { echo "[build-channel-wasm] FATAL: go not found; set OC_CHANNEL_WASM=skip to build without the channel client" >&2; exit 1; }
mkdir -p "$OUT"
(cd "$HERE/channelwasm" && GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o "$OUT/occhannel.wasm" .)
RAW_BYTES="$(wc -c < "$OUT/occhannel.wasm" | tr -d ' ')"
# Only the compressed copy ships: the uncompressed one would add ~10 MB to the server binary.
gzip -9 -n -f "$OUT/occhannel.wasm"
GOROOT_DIR="$(cd "$HERE/channelwasm" && go env GOROOT)"
EXEC_JS="$GOROOT_DIR/lib/wasm/wasm_exec.js"
[[ -f "$EXEC_JS" ]] || EXEC_JS="$GOROOT_DIR/misc/wasm/wasm_exec.js"
# -f: some Go installs ship it read-only, and the copy left by an earlier build is too.
cp -f "$EXEC_JS" "$OUT/wasm_exec.js"
HASH="$(cat "$OUT/occhannel.wasm.gz" "$OUT/wasm_exec.js" | shasum -a 256 | cut -c1-16)"
printf 'self.OC_CHANNEL_BUILD = { hash: "%s", wasm: "/channel/occhannel.wasm?v=%s" };\n' "$HASH" "$HASH" > "$OUT/build.js"
echo "[build-channel-wasm] ${RAW_BYTES} bytes wasm, $(wc -c < "$OUT/occhannel.wasm.gz" | tr -d ' ') bytes gzip, build $HASH"
