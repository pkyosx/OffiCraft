#!/usr/bin/env bash
# bin/build against a stand-in repository: npm, go and the other build steps
# are shims that report whether they were given the console signing key; the
# signer is the real one, with a throwaway key.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/build-signing-guard.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
FAIL=0
check() { # check <what> <expected> <actual>
  if [[ "$2" == "$3" ]]; then
    echo "  ok   — $1"
  else
    printf '  FAIL — %s\n    expected: %s\n    actual:   %s\n' "$1" "$2" "$3"
    FAIL=1
  fi
}

export GIT_CONFIG_GLOBAL="$TMP/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name test
git config --global user.email test@example.com

REPO="$TMP/repo"
mkdir -p "$REPO/bin" "$REPO/frontend/scripts" "$REPO/server/ocserverd" "$TMP/shims"
cp "$ROOT/bin/build" "$REPO/bin/"
cp "$ROOT/frontend/scripts/sign-console-bundle.mjs" "$REPO/frontend/scripts/"
echo '{}' > "$REPO/frontend/package-lock.json"
export SEEN="$TMP/seen" KEY_LINES="$TMP/key-lines" EMBEDDED="$TMP/embedded"

# Reports its name, and whether the key is in its environment (under any name),
# its arguments or its input.
REPORT='#!/usr/bin/env bash
found=no
if env | grep -cFf "$KEY_LINES" >/dev/null || grep -cFf "$KEY_LINES" <<<"$*" >/dev/null ||
  { [[ -p /dev/stdin ]] && grep -cFf "$KEY_LINES" >/dev/null; }; then found=yes; fi
echo "${0##*/} key=$found" >> "$SEEN"'
for step in build-seedsdist build-docsdist build-bindist; do
  printf '%s\n' "$REPORT" > "$REPO/bin/$step"
done
printf '%s\n' "$REPORT" 'if [[ "$*" == "run build" ]]; then
  mkdir -p dist
  printf page > dist/index.html
  printf worker > dist/sw.js
fi' > "$TMP/shims/npm"
# Keeps what the server build would have embedded.
printf '%s\n' "$REPORT" 'cp -R webdist "$EMBEDDED"' > "$TMP/shims/go"
chmod +x "$TMP/shims/npm" "$TMP/shims/go"

git -C "$REPO" init -q
git -C "$REPO" add bin frontend
GIT_COMMITTER_DATE="2026-01-02T03:04:05Z" GIT_AUTHOR_DATE="2020-01-01T00:00:00Z" git -C "$REPO" commit -qm source

PUBLIC="$(node "$ROOT/frontend/scripts/new-console-signing-key.mjs" "$TMP/key.pem")" || exit 1
grep -v -- '-----' "$TMP/key.pem" > "$KEY_LINES"

build() { # build <key>
  : > "$SEEN"
  rm -rf "$EMBEDDED" "$REPO/frontend/dist"
  OUT="$(PATH="$TMP/shims:$PATH" OC_CONSOLE_SIGNING_KEY="$1" bash "$REPO/bin/build" < /dev/null 2>&1)"
  RC=$?
}

echo "[build-signing]"
build "$(cat "$TMP/key.pem")"
check "a build with a key succeeds" 0 "$RC"
check "no step but the signer gets the key" "npm key=no
npm key=no
build-seedsdist key=no
build-docsdist key=no
build-bindist key=no
go key=no" "$(cat "$SEEN")"
check "the key is in no file and no output of the build" "0 0" \
  "$(grep -rlFf "$KEY_LINES" "$REPO" "$EMBEDDED" | grep -c .) $(grep -cFf "$KEY_LINES" <<<"$OUT")"
check "the embedded console is signed by that key, with the commit's time as its sequence" \
  "2 files, sequence 1767323045, key 1 of 1" \
  "$(OC_FRAME_KEYS_JS="self.OC_FRAME_KEYS = [$PUBLIC];" node "$ROOT/frontend/scripts/verify-console-bundle.mjs" 1767323045 \
    < "$EMBEDDED/console-bundle.signed" 2>&1)"

build ""
check "a build without a key succeeds" 0 "$RC"
check "and embeds the same console without a signature" ".gitkeep index.html sw.js" "$(ls -A "$EMBEDDED" | paste -sd' ' -)"

build "not a key"
check "a key that cannot be read stops the build before the server is built" "1 0" "$RC $(grep -c '^go ' "$SEEN")"

[[ "$FAIL" == 0 ]] || exit 1
echo "build-signing: all checks passed"
