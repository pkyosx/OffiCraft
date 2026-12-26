#!/usr/bin/env bash
# bin/build against a stand-in repository: npm, go and the other build steps
# are shims that record that they ran; the signer is the real one, with a
# throwaway key.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/build-console-guard.XXXXXX")"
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
mkdir -p "$REPO/bin" "$REPO/frontend/scripts" "$REPO/server/ocserverd" "$TMP/shims" "$TMP/embedded"
cp "$ROOT/bin/build" "$ROOT/bin/build-console" "$REPO/bin/"
for script in console-bundle-files console-file-list list-console-files sign-console-bundle; do
  cp "$ROOT/frontend/scripts/$script.mjs" "$REPO/frontend/scripts/"
done
echo '{}' > "$REPO/frontend/package-lock.json"
export SEEN="$TMP/seen" EMBEDDED="$TMP/embedded" STAMPS="$TMP/stamps"

RECORD='#!/usr/bin/env bash
echo "${0##*/}${1:+ $1}" >> "$SEEN"'
for step in build-seedsdist build-docsdist build-bindist; do
  printf '%s\n' "$RECORD" > "$REPO/bin/$step"
done
echo 'echo "members: ${OC_MEMBERS_DIST:-built here}"' >> "$REPO/bin/build-bindist"
printf '%s\n' "$RECORD" 'if [[ "$*" == "run build" ]]; then
  mkdir -p dist/assets
  printf "mock=$VITE_USE_MOCK" > dist/index.html
  printf worker > dist/sw.js
  printf app > dist/assets/app.js
fi' > "$TMP/shims/npm"
# Keeps what the server build would have embedded and been stamped with.
printf '%s\n' "$RECORD" 'echo "$*" > "$STAMPS"
cp -R webdist "$EMBEDDED/$BUILD_NAME"' > "$TMP/shims/go"
chmod +x "$TMP/shims/npm" "$TMP/shims/go"

git -C "$REPO" init -q
git -C "$REPO" add bin frontend
GIT_COMMITTER_DATE="2026-01-02T03:04:05Z" GIT_AUTHOR_DATE="2020-01-01T00:00:00Z" git -C "$REPO" commit -qm source
PUBLIC="$(node "$ROOT/frontend/scripts/new-console-signing-key.mjs" "$TMP/key.pem")" || exit 1

run() { # run <name> <command...> — in the stand-in repository
  : > "$SEEN"
  OUT="$(cd "$REPO" && BUILD_NAME="$1" PATH="$TMP/shims:$PATH" "${@:2}" 2>&1 < /dev/null)"
  RC=$?
}
embedded() { (cd "$EMBEDDED/$1" && find . -type f | LC_ALL=C sort | paste -sd' ' -); }
STEPS="build-seedsdist
build-docsdist
build-bindist
go build"

echo "[build-console]"
run plain bash bin/build
check "a plain build builds the console and then the server" "0 npm ci
npm run
$STEPS" "$RC $(cat "$SEEN")"
check "and embeds it unsigned, talking to the real server" "./.gitkeep ./assets/app.js ./index.html ./sw.js mock=false" \
  "$(embedded plain) $(cat "$EMBEDDED/plain/index.html")"
check "and leaves the console page's address to the server's own" 0 "$(grep -c consolePageURL "$STAMPS")"

# The commands docs/dev/README.md gives a fork, in its order: the console is built
# and listed here, and signed in another checkout that gets the list alone.
CLEAN="$TMP/clean"
git clone -q "$REPO" "$CLEAN"
run - bash bin/build-console
check "bin/build-console builds the console alone" "0 npm ci
npm run" "$RC $(cat "$SEEN")"
run - bash -c 'node frontend/scripts/list-console-files.mjs frontend/dist > console-files'
check "its files are listed" "0 3" "$RC $(wc -w < "$REPO/console-files" | tr -d ' ')"
OUT="$(cd "$CLEAN" && OC_CONSOLE_FILES="$(cat "$REPO/console-files")" node frontend/scripts/sign-console-bundle.mjs \
  "$(git show -s --format=%ct HEAD)" console-bundle.signed < "$TMP/key.pem" 2>&1)"
check "the signer signs the list in a checkout that has no console" "0 [sign-console-bundle] sequence 1767323045, 3 files, 3 needed to start" "$? $OUT"
cp "$CLEAN/console-bundle.signed" "$REPO/frontend/dist/"
run signed env OC_CONSOLE_DIST=frontend/dist OC_CONSOLE_PAGE_URL=https://name.github.io/console/ bash bin/build
check "a build given that console runs no npm" "0 $STEPS" "$RC $(cat "$SEEN")"
check "and stamps the console page's address it is given" "-X main.consolePageURL=https://name.github.io/console/" \
  "$(grep -oE -- '-X main\.consolePageURL=[^ ]+' "$STAMPS")"
mv "$EMBEDDED/signed/.gitkeep" "$TMP/"
check "and embeds exactly the signed files" "3 files, sequence 1767323045, key 1 of 1" \
  "$(OC_FRAME_KEYS_JS="self.OC_FRAME_KEYS = [$PUBLIC];" node "$ROOT/frontend/scripts/verify-console-bundle.mjs" 1767323045 "$EMBEDDED/signed" 2>&1)"

run - env OC_CONSOLE_DIST=frontend/scripts bash bin/build
check "a folder without a console stops the build before anything runs" \
  "1 [build] FATAL: OC_CONSOLE_DIST=frontend/scripts holds no built console" "$RC $(cat "$SEEN")$OUT"

# bin/build-bindist runs with the repository as its folder, not the caller's.
mkdir -p "$REPO/frontend/members"
run - bash -c 'cd frontend && OC_CONSOLE_DIST=dist OC_MEMBERS_DIST=members bash ../bin/build'
check "the member programs somebody names reach bin/build-bindist from any folder" "0 members: $(cd "$REPO" && pwd)/frontend/members" \
  "$RC $(grep '^members: ' <<<"$OUT")"
run - env OC_CONSOLE_DIST=frontend/dist bash bin/build
check "without them it builds them" "0 members: built here" "$RC $(grep '^members: ' <<<"$OUT")"
run - env OC_CONSOLE_DIST=frontend/dist OC_MEMBERS_DIST=nowhere bash bin/build
check "a folder that does not exist stops the build before anything runs" \
  "1 [build] FATAL: OC_MEMBERS_DIST=nowhere is not a folder" "$RC $(cat "$SEEN")$OUT"

[[ "$FAIL" == 0 ]] || exit 1
echo "build-console: all checks passed"
