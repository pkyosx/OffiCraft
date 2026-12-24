#!/usr/bin/env bash
# bin/publish-console-shell against a stand-in: a throwaway repository named
# like a fork, a bare origin, an npm that writes a small build, and a curl that
# reads files. Nothing leaves the temp dir.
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
printf '*.wasm\n' > "$TMP/ignored-by-the-user"
git config --global core.excludesFile "$TMP/ignored-by-the-user"

ORIGIN="$TMP/origin/Some-One/MyCraft.git"
REPO="$TMP/repo"
mkdir -p "$ORIGIN" "$REPO/bin/lib" "$REPO/frontend/public" "$REPO/frontend/node_modules/dep" "$TMP/shims" "$TMP/served" "$TMP/tmp"
git init -q --bare "$ORIGIN"
git init -q "$REPO"
cp "$ROOT/bin/publish-console-shell" "$REPO/bin/"
cp "$ROOT/bin/lib/toolchain.sh" "$REPO/bin/lib/"
printf 'node_modules\ndist-console-shell/\n*.local\n' > "$REPO/.gitignore"
printf 'worker' > "$REPO/frontend/public/sw.js"
git -C "$REPO" remote add origin "$ORIGIN"
git -C "$REPO" add .gitignore bin frontend
git -C "$REPO" commit -qm "source"
git -C "$REPO" push -q origin main
SOURCE="$(git -C "$REPO" rev-parse HEAD)"
# What git status does not show: an ignored file, an edited package, and a hook
# that copies ignored files into every new checkout.
printf 'private' > "$REPO/frontend/public/notes.local"
printf 'edited' > "$REPO/frontend/node_modules/dep/index.js"
cat > "$REPO/.git/hooks/post-checkout" <<HOOK
#!/usr/bin/env bash
cp "$REPO/frontend/public/notes.local" frontend/public/from-the-hook.local
HOOK
chmod +x "$REPO/.git/hooks/post-checkout"

cat > "$TMP/shims/npm" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
[[ -z "${NODE_ENV:-}" ]] || { echo "npm $* got NODE_ENV=$NODE_ENV" >&2; exit 1; }
if [[ "$*" == ci ]]; then
  mkdir -p node_modules/dep
  printf 'locked' > node_modules/dep/index.js
  exit 0
fi
[[ "$*" == "run build:console-shell" ]] || { echo "unexpected npm $*" >&2; exit 1; }
out="dist-console-shell/$(printf '%s' "$OC_CONSOLE_SHELL_BASE" | cut -d/ -f3-)"
mkdir -p "$out/channel"
cp public/* "$out/"
cp node_modules/dep/index.js "$out/app.js"
[[ -z "${BUILD_FAILS:-}" ]] || exit 1
printf '%s' "$OC_CONSOLE_SHELL_BASE" > "$out/index.html"
printf 'client' > "$out/channel/occhannel.wasm"
: > dist-console-shell/.nojekyll
SHIM
cat > "$TMP/shims/curl" <<SHIM
#!/usr/bin/env bash
url="\${!#}"
name="\${url#https://some-one.github.io/MyCraft/}"
exec cp "$TMP/served/\${name%%\?*}" "\$4"
SHIM
chmod +x "$TMP/shims/npm" "$TMP/shims/curl"

run() { (cd "$TMP" && PATH="$TMP/shims:$PATH" TMPDIR="$TMP/tmp" bash "$REPO/bin/publish-console-shell" "$@" < /dev/null 2>&1); }
branch() { git -C "$ORIGIN" rev-parse -q --verify refs/heads/gh-pages || echo none; }
published() { git -C "$ORIGIN" ls-tree -r --name-only gh-pages | tr '\n' ' '; }
left_behind() { ls -A "$TMP/tmp"; git -C "$REPO" worktree list --porcelain | grep '^worktree ' | tail -n +2; }

echo "[publish-console-shell]"
OUT="$(run)"; RC=$?
check "a dry run succeeds" 0 "$RC"
check "a dry run says that nothing was pushed" 1 "$(grep -c '^\[publish-console-shell\] dry run: nothing was pushed$' <<<"$OUT")"
check "a dry run pushes nothing" none "$(branch)"
check "a dry run lists the files of the commit and none that git ignores" "1 0" "$(grep -c ' sw\.js ' <<<"$OUT") $(grep -c '\.local ' <<<"$OUT")"
check "the temporary checkout is gone" "" "$(left_behind)"
OUT="$(BUILD_FAILS=1 run)"; RC=$?
check "it is also gone after a build that failed" "1 " "$RC $(left_behind)"

OUT="$(NODE_ENV=development run)"; RC=$?
check "the publisher's NODE_ENV does not reach the build" "0 0" "$RC $(grep -c 'got NODE_ENV' <<<"$OUT")"

OUT="$(run --push)"; RC=$?
check "--push succeeds" 0 "$RC"
check "the branch holds the commit's build: what the build wrote although the user's git ignores it, and no ignored file of the checkout" \
  ".nojekyll app.js channel/occhannel.wasm index.html sw.js " "$(published)"
check "the packages are those npm ci installs" locked "$(git -C "$ORIGIN" show gh-pages:app.js)"
check "the path is the repository's name" "/MyCraft/" "$(git -C "$ORIGIN" show gh-pages:index.html)"
check "the commit names its source" "Publish the console page built from $SOURCE" "$(git -C "$ORIGIN" log -1 --format=%s gh-pages)"
check "the source checkout is untouched" " edited" "$(git -C "$REPO" status --porcelain) $(cat "$REPO/frontend/node_modules/dep/index.js")"

FIRST="$(branch)"
OUT="$(run --push)"
check "the same build is not published twice" "$FIRST" "$(branch)"

OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/console/ run --push)"
check "a path below the repository goes in its folder, and what was there before is gone" \
  ".nojekyll console/app.js console/channel/occhannel.wasm console/index.html console/sw.js " "$(published)"
check "the new commit follows the one before it" "$FIRST" "$(git -C "$ORIGIN" rev-parse gh-pages^)"

mkdir -p "$TMP/served/channel"
printf 'worker' > "$TMP/served/sw.js"
printf 'locked' > "$TMP/served/app.js"
printf '/MyCraft/' > "$TMP/served/index.html"
printf 'client' > "$TMP/served/channel/occhannel.wasm"
OUT="$(run --check)"; RC=$?
check "--check accepts a page equal to the build" "0 1" "$RC $(grep -c 'all 4 files at https://some-one.github.io/MyCraft/ equal this build' <<<"$OUT")"
printf 'tampered' > "$TMP/served/channel/occhannel.wasm"
OUT="$(run --check)"; RC=$?
check "--check names a file that differs" "1 1" "$RC $(grep -c 'different  channel/occhannel.wasm' <<<"$OUT")"
mv "$TMP/served/index.html" "$TMP/served/gone"
OUT="$(run --check)"; RC=$?
check "--check names a file that is missing" "1 1" "$RC $(grep -c 'missing    index.html' <<<"$OUT")"

BEFORE="$(branch)"
git -C "$REPO" checkout -q -b not-merged
git -C "$REPO" commit -q --allow-empty -m "never pushed"
UNPUSHED="$(git -C "$REPO" rev-parse HEAD)"
REFUSED="FAIL — only origin/main ($SOURCE) is published; this checkout is at $UNPUSHED."
# Another path, so that the build differs from the published one.
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "a commit origin never got is not published" "1 $BEFORE $REFUSED" "$RC $(branch) $OUT"
git -C "$REPO" push -q origin not-merged
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "neither is one on another branch of origin" "1 $BEFORE $REFUSED" "$RC $(branch) $OUT"
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run)"; RC=$?
check "a dry run may run there" "0 1" "$RC $(grep -c 'dry run: nothing was pushed' <<<"$OUT")"
mv "$TMP/served/gone" "$TMP/served/index.html"
printf 'client' > "$TMP/served/channel/occhannel.wasm"
OUT="$(run --check)"; RC=$?
check "so may --check" 0 "$RC"

git -C "$REPO" push -q origin not-merged:main
git -C "$REPO" checkout -q main
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "a main behind origin's is not published" \
  "1 $BEFORE FAIL — only origin/main ($UNPUSHED) is published; this checkout is at $SOURCE." "$RC $(branch) $OUT"
git -C "$REPO" merge -q --ff-only not-merged
OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/next/ run --push)"; RC=$?
check "once it is up to date, it is" "0 Publish the console page built from $UNPUSHED" "$RC $(git -C "$ORIGIN" log -1 --format=%s gh-pages)"

BEFORE="$(branch)"
echo change >> "$REPO/.gitignore"
OUT="$(run --push)"; RC=$?
check "changes that are not committed stop it" "1 $BEFORE" "$RC $(branch)"
OUT="$(run --publish)"; RC=$?
check "an unknown option stops it" 2 "$RC"

[[ "$FAIL" == 0 ]] || exit 1
echo "publish-console-shell: all checks passed"
