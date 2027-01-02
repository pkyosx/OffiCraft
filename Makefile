# officraft — ONE NAMED TARGET PER CHECK, and each check's HOW exists exactly once.
#
# WHY THIS FILE EXISTS (T-4d88)
# Every check in this repo used to be written down twice or three times: once in
# bin/ci.sh (which was the land gate until 2026-08-11, when the owner moved the
# merge verdict to the pull request's cloud round — card rc-c16ac4679fab), once
# in bin/ci-cloud.sh (the Linux subset) and
# once in bin/ci-macos-host.sh (the macOS-shaped subset). Three copies of one
# rule is how one copy silently loses a clause — measured, not feared: the
# e2e isolation-guard suite ran with its truncation protection in ci.sh and
# WITHOUT it in the cloud, so the one round that guarded everybody else's pull
# request was the weaker one. The same shape produced a gen-ocapi call with a
# PATH prefix on one side and not the other, and a staging step that lived in
# .github/workflows/ci.yml rather than in the subset it was staging for.
#
# So: each check is a NAMED TARGET here, its implementation lives in exactly one
# recipe, and every caller — the local run and every cloud cell — calls the same
# target. A caller can choose WHICH checks to run; it cannot restate HOW.
#
# NAMING IS BY WHAT THE CHECK IS, NEVER BY WHO CALLS IT OR WHERE IT RUNS.
# There is deliberately no `ci-local-*` / `ci-cloud-*` / `macos-*` prefix: that
# is what produced the three drifting copies in the first place. The prefixes
# are the ordinary ones:
#   lint-*   static analysis over the tree as committed (nothing is generated)
#   build-*  produce an artifact something else needs
#   test-*   execute a suite and let its own exit code decide
#   scan-*   hygiene / secret / integrity scans over files
#   drift-*  regenerate a COMMITTED generated artifact and require it to come
#            back byte-identical (the M1 wire freeze and its relatives)
#
# THERE IS DELIBERATELY NO AGGREGATE TARGET (no `make ci`, no `make all`).
# Owner ruling: an aggregate is a second list of what the checks are, and the
# list nobody watches is the one that drifts. Callers name the targets they want.
#
# ORDER IS NOT FREE, and two constraints are load-bearing:
#   * build-embed-assets MUST precede any `go test` — server/ocserverd's tests
#     read the STAGED embed (server/ocserverd/assets_test.go asserts on it by
#     name), and a clean checkout carries .gitkeep-only staging dirs. Declared
#     as a real prerequisite below rather than left to the caller's memory.
#   * bin/ci.sh takes its working-copy lock BEFORE calling anything here.
#     Everything in this file writes in place. bin/tests/ci-lock-guard.sh pins
#     that ordering with a zero-hit scan of ci.sh's prologue.
#
# GNU make 3.81 (what macOS ships, and what the runners have) has no .ONESHELL
# and no .SHELLFLAGS, so every recipe is ONE shell command built with backslash
# continuations and opened with `set -euo pipefail`. Do not "tidy" a recipe into
# separate lines: each line would become its own shell and a failing line in the
# middle would stop failing the target.

SHELL := /bin/bash
ROOT := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))

# Every recipe opens with this: fail fast, run from the repo root regardless of
# where make was invoked from, and pull in the single definition of toolchain
# resolution (bin/lib/toolchain.sh — a missing tool is a FAILURE, never a skip).
P = set -euo pipefail; cd "$(ROOT)"; source bin/lib/toolchain.sh;

# Build each Go module from its own go.mod, never through the root go.work:
# in workspace mode Go picks dependency versions across all listed modules,
# which can differ from what this module's go.mod names (go.work is for editors).
export GOWORK := off

# EVERY check target ends with this, as the LAST CLAUSE OF ITS RECIPE'S SINGLE
# SHELL COMMAND — never as a separate recipe line.
#
# A zero exit says "nothing failed", not "something ran": a target whose recipe
# is emptied, commented out, or cut short by an early `exit 0` succeeds
# instantly and in complete silence, and no caller can tell that apart from a
# check that ran and passed. Before T-4d88 the cloud macOS cell bought this
# protection by grepping the subset script's final marker out of a tee'd log;
# that script is gone and the marker went with it. This is where it lives now.
#
# Positioning is the whole mechanism. As the tail of the same `;`-joined command
# under `set -e`, anything that stops the recipe early takes this with it. Put it
# on its own recipe line and make would run it in a FRESH shell after an early
# `exit 0` — the marker would print for a check that returned without doing
# anything, which is precisely the failure it exists to catch.
#
# bin/run-checks.sh runs a set of targets and then requires the marker of each
# one it was asked for; .github/workflows/ci.yml calls the checks through it, so
# each cloud cell is held to its OWN targets and no list of "all the checks"
# exists anywhere to drift.
DONE = echo "[oc-check-done] $@"

# A check that needs macOS itself refuses to pretend on another platform rather
# than reporting a green that means nothing. This is a helper, not a check category.
REQUIRE_DARWIN = [[ "$$(uname -s)" == "Darwin" ]] || { echo "FAIL — this check needs macOS; refusing to pretend on $$(uname -s)" >&2; exit 1; };

# One regenerate-and-byte-compare gate, parameterised: $(1) label, $(2) npm
# script, $(3) and $(4) the two COMMITTED generated files. The generator writes
# IN PLACE, so the committed bytes are snapshotted first and RESTORED before
# failing — a red must not leave a mutated worktree behind. One definition
# instead of three near-identical blocks, which is exactly how one of them
# silently loses its restore during a later edit.
REGEN_PAIR_GATE = $(P) \
	NPM="$$(oc_npm)"; \
	a="$(3)"; b="$(4)"; \
	bak_a="$$(mktemp -t oc-regen-a.XXXXXX)"; bak_b="$$(mktemp -t oc-regen-b.XXXXXX)"; \
	cp "$$a" "$$bak_a"; cp "$$b" "$$bak_b"; \
	(cd frontend && "$$NPM" run --silent $(2) >/dev/null); \
	if ! diff -u "$$bak_a" "$$a" || ! diff -u "$$bak_b" "$$b"; then \
	  echo "FAIL — $(1) drift: the generated files are STALE vs their source."; \
	  echo "regenerate + commit: (cd frontend && npm run $(2)) then git add both generated files"; \
	  cp "$$bak_a" "$$a"; cp "$$bak_b" "$$b"; \
	  rm -f "$$bak_a" "$$bak_b"; \
	  exit 1; \
	fi; \
	rm -f "$$bak_a" "$$bak_b"

.PHONY: \
  lint-go-naming lint-go-fmt lint-go-vet lint-uplink-contract lint-effort-vocab \
  lint-kind-vocab \
  lint-shadow-claim lint-user-operation-contract \
  lint-conformance-blackbox lint-ts lint-css-tokens lint-css-token-roles \
  lint-async-landing lint-chat-area-key lint-native-title lint-chat-pushdown \
  lint-attachment-schema \
  lint-ci-round lint-comments \
  build-embed-assets build-go build-frontend-deps \
  test-e2e-isolation-guard test-bin-guards test-go test-system-interaction-examples \
  test-frontend-unit \
  test-frontend-ct test-conformance \
  scan-tracked-paths scan-secrets scan-tcc-anchor \
  drift-ocapi drift-schema-ts drift-builtin-themes drift-theme-tokens drift-message-keys drift-term-aliases drift-fonts \
  drift-mcp-catalog \
  drift-routes \
  drift-sse-topics drift-shared-values drift-release-keys \
  drift-migration-lock check-released-migrations

# ===========================================================================
# build
# ===========================================================================

# Stage the embed assets (T-e731). seeds/*.md, docs/guide, spec/mcp-catalog.json
# and the prebuilt ocwarden/ocagent are served EMBED-ONLY (no disk fallback), and
# a clean checkout carries .gitkeep-only seedsdist/docsdist/bindist — so anything
# that boots or builds ocserverd reads an EMPTY embed unless this ran first.
# build-bindist compiles ocwarden/ocagent with a bare `go`, hence the PATH prefix.
build-embed-assets:
	@$(P) \
	GO="$$(oc_go)"; \
	echo "[build-embed-assets] staging seedsdist + docsdist + bindist"; \
	PATH="$$(dirname "$$GO"):$$PATH" bash bin/build-seedsdist; \
	PATH="$$(dirname "$$GO"):$$PATH" bash bin/build-docsdist; \
	PATH="$$(dirname "$$GO"):$$PATH" bash bin/build-bindist; \
	$(DONE)

# Compile every module and DROP the fresh binary (gitignored). Nothing else in
# the deploy pipeline compiles the Go modules on its own, so without this a
# change could land — and autodeploy — while failing to compile.
# `.` and not `./...`: -o names one file, which `./...` refuses once a module has
# a second package (server/ocserverd/txguard). Subpackages still compile as the
# main package's imports; go vet and go test cover ./... .
build-go:
	@$(P) \
	GO="$$(oc_go)"; \
	for gomod in cli/*/go.mod server/*/go.mod; do \
	  [[ -f "$$gomod" ]] || continue; \
	  dir="$$(dirname "$$gomod")"; binary="$$(basename "$$dir")"; \
	  echo "[build-go] go build $$dir"; \
	  (cd "$$dir" && "$$GO" build -o "$$binary" .); \
	done; \
	echo "[build-go] go build shared (library, no binary)"; \
	(cd shared && "$$GO" build ./...); \
	echo "[build-go] go build frontend/channelwasm (js/wasm)"; \
	(cd frontend/channelwasm && GOOS=js GOARCH=wasm "$$GO" build -o /dev/null .); \
	$(DONE)

# A host's own build, vet and test see only its own GOOS/GOARCH, so a file that
# does not compile for another supported platform fails nowhere else (linux/arm64
# has no syscall.Dup2, for one). This compiles every module, tests included, for
# each platform and keeps nothing. Its lane runs it after test-go: its ~2 min
# placed before test-go would come out of the time test-go needs to reach its
# own timeout inside the cell ceiling (see GO_TEST_TOTAL_WARN).
GO_CROSS_PLATFORMS = linux/amd64 linux/arm64 darwin/arm64

build-go-cross:
	@$(P) \
	GO="$$(oc_go)"; \
	out="$$(mktemp -d "$${TMPDIR:-/tmp}/oc-go-cross.XXXXXX")"; \
	trap 'rm -rf "$$out"' EXIT; \
	for gomod in cli/*/go.mod server/*/go.mod shared/go.mod; do \
	  [[ -f "$$gomod" ]] || continue; \
	  dir="$$(dirname "$$gomod")"; \
	  for platform in $(GO_CROSS_PLATFORMS); do \
	    echo "[build-go-cross] $$dir $$platform"; \
	    (cd "$$dir" && export GOOS="$${platform%/*}" GOARCH="$${platform#*/}" && \
	      "$$GO" build ./... && "$$GO" vet ./... && "$$GO" test -count=1 -c -o "$$out/" ./...); \
	  done; \
	done; \
	echo "[build-go-cross] frontend/channelwasm js/wasm"; \
	(cd frontend/channelwasm && export GOOS=js GOARCH=wasm && \
	  "$$GO" build ./... && "$$GO" vet ./... && "$$GO" test -count=1 -c -o "$$out/" ./...); \
	$(DONE)

# npm ci is its own target because five other targets need node_modules and none
# of them should be the one that happens to install it.
build-frontend-deps:
	@$(P) \
	NPM="$$(oc_npm)"; \
	[[ -f frontend/package.json ]] || { echo "FAIL — frontend/package.json missing" >&2; exit 1; }; \
	echo "[build-frontend-deps] npm ci (frontend)"; \
	(cd frontend && "$$NPM" ci --silent); \
	$(DONE)

# ===========================================================================
# lint
# ===========================================================================

# Naming invariant (root AGENTS.md "Repo-wide conventions": folder = module = binary). THREE names,
# so this needs THREE INDEPENDENT SOURCES or it proves nothing. Folder basename
# and go.mod's `module` line are two of them. The third — the name the shipped
# executable actually gets — lives ONLY in the build scripts' `-o` flags
# (bin/build-bindist for the three cli/ modules, bin/build for ocserverd). That
# is what deploys, nothing ties it to the folder name, and it drifts freely.
# Until T-ac67 the first clause read `binary="$$base"` and then compared $$base
# against $$binary: a variable against itself, structurally incapable of being
# false. Renaming a `-o` target passed silently.
#
# DELIBERATELY NOT A TABLE HERE. Hardcoding a module→binary map in this Makefile
# would be a FOURTH copy of the name, i.e. one more thing that can drift; the
# build scripts are read because they are what actually decides the name.
#
# A module with NO matching `go build … -o` line is a FAIL, never a skip, so
# that DELETING a build line is caught rather than silently skipped. Deletion is
# the whole of what that clause guarantees — see the range limits below, and do
# not restate it more broadly than this.
#
# MATCH SHAPE. Backslash continuations are folded first (bin/build's ocserverd
# build spans three physical lines), whole-line comments are dropped and
# trailing `#` comments are stripped; a line then counts only if it carries ALL
# THREE of the module's own `cd "$$ROOT/<dir>"`, `go build`, and a
# double-quoted `-o "…"`. The trailing-comment strip happens BEFORE the `-o` is
# read because the extractor deliberately takes the LAST `-o` on the line (which
# is the one `go build` itself honours). Without the strip, a correct line
# followed by `# historic: -o "xOLD"` reported 'xOLD' and went red on a good
# script, and the mirror image (`-o "xOLD" … # -o "x"`) would have gone false
# GREEN on a bad one.
#
# 🔴 RANGE LIMITS. Keep this list honest: a comment here claiming protection
# that does not exist is worse than no comment, because the next reader skips
# the check on the strength of it.
#   * This is a TEXTUAL scan, NOT an execution trace. A line merely CONTAINING
#     the three markers satisfies the match even if it never runs — swapping the
#     real build for `echo 'cd "$$ROOT/cli/ocwarden" && go build -o "…"'
#     >/dev/null` passes while that module is never built at all. So: deleting
#     the build line is caught; RESHAPING it into inert text is NOT.
#   * The mirror failure: a CORRECT build line written differently is not
#     recognised and goes red. Unquoted or single-quoted `-o`, `go build -C
#     <dir>`, or the `cd` on its own line all read as "missing". That is a false
#     red from this matcher — widen the matcher here, never reshape a working
#     build script to satisfy it.
#   * Variables are NOT expanded, and that case lands in the OTHER branch:
#     `OUT="…"; … -o "$$OUT"` matches, so it is reported as a name MISMATCH
#     (`builds it as '$$OUT'`), never as "missing" — so the "widen the matcher"
#     advice on the missing branch is not shown to whoever hits it.
#   * The trailing-comment strip costs both directions. It can cut a line short
#     at the first whitespace-then-`#` even when that `#` is inside a quoted
#     value, and what follows the cut is discarded: if the discarded tail held a
#     LATER `-o`, the check reads the earlier one. So the strip turns
#     good-`-o` … quoted-`#` … bad-`-o` on one folded line from RED into GREEN,
#     as well as truncating some lines into a (red) "missing".
#   * Only bin/build-bindist and bin/build are read (hardcoded below), and only
#     the BASENAME of `-o` is compared, so the destination directory is not
#     checked at all.
lint-go-naming:
	@$(P) \
	scripts="bin/build-bindist bin/build"; \
	for gomod in cli/*/go.mod server/*/go.mod; do \
	  [[ -f "$$gomod" ]] || continue; \
	  dir="$$(dirname "$$gomod")"; base="$$(basename "$$dir")"; \
	  echo "[lint-go-naming] $$dir"; \
	  needle="cd \"\$$ROOT/$$dir\""; \
	  found=0; \
	  for s in $$scripts; do \
	    if [[ ! -f "$$s" ]]; then \
	      echo "FAIL — naming (AGENTS.md, Repo-wide conventions): build script '$$s' is missing, so the produced-executable name for $$dir cannot be read"; exit 1; \
	    fi; \
	    outs="$$(awk '/\\$$/ { sub(/\\$$/,""); buf = buf $$0; next } { print buf $$0; buf = "" }' "$$s" \
	      | grep -v '^[[:space:]]*#' \
	      | sed -E 's/[[:space:]]#.*$$//' \
	      | grep -F "$$needle" \
	      | grep -F 'go build' \
	      | sed -nE 's/.*[[:space:]]-o[[:space:]]+"([^"]*)".*/\1/p' || true)"; \
	    for out in $$outs; do \
	      found=1; obin="$$(basename "$$out")"; \
	      if [[ "$$base" != "$$obin" ]]; then \
	        echo "FAIL — naming (AGENTS.md, Repo-wide conventions): module $$dir has folder name '$$base' but $$s builds it as '$$obin' (-o \"$$out\") — folder, go.mod module and produced executable must all be the same name"; exit 1; \
	      fi; \
	    done; \
	  done; \
	  if [[ "$$found" != 1 ]]; then \
	    echo "FAIL — naming (AGENTS.md, Repo-wide conventions): module $$dir (folder '$$base') — no build line found, so the produced executable name is unknowable and folder=module=binary cannot be checked."; \
	    echo "  Searched: $$scripts"; \
	    echo "  Wanted: ONE line carrying ALL THREE of  cd \"\$$ROOT/$$dir\"  +  go build  +  a DOUBLE-QUOTED  -o \"…\"  (after backslash-continuations are folded, whole-line comments dropped and trailing '#' comments stripped)."; \
	    echo "  If the build line was DELETED: restore it. Deletion is what this clause catches."; \
	    echo "  If your build line is CORRECT but written differently — unquoted or single-quoted -o, 'go build -C $$dir', or the cd on its own line — then this is a RANGE LIMIT of this matcher, not a fault in your script: widen the matcher in this Makefile target, do NOT reshape the build script to satisfy it."; \
	    echo "  NOT caught by this clause: text that merely LOOKS like the build line. A line containing those three markers satisfies the match even if it never executes, so replacing the real build with inert text (echo/quoted/dead code) passes silently. This is a textual scan, not an execution trace."; \
	    exit 1; \
	  fi; \
	  if ! grep -qE "^module $${base}\$$" "$$dir/go.mod"; then \
	    echo "FAIL — naming (AGENTS.md, Repo-wide conventions): $$dir/go.mod 'module' line is not 'module $$base'"; exit 1; \
	  fi; \
	done; \
	$(DONE)

# gofmt -l lists any unformatted file; non-empty = fail. testdata/ holds no *.go,
# so a plain recursive scan of "." is safe.
lint-go-fmt:
	@$(P) \
	GOFMT="$$(oc_gofmt)"; \
	for gomod in cli/*/go.mod server/*/go.mod shared/go.mod frontend/channelwasm/go.mod; do \
	  [[ -f "$$gomod" ]] || continue; \
	  dir="$$(dirname "$$gomod")"; \
	  echo "[lint-go-fmt] $$dir"; \
	  unformatted="$$(cd "$$dir" && "$$GOFMT" -l . 2>/dev/null || true)"; \
	  if [[ -n "$$unformatted" ]]; then \
	    echo "FAIL — gofmt: unformatted golang files in $$dir:"; \
	    printf '  %s\n' $$unformatted; \
	    echo "fix with: gofmt -w $$dir"; \
	    exit 1; \
	  fi; \
	done; \
	$(DONE)

# go vet type-checks *_test.go too, so this covers test-file compilation that
# `go build ./...` (non-test only) would miss.
lint-go-vet:
	@$(P) \
	GO="$$(oc_go)"; \
	for gomod in cli/*/go.mod server/*/go.mod shared/go.mod; do \
	  [[ -f "$$gomod" ]] || continue; \
	  dir="$$(dirname "$$gomod")"; \
	  echo "[lint-go-vet] $$dir"; \
	  (cd "$$dir" && "$$GO" vet ./...); \
	done; \
	echo "[lint-go-vet] frontend/channelwasm (host, then js/wasm: main is js && wasm only)"; \
	(cd frontend/channelwasm && "$$GO" vet ./... && GOOS=js GOARCH=wasm "$$GO" vet ./...); \
	$(DONE)

# Client-payload contract gate (T-9c8d). It had a selftest that planted one
# fixture per known bypass and required this scanner to name it; the owner
# removed it (2026-09-08) as a test of how the scanner is written rather than
# of what it decides. The guard itself is unchanged.
lint-uplink-contract:
	@$(P) \
	echo "[lint-uplink-contract] every CLI send is declared, spec-checked and wire-tested"; \
	python3 bin/uplink-guard.py; \
	$(DONE)

# Effort-vocabulary contract gate (T-dbd4) plus its positive control: the
# selftest is what proves the scanner still bites.
lint-effort-vocab:
	@$(P) \
	echo "[lint-effort-vocab] every hand-written copy lists exactly what the server enforces"; \
	python3 bin/effort-vocab-guard.py; \
	python3 bin/tests/effort-vocab-guard-selftest.py; \
	$(DONE)

# Executor-kind vocabulary gate (T-101), the same shape and the same reason as
# the pair above. The task side used to call a permanent member "member" while
# the roster called the identical thing "staff"; renaming it left this
# vocabulary hand-copied across Go constants, error strings, spec descriptions,
# route summaries, frontend types and fixtures — and a copy that misses the
# rename does not fail, it compares false forever and renders the wrong branch.
# The selftest is the guard's own positive control: a scanner nobody verified
# still prints all green.
lint-kind-vocab:
	@$(P) \
	echo "[lint-kind-vocab] every hand-written copy of the executor-kind vocabulary agrees with the server"; \
	python3 bin/kind-vocab-guard.py; \
	python3 bin/kind-vocab-guard.py --selftest; \
	$(DONE)

# Shadow-claim contract gate (T-941e) plus its control, same shape and same
# reason as the pair above: the promise "--no-reconcile covers every warden
# command" was false for as long as it was written down, and nothing went red.
lint-shadow-claim:
	@$(P) \
	echo "[lint-shadow-claim] no sentence may promise a coverage the flag does not have"; \
	python3 bin/shadow-claim-guard.py; \
	python3 bin/tests/shadow-claim-guard-selftest.py; \
	$(DONE)

# User-operation contract gate (T-46) plus its positive controls. The guard
# checks both explicit screen→assertion coverage and owner-ruling provenance for
# every literal contract change, including a narrowing.
lint-user-operation-contract:
	@$(P) \
	echo "[lint-user-operation-contract] every scoped user action has a named browser result and ruled wording"; \
	python3 bin/user-operation-contract-guard.py; \
	python3 bin/tests/user-operation-contract-guard-selftest.py; \
	$(DONE)

# A pull request that changes a text members read says how it was measured, or why
# not. Outside a pull request job this only prints the line to put there.
lint-member-text:
	@$(P) \
	echo "[lint-member-text] a changed text that members read was measured, or the pull request says why not"; \
	python3 bin/member-text-guard.py; \
	python3 bin/tests/member-text-guard-selftest.py; \
	$(DONE)

lint-comments:
	@$(P) \
	echo "[lint-comments] no new or reworded comment"; \
	python3 bin/comment-guard.py; \
	python3 bin/tests/comment-guard-selftest.py; \
	$(DONE)

# The conformance suite is the language-agnostic black-box definition of the
# wire; the moment its test code imports an implementation module it stops being
# implementation-neutral. Static and fast, so it reddens without waiting on the
# ~16s server boot that test-conformance pays.
lint-conformance-blackbox:
	@$(P) \
	echo "[lint-conformance-blackbox] conformance/ must import no server-implementation module"; \
	if [[ -d conformance ]]; then \
	  hits="$$(grep -RInE --include='*.py' '^[[:space:]]*(import|from)[[:space:]]+(backend|service|dal|domain|plumbing)([.[:space:]]|$$)' conformance || true)"; \
	  if [[ -n "$$hits" ]]; then \
	    echo "FAIL — conformance black-box violation (suite must stay HTTP-only):"; \
	    printf '  %s\n' "$$hits"; \
	    echo "conformance tests speak ONLY HTTP to \$$OC_TARGET_URL (see conformance/AGENTS.md)."; \
	    exit 1; \
	  fi; \
	fi; \
	$(DONE)

# The SECOND line of contract-drift defence: Wire* re-exports the generated
# OpenAPI schema, so a DTO change surfaces as a tsc error even if drift-schema-ts
# somehow missed it.
lint-ts: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[lint-ts] tsc --noEmit (frontend typecheck)"; \
	(cd frontend && "$$NPM" run --silent typecheck); \
	$(DONE)

# A raw colour literal outside theme.css is invisible to the theme switch and to
# user-defined themes — exactly how a new theme sprouts an un-restyled patch.
# The same scan refuses what puts an icon or Chinese text off the middle of its
# line: a `normal` line-height, a fixed height on a text field, and a page that
# places the ⓘ itself.
lint-css-tokens: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[lint-css-tokens] no raw colour literals outside theme.css (T-16a1), nothing that puts text or the ⓘ off centre"; \
	(cd frontend && "$$NPM" run --silent lint:tokens); \
	$(DONE)

# Three tokens each used to carry two semantically opposite jobs; T-081b split
# them. A re-merge is INVISIBLE in the dark theme and breaks only light-theme
# users, so it has to fail here instead.
lint-css-token-roles: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[lint-css-token-roles] the T-081b splits stay split"; \
	(cd frontend && "$$NPM" run --silent lint:token-roles); \
	$(DONE)

# The chat listing and the unread count stay pushed down into SQL, and unread
# counting keeps ONE entry point (T-48). Both rules used to be `_test.go`
# functions that `os.ReadFile`d production Go and matched strings — extracting a
# handler body into a helper flipped them without changing any behaviour, which
# is the definition of a lint rule living in the wrong house (R13-6).
lint-chat-pushdown:
	@$(P) \
	echo "[lint-chat-pushdown] the chat page stays pushed down; unread counting has one entry point"; \
	python3 bin/chat-pushdown-guard.py; \
	$(DONE)

# The attachment database's schema never changes: no backup holds that file. The
# baseline is git history, so the lane running this needs `fetch-depth: 0`.
lint-attachment-schema:
	@$(P) \
	echo "[lint-attachment-schema] the attachment database's schema is the one it was first committed with"; \
	python3 bin/attachment-schema-guard.py; \
	python3 bin/tests/attachment-schema-guard-selftest.py; \
	$(DONE)

# The round list and the Makefile must name the same checks (T-127), asserted as
# a set difference BOTH WAYS plus non-zero denominators.
#
# ⚠️ THIS TARGET GUARDS THE LIST THAT NAMES THIS TARGET, and that circularity
# had a real hole in it.
#
# 🔴 WHAT I WROTE HERE FIRST WAS WRONG, and it is worth leaving the correction
# rather than the conclusion: I claimed that deleting this target's own row
# "reddens on the `Makefile target with no round line` side before it can go
# quiet". An independent review MEASURED it and it does not. Delete the row and
# the target leaves the contract-guards lane, so the guard is never invoked at
# all — rc 0, nothing red, and the round is now unguarded. Every other target is
# safe from this (drop its row and the two-way difference names it); this one
# was the single target whose removal was invisible.
#
# What makes it not-quiet now is bin/tests/run.sh, which runs this guard as part
# of test-bin-guards as well. Two independent lanes reach it, so a removed row
# still reddens — measured, in bin-guards, naming the missing row.
#
# ⇒ The general form, since I got it wrong in a comment: a guard's comment must
# say what was OBSERVED to redden, not what the author expects to redden.
#
# It had a selftest that mutated real copies of ci.yml, the Makefile and the
# round list to prove the guard reddens; the owner removed it (2026-09-08) —
# a check that edits production files to test itself is not wanted here.
lint-ci-round:
	@$(P) \
	echo "[lint-ci-round] the round list and the Makefile name the same checks, and every lane is a gate job"; \
	python3 bin/ci-round-guard.py; \
	$(DONE)

# The chat surface's async-landing census (T-48). It reads source text — which
# is what the whole `lint-*` family here does — so it lives with them rather
# than among the behaviour tests, where "the census is stale" and "the chat
# window is broken" were the same colour of red.
lint-async-landing: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[lint-async-landing] every async landing point reachable from ChatArea carries a verdict"; \
	(cd frontend && "$$NPM" run --silent lint:async-landing); \
	$(DONE)

# `<ChatArea>` must be mounted under a `key` (T-48 R13-5). Without it React
# reuses ONE instance across conversations and every piece of per-conversation
# state survives into the next room — the defect family that took twelve review
# rounds. Nothing else goes red when the key is deleted, which is why this is a
# gate of its own.
lint-chat-area-key: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[lint-chat-area-key] <ChatArea> is mounted per conversation"; \
	(cd frontend && "$$NPM" run --silent lint:chat-area-key); \
	$(DONE)

# A hover hint is `data-hint`, not a native `title`, which the browser shows
# about a second late. Both type-check, and jsdom draws neither.
lint-native-title: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[lint-native-title] hover hints use data-hint, not a native title"; \
	(cd frontend && "$$NPM" run --silent lint:native-title); \
	$(DONE)

# ===========================================================================
# test
# ===========================================================================

# The hermetic safety layer that keeps the DESTRUCTIVE e2e suites from wiping a
# live agent-fleet host.
#
# rc IS NOT ENOUGH here. That suite has no per-file discovery, so truncating it —
# deleting its tail, including the PASS floor that is supposed to notice
# truncation — leaves a script that exits 0 having asserted almost nothing.
# MEASURED on b8c3805 (floor block deleted, trailing echo kept): PASS=153 FAIL=0
# rc=0, last line still the marker, whole gate green. rc and the marker both saw
# NOTHING. So: rc == 0, AND the last line equals the marker, AND the floor is
# still statically present. The static assertion lives HERE rather than in the
# guard for the obvious reason: a check that a file must contain X is worthless
# if it lives in that file.
#
# ⚠️ This is the check that used to exist in two strengths — ci.sh had all three
# clauses, the cloud round had only rc. The cloud round is the one that guarded
# everybody else's pull request. One definition, the strong one.
test-e2e-isolation-guard:
	@$(P) \
	echo "[test-e2e-isolation-guard] e2e_test isolation-guard unit tests (hermetic)"; \
	tg=e2e_test/tests_guard/run.sh; \
	[[ -x "$$tg" ]] || { echo "FAIL — $$tg missing or not executable (renamed? then this check stopped running)"; exit 1; }; \
	if ! grep -qE '^PASS_FLOOR=[0-9]+$$' "$$tg" || ! grep -qF '"$$PASS" -lt "$$PASS_FLOOR"' "$$tg"; then \
	  echo "FAIL — $$tg has no PASS floor any more."; \
	  echo "That suite has no per-file discovery: delete a case block and it still exits 0"; \
	  echo "with a smaller PASS count. The floor is the only thing that notices, and the"; \
	  echo "success marker is echoed from its passing branch — so removing the floor while"; \
	  echo "leaving a bare marker echo behind would go green on rc and on the marker alike."; \
	  echo "Restore the floor, do not delete this assertion."; \
	  exit 1; \
	fi; \
	log="$$(mktemp -t oc-tests-guard.XXXXXX)"; \
	bash "$$tg" 2>&1 | tee "$$log"; \
	if ! tail -n 1 "$$log" | grep -cFx '[tests_guard] all green' >/dev/null; then \
	  echo "FAIL — tests_guard exited 0 but its last line is not '[tests_guard] all green'."; \
	  echo "A green rc with the marker missing means the suite was truncated."; \
	  tail -n 3 "$$log"; \
	  rm -f "$$log"; \
	  exit 1; \
	fi; \
	rm -f "$$log"; \
	$(DONE)

# The dispatcher for the bin/ guard suites (hermetic PATH shims: no release is
# created and no station is contacted). Its own cell in the cloud on owner's
# ruling — it is not part of the ordinary CI classes and its reds should be
# readable as themselves. macOS only: the suites need its plutil and launchctl.
test-bin-guards:
	@$(P) $(REQUIRE_DARWIN) \
	echo "[test-bin-guards] bin/tests/run.sh"; \
	[[ -x bin/tests/run.sh ]] || { echo "FAIL — bin/tests/run.sh missing or not executable (renamed? then this check stopped running)"; exit 1; }; \
	bash bin/tests/run.sh; \
	$(DONE)

# -count=1 is the documented way to DEFEAT go's test-result cache and it is
# load-bearing for the whole meaning of this check (T-bedc): without it go
# replays a previous PASS whenever the package's inputs hash the same, which
# certifies a run that DID NOT HAPPEN and structurally hides flakes.
# bin/tests/go-test-nocache-guard.sh pins this flag.
#
# ── THE PER-PACKAGE TIMEOUT, AND WHY IT IS 15m (T-cf93) ─────────────────────
# `go test` defaults to -timeout 10m per TEST BINARY (i.e. per package). This
# recipe sets it explicitly, as a chosen number, because the number only means
# something in relation to a SECOND deadline: the go-checks job in
# .github/workflows/ci.yml carries `timeout-minutes: 25`, and the two doors
# fire very differently.
#
#   * GitHub hitting the JOB timeout kills the whole job. No goroutine dump, no
#     name of the test that was still running — just a cancelled cell.
#   * Go hitting ITS OWN timeout prints `panic: test timed out after 15m0s` and
#     DUMPS EVERY RUNNING GOROUTINE, naming the test that hung. That dump is the
#     only artifact in this system that can tell you WHAT was slow.
#
# So the ordering is load-bearing: GO MUST HIT ITS LIMIT FIRST. That is exactly
# the relation bin/tests/go-test-timeout-guard.sh pins — it parses this value out
# of THIS file and `timeout-minutes` out of the go-checks job in ci.yml, and
# requires go's limit to be STRICTLY LESS than the job's.
#
# The worst-case budget that makes 15m fit under 25m, measured on the tree:
#   ocserverd runs to the full 15m + the other three modules ≈ 37s + the three
#   other checks sharing the go-checks cell (lint-go-*, build-go,
#   test-system-interaction-examples) ≈ 3 min  ⇒ ≈ 19 min < 25.
#
# ⚠️ WHICH SUM IS ACTUALLY OPEN, AND WHICH ONE IS NOT (corrected T-cf93)
#    This comment used to warn that "at most one module may run to the limit,
#    and nothing enforces that". THAT WARNING POINTED AT A DOOR THAT IS ALREADY
#    SHUT. `set -e` shuts it: the recipe is one shell command, so the FIRST
#    module whose `go test` times out kills the recipe on the spot — measured,
#    with GO_TEST_TIMEOUT=50s: the failing round never even printed its
#    `finished in Xs` line and the loop never reached the next module. Timeouts
#    cannot accumulate. There is no worst case in which two modules each burn
#    the full 15m.
#
#    THE SUM THAT IS OPEN IS THE SUM OF *GREEN* TIME. Four modules that each
#    take 9 minutes and all PASS produce 36 minutes with zero timeouts, and
#    GitHub kills the go-checks cell at its 25m ceiling — no goroutine dump, and
#    both the guard and the per-module warning below stay green, because no
#    single module ever came near its 15m limit. Nothing about a timeout is
#    involved; the cell simply runs out of wall clock while succeeding.
#
#    That is what GO_TEST_TOTAL_WARN watches: the recipe accumulates each
#    module's elapsed seconds and shouts when the RUNNING TOTAL crosses it.
#
# ── WHY GO_TEST_TOTAL_WARN IS 5m (corrected: 10m was above the danger line) ──
# 🔴 THE DANGER LINE IS NOT THE CEILING. An earlier version of this comment put
# the warning at 10m, reasoning that test-go "has ≈21 min before the ceiling cuts
# it". That is the line past which a GREEN run gets cancelled — it is not the line
# past which a HUNG run stops being diagnosable, and the second one is what this
# whole file is about. For go to hit its own timeout and print the goroutine dump,
# the run needs its 15m INSIDE the ceiling:
#
#   rest of the cell (≈4m) + green module time + GO_TEST_TIMEOUT (15m) ≤ 25m
#   (the rest of the cell that counts is what runs BEFORE test-go; keep slow
#   targets such as build-go-cross after it in the lane)
#   ⇒ green module time must stay under ≈6m
#
# At 10m the first warning would arrive when 4 + 10 + 15 = 29m > 25m, i.e. after
# diagnosability was already gone. That is precisely the mistake this file makes
# below about the per-module two-thirds line — an alarm above the danger line
# cannot fire first — repeated on the alarm written to fix it.
#   * 5m is UNDER that ≈6m danger line, and 5 + 15 = 20m leaves the rest of the
#     cell its ≈3–4 min inside the 25m ceiling.
#   * It is above today's reality but not by much: the four modules measure 230s
#     ≈ 3m50s together. ocserverd growing ~30% would trip it. That is deliberate —
#     the alarm is supposed to arrive while runs are still GREEN — but it is also
#     why it only warns and never fails a build: an alarm that blocks on a 30%
#     drift is one somebody turns off on the first day.
# bin/tests/go-test-timeout-guard.sh pins WARN + GO_TEST_TIMEOUT under the
# effective ceiling, not WARN alone, for exactly this reason.
# The per-module two-thirds warning below is anchored to the per-package limit
# (600s of 900s): 600s for ONE module is larger than today's ENTIRE cell, so that
# line sits above the danger line and cannot realistically fire first. It is kept
# because it is the right alarm for "one module is about to hit go's own timeout"
# — but it is not the one guarding the ceiling, and it is not evidence of
# anything. GO_TEST_TOTAL_WARN is the one that guards the ceiling.
#
# The price of 10m → 15m: a genuinely hung test is found five minutes later.
# Accepted deliberately, because losing the goroutine dump costs far more.
#
# ── ONE DURATION SEMANTICS, SHARED WITH THE GUARD ───────────────────────────
# Both values are <N>m or <N>s with an INTEGER N and NO LEADING ZERO, and nothing
# else — narrower than go on purpose. The leading zero is excluded because this
# arithmetic reads `08` as octal and dies with `value too great for base` before
# the refusal below can print, while the guard\'s awk reads it as 8: `015m` had
# the guard saying 900s, this recipe computing 780s, and go using 900s. The recipe does arithmetic on them, and integer minutes or
# seconds is what shell arithmetic can carry. go-test-timeout-guard.sh refuses
# the same set, so its green implies this recipe can actually start; before the
# two were converged, `1.5m` and `10m30s` were green in the guard and died here
# with `1.5 * 60 : syntax error` and `10m30: value too great for base` — errors
# that name nothing anybody can act on. Widening one side means widening both.
GO_TEST_TIMEOUT := 15m
GO_TEST_TOTAL_WARN := 5m

# ── LOCAL RUNS ARE LIMITED BY OC_LOCAL_TEST_WORKERS (default 4) ────────────
# Several agents share one dev machine, and an uncapped `go test` takes every
# core. GOMAXPROCS is the one knob that reaches both halves: the go command
# derives its default -p (how many packages build and test at once) from it,
# and every test binary inherits it as its own thread limit and -parallel
# default. frontend/local-test-workers.ts reads the same variable.
# On CI (`CI` non-empty — GitHub Actions always sets it) nothing is exported:
# cloud parallelism stays exactly what it was, by owner ruling.
# A malformed value fails the recipe rather than silently running uncapped.
test-go: build-embed-assets
	@$(P) \
	GO="$$(oc_go)"; \
	if [[ -z "$${CI:-}" ]]; then \
	  workers="$${OC_LOCAL_TEST_WORKERS:-4}"; \
	  if [[ ! "$$workers" =~ ^[1-9][0-9]*$$ ]]; then \
	    echo "FAIL — OC_LOCAL_TEST_WORKERS must be a positive integer, got '$$workers'." >&2; \
	    exit 1; \
	  fi; \
	  export GOMAXPROCS="$$workers"; \
	  echo "[test-go] local run: GOMAXPROCS=$$workers (OC_LOCAL_TEST_WORKERS; unset CI)"; \
	fi; \
	dur_s() { \
	  local v="$$1" n="$$2"; \
	  if [[ "$$v" =~ ^(0|[1-9][0-9]*)m$$ ]]; then echo $$(( $${BASH_REMATCH[1]} * 60 )); \
	  elif [[ "$$v" =~ ^(0|[1-9][0-9]*)s$$ ]]; then echo "$${BASH_REMATCH[1]}"; \
	  else \
	    echo "FAIL — $$n '$$v' must be <N>m or <N>s with an integer N." >&2; \
	    echo "       go itself accepts more (1h, 1.5m, 10m30s, 08m); this recipe and" >&2; \
	    echo "       bin/tests/go-test-timeout-guard.sh deliberately share ONE" >&2; \
	    echo "       narrower semantics, so that a green guard implies a runnable" >&2; \
	    echo "       recipe. Widen both or neither." >&2; \
	    return 1; \
	  fi; \
	}; \
	limit_s="$$(dur_s "$(GO_TEST_TIMEOUT)" GO_TEST_TIMEOUT)"; \
	warn_s="$$(dur_s "$(GO_TEST_TOTAL_WARN)" GO_TEST_TOTAL_WARN)"; \
	total=0; \
	for gomod in cli/*/go.mod server/*/go.mod shared/go.mod frontend/channelwasm/go.mod; do \
	  [[ -f "$$gomod" ]] || continue; \
	  dir="$$(dirname "$$gomod")"; \
	  echo "[test-go] go test -count=1 -timeout $(GO_TEST_TIMEOUT) $$dir"; \
	  started=$$(date +%s); \
	  (cd "$$dir" && "$$GO" test -count=1 -timeout $(GO_TEST_TIMEOUT) ./...); \
	  elapsed=$$(( $$(date +%s) - started )); \
	  total=$$(( total + elapsed )); \
	  echo "[test-go] $$dir finished in $${elapsed}s (per-package limit $${limit_s}s, running total $${total}s)"; \
	  if [[ $$(( elapsed * 3 )) -ge $$(( limit_s * 2 )) ]]; then \
	    echo "⚠️  [test-go] $$dir used $${elapsed}s — OVER TWO THIRDS of the $${limit_s}s per-package limit ($(GO_TEST_TIMEOUT))."; \
	    echo "⚠️  [test-go] This round is still GREEN. That is the point: the warning is meant to arrive"; \
	    echo "⚠️  [test-go] while the cell is passing, not on the round it finally dies."; \
	    echo "⚠️  [test-go] Raising GO_TEST_TIMEOUT is NOT free — read its comment in the Makefile: go's"; \
	    echo "⚠️  [test-go] limit must stay strictly under the go-checks job's timeout-minutes in ci.yml."; \
	  fi; \
	done; \
	echo "[test-go] all modules finished in $${total}s total (warn at $${warn_s}s = $(GO_TEST_TOTAL_WARN))"; \
	if [[ $$total -ge $$warn_s ]]; then \
	  echo "⚠️  [test-go] TOTAL $${total}s across all modules is at or past the $${warn_s}s ($(GO_TEST_TOTAL_WARN)) line."; \
	  echo "⚠️  [test-go] Every module PASSED and no timeout fired — that is exactly the failure this"; \
	  echo "⚠️  [test-go] warning exists for. The go-checks job in .github/workflows/ci.yml has a"; \
	  echo "⚠️  [test-go] timeout-minutes ceiling, and green time counts against it just as timed-out"; \
	  echo "⚠️  [test-go] time does. When the sum reaches that ceiling GitHub cancels the cell with NO"; \
	  echo "⚠️  [test-go] goroutine dump and no name for what was slow — the un-diagnosable death that"; \
	  echo "⚠️  [test-go] GO_TEST_TIMEOUT exists to avoid, arriving by the one route GO_TEST_TIMEOUT"; \
	  echo "⚠️  [test-go] cannot see, because no single module ever approached its own limit."; \
	  echo "⚠️  [test-go] Make the suite faster, or split the cell. Raising GO_TEST_TOTAL_WARN only"; \
	  echo "⚠️  [test-go] moves the alarm; bin/tests/go-test-timeout-guard.sh keeps GO_TEST_TOTAL_WARN"; \
	  echo "⚠️  [test-go] plus GO_TEST_TIMEOUT under the ceiling, so that a hung run still has room to"; \
	  echo "⚠️  [test-go] print its goroutine dump before GitHub cancels the cell."; \
	fi; \
	$(DONE)

test-system-interaction-examples:
	@$(P) \
	GO="$$(oc_go)"; \
	echo "[test-system-interaction-examples] system_interaction.md ocagent subcommands"; \
	OC_GO="$$GO" bash bin/tests/system-interaction-examples.sh; \
	$(DONE)

# vitest runs in jsdom, which applies no layout engine — see test-frontend-ct for
# the half this one is structurally blind to.
test-frontend-unit: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[test-frontend-unit] vitest run (frontend unit suite)"; \
	(cd frontend && "$$NPM" run --silent test); \
	$(DONE)

# `test:ct` is TWO Playwright configs: the CT visual guards against a dev server,
# then the paint guards against a REAL `vite build` output served over HTTP. The
# build is part of the check, not setup.
#
# Browser resolution: point Playwright at the machine's shared cache explicitly
# rather than relying on default discovery (minimal-PATH callers). The install
# probe's `|| true` keeps an offline run from failing on the probe; a genuinely
# absent browser then fails the test run itself — never a silent skip.
#
# If a CT guard reddens on a runner and is green on a dev Mac, look at the font
# environment first (visual-guards/fonts/install-on-linux.sh sets up a Linux
# runner's). NEVER loosen the threshold.
test-frontend-ct: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[test-frontend-ct] real-browser CT layout guards + paint guards"; \
	if [[ "$$(uname -s)" == Darwin ]]; then cache="$$HOME/Library/Caches"; else cache="$${XDG_CACHE_HOME:-$$HOME/.cache}"; fi; \
	export PLAYWRIGHT_BROWSERS_PATH="$${PLAYWRIGHT_BROWSERS_PATH:-$$cache/ms-playwright}"; \
	(cd frontend && npx --no-install playwright install chromium webkit >/dev/null 2>&1 || true); \
	(cd frontend && "$$NPM" run --silent test:ct); \
	$(DONE)

# The full HTTP-only behaviour suite: boots a throwaway ocserverd on a
# kernel-assigned port against a throwaway SQLite, runs the suite, tears down.
# It builds ocserverd from source, so it needs the staged embed too.
# run.sh shells out to a BARE `go`, hence the PATH prefix and GOTOOLCHAIN.
test-conformance: build-embed-assets
	@$(P) \
	GO="$$(oc_go)"; \
	echo "[test-conformance] full black-box behaviour suite (isolated ocserverd)"; \
	if ! GOTOOLCHAIN="$${GOTOOLCHAIN:-auto}" PATH="$$(dirname "$$GO"):$$PATH" conformance/run.sh --target go; then \
	  echo "FAIL — conformance suite went red: the frozen wire drifted from live behaviour"; \
	  echo "(manifest/spec/RBAC) or a behaviour pin broke."; \
	  echo "Reproduce: bash conformance/run.sh --target go"; \
	  exit 1; \
	fi; \
	$(DONE)

# ===========================================================================
# scan
# ===========================================================================

# A HARD gate over TRACKED files. .gitignore already excludes these, but a
# `git add -f` or an edited .gitignore can slip junk in; this re-checks what is
# ACTUALLY tracked, independent of .gitignore.
scan-tracked-paths:
	@$(P) \
	source bin/lib/tracked-path-denylist.sh; \
	echo "[scan-tracked-paths] tracked-file path denylist"; \
	hits="$$(tracked_path_denylist_hits)"; \
	if [[ -n "$$hits" ]]; then \
	  echo "FAIL — forbidden files are tracked (path denylist):"; \
	  printf '  %s\n' $$hits; \
	  echo "remove with: git rm --cached <file>   (and confirm .gitignore covers it)"; \
	  exit 1; \
	fi; \
	$(DONE)

# The other half of hygiene: file CONTENTS. `dir` scans the tree, --config pins
# the allowlist policy. A missing .gitleaks.toml is a refusal, not a default-rule
# scan reported as a pass.
scan-secrets:
	@$(P) \
	GITLEAKS="$$(oc_gitleaks)"; \
	[[ -f .gitleaks.toml ]] || { echo "FAIL — .gitleaks.toml missing — refusing to scan with default rules and call it a pass" >&2; exit 1; }; \
	echo "[scan-secrets] gitleaks content scan"; \
	"$$GITLEAKS" dir . --no-banner --config .gitleaks.toml; \
	$(DONE)

# The one owner-approved committed binary (the TCC identity anchor). Its manifest
# binds a reviewable source snapshot to the checked-in executable, so this fails
# closed whenever the source moves without an explicit binary refresh. Its own
# cell in the cloud on owner's ruling.
scan-tcc-anchor:
	@$(P) \
	echo "[scan-tcc-anchor] bin/check-officraft-dist"; \
	[[ -x bin/check-officraft-dist ]] || { echo "FAIL — bin/check-officraft-dist missing or not executable (renamed? then this check stopped running)"; exit 1; }; \
	bin/check-officraft-dist; \
	$(DONE)

# ===========================================================================
# drift — regenerate a committed artifact, require it back byte-identical
# ===========================================================================
#
# ⚠️ THIS CLASS IS THE TOOLCHAIN-SENSITIVE ONE. Every gate here asserts
# "regenerating produces byte-identical output", so a generator that behaves
# differently on a different Node/Go build reddens while the CODE IS FINE. That
# is why the workflow pins go + node to the dev machine's exact versions; loosen
# those pins and this class is where it breaks first.

# The wire-freeze gate on the SERVER's REST surface. ocapi_gen.go is a COMMITTED
# generated artifact; a spec change landed without re-running bin/gen-ocapi (or a
# hand-edit of the generated file) compiles fine and ships a drifted wire.
# Regenerate to a temp file — the committed file is never touched.
# The .go suffix on the temp file and the PATH prefix were one-per-copy before
# T-4d88; this keeps both.
drift-ocapi:
	@$(P) \
	GO="$$(oc_go)"; \
	echo "[drift-ocapi] regenerate ocapi_gen.go from spec/openapi.json + diff committed"; \
	fresh="$$(mktemp -t oc-fresh-ocapi.XXXXXX.go)"; \
	PATH="$$(dirname "$$GO"):$$PATH" bin/gen-ocapi "$$fresh" >/dev/null; \
	if ! diff -u server/ocserverd/ocapi_gen.go "$$fresh"; then \
	  echo "FAIL — gen-ocapi drift: server/ocserverd/ocapi_gen.go is STALE vs spec/openapi.json."; \
	  echo "wire 已凍結 (M1): spec-first — if the spec change IS approved, regenerate + commit:"; \
	  echo "  bash bin/gen-ocapi && git add server/ocserverd/ocapi_gen.go"; \
	  rm -f "$$fresh"; \
	  exit 1; \
	fi; \
	rm -f "$$fresh"; \
	$(DONE)

# The wire-freeze gate on the MCP tool surface. spec/mcp-catalog.json is what
# ocserverd serves verbatim from tools/list, and it was HAND-maintained until
# T-2590 — spec/mcp.md §5 said so in one paragraph while §4 required the catalog
# to be derived, which is two rules for one file and therefore no rule at all.
# It is now a COMMITTED GENERATED artifact: bin/gen-mcp-catalog renders it from
# the x-mcp metadata on each spec/openapi.json operation, and this gate requires
# the render to come back BYTE-IDENTICAL to the committed bytes.
#
# 🔴 THIS IS NOT THE SAME CHECK AS bin/tests/mcp-catalog-generator.sh, and
# neither replaces the other. That guard drives the GENERATOR against mutated
# inputs (does it still refuse a lie?); this gate asserts the COMMITTED FILE has
# not drifted from its source. A generator that is provably correct still leaves
# a stale catalog on disk if nobody re-runs it, and that stale file is what the
# wire serves.
# Regenerate to a temp file — the committed file is never touched.
drift-mcp-catalog:
	@$(P) \
	echo "[drift-mcp-catalog] regenerate spec/mcp-catalog.json from spec/openapi.json x-mcp + diff committed"; \
	fresh="$$(mktemp -t oc-fresh-mcp-catalog.XXXXXX.json)"; \
	bin/gen-mcp-catalog "$$fresh" >/dev/null; \
	if ! diff -u spec/mcp-catalog.json "$$fresh"; then \
	  echo "FAIL — gen-mcp-catalog drift: spec/mcp-catalog.json is STALE vs spec/openapi.json or docs/design/shared-values.json."; \
	  echo "wire 已凍結 (M1): the MCP tool surface is spec-first — if the spec change IS approved, regenerate + commit:"; \
	  echo "  bin/gen-mcp-catalog && git add spec/mcp-catalog.json"; \
	  rm -f "$$fresh"; \
	  exit 1; \
	fi; \
	rm -f "$$fresh"; \
	$(DONE)

# routes_gen.go is the route table rendered from spec/openapi.json. A stale one
# can still compile and serve a route set, or MCP names, the spec no longer has.
# The generator also fails on an auth entry in routes.go whose operation left
# the spec, which the Go compiler cannot catch.
# Regenerate to a temp file — the committed file is never touched.
drift-routes:
	@$(P) \
	echo "[drift-routes] regenerate server/ocserverd/routes_gen.go from spec/openapi.json + diff committed"; \
	fresh="$$(mktemp -t oc-fresh-routes.XXXXXX.go)"; \
	if ! bin/gen-routes "$$fresh" >/dev/null; then rm -f "$$fresh"; exit 1; fi; \
	if ! diff -u server/ocserverd/routes_gen.go "$$fresh"; then \
	  echo "FAIL — gen-routes drift: server/ocserverd/routes_gen.go is STALE vs spec/openapi.json."; \
	  echo "regenerate + commit:"; \
	  echo "  bin/gen-routes && git add server/ocserverd/routes_gen.go"; \
	  rm -f "$$fresh"; \
	  exit 1; \
	fi; \
	rm -f "$$fresh"; \
	$(DONE)

# The wire-freeze gate on the SSE topic vocabulary. spec/sse-topics.json is a
# COMMITTED GENERATED artifact rendered from hub.go's `sseTopics` — the map the
# publish seam actually consults — and it is what the conformance suite reads to
# know the closed set. Stale, it describes a vocabulary the server no longer has,
# and every consumer's coverage confrontation goes green against the wrong list.
#
# 🔴 spec/sse.md IS NOT IN THIS GATE. §3.1's table is HAND-WRITTEN and stays that
# way (owner's call): a topic change means hub.go + bin/gen-sse-topics + editing
# that table yourself. This gate binds the JSON to the code, nothing else.
# Regenerate to a temp file — the committed file is never touched.
drift-sse-topics:
	@$(P) \
	GO="$$(oc_go)"; \
	echo "[drift-sse-topics] regenerate spec/sse-topics.json from hub.go sseTopics + diff committed"; \
	fresh="$$(mktemp -t oc-fresh-sse-topics.XXXXXX.json)"; \
	PATH="$$(dirname "$$GO"):$$PATH" bin/gen-sse-topics "$$fresh" >/dev/null; \
	if ! diff -u spec/sse-topics.json "$$fresh"; then \
	  echo "FAIL — gen-sse-topics drift: spec/sse-topics.json is STALE vs server/ocserverd/hub.go."; \
	  echo "the closed SSE topic set is CODE-first — regenerate + commit (and update spec/sse.md §3.1 BY HAND):"; \
	  echo "  bin/gen-sse-topics && git add spec/sse-topics.json"; \
	  rm -f "$$fresh"; \
	  exit 1; \
	fi; \
	rm -f "$$fresh"; \
	$(DONE)

# The values the frontend shares with ocserverd are written once, in Go, and
# rendered by bin/gen-shared-values into three committed files. Stale, the
# cockpit and the conformance suite enforce numbers and lists the server no
# longer has, and nothing else notices. Regenerate to a temp dir and diff; the
# committed files are never touched.
drift-shared-values:
	@$(P) \
	GO="$$(oc_go)"; \
	echo "[drift-shared-values] regenerate the shared values from server/ocserverd + diff committed"; \
	fresh="$$(mktemp -d -t oc-fresh-shared-values.XXXXXX)"; \
	PATH="$$(dirname "$$GO"):$$PATH" bin/gen-shared-values "$$fresh" >/dev/null; \
	stale=0; \
	for rel in docs/design/shared-values.json frontend/src/lib/sharedValues.generated.ts docs/design/api-error-envelope.codes.json; do \
	  diff -u "$$rel" "$$fresh/$$(basename "$$rel")" || stale=1; \
	done; \
	rm -rf "$$fresh"; \
	if [ "$$stale" -ne 0 ]; then \
	  echo "FAIL — gen-shared-values drift: a committed output is STALE vs server/ocserverd."; \
	  echo "regenerate + commit: bin/gen-shared-values && git add docs/design/shared-values.json frontend/src/lib/sharedValues.generated.ts docs/design/api-error-envelope.codes.json"; \
	  exit 1; \
	fi; \
	$(DONE)

# The wire-freeze gate on the CLIENT surface: feed the FROZEN spec through the
# SAME generator the committed schema was made with.
drift-schema-ts: build-frontend-deps
	@$(P) \
	echo "[drift-schema-ts] regenerate schema.ts from spec/openapi.json + diff committed"; \
	fresh="$$(mktemp -t oc-fresh-schema.XXXXXX)"; \
	(cd frontend && npx --no-install openapi-typescript "$(ROOT)/spec/openapi.json" -o "$$fresh"); \
	if ! diff -u frontend/src/api/generated/schema.ts "$$fresh"; then \
	  echo "FAIL — contract drift: frontend/src/api/generated/schema.ts is STALE vs spec/openapi.json."; \
	  echo "regenerate + commit: (cd frontend && npm run gen:api)"; \
	  rm -f "$$fresh"; \
	  exit 1; \
	fi; \
	rm -f "$$fresh"; \
	$(DONE)

# themes/<id>.theme.json is the single source of the built-in themes' colours;
# the --color-* declarations in theme.css's built-in blocks are GENERATED from it.
drift-builtin-themes: build-frontend-deps
	@$(P) \
	NPM="$$(oc_npm)"; \
	echo "[drift-builtin-themes] regenerate theme.css built-in colours from themes/*.theme.json + diff committed"; \
	fresh="$$(mktemp -t oc-fresh-theme-css.XXXXXX)"; \
	(cd frontend && GEN_BUILTIN_THEMES_OUT="$$fresh" "$$NPM" run --silent gen:builtin-themes >/dev/null); \
	if ! diff -u frontend/src/styles/theme.css "$$fresh"; then \
	  echo "FAIL — built-in theme drift: frontend/src/styles/theme.css is STALE vs themes/*.theme.json."; \
	  echo "regenerate + commit: (cd frontend && npm run gen:builtin-themes && npm run gen:tokens)"; \
	  rm -f "$$fresh"; \
	  exit 1; \
	fi; \
	rm -f "$$fresh"; \
	$(DONE)

# styles/theme.css is the single token contract; the user-theme validators read a
# GENERATED whitelist of its --color-* names (T-16a1 P2).
drift-theme-tokens: build-frontend-deps
	@echo "[drift-theme-tokens] regenerate from theme.css + diff committed (T-16a1 P2)"
	@$(call REGEN_PAIR_GATE,theme-token whitelist,gen:tokens,frontend/src/styles/themeTokens.generated.ts,server/ocserverd/theme_colornames_gen.go); \
	$(DONE)

# locales/en.ts is the single message-code contract; the wording-overlay
# validators read a GENERATED whitelist of its leaf-string key paths (T-16a1 P3).
drift-message-keys: build-frontend-deps
	@echo "[drift-message-keys] regenerate from locales/en.ts + diff committed (T-16a1 P3)"
	@$(call REGEN_PAIR_GATE,message-key whitelist,gen:msgkeys,frontend/src/i18n/messageKeys.generated.ts,server/ocserverd/message_keys_gen.go); \
	$(DONE)

# The shipped glossary (seeds/term_glossary.md) is
# GENERATED from i18n/termAliases.ts and the zh/en dictionaries.
drift-term-aliases: build-frontend-deps
	@echo "[drift-term-aliases] regenerate from i18n/termAliases.ts + locales + diff committed"
	@$(call REGEN_PAIR_GATE,term-alias table,gen:termaliases,spec/term-aliases.json,seeds/term_glossary.md); \
	$(DONE)

# themeFonts.source.json is the single font contract; the theme-bundle `fonts`
# validators read a GENERATED whitelist of its --font-* names and its closed
# safe-family stack set (T-16a1 P4).
drift-fonts: build-frontend-deps
	@echo "[drift-fonts] regenerate from themeFonts.source.json + diff committed (T-16a1 P4)"
	@$(call REGEN_PAIR_GATE,font whitelist,gen:fonts,frontend/src/styles/themeFonts.generated.ts,server/ocserverd/theme_fonts_gen.go); \
	$(DONE)

# The keys the station and ocwarden check a release with come from
# frontend/frame/keys.js. Stale, a new key would sign releases nobody installs.
drift-release-keys:
	@echo "[drift-release-keys] regenerate shared/release_keys_gen.go from frontend/frame/keys.js + diff committed"
	@if ! node frontend/scripts/gen-release-keys.mjs /dev/stdout | diff -u shared/release_keys_gen.go -; then \
	  echo "FAIL — shared/release_keys_gen.go is STALE vs frontend/frame/keys.js."; \
	  echo "regenerate + commit: node frontend/scripts/gen-release-keys.mjs && git add shared/release_keys_gen.go"; \
	  exit 1; \
	fi; \
	$(DONE)

# server/ocserverd/migration.lock is a COMMITTED GENERATED artifact, and it is
# the only thing that turns two branches adding a migration into a git CONFLICT
# instead of a clean merge. A lock left stale describes a set of migrations that
# no longer exists, and it stops colliding — silently, because nothing about a
# stale lock fails to compile.
#
# The regeneration and the comparison are TWO MODES OF ONE SUBCOMMAND
# (`ocserverd migration-lock --write` / `--check`), not two programs. The
# enumeration reads the go:embed FS the server hands goose and AST-walks package
# main; a checker with its own copy of that would be validating a corpus that was
# never written, and would stay green while doing it. Hence no temp file and no
# diff here — the check IS the byte comparison, made against the same render the
# writer uses.
#
# 🔴 THIS IS NOT bin/check-released-migrations AND NEITHER REPLACES THE OTHER.
# Regenerating the lock makes THIS gate go green even when what was regenerated
# was an edit to an already-shipped migration — the lock now honestly describes
# the tree, which is all it ever claimed. The rule that the edit was not allowed
# needs a baseline, and that is the other target.
drift-migration-lock:
	@$(P) \
	GO="$$(oc_go)"; \
	echo "[drift-migration-lock] bin/check-migration-lock (migration.lock vs this tree)"; \
	[[ -x bin/check-migration-lock ]] || { echo "FAIL — bin/check-migration-lock missing or not executable (renamed? then this check stopped running)"; exit 1; }; \
	PATH="$$(dirname "$$GO"):$$PATH" bin/check-migration-lock; \
	$(DONE)

# The other half of the migration rules, and the one that needs a BASELINE: a
# migration numbered at or below what origin/main already declares must not be
# added, edited, renamed or deleted. Shaped like the gates above because it is
# their neighbour in subject, but it is not a drift gate — it regenerates
# nothing and compares against git, not against a generator.
#
# ⚠️ IT NEEDS origin/main. The script refuses (non-zero) when it cannot resolve
# one rather than reporting a pass, so the cell running it needs actions/checkout
# with `fetch-depth: 0` — that line is load-bearing, not hygiene.
check-released-migrations:
	@$(P) \
	echo "[check-released-migrations] no migration at or below origin/main's maximum was touched"; \
	[[ -x bin/check-released-migrations ]] || { echo "FAIL — bin/check-released-migrations missing or not executable (renamed? then this check stopped running)"; exit 1; }; \
	bin/check-released-migrations; \
	$(DONE)
