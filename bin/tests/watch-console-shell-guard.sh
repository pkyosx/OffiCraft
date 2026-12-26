#!/usr/bin/env bash
# bin/watch-console-shell against a stand-in: a throwaway repository named like a
# fork, a bare origin, a page published there by the real bin/publish-console-shell,
# a gh that answers from a file, a curl that reads files and a git that can fail. Nothing leaves the
# temp dir.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/watch-console-shell-guard.XXXXXX")"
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

# No user name: the runner that does this every day has none either.
export GIT_CONFIG_GLOBAL="$TMP/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global init.defaultBranch main
git config --global user.useConfigOnly true
as_someone() { GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com "$@"; }

ORIGIN="$TMP/origin/Some-One/MyCraft.git"
REPO="$TMP/repo"
FRAME="$REPO/frontend/frame"
mkdir -p "$ORIGIN" "$REPO/bin/lib" "$FRAME" "$REPO/frontend/public" "$TMP/shims" "$TMP/served" "$TMP/tmp"
git init -q --bare "$ORIGIN"
git init -q "$REPO"
cp "$ROOT/bin/publish-console-shell" "$ROOT/bin/watch-console-shell" "$REPO/bin/"
cp "$ROOT/bin/lib/toolchain.sh" "$ROOT/bin/lib/console-page.sh" "$REPO/bin/lib/"
printf 'page' > "$FRAME/index.html"
printf 'script' > "$FRAME/frame.js"
printf 'worker' > "$FRAME/sw.js"
printf '{}' > "$FRAME/manifest.webmanifest"
for icon in logo.svg apple-touch-icon.png icon-192.png icon-512.png; do printf '%s' "$icon" > "$REPO/frontend/public/$icon"; done
node -e '
  const key = () => require("node:crypto").generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
  process.stdout.write("self.OC_FRAME_KEYS = " + JSON.stringify([key(), key()]) + ";\n");
' > "$FRAME/keys.js"
git -C "$REPO" remote add origin "$ORIGIN"

# commit_main <message>: everything in the checkout, pushed; prints the commit.
commit_main() {
  git -C "$REPO" add bin frontend
  as_someone git -C "$REPO" commit -q --allow-empty -m "$1"
  git -C "$REPO" push -q origin HEAD:main
  git -C "$REPO" rev-parse HEAD
}
publish() { as_someone bash "$REPO/bin/publish-console-shell" --push < /dev/null > "$TMP/publish.log" 2>&1 || { cat "$TMP/publish.log"; exit 1; }; }
# What GitHub Pages does: serve the files of the branch.
deploy() { rm -rf "$TMP/served"; mkdir "$TMP/served"; git -C "$ORIGIN" archive gh-pages | tar -x -C "$TMP/served"; }
page() { git -C "$ORIGIN" rev-parse gh-pages; }
# forge <tree> <message> [parent]: a gh-pages commit not made by the publishing script.
forge() { git -C "$ORIGIN" update-ref refs/heads/gh-pages "$(as_someone git -C "$ORIGIN" commit-tree "$1" ${3:+-p "$3"} -m "$2")"; }

cat > "$TMP/shims/gh" <<SHIM
#!/usr/bin/env bash
if [[ "\$*" != "api --paginate users/Some-One/repos?per_page=100" ]]; then echo "unexpected gh \$*" >&2; exit 9; fi
cat "$TMP/repos.json"
if [[ -s "$TMP/gh-fails" ]]; then sed -i.bak 1d "$TMP/gh-fails"; echo "HTTP 502" >&2; exit 1; fi
SHIM
# Each line of git-fails makes the next call of that git command fail.
cat > "$TMP/shims/git" <<SHIM
#!/usr/bin/env bash
if [[ -s "$TMP/git-fails" && "\$1" == "\$(sed -n 1p "$TMP/git-fails")" ]]; then sed -i.bak 1d "$TMP/git-fails"; echo "connection reset" >&2; exit 128; fi
exec "$(type -P git)" "\$@"
SHIM
cat > "$TMP/shims/curl" <<SHIM
#!/usr/bin/env bash
echo >> "$TMP/curl.log"
if [[ -s "$TMP/curl-fails" ]]; then sed -i.bak 1d "$TMP/curl-fails"; exit 22; fi
url="\${!#}"
name="\${url#https://some-one.github.io/MyCraft/}"
exec cp "$TMP/served/\${name%%\?*}" "\$4"
SHIM
chmod +x "$TMP/shims/gh" "$TMP/shims/curl" "$TMP/shims/git"

OWN='{"full_name":"Some-One/MyCraft","has_pages":true}'
PLAIN='{"full_name":"Some-One/plain","has_pages":false}'
alone() { printf '[%s,%s]' "$PLAIN" "$OWN" > "$TMP/repos.json"; }

# watch: OUT is everything it printed, RC its exit code.
watch() {
  OUT="$(cd "$TMP" && PATH="$TMP/shims:$PATH" TMPDIR="$TMP/tmp" OC_WATCH_RETRY_SECONDS=0 GITHUB_ACTIONS="${ACTIONS:-}" \
    bash "$REPO/bin/watch-console-shell" < /dev/null 2>&1)"
  RC=$?
}
# The messages, without the log of the scripts it calls and the advice that follows.
failures() { grep -oE '^FAIL — [^.:]*' <<<"$OUT"; }
SITES_OK="[watch-console-shell] none of Some-One's other public repositories has a GitHub Pages site (2 repositories read)"
page_ok() { grep -cF "[watch-console-shell] the published page is the one of $1, a commit of main" <<<"$OUT"; }
sites_ok() { grep -cF "$SITES_OK" <<<"$OUT"; }

echo "[watch-console-shell]"
FIRST="$(commit_main first)"
publish
deploy
alone
watch
check "a page alone on its address and from main passes" "0 1 1 " "$RC $(sites_ok) $(page_ok "$FIRST") $(failures)"
check "nothing is left in the temp folder or registered as a worktree" " 1" \
  "$(ls -A "$TMP/tmp") $(git -C "$REPO" worktree list | grep -c .)"

echo "  -- other sites"
printf '[%s,%s]\n[%s,%s]' "$PLAIN" '{"full_name":"Some-One/Blog","has_pages":true}' "$OWN" '{"full_name":"Some-One/some-one.github.io","has_pages":true}' > "$TMP/repos.json"
watch
check "every other site is listed with its address, from every page of the answer, and the page is checked all the same" \
  "1 1 FAIL — Other GitHub Pages sites share the address of the OffiCraft console, so they can read the sign-in the console keeps in the browser
  - https://some-one.github.io/Blog/ (repository Some-One/Blog)
  - https://some-one.github.io/ (repository Some-One/some-one.github.io)" \
  "$RC $(page_ok "$FIRST") $(failures)
$(grep '^  - ' <<<"$OUT")"
ACTIONS=true watch
check "in GitHub Actions the whole message is one error line" 1 \
  "$(grep -c '^::error title=Other GitHub Pages sites::Other .*browser:%0A  - https://some-one.github.io/Blog/ .*%0A  - https://some-one.github.io/ .*%0AFor each one, .* find out who did\.$' <<<"$OUT")"

UNREAD="FAIL — The list of Some-One's repositories could not be read from GitHub, 3 times in a row, so nobody knows whether another GitHub Pages site shares the console's address"
UNCLEAR="FAIL — GitHub's answer about Some-One's repositories could not be understood, so nobody knows whether another GitHub Pages site shares the console's address"
alone
printf '1\n2\n3\n' > "$TMP/gh-fails"
watch
check "a list that broke off is a failure, even when what arrived looks fine" "1 1 $UNREAD" "$RC $(page_ok "$FIRST") $(failures)"
printf '1\n2\n' > "$TMP/gh-fails"
watch
check "a list that could be read on the third try passes" "0 1 1 " "$RC $(sites_ok) $(page_ok "$FIRST") $(failures)"
# refuses_list <what> <answer> <expected failure>
refuses_list() {
  printf '%s' "$2" > "$TMP/repos.json"
  watch
  check "$1 is a failure" "1 1 $3" "$RC $(page_ok "$FIRST") $(failures)"
}
refuses_list "no answer at all" '' "FAIL — GitHub listed 0 repositories of Some-One, but not Some-One/MyCraft with GitHub Pages turned on"
refuses_list "an empty list" '[]' "FAIL — GitHub listed 0 repositories of Some-One, but not Some-One/MyCraft with GitHub Pages turned on"
refuses_list "a list without this repository" "[$PLAIN]" "FAIL — GitHub listed 1 repositories of Some-One, but not Some-One/MyCraft with GitHub Pages turned on"
refuses_list "this repository without a page" "[$PLAIN,{\"full_name\":\"Some-One/MyCraft\",\"has_pages\":false}]" \
  "FAIL — GitHub listed 2 repositories of Some-One, but not Some-One/MyCraft with GitHub Pages turned on"
refuses_list "an error instead of a list" '{"message":"Not Found"}' "$UNCLEAR"
refuses_list "a repository that does not say whether it has a page" "[$OWN,{\"full_name\":\"Some-One/plain\"}]" "$UNCLEAR"
alone

echo "  -- the page"
printf 'a newer script' > "$FRAME/frame.js"
SECOND="$(commit_main "change the frame")"
watch
check "a frame changed on main but not yet published passes" "0 1 1 " "$RC $(sites_ok) $(page_ok "$FIRST") $(failures)"
publish
deploy
watch
check "once published it passes as the page of the newer commit" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"
GOOD="$(page)"

# refuses_page <what> <expected failure>, which must leave the other check alone
refuses_page() {
  watch
  check "$1 is a failure" "1 1 FAIL — $2" "$RC $(sites_ok) $(failures)"
}
printf 'tampered' > "$TMP/served/keys.js"
: > "$TMP/curl.log"
refuses_page "a served file that differs from the branch" "The page that browsers get is not the one on gh-pages (commit $SECOND), or could not be read, 3 times in a row"
check "…after looking three times at each of the nine files" 27 "$(grep -c '' "$TMP/curl.log")"
check "…and the log names the file" 3 "$(grep -c 'different  keys.js' <<<"$OUT")"
deploy
printf 'once\n' > "$TMP/curl-fails"
watch
check "a page that could not be read once passes on the next try" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"

printf 'fetch\nfetch\n' > "$TMP/git-fails"
watch
check "branches that could be read on the third try pass" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"
printf 'ls-remote\nls-remote\n' > "$TMP/git-fails"
watch
check "so does a page that could be made again on the third try" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"

# An extra page beside the right ones, honestly named and served.
BLOB="$(printf 'evil' | git -C "$ORIGIN" hash-object -w --stdin)"
TREE="$( { git -C "$ORIGIN" ls-tree gh-pages; printf '100644 blob %s\tevil.html\n' "$BLOB"; } | git -C "$ORIGIN" mktree)"
forge "$TREE" "Publish the console page of $SECOND" "$GOOD"
deploy
refuses_page "a file added beside the page" "The files on gh-pages are not those of commit $SECOND, which they claim to come from"
check "…and the log names the file" 1 "$(grep -c ' evil\.html ' <<<"$OUT")"

forge "$GOOD^{tree}" "Tidy up" "$GOOD"
deploy
refuses_page "a page whose commit names no source" "The newest commit on gh-pages ($(page)) was not made by bin/publish-console-shell"
publish
watch
check "publishing again puts it right" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"

# A source that is not on main, whose own script would say that all is well.
git -C "$REPO" checkout -q -b not-merged
printf '#!/usr/bin/env bash\ntouch "%s"\necho "gh-pages already holds this page"\n' "$TMP/foreign-script-ran" > "$REPO/bin/publish-console-shell"
as_someone git -C "$REPO" commit -qam "a script of one's own"
FOREIGN="$(git -C "$REPO" rev-parse HEAD)"
git -C "$REPO" push -q origin not-merged
git -C "$REPO" checkout -q main
forge "$GOOD^{tree}" "Publish the console page of $FOREIGN" "$GOOD"
refuses_page "a source that is not on main" "The published page says it was made from commit $FOREIGN, which is not in the history of main"
check "…and nothing of it was run" no "$([[ -e "$TMP/foreign-script-ran" ]] && echo yes || echo no)"
publish
watch
check "publishing again puts it right, with that source still in the history of gh-pages" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"
UNKNOWN=0123456789012345678901234567890123456789
forge "$GOOD^{tree}" "Publish the console page of $UNKNOWN" "$GOOD"
refuses_page "a source that does not exist" "The published page says it was made from commit $UNKNOWN, which is not in the history of main"

forge "$GOOD^^{tree}" "Publish the console page of $FIRST" "$GOOD"
deploy
refuses_page "an older page put back" "The published page was put back to an older version"
forge "$GOOD^^{tree}" "Publish the console page of $FIRST" "$(page)"
refuses_page "an older page put back and followed by another commit" "The published page was put back to an older version"
publish
deploy
watch
check "publishing again puts it right" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"

# The right files, under the name of an older page.
forge "$GOOD^{tree}" "Publish the console page of $FIRST" "$GOOD"
deploy
refuses_page "a page that names an older source than the one before it" "The published page was put back to an older version"
publish
watch
check "publishing again puts it right" "0 1 1 " "$RC $(sites_ok) $(page_ok "$SECOND") $(failures)"

rm "$FRAME/sw.js"
BROKEN="$(commit_main "a frame that cannot be published")"
forge "$GOOD^{tree}" "Publish the console page of $BROKEN" "$GOOD"
refuses_page "a source no page can be made from" "The page of commit $BROKEN could not be made again to compare it with gh-pages"

git -C "$ORIGIN" update-ref -d refs/heads/gh-pages
refuses_page "a missing gh-pages branch" "The branches main and gh-pages of Some-One/MyCraft could not be read, 3 times in a row, so the published console page was not checked"

printf '[]' > "$TMP/repos.json"
watch
check "when both fail, both are reported" "1 2" "$RC $(grep -c '^FAIL — ' <<<"$OUT")"

[[ "$FAIL" == 0 ]] || exit 1
echo "watch-console-shell: all checks passed"
