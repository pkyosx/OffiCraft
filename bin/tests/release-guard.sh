#!/usr/bin/env bash
# bin/tests/release-guard.sh — HERMETIC unit tests for bin/release (T-588c;
# the pre-build CI gate, section G, added by T-b65e).
#
# WHAT IS ACTUALLY UNDER TEST
# ---------------------------
# `bin/release publish` exists because the old form built an artifact and then
# PRINTED a `gh release create` line for a human to paste, so every interesting
# failure lived downstream of anything that could observe it: a half-uploaded
# asset set, a release pinned to the wrong commit, a draft nobody can consume, a
# station that never moved onto the new build. The fix is that publish READS BACK
# what GitHub stored and what the station reports, and FAILS NAMING THE ITEM.
#
# That promise is only worth what its failure paths are worth, and a failure path
# nobody exercises is indistinguishable from a missing one. Every assertion below
# is therefore aimed at a NEGATIVE: given a stored release that violates exactly
# one requirement, does the command exit non-zero AND name that requirement? If
# any single check in verify_stored_release / verify_artifacts / settle_station is
# deleted, a case here goes red — that is the whole design.
#
# WHY IT BINDS TO THE REAL FUNCTIONS
# ----------------------------------
# The obvious way to test read-back rules is to re-state them in the test. Then
# the test passes forever while the real rules rot, which is the exact class of
# bug this ticket is about. So this file `source`s bin/release (its dispatch is
# guarded on "am I being executed") and calls verify_stored_release,
# verify_artifacts and settle_station DIRECTLY. There is no second copy of the
# rules anywhere in here.
#
# HERMETICITY — nothing real is touched
# -------------------------------------
#   * `gh` is a PATH shim. It NEVER reaches the network. `gh release create` is
#     the irreversible point of the whole system, so the shim records the call to
#     a tripwire and creates nothing; the dry-run cases assert that tripwire is
#     EMPTY, which is the only way to prove --dry-run cannot publish.
#   * `curl` is a PATH shim serving a canned /api/version + /api/health AND the
#     canned GitHub Actions run + jobs payloads the CI gate reads, so neither a
#     station — least of all a live one — nor api.github.com is contacted. The
#     gate needs no knob in bin/release to be driven: it is pure HTTP, and the
#     shim is the whole seam.
#   * The end-to-end cases run against a THROWAWAY git repo in mktemp that
#     carries its own bin/build (and a bin/ci.sh that exists only as a tripwire —
#     publish must never start it). bin/release cuts its staging worktree from
#     OC_RELEASE_SRC and runs the build from INSIDE it, so this exercises the real
#     CI gate + staging + packaging + verify + upload + read-back + settle arc
#     without this repo, this worktree, or any npm/go build of the actual
#     product being involved.
#   * Artifacts land in a mktemp OC_RELEASE_OUT, never dist/release/.
#
# `go` IS required (a real Mach-O arm64 binary with real linker flags is the only
# thing that can exercise the version-stamp check, which reads `go version -m`).
# It is resolved by absolute path the same way bin/ci.sh does it, because the
# launchd autodeploy job runs with a minimal PATH. `node` is required too: the
# fixture's console, programs and release are signed and checked by the real
# scripts, with throwaway keys.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RELEASE="$HERE/../release"
[[ -f "$RELEASE" ]] || { echo "FATAL: script not found at $RELEASE" >&2; exit 2; }

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ok   — %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL — %s\n' "$1"; }
check(){ # check DESC EXPECTED ACTUAL
  if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (want '$2' got '$3')"; fi
}
# named_failure DESC WANT_ITEM RC OUT — the shape EVERY verification failure must
# have. Two halves, deliberately inseparable: a non-zero exit (6, the verify
# code) AND a line naming the item. A non-zero exit with no item name is the old
# world, where the operator knew something broke and not what.
named_failure() {
  local desc="$1" item="$2" rc="$3" out="$4"
  if [[ "$rc" == "0" ]]; then
    bad "$desc — exited 0; the violation was ACCEPTED (out: $(printf '%s' "$out" | tr '\n' '|'))"
    return
  fi
  if [[ "$rc" != "6" ]]; then
    bad "$desc — exited $rc, expected the verify code 6 (out: $(printf '%s' "$out" | tr '\n' '|'))"
    return
  fi
  case "$out" in
    *"VERIFY-FAILED [$item]"*) ok "$desc — exit 6, named [$item]" ;;
    *) bad "$desc — exit 6 but did NOT name [$item] (out: $(printf '%s' "$out" | tr '\n' '|'))" ;;
  esac
}

GO="$(command -v go 2>/dev/null || true)"
if [[ -z "$GO" ]]; then
  for cand in /opt/homebrew/bin/go /usr/local/go/bin/go /usr/local/bin/go; do
    [[ -x "$cand" ]] && { GO="$cand"; break; }
  done
fi
[[ -n "$GO" && -x "$GO" ]] || { echo "FATAL: go not found — release-guard needs it to build a real Mach-O fixture" >&2; exit 2; }

command -v node >/dev/null || { echo "FATAL: node not found — release-guard needs it to sign and check the fixture's console" >&2; exit 2; }

WORK="$(mktemp -d -t oc-release-guard.XXXXXX)"
SHIMDIR="$WORK/shim"; mkdir -p "$SHIMDIR"
GHWIRE="$WORK/.gh-wire"        # every gh invocation, one per line
: > "$GHWIRE"

cleanup() { rm -rf "$WORK" 2>/dev/null || true; }
trap cleanup EXIT

# ── PATH shims ───────────────────────────────────────────────────────────────
# gh: `release view` prints $GH_VIEW_JSON (or fails when GH_VIEW_RC is set);
# `api .../releases/latest` prints $GH_LATEST_JSON (default empty == "no
# release is latest", the same shape a real 404 from that endpoint leaves
# after bin/release's own `|| true`); `release create` / `release edit` only
# ever record themselves.
cat > "$SHIMDIR/gh" <<'SH'
#!/usr/bin/env bash
echo "gh $*" >> "$GH_WIRE"
if [[ "${1:-}" == "release" && "${2:-}" == "view" ]]; then
  # stdout is emitted FIRST and the exit code applied AFTER, so a case can set
  # GH_VIEW_RC!=0 together with a non-empty GH_VIEW_JSON. That combination is not
  # a claim about how real gh behaves — it is the only way to reach the rc!=0 rule
  # on its own, because with an empty payload the very next rule ("returned
  # nothing") would have caught it anyway. See S1b.
  printf '%s' "${GH_VIEW_JSON:-}"
  [[ "${GH_VIEW_RC:-0}" == "0" ]] || { echo "release not found" >&2; exit "${GH_VIEW_RC}"; }
  exit 0
fi
if [[ "${1:-}" == "api" ]]; then
  case "${2:-}" in
    */releases/latest)
      # GH_LATEST_FLIP_AFTER lets a retry case answer WRONG for its first N
      # calls then flip to GH_LATEST_JSON_AFTER — the shape of GitHub's own
      # eventual-consistency window on /releases/latest right after a
      # `gh release edit --latest=true`.
      n="$(grep -c 'api repos/.*/releases/latest' "$GH_WIRE" || true)"
      if [[ -n "${GH_LATEST_FLIP_AFTER:-}" && "$n" -gt "${GH_LATEST_FLIP_AFTER}" ]]; then
        printf '%s' "${GH_LATEST_JSON_AFTER:-}"
      else
        printf '%s' "${GH_LATEST_JSON:-}"
      fi
      exit "${GH_LATEST_RC:-0}" ;;
  esac
fi
if [[ "${1:-}" == "release" && ( "${2:-}" == "create" || "${2:-}" == "edit" ) ]]; then
  [[ -z "${ORDER_WIRE:-}" ]] || echo "upload" >> "$ORDER_WIRE"
  exit "${GH_WRITE_RC:-0}"
fi
echo "unexpected gh invocation: $*" >&2
exit 99
SH
# curl: serves the canned station AND the canned GitHub Actions API. Only the
# URLs bin/release actually fetches exist; anything else 404s, so a new
# unreviewed network call cannot silently pass.
#
# The two Actions routes are what the CI gate reads since it stopped re-running
# CI itself (T-7e6c): the RUN gives head_sha (the binding to --target) and the
# JOBS list gives each required job's conclusion. Both record themselves on
# ORDER_WIRE, which is what pins that the verdict is read BEFORE the build —
# presence alone would be satisfied by a gate that reads it afterwards and
# ignores the answer.
#
# ⚠️ The jobs route is matched FIRST: `/actions/runs/<id>/jobs` also matches the
# run pattern, and a case falls to the first match.
cat > "$SHIMDIR/curl" <<'SH'
#!/usr/bin/env bash
url="${!#}"
# Did this request PRESENT an Authorization header? Both shapes are recognised —
# a plain -H argument and a `--config` file carrying `header = "Authorization: …"`
# — so the assertion is about the REQUEST, not about which plumbing bin/release
# happens to use to build it. The token VALUE is never recorded; only yes/no.
auth=no; prev=""
for a in "$@"; do
  case "$a" in Authorization:*|*" Authorization:"*) auth=yes ;; esac
  if [[ "$prev" == "--config" || "$prev" == "-K" ]]; then
    if [[ "$a" == "-" ]]; then
      # curl reads the config from STDIN — the shape that keeps a credential out
      # of both argv and the filesystem. Consume it here so the shim sees what
      # the real curl would have seen.
      grep -qiE '^[[:space:]]*header[[:space:]]*=.*Authorization:' && auth=yes
    elif [[ -f "$a" ]]; then
      grep -qiE '^[[:space:]]*header[[:space:]]*=.*Authorization:' "$a" && auth=yes
    fi
  fi
  prev="$a"
done
case "$url" in
  */actions/runs/*/jobs*)
    [[ -z "${API_WIRE:-}" ]]   || echo "auth=$auth $url" >> "$API_WIRE"
    [[ -z "${ORDER_WIRE:-}" ]] || echo "ci-verdict-jobs" >> "$ORDER_WIRE"
    # GH_JOBS_JSON_SEQ: a file of one payload per line, served in order; the
    # last line keeps being served once it is the only one left.
    if [[ -n "${GH_JOBS_JSON_SEQ:-}" ]]; then
      head -n 1 "$GH_JOBS_JSON_SEQ"
      if [[ "$(wc -l < "$GH_JOBS_JSON_SEQ")" -gt 1 ]]; then
        tail -n +2 "$GH_JOBS_JSON_SEQ" > "$GH_JOBS_JSON_SEQ.rest" && mv "$GH_JOBS_JSON_SEQ.rest" "$GH_JOBS_JSON_SEQ"
      fi
      exit "${GH_JOBS_RC:-0}"
    fi
    printf '%s' "${GH_JOBS_JSON:-}"; exit "${GH_JOBS_RC:-0}" ;;
  */actions/runs/*)
    [[ -z "${API_WIRE:-}" ]]   || echo "auth=$auth $url" >> "$API_WIRE"
    [[ -z "${ORDER_WIRE:-}" ]] || echo "ci-verdict-run" >> "$ORDER_WIRE"
    printf '%s' "${GH_RUN_JSON:-}"; exit "${GH_RUN_RC:-0}" ;;
  */api/version) printf '%s' "${STATION_VERSION_JSON:-}"; exit "${STATION_VERSION_RC:-0}" ;;
  */api/health)  printf 'ok';                             exit "${STATION_HEALTH_RC:-0}" ;;
esac
exit 22
SH
chmod +x "$SHIMDIR/gh" "$SHIMDIR/curl"

export GH_WIRE="$GHWIRE"

# release_fn — run ONE function out of the real bin/release, in a subshell so the
# script's `set -e` and its fail_item `exit 6` land on the case and not on this
# harness. OUT captures stdout+stderr together on purpose: the read-back prints
# its machine-readable answer on stdout and its complaints on stderr, and a case
# that only looked at one of them could not tell "named the item" from "said
# nothing".
release_fn() { # release_fn <fn> [args...]
  OUT="$(PATH="$SHIMDIR:$PATH" bash -c '
    set -uo pipefail
    source "$1" || exit $?
    fn="$2"; shift 2
    "$fn" "$@"
  ' _ "$RELEASE" "$@" 2>&1)"
  RC=$?
}
# release_cli — run bin/release as a real command, shims on PATH.
release_cli() {
  OUT="$(PATH="$SHIMDIR:$PATH" bash "$RELEASE" "$@" 2>&1)"
  RC=$?
}

# stored_json — the payload the gh shim will hand back. Defaults describe a
# CORRECT prerelease; each case overrides exactly ONE field, so a red case points
# at one rule rather than at "something in here is wrong".
#
# THE FIXTURE IS MEASURED AGAINST REAL GITHUB, NOT INVENTED (2026-07-26). A shim
# that returns a made-up shape tests the code against the test author's guess, and
# stays green forever while the real payload differs — which is exactly how the
# `file -b` arch check shipped broken (it matched an ordering `file` never emits).
# So this fixture mirrors an actual `gh release view --json
# assets,isDraft,isPrerelease,targetCommitish` run on pkyosx/OffiCraft v0.5.38:
#
#   isDraft False | isPrerelease True | targetCommitish fb89a69aad8c
#   {'name': 'checksums.txt',                          'state': 'uploaded', 'size': 181}
#   {'name': 'install.sh',                             'state': 'uploaded', 'size': 70730}
#   {'name': 'officraft-v0.5.38-darwin-arm64.tar.gz',  'state': 'uploaded', 'size': 16842394}
#
# Confirmed by that run: the asset sub-fields name/state/size exist, `state` is the
# literal string "uploaded", and `size` is a non-zero integer — i.e. the three
# things verify_stored_release actually keys off. Re-measure before changing the
# shape here; do not "tidy" it to match what the code expects.
export TAG="v9.9.9-guard"
SHA="0123456789abcdef0123456789abcdef01234567"
TARBALL="officraft-$TAG-darwin-arm64.tar.gz"
TARBALL_LINUX_AMD64="officraft-$TAG-linux-amd64.tar.gz"
TARBALL_LINUX_ARM64="officraft-$TAG-linux-arm64.tar.gz"
# The two linux tarballs and the signed list, ready to splice into a hand-written
# asset array.
REST_ASSETS='{"name":"'"$TARBALL_LINUX_AMD64"'","state":"uploaded","size":4096},
  {"name":"'"$TARBALL_LINUX_ARM64"'","state":"uploaded","size":4096},
  {"name":"release.signed","state":"uploaded","size":512},'
stored_json() { # stored_json [key=value ...]  (values are raw JSON)
  python3 - "$@" <<PY
import json, sys
rel = {
  "tagName": "$TAG", "isDraft": False, "isPrerelease": True,
  "targetCommitish": "$SHA",
  "assets": [
    {"name": "$TARBALL", "state": "uploaded", "size": 4096},
    {"name": "$TARBALL_LINUX_AMD64", "state": "uploaded", "size": 4096},
    {"name": "$TARBALL_LINUX_ARM64", "state": "uploaded", "size": 4096},
    {"name": "install.sh",   "state": "uploaded", "size": 2048},
    {"name": "checksums.txt","state": "uploaded", "size": 128},
    {"name": "release.signed","state": "uploaded", "size": 512},
  ],
}
for arg in sys.argv[1:]:
    k, _, v = arg.partition("=")
    rel[k] = json.loads(v)
print(json.dumps(rel))
PY
}
# asset_list — same helper for the asset array alone.
assets_json() { python3 -c 'import json,sys; print(json.dumps(json.loads(sys.argv[1])))' "$1"; }

echo "bin/release hermetic tests (no network, no gh, no station, no product build)"

# ═══════════════════════════════════════════════════════════════════════════
# S — READ-BACK: verify_stored_release. One case per DoD item.
# ═══════════════════════════════════════════════════════════════════════════
echo "── S: read-back of what GitHub stored"

export GH_VIEW_RC=0
export GH_VIEW_JSON="$(stored_json)"
release_fn verify_stored_release "$TAG" "$SHA" prerelease
check "S0 a correct prerelease reads back clean" "0" "$RC"
# The function's CONTRACT is its stdout: line 1 = targetCommitish, line 2 =
# isLatest, lines 3+ = the asset fingerprint. promote compares two of these
# (target, fingerprint) to detect a re-upload, so a silent change to this
# shape would break drift detection while every other assertion stayed green.
check "S0 line 1 of the contract is the targetCommitish" "$SHA" "$(printf '%s\n' "$OUT" | grep -v '^\[release\]' | sed -n '1p')"
check "S0 line 2 of the contract is isLatest (no GH_LATEST_JSON stubbed -> False)" "False" \
  "$(printf '%s\n' "$OUT" | grep -v '^\[release\]' | sed -n '2p')"
check "S0 the fingerprint is name<TAB>size for all 6 assets, sorted" \
  "checksums.txt	128
install.sh	2048
$TARBALL	4096
$TARBALL_LINUX_AMD64	4096
$TARBALL_LINUX_ARM64	4096
release.signed	512" \
  "$(printf '%s\n' "$OUT" | grep -v '^\[release\]' | sed -n '3,$p')"

# S0-latest: --latest read-back is an ENFORCED, not merely informational, check
# when a caller asks for one (this is the ticket: promote must not just flip
# --latest and trust it landed). WANT_LATEST="" (S0 above) does not enforce;
# these do.
GH_LATEST_JSON="" release_fn verify_stored_release "$TAG" "$SHA" prerelease false
check "S0a WANT_LATEST=false matches an unstubbed (not-latest) release" "0" "$RC"

GH_LATEST_JSON="" release_fn verify_stored_release "$TAG" "$SHA" prerelease true
named_failure "S0b WANT_LATEST=true but GitHub's /releases/latest is NOT this tag" release-latest "$RC" "$OUT"
case "$OUT" in
  *"gh release edit $TAG --repo"*"--latest=true"*) ok "S0b …names an executable next step (gh release edit ... --latest=true)" ;;
  *) bad "S0b …names an executable next step (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;;
esac

GH_LATEST_JSON="{\"tag_name\":\"$TAG\"}" release_fn verify_stored_release "$TAG" "$SHA" prerelease true
check "S0c WANT_LATEST=true matches when /releases/latest IS this tag" "0" "$RC"

GH_LATEST_JSON="{\"tag_name\":\"$TAG\"}" release_fn verify_stored_release "$TAG" "$SHA" prerelease false
named_failure "S0d WANT_LATEST=false but GitHub's /releases/latest IS this tag" release-latest "$RC" "$OUT"

# S0e/S0f — THE RETRY ITSELF (owner-requested 2026-08-28): the isLatest
# read-back reuses settle_station's poll-retry shape rather than a single
# call, because GitHub does not promise /releases/latest reflects a
# `--latest=true` flip the instant `gh release edit` returns. GH_WIRE is
# cleared first so the `gh api .../releases/latest` count in it is exactly
# this case's own attempts, not a running total from earlier S-cases.
: > "$GHWIRE"
GH_LATEST_JSON="{\"tag_name\":\"v0.0.1-not-us\"}" \
  GH_LATEST_JSON_AFTER="{\"tag_name\":\"$TAG\"}" GH_LATEST_FLIP_AFTER=1 \
  OC_RELEASE_LATEST_TRIES=3 OC_RELEASE_LATEST_SLEEP=0 \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease true
check "S0e first read WRONG, second CORRECT -> retry makes it succeed" "0" "$RC"
check "S0e …and it actually retried (2 gh api .../releases/latest calls, not 1)" "2"   "$(grep -c 'api repos/.*/releases/latest' "$GHWIRE" || true)"

: > "$GHWIRE"
GH_LATEST_JSON="{\"tag_name\":\"v0.0.1-not-us\"}" \
  OC_RELEASE_LATEST_TRIES=3 OC_RELEASE_LATEST_SLEEP=0 \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease true
named_failure "S0f NEVER matches -> exhausts the retry budget and still fails closed" release-latest "$RC" "$OUT"
check "S0f …and it spent the WHOLE retry budget (3 gh api calls), not fewer" "3"   "$(grep -c 'api repos/.*/releases/latest' "$GHWIRE" || true)"

GH_VIEW_RC=1 GH_VIEW_JSON="" release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S1 gh release view FAILS (no such release)" release-exists "$RC" "$OUT"

GH_VIEW_RC=0 GH_VIEW_JSON="" release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S2 gh release view returns NOTHING" release-exists "$RC" "$OUT"

# S1 above cannot tell the two release-exists rules apart: its payload is empty,
# so deleting the rc!=0 rule still leaves the "returned nothing" rule to catch it
# — S1 passes on S2's rule. S1b is the only case that reaches the rc!=0 rule
# alone: a non-zero exit carrying a perfectly well-formed payload, which must
# still lose. Output from a command that failed is not an answer.
GH_VIEW_RC=1 GH_VIEW_JSON="$(stored_json)" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S1b gh release view FAILS but still printed a valid payload" release-exists "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json 'tagName="v0.0.0-other"')" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S3 GitHub answered about a DIFFERENT tag" release-tag "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json 'isDraft=true')" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S4 the release is a DRAFT (invisible to every consumer)" release-draft "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json 'isPrerelease=false')" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S5 publish stored a FINAL release, not a prerelease" release-channel "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json 'isPrerelease=true')" \
  release_fn verify_stored_release "$TAG" "$SHA" final
named_failure "S6 promote left it a PRERELEASE" release-channel "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json 'targetCommitish=""')" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S7 EMPTY targetCommitish (cannot say which commit shipped)" release-target "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json 'targetCommitish="deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"')" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S8 the release is bound to the WRONG commit" release-target "$RC" "$OUT"

# The defect that motivated the ticket: the tarball uploaded, install.sh did not,
# and the release existed anyway with a documented install one-liner that 404s.
GH_VIEW_JSON="$(stored_json "assets=$(assets_json '[
  {"name":"'"$TARBALL"'","state":"uploaded","size":4096},
  {"name":"'"$TARBALL_LINUX_AMD64"'","state":"uploaded","size":4096},
  {"name":"install.sh","state":"uploaded","size":2048},
  {"name":"checksums.txt","state":"uploaded","size":128}]')")" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S9 an asset is MISSING (half-populated release)" asset-present "$RC" "$OUT"
case "$OUT" in
  *"missing asset '$TARBALL_LINUX_ARM64'"*) ok "S9 …and names the missing asset" ;;
  *) bad "S9 …and names the missing asset (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;;
esac

GH_VIEW_JSON="$(stored_json "assets=$(assets_json '[
  {"name":"'"$TARBALL"'","state":"starter","size":4096},
  '"$REST_ASSETS"'
  {"name":"install.sh","state":"uploaded","size":2048},
  {"name":"checksums.txt","state":"uploaded","size":128}]')")" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S10 an asset is present but state!=uploaded (not downloadable)" asset-uploaded "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json "assets=$(assets_json '[
  {"name":"'"$TARBALL"'","state":"uploaded","size":0},
  '"$REST_ASSETS"'
  {"name":"install.sh","state":"uploaded","size":2048},
  {"name":"checksums.txt","state":"uploaded","size":128}]')")" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S11 an asset is ZERO BYTES" asset-uploaded "$RC" "$OUT"

GH_VIEW_JSON="$(stored_json "assets=$(assets_json '[
  {"name":"'"$TARBALL"'","state":"uploaded","size":4096},
  '"$REST_ASSETS"'
  {"name":"install.sh","state":"uploaded","size":2048},
  {"name":"checksums.txt","state":"uploaded","size":128},
  {"name":"officraft-v9.9.9-guard-darwin-arm64.tar.gz.OLD","state":"uploaded","size":9}]')")" \
  release_fn verify_stored_release "$TAG" "$SHA" prerelease
named_failure "S12 an UNEXPECTED extra asset (somebody uploaded behind us)" asset-extra "$RC" "$OUT"

# An empty expected-target means "whatever GitHub has, as long as it has one" —
# the shape promote uses before it knows the target. It must still reject blanks
# (S7) but accept any concrete value.
GH_VIEW_JSON="$(stored_json 'targetCommitish="somebranchsha"')" \
  release_fn verify_stored_release "$TAG" "" prerelease
check "S13 an empty EXPECTED target accepts any concrete stored target" "0" "$RC"

# S14 is the ONLY case that reaches the "stored target is blank" rule. S7 looks
# like it does, but it passes a concrete expected target ($SHA), so the blank is
# actually caught one line later by the MISMATCH rule — which fails under the same
# item name, release-target, so the two are indistinguishable from the outside.
# S13 passes the empty expected target but a concrete stored one. Only
# expected="" AND stored="" lands on `if not target`. That combination is exactly
# promote's pre-flip call (it verifies with WANT_TARGET=""), so without this case
# promote could flip a release that cannot say which commit it was cut from —
# the one thing the read-back exists to prevent. Deleting the rule from
# bin/release left the whole suite green before this case existed.
GH_VIEW_JSON="$(stored_json 'targetCommitish=""')" \
  release_fn verify_stored_release "$TAG" "" prerelease
named_failure "S14 EMPTY stored target with an empty EXPECTED target (promote's pre-flip shape)" \
  release-target "$RC" "$OUT"

# ═══════════════════════════════════════════════════════════════════════════
# T — SETTLE: the station is actually running the release.
# ═══════════════════════════════════════════════════════════════════════════
echo "── T: settle (the live station moved onto this commit)"
SHORT="${SHA:0:7}"
export OC_RELEASE_SITE="http://127.0.0.1:1"   # unreachable on purpose; curl is shimmed
export OC_RELEASE_SETTLE_TRIES=2 OC_RELEASE_SETTLE_SLEEP=0

STATION_VERSION_JSON="{\"git_sha\":\"$SHORT\"}" STATION_HEALTH_RC=0 \
  release_fn settle_station "$SHA" "$SHORT"
check "T0 station reports the target git_sha and healthy → settles" "0" "$RC"

STATION_VERSION_JSON='{"git_sha":"aaaaaaa"}' \
  release_fn settle_station "$SHA" "$SHORT"
named_failure "T1 station is on a DIFFERENT commit" station-settle "$RC" "$OUT"

STATION_VERSION_JSON="{\"git_sha\":\"$SHORT\"}" STATION_HEALTH_RC=7 \
  release_fn settle_station "$SHA" "$SHORT"
named_failure "T2 station is on the right commit but /api/health is down" station-health "$RC" "$OUT"

# The prefix comparison is `$SHA == $seen*`, so a SHORT-ENOUGH answer would match
# by accident — "0" prefixes this sha. The >=7 length floor is the only thing
# stopping a truncated or placeholder field from reading as a successful deploy.
STATION_VERSION_JSON='{"git_sha":"0"}' \
  release_fn settle_station "$SHA" "$SHORT"
named_failure "T3 a 1-char git_sha that PREFIX-MATCHES is still rejected" station-settle "$RC" "$OUT"

STATION_VERSION_JSON='{}' release_fn settle_station "$SHA" "$SHORT"
named_failure "T4 /api/version has no git_sha field at all" station-settle "$RC" "$OUT"

STATION_VERSION_JSON='not json at all' release_fn settle_station "$SHA" "$SHORT"
named_failure "T5 /api/version is not JSON" station-settle "$RC" "$OUT"

STATION_VERSION_RC=7 STATION_VERSION_JSON='' release_fn settle_station "$SHA" "$SHORT"
named_failure "T6 /api/version cannot be reached at all" station-settle "$RC" "$OUT"

unset OC_RELEASE_SITE OC_RELEASE_SETTLE_TRIES OC_RELEASE_SETTLE_SLEEP

# ═══════════════════════════════════════════════════════════════════════════
# A — PRE-UPLOAD artifact verification.
# ═══════════════════════════════════════════════════════════════════════════
# These run against a hand-built OUT dir, so each case can violate exactly one
# property. The Go fixture is real: `go version -m` reads the LINKER FLAGS, which
# is the only evidence that the tag/commit a release CLAIMS is the tag/commit
# compiled into it — a grep over the tarball would "pass" on an unstamped binary
# because README.md inside the tarball also contains the tag.
echo "── A: pre-upload artifact verification"
GOSRC="$WORK/gosrc"; mkdir -p "$GOSRC"
cat > "$GOSRC/main.go" <<'GO'
package main

var appVersion = "0.0.0"
var buildSHA = "unknown"

func main() { println(appVersion, buildSHA) }
GO
# Section V runs the fixture as ocserverd and ocwarden. Built with -tags runnable it
# really checks the signature and the hashes, unless main.fault names a subcommand
# and how it goes wrong. The other sections do without: it makes every tarball much
# bigger.
cat > "$GOSRC/runnable.go" <<'GO'
//go:build runnable

package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
)

var (
	keys, members string // public points in hex, comma separated; the folder to export
	fault         string // <subcommand>=<accepts|refuses|dies>
	refusal       = 1
)

func refuse(why string) {
	fmt.Fprintln(os.Stderr, why)
	os.Exit(refusal)
}

func check(dir, listed string) (version string) {
	data, err := os.ReadFile(filepath.Join(dir, listed))
	if err != nil {
		refuse(err.Error())
	}
	line, body, _ := bytes.Cut(data, []byte("\n"))
	sig, err := base64.StdEncoding.DecodeString(string(line))
	digest, good := sha256.Sum256(body), false
	for _, point := range strings.Split(keys, ",") {
		raw, _ := hex.DecodeString(point)
		if key, bad := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw); bad == nil && err == nil && len(sig) == 64 {
			good = good || ecdsa.Verify(key, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
		}
	}
	if !good {
		refuse("bad signature")
	}
	var list struct {
		Version string
		Files   map[string]string
	}
	if json.Unmarshal(body, &list) != nil {
		refuse("bad list")
	}
	for name, want := range list.Files {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if sum := sha256.Sum256(data); err != nil || hex.EncodeToString(sum[:]) != want {
			refuse("bad file " + name)
		}
	}
	return list.Version
}

func init() {
	defer os.Exit(0)
	if len(os.Environ()) != 2 || filepath.Base(os.Getenv("HOME")) != "home" {
		refuse(fmt.Sprint("unexpected environment: ", os.Environ()))
	}
	switch how, _ := strings.CutPrefix(fault, os.Args[1]+"="); how {
	case "accepts":
		fmt.Println("fine")
		return
	case "refuses":
		refuse("told to refuse")
	case "dies":
		refusal = 2
	}
	switch os.Args[1] {
	case "check-release":
		if check(os.Args[3], "release.signed") != os.Args[2] {
			refuse("bad version")
		}
	case "export-members":
		if err := os.CopyFS(os.Args[2], os.DirFS(members)); err != nil {
			refuse(err.Error())
		}
	case "check-members":
		check(os.Args[2], "members.signed")
	default:
		os.Exit(2)
	}
	fmt.Println("fine")
}
GO
( cd "$GOSRC" && "$GO" mod init ocfixture >/dev/null 2>&1 )
build_fixture() { # build_fixture <out> [ldflags]
  ( cd "$GOSRC" && "$GO" build -tags "${FIXTURE_TAGS:-}" -ldflags "-s -w ${2:-}" -o "$1" . ) \
    || { echo "FATAL: go build of the fixture failed" >&2; exit 2; }
}
STAMPED="$WORK/ocserverd.stamped"
build_fixture "$STAMPED" "-X main.appVersion=$TAG -X main.buildSHA=$SHORT"
PLAIN="$WORK/ocserverd.plain"
build_fixture "$PLAIN" ""
STAMPED_LINUX_AMD64="$WORK/linux-amd64.stamped"
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 \
  build_fixture "$STAMPED_LINUX_AMD64" "-X main.appVersion=$TAG -X main.buildSHA=$SHORT"
STAMPED_LINUX_ARM64="$WORK/linux-arm64.stamped"
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 \
  build_fixture "$STAMPED_LINUX_ARM64" "-X main.appVersion=$TAG -X main.buildSHA=$SHORT"
PLAIN_LINUX_ARM64="$WORK/linux-arm64.plain"
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 build_fixture "$PLAIN_LINUX_ARM64" ""
stamped_for() { # stamped_for <os-arch> — that platform's correctly stamped fixture
  case "$1" in
    darwin-arm64) echo "$STAMPED" ;;
    linux-amd64)  echo "$STAMPED_LINUX_AMD64" ;;
    linux-arm64)  echo "$STAMPED_LINUX_ARM64" ;;
  esac
}

# make_out — assemble a well-formed OUT dir (one tarball per platform), then let
# the caller break one thing. The arguments apply to the MUT_PLATFORM tarball
# (default darwin-arm64); every other platform's tarball stays correct.
AOUT="$WORK/out"
make_out() { # make_out <serverd-binary> [member-to-omit] [ocagent-binary]
  rm -rf "$AOUT" "$WORK/pkg"; mkdir -p "$AOUT"
  local mut="${MUT_PLATFORM:-darwin-arm64}" p pkg good
  for p in darwin-arm64 linux-amd64 linux-arm64; do
    pkg="$WORK/pkg/officraft-$TAG-$p"; mkdir -p "$pkg"
    good="$(stamped_for "$p")"
    if [[ "$p" == "$mut" ]]; then
      cp "$1" "$pkg/ocserverd"; cp "${3:-$good}" "$pkg/ocagent"
    else
      cp "$good" "$pkg/ocserverd"; cp "$good" "$pkg/ocagent"
    fi
    cp "$good" "$pkg/ocwarden"; cp "$good" "$pkg/officraft"
    printf '#!/bin/sh\n' > "$pkg/install.sh"; printf 'MIT\n' > "$pkg/LICENSE"
    printf '# OffiCraft %s\n' "$TAG" > "$pkg/README.md"
    if [[ "$p" == "$mut" && -n "${2:-}" ]]; then rm -f "$pkg/$2"; fi
    COPYFILE_DISABLE=1 tar --no-xattrs -C "$WORK/pkg" -czf "$AOUT/officraft-$TAG-$p.tar.gz" "officraft-$TAG-$p"
  done
  printf '#!/bin/sh\n' > "$AOUT/install.sh"
  write_checksums
}
write_checksums() {
  ( cd "$AOUT" && shasum -a 256 "$TARBALL" "$TARBALL_LINUX_AMD64" "$TARBALL_LINUX_ARM64" install.sh > checksums.txt )
}
retar() { # retar <os-arch> — re-pack one tarball after a hand edit to its package dir
  COPYFILE_DISABLE=1 tar --no-xattrs -C "$WORK/pkg" -czf "$AOUT/officraft-$TAG-$1.tar.gz" "officraft-$TAG-$1"
  write_checksums
}
verify_out() { # verify_out — call the real verify_artifacts against $AOUT
  OUT="$(PATH="$SHIMDIR:$PATH" OC_RELEASE_OUT="$AOUT" bash -c '
    set -uo pipefail
    source "$1" || exit $?
    verify_artifacts "$2" "$3" "$4"
  ' _ "$RELEASE" "$TAG" "$SHA" "$SHORT" 2>&1)"
  RC=$?
}

make_out "$STAMPED"
verify_out
check "A0 a correct artifact set verifies clean" "0" "$RC"
check "A0 …and every platform's tarball was verified, each as its own platform" \
  "[release]   officraft-$TAG-darwin-arm64: darwin-arm64 binaries, ocserverd stamp appVersion=$TAG buildSHA=$SHORT, ocagent stamp buildSHA=$SHORT
[release]   officraft-$TAG-linux-amd64: linux-amd64 binaries, ocserverd stamp appVersion=$TAG buildSHA=$SHORT, ocagent stamp buildSHA=$SHORT
[release]   officraft-$TAG-linux-arm64: linux-arm64 binaries, ocserverd stamp appVersion=$TAG buildSHA=$SHORT, ocagent stamp buildSHA=$SHORT
[release]   checksums OK (4 entries, shasum -c clean)" \
  "$(printf '%s\n' "$OUT" | grep -E '^\[release\]   (officraft-|checksums)')"

make_out "$STAMPED"; rm -f "$AOUT/$TARBALL_LINUX_AMD64"
verify_out
named_failure "A1 an expected artifact is missing from the output dir" artifact-present "$RC" "$OUT"
case "$OUT" in
  *"expected artifact $TARBALL_LINUX_AMD64 is missing"*) ok "A1 …and names the missing artifact" ;;
  *) bad "A1 …and names the missing artifact (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;;
esac

make_out "$STAMPED"; : > "$AOUT/checksums.txt"
verify_out
named_failure "A2 an artifact is empty" artifact-nonempty "$RC" "$OUT"

# A tarball missing ocwarden is a broken install, not a cosmetic defect: the
# installer lays down a warden that does not exist.
make_out "$STAMPED" ocwarden
verify_out
named_failure "A3 the tarball is MISSING a member (ocwarden)" tarball-members "$RC" "$OUT"

# …and the other direction: a stray file that sneaked into the package is equally
# a wrong tarball. The member list is asserted EXACTLY, not as a subset.
make_out "$STAMPED"
printf 'oops\n' > "$WORK/pkg/officraft-$TAG-darwin-arm64/scratch.log"
retar darwin-arm64
verify_out
named_failure "A3b the tarball grew a STRAY member" tarball-members "$RC" "$OUT"

make_out "$STAMPED"
printf 'meta\n' > "$WORK/pkg/officraft-$TAG-linux-arm64/._ocwarden"
retar linux-arm64
verify_out
named_failure "A3c an AppleDouble ._ entry in the tarball is a stray member" tarball-members "$RC" "$OUT"

make_out "$STAMPED"
printf 'not a binary' > "$WORK/pkg/officraft-$TAG-darwin-arm64/ocagent"
retar darwin-arm64
verify_out
named_failure "A4 a shipped binary is not a darwin/arm64 Mach-O" artifact-arch "$RC" "$OUT"

# Each tarball is held to ITS OWN platform: a perfectly good binary of another
# platform is exactly what packaging from the wrong bindist/<os>-<arch>/ ships.
make_out "$STAMPED"
cp "$STAMPED" "$WORK/pkg/officraft-$TAG-linux-amd64/ocwarden"
retar linux-amd64
verify_out
named_failure "A4b the linux-amd64 tarball carries a darwin Mach-O ocwarden" artifact-arch "$RC" "$OUT"

make_out "$STAMPED"
cp "$STAMPED_LINUX_AMD64" "$WORK/pkg/officraft-$TAG-linux-arm64/ocagent"
retar linux-arm64
verify_out
named_failure "A4c the linux-arm64 tarball carries an x86-64 ELF ocagent" artifact-arch "$RC" "$OUT"
case "$OUT" in
  *"officraft-$TAG-linux-arm64: ocagent is not a linux-arm64 executable"*) ok "A4c …and names the tarball, the member and the platform" ;;
  *) bad "A4c …and names the tarball, the member and the platform (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;;
esac

MUT_PLATFORM=linux-arm64 make_out "$PLAIN_LINUX_ARM64"
verify_out
named_failure "A5 ocserverd carries NO version stamp" version-stamp "$RC" "$OUT"

build_fixture "$WORK/wrongver" "-X main.appVersion=v0.0.0-wrong -X main.buildSHA=$SHORT"
make_out "$WORK/wrongver"
verify_out
named_failure "A6 ocserverd is stamped with the WRONG appVersion" version-stamp "$RC" "$OUT"

build_fixture "$WORK/wrongsha" "-X main.appVersion=$TAG -X main.buildSHA=beefbee"
make_out "$WORK/wrongsha"
verify_out
named_failure "A7 ocserverd is stamped with the WRONG buildSHA" version-stamp "$RC" "$OUT"

# ── the PACKAGED ocagent's own stamp (T-8f7d) ──────────────────────────────
# Not a duplicate of A5–A7. ocserverd can be asked what it is at any time —
# /api/version, the running process, the artifact on disk. A listener cannot: it
# holds the image it started with, and an ocagent with no stamp prints connection
# lines with no [agent …] segment, which is BYTE-IDENTICAL to a dev build doing
# exactly the right thing. There is no downstream moment where the difference is
# visible, so if this is not caught on the artifact it is not caught at all.
# ⚠️ And the tree is otherwise silent about it: measured, an unstamped ocagent
# staged into bindist gets embedded into ocserverd verbatim while
# bin/tests/agent-build-sha-guard.sh still prints 13 ok (it rebuilds the very
# file the mutant replaced) and check-officraft-dist returns 0.
make_out "$STAMPED" "" "$PLAIN"
verify_out
named_failure "A7b the packaged ocagent carries NO build stamp" agent-stamp "$RC" "$OUT"

make_out "$STAMPED" "" "$WORK/wrongsha"
verify_out
named_failure "A7c the packaged ocagent is stamped with the WRONG buildSHA" agent-stamp "$RC" "$OUT"

# A checksums file missing a tarball makes install.sh refuse that platform. The
# shape here is the darwin-only one: it digests correctly, so only the entry
# count can catch it.
make_out "$STAMPED"
( cd "$AOUT" && shasum -a 256 "$TARBALL" install.sh > checksums.txt )
verify_out
named_failure "A8 checksums.txt covers the darwin tarball + install.sh but no linux tarball" checksums-scope "$RC" "$OUT"
case "$OUT" in
  *"checksums.txt has 2 entries; expected exactly 4 ($TARBALL $TARBALL_LINUX_AMD64 $TARBALL_LINUX_ARM64 install.sh)."*)
    ok "A8 …and states the count it found, the count it wants and every file it wants" ;;
  *) bad "A8 …and states the count it found, the count it wants and every file it wants (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;;
esac

make_out "$STAMPED"
python3 - "$AOUT/checksums.txt" <<'PY'
import sys
p = sys.argv[1]
lines = open(p).read().splitlines()
lines[0] = "0" * 64 + lines[0][64:]
open(p, "w").write("\n".join(lines) + "\n")
PY
verify_out
named_failure "A9 checksums.txt digests do NOT match the files" checksums-match "$RC" "$OUT"

# ═══════════════════════════════════════════════════════════════════════════
# C — CLI gates. These must all fail BEFORE any build or upload.
# ═══════════════════════════════════════════════════════════════════════════
echo "── C: argument gates"
: > "$GHWIRE"
release_cli; check "C0 no subcommand → usage, exit 2" "2" "$RC"
release_cli publish --beta v1.0.0; check "C1 publish without --target → exit 2" "2" "$RC"
release_cli publish --target HEAD; check "C2 publish without --beta → exit 2" "2" "$RC"
release_cli publish --beta 1.0.0 --target HEAD
check "C3 a tag without the v prefix → exit 2" "2" "$RC"
release_cli promote nope --notes "$WORK/none.md" --no-announce; check "C4 promote with a non-tag → exit 2" "2" "$RC"
release_cli promote v1.0.0 v2.0.0 --notes "$WORK/none.md" --no-announce; check "C5 promote with two tags → exit 2" "2" "$RC"
release_cli publish --beta v1.0.0 --target HEAD --bogus
check "C6 an unknown publish flag → exit 2" "2" "$RC"

# The legacy form must be REFUSED, never reinterpreted. Silently treating
# `bin/release v0.1.0` as `publish --beta v0.1.0 --target HEAD` would keep the
# words and change the deed: it would really upload, and really pick a commit the
# operator never named.
release_cli v0.1.0
check "C7 the removed 'bin/release <tag>' form exits 2" "2" "$RC"
case "$OUT" in
  *REMOVED*"publish --beta v0.1.0 --target"*) ok "C7 …and names the replacement command" ;;
  *) bad "C7 …and names the replacement command (out: $OUT)" ;;
esac
check "C8 NOTHING in the argument gates ever invoked gh" "" "$(cat "$GHWIRE")"

# ═══════════════════════════════════════════════════════════════════════════
# E — END TO END. Real staging worktree, real packaging, real read-back.
# ═══════════════════════════════════════════════════════════════════════════
# The fixture repo carries its own bin/build, and bin/release runs
# `$STAGE/bin/build` — a path inside the staging worktree it cut from
# OC_RELEASE_SRC. So this drives the genuine control flow with a build that
# finishes in a second.
echo "── E: end-to-end publish against a fixture repo"
SRC="$WORK/src"; mkdir -p "$SRC/bin" "$SRC/gosrc" "$SRC/frontend/frame"
SCRIPTS="$HERE/../../frontend/scripts"
MAIN_PUB="$(node "$SCRIPTS/new-console-signing-key.mjs" "$WORK/main.pem")" \
  && SPARE_PUB="$(node "$SCRIPTS/new-console-signing-key.mjs" "$WORK/spare.pem")" \
  && node "$SCRIPTS/new-console-signing-key.mjs" "$WORK/other.pem" >/dev/null \
  || { echo "FATAL: could not make the throwaway signing keys" >&2; exit 2; }
printf 'self.OC_FRAME_KEYS = [\n  %s,\n  %s,\n];\n' "$MAIN_PUB" "$SPARE_PUB" > "$SRC/frontend/frame/keys.js"
cp "$GOSRC/main.go" "$GOSRC/runnable.go" "$SRC/gosrc/"
cp "$GOSRC/go.mod"  "$SRC/gosrc/go.mod"
printf 'MIT\n' > "$SRC/LICENSE"
printf '#!/bin/sh\necho fixture installer\n' > "$SRC/bin/install.sh"
# The fixture build records WHICH builder publish invoked. Since T-0398 there is
# exactly one (bin/build) — the signed variant and every OC_CODESIGN_* knob are
# deleted — so this wire's remaining job is to pin that publish still routes
# through the staging worktree's own bin/build and hands it the tag.
cat > "$SRC/bin/build" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
R="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "builder=bin/build" > "$BUILD_WIRE"
echo "OC_APP_VERSION=${OC_APP_VERSION:-unset}" >> "$BUILD_WIRE"
echo "OC_BUILD_CROSS_PLATFORMS=${OC_BUILD_CROSS_PLATFORMS:-unset}" >> "$BUILD_WIRE"
echo "OC_MEMBERS_DIST=${OC_MEMBERS_DIST:-none}" >> "$BUILD_WIRE"
echo "build" >> "$ORDER_WIRE"
SHORT="$(git -C "$R" rev-parse --short HEAD)"
LDFLAGS="-s -w -X main.appVersion=${OC_APP_VERSION} -X main.buildSHA=${SHORT} -X main.keys=$FIXTURE_KEYS -X main.members=$FIXTURE_MEMBERS -X main.fault=${FIXTURE_FAULT:-}"
# One stamped binary per platform, linked once per guard run and reused by every
# E case: go caches compiles but not links, and three platforms per publish
# otherwise doubles this file's runtime.
FX="$FIXTURE_CACHE/$OC_APP_VERSION-$SHORT-${FIXTURE_TAGS:-}-${FIXTURE_FAULT:-}"
fx() { # fx <os/arch> — path to that platform's stamped fixture
  local out="$FX/${1/\//-}"
  if [[ ! -f "$out" ]]; then
    mkdir -p "$FX"
    ( cd "$R/gosrc" && GOOS="${1%/*}" GOARCH="${1#*/}" CGO_ENABLED=0 \
        "$GO_BIN" build -tags "${FIXTURE_TAGS:-}" -ldflags "$LDFLAGS" -o "$out" . )
  fi
  echo "$out"
}
mkdir -p "$R/.deploy"
cp "$(fx darwin/arm64)" "$R/.deploy/ocserverd"
for platform in ${OC_BUILD_CROSS_PLATFORMS:-}; do
  mkdir -p "$R/.deploy/${platform/\//-}"
  cp "$(fx "$platform")" "$R/.deploy/${platform/\//-}/ocserverd"
done
# ⚠️ every member is the STAMPED build: the real bin/build-bindist stamps ocagent
# with -X main.buildSHA and verify_artifacts reads that stamp off the packaged
# copy. A fixture that shipped an unstamped ocagent would make every E case here
# fail for a reason none of them are about.
# The check finds the signed console by its bytes, wherever they are in the
# binary, so appending does what go:embed does in the real build.
if [[ -n "${OC_CONSOLE_DIST:-}" ]]; then
  for server in ocserverd linux-amd64/ocserverd linux-arm64/ocserverd; do
    [[ "$server" == "${FIXTURE_UNSIGNED:-}" ]] || cat "$OC_CONSOLE_DIST/console-bundle.signed" >> "$R/.deploy/$server"
  done
fi
if [[ -n "${OC_MEMBERS_DIST:-}" ]]; then
  for server in ocserverd linux-amd64/ocserverd linux-arm64/ocserverd; do
    [[ "$server" == "${FIXTURE_NO_MEMBER_LIST:-}" ]] || cat "$OC_MEMBERS_DIST/members.signed" >> "$R/.deploy/$server"
  done
fi
for platform in darwin/arm64 linux/amd64 linux/arm64; do
  d="$R/server/ocserverd/bindist/${platform/\//-}"
  mkdir -p "$d"
  if [[ -n "${OC_MEMBERS_DIST:-}" ]]; then
    cp "$OC_MEMBERS_DIST/${platform/\//-}/"* "$d/"
  else
    for m in ocagent ocwarden officraft; do cp "$(fx "$platform")" "$d/$m"; done
  fi
done
[[ -z "${FIXTURE_REBUILT:-}" ]] || echo rebuilt >> "$R/server/ocserverd/bindist/$FIXTURE_REBUILT"
SH
# The fixture CI — now a TRIPWIRE, not a driven lane (T-7e6c).
#
# publish used to run `$STAGE/bin/ci.sh` and judge its log. It no longer runs any
# CI: the gate reads the verdict of the GitHub Actions run that this commit
# already went through (see the G section). The fixture repo still carries a
# bin/ci.sh precisely so that change is ASSERTABLE rather than assumed — the file
# is present, executable, and would record itself on ORDER_WIRE if anything
# invoked it. G0 asserts the wire holds no "ci-local" entry, which is what pins
# "publish does not re-run CI on this machine". Delete this file and that
# assertion degrades into a tautology.
cat > "$SRC/bin/ci.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
echo "ci-local" >> "$ORDER_WIRE"
echo "[ci] (fixture) a local CI round nobody should have started"
exit 0
SH
chmod +x "$SRC/bin/build" "$SRC/bin/install.sh" "$SRC/bin/ci.sh"
(
  cd "$SRC"
  git init -q .
  git config user.email guard@example.invalid
  git config user.name  guard
  git add -A
  git -c commit.gpgsign=false commit -qm "fixture"
) || { echo "FATAL: could not build the fixture repo" >&2; exit 2; }
E_SHA="$(git -C "$SRC" rev-parse HEAD)"
E_SHORT="$(git -C "$SRC" rev-parse --short HEAD)"
E_TAG="v9.9.9-e2e"
E_SEQUENCE="$(git -C "$SRC" show -s --format=%ct HEAD)"
signed_console() { # signed_console <name> <key> [<sequence>] — a new built console, signed
  mkdir -p "$WORK/$1/assets"
  echo page > "$WORK/$1/index.html"; echo worker > "$WORK/$1/sw.js"; echo app > "$WORK/$1/assets/app.js"
  OC_CONSOLE_FILES="$(node "$SCRIPTS/list-console-files.mjs" "$WORK/$1")" \
    node "$SCRIPTS/sign-console-bundle.mjs" "${3:-$E_SEQUENCE}" "$WORK/$1/console-bundle.signed" < "$WORK/$2.pem" >/dev/null
}
signed_console console main || { echo "FATAL: could not sign the fixture's console" >&2; exit 2; }
# The programs of build-members, once per platform: every member of a platform is
# the same file here.
MEMBER_FLAGS="-X main.buildSHA=$E_SHORT -X main.signedRelease=1"
FIXTURE_KEYS="$(python3 -c 'import base64, json, sys
print(",".join("04" + "".join(base64.urlsafe_b64decode(json.loads(k)[c] + "=").hex() for c in "xy") for k in sys.argv[1:]))' "$MAIN_PUB" "$SPARE_PUB")"
FIXTURE_MEMBERS="$WORK/members"
export FIXTURE_KEYS FIXTURE_MEMBERS
member_programs() { # member_programs <name> <ldflags>
  local p
  for p in darwin-arm64 linux-amd64 linux-arm64; do
    mkdir -p "$WORK/$1/$p"
    GOOS="${p%-*}" GOARCH="${p#*-}" CGO_ENABLED=0 build_fixture "$WORK/$1/$p/ocwarden" "$2 -X main.keys=$FIXTURE_KEYS${3:+ -X main.fault=$3}"
    cp "$WORK/$1/$p/ocwarden" "$WORK/$1/$p/ocagent"; cp "$WORK/$1/$p/ocwarden" "$WORK/$1/$p/officraft"
  done
}
sign_members() { # sign_members <name> <key>
  OC_SIGN_FILES="$(bash "$RELEASE" list-members "$WORK/$1")" \
    node "$SCRIPTS/sign-file-list.mjs" members "$WORK/$1/members.signed" < "$WORK/$2.pem" >/dev/null
}
sign_release() { # sign_release <output dir> <key> [<version>]
  OC_SIGN_FILES="$(OC_RELEASE_OUT="$1" bash "$RELEASE" list-files "$E_TAG")" \
    node "$SCRIPTS/sign-file-list.mjs" release "$1/release.signed" "${3:-$E_TAG}" < "$WORK/$2.pem" >/dev/null
}
member_programs members "$MEMBER_FLAGS"
sign_members members main || { echo "FATAL: could not sign the fixture's programs" >&2; exit 2; }
E_TARBALL="officraft-$E_TAG-darwin-arm64.tar.gz"
EOUT="$WORK/e2e-out"
BUILD_WIRE="$WORK/.build-wire"
# ORDER_WIRE records the SEQUENCE of the things publish does before it builds:
# the curl shim appends "ci-verdict-run" then "ci-verdict-jobs" as the gate reads
# GitHub's verdict, the fixture bin/ci.sh would append "ci-local" if publish ever
# started a local round, and the build appends "build". The gate is only worth
# anything if it is consulted BEFORE the build, so the ORDER is asserted, not
# just the presence of both.
ORDER_WIRE="$WORK/.order-wire"
# API_WIRE records every Actions request the shimmed curl was asked for, as
# `auth=yes|no <url>` (the station poll is deliberately NOT recorded — it is a
# different subsystem). So a case can assert WHICH run was interrogated, not
# merely that "some HTTP happened"; whether the request was AUTHENTICATED; and,
# for the manual case, that GitHub was not asked about a round at all. The token
# VALUE never reaches this wire — only the yes/no.
API_WIRE="$WORK/.api-wire"

# The GitHub Actions run this fixture publish pretends to be running inside.
# bin/release reads GITHUB_RUN_ID; empty means "not inside a run", which is the
# manual path.
E_RUN_ID="8675309"
OC_GUARD_RUN_ID="$E_RUN_ID"
E_CI_TRIES=3
jobs_reads() { grep -c '/jobs?per_page=100$' "$API_WIRE" || true; }

# ── the two canned Actions payloads ─────────────────────────────────────────
# MEASURED SHAPE, NOT INVENTED. Both mirror a real anonymous fetch of
# api.github.com/repos/pkyosx/OffiCraft/actions/runs/<id> and .../jobs (the repo
# is public; the gate uses no token). The fields the gate keys off are `id` and
# `head_sha` on the run, and `name` + `conclusion` (plus `total_count`) on the
# jobs list. Re-measure before reshaping this; do not tidy it to match the code.
#
# ⚠️ `?per_page=100` and NO `filter` parameter: the API defaults to
# filter=latest, which is what excludes a re-run's superseded earlier attempt.
GATE_JOBS=(go-checks frontend-checks frontend-ct drift-checks contract-guards
           conformance hygiene bin-guards tcc-anchor e2e-isolation-guard linux-go-checks macos-e2e)
gh_run_json() { # gh_run_json [head_sha] [id]
  GH_RUN_JSON="$(python3 -c '
import json, sys
print(json.dumps({"id": int(sys.argv[2]), "head_sha": sys.argv[1],
                  "status": "in_progress", "conclusion": None,
                  "run_attempt": 1, "name": "ci"}))' "${1:-$E_SHA}" "${2:-$E_RUN_ID}")"
  export GH_RUN_JSON
}
# gh_jobs_json [name=conclusion ...] — starts from all-green over the required
# set; each argument overrides ONE job's conclusion, and the pseudo-value
# `absent` DROPS the job from the list entirely (a job that never ran produces no
# entry at all — the case a "conclusions are all fine" check cannot see). The
# pseudo-value `null` keeps the job but with a JSON null conclusion.
gh_jobs_json() {
  GH_JOBS_JSON="$(python3 - "${GATE_JOBS[@]}" -- "$@" <<'PY'
import json, sys
argv = sys.argv[1:]
sep = argv.index("--")
names, overrides = argv[:sep], argv[sep+1:]
ov = dict(a.split("=", 1) for a in overrides)
jobs = []
for i, n in enumerate(names):
    c = ov.pop(n, "success")
    if c == "absent":
        continue
    if c == "null":
        jobs.append({"id": 1000 + i, "name": n, "status": "in_progress", "conclusion": None})
        continue
    jobs.append({"id": 1000 + i, "name": n, "status": "completed", "conclusion": c})
# the two declared not-a-gate jobs really are in this payload and really are
# skipped on most rounds — the gate must ignore them, not trip over them.
jobs.append({"id": 9001, "name": "auto-beta", "status": "in_progress", "conclusion": None})
jobs.append({"id": 9002, "name": "notify-main-red", "status": "completed", "conclusion": "skipped"})
for n, c in ov.items():
    jobs.append({"id": 9100, "name": n, "status": "completed", "conclusion": c})
print(json.dumps({"total_count": len(jobs), "jobs": jobs}))
PY
)"
  export GH_JOBS_JSON
}

# release_run <subcommand> [args...] — bin/release for the fixture's tag and commit,
# with the shims; env overrides come from the caller. Adds to OUT and sets RC.
release_run() {
  local sub="$1"
  shift
  OUT="$OUT$(PATH="$SHIMDIR:$PATH" \
    OC_RELEASE_SRC="$SRC" OC_RELEASE_OUT="$EOUT" \
    OC_RELEASE_GH_REPO="guard/fixture" \
    OC_RELEASE_SITE="http://127.0.0.1:1" \
    OC_RELEASE_SETTLE_TRIES=2 OC_RELEASE_SETTLE_SLEEP=0 \
    OC_RELEASE_CI_TRIES="$E_CI_TRIES" OC_RELEASE_CI_SLEEP=0 \
    BUILD_WIRE="$BUILD_WIRE" ORDER_WIRE="$ORDER_WIRE" API_WIRE="$API_WIRE" GO_BIN="$GO" \
    FIXTURE_CACHE="$WORK/fixture-cache" \
    GITHUB_RUN_ID="${OC_GUARD_RUN_ID:-}" \
    GITHUB_TOKEN="${OC_GUARD_GH_TOKEN:-}" GH_TOKEN="${OC_GUARD_GH_TOKEN_ALT:-}" \
    bash "$RELEASE" "$sub" --beta "$E_TAG" --target "$E_SHA" "$@" 2>&1)
"
  RC=$?
}
reset_wires() { OUT=""; : > "$GHWIRE"; : > "$BUILD_WIRE"; : > "$ORDER_WIRE"; : > "$API_WIRE"; }

# e2e [extra publish args...] — the arc of the release jobs: build, sign, publish,
# stopping at the first that fails. (`check` runs between them; it has section V.)
# With --dry-run it is publish alone. E2E_CONSOLE= and E2E_MEMBERS= leave out that
# option.
e2e() {
  local console="${E2E_CONSOLE-$WORK/console}" members="${E2E_MEMBERS-$WORK/members}"
  reset_wires
  # E2E_KEEP_OUT keeps the previous run's output dir, which is how the CI-evidence
  # case can observe TWO runs accumulating rather than one run overwriting.
  [[ -n "${E2E_KEEP_OUT:-}" ]] || rm -rf "$EOUT"
  if [[ " $* " == *" --dry-run "* ]]; then
    release_run publish ${console:+--console "$console"} ${members:+--members "$members"} "$@"
    return
  fi
  release_run build ${console:+--console "$console"} ${members:+--members "$members"}
  [[ "$RC" == 0 ]] || return
  sign_release "$EOUT" "${E2E_KEY:-main}"
  release_run publish "$@"
}
# publish_only [extra args...] — publish alone, on the release E1 built and signed:
# for what happens after the build, so that not every case pays for one.
SIGNED_OUT="$WORK/signed-out"
signed_out() { rm -rf "$EOUT"; cp -R "$SIGNED_OUT" "$EOUT"; }
publish_only() { signed_out; reset_wires; release_run publish "$@"; }
e2e_stored() { # e2e_stored [stored_json overrides...] — what the shim will report
  GH_VIEW_JSON="$(python3 - "$E_TAG" "$E_SHA" "$E_TARBALL" "$@" <<'PY'
import json, sys
tag, sha, tarball = sys.argv[1:4]
rel = {"tagName": tag, "isDraft": False, "isPrerelease": True, "targetCommitish": sha,
       "assets": [{"name": n, "state": "uploaded", "size": 4096}
                  for n in (tarball, "officraft-%s-linux-amd64.tar.gz" % tag,
                            "officraft-%s-linux-arm64.tar.gz" % tag,
                            "install.sh", "checksums.txt", "release.signed")]}
for arg in sys.argv[4:]:
    k, _, v = arg.partition("=")
    rel[k] = json.loads(v)
print(json.dumps(rel))
PY
)"
  export GH_VIEW_JSON
}

# E0 — --dry-run. The single most important negative in this file: it builds and
# verifies for real and MUST NOT be able to publish. `gh release create` is the
# irreversible point of the whole system, so this is asserted on the gh tripwire.
export GH_VIEW_RC=0
# The default world for every E case: this run really is the run that built this
# commit, and every required gate job went green. Each G case below overrides
# exactly ONE thing about that, so a red case points at one rule.
gh_run_json
gh_jobs_json
e2e_stored
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e --dry-run
check "E0 --dry-run exits 0" "0" "$RC"
check "E0 --dry-run invoked gh EXACTLY ZERO times" "" "$(cat "$GHWIRE")"
check "E0 --dry-run still produced the real artifacts" "yes" \
  "$([[ -s "$EOUT/$E_TARBALL" && -s "$EOUT/officraft-$E_TAG-linux-amd64.tar.gz" &&
        -s "$EOUT/officraft-$E_TAG-linux-arm64.tar.gz" &&
        -s "$EOUT/install.sh" && -s "$EOUT/checksums.txt" ]] && echo yes || echo no)"
check "E0 checksums.txt digests every tarball + install.sh, nothing else" \
  "officraft-$E_TAG-darwin-arm64.tar.gz
officraft-$E_TAG-linux-amd64.tar.gz
officraft-$E_TAG-linux-arm64.tar.gz
install.sh" "$(awk '{print $2}' "$EOUT/checksums.txt")"
case "$OUT" in *"artifacts verified"*) ok "E0 --dry-run ran the real pre-upload verification" ;;
  *) bad "E0 --dry-run ran the real pre-upload verification (out: $(printf '%s' "$OUT" | tail -c 400))" ;; esac
check "E0 publish built through the staging worktree's own bin/build" \
  "builder=bin/build" "$(sed -n '1p' "$BUILD_WIRE")"
check "E0 the tag reached the build as OC_APP_VERSION" \
  "OC_APP_VERSION=$E_TAG" "$(sed -n '2p' "$BUILD_WIRE")"
check "E0 the non-host platforms reached the build as OC_BUILD_CROSS_PLATFORMS" \
  "OC_BUILD_CROSS_PLATFORMS=linux/amd64 linux/arm64" "$(sed -n '3p' "$BUILD_WIRE")"
check "E0 the signed programs reached the build as OC_MEMBERS_DIST" \
  "OC_MEMBERS_DIST=$WORK/members" "$(sed -n '4p' "$BUILD_WIRE")"

# E1 — the happy full arc.
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 e2e
check "E1 a fully correct publish exits 0" "0" "$RC"
cp -R "$EOUT" "$SIGNED_OUT"
check "E1 gh release create was called exactly once" "1" \
  "$(grep -c 'release create' "$GHWIRE" || true)"
case "$(grep 'release create' "$GHWIRE")" in
  *"--prerelease"*"--target $E_SHA"*) ok "E1 upload was --prerelease and --target the named sha" ;;
  *) bad "E1 upload was --prerelease and --target the named sha ($(grep 'release create' "$GHWIRE"))" ;;
esac
check "E1 it uploaded every tarball, install.sh, checksums.txt and release.signed" \
  "$E_TARBALL officraft-$E_TAG-linux-amd64.tar.gz officraft-$E_TAG-linux-arm64.tar.gz install.sh checksums.txt release.signed" \
  "$(grep 'release create' "$GHWIRE" | grep -oE "$EOUT/[^ ]+" | sed 's|.*/||' | paste -sd' ' -)"
check "E1 publish built nothing itself" "1" "$(grep -c '^build$' "$ORDER_WIRE")"

# ── K: THE SIGNED CONSOLE ───────────────────────────────────────────────────
echo "── K: the console's signature"
signed_lines() { printf '%s\n' "$OUT" | grep 'signed console OK'; }

check "K1 the given console and every platform's packaged server were checked against the commit's own public keys, the servers once more before the upload" \
  "[release]   --console: signed console OK (3 files, sequence $E_SEQUENCE, key 1 of 2)
[release]   officraft-$E_TAG-darwin-arm64: signed console OK (3 files, sequence $E_SEQUENCE, key 1 of 2)
[release]   officraft-$E_TAG-linux-amd64: signed console OK (3 files, sequence $E_SEQUENCE, key 1 of 2)
[release]   officraft-$E_TAG-linux-arm64: signed console OK (3 files, sequence $E_SEQUENCE, key 1 of 2)
[release]   officraft-$E_TAG-darwin-arm64: signed console OK (3 files, sequence $E_SEQUENCE, key 1 of 2)
[release]   officraft-$E_TAG-linux-amd64: signed console OK (3 files, sequence $E_SEQUENCE, key 1 of 2)
[release]   officraft-$E_TAG-linux-arm64: signed console OK (3 files, sequence $E_SEQUENCE, key 1 of 2)" "$(signed_lines)"
list_lines() { grep -E 'signed (members|release) list OK' <<<"$OUT"; }
check "K1 so were the given programs, the list in every server and, before the upload, the list of the release's files" \
  "[release]   --members: signed members list OK (9 files, key 1 of 2)
[release]   officraft-$E_TAG-darwin-arm64: signed members list OK (9 files, key 1 of 2)
[release]   officraft-$E_TAG-linux-amd64: signed members list OK (9 files, key 1 of 2)
[release]   officraft-$E_TAG-linux-arm64: signed members list OK (9 files, key 1 of 2)
[release]   release.signed: signed release list OK (4 files, $E_TAG, key 1 of 2)
[release]   officraft-$E_TAG-darwin-arm64: signed members list OK (9 files, key 1 of 2)
[release]   officraft-$E_TAG-linux-amd64: signed members list OK (9 files, key 1 of 2)
[release]   officraft-$E_TAG-linux-arm64: signed members list OK (9 files, key 1 of 2)" "$(list_lines)"

signed_console by-spare spare
cp -R "$WORK/members" "$WORK/members-by-spare"; sign_members members-by-spare spare
E2E_CONSOLE="$WORK/by-spare" E2E_MEMBERS="$WORK/members-by-spare" E2E_KEY=spare e2e --no-settle
check "K2 a release signed with the spare key is published as well" "0 1" "$RC $(grep -c 'release create' "$GHWIRE")"

E2E_CONSOLE="" e2e --no-settle
check "K3 without a signed console build refuses, before asking GitHub or building anything" "2 " \
  "$RC $(cat "$GHWIRE" "$API_WIRE" "$BUILD_WIRE")"
case "$OUT" in
  *"build needs --console <dir> and --members <dir>, both signed"*"gh workflow run ci.yml --repo guard/fixture --ref main -f version=$E_TAG"*"--dry-run"*)
    ok "K3 …and says what to do instead" ;;
  *) bad "K3 …and says what to do instead (out: $OUT)" ;;
esac
E2E_MEMBERS="" e2e --no-settle
check "K3 without signed programs it refuses the same way" "2 1 " \
  "$RC $(grep -cF 'build needs --console <dir> and --members <dir>, both signed' <<<"$OUT") $(cat "$GHWIRE" "$API_WIRE" "$BUILD_WIRE")"
E2E_CONSOLE="" E2E_MEMBERS="" e2e --dry-run
check "K4 a dry run needs neither, and lets the build make both" "0 OC_MEMBERS_DIST=none" "$RC $(sed -n '4p' "$BUILD_WIRE")"
check "K4 …and says that neither is signed" "1 1 0 0" \
  "$(grep -c 'NO --console: the console in these artifacts is NOT signed' <<<"$OUT") $(grep -c 'NO --members: the member programs in these artifacts are NOT signed' <<<"$OUT") $(signed_lines | grep -c .) $(list_lines | grep -c .)"
reset_wires; release_run publish --no-settle
check "K4 publish refuses what a dry run left, before asking GitHub or uploading anything" "2 1 " \
  "$RC $(grep -cF "$EOUT holds no release.signed: a release without it would be refused by every station. Nothing was built or published." <<<"$OUT") $(cat "$GHWIRE" "$API_WIRE")"
reset_wires; release_run publish --console "$WORK/console" --no-settle
check "K4 publish takes no console: it builds nothing" "2 1 " \
  "$RC $(grep -cF -- '--console and --members belong to build, or to publish --dry-run.' <<<"$OUT") $(cat "$GHWIRE" "$API_WIRE")"

signed_console by-other other
signed_console other-commit main 5
signed_console changed main;  echo evil > "$WORK/changed/assets/app.js"
signed_console missing main;  mv "$WORK/missing/assets/app.js" "$WORK/missing-app.js"
signed_console extra main;    echo evil > "$WORK/extra/assets/extra.js"
signed_console linked main;   ln -s "$WORK/main.pem" "$WORK/linked/assets/key"
signed_console unsigned main; mv "$WORK/unsigned/console-bundle.signed" "$WORK/unsigned-list"
while IFS='|' read -r console what said; do
  E2E_CONSOLE="$WORK/$console" e2e --no-settle
  named_failure "K5 $what" signed-console "$RC" "$OUT"
  check "K5 …says why, before anything is built or uploaded" "1 " \
    "$(grep -cF -- "$said" <<<"$OUT") $(cat "$GHWIRE" "$BUILD_WIRE")"
done <<EOF
by-other|a key whose public half the commit does not list|--console: none of the 2 public keys in frontend/frame/keys.js made this signature
other-commit|a sequence that is not the commit's time|--console: the signed sequence is 5, not $E_SEQUENCE
changed|a file that was changed after signing|--console: these files are not the signed ones: /assets/app.js (changed)
missing|a signed file that is missing|--console: these files are not the signed ones: /assets/app.js (missing)
extra|a file nobody signed|--console: these files are not the signed ones: /assets/extra.js (not signed)
linked|a link|assets/key is not a regular file
unsigned|a console without a signature|--console: the folder has no console-bundle.signed
EOF
E2E_CONSOLE="$WORK/nowhere" e2e --no-settle
check "K5 a folder that does not exist is refused by its name" "2 1" "$RC $(grep -cF -- "--console '$WORK/nowhere' is not a folder." <<<"$OUT")"

FIXTURE_UNSIGNED=linux-arm64/ocserverd e2e --no-settle
named_failure "K6 one platform's server without a signed console" signed-console "$RC" "$OUT"
case "$OUT" in
  *"officraft-$E_TAG-linux-arm64: the server holds 0 signed consoles instead of one"*) ok "K6 …and names that platform" ;;
  *) bad "K6 …and names that platform (out: $(tail -c 400 <<<"$OUT"))" ;;
esac
check "K6 …and nothing was uploaded" "" "$(cat "$GHWIRE")"

# ── M: THE SIGNED MEMBER PROGRAMS ───────────────────────────────────────────
echo "── M: the member programs' signature"
changed_members() { rm -rf "$WORK/$1"; cp -R "$WORK/members" "$WORK/$1"; }
changed_members m-other;    sign_members m-other other
changed_members m-changed;  echo x >> "$WORK/m-changed/linux-amd64/ocagent"
changed_members m-anchor;   echo x >> "$WORK/m-anchor/linux-amd64/officraft"
changed_members m-unsigned; mv "$WORK/m-unsigned/members.signed" "$WORK/m-unsigned-list"
changed_members m-console;  cp "$WORK/console/console-bundle.signed" "$WORK/m-console/members.signed"
changed_members m-release
OC_SIGN_FILES="$(bash "$RELEASE" list-members "$WORK/m-release")" node "$SCRIPTS/sign-file-list.mjs" release \
  "$WORK/m-release/members.signed" "$E_TAG" < "$WORK/main.pem" >/dev/null
changed_members m-fewer
OC_SIGN_FILES="$(bash "$RELEASE" list-members "$WORK/m-fewer" | sed 's/ [^ ]*$//')" node "$SCRIPTS/sign-file-list.mjs" members \
  "$WORK/m-fewer/members.signed" < "$WORK/main.pem" >/dev/null
while IFS='|' read -r members what said; do
  E2E_MEMBERS="$WORK/$members" e2e --no-settle
  named_failure "M1 $what" signed-members "$RC" "$OUT"
  check "M1 …says why, before anything is built or uploaded" "1 " \
    "$(grep -cF -- "$said" <<<"$OUT") $(cat "$GHWIRE" "$BUILD_WIRE")"
done <<EOF
m-other|a key whose public half the commit does not list|--members: none of the 2 public keys in frontend/frame/keys.js made this signature
m-changed|a program that was changed after signing|--members: these files are not the signed ones: linux-amd64/ocagent (changed)
m-anchor|a Linux officraft that was replaced after signing|--members: these files are not the signed ones: linux-amd64/officraft (changed)
m-unsigned|programs without a signature|--members: the folder has no members.signed
m-console|the console's list instead|--members: found 0 signed members lists instead of one
m-release|a release's list instead|--members: found 0 signed members lists instead of one
m-fewer|a program nobody signed|--members: these files are not the signed ones: linux-arm64/officraft (not signed)
EOF
changed_members m-missing; mv "$WORK/m-missing/linux-arm64/ocwarden" "$WORK/m-missing-ocwarden"
E2E_MEMBERS="$WORK/m-missing" e2e --no-settle
check "M1 a program that is missing is named, before anything is built" "1 1 " \
  "$RC $(grep -cF "$WORK/m-missing holds no linux-arm64/ocwarden." <<<"$OUT") $(cat "$GHWIRE" "$BUILD_WIRE")"

FIXTURE_NO_MEMBER_LIST=linux-arm64/ocserverd e2e --no-settle
named_failure "M2 one platform's server without the member list" signed-members "$RC" "$OUT"
check "M2 …names that platform, and nothing is uploaded" "1 " \
  "$(grep -cF "officraft-$E_TAG-linux-arm64: found 0 signed members lists instead of one" <<<"$OUT") $(cat "$GHWIRE")"
FIXTURE_REBUILT=linux-amd64/ocwarden e2e --no-settle
named_failure "M3 a tarball with another ocwarden than the signed one" signed-members "$RC" "$OUT"
check "M3 …names the program" "1" "$(grep -cF 'these files are not the signed ones: linux-amd64/ocwarden (changed)' <<<"$OUT")"
FIXTURE_REBUILT=linux-arm64/officraft e2e --no-settle
named_failure "M3 …or with another officraft" signed-members "$RC" "$OUT"
check "M3 …names it too" "1" "$(grep -cF 'these files are not the signed ones: linux-arm64/officraft (changed)' <<<"$OUT")"

member_programs m-unmarked "-X main.buildSHA=$E_SHORT"; sign_members m-unmarked main
E2E_MEMBERS="$WORK/m-unmarked" e2e --no-settle
named_failure "M4 a signed ocwarden without the mark that makes it ask for signatures" warden-mark "$RC" "$OUT"
member_programs m-longer "-X main.buildSHA=$E_SHORT -X main.signedRelease=10"; sign_members m-longer main
E2E_MEMBERS="$WORK/m-longer" e2e --no-settle
named_failure "M4 …or with another mark" warden-mark "$RC" "$OUT"

# ── R: THE SIGNED LIST OF THE RELEASE ───────────────────────────────────────
echo "── R: the release's signature"
resign() { sign_release "$EOUT" "$@"; }
while IFS='|' read -r change what said; do
  for sub in publish check; do
    signed_out
    eval "$change"
    reset_wires; release_run "$sub"
    named_failure "R1 $sub: $what" signed-release "$RC" "$OUT"
    check "R1 …says why, and nothing is uploaded" "1 " "$(grep -cF -- "release.signed: $said" <<<"$OUT") $(cat "$GHWIRE")"
  done
done <<EOF
resign other|a key whose public half the commit does not list|none of the 2 public keys in frontend/frame/keys.js made this signature
resign main v9.9.9|the list of another version|the signed list is for version v9.9.9, not $E_TAG
echo '# x' >> "\$EOUT/install.sh"; ( cd "\$EOUT" && shasum -a 256 *.tar.gz install.sh > checksums.txt )|a file changed after signing, with checksums.txt to match|these files are not the signed ones: install.sh (changed)
echo x >> "\$EOUT/release.signed"|something behind the list|the file holds more than the signed release list
cp "\$WORK/members/members.signed" "\$EOUT/release.signed"|the member list instead|found 0 signed release lists instead of one
: > "\$EOUT/\$E_TARBALL"|an empty tarball|these files are not the signed ones: $E_TARBALL (changed)
EOF
# Signing says who made the files, not that they are right: the rest is checked too.
signed_out; echo "0  nothing" > "$EOUT/checksums.txt"
reset_wires; release_run publish
named_failure "R2 publish verifies the artifacts again as well" checksums-scope "$RC" "$OUT"
signed_out; mv "$EOUT/release.signed" "$WORK/kept-release.signed"
reset_wires; release_run check
named_failure "R2 check without release.signed" signed-release "$RC" "$OUT"

# The gate is read again by the job that uploads: it can be run alone, later.
gh_jobs_json 'hygiene=failure'
publish_only --no-settle
named_failure "R3 publish refuses a round that is not green, whatever build read" release-ci "$RC" "$OUT"
check "R3 …and uploads nothing" "" "$(cat "$GHWIRE")"
gh_jobs_json; gh_run_json "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
publish_only --no-settle
named_failure "R3 …or a round for another commit" ci-run-binding "$RC" "$OUT"
gh_run_json

# ── V: THE RELEASE JUDGED BY ITS OWN PROGRAMS ───────────────────────────────
echo "── V: check, with the programs that were built"
export FIXTURE_TAGS=runnable
member_programs v-members "$MEMBER_FLAGS"; sign_members v-members main
E2E_MEMBERS="$WORK/v-members" FIXTURE_MEMBERS="$WORK/v-members" e2e --no-settle
mv "$EOUT/ci" "$WORK/v-ci"; cp -R "$EOUT" "$WORK/v-out"
reset_wires; release_run check
check "V0 a good release passes, and GitHub is not asked anything" "0 " "$RC $(cat "$GHWIRE" "$API_WIRE")"
V_FILES="$E_TARBALL officraft-$E_TAG-linux-amd64.tar.gz officraft-$E_TAG-linux-arm64.tar.gz install.sh"
check "V0 its ocserverd judged the release and its ocwarden the programs, once as they are and once for every file with one byte changed" \
  "ocserverd check-release accepted: fine
ocserverd check-release refused a changed $E_TARBALL: bad file $E_TARBALL
ocserverd check-release refused a changed officraft-$E_TAG-linux-amd64.tar.gz: bad file officraft-$E_TAG-linux-amd64.tar.gz
ocserverd check-release refused a changed officraft-$E_TAG-linux-arm64.tar.gz: bad file officraft-$E_TAG-linux-arm64.tar.gz
ocserverd check-release refused a changed install.sh: bad file install.sh
ocserverd check-release refused a changed release.signed: bad signature
ocserverd check-release accepted: fine
ocserverd export-members accepted: fine
ocwarden check-members accepted: fine
ocwarden check-members refused a changed darwin-arm64/ocwarden: bad file darwin-arm64/ocwarden
ocwarden check-members refused a changed darwin-arm64/ocagent: bad file darwin-arm64/ocagent
ocwarden check-members refused a changed darwin-arm64/officraft: bad file darwin-arm64/officraft
ocwarden check-members refused a changed linux-amd64/ocwarden: bad file linux-amd64/ocwarden
ocwarden check-members refused a changed linux-amd64/ocagent: bad file linux-amd64/ocagent
ocwarden check-members refused a changed linux-amd64/officraft: bad file linux-amd64/officraft
ocwarden check-members refused a changed linux-arm64/ocwarden: bad file linux-arm64/ocwarden
ocwarden check-members refused a changed linux-arm64/ocagent: bad file linux-arm64/ocagent
ocwarden check-members refused a changed linux-arm64/officraft: bad file linux-arm64/officraft
ocwarden check-members refused a changed members.signed: bad signature
ocwarden check-members accepted: fine" "$(sed -nE 's/^\[release\]   (oc(serverd|warden) (check|export)-)/\1/p' <<<"$OUT")"
check "V0 the output dir is as it was" "" "$(diff -r "$WORK/v-out" "$EOUT")"
for token in OC_GUARD_GH_TOKEN OC_GUARD_GH_TOKEN_ALT; do
  reset_wires
  declare "$token=ghs_guard"
  release_run check
  unset "$token"
  check "V1 with a GitHub token in its environment check runs nothing" "2 1 0" \
    "$RC $(grep -cF 'it must not have GITHUB_TOKEN or GH_TOKEN in its environment.' <<<"$OUT") $(grep -c 'accepted' <<<"$OUT")"
done
while IFS='|' read -r program fault item said; do
  members="$WORK/v-members"
  if [[ "$program" == ocwarden ]]; then
    member_programs m-fault "$MEMBER_FLAGS" "$fault"; sign_members m-fault main; members="$WORK/m-fault"
  fi
  rm -rf "$EOUT"; reset_wires
  FIXTURE_FAULT="$([[ "$program" == ocwarden ]] || echo "$fault")" FIXTURE_MEMBERS="$members" \
    release_run build --console "$WORK/console" --members "$members"
  sign_release "$EOUT" main
  reset_wires; release_run check
  named_failure "V2 the release's $program: $fault" "$item" "$RC" "$OUT"
  check "V2 …says so" "1" "$(grep -cF -- "$said" <<<"$OUT")"
done <<EOF
ocserverd|check-release=accepts|check-release|the ocserverd of this release did not refuse $E_TARBALL with one byte changed (exit 0): fine
ocserverd|check-release=dies|check-release|the ocserverd of this release did not refuse $E_TARBALL with one byte changed (exit 2): bad file $E_TARBALL
ocserverd|export-members=refuses|export-members|the ocserverd of this release refused it (exit 1): told to refuse
ocwarden|check-members=accepts|check-members|the ocwarden of this release did not refuse ocwarden with one byte changed (exit 0): fine
EOF
unset FIXTURE_TAGS

# ── G: THE CI GATE (T-b65e; rebuilt on GitHub's verdict by T-7e6c) ──────────
# Merging was loosened on purpose, so this gate is the ONLY behavioural check a
# beta gets before the station picks it up by itself. What changed in T-7e6c is
# the EVIDENCE, not the existence of the gate: publish no longer starts its own
# CI round on the runner, it reads the verdict of the GitHub Actions run this
# very commit already went through. Everything below is aimed at the three ways
# that could be worthless: reading SOMEBODY ELSE'S round, believing a round that
# did not actually cover every gate job, and believing a non-green conclusion.
#
# NOTE these cases deliberately do NOT assert that any particular string appears
# in bin/release. Such an assertion is true even when the call is commented out,
# and it is true of any implementation that reads a verdict and then ignores the
# answer. Every case below drives the real command and judges what it DID.
echo "── G: the pre-build CI gate (reads this commit's GitHub Actions round)"

# G0 — the gate is consulted, it is consulted about THIS run, it is consulted
# BEFORE the build, and publish does NOT start a CI round of its own.
gh_run_json; gh_jobs_json
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 e2e
check "G0 a green GitHub round lets publish through" "0" "$RC"
check "G0 the verdict was read BEFORE the build and again BEFORE the upload, and no local CI round was started" \
  "ci-verdict-run
ci-verdict-jobs
build
ci-verdict-run
ci-verdict-jobs
upload" "$(cat "$ORDER_WIRE")"
check "G0 it asked about THIS run's id, on this repo, and never paginated blind" "4" \
  "$(grep -c "/repos/guard/fixture/actions/runs/$E_RUN_ID" "$API_WIRE" || true)"
# The jobs listing must NOT carry a `filter` parameter: the API default
# (filter=latest) is what excludes a re-run's superseded earlier attempt, and
# `filter=all` would let a stale green attempt certify a red re-run.
check "G0 the jobs listing pages to 100 and passes NO filter parameter" "yes" \
  "$(grep -q "/jobs?per_page=100$" "$API_WIRE" && echo yes || echo no)"

# G1 — THE BINDING. A perfectly green round that belongs to a DIFFERENT commit
# must not certify this one. This is the rule that makes "read a verdict"
# defensible at all: without it, publish would ship $E_SHA on the strength of a
# green round for some other tree. Everything else here is green.
gh_run_json "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G1 the round is green but its head_sha is ANOTHER commit → publish aborts" \
  ci-run-binding "$RC" "$OUT"
check "G1 …and NOTHING was built" "" "$(cat "$BUILD_WIRE")"
check "G1 …and gh was never invoked (no tag, no release, no upload)" "" "$(cat "$GHWIRE")"
check "G1 …and no artifacts were produced" "no" \
  "$([[ -e "$EOUT/$E_TARBALL" ]] && echo yes || echo no)"

# G1b — the same binding from the other end: the payload answers about a
# different run id than the one we asked about. A green answer to a question we
# did not ask is not an answer.
gh_run_json "$E_SHA" 111222
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G1b the payload describes a DIFFERENT run id than the one asked about" \
  ci-run-binding "$RC" "$OUT"

# G2 — THE ROLL-CALL. A job that never ran produces NO ENTRY at all, so "every
# conclusion I can see is success" is satisfied by a round that skipped it (a
# `paths-ignore`, a dropped `needs` edge, a renamed job). The gate must require
# each required job to be PRESENT.
gh_run_json
gh_jobs_json 'conformance=absent'
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G2 a required job is ABSENT from the round → publish aborts" \
  release-ci "$RC" "$OUT"
check "G2 …and NOTHING was built" "" "$(cat "$BUILD_WIRE")"
check "G2 …on the FIRST read: a missing job is not waited for" "1" "$(jobs_reads)"
check "G2 …and gh was never invoked" "" "$(cat "$GHWIRE")"

# G2b — macos-e2e SPECIFICALLY, and it is not a duplicate of G2. It is the one
# required job with no counterpart anywhere in bin/ci.sh's round (that round is
# bin/lib/ci-round.txt; its size is not restated here, because a number in prose
# goes stale silently): the real-browser e2e round. Reading GitHub's verdict is what brought it inside the gate at all,
# and the next person to drop it from auto-beta's `needs` — or from the gate's
# required list — must be told by a test rather than by a customer.
gh_jobs_json 'macos-e2e=absent'
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G2b macos-e2e (the only REAL-BROWSER check, absent from bin/ci.sh) must be in the required set" \
  release-ci "$RC" "$OUT"
case "$OUT" in
  *macos-e2e*) ok "G2b …and the failure names macos-e2e" ;;
  *) bad "G2b …and the failure names macos-e2e (out: $(printf '%s' "$OUT" | tail -c 400))" ;;
esac

# G3 — CONCLUSION IS COMPARED TO "success", NOT TO "not failure". Measured over
# the last 200 runs of this workflow, conclusions are success 168, cancelled 23,
# failure 7, action_required 2 — so a `!= "failure"` test would wave through the
# three non-green outcomes that actually occur, plus `skipped`, which is what
# every gate job reports when an earlier one went red. One case per value: they
# are separate strings and a mutant can get any one of them wrong on its own.
#
# Only null is re-read (finished jobs read null while the jobs endpoint lags), and
# only up to the budget; every non-null conclusion is final on the first read.
for concl in skipped cancelled action_required neutral timed_out null; do
  gh_jobs_json "hygiene=$concl"
  STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
  named_failure "G3 a required job with conclusion=$concl is NOT green → publish aborts" \
    release-ci "$RC" "$OUT"
  check "G3 ($concl) …and NOTHING was built" "" "$(cat "$BUILD_WIRE")"
  if [[ "$concl" == "null" ]]; then
    check "G3 (null) …only after re-reading the job list the whole budget" "$E_CI_TRIES" "$(jobs_reads)"
    case "$OUT" in
      *"after $E_CI_TRIES reads"*) ok "G3 (null) …and the failure says how many reads it waited" ;;
      *) bad "G3 (null) …and the failure says how many reads it waited (out: $(printf '%s' "$OUT" | tail -c 400))" ;;
    esac
  else
    check "G3 ($concl) …on the FIRST read, with no retry" "1" "$(jobs_reads)"
  fi
done
gh_jobs_json 'go-checks=failure'
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G3 …and an outright failure still aborts (the obvious half)" \
  release-ci "$RC" "$OUT"
check "G3 (failure) …on the FIRST read, with no retry" "1" "$(jobs_reads)"
gh_jobs_json 'go-checks=failure' 'hygiene=null'
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G3 a failure alongside a null aborts" release-ci "$RC" "$OUT"
check "G3 (failure+null) …on the FIRST read: a real red is not waited on" "1" "$(jobs_reads)"

# G3a — null that turns into success within the budget is a pass, judged on the
# LAST read, and the re-reads still happen before the build.
JOBS_SEQ="$WORK/.jobs-seq"
gh_jobs_json 'hygiene=null' 'bin-guards=null'; printf '%s\n' "$GH_JOBS_JSON" > "$JOBS_SEQ"
gh_jobs_json 'hygiene=null';                   printf '%s\n' "$GH_JOBS_JSON" >> "$JOBS_SEQ"
gh_jobs_json;                                  printf '%s\n' "$GH_JOBS_JSON" >> "$JOBS_SEQ"
GH_JOBS_JSON_SEQ="$JOBS_SEQ" STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 e2e
check "G3a null on the first reads, success on a later read → publish proceeds" "0" "$RC"
check "G3a …the job list was read until it concluded, all BEFORE the build" "ci-verdict-run
ci-verdict-jobs
ci-verdict-jobs
ci-verdict-jobs
build
ci-verdict-run
ci-verdict-jobs
upload" "$(cat "$ORDER_WIRE")"
case "$OUT" in
  *"read 1/$E_CI_TRIES: conclusion still null on hygiene, bin-guards"*"read 2/$E_CI_TRIES: conclusion still null on hygiene"*)
    ok "G3a …and each re-read names the jobs still null" ;;
  *) bad "G3a …and each re-read names the jobs still null (out: $(printf '%s' "$OUT" | tail -c 600))" ;;
esac

# G3b — the two declared not-a-gate jobs are skipped on every round that reaches
# this code (auto-beta is the job DOING the publishing, so it is in_progress;
# notify-main-red only runs when something went red). A gate that judged every
# job in the payload would therefore refuse every legitimate release. The
# required set is a roll-call, not a sweep.
gh_jobs_json
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 publish_only
check "G3b a round whose NOT-a-gate jobs are skipped/running still publishes" "0" "$RC"

# G4 — the gate is not a dry-run-only nicety, and it is not skippable by the
# rehearsal flag either: a rehearsal must rehearse the step most likely to stop
# the release, and must still refuse when the round is not green.
gh_jobs_json 'drift-checks=cancelled'
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e --dry-run
named_failure "G4 --dry-run also applies the gate and also refuses a non-green round" \
  release-ci "$RC" "$OUT"

# G5 — FAIL CLOSED. Inside a run, an unreadable verdict is not permission to
# ship: it is the one shape that could quietly turn the gate off for everybody
# (a 403, a rename, an outage). Both halves are separately reachable.
gh_run_json; gh_jobs_json
GH_RUN_RC=22 STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G5 the run lookup FAILS while inside a run → publish aborts (fail closed)" \
  release-ci "$RC" "$OUT"
check "G5 …and NOTHING was built" "" "$(cat "$BUILD_WIRE")"
GH_JOBS_RC=22 STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G5b the JOBS lookup fails → publish aborts" release-ci "$RC" "$OUT"
GH_RUN_JSON='not json at all' STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G5c an unparseable payload is not a green verdict" release-ci "$RC" "$OUT"

# G5d — pagination honesty. If GitHub says the round has more jobs than this one
# page returned, the roll-call cannot be trusted to be complete, and a missing
# page is indistinguishable from a missing job.
gh_run_json
gh_jobs_json
GH_JOBS_JSON="$(python3 -c '
import json,sys
d=json.loads(sys.argv[1]); d["total_count"]=d["total_count"]+5; print(json.dumps(d))' "$GH_JOBS_JSON")" \
  STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G5d total_count exceeds the page returned (truncated roll-call) → publish aborts" \
  release-ci "$RC" "$OUT"

# G6 — THE MANUAL PATH (owner ruling, card rc-538d9ca1ad1d). A publish run by
# hand is not inside a GitHub Actions run, so there is no round of its own to
# read. The owner ruled that this WARNS AND PROCEEDS rather than refusing; the
# cost — a hand-run publish carries no CI verdict at all — is explicitly accepted.
# This case exists to keep that a DECISION rather than a drift: it pins that the
# publish really happens, that no CI round is started to paper over it, and that
# the operator is told in terms that cannot be mistaken for a green.
gh_run_json; gh_jobs_json
OC_GUARD_RUN_ID="" STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 e2e
check "G6 a manual publish with no GitHub round PUBLISHES anyway (owner ruling)" "0" "$RC"
check "G6 …and really uploaded (this is a warning, not a refusal)" "1" \
  "$(grep -c 'release create' "$GHWIRE" || true)"
check "G6 …and started NO local CI round to compensate" "build
upload" "$(cat "$ORDER_WIRE")"
check "G6 …and asked GitHub nothing at all" "" "$(cat "$API_WIRE")"
case "$OUT" in
  *"NO CI VERDICT"*) ok "G6 …and says in terms of the VERDICT that none was checked" ;;
  *) bad "G6 …and says in terms of the VERDICT that none was checked (out: $(printf '%s' "$OUT" | tail -c 600))" ;;
esac
# The warning must not be readable as a green. A log that says "CI green" when
# nothing was consulted is worse than one that says nothing.
case "$OUT" in
  *"[release]   CI green"*) bad "G6 …and never claims CI was green" ;;
  *) ok "G6 …and never claims CI was green" ;;
esac

# G7 — the verdict is recorded. Both payloads land in a PER-RUN directory under
# the output dir, so the next person can see WHAT was believed and WHY, and two
# publishes cannot share (or overwrite) each other's evidence.
gh_run_json; gh_jobs_json
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e --dry-run
check "G7 the round's own payloads land under a per-run directory in the output dir" "1" \
  "$(find "$EOUT/ci" -name jobs.json 2>/dev/null | wc -l | tr -d '[:space:]')"
check "G7 …together with the run payload that carries the binding" "1" \
  "$(find "$EOUT/ci" -name run.json 2>/dev/null | wc -l | tr -d '[:space:]')"
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" E2E_KEEP_OUT=1 e2e --dry-run
check "G7 a second publish gets its OWN directory (it cannot reuse or overwrite the first)" "2" \
  "$(find "$EOUT/ci" -name jobs.json 2>/dev/null | wc -l | tr -d '[:space:]')"
check "G7 …and every evidence file holds the run that was actually believed" "$E_RUN_ID" \
  "$(find "$EOUT/ci" -name run.json | while IFS= read -r f; do python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$f"; done | sort -u)"

# ── G8: CREDENTIALS. Token when there is one, anonymous when there is not ───
# WHY THIS EXISTS AT ALL. The gate started out unconditionally anonymous, on the
# measurement that both endpoints answer 200 without a token to a public repo.
# That measurement was taken on a developer machine, whose egress IP is ours
# alone. GitHub's ANONYMOUS quota is 60 requests/hour PER IP, and a hosted runner
# does not have an IP of its own in that sense — so "anonymous works" was never
# actually established for the one environment that ships releases. A 403 there
# fails closed (good: no silent false green) but it fails closed for EVERY
# release, which is an outage of the shipping path.
#
# So: authenticate when a token is reachable, stay anonymous when it is not. The
# VERDICT RULES ARE IDENTICAL on both paths — binding, roll-call, literal
# "success" — and the cases below assert exactly that, so the credential can
# never become a second, weaker gate.
E_TOKEN="ghs_guardfixturetoken0000000000000000"

# G8 — with a token reachable, BOTH requests carry an Authorization header, and
# the publish still goes through on the same rules.
gh_run_json; gh_jobs_json
OC_GUARD_GH_TOKEN="$E_TOKEN" STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 publish_only
check "G8 a green round still publishes when a token is present" "0" "$RC"
check "G8 …and EVERY Actions request was authenticated (both of them)" "2" \
  "$(grep -c '^auth=yes ' "$API_WIRE" || true)"
check "G8 …and none of them went out anonymously" "0" \
  "$(grep -c '^auth=no ' "$API_WIRE" || true)"
# GH_TOKEN is the spelling the auto-beta workflow already sets on the publish
# step; GITHUB_TOKEN is the one the runner exports. Both must work, or the wiring
# silently depends on which of the two a caller happened to set.
OC_GUARD_GH_TOKEN_ALT="$E_TOKEN" STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 publish_only
check "G8 GH_TOKEN works as well as GITHUB_TOKEN (the workflow sets GH_TOKEN)" "2" \
  "$(grep -c '^auth=yes ' "$API_WIRE" || true)"
# The token must not leak into the log or into the evidence a publish leaves on
# disk. A credential in dist/release/ci/ outlives the run that used it.
case "$OUT" in
  *"$E_TOKEN"*) bad "G8 …and the token VALUE never appears in the publish output" ;;
  *) ok "G8 …and the token VALUE never appears in the publish output" ;;
esac
check "G8 …nor in any evidence file the run wrote" "0" \
  "$(grep -rl "$E_TOKEN" "$EOUT" 2>/dev/null | wc -l | tr -d '"'"'[:space:]'"'"')"

# G8b — NO token: the anonymous path must still work, unauthenticated, on the
# same rules. This is the negative control for G8: without it, "we authenticate"
# could be satisfied by an implementation that simply refuses without a token.
gh_run_json; gh_jobs_json
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" STATION_HEALTH_RC=0 publish_only
check "G8b with NO token the gate still works (anonymous path intact)" "0" "$RC"
check "G8b …and both requests really went out UNauthenticated" "2" \
  "$(grep -c '^auth=no ' "$API_WIRE" || true)"
# …and the anonymous path is held to the SAME rules, not a softer set. If the
# credential ever became the thing that decides how strict the gate is, this is
# the case that catches it.
gh_jobs_json 'macos-e2e=skipped'
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G8b2 the ANONYMOUS path applies the identical verdict rules (a skipped gate job still refuses)" \
  release-ci "$RC" "$OUT"
gh_jobs_json
gh_run_json "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G8b3 …including the binding (a round for another commit still refuses)" \
  ci-run-binding "$RC" "$OUT"

# G8c — TOKEN PRESENT BUT REJECTED (403/401): refuse, and do NOT quietly retry
# anonymously.
#
# THE RULING, AND WHY. A token that cannot read the run is the gate's own
# plumbing being broken — the workflow grants `actions: read` precisely so this
# works — and the honest answer to "I thought I could verify this and I could
# not" is to stop. An anonymous retry would make the verdict's PROVENANCE
# non-deterministic (the same publish verified two different ways on two
# different days, distinguishable only by reading the log closely), which is the
# one property this whole gate is built to have. It would also be useless in the
# case it looks like it protects: anonymous is the path we authenticated to get
# AWAY from, so falling back to it is most likely to hit the very 403 that
# started this. Failing closed costs a red auto-beta, fixable in minutes by
# fixing `permissions:`; a silent downgrade costs a verdict nobody can name.
gh_run_json; gh_jobs_json
OC_GUARD_GH_TOKEN="$E_TOKEN" GH_RUN_RC=22 STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e
named_failure "G8c a REJECTED token fails closed (it is not permission to ship)" \
  release-ci "$RC" "$OUT"
check "G8c …and it did NOT silently retry anonymously" "0" \
  "$(grep -c '^auth=no ' "$API_WIRE" || true)"
check "G8c …and NOTHING was built" "" "$(cat "$BUILD_WIRE")"

# restore the green world for the cases that follow
gh_run_json; gh_jobs_json

# E2/E3 — THE POINT OF THE TICKET. The upload succeeded; the world is still
# wrong; the command must fail anyway and say which item. Before T-588c both of
# these were a green release nobody checked.
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" e2e_stored 'isDraft=true'
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" publish_only
named_failure "E2 upload OK but GitHub stored a DRAFT" release-draft "$RC" "$OUT"
check "E2 …and it did upload first (this is a post-upload failure)" "1" \
  "$(grep -c 'release create' "$GHWIRE" || true)"

e2e_stored
STATION_VERSION_JSON='{"git_sha":"aaaaaaa"}' publish_only
named_failure "E3 upload+read-back OK but the STATION never moved" station-settle "$RC" "$OUT"

# ── E3b/E3c/E3d: --no-settle (T-9fe3) ───────────────────────────────────────
# The owner ruled that a self-hosted station's upgrade is not a success condition
# for a release, and an unattended runner cannot reach one at all. E3 immediately
# above is this block's NEGATIVE CONTROL and it is the same fake station: on
# ANOTHER commit ('aaaaaaa'), no flag, fails station-settle. The cases below use
# that identical station state, so what changes the verdict is provably the flag
# and not the fixture.
e2e_stored
STATION_VERSION_JSON='{"git_sha":"aaaaaaa"}' publish_only --no-settle
check "E3b the SAME station state that fails E3 exits 0 with --no-settle" "0" "$RC"
case "$OUT" in
  *"DELIBERATELY NOT CHECKED"*"self-hosted"*)
    ok "E3b …and says WHY the station was not verified" ;;
  *) bad "E3b …and says WHY the station was not verified (out: $(printf '%s' "$OUT" | tail -c 400))" ;;
esac
# The final line must not be readable as "the station is on this commit". A run
# that skipped the check has to be distinguishable from one that made it, or the
# log tells the next reader something nobody verified.
E3B_LAST="$(printf '%s\n' "$OUT" | grep -v '^$' | tail -n 1)"
case "$E3B_LAST" in
  *"NO station was checked"*) ok "E3b …and the final line does not claim the station moved" ;;
  *) bad "E3b …and the final line does not claim the station moved (last line: $E3B_LAST)" ;;
esac
check "E3b …and it still uploaded exactly once (the flag skips step 8, not the release)" "1" \
  "$(grep -c 'release create' "$GHWIRE" || true)"

# --no-settle must not soften step 7. A read-back violation is still fatal, and
# the item named is still the read-back's — otherwise the flag would be a way to
# publish something GitHub never actually stored correctly.
e2e_stored 'isDraft=true'
STATION_VERSION_JSON='{"git_sha":"aaaaaaa"}' publish_only --no-settle
named_failure "E3c --no-settle does NOT skip the read-back (a stored DRAFT still fails)" \
  release-draft "$RC" "$OUT"

# …nor the CI gate. The flag drops step 8 only; a round that is not green still
# stops the release before anything is uploaded.
e2e_stored
gh_jobs_json 'bin-guards=failure'
STATION_VERSION_JSON='{"git_sha":"aaaaaaa"}' publish_only --no-settle
named_failure "E3d --no-settle does NOT skip the CI gate" release-ci "$RC" "$OUT"
check "E3d …and NOTHING was uploaded" "" "$(cat "$GHWIRE")"
# …and not the binding half of it either.
gh_jobs_json
gh_run_json "ffffffffffffffffffffffffffffffffffffffff"
STATION_VERSION_JSON='{"git_sha":"aaaaaaa"}' publish_only --no-settle
named_failure "E3d2 --no-settle does NOT skip the round-to-target binding" ci-run-binding "$RC" "$OUT"
gh_run_json

e2e_stored "targetCommitish=\"$(printf '%040d' 0)\""
STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" publish_only
named_failure "E4 upload OK but the release is bound to another commit" release-target "$RC" "$OUT"

# E5 — REMOVED with the signing machinery (T-0398). It used to assert that
# `--sign` was the ONLY way to sign and that it routed through bin/build-release;
# there is no --sign flag and no bin/build-release any more, so there is nothing
# left for it to pin. The publish arc's own read-back cases (E0-E4, E6, E7) are
# untouched.

# E6 — a failed upload must NOT be followed by a read-back that "passes" against
# a stale/foreign release. It has to stop at the upload.
e2e_stored
GH_WRITE_RC=1 STATION_VERSION_JSON="{\"git_sha\":\"$E_SHORT\"}" publish_only
check "E6 a failed gh release create fails the publish" "1" "$RC"
check "E6 …and never proceeds to the read-back" "0" \
  "$(grep -c 'release view' "$GHWIRE" || true)"
unset GH_WRITE_RC

# E7 — the staging worktree is a THROWAWAY and must be cleaned up, or the next
# publish of any tag dies on `git worktree add` refusing an existing path.
check "E7 no staging worktree is left registered in the fixture repo" "1" \
  "$(git -C "$SRC" worktree list | wc -l | tr -d '[:space:]')"

# ═══════════════════════════════════════════════════════════════════════════
# P — PROMOTE. Rebuilds nothing; must detect a re-upload under the flip.
# ═══════════════════════════════════════════════════════════════════════════
echo "── P: promote"
GHBODY="$WORK/.gh-body"         # the release notes the gh shim currently "stores"
GHWRITTEN="$WORK/.gh-written"   # a copy of the last --notes-file gh was handed
export GH_BODY_FILE="$GHBODY" GH_WRITTEN_FILE="$GHWRITTEN"
AUTO_LINE="OffiCraft $TAG (darwin-arm64, linux-amd64, linux-arm64) — built from 01234567. Install: see install.sh."
NOTES_PLAIN="$WORK/notes-plain.md"
printf "## What's changed\n\n- 修好了某件事\n" > "$NOTES_PLAIN"
# promote reads server/ocserverd/release_announce.go at the tag to pick the
# announcement markers that tag's stations read.
tag_repo() { # tag_repo <dir> <release_announce.go line>
  mkdir -p "$1/server/ocserverd"
  printf '%s\n' "$2" > "$1/server/ocserverd/release_announce.go"
  git -C "$1" init -q .
  git -C "$1" add -A
  git -C "$1" -c user.email=guard@example.invalid -c user.name=guard -c commit.gpgsign=false commit -qm fixture
  git -C "$1" tag "$TAG"
}
TAG_REPO_EN="$WORK/tag-en"; tag_repo "$TAG_REPO_EN" 'const releaseAnnounceHeading = "## Announcement for station owners"'
TAG_REPO_ZH="$WORK/tag-zh"; tag_repo "$TAG_REPO_ZH" 'const releaseAnnounceHeading = "## 給站長的新功能公告"'
promote() {
  : > "$GHWIRE"
  printf '%s' "${NOTES_INIT-$AUTO_LINE}" > "$GHBODY"
  : > "$GHWRITTEN"
  OUT="$(PATH="$SHIMDIR:$PATH" OC_RELEASE_GH_REPO="guard/fixture" OC_RELEASE_SRC="${PROMOTE_SRC:-$TAG_REPO_EN}" \
    bash "$RELEASE" promote "$@" 2>&1)"
  RC=$?
}

# The gh shim answers every `release view` identically, so a promote whose
# before/after agree is the happy path.
export GH_VIEW_JSON="$(stored_json 'isPrerelease=false')"
promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
named_failure "P0 promote refuses a tag that is ALREADY final" release-channel "$RC" "$OUT"

# Happy promote needs the pre-flip view to be a prerelease and the post-flip view
# to be final — two different answers from one shim, so it switches on a counter.
# /releases/latest switches the SAME way, on whether `release edit` (the flip)
# has already happened: before it, this tag is not GitHub's latest; after it,
# it is — which is what a promote that actually applied --latest=true would
# cause GitHub to report. This is what lets P1's post-flip isLatest=true
# enforcement pass without a per-case GH_LATEST_JSON.
# Release notes live in $GH_BODY_FILE: `release view --json body` serves it and
# `release edit --notes-file F` replaces it (and keeps a copy of F, since
# bin/release deletes its temp file on exit). GH_STORE_MANGLE makes GitHub
# store something other than what it was handed.
cat > "$SHIMDIR/gh" <<'SH'
#!/usr/bin/env bash
echo "gh $*" >> "$GH_WIRE"
if [[ "${1:-}" == "release" && "${2:-}" == "view" ]]; then
  if [[ " $* " == *" --json body "* ]]; then
    python3 -c 'import json,sys; print(json.dumps({"body": open(sys.argv[1], encoding="utf-8").read()}))' "$GH_BODY_FILE"
    exit 0
  fi
  n="$(grep -v -- '--json body' "$GH_WIRE" | grep -c 'release view')"
  if [[ "$n" == "1" ]]; then printf '%s' "${GH_VIEW_BEFORE:-}"; else printf '%s' "${GH_VIEW_AFTER:-}"; fi
  exit 0
fi
if [[ "${1:-}" == "api" ]]; then
  case "${2:-}" in
    */releases/latest)
      if [[ -n "${GH_LATEST_JSON+set}" ]]; then
        printf '%s' "${GH_LATEST_JSON}"
      elif grep -q 'release edit.*--latest=true' "$GH_WIRE"; then
        printf '{"tag_name":"%s"}' "$TAG"
      fi
      exit 0 ;;
  esac
fi
if [[ "${1:-}" == "release" && "${2:-}" == "edit" ]]; then
  prev=""
  for a in "$@"; do
    if [[ "$prev" == "--notes-file" ]]; then
      cp "$a" "$GH_WRITTEN_FILE"
      if [[ -n "${GH_STORE_MANGLE:-}" ]]; then printf '%s' "$GH_STORE_MANGLE" > "$GH_BODY_FILE"; else cp "$a" "$GH_BODY_FILE"; fi
    fi
    prev="$a"
  done
  if [[ " $* " == *" --notes-file "* ]]; then exit "${GH_NOTES_RC:-0}"; fi
  exit "${GH_WRITE_RC:-0}"
fi
if [[ "${1:-}" == "release" && "${2:-}" == "create" ]]; then
  exit "${GH_WRITE_RC:-0}"
fi
echo "unexpected gh invocation: $*" >&2
exit 99
SH
chmod +x "$SHIMDIR/gh"
unset GH_VIEW_JSON

export GH_VIEW_BEFORE="$(stored_json)"
export GH_VIEW_AFTER="$(stored_json 'isPrerelease=false')"
promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
check "P1 a clean promote exits 0" "0" "$RC"
check "P1 …and flipped it with exactly one gh release edit" "1" \
  "$(grep -c 'release edit.*--latest=true' "$GHWIRE" || true)"

promote --dry-run "$TAG" --notes "$NOTES_PLAIN" --no-announce
check "P2 --dry-run promote exits 0" "0" "$RC"
check "P2 --dry-run promote NEVER flips anything" "0" \
  "$(grep -c 'release edit' "$GHWIRE" || true)"

# THE promote-specific invariant: promote is a metadata-only flip, so if the
# asset set moved under it, somebody re-uploaded and the promoted bytes are not
# the bytes anyone tested. That is a failure, not a warning.
GH_VIEW_AFTER="$(stored_json 'isPrerelease=false' "assets=$(assets_json '[
  {"name":"'"$TARBALL"'","state":"uploaded","size":999999},
  '"$REST_ASSETS"'
  {"name":"install.sh","state":"uploaded","size":2048},
  {"name":"checksums.txt","state":"uploaded","size":128}]')")" \
  promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
named_failure "P3 an asset was RE-UPLOADED under the flip (size changed)" promote-assets "$RC" "$OUT"

# The target moving under a metadata-only flip is caught INSIDE the post-flip
# read-back, because promote passes the pre-flip target as the expected one — so
# the item named is release-target, with both values in the message. Asserting the
# real name here (rather than a promote-specific one) is deliberate: the moment a
# case is written against a nicer-sounding item that nothing emits, it stops being
# a test of the code and becomes a test of the wish.
GH_VIEW_AFTER="$(stored_json 'isPrerelease=false' 'targetCommitish="ffffffffffffffffffffffffffffffffffffffff"')" \
  promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
named_failure "P4 the target commit MOVED under the flip" release-target "$RC" "$OUT"
case "$OUT" in
  *"ffffffffffffffffffffffffffffffffffffffff"*"$SHA"*) ok "P4 …naming both the stored and the expected commit" ;;
  *) bad "P4 …naming both the stored and the expected commit (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;;
esac

GH_VIEW_AFTER="$(stored_json 'isPrerelease=true')" promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
named_failure "P5 the flip did not take (still a prerelease afterwards)" release-channel "$RC" "$OUT"

GH_WRITE_RC=1 promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
check "P6 a failed gh release edit fails the promote" "1" "$RC"
unset GH_WRITE_RC

# P7 — THE TICKET ITSELF: `gh release edit --latest=true` returned success, but
# GitHub's own /releases/latest still does NOT say this tag — the exact shape a
# silently-ignored flag, a propagation lag, or a promote that forgot to read
# --latest back would produce. GH_LATEST_JSON is set to a DIFFERENT tag
# explicitly (overriding the shim's default "release edit happened -> now
# latest" simulation), so this is reachable ONLY if cmd_promote itself demands
# isLatest=true on the post-flip read-back — not just verify_stored_release
# having the capability. Deleting that demand from cmd_promote (passing "" or
# omitting the 4th argument to the AFTER verify_stored_release call) makes this
# case pass silently at exit 0 instead of failing — that is the mutant this
# case exists to catch.
GH_LATEST_JSON='{"tag_name":"v0.0.1-someone-elses-release"}' promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
named_failure "P7 gh release edit succeeded but GitHub never marked it Latest" release-latest "$RC" "$OUT"
case "$OUT" in
  *"gh release edit $TAG --repo"*"--latest=true"*) ok "P7 …names an executable next step (gh release edit ... --latest=true)" ;;
  *) bad "P7 …names an executable next step (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;;
esac
unset GH_LATEST_JSON


# P8 — a beta from before releases were signed. Nothing can sign it afterwards.
GH_VIEW_BEFORE="$(stored_json "assets=$(assets_json '[
  {"name":"'"$TARBALL"'","state":"uploaded","size":4096},
  {"name":"'"$TARBALL_LINUX_AMD64"'","state":"uploaded","size":4096},
  {"name":"'"$TARBALL_LINUX_ARM64"'","state":"uploaded","size":4096},
  {"name":"install.sh","state":"uploaded","size":2048},
  {"name":"checksums.txt","state":"uploaded","size":128}]')")" \
  promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
named_failure "P8 promote refuses a beta that has no release.signed" release-unsigned "$RC" "$OUT"
check "P8 …says why and what to do, and changes nothing" "1 0" \
  "$(grep -cF "$TAG has no release.signed, the signed list of its files. It was published before releases had one, or its upload is incomplete. Every station that checks signatures would refuse it, and nothing here can sign it afterwards: publish a new beta and use that one." <<<"$OUT") $(grep -c 'release edit' "$GHWIRE" || true)"

# ═══════════════════════════════════════════════════════════════════════════
# N — PROMOTE'S RELEASE NOTES (--notes / --no-announce). Every refusal must
# leave GitHub untouched: no `release edit` of any kind on the wire.
# ═══════════════════════════════════════════════════════════════════════════
echo "── N: promote --notes"
edits() { grep -c 'release edit' "$GHWIRE" || true; }
gh_calls() { grep -c . "$GHWIRE" || true; }
nfile() { # nfile <name> <printf-format>  — writes $WORK/n-<name>.md
  printf "$2" > "$WORK/n-$1.md"; NF="$WORK/n-$1.md"
}
ANN_BODY='### 新功能\n- **功能**：站長會看到的事。\n'
nfile both "## What's changed\n\n- 改了 A\n\n## Announcement for station owners\n\n$ANN_BODY"
NF_BOTH="$NF"

promote "$TAG"
check "N1 promote without --notes → exit 2" "2" "$RC"
case "$OUT" in *"promote needs --notes <file>: every GA carries its '## What's changed' section."*) ok "N1 …and says it needs --notes" ;;
  *) bad "N1 …and says it needs --notes (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
check "N1 …and calls gh not once" "0" "$(gh_calls)"
promote "$TAG" --no-announce
check "N1b --no-announce alone is not a substitute for --notes → exit 2" "2" "$RC"
promote "$TAG" --notes
check "N1c --notes with no file → exit 2" "2" "$RC"
promote "$TAG" --notes --dry-run --no-announce
check "N1d --notes followed by an option → exit 2" "2" "$RC"
case "$OUT" in *"--notes needs a file, got the option '--dry-run'"*) ok "N1d …and says the option was taken for the file" ;;
  *) bad "N1d …and says the option was taken for the file (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
check "N1d …and calls gh not once" "0" "$(gh_calls)"

# refuse_notes <id> <desc> <item> <args...> — refused, named, and GitHub untouched.
refuse_notes() {
  local id="$1" desc="$2" item="$3"; shift 3
  promote "$TAG" "$@"
  named_failure "$id $desc" "$item" "$RC" "$OUT"
  check "$id …and nothing was written or flipped" "0" "$(edits)"
}

refuse_notes N2a "the notes file does not exist" notes-file --notes "$WORK/missing.md" --no-announce
nfile empty ""
refuse_notes N2b "an empty notes file" notes-format --notes "$NF" --no-announce
nfile nochg "## 給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2c "no changes section (the announcement comes first)" notes-format --notes "$NF"
nfile pre "前言\n## What's changed\n\n- 改了 A\n"
refuse_notes N2d "text before the What's changed heading" notes-format --notes "$NF" --no-announce
nfile lead " ## 這版的改動\n\n- 改了 A\n"
refuse_notes N2e "the heading has a leading space (the reader never sees it)" notes-format --notes "$NF" --no-announce
nfile chgempty "## What's changed\n\n   \n## 給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2f "the What's changed section is empty" notes-format --notes "$NF"
nfile extra "## 這版的改動\n\n- 改了 A\n\n## 其他\n\n- x\n"
refuse_notes N2g "a third \"## \" section" notes-format --notes "$NF" --no-announce
nfile order "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n$ANN_BODY\n## What's changed\n\n- 又一段\n"
refuse_notes N2h "the changes section again after the announcement, under its other heading (order fixed, once each)" notes-format --notes "$NF"
nfile chgtwice "## What's changed\n\n- 改了 A\n\n## 這版的改動\n\n- 又一段\n"
refuse_notes N2h "the changes section twice in a row, once under each heading" notes-format --notes "$NF" --no-announce
nfile twice "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n$ANN_BODY\n## 給站長的新功能公告\n\n- 再一次\n"
refuse_notes N2i "the announcement twice" notes-format --notes "$NF"
nfile twicemixed "## 這版的改動\n\n- 改了 A\n\n## Announcement for station owners\n\n$ANN_BODY\n## 給站長的新功能公告\n\n- 再一次\n"
refuse_notes N2i2 "the announcement twice, once under each of its headings" notes-format --notes "$NF"
nfile annempty "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n\n"
refuse_notes N2j "an announcement section with nothing under it" notes-format --notes "$NF"
nfile delim "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n===== 公告結束 #ABCDEFGH =====\n$ANN_BODY"
refuse_notes N2k "a ===== 公告 delimiter line in the announcement" notes-format --notes "$NF"
nfile delimen "## 這版的改動\n\n- 改了 A\n\n## Announcement for station owners\n\n===== ANNOUNCEMENT END #ABCDEFGH =====\n$ANN_BODY"
refuse_notes N2k2 "a ===== ANNOUNCEMENT delimiter line in the announcement" notes-format --notes "$NF"
nfile delimenlc "## 這版的改動\n\n- 改了 A\n\n## Announcement for station owners\n\n> ＝＝ announcement start\n$ANN_BODY"
refuse_notes N2k3 "a lowercase, fullwidth-equals, blockquoted English delimiter" notes-format --notes "$NF"
nfile delimfw "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n> ＝＝＝ 公告開始\n$ANN_BODY"
refuse_notes N2l "a fullwidth, blockquoted delimiter the station would also drop" notes-format --notes "$NF"
nfile annhash "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n$ANN_BODY## 小標\n- y\n"
refuse_notes N2m "a \"## \" line inside the announcement (the station would stop there)" notes-format --notes "$NF"

# A near-miss announcement heading is NOT "no announcement": refused as a format
# error even with --no-announce, which is what the other message would suggest.
nfile nospace "## 這版的改動\n\n- 改了 A\n\n##給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2n "##給站長的新功能公告 (no space) with --no-announce" notes-format --notes "$NF" --no-announce
case "$OUT" in *"line 5 looks like"*) ok "N2n …and names the line" ;;
  *) bad "N2n …and names the line (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
nfile h3 "## 這版的改動\n\n- 改了 A\n\n### 給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2o "### 給站長的新功能公告" notes-format --notes "$NF" --no-announce
nfile fwhash "## 這版的改動\n\n- 改了 A\n\n＃＃ 給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2p "fullwidth ＃＃ heading" notes-format --notes "$NF" --no-announce
nfile zwsp "## 這版的改動\n\n- 改了 A\n\n\xe2\x80\x8b## 給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2q "a zero-width space before the heading" notes-format --notes "$NF" --no-announce
nfile ideo "## 這版的改動\n\n- 改了 A\n\n##\xe3\x80\x80給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2r "an ideographic space after ##" notes-format --notes "$NF" --no-announce
nfile leadann "## 這版的改動\n\n- 改了 A\n\n ## 給站長的新功能公告\n\n$ANN_BODY"
refuse_notes N2s "a leading space before the announcement heading" notes-format --notes "$NF" --no-announce
nfile h1chg "# 這版的改動\n\n- 改了 A\n"
refuse_notes N2t "# 這版的改動 (one #)" notes-format --notes "$NF" --no-announce
nfile h3chgen "### What's changed\n\n- 改了 A\n"
refuse_notes N2t "### What's changed" notes-format --notes "$NF" --no-announce
case "$OUT" in *"line 1 looks like the \"## What's changed\" heading"*) ok "N2t …and names the line and the heading" ;;
  *) bad "N2t …and names the line and the heading (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
nfile nospacechgen "## What's changed\n\n- 改了 A\n\n##What's changed\n\n- 又一段\n"
refuse_notes N2t "##What's changed (no space) further down" notes-format --notes "$NF" --no-announce
case "$OUT" in *"line 5 looks like the \"## What's changed\" heading"*) ok "N2t …and names that line" ;;
  *) bad "N2t …and names that line (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
nfile colon "## 這版的改動\n\n- 改了 A\n\n**給站長的新功能公告：**\n\n$ANN_BODY"
refuse_notes N2u "a bold 給站長的新功能公告： line standing in for the heading" notes-format --notes "$NF" --no-announce
nfile nospaceen "## 這版的改動\n\n- 改了 A\n\n##Announcement for station owners\n\n$ANN_BODY"
refuse_notes N2w "##Announcement for station owners (no space) with --no-announce" notes-format --notes "$NF" --no-announce

# The words alone are ordinary content: only a line that IS the heading text
# once its marks are peeled off is a near-miss heading.
nfile words "## 這版的改動\n\n- 這版的改動不影響既有設定。\n- What's changed here is small.\n- 設定頁新增「給站長的新功能公告」開關說明\n\n### 這版的改動細節\n- x\n\n## 給站長的新功能公告\n\n這版的改動主要是聊天室變快了。\n"
promote "$TAG" --notes "$NF"
check "N2v sentences that merely contain 這版的改動 / What's changed / 給站長的新功能公告 pass" "0" "$RC"

refuse_notes N3a "an announcement section AND --no-announce" notes-announce --notes "$NF_BOTH" --no-announce
refuse_notes N3b "no announcement section and no --no-announce" notes-announce --notes "$NOTES_PLAIN"

NOTES_INIT="$AUTO_LINE

## 這版的改動

- hand-written earlier" refuse_notes N4a "the release notes already carry more than publish's line" notes-existing --notes "$NF_BOTH"
case "$OUT" in *"gh release edit $TAG --repo guard/fixture --notes '$AUTO_LINE'"*) ok "N4a …and prints the command that restores publish's line" ;;
  *) bad "N4a …and prints the command that restores publish's line (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
NOTES_INIT="something else entirely" refuse_notes N4b "the release notes are something else" notes-existing --notes "$NF_BOTH"
NOTES_INIT="OffiCraft v0.0.1 (darwin-arm64) — built from 01234567. Install: see install.sh." \
  refuse_notes N4c "the release notes are publish's line for ANOTHER tag" notes-existing --notes "$NF_BOTH"

# Success. publish's line with stray whitespace around it is still publish's line.
NOTES_INIT="
  $AUTO_LINE

" promote "$TAG" --notes "$NF_BOTH"
check "N5 a promote with changes + announcement exits 0" "0" "$RC"
check "N5 …wrote exactly publish's line, a blank line, then the file" \
  "$(printf '%s\n\n' "$AUTO_LINE"; cat "$NF_BOTH"; printf x)" "$(cat "$GHWRITTEN"; printf x)"
check "N5 …the notes write comes BEFORE the flip (one each)" "notes flip" \
  "$(grep 'release edit' "$GHWIRE" | sed -e 's/.*--notes-file.*/notes/' -e 's/.*--latest=true.*/flip/' | tr '\n' ' ' | sed 's/ $//')"

promote "$TAG" --notes "$NOTES_PLAIN" --no-announce
check "N5b changes only + --no-announce exits 0" "0" "$RC"
check "N5b …wrote publish's line, a blank line, then the file" \
  "$(printf '%s\n\n' "$AUTO_LINE"; cat "$NOTES_PLAIN"; printf x)" "$(cat "$GHWRITTEN"; printf x)"

nfile legacy "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n$ANN_BODY"
promote "$TAG" --notes "$NF"
check "N5e changes and announcement under the Chinese headings notes used before still promote" "0" "$RC"
check "N5e …and wrote publish's line, a blank line, then the file unchanged" \
  "$(printf '%s\n\n' "$AUTO_LINE"; cat "$NF"; printf x)" "$(cat "$GHWRITTEN"; printf x)"
promote "$TAG" --notes "$NF" --no-announce
named_failure "N5e …and counts as an announcement section for --no-announce" notes-announce "$RC" "$OUT"

nfile fullnotes "## 這版的改動\n\n- 改了 A\n\n## Announcement for station owners\n\n$ANN_BODY\n**Full release notes**  \nhttps://example.invalid/notes\n"
PROMOTE_SRC="$TAG_REPO_ZH" promote "$TAG" --notes "$NF"
check "N5f a tag whose stations read only the Chinese markers exits 0" "0" "$RC"
check "N5f …and gets the announcement heading and full-notes label in Chinese" \
  "$(printf '%s\n\n## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n%b\n**完整說明**  \nhttps://example.invalid/notes\n' "$AUTO_LINE" "$ANN_BODY"; printf x)" "$(cat "$GHWRITTEN"; printf x)"
case "$OUT" in *"only reads the Chinese announcement markers"*) ok "N5f …and says it converted them" ;;
  *) bad "N5f …and says it converted them (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
promote "$TAG" --notes "$NF"
check "N5g a tag whose stations read the English markers keeps them as written" \
  "$(printf '%s\n\n' "$AUTO_LINE"; cat "$NF"; printf x)" "$(cat "$GHWRITTEN"; printf x)"
PROMOTE_SRC="$WORK" promote "$TAG" --notes "$NF"
check "N5h a tag whose code cannot be read gets the Chinese markers every station reads" \
  "$(printf '%s\n\n## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n%b\n**完整說明**  \nhttps://example.invalid/notes\n' "$AUTO_LINE" "$ANN_BODY"; printf x)" "$(cat "$GHWRITTEN"; printf x)"

nfile ok2 "## 這版的改動  \r\n\r\n- 改了 A\r\n\r\n## 給站長的新功能公告\t\r\n\r\n- 公告\r\n"
promote "$TAG" --notes "$NF"
check "N5c CRLF and trailing spaces/tabs after the headings are accepted (the station trims those too)" "0" "$RC"
check "N5c …and wrote publish's line, a blank line, then the file (line breaks as LF)" \
  "$(printf '%s\n\n' "$AUTO_LINE"; tr -d '\r' < "$NF"; printf x)" "$(cat "$GHWRITTEN"; printf x)"
nfile ok3 "## What's changed \t\n\n- 改了 A\n"
promote "$TAG" --notes "$NF" --no-announce
check "N5c trailing spaces/tabs after the What's changed heading are accepted too" "0" "$RC"

nfile long "## 這版的改動\n\n- 改了 A\n\n## 給站長的新功能公告\n\n$(python3 -c 'print("字" * 2100)')\n"
promote "$TAG" --notes "$NF"
check "N5d an announcement past the station's cut still promotes" "0" "$RC"
case "$OUT" in *"WARNING: the announcement is 2100 characters"*) ok "N5d …with a warning that it will be truncated" ;;
  *) bad "N5d …with a warning that it will be truncated (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac

GH_STORE_MANGLE="$AUTO_LINE

## 這版的改動

- 被別人改掉" promote "$TAG" --notes "$NF_BOTH"
named_failure "N6 GitHub stored notes that differ from what was written" notes-readback "$RC" "$OUT"
check "N6 …and the release was NOT flipped" "0" "$(grep -c 'release edit.*--latest=true' "$GHWIRE" || true)"
case "$OUT" in *"gh release edit $TAG --repo guard/fixture --notes '$AUTO_LINE'"*) ok "N6 …and prints the command that restores publish's line" ;;
  *) bad "N6 …and prints the command that restores publish's line (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac

# The tail is where a real store goes wrong (cut short, announcement lost), and
# the announcement is the last section: the file is long enough that a compare
# of only the first couple of hundred characters cannot see it.
nfile long2 "## 這版的改動\n\n$(for i in $(seq 1 15); do printf -- '- 第 %s 項改動，說明這一項改了什麼\\n' "$i"; done)\n## 給站長的新功能公告\n\n$ANN_BODY- 最後一行\n"
NF_LONG="$NF"
GH_STORE_MANGLE="$(printf '%s\n\n' "$AUTO_LINE"; sed '$d' "$NF_LONG")" promote "$TAG" --notes "$NF_LONG"
named_failure "N6d GitHub stored the notes without their LAST line" notes-readback "$RC" "$OUT"
check "N6d …and the release was NOT flipped" "0" "$(grep -c 'release edit.*--latest=true' "$GHWIRE" || true)"
GH_STORE_MANGLE="$(printf '%s\n\n' "$AUTO_LINE"; sed '/^## 給站長的新功能公告/,$d' "$NF_LONG")" promote "$TAG" --notes "$NF_LONG"
named_failure "N6e GitHub stored the notes without the whole announcement section" notes-readback "$RC" "$OUT"
check "N6e …and the release was NOT flipped" "0" "$(grep -c 'release edit.*--latest=true' "$GHWIRE" || true)"

GH_STORE_MANGLE="$(printf '%s\r\n\r\n' "$AUTO_LINE"; sed 's/$/\r/' "$NF_BOTH")" promote "$TAG" --notes "$NF_BOTH"
check "N6b stored notes differing only in CRLF and the final newline are a match" "0" "$RC"

GH_NOTES_RC=1 promote "$TAG" --notes "$NF_BOTH"
check "N6c a failed notes write fails the promote" "1" "$RC"
check "N6c …and the release was NOT flipped" "0" "$(grep -c 'release edit.*--latest=true' "$GHWIRE" || true)"
case "$OUT" in *"gh release edit $TAG --repo guard/fixture --notes '$AUTO_LINE'"*) ok "N6c …and prints the command that restores publish's line" ;;
  *) bad "N6c …and prints the command that restores publish's line (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac

GH_WRITE_RC=1 promote "$TAG" --notes "$NF_BOTH"
check "N8a notes written, then the flip fails → exit 1" "1" "$RC"
case "$OUT" in *"release notes ARE already written"*"Re-running the same command resumes"*) ok "N8a …and says the notes are written and a re-run resumes" ;;
  *) bad "N8a …and says the notes are written and a re-run resumes (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
case "$OUT" in *"gh release edit $TAG --repo guard/fixture --notes '$AUTO_LINE'"*) ok "N8a …and prints the command that restores publish's line" ;;
  *) bad "N8a …and prints the command that restores publish's line (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac

# Re-running after that: the notes already are exactly what the file writes, so
# promote skips the write, reads them back and flips.
NOTES_INIT="$(printf '%s\n\n' "$AUTO_LINE"; cat "$NF_BOTH")" promote "$TAG" --notes "$NF_BOTH"
check "N8b re-running over notes this file already wrote exits 0" "0" "$RC"
check "N8b …without writing them again, and flips once" "flip" \
  "$(grep 'release edit' "$GHWIRE" | sed -e 's/.*--notes-file.*/notes/' -e 's/.*--latest=true.*/flip/' | tr '\n' ' ' | sed 's/ $//')"
NOTES_INIT="$(printf '%s\r\n\r\n' "$AUTO_LINE"; sed 's/$/\r/' "$NF_BOTH")" promote "$TAG" --notes "$NF_BOTH"
check "N8c …also when GitHub hands them back with CRLF" "0" "$RC"
NOTES_INIT="$(printf '%s\n\n' "$AUTO_LINE"; cat "$NOTES_PLAIN")" promote "$TAG" --notes "$NF_BOTH"
named_failure "N8d notes written from a DIFFERENT file are not resumed over" notes-existing "$RC" "$OUT"
check "N8d …and nothing was written or flipped" "0" "$(edits)"
NOTES_INIT="$(printf 'OffiCraft v0.0.1 (darwin-arm64) — built from 01234567. Install: see install.sh.\n\n'; cat "$NF_BOTH")" \
  promote "$TAG" --notes "$NF_BOTH"
named_failure "N8e this file under ANOTHER tag's publish line is not resumed over" notes-existing "$RC" "$OUT"
check "N8e …and nothing was written or flipped" "0" "$(edits)"

promote --dry-run "$TAG" --notes "$NF_BOTH"
check "N7 --dry-run with --notes exits 0" "0" "$RC"
check "N7 …and writes and flips nothing" "0" "$(edits)"
case "$OUT" in *"$AUTO_LINE"*"## Announcement for station owners"*"功能"*) ok "N7 …and prints the full notes it would write" ;;
  *) bad "N7 …and prints the full notes it would write (out: $(printf '%s' "$OUT" | tr '\n' '|'))" ;; esac
NOTES_INIT="something else entirely" promote --dry-run "$TAG" --notes "$NF_BOTH"
named_failure "N7b --dry-run still refuses release notes it would overwrite" notes-existing "$RC" "$OUT"
promote --dry-run "$TAG" --notes "$NOTES_PLAIN"
named_failure "N7c --dry-run still enforces --no-announce" notes-announce "$RC" "$OUT"

echo "release guard: $PASS ok, $FAIL failed"
[[ "$FAIL" == "0" ]] || exit 1
exit 0
