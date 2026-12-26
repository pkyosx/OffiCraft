#!/usr/bin/env bash
# bin/publish-console-shell against a stand-in: a throwaway repository named
# like a fork with throwaway keys, a bare origin, and a curl that reads files.
# Nothing leaves the temp dir.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/publish-console-shell-guard.XXXXXX")"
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
git config --global init.defaultBranch main
printf '*.svg\n' > "$TMP/ignored-by-the-user"
git config --global core.excludesFile "$TMP/ignored-by-the-user"

ORIGIN="$TMP/origin/Some-One/MyCraft.git"
REPO="$TMP/repo"
FRAME="$REPO/frontend/frame"
mkdir -p "$ORIGIN" "$REPO/bin/lib" "$FRAME" "$REPO/frontend/public" "$TMP/shims" "$TMP/served" "$TMP/tmp"
git init -q --bare "$ORIGIN"
git init -q "$REPO"
cp "$ROOT/bin/publish-console-shell" "$REPO/bin/"
cp "$ROOT/bin/lib/toolchain.sh" "$ROOT/bin/lib/console-page.sh" "$REPO/bin/lib/"
printf '*.local\n' > "$REPO/.gitignore"
printf 'page' > "$FRAME/index.html"
printf 'script' > "$FRAME/frame.js"
printf 'worker' > "$FRAME/sw.js"
printf '{}' > "$FRAME/manifest.webmanifest"
printf 'test' > "$FRAME/sw.test.ts"
for icon in logo.svg apple-touch-icon.png icon-192.png icon-512.png; do printf '%s' "$icon" > "$REPO/frontend/public/$icon"; done
printf 'the worker of a station' > "$REPO/frontend/public/sw.js"
# write_keys <a JavaScript expression over the public JWKs a, b and p384, and aPrivate>
write_keys() {
  node -e '
    const { generateKeyPairSync } = require("node:crypto");
    const make = (namedCurve) => { const k = generateKeyPairSync("ec", { namedCurve }); return [k.publicKey, k.privateKey].map((x) => x.export({ format: "jwk" })); };
    const [[a, aPrivate], [b], [p384]] = [make("P-256"), make("P-256"), make("P-384")];
    process.stdout.write("self.OC_FRAME_KEYS = " + JSON.stringify(eval(process.argv[1])) + ";\n");
  ' "$1" > "$FRAME/keys.js"
}
write_keys '[a, b]'
git -C "$REPO" remote add origin "$ORIGIN"
git -C "$REPO" add --force .gitignore bin frontend
git -C "$REPO" commit -qm "source"
git -C "$REPO" push -q origin main
SOURCE="$(git -C "$REPO" rev-parse HEAD)"
# What git status does not show: an ignored file, and an edit git was told to
# overlook.
printf 'private' > "$FRAME/notes.local"
printf 'edited' > "$FRAME/sw.js"
git -C "$REPO" update-index --assume-unchanged frontend/frame/sw.js

cat > "$TMP/shims/curl" <<SHIM
#!/usr/bin/env bash
url="\${!#}"
name="\${url#https://some-one.github.io/MyCraft/}"
exec cp "$TMP/served/\${name%%\?*}" "\$4"
SHIM
chmod +x "$TMP/shims/curl"

run() { (cd "$TMP" && PATH="$TMP/shims:$PATH" TMPDIR="$TMP/tmp" bash "$REPO/bin/publish-console-shell" "$@" < /dev/null 2>&1); }
branch() { git -C "$ORIGIN" rev-parse -q --verify refs/heads/gh-pages || echo none; }
published() { git -C "$ORIGIN" ls-tree -r --name-only gh-pages | tr '\n' ' '; }

echo "[publish-console-shell]"
OUT="$(run)"; RC=$?
check "a dry run succeeds" 0 "$RC"
check "a dry run says that nothing was pushed" 1 "$(grep -c '^\[publish-console-shell\] dry run: nothing was pushed$' <<<"$OUT")"
check "a dry run pushes nothing" none "$(branch)"
check "a dry run lists the files of the commit and none that git ignores" "1 0" "$(grep -c ' sw\.js ' <<<"$OUT") $(grep -c '\.local ' <<<"$OUT")"
check "nothing is left in the temp folder" "" "$(ls -A "$TMP/tmp")"

OUT="$(run --push)"; RC=$?
check "--push succeeds" 0 "$RC"
check "the branch holds the frame and what it uses, also what the user's git ignores, and neither its tests nor other files" \
  ".nojekyll apple-touch-icon.png frame.js icon-192.png icon-512.png index.html keys.js logo.svg manifest.webmanifest sw.js " "$(published)"
check "a file edited in the checkout is published as committed" worker "$(git -C "$ORIGIN" show gh-pages:sw.js)"
check "the commit names its source" "Publish the console page of $SOURCE" "$(git -C "$ORIGIN" log -1 --format=%s gh-pages)"
check "the source checkout is untouched" " edited" "$(git -C "$REPO" status --porcelain) $(cat "$FRAME/sw.js")"

FIRST="$(branch)"
OUT="$(run --push)"
check "the same page is not published twice" "$FIRST 1" \
  "$(branch) $(grep -c '^\[publish-console-shell\] gh-pages already holds this page; nothing to publish$' <<<"$OUT")"

# republishes <what> <message> <named>: the same files under a commit with that message
republishes() {
  local forged
  forged="$(git -C "$ORIGIN" commit-tree "$FIRST^{tree}" -p "$FIRST" -m "$2")"
  git -C "$ORIGIN" update-ref refs/heads/gh-pages "$forged"
  OUT="$(run)"; RC=$?
  check "a dry run over $1 says why it would publish, and pushes nothing" "0 1 1 $forged" \
    "$RC $(grep -cF "gh-pages already holds this page, but its newest commit ($forged) names $3, not $SOURCE" <<<"$OUT") $(grep -c 'dry run: nothing was pushed$' <<<"$OUT") $(branch)"
  OUT="$(run --push)"; RC=$?
  check "--push over $1 adds a commit that names the source and has the same files" \
    "0 Publish the console page of $SOURCE $forged $(git -C "$ORIGIN" rev-parse "$FIRST^{tree}")" \
    "$RC $(git -C "$ORIGIN" log -1 --format='%s %P %T' gh-pages)"
}
republishes "a commit that names no source" "Rebuild" "no source"
republishes "a commit whose source does not exist" "Publish the console page of 0123456789012345678901234567890123456789" 0123456789012345678901234567890123456789
git -C "$ORIGIN" update-ref refs/heads/gh-pages "$FIRST"

OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/console/ run --push)"
check "a path below the repository goes in its folder, and what was there before is gone" \
  ".nojekyll console/apple-touch-icon.png console/frame.js console/icon-192.png console/icon-512.png console/index.html console/keys.js console/logo.svg console/manifest.webmanifest console/sw.js " "$(published)"
check "the new commit follows the one before it" "$FIRST" "$(git -C "$ORIGIN" rev-parse gh-pages^)"
for base in / MyCraft/ /MyCraft /MyCraft/../ '/My Craft/' /api/ /api/console/; do
  OUT="$(OC_CONSOLE_SHELL_BASE="$base" run)"; RC=$?
  check "the path $base is refused" "1 FAIL — the page's path must look like /OffiCraft/ and not begin with /api/ (OC_CONSOLE_SHELL_BASE sets it), got $base" "$RC $OUT"
done

serve() { git -C "$REPO" show "HEAD:$1" > "$TMP/served/${1##*/}"; }
for file in frontend/frame/{index.html,frame.js,sw.js,keys.js,manifest.webmanifest} frontend/public/{logo.svg,apple-touch-icon.png,icon-192.png,icon-512.png}; do serve "$file"; done
OUT="$(run --check)"; RC=$?
check "--check accepts a page equal to the commit" "0 1" "$RC $(grep -c "all 9 files at https://some-one.github.io/MyCraft/ equal those of $SOURCE" <<<"$OUT")"
printf 'tampered' > "$TMP/served/keys.js"
OUT="$(run --check)"; RC=$?
check "--check names a file that differs" "1 1" "$RC $(grep -c 'different  keys.js' <<<"$OUT")"
mv "$TMP/served/index.html" "$TMP/served/gone"
OUT="$(run --check)"; RC=$?
check "--check names a file that is missing" "1 1" "$RC $(grep -c 'missing    index.html' <<<"$OUT")"

BEFORE="$(branch)"
git -C "$REPO" checkout -q -b not-merged
git -C "$REPO" commit -q --allow-empty -m "never pushed"
UNPUSHED="$(git -C "$REPO" rev-parse HEAD)"
REFUSED="FAIL — only origin/main ($SOURCE) is published; this checkout is at $UNPUSHED."
# Another path, so that the page differs from the published one.
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "a commit origin never got is not published" "1 $BEFORE $REFUSED" "$RC $(branch) $OUT"
git -C "$REPO" push -q origin not-merged
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "neither is one on another branch of origin" "1 $BEFORE $REFUSED" "$RC $(branch) $OUT"
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run)"; RC=$?
check "a dry run may run there" "0 1" "$RC $(grep -c 'dry run: nothing was pushed' <<<"$OUT")"
mv "$TMP/served/gone" "$TMP/served/index.html"
serve frontend/frame/keys.js
OUT="$(run --check)"; RC=$?
check "so may --check" 0 "$RC"

git -C "$REPO" push -q origin not-merged:main
git -C "$REPO" checkout -q main
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "a main behind origin's is not published" \
  "1 $BEFORE FAIL — only origin/main ($UNPUSHED) is published; this checkout is at $SOURCE." "$RC $(branch) $OUT"
git -C "$REPO" merge -q --ff-only not-merged
git -C "$ORIGIN" update-ref refs/heads/gh-pages "$FIRST"
OUT="$(run --push)"; RC=$?
check "a page with the same files from an older commit of main is published again, naming this one" \
  "0 Publish the console page of $UNPUSHED $FIRST $(git -C "$ORIGIN" rev-parse "$FIRST^{tree}")" \
  "$RC $(git -C "$ORIGIN" log -1 --format='%s %P %T' gh-pages)"
git -C "$ORIGIN" update-ref refs/heads/gh-pages "$BEFORE"
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "once it is up to date, it is" "0 Publish the console page of $UNPUSHED" "$RC $(git -C "$ORIGIN" log -1 --format=%s gh-pages)"

BEFORE="$(branch)"
echo change >> "$REPO/.gitignore"
OUT="$(run --push)"; RC=$?
check "changes that are not committed stop it" "1 $BEFORE" "$RC $(branch)"
git -C "$REPO" checkout -q .gitignore
OUT="$(run --publish)"; RC=$?
check "an unknown option stops it" 2 "$RC"

# refuses_keys <what> <expected message>, with keys.js as it is now
refuses_keys() {
  git -C "$REPO" commit -qam "keys"
  git -C "$REPO" push -q origin main
  for mode in "" --push; do
    OUT="$(run $mode)"; RC=$?
    check "${mode:-a dry run} refuses $1" "1 $BEFORE FAIL — frontend/frame/keys.js $2" "$RC $(branch) $OUT"
  done
}
write_keys '[]'; refuses_keys "an empty key list" "lists no public key"
write_keys '[a]'; refuses_keys "a list without the spare" "must list two different keys, the main one and the spare"
write_keys '[a, a]'; refuses_keys "the same key twice" "must list two different keys, the main one and the spare"
write_keys '[a, p384]'; refuses_keys "a key of another curve" "key 2 is not an ECDSA P-256 key"
write_keys '[a, "key"]'; refuses_keys "an entry that is no key" "key 2 is not an ECDSA P-256 key"
write_keys '[aPrivate, b]'; refuses_keys "a private key" "key 1 is a PRIVATE key: it must be replaced, not only removed"
write_keys '[a, { ...b, use: "enc" }]'; refuses_keys "a key for another use" "key 2 is not for verifying"
printf 'self.OTHER_NAME = [];\n' > "$FRAME/keys.js"; refuses_keys "a list under another name" "lists no public key"
write_keys '[a, { ...b, x: a.x }]'
git -C "$REPO" commit -qam "keys"
OUT="$(run)"; RC=$?
check "a dry run refuses a point that is not on the curve" "1 1" "$RC $(grep -c 'keys.js key 2 cannot be read: ' <<<"$OUT")"

git -C "$REPO" rm -q frontend/public/logo.svg
git -C "$REPO" commit -qm "no logo"
OUT="$(run)"; RC=$?
check "a page whose picture is not in the commit is refused" "1 FAIL — $(git -C "$REPO" rev-parse HEAD) has no frontend/public/logo.svg" "$RC $OUT"

[[ "$FAIL" == 0 ]] || exit 1
echo "publish-console-shell: all checks passed"
