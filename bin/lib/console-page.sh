#!/usr/bin/env bash
# The message of a gh-pages commit, which says what commit of main the page came
# from. Sourced by bin/publish-console-shell and bin/watch-console-shell.
#
# 🔴 Published commits keep the wording they have: after a change here they would
# read as made by someone else.

console_page_message() { printf 'Publish the console page of %s' "$1"; }

# The commits that the messages in $1 name, one per line.
console_page_sources() { sed -nE 's/^Publish the console page of ([0-9a-f]{40})$/\1/p' <<<"$1"; }
