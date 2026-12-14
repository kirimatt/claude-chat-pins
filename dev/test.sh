#!/bin/sh
# Runs the mod's tests: the plugin folder ships without them, so this copies
# the plugin and the tests into a temporary folder and tests that.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -R "$root/plugins/chat-pins/." "$tmp/"
cp "$root/dev/register.test.tsx" "$tmp/hooks/"
claude plugin validate "$tmp" --strict
claude plugin test "$tmp"
