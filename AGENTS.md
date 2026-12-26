# OffiCraft — rules for coding agents

This file is read by coding agents (Claude Code, Codex) working in this repo.

⚠️ Claude Code skips every AGENTS.md in a session, silently, when any CLAUDE.md, CLAUDE.local.md or .claude/CLAUDE.md exists in the working directory or any directory above it (including outside the repo; the user-wide ~/.claude/CLAUDE.md does not count). Do not add any of those files anywhere in this repo, and check the machine's parent directories when an agent seems to ignore these rules.

## How to use this file

This file holds only repo-wide invariants and working limits that the code does not make obvious. Rules for `server/`, `cli/`, `frontend/`, `conformance/` and `e2e_test/` are in the `AGENTS.md` of each folder; `frontend/.claude/rules/` loads by its `paths:` conditions. Do not copy folder details or frequently changing lists here.

`.claude/rules/` with `paths:` is the chosen on-demand loading boundary. `@import` does not save context; do not replace this split with another one.

**Before you write code or tests, split work into pull requests, or edit a workflow, read the matching section of [development-rules.md](docs/dev/development-rules.md).**

"Owner" means the project owner. When a rule needs the owner's approval, ask in an issue or in the pull request, and wait for the answer.

## Core invariants

1. **Own identity, no borrowed authority.** Agents and wardens use only their own scoped token. The owner token is never lent out, and a warden never performs an agent's own actions for it. If a design borrows higher authority or goes around a governance check, stop and ask the owner.

2. **Reference boundary.** Identity, auth, scope and governance follow the behaviour fixed by the existing server code and `conformance/`. Presence and lifecycle follow OffiCraft's own state model. Do not mix the two models.

3. **State sources are layered.** Durable intent (`desired_state`, role, machine intent) lives in the DB. Online is a projection of the live SSE connection that the member or warden itself holds; never derive it from a DB flag, another party's report, a session or a pid. `waking` and `stopping` are derived from connection facts and time anchors.

   Members and wardens share one online check. The server decides when a member starts and stops; the warden only executes. `presence_state()` is the only place that turns lifecycle into a visual state; do not build another in a screen or service. There is no automatic relocation: to change machines, take the member offline, change the intent, then bring it online. The authority is `docs/design/state-model.md`.

4. **One authorization model.** Caller identity always comes from `sub` in the verified token. `member_id` and `agent_id` name only the target, never the caller. One resolver classifies principals. Each route declares its minimum `requires` in `server/ocserverd/routes.go`; handlers must not work out permissions on their own.

   Only the owner and admin agents may perform governance operations; a normal agent may perform only the self-operations it is authorized for. Writes to per-role documents (Insight), for one's own role or another, follow this same model. A worker with no role must not gain write access through an empty string. Read access is not widened because of who the caller is. A warden is not a governance principal. Every route must pass the fail-closed assertion at registration during boot. "No agent knows this route yet" is not a security boundary for a missing or unknown floor.

5. **The server owns tokens.** The server decides which member to start, mints its token and hands it to the warden with the work. Wardens and agents never mint, self-bootstrap or decide auth. The remaining pull-bootstrap code is not the design goal; read the related spec before changing it.

6. **Documents change with the code.** Update documents that describe design intent together with the code, and handle the related documents when you delete legacy code.
   - When a document and the code disagree, do not assume the document is outdated, and do not settle it by preference: check the authoritative source first. Beyond that, follow "When sources conflict" in [What is expected of you](seeds/system_interaction.md#1-what-is-expected-of-you); in this repo you ask the owner in an issue or the pull request, not with a card.
   - Before you change a statement or contract, find every other representation of the same fact (generated files, schema, DTOs, tests, seeds, public documents). Point them at one canonical source where possible. Update copies that must stay in the **same commit**, and check them from each reader's entry point.
   - One source, by how far apart the readers are. In one language, share a library (Go: the root `shared/` module); do not generate copies. Across languages, one source generates each language's file; generated files are committed, say in their first lines that they are generated and must not be edited, and have a `make drift-*` target that fails when they are stale. Use a comparison check only when one source is impossible, and write down why ([Where tests go](docs/dev/development-rules.md#where-tests-go)); the ones that exist are under [Copies with no single source](#copies-with-no-single-source).
   - ⚠️ **Do not write quantities that drift into prose** (counts, numbering, lists, versions). Point at the source that produces them.

7. **Review the full manifest.** Before every push, check each added, deleted and moved file in `git diff --stat` / `git show --stat`. Stop and investigate any file whose purpose you cannot explain. This catches secrets, temporary files and scratch files. The path denylist and the secret scan are hard defences; this human check still comes first.

8. **Staff and outsource members work the same.** Features, logic and screens are the same for both by default. Make a difference only when the mechanism cannot support sameness or would fail, and write down why. "Outsource members leave soon" and "it is less useful for them" are not reasons. Members who have left the roster are exempt.
   - A decision that both use must be one piece of code that both call. Access that really differs (tables, locks, write-back, publishing) may be separate. Two copies of a decision kept equal by side-by-side tests are not shared code. Do not split first and merge later.
   - Before you hand in the change, be able to say which places are really the same code and which only make the same decision.

9. **Review checklist.** Check every change before it lands, in addition to rule 7. If any point fails, block the change until it is resolved.
   - (a) No legacy code or outdated document that should have been removed is left behind.
   - (b) The change is not built on an outdated or wrong concept.
   - (c) Documents for the changed code are updated in the same change (rule 6). **A change to anything agents interact with (MCP tools, the `ocagent` CLI, a procedure agents follow) must update `seeds/` in the same batch.** Agents know only what the seeds teach, so otherwise they cannot see the new ability. This is an owner ruling.
   - (d) Any mismatch between document and code was handled by rule 6, not settled by the author's own choice.
   - (e) No document gains, or keeps, a list of which gates exist or where they run (rule 6).
   - (f) Every other representation of a changed fact is updated or points to the canonical source (rule 6).
   - (g) New and changed comments follow [Comments](#comments). Block comments that only restate the code. Human review is the standard here; do not add a scanning guard for it.

## Repo-wide conventions

- The folder, Go module or package, and binary of an executable or importable unit share one name. The `ocagent` command shim and the `com.officraft.ocwarden` launchd label are two separate interface contracts; changing one means updating the host side too.
- The repo holds only files with a lasting use: for every file, you must be able to say which program, test, build step or reader will keep using it. What a task produces along the way (one-off scripts, measurement output, working notes, review or mutant reports, screenshots, drafts) goes in the task's own working directory or its Task Artifacts, not in a commit. File names and paths carry no task id; a file that exists only for one task has no reader once that task ends.
- A new server endpoint starts in `spec/openapi.json` (spec-first rule below). Run `bin/gen-ocapi` and `bin/gen-routes`, which generate the handler interface and the route table; then add the route's one auth entry in `server/ocserverd/routes.go` (the build fails until you do), the handler and a test.
- New fields on public DTOs are optional by default. Ask the owner before you break compatibility. For categories that will grow, read [Growing categories in DTOs](docs/dev/development-rules.md#growing-categories-in-dtos).
- A state or action name must show where the state goes and who causes it: name an action after the state it causes (`mark_task_done`), and an intermediate state after its next stop (`ready_for_done`). Do not use one word for different things at two levels. On a rename, remove the old name; never keep both.
- `github.com/bytemare/opaque` and the crypto packages it brings in are pinned. Never upgrade them, automatically or along with another dependency, until the owner has seen the source diff and agreed. **Before you change any Go dependency, read [Pinned crypto packages](docs/dev/development-rules.md#pinned-crypto-packages)**: Go can raise them without telling you.
- Intervals that control how often something is checked or retried are settings-page parameters by default, with a default and an allowed range, not constants in the code. The proposal states the default, the range and the reason for the default.
- With `set -o pipefail`, a pipeline whose last command exits early (`grep -q`, `grep -m`, `head`, `awk '…exit'`) can return 141 and read as "not found", only sometimes. Test presence with `grep -c … >/dev/null` or without a pipeline. Read [Pipelines under pipefail](docs/dev/development-rules.md#pipelines-under-pipefail) before you use `$(… | head -1)`.
- In commit messages, `[why]` gives the motive and `[how]` the key change. `Co-Authored-By` names the model that really did the work; never use a false name.

## Copies with no single source

These facts are written in more than one place because one source is impossible. Change every copy in the same commit. Anything not listed here gets one source (rule 6).

- **Workflow `needs` lists** in `.github/workflows/ci.yml`. GitHub Actions has no wildcard for "every other job", so the notify-on-red job, `auto-beta` and each release step before it name the jobs they wait for one by one. `auto-beta` must not need the notify job: the two would form a `needs` cycle and GitHub would start no job.
- **The ocagent build stamp.** `bin/build-bindist` names `main.buildSHA` as text in a `-ldflags -X` flag, which the compiler never checks, and an unstamped ocagent looks like any dev build.
- **The signed lists of a release.** `frontend/scripts/sign-file-list.mjs` writes them; `shared/signed_files.go` (station and ocwarden) and `verify-file-list.mjs` (`bin/release`) each read them with code of their own, so that a mistake in one shows. Every installed station and machine checks the lists of later releases, so the format cannot change.
- **The release mark of ocwarden.** `bin/build-bindist` names `main.signedRelease` as text in a `-ldflags -X` flag, like the stamp above; an ocwarden without it takes unsigned updates.
- **Theme name validation.** The server and the cockpit judge names with their own runtime's Unicode category tables (Go's `unicode`, the JS engine's `\p{…}`), which can differ after a Unicode version change. The server is the authority.
- **Conformance's frozen wire files.** `conformance/routes_manifest.json` and `spec/openapi.json` are both hand-written and change only spec-first through the owner. The manifest carries each route's `requires`, which the spec does not, and conformance may not read server code. The error-code table is not such a copy: conformance reads the file generated from the server.
- **README install commands.** `README.md` shows them to GitHub readers, `docs/guide/install.md` to readers in the cockpit and through `get_doc`.
- **Namespace derivation in shell.** Shell cannot import Go, and uninstall must find the namespace before any binary is downloaded, so `bin/install.sh` and `bin/ocserver` keep their own copy of `shared/namespace.go`.
- **The password join.** `frontend/channelwasm/joinproto` (browser) and `server/ocserverd/channel_join_proto.go` (station) each write the join's transcript, key derivation and sealing, as the two ends of one protocol; the names they use come from `shared/channel.go`. Committed vectors in `frontend/channelwasm/joinproto/testdata/` show each end still works with the other.
- **The console frame's interface.** The head comment of `frontend/frame/sw.js` states it: the signed manifest, the paths it is fetched from, the `ocFrame` argument, and the address of the frame's own page. A published frame meets every later release, so it cannot change. `frontend/scripts/sign-console-bundle.mjs` with `console-file-list.mjs` and `console-bundle-files.mjs` (signer), `server/ocserverd/console_bundle.go` (server), `frontend/public/sw.js` (the worker the frame runs) and `frontend/src/consoleShell/station.ts` (the frame's address) must keep to it.
- **Comparison side addresses in the cockpit.** `shared/diffaddr.go` owns how one side of a comparison is spelled and the compare URL's names, for the server and `ocagent` alike; the cockpit parses the same address out of the page URL in TypeScript (`frontend/src/lib/diffLink.ts`). Both are tested against `bin/tests/fixtures/diff-side-addresses.tsv`, and the cockpit's URL names against the Go source.

## Comments

Let the code speak first; do not restate what code and names already say. Keep only three kinds: a **reason** the code cannot show; a **trap warning** (what breaks if this changes, when nobody would notice soon, including "this is an owner ruling, do not change it"); and an **outside effect** (screen, API spec, bill). Do not write ticket numbers, history or long design discussion; those go in the commit or pull request. Comments that programs read (guard markers, `//go:` directives, `//nolint`) are not prose; do not delete them. Do not copy the style of existing long comments.

## Verification, CI and release

- **Check the source of truth.** Verify any "done", "works" or "X is the case now" against git, real output or CI. An exit code or a tool's success reply alone is not acceptance. Compare with `origin/main`, not a stale local `main`.
- **Wire changes are spec-first.** Change `spec/openapi.json` first and have the owner review it, then regenerate. `spec/mcp-catalog.json` is generated; never edit it by hand. Conformance closes the behaviour side. Commands: [docs/dev/README.md](docs/dev/README.md), 〈wire freeze〉.
- **Commands that users paste.** Install, reinstall, uninstall and upgrade commands contain only a URL and parameters; all logic goes in the downloaded script. If you change such a command, or what the script does on a user's computer, show the owner the exact full command users will see and the script diff, and get approval before merge.
- **Full and named CI pass differently.** Full `bash bin/ci.sh` passes only with rc 0 **and** a last line of exactly `[ci] all green`. `bash bin/run-checks.sh <target>...` is judged by each named target's own completion marker, not by the full-run marker. The targets are defined by `bin/lib/ci-round.txt` (the only place that lists which checks exist) and the named targets in `Makefile`; do not copy the list into a document.
- **Actions guards are the executable authority.** Do not list job names, counts or gate mappings in documents. A job must never use `continue-on-error` to look successful. Before you edit `.github/workflows/`, read [Workflow files](docs/dev/development-rules.md#workflow-files).
- **Changes land through a pull request.** Branch from `origin/main`, run the local checks related to your change, push the branch, open the PR, then read back that the branch and checks are right. Never push directly to protected `main`. The full cloud round on the PR decides whether it can merge; a local pass cannot replace it. After a rebase, update with `git push --force-with-lease` (bare `--force` is forbidden) and get a new cloud result. A green PR or `main` is not deployed: deployment goes through a release and is verified from the version source of truth.
- **A release reads a CI verdict that nothing can skip.** `bin/release` builds, packages, uploads and tags nothing unless the Actions run for that exact commit shows every gate job as `success`; an unreadable verdict counts as failure. No flag or environment variable turns this off, and `--dry-run` and `--no-settle` are not bypasses. Outside Actions there is no verdict: it prints a warning and continues, a cost the owner explicitly accepted. Nothing is published without the signed lists of the console, the member programs and the release's files, whose key only the signing jobs are given; without them only a `publish --dry-run` runs. Read [docs/dev/README.md](docs/dev/README.md), 〈發版指令〉, before you change `bin/release` or the permissions of a release job.
- **One CI round per clone.** Run only one `bin/ci.sh` at a time in a clone; use another clone for parallel rounds. Do not dismiss `.ci-lock` as noise.
- **Binaries and the TCC exception.** Build binaries fresh and do not commit them. The only exception the owner approved is `dist/officraft/officraft` and the three record files beside it, verified as described in `dist/officraft/BUILD.md` and by `bin/check-officraft-dist`. Do not extend it.
- **Process safety.** Record the PID and port when you start an isolated station, and stop only the exact PIDs you captured. `pkill -f`, `killall` and killing by program name are forbidden.

## Repo map

- `server/`: Go production server (REST, SSE, MCP, reconcile, migrations, embedded SPA). Read `server/AGENTS.md` first.
- `cli/`: `ocagent` and `ocwarden`, with self-update. Read `cli/AGENTS.md` first.
- `shared/`: Go library module with no binary, for what `server/ocserverd`, `cli/ocwarden`, `cli/ocagent` and `frontend/channelwasm` share. The root `go.work` is for editors only; builds and tests run with `GOWORK=off` (set in `Makefile`), because workspace mode picks one dependency version across all modules instead of each module's own `go.mod`.
- `frontend/`: React/Vite/TypeScript SPA. Shared rules are in `frontend/AGENTS.md`, narrow ones in `frontend/.claude/rules/`.
- `conformance/`: HTTP-only, language-independent authority for wire behaviour. `e2e_test/`: Playwright flows in an isolated environment; never touch production.
- `spec/`: frozen wire contract. `seeds/`: runtime seed assets. `themes/`: built-in and seasonal theme files and the seasonal schedule, which CT guards and frontend tests read; before you edit one, read 〈內建主題的來源〉 in `frontend/.claude/rules/theming-and-i18n.md`.
- `bin/` and `Makefile`: runnable checks and builds. `docs/`: longer design and operation notes.

## Before you remove content

First answer: "Who would do what wrong without it?" If you can name who is affected, keep it or move it to the code or folder document where it belongs. If you can only show that it may be outdated, list it as possibly outdated and let a person decide.
