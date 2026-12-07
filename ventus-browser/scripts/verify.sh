#!/usr/bin/env bash
# Check that Ventus still fits the pinned Firefox release, without building it.
#
#     scripts/verify.sh <work directory>
#
# Takes a few minutes on Linux. It runs, against the release named in upstream.json:
#
#   1. the script tests (version handling, signature checking);
#   2. the interface tests, in Mozilla's own build of that release with the Ventus
#      interface laid over it (scripts/dev-overlay.py);
#   3. a check that every Firefox preference in prefs/ventus.js still exists;
#   4. scripts/integrate.py, on a fresh copy of the source.
#
# The daily update job runs this before it accepts a new Firefox release.
#
# Set VENTUS_SCREENSHOTS to a directory to keep pictures from step 2.

set -euo pipefail

work="${1:?usage: verify.sh <work directory>}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$work"
work="$(cd "$work" && pwd)"
cd "$root"

echo "::group::Script tests"
python3 -m unittest -v tests/test_scripts.py
echo "::endgroup::"

echo "::group::Interface tests"
python3 scripts/upstream.py fetch-binary --dest "$work/firefox"
rm -rf "$work/overlay"
python3 scripts/dev-overlay.py "$work/firefox/firefox" "$work/overlay"
# The tests that drag tabs need a screen. On a machine without one, borrow xvfb's.
screen=()
if [[ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && command -v xvfb-run >/dev/null; then
  screen=(xvfb-run --auto-servernum --server-args="-screen 0 1600x1000x24")
fi
VENTUS_BINARY="$work/overlay/firefox" "${screen[@]}" python3 -m unittest -v tests/test_ui.py
echo "::endgroup::"

echo "::group::Firefox source"
python3 scripts/upstream.py fetch-source --dest "$work/src" --force
tree="$(echo "$work"/src/firefox-*/)"
tree="${tree%/}"
python3 scripts/check-prefs.py "$tree"
python3 scripts/integrate.py "$tree"
echo "::endgroup::"

echo "Ventus fits Firefox $(sed -n 's/^firefox_version=//p' <<<"$(python3 scripts/upstream.py info)")."
