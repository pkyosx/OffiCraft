# Development rules

Rules for writing, testing and submitting a change to OffiCraft, for people and coding agents.

- The rules that apply to every change are in the root [AGENTS.md](../../AGENTS.md). This page holds the details.
- Rules for one folder are in that folder's `AGENTS.md`.
- How to propose a change and get it merged is in [CONTRIBUTING.md](../../CONTRIBUTING.md).
- How to run the project and its checks is in [README.md](README.md) (in Chinese).

"Owner" means the project owner. To ask for the owner's approval, use an issue or the pull request.

| When you | Read |
| --- | --- |
| plan a pull request | [Splitting pull requests](#splitting-pull-requests) |
| write code | [Writing code](#writing-code) |
| add or upgrade a dependency | [Dependencies](#dependencies) |
| write a shell script | [Pipelines under pipefail](#pipelines-under-pipefail) |
| edit `.github/workflows/` | [Workflow files](#workflow-files) |
| write or change a test | [What to test](#what-to-test), [Where tests go](#where-tests-go), [Running tests](#running-tests), [Proving a test works](#proving-a-test-works) |
| finish a change | [Updating documents](#updating-documents) |
| edit `seeds/`, a tool description or the wake snapshot, a call in `cli/` that sends data, a migration or frontend class syntax | [Traps in this repo](#traps-in-this-repo) |
| design a layout or background image | [Screen sizes](#screen-sizes) |

## Splitting pull requests

- One pull request is one branch, and it must be possible to release it alone and to revert it alone. If it contains a migration, first confirm that there is a way back.
- Decide the split by this question: if only the first part is released, can something go wrong with no signal at all? Frontend versus backend is not the criterion.
- If the version between two parts would break an agreed interface or behaviour contract, put both parts in one pull request, or add a compatibility period first.
- If you say a part can be released alone, a test must fix what really happens while the other part is missing.
- When you change the source of a generated file, check how many lines the generated file loses. Many deleted lines can mean the whole section was serialized again instead of changed.

## Writing code

- One thing has one name across the repo, and different things do not share a name. A name says what the thing is or does, without abbreviations the reader has to guess.
- If a block needs an explanation, extract a function and make the explanation its name. Give meaningful numbers and strings a named constant.
- Describe behaviour in test names: under which condition, which result.
- Write no comments, not even the Go convention of documenting every exported name. See [Comments](#comments).
- Put logic where it belongs, even when that is shared code. Two modules that import each other mean the files are split in the wrong place; do not hide that with an import inside a function.

### Comments

The rule is in [AGENTS.md](../../AGENTS.md#comments). After you commit, run `bash bin/run-checks.sh lint-comments`. It fails on every comment line that your branch adds, and shows the file, the line and the text.

- It counts each line of comment text over the whole repo. Deleting a comment or moving it to another file passes. Rewording it, breaking its lines in other places or copying it fails. So does a revert that brings comments back: delete them in the same pull request.
- Before you delete a comment, search for a check or a document that refers to it. If a check reads it, keep it. If a document sends its reader there, move the content into the document first.
- In Python, a string that stands alone as a statement is a comment. The docstring of a module is not, if the file uses it as output (`__doc__`).
- Words next to a tool marker are a comment: `//nolint:errcheck` passes, `//nolint:errcheck // closed above` fails.
- The top of `bin/comment-guard.py` lists the tool markers, the generated files and the language of each kind of file. Add a new one there.
- It does not read Markdown, JSON or text files, nor code inside a string or in a file that a shell script writes. The reviewer checks those.

### Growing categories in DTOs

Example: the parts of a disk-usage breakdown.

- If categories will be added later, send a list of "code + value". Adding one then changes only the side that produces the data, not the spec.
- The frontend adds names and colours for the codes it knows, and shows unknown codes as they are.
- Use fixed fields only when the set of categories will definitely not change.

## Dependencies

A new runtime dependency needs an agreed issue first ([CONTRIBUTING.md](../../CONTRIBUTING.md#what-gets-declined-without-a-code-review)). In that issue, answer:

- Who maintains it? Were there commits and releases in the last year?
- How many projects use it?
- Is there a public audit? How are security advisories handled?

It must be a maintained, widely recognized standard choice. Otherwise write the code yourself on the standard library, and state how many lines that takes and how you verify it (standard test vectors, interoperation with another implementation).

### Pinned crypto packages

Joining the encrypted channel with a password uses `github.com/bytemare/opaque`. These packages are pinned:

- `github.com/bytemare/opaque`
- `github.com/bytemare/ecc`, `hash`, `hash2curve`, `ksf` and `secp256k1`
- `github.com/gtank/ristretto255`
- `filippo.io/edwards25519` and `filippo.io/nistec`

Rules:

- `server/ocserverd/go.mod` and `frontend/channelwasm/go.mod` must hold the same version of each.
- To upgrade one, first show the owner the source diff between the old and new versions and get approval. Then change both files together. Automatic upgrades, and upgrades that come along with another dependency, are not accepted.
- Other dependencies can require these packages too (goose requires `filippo.io/edwards25519`), and Go may raise them without saying so. After you upgrade **any** dependency, run `GOWORK=off go list -m` in both modules (for example `GOWORK=off go list -m all`) and confirm that none of these versions changed. Without `GOWORK=off`, the root `go.work` makes it report the version the workspace picked, not the one in that module's `go.mod`.
- `golang.org/x/crypto`, which provides Argon2id, is not pinned. The Go team maintains it and other features use it, so treat it as a normal dependency.

## Pipelines under pipefail

With `set -o pipefail`, the last command of a pipeline may exit before it has read all input: `grep -q`, `grep -m`, `head`, `awk '…exit'`. If the earlier command is still writing, it gets SIGPIPE and the whole pipeline returns 141. Inside `if`, `!`, `||` or `&&`, that reads as "not found".

It happens only when the output is larger than the pipe buffer (about 64 KiB) or is written in several pieces, as `printf '%s' "$VAR"` does in bash 3.2. The check therefore fails sometimes and passes on a rerun.

- To test whether something is present, use `grep -c … >/dev/null`, which reads all input, or use no pipeline: `grep -q … <<<"$VAR"` or `[[ … ]]`.
- When the earlier output can exceed the buffer or arrive in pieces, use `$(… | head -1)` only where neither `set -e` nor a condition reads its return code.

## Workflow files

- To learn what a job does and whether it is a gate, read `oc-job-role`, the trigger, and the job's `if`, `needs` and permissions in the workflow. `bin/tests/auto-beta-guard.sh` checks them. A list in a document would go out of date without any warning.
- A double-quoted string inside an expression (any `if:`, or `${{ }}`) can stop the workflow from starting, and then zero jobs run. This applies only to expressions, not to shell strings, plain YAML strings or single-quoted literals. Let the guard check your edit; do not normalize quotes across the file.
- [CONTRIBUTING.md](../../CONTRIBUTING.md) says which workflow changes are declined.
- On a pull request, a check that does not need macOS runs on Linux; on `main` and before a release it runs on macOS. An error that only macOS shows therefore does not stop a pull request. It turns `main` red after the merge, and nothing is released until it is fixed. `bin/ci-round-guard.py` checks this.

## What to test

### Scope

- Start from the API and from functions that other files call. Do not test internal functions separately.
- One unit under test has one group of tests, with the cases inside it. If an existing test already has the same purpose, extend it.
- Write the normal case first, then error handling, then use coverage to confirm that every path runs. If something you call has its own tests, its coverage belongs to them. An unexpected 500 is the only path that may stay untested.
- Each layer checks only what it promises. Data-access tests check that the write is correct; tests of the caller check what the caller returns.
- Do not test what the code structure already guarantees, such as two places reading the same setting.
- Do not test that something is *not* done unless the spec says so. Ask: without this test, would a reader of the spec not know what to do? When a direction is reversed, remove the old tests instead of adding opposite ones. To keep the old behaviour from returning, test the new behaviour fully.

### Server requests

- Enter through the real endpoint without starting a server: build the complete handler with routes and middleware, and pass it the request in memory. In `server/ocserverd/testsupport_test.go`, `newAPITestServer` and `apiJSON` do this.
- Do not go around the middleware or call a handler directly. A 401 or 403 must come from the real check.
- Get credentials from the product code that really issues them. With a hand-made credential, every test can stay green while the authorization check is broken.

### Assertions

- Write every expected value as a literal. Never compute it from the thing under test.
- Compare the whole observable output: every field and the full message text. For unpredictable values such as ids and timestamps, assert that they exist and have the right shape.
- Side effects are output too. Every test has an assertion; if a side effect cannot be observed, add a way to observe it.
- Do not check the implementation: not which internal path ran, not an assertion that protects one specific implementation, and not a test that only guards another check.
- Do not prove a change by reading source text. A test must not modify the source under test or depend on what some file looks like today. An equivalent rewrite disables such a test, and a disabled test looks the same as a passing one. Consistency guards are the only tests that read text; see the next section.

## Where tests go

- Put the test file next to what it tests, with a matching name: `foo.go` → `foo_test.go`, `foo.ts` → `foo.test.ts`. In Go, use one top-level test function per unit and `t.Run` for the cases.
- Before you add a test file, confirm which runner picks it up (`testDir` and `testMatch` in the config files). A file that no runner picks up is not a test.
- Choose the kind of test by what the assertion looks at:

| Kind | The assertion looks at |
| --- | --- |
| Unit | the result of one unit |
| Service behaviour | the answer of the complete server handler |
| Layout and paint guard | position, size and pixels in a real browser; no other kind can see layout |
| Consistency guard | the text of source, spec or documents |
| Conformance | behaviour over HTTP only |
| End to end | a whole flow in the browser |

- Write a consistency guard only when the two texts cannot come from one source, and write down why they cannot.

## Running tests

Run only the tests related to your change locally; the cloud checks on the pull request run the rest. The cloud does not run these parts of `e2e_test/`: the live-agent specs (`*.live-agent.spec.js`), the `seven_gate/` gate itself, its eval scenes (`seven_gate/evals/eval.py run`), and the scripts marked `DESTRUCTIVE` at the top. They can use paid quota or wipe the OffiCraft installation on the machine, so do not run them without the owner's approval. For the eval scenes one approval covers one batch; [seven_gate/evals/AGENTS.md](../../e2e_test/seven_gate/evals/AGENTS.md) says what to ask for. If your change affects them, say so in the pull request.

- To find the related tests, search the whole tree for the names of the files you changed, and run everything that search finds. Do not pick by hand. Run a new test together with the affected tests of the same suite. Leave `conformance/` and `e2e_test/` to the cloud checks. If you change a test in `conformance/`, run `bash bin/run-checks.sh test-conformance`, which rebuilds the embedded files first.
- Report the denominator: how many tests ran, how many failed, how many the suite has. Confirm that the tests covering your change are in the list. `go test -run` with a mistyped test name is reported as a pass.
- Run from the suite's own folder with the tool versions it locks.
- Do not write or run tests that use up the CPU or memory on purpose. The local core limit is described in [README.md](README.md), 〈本機測試的核心上限〉.

## Proving a test works

- Break the new behaviour once, confirm that a test really fails, then restore it. Include the place that calls the new code, to confirm the feature is connected. Coverage shows that a line ran, not that anything checked it.
- If you changed two places, break them one at a time.
- If nothing fails, first find where the broken behaviour was stopped. If something fails, name the test that caught it, so that an earlier failure does not hide a missing one.

## Updating documents

[AGENTS.md](../../AGENTS.md#core-invariants), rules 6 and 9, says what must be updated. To find it:

- Search the whole repo for sentences that still describe the old behaviour: API spec, generated files, user guide, tool descriptions, comments. Repeat the search with two or three different wordings.
- Include a search that must hit. Without it, "no matches" and "wrong search" look the same.
- When you add, change or remove an SSE topic, update the hand-written table in [spec/sse.md](../../spec/sse.md) §3.1 in the same pull request.
- Delete the comments that your change makes wrong.
- If a document says why something happened, the repo history must support it; otherwise mark it as a guess.

## Traps in this repo

### Editing `seeds/`

1. Rebuild the embedded copy first, as described in [server/AGENTS.md](../../server/AGENTS.md) §1. Without that, local tests read the old text and pass, and only CI fails.
2. In `server/ocserverd`, run `go test -run TestDocumentSeedContent`.
3. In the repo root, run `bash bin/run-checks.sh test-system-interaction-examples`.

Other tests pin the length and content hash of seed files too; those for `system_interaction.md` are in `api_bootdocs_test.go`. To find them, see "seed" in [server/AGENTS.md](../../server/AGENTS.md) §4.

For `seeds/task_manual_*.md`, the character count is also written in tests. Take the old count from `TestDocumentSeedContent` (`wc -m` on the file can give a different number), search for it with `git grep -nw <old count> -- server/ conformance/`, do the same for the old content hash, update every hit at once, then run the tests whose names contain `TaskManual`, `DocSizes` or `DocumentSeed`.

When the new wording can change what members do, measure it, as the next section says.

### Changing a text that members read

Members act on the files in `seeds/`, on the tool descriptions in `spec/mcp-catalog.json` and on the wake snapshot that `server/ocserverd/resume_text.go` writes.

No test shows whether members act differently after a new wording. When a change can have that effect (a rule is added, dropped, moved or said in another way; not a typo or a link), measure the old and the new text with real members before the merge. [seven_gate/evals/AGENTS.md](../../e2e_test/seven_gate/evals/AGENTS.md) describes how. It uses paid quota of the `claude` and `codex` accounts on your machine, so get the approval of the person who pays for them first.

The `lint-member-text` check fails until the description of the pull request has one of these lines:

- `Member text measured: <fingerprint>`. Get the fingerprint with `python3 bin/member-text-guard.py` in the checkout you measured, after you commit the text. Below the line, give the scenes, the models, how many runs passed with each text, and the changed rules that no scene tests. If one of the texts changes later, the fingerprint no longer matches: measure the scenes it affects again, or add the other line for what changed since.
- `Member text not measured: <reason>`. For a change that cannot affect what members do, say why. If you cannot measure, say so and name the behaviour that may change; a maintainer decides whether it is measured before the merge.

After you edit the description, run the failed job again; it needs no new commit. The check cannot tell whether a result or a reason is good. The reviewer judges that.

### Calls in `cli/` that send data

`cli/uplinks.json` lists every call that can send data to the server, matched by its code text. When you add, remove or edit such a call, update its entry and run `bash bin/run-checks.sh lint-uplink-contract` in the repo root. The check says what else a new call needs.

### Unmerged migrations

If a migration, column or value is not merged into `main` yet, edit or delete the original file. Do not add a second migration to repair it. Clean up the commits too, so that the dropped version never appears. For migration numbers and released migrations, see [server/AGENTS.md](../../server/AGENTS.md) §1.

### Class syntax in the frontend

The paint guards, the second part of `npm run test:ct`, use Playwright's built-in Babel. It rejects some syntax that vitest and the type check accept, such as a `declare readonly` class field, and then the whole part finds no tests. After you change types or class syntax, run this in `frontend/`:

```bash
PAINT_GUARD_OK_URL=http://127.0.0.1:9 \
PAINT_GUARD_UNKNOWN_URL=http://127.0.0.1:9 \
PAINT_GUARD_BUILTIN_URL=http://127.0.0.1:9 \
npx playwright test --list -c playwright-paint.config.ts
```

It passes only if it lists tests.

## Screen sizes

Approximate CSS size of the page area in a maximized browser window, without the menu bar and toolbars:

| Device | Size |
| --- | --- |
| MacBook 13-inch | 1440 × 790 |
| MacBook Air 13-inch | 1470 × 840 |
| MacBook Pro 16-inch | 1728 × 1000 |
| iPhone | 390 or 430 wide |

A background image in `cover` mode loses its top and bottom on a Mac. Do not place important objects near those edges.
