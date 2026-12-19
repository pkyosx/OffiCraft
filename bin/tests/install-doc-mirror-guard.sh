#!/usr/bin/env bash
# bin/tests/install-doc-mirror-guard.sh — the install commands README.md gives
# for each platform are the ones docs/guide/install.md gives. The README is the
# short version for GitHub readers; the guide is the full one for the cockpit's
# User guide and for Mira (get_doc). Change a command in one file only, and a
# reader of the other runs the old one. Nothing else compares the two files.
#
# Only commands (the lines inside code fences) are compared. The words around
# them are different on purpose.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

README=README.md
GUIDE=docs/guide/install.md

# commands <file> [heading] — the commands under that heading, in order; the
# whole file's without a heading.
commands() {
  local found
  found="$(awk -v h="${2:-}" '
    BEGIN { whole = h == ""; on = whole }
    /^[[:space:]]*```/ { fenced = !fenced; next }
    !fenced && $0 == h { on = 1; next }
    !fenced && /^##+ / { on = whole }
    on && fenced && NF { sub(/^[[:space:]]+/, ""); print }
  ' "$1")"
  if [[ -z "$found" ]]; then
    echo "FAIL — $1 has no command${2:+ under '$2'}." >&2
    return 1
  fi
  printf '%s\n' "$found"
}

same() { # same <README heading> <commands the guide gives>
  local given
  given="$(commands "$README" "$1")"
  if [[ "$given" != "$2" ]]; then
    echo "FAIL — the commands under '$1' in $README are not the ones in $GUIDE." >&2
    diff <(printf '%s\n' "$given") <(printf '%s\n' "$2") | sed 's/^/         /' >&2 || true
    exit 1
  fi
}

prepare_windows="$(commands "$GUIDE" '### Windows: preparing WSL2')"
install="$(commands "$GUIDE" '### Step 2: Install OffiCraft')"

same '### macOS and Linux' "$install"
same '### Windows 10 and 11' "$prepare_windows"$'\n'"$install"

# A command anywhere else in the README has no guide section to match.
if [[ "$(commands "$README")" != "$install"$'\n'"$prepare_windows"$'\n'"$install" ]]; then
  echo "FAIL — $README has a command outside its macOS and Linux and Windows sections, or those sections changed order." >&2
  exit 1
fi
echo "ok — README.md gives the install commands of docs/guide/install.md for every platform"
