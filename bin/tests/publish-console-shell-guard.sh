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
mkdir -p "$ORIGIN" "$REPO/bin/lib" "$REPO/frontend/node_modules" "$TMP/shims" "$TMP/served"
git init -q --bare "$ORIGIN"
git init -q "$REPO"
cp "$ROOT/bin/publish-console-shell" "$REPO/bin/"
cp "$ROOT/bin/lib/toolchain.sh" "$REPO/bin/lib/"
printf 'node_modules\ndist-console-shell/\n' > "$REPO/.gitignore"
git -C "$REPO" remote add origin "$ORIGIN"
git -C "$REPO" add .gitignore bin
git -C "$REPO" commit -qm "source"
SOURCE="$(git -C "$REPO" rev-parse HEAD)"

cat > "$TMP/shims/npm" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == "run build:console-shell" ]] || { echo "unexpected npm $*" >&2; exit 1; }
out="dist-console-shell/$(printf '%s' "$OC_CONSOLE_SHELL_BASE" | cut -d/ -f3-)"
mkdir -p "$out/channel"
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

run() { (cd "$TMP" && PATH="$TMP/shims:$PATH" bash "$REPO/bin/publish-console-shell" "$@" < /dev/null 2>&1); }
branch() { git -C "$ORIGIN" rev-parse -q --verify refs/heads/gh-pages || echo none; }
published() { git -C "$ORIGIN" ls-tree -r --name-only gh-pages | tr '\n' ' '; }

echo "[publish-console-shell]"
OUT="$(run)"; RC=$?
check "a dry run succeeds" 0 "$RC"
check "a dry run says that nothing was pushed" 1 "$(grep -c '^\[publish-console-shell\] dry run: nothing was pushed$' <<<"$OUT")"
check "a dry run pushes nothing" none "$(branch)"

OUT="$(run --push)"; RC=$?
check "--push succeeds" 0 "$RC"
check "the branch holds the build, files the user's git ignores included" ".nojekyll channel/occhannel.wasm index.html " "$(published)"
check "the path is the repository's name" "/MyCraft/" "$(git -C "$ORIGIN" show gh-pages:index.html)"
check "the commit names its source" "Publish the console page built from $SOURCE" "$(git -C "$ORIGIN" log -1 --format=%s gh-pages)"
check "the source checkout is untouched" "" "$(git -C "$REPO" status --porcelain)"

FIRST="$(branch)"
OUT="$(run --push)"
check "the same build is not published twice" "$FIRST" "$(branch)"

OUT="$(OC_CONSOLE_SHELL_BASE=/MyCraft/console/ run --push)"
check "a path below the repository goes in its folder, and what was there before is gone" \
  ".nojekyll console/channel/occhannel.wasm console/index.html " "$(published)"
check "the new commit follows the one before it" "$FIRST" "$(git -C "$ORIGIN" rev-parse gh-pages^)"

mkdir -p "$TMP/served/channel"
printf '/MyCraft/' > "$TMP/served/index.html"
printf 'client' > "$TMP/served/channel/occhannel.wasm"
OUT="$(run --check)"; RC=$?
check "--check accepts a page equal to the build" "0 1" "$RC $(grep -c 'all 2 files at https://some-one.github.io/MyCraft/ equal this build' <<<"$OUT")"
printf 'tampered' > "$TMP/served/channel/occhannel.wasm"
OUT="$(run --check)"; RC=$?
check "--check names a file that differs" "1 1" "$RC $(grep -c 'different  channel/occhannel.wasm' <<<"$OUT")"
mv "$TMP/served/index.html" "$TMP/served/gone"
OUT="$(run --check)"; RC=$?
check "--check names a file that is missing" "1 1" "$RC $(grep -c 'missing    index.html' <<<"$OUT")"

BEFORE="$(branch)"
echo change >> "$REPO/.gitignore"
OUT="$(run --push)"; RC=$?
check "changes that are not committed stop it" "1 $BEFORE" "$RC $(branch)"
OUT="$(run --publish)"; RC=$?
check "an unknown option stops it" 2 "$RC"

[[ "$FAIL" == 0 ]] || exit 1
echo "publish-console-shell: all checks passed"
