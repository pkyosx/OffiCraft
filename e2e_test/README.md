# officraft — E2E Smoke Suite

A **big-version smoke gate** for officraft: a growable end-to-end harness with
the shape **`setup → e2e × N → teardown`**. One `setup` brings up an isolated
service, N independent Playwright specs exercise it, one `teardown` returns the
machine to a clean slate. Re-run it after any large change to confirm nothing
regressed.

## Why this exists

A batch of cockpit **display regressions** shipped unnoticed — raw ids instead of
friendly names (account / machine columns), an empty model column, CPU/RAM/POWER
metric cards vanishing, duplicated presence text, chat not auto-scrolling. Those
are mostly **statically checkable** and should have been caught by an assertion.
This suite closes that coverage gap and makes "does the big version still work?"
a one-command, objectively-verified check.

## Layout

```
e2e_test/
  setup.sh              # start isolated service: fresh DB → migrate → tmux serve(:8791) → login
  teardown.sh           # tear down: stop exact tmux session/pids → drop isolated DB → verify
  run_all.sh            # one-shot: setup → playwright specs → teardown (teardown always runs)
  playwright.config.js
  package.json          # @playwright/test
  lib/common.sh         # shared config + prod-safety guards
  lib/tmux.sh           # per-run tmux carrier + namespace/availability guards
  tests/
    01_login.spec.js                   # A · skeleton: version up, login, token authorizes DB-backed endpoint
    02_monitoring_hardware_cards.spec.js  # B1 · monitor page renders CPU/RAM/POWER columns (browser)
    03_chat_autoscroll.spec.js         # B6 · chat thread autoscrolls to newest (browser)
    04_session_display_names.spec.js   # B2/B3 · session row resolves machine/account to friendly names (API)
    …                                  # add scenarios here, one file per slice
```

### Display-regression specs (B group) & the `OC_E2E_BASELINE` switch

The B specs guard the cockpit display regressions Seth hit. Each is written as the
**correct expectation** (the column exists, the thread is scrolled to bottom, the
session shows friendly names) and doubles as a red→green harness:

- Run normally → the assertion must genuinely **pass** (permanent green regression
  guard on the fixed build).
- Run with `OC_E2E_BASELINE=1` against a *pre-fix* build → the assertion is expected
  to fail, and `test.fail()` flips that into the pass condition, so the run
  documents the **baseline red**. This is how each fix was independently verified
  red (pre-fix) → green (post-fix) without trusting a self-report.

`setup.sh` builds the SPA (`VITE_USE_MOCK=false`) so the browser specs (02/03) have
a mounted cockpit; `run_all.sh` installs Chromium. API-only specs (01/04) don't need
either — set `OC_E2E_SKIP_BUILD=1` to skip the SPA build when running only those.

## Run

### Member browser contract (T-45/B)

OffiCraft members **do not use cmux browser for e2e**. The supported member
route is this repository's isolated **Playwright** harness:

```text
bash e2e_test/run_all.sh
```

If `agent.browsers.getForUrl(...)` says `No browser is available`, or
`agent.browsers.list()` returns `[]`, stop retrying cmux. That is not a request
to repair this e2e server; `cmux browser open` is outside the member e2e
contract. Use `run_all.sh` (or `setup.sh` → Playwright → `teardown.sh`) and
report the exact output if that supported route fails. `run_all.sh` also
refuses an explicit `OC_E2E_BROWSER_BACKEND=cmux` selection with the same
guidance.

```bash
cd e2e_test
bash run_all.sh          # setup → every default-ON spec → teardown, in one shot
                         # (the *.live-agent.spec.js class is default-OFF: it spawns a
                         #  real agent and burns API quota — see docs/dev/README.md)
```

### Target

The suite runs against the Go server (`ocserverd`) — the only implementation
since the Python backend retired (its history is not in this repo — no rollback anchor):

```bash
bash run_all.sh                    # stage all embed assets → go build ocserverd
OC_E2E_TARGET=go bash run_all.sh   #     → ocserverd migrate (goose) → ocserverd serve
```

Port :8791, repo-root `oc.toml`, fresh-DB lifecycle, exact-pid teardown. The
run builds `ocserverd` fresh into `.state/` with the SPA, product docs, seeds,
and bindist (agent binaries plus the frozen MCP catalog) staged first, so the
browser specs get the embedded cockpit and real-runtime specs get the same
embedded agent/MCP assets as a production build.

Or drive the phases by hand:

```bash
bash setup.sh            # bring the service up in a private tmux session
source .state/env        # loads OC_E2E_BASE for the next independent exec
export OC_E2E_PASSWORD="$(cat .state/owner.password)"
npx playwright test      # tmux carries the server across this exec boundary
bash teardown.sh         # stop that exact session, then clean up
```

### Independent-exec contract

Agents may run `setup.sh`, the Playwright command, and `teardown.sh` as separate
tool/exec calls. `setup.sh` therefore requires `tmux` and starts `ocserverd` in
a fresh per-run `oc-e2e-*` socket and session, recording both names under
`.state/`. It never uses the fleet `officraft` socket. If `tmux` is missing or
the state files already exist, setup fails loudly before creating a server.

The tmux choice is a lifecycle and operations decision: it gives the run an
explicit identity, a directly inspectable session, and an exact cleanup target.
A paired measurement in the current Codex runtime also observed the old nohup
path losing its listener at the next independent exec while tmux survived, but
that observation is not a universal claim that every executor kills nohup.

`teardown.sh` reads the exact recorded socket/session, stops that session first,
then applies the existing exact-pid and port checks. An incomplete or
non-`oc-e2e-*` identity is refused rather than guessed; the shared fleet ports
remain outside this harness's cleanup scope.

## Isolation & prod safety (hard rules)

Why the destructive suites are isolated the way they are (live-fleet guard,
namespace isolation, prod-host guard): [docs/isolation-design.md](docs/isolation-design.md).

- Runs on a **non-prod port (:8791)** with an **isolated SQLite** DB. `common.sh`
  **hard-refuses** to run against a prod port. The officraft one is **derived at
  run time** from `server/ocserverd/config.go`'s `defaultPort` (7755 today) —
  *not* a number hand-copied into the harness; an unparseable config.go is a
  FATAL exit 2, never a silently-skipped guard. On top of that it refuses the
  hand-maintained set that nothing in this repo can derive: **8770 / 8780**
  (officraft's own *retired* former defaults — see config.go's migration
  history — kept for installs that still pin one in `oc.toml`) and **8766**
  (a *different* product's live port). Earlier revisions of this line said
  "prod ports :8770 / :8766", which named only retired/foreign ports and never
  the actual current one (T-a3ba). The *same* refusal list exists in
  `conformance/run.sh`; both sites are now pinned by `tests_guard` cases (15)
  and (16) — asserted **separately**, so one site drifting cannot mask the
  other — each checking that the current prod port is refused, that the retired
  ports are still refused (this is an ADD, not a swap), that the legitimate
  isolated port is still ALLOWED, and that an unparseable config.go FATALs out
  loud instead of degrading to an empty list (T-191d).
- Ambient fleet env (`OC_ID` / `OC_TOKEN` / `OC_BASE`) is **stripped** before
  starting the service or any tool, so nothing authenticates against or emits to
  the fleet/prod server.
- `setup.sh` and `teardown.sh` use only a fresh per-run `oc-e2e-*` tmux
  namespace; the fleet `-L officraft` socket is never a cleanup target.
- `teardown.sh` stops the exact recorded tmux session and **only the pids it
  captured** at setup — never `pkill` / `killall`.

### Machine pins (destructive full-reset scripts)

`single_machine_e2e.sh`, `task_system_e2e.sh` and `a1_zombie_e2e.sh` (in
canonical mode) and `cross_machine.sh` check machine identities that are kept
out of the repo, because they identify the operator's own machines. The scripts
read them from an operator-local pins file: `~/.officraft-e2e-pins`, or the path
in `OC_E2E_PINS_FILE`. The file is parsed as `KEY=value` lines, never sourced;
other lines are ignored. Every value is a lowercase SHA-256 hex digest.

| Key | Read by | Value |
|---|---|---|
| `OC_E2E_HOST_HW_UUID_SHA256` | canonical-mode machine whitelist (`oc_preflight_guards`) | exactly one digest: the test machine's hardware UUID |
| `OC_E2E_HOST_LOCALHOSTNAME_SHA256` | the same whitelist | exactly one digest: the test machine's LocalHostName |
| `OC_PROD_HOST_HW_UUID_SHA256S` | prod-host guard (`oc_prod_host_guard`, `oc_prod_host_remote_guard`) | one or more space-separated digests: the hardware UUID of every machine that runs a production station |

A missing file, a missing, repeated or empty key, or a value that is not a
digest refuses the run before anything is touched. There is no flag to skip
this. A namespace-isolated run does not read the whitelist keys.

To set it up, compute each digest on the machine it describes (the commands hash
the value without a trailing newline, as the scripts do):

```
ioreg -rd1 -c IOPlatformExpertDevice | awk -F'"' '/IOPlatformUUID/{print $4}' | tr -d '\n' | shasum -a 256 | cut -d' ' -f1
scutil --get LocalHostName | tr -d '\n' | shasum -a 256 | cut -d' ' -f1
```

then write the file on the test machine and keep it private:

```
OC_E2E_HOST_HW_UUID_SHA256=<test machine hardware-UUID digest>
OC_E2E_HOST_LOCALHOSTNAME_SHA256=<test machine LocalHostName digest>
OC_PROD_HOST_HW_UUID_SHA256S=<production station digest> [<another> ...]
```

`chmod 600 ~/.officraft-e2e-pins`. `tests_guard` never reads this file; it
writes its own stand-in digests into a throwaway `$HOME`.

### ⚠️ Responder-identity checks are NOT applied everywhere yet (T-a3ba, known gap)

A health-check 200 only proves that **something** answers on the port. Binding
it to identity means additionally proving the responder is **the server this run
brought up**. Here is every gate in this harness that answers "is it up?", and
whether it is bound. **Deliberately no line numbers — see "how to re-locate"
below; an earlier revision of this table hard-coded them and 3 of 6 rotted
within hours of being written, which is the exact failure mode T-a3ba exists to
kill.**

| gate | how it decides | bound? |
|---|---|---|
| `bin/ocserver install` post-install health gate | 200 **and** launchd job pid **and** socket holder must all agree | ✅ **bound** (the strongest of these rows; predates T-a3ba) |
| `conformance/run.sh` serve health gate | responder's `git_sha` == this checkout's HEAD, **and** listener's argv == the throwaway binary this run built | ✅ bound (T-a3ba) |
| `e2e_test/setup.sh` serve health gate | same two checks, against `$STATE_DIR/ocserverd` | ✅ bound (T-a3ba) |
| `e2e_test/lib/oc_lifecycle.sh` → `oc_fresh_install` steps 2c/2d + stability window | `/health` == 200; `git_sha` merely non-empty and != `unknown`, **never compared to anything** | ❌ **UNBOUND** (3 probes) |
| `e2e_test/cross_machine.sh` steps 2c/2d + stability window | identical code to the row above | ❌ **UNBOUND** (3 probes) |

**Do not restate the count as a separate number.** An earlier revision did
("5 gates — 3 bound, 2 unbound / 8 probes"), and before that two others
("4 decision points, 1 bound", "four … the other three") which were simply
wrong — the first enumerated only `e2e_test/`, the second omitted
`conformance/run.sh` from its own table. The count is whatever the table above
has rows for, and **nothing asserts either of them**: the table is a reading of
the tree on the day it was written, not a pinned property. Re-derive both from
the query below before citing anything.

**How to re-locate these without trusting any line number** — one command,
re-runnable from the repo root:

```bash
grep -rn --include='*.sh' "proves the real server booted\|# 2c\. health: /health must be 200\.\|15s of consecutive /health greens" e2e_test/
```

The `2d` comment string `proves the real server booted` is the tightest anchor:
it marks both unbound `git_sha` probes and nothing else.

**Why the unbound rows still matter, and why they matter *less* than they look.**
`oc_lifecycle.sh`'s step 2d is a near-verbatim copy of what `setup.sh` had
*before* T-a3ba: it fetches `git_sha`, asserts only "non-empty and not
`unknown`", and its comment claims this "proves the real server booted" — it
proves *a* real ocserverd booted, not *ours*. **But** both of those files reach
2c/2d only after `bin/ocserver install` has already passed the launchd-pid gate
in row 1, on the same port (`oc_fresh_install` pins serve to `${LOCAL_BASE##*:}`).
So the residual exposure is not "any stranger's server passes" — it is the
window *after* that gate, which is real because autodeploy's first tick restarts
serve (that restart is precisely why the stability window exists, and a restart
retires the pid identity row 1 established).

These are the destructive suites' shared startup path (`single_machine_e2e.sh` /
`task_system_e2e.sh` / `a1_zombie_e2e.sh`, which `rm -rf $SERVER_ROOT` and
`launchctl bootout`). `bin/ci.sh` does not run them, so **CI's green light is
not evidence about those two rows.**

**Do not read T-a3ba's commits as "the e2e side was checked and is clean."**
That claim was made — as "the *two* independently-maintained copies" and "applied
to *BOTH* copies" — and it was **false**. T-a3ba deliberately left the two
unbound rows alone because a concurrent ticket owns those files.

## Scope

The **Playwright suite** (`setup.sh` / `run_all.sh` / `tests/`) covers
single-machine scenarios on the isolated :8791 server. A **single warden**
running correctly (onboarding / install / operation) **is** in scope there.

Anything that needs a **real second machine** (relocate between machines,
cross-machine agent migration) lives in the separate **`cross_machine.sh`**
script below — NOT in the Playwright suite.

## cross_machine.sh — DESTRUCTIVE multi-machine full-reset regression

`cross_machine.sh` is a MANUAL, **DESTRUCTIVE** end-to-end regression that runs
against the CANONICAL server layout (not :8791). Its `LOCAL_BASE` default — the
port it seeds into `oc.toml` and therefore the port the server actually BINDS —
is now derived from `oc_lifecycle.sh`'s `OC_CANONICAL_SERVE_PORT` (config.go's
`defaultPort`, :7755 today), so it matches the port the live-fleet guard
watches. It used to hard-code the retired :8770, which meant the run bound one
port while the guard cleared another (T-191d; guarded by `tests_guard` case
(14)). An explicit `LOCAL_BASE=` still overrides. It tears down and
re-installs the local server + wardens from zero, spawns the seed agent,
onboards a REAL second machine over ssh (`SECOND_MACHINE`, required), relocates the agent
there, and asserts zero self-repair before AND after the move. It wipes the
local `~/.officraft` server state (DB backed up to /tmp first) and rotates
the owner password to a fresh uuid, so it is run BY HAND by an operator who
knows exactly that:

```
PUBLIC_HOST=officraft.example.com SECOND_MACHINE=relocate-target.example OC_CROSS_MACHINE_YES=1 REQUIRE_ISOLATION_CONFIRMED=1 bash e2e_test/cross_machine.sh
```

Both env acks are REQUIRED (destructive ack + warden-isolation ack — read the
script header before the first run on a new box), and both are checked BEFORE
anything is destroyed. That ordering is the fix from T-e1dd: the isolation ack
used to be checked at STAGE 3, 141 lines after STAGE 1 had already deleted the
server root, so the invocation printed here would wipe the server and be refused
afterwards.

⚠️ **One run per host — both hosts.** The preflight (`oc_prod_host_guard` /
`oc_prod_host_remote_guard`) refuses BOTH this host and `SECOND_MACHINE` if
either is a known production station (hardware UUID, from the pins file — see
"Machine pins"; an unset list refuses) or carries a
`~/.officraft/server` tree; `SECOND_MACHINE` is additionally refused if anything
officraft is **running** there (a registered warden, or live `member-*`/`worker-*`
sessions on tmux socket `officraft`) — STAGE 5b boots out that warden and kills
those sessions, so a live fleet node must not be named as the relocate target.
That means the second machine has to be *quiet*, not merely server-free. Since STAGE 2 installs a server here, the
**second run on the same host is refused** — rebuild the throwaway VM, or delete
`~/.officraft/server` yourself if you are certain it is your own leftover. That
over-refusal is deliberate: from the outside, "a VM that ran this once" and "a
production box" look identical, and only one of those two mistakes is
recoverable. There is no flag to skip either check. `SECOND_MACHINE` must also be
reachable over ssh before the run starts — STAGE 5b deletes its entire
`~/.officraft`, so the run may not begin while that host's identity is unknown.

It is intentionally NOT wired into `run_all.sh`. Params (PUBLIC_HOST /
SECOND_MACHINE / TEST_AGENT / OC_CLAUDE_BIN / …) are documented in the script
header.

## Adding a scenario

Drop a new `NN_<name>.spec.js` under `tests/`. Prefer `APIRequestContext` for
data/contract checks; use a real `page` (browser) for render/display assertions
(those need `npx playwright install chromium`). Keep each spec independent so one
failure doesn't block the rest.
