#!/usr/bin/env bash
# bin/tests/readme-translation-guard.sh — README.zh-TW.md follows README.md.
# A translation cannot be generated from its source, and nobody who changes the
# English text would notice that the Chinese one now says something else.
#
# The first line of the translation names the README.md it was translated from,
# so any change to README.md fails here until someone has gone through the
# translation. Whether the words are right is for a reader to judge; the links,
# images and commands are compared.
#
#   readme-translation-guard.sh           check
#   readme-translation-guard.sh --stamp   after updating README.zh-TW.md
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."

SOURCE=README.md
TRANSLATION=README.zh-TW.md
now="$(git hash-object "$SOURCE")"
stamp="<!-- translated from $SOURCE $now -->"

if [[ "${1:-}" == --stamp ]]; then
  body="$(sed '1{/^<!-- translated from /d;}' "$TRANSLATION")"
  printf '%s\n%s\n' "$stamp" "$body" > "$TRANSLATION"
fi

# Headings by level, targets and commands, in order. The language switch links
# to the other file, so it is left out.
outline() {
  awk '
    /^[[:space:]]*```/ { fenced = !fenced; print; next }
    fenced { print; next }
    /README(\.zh-TW)?\.md/ { next }
    /^#+ / { print $1 }
    {
      while (match($0, /(\]\(|(src|srcset)=")[^)"]+/)) {
        target = substr($0, RSTART, RLENGTH)
        sub(/^(\]\(|(src|srcset)=")/, "", target)
        print target
        $0 = substr($0, RSTART + RLENGTH)
      }
    }
  ' "$1"
}

if ! difference="$(diff <(outline "$SOURCE") <(outline "$TRANSLATION"))"; then
  echo "FAIL — $TRANSLATION does not have the sections, links and commands of $SOURCE (< $SOURCE, > $TRANSLATION):" >&2
  printf '%s\n' "$difference" | sed 's/^/         /' >&2
  exit 1
fi
if [[ "$(head -1 "$TRANSLATION")" != "$stamp" ]]; then
  echo "FAIL — $SOURCE changed after $TRANSLATION was last updated." >&2
  echo "         Make the same change in $TRANSLATION, then run: bash bin/tests/readme-translation-guard.sh --stamp" >&2
  exit 1
fi
echo "ok — $TRANSLATION follows $SOURCE"
