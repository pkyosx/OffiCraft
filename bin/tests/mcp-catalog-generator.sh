#!/usr/bin/env bash
# Positive controls for the MCP catalog generator and its byte-drift contract.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
GEN="$ROOT/bin/gen-mcp-catalog"
WORK="$(mktemp -d -t oc-mcp-catalog.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

SPEC="$ROOT/spec/openapi.json"
CATALOG="$ROOT/spec/mcp-catalog.json"
BASELINE="$WORK/catalog.regen.json"

if ! "$GEN" "$BASELINE" --spec "$SPEC" >"$WORK/baseline.log" 2>&1; then
  echo "[mcp-catalog-test] FAIL — clean OpenAPI metadata did not generate"
  cat "$WORK/baseline.log"
  exit 1
fi
if ! cmp -s "$CATALOG" "$BASELINE"; then
  echo "[mcp-catalog-test] FAIL — clean generator output differs from committed catalog"
  diff -u "$CATALOG" "$BASELINE" | sed -n '1,80p' || true
  exit 1
fi

# The byte-diff gate itself is NOT in this file: this suite proves the GENERATOR
# is honest, and `make drift-mcp-catalog` proves the COMMITTED CATALOG has not
# drifted from it. Two different questions, deliberately two checks — so this
# block asserts the second one still EXISTS and is still REACHED.
#
# ⚠️ MOUNT POINTS, and why they are these two files. This block used to name
# bin/ci.sh and bin/ci-cloud.sh, because that is where every check was spelled
# out (twice) when this suite was written. T-4d88 collapsed all of it: each check
# is now ONE named Makefile target, and every caller — local and cloud — names
# targets instead of restating them. bin/ci-cloud.sh no longer exists, so the
# original loop could only ever be red. The intent is unchanged: pull the gate
# out and this suite must notice. Today that means (1) the target still defines
# the regenerate-and-diff, and (2) a cloud cell still asks for it by name — a
# target nobody calls is exactly as absent as a deleted one.
# 這裡原本有三段「確認 Makefile 還定義著那道閘、確認雲端還有一格會叫它」的檢查。
# 全部移除（owner 裁定 c-771223472903、c-2c14a29eef1f）：其中一段守的是名字排在
# 第幾行；其餘守的是「別人不要刪掉這道閘」，而同一個人也可以順手改掉這個守衛，
# 真的要刪也一定會經過 PR。這支檔案留下來的是真正的正向對照：產生器重產一次、
# 跟 commit 的逐位元比對，以及一個 mutant。

MUTANT_SPEC="$WORK/openapi-mutant.json"
cp "$SPEC" "$MUTANT_SPEC"
python3 - "$MUTANT_SPEC" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
needle = '          "name": "get_version",\n'
if text.count(needle) != 1:
    raise SystemExit(f"expected one authoritative x-mcp.name line, found {text.count(needle)}")
path.write_text(text.replace(needle, '          "name": "get_version_mutant",\n'), encoding="utf-8")
PY

if "$GEN" "$WORK/mutant-output.json" --spec "$MUTANT_SPEC" >"$WORK/mutant.log" 2>&1; then
  echo "[mcp-catalog-test] FAIL — generator accepted a mutated x-mcp.name"
  exit 1
fi
if ! grep -q 'x-mcp.name disagrees' "$WORK/mutant.log"; then
  echo "[mcp-catalog-test] FAIL — x-mcp.name mutant failed for an unexpected reason"
  cat "$WORK/mutant.log"
  exit 1
fi

AUTHORITY_MUTANT="$WORK/openapi-authority-mutant.json"
cp "$SPEC" "$AUTHORITY_MUTANT"
python3 - "$AUTHORITY_MUTANT" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
needle = "Read the build identity this station is RUNNING:"
if text.count(needle) != 3:
    raise SystemExit(f"expected summary, x-mcp description and legacy descriptor, found {text.count(needle)}")
text = text.replace(needle, "MUTANT Read the build identity this station is RUNNING:")
path.write_text(text, encoding="utf-8")
PY

AUTHORITY_OUTPUT="$WORK/authority-mutant.json"
if ! "$GEN" "$AUTHORITY_OUTPUT" --spec "$AUTHORITY_MUTANT" >"$WORK/authority.log" 2>&1; then
  echo "[mcp-catalog-test] FAIL — valid legacy-bootstrap input did not generate"
  cat "$WORK/authority.log"
  exit 1
fi
if cmp -s "$CATALOG" "$AUTHORITY_OUTPUT"; then
  echo "[mcp-catalog-test] FAIL — legacy-bootstrap mutation did not reach generated output"
  exit 1
fi
if ! diff -u "$CATALOG" "$AUTHORITY_OUTPUT" >"$WORK/authority.diff"; then
  :
fi
if ! grep -q 'MUTANT Read the build identity this station is RUNNING:' "$WORK/authority.diff"; then
  echo "[mcp-catalog-test] FAIL — legacy-bootstrap diff did not name the mutated descriptor"
  cat "$WORK/authority.diff"
  exit 1
fi

MUTANT_CATALOG="$WORK/catalog-mutant.json"
cp "$CATALOG" "$MUTANT_CATALOG"
python3 - "$MUTANT_CATALOG" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
text = path.read_text(encoding="utf-8")
needle = "Read the build identity this station is RUNNING:"
if text.count(needle) != 1:
    raise SystemExit(f"expected one catalog description to mutate, found {text.count(needle)}")
path.write_text(text.replace(needle, "MUTANT Read the build identity this station is RUNNING:"), encoding="utf-8")
PY

MUTANT_GATE_OUTPUT="$WORK/catalog-gate-output.json"
if ! "$GEN" "$MUTANT_GATE_OUTPUT" --spec "$SPEC" >"$WORK/catalog-gate.log" 2>&1; then
  echo "[mcp-catalog-test] FAIL — clean source could not regenerate for catalog gate mutant"
  cat "$WORK/catalog-gate.log"
  exit 1
fi
if cmp -s "$MUTANT_CATALOG" "$MUTANT_GATE_OUTPUT"; then
  echo "[mcp-catalog-test] FAIL — committed catalog gate mutant was not detected"
  exit 1
fi
if ! diff -u "$MUTANT_CATALOG" "$MUTANT_GATE_OUTPUT" >"$WORK/drift.diff"; then
  :
fi
if ! grep -q 'MUTANT Read the build identity this station is RUNNING:' "$WORK/drift.diff"; then
  echo "[mcp-catalog-test] FAIL — catalog gate diff did not name the mutated descriptor"
  cat "$WORK/drift.diff"
  exit 1
fi

LIMIT_SPEC="$WORK/openapi-limit.json"
python3 - "$SPEC" "$LIMIT_SPEC" <<'PY'
from pathlib import Path
import sys

needle = "Read the build identity this station is RUNNING:"
text = Path(sys.argv[1]).read_text(encoding="utf-8")
Path(sys.argv[2]).write_text(text.replace(needle, "At most {{probe_limit}} of them:"), encoding="utf-8")
PY
python3 - "$ROOT/docs/design/shared-values.json" "$WORK/limits.json" <<'PY'
from pathlib import Path
import json
import sys

values = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
Path(sys.argv[2]).write_text(json.dumps({**values, "probe_limit": 12345}), encoding="utf-8")
PY
if ! "$GEN" "$WORK/limit.json" --spec "$LIMIT_SPEC" --limits "$WORK/limits.json" >"$WORK/limit.log" 2>&1 ||
  ! grep -c 'At most 12,345 of them:' "$WORK/limit.json" >/dev/null; then
  echo "[mcp-catalog-test] FAIL — a {{limit}} in the tool text was not filled from the shared values"
  cat "$WORK/limit.log"
  exit 1
fi
if "$GEN" "$WORK/limit-unknown.json" --spec "$LIMIT_SPEC" >"$WORK/limit-unknown.log" 2>&1; then
  echo "[mcp-catalog-test] FAIL — generator accepted a {{limit}} the shared values do not have"
  exit 1
fi
if ! grep -c 'probe_limit}} names no number' "$WORK/limit-unknown.log" >/dev/null; then
  echo "[mcp-catalog-test] FAIL — the unknown {{limit}} failed for an unexpected reason"
  cat "$WORK/limit-unknown.log"
  exit 1
fi

for broken in '{{probe_limit}' '{probe_limit}}' '{probe_limit}' '{{{probe_limit}}}' '{{probe_limt}'; do
  python3 - "$LIMIT_SPEC" "$WORK/openapi-broken.json" "$broken" <<'PY'
from pathlib import Path
import sys

text = Path(sys.argv[1]).read_text(encoding="utf-8")
Path(sys.argv[2]).write_text(text.replace("{{probe_limit}}", sys.argv[3]), encoding="utf-8")
PY
  if "$GEN" "$WORK/broken.json" --spec "$WORK/openapi-broken.json" --limits "$WORK/limits.json" >"$WORK/broken.log" 2>&1; then
    echo "[mcp-catalog-test] FAIL — generator shipped the misspelled $broken"
    exit 1
  fi
  if ! grep -c 'was not filled in' "$WORK/broken.log" >/dev/null; then
    echo "[mcp-catalog-test] FAIL — the misspelled $broken failed for an unexpected reason"
    cat "$WORK/broken.log"
    exit 1
  fi
done

RESTORED="$WORK/catalog.restored.json"
"$GEN" "$RESTORED" --spec "$SPEC" >/dev/null
if ! cmp -s "$CATALOG" "$RESTORED"; then
  echo "[mcp-catalog-test] FAIL — clean generation did not restore byte-exact output"
  exit 1
fi

echo "[mcp-catalog-test] all green — clean exactness, metadata validation, bootstrap mutation, catalog gate mutant, and limits"
