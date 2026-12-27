#!/usr/bin/env bash
# The fonts of the layout guards on a Linux CI runner. The guards draw most text
# in the system's own font, and their limits hold for the widths macOS draws.
# Ubuntu's own choice is a tenth wider, more in bold; Inter stays within four
# percent of macOS's at 10 to 14 px.
set -euo pipefail

VERSION=4.1
SHA256=9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 5 --retry-all-errors -o "$work/inter.zip" \
  "https://github.com/rsms/inter/releases/download/v$VERSION/Inter-$VERSION.zip"
echo "$SHA256  $work/inter.zip" | sha256sum --check --quiet

fonts="${XDG_DATA_HOME:-$HOME/.local/share}/fonts"
config="${XDG_CONFIG_HOME:-$HOME/.config}/fontconfig"
mkdir -p "$fonts" "$config"
unzip -qo "$work/inter.zip" InterVariable.ttf -d "$fonts"
# Chromium on Linux draws system-ui in the host's "sans".
cat > "$config/fonts.conf" <<'XML'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <match target="pattern">
    <test name="family"><string>sans-serif</string></test>
    <edit name="family" mode="assign" binding="strong"><string>Inter Variable</string></edit>
  </match>
</fontconfig>
XML
fc-cache -f "$fonts"
[[ "$(fc-match sans)" == *Inter* ]] || { echo "FAIL: this host's sans is $(fc-match sans), not Inter" >&2; exit 1; }
