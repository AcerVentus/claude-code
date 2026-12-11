#!/usr/bin/env bash
# Shows what macOS does when Ventus is opened for the first time after a download.
#
#     tests/first-launch-macos.sh <ventus-...-macos-arm64.tar.gz> <directory with the signed Ventus.app>
#
# Runs on a Mac with a desktop session, such as a GitHub Actions runner. A browser
# marks what it downloads as quarantined, and Gatekeeper then decides what happens on
# the first double click. This gives copies of the app that mark, opens them the way
# Finder does, and prints for each what Gatekeeper thinks, whether the browser came
# up, and a picture of the screen (as a VENTUS-SHOT line, like the interface tests).
#
# Four cases: the app as the cross-build leaves it (not signed as a bundle) and the
# app as package-macos.sh signs it, each with the quarantine mark and with the mark
# removed again.
#
# It reports and does not judge: the wording of Apple's dialogs is not ours to assert.

set -uo pipefail

archive="${1:?usage: first-launch-macos.sh <archive> <directory with the signed app>}"
signed_root="${2:?usage: first-launch-macos.sh <archive> <directory with the signed app>}"
work="$(mktemp -d)"

find_app() { find "$1" -maxdepth 3 -name '*.app' -type d | head -1; }

signed="$(find_app "$signed_root")"
mkdir -p "$work/unsigned-source"
tar -xf "$archive" -C "$work/unsigned-source"
unsigned="$(find_app "$work/unsigned-source")"
if [[ -z $signed || -z $unsigned ]]; then
  echo "error: no .app found" >&2
  exit 1
fi

sw_vers
uname -m

try() {
  local label="$1" source="$2" quarantine="$3"
  local copy="$work/$label/Ventus.app"
  mkdir -p "$work/$label"
  ditto "$source" "$copy"
  xattr -cr "$copy"
  if [[ $quarantine == yes ]]; then
    # What Firefox leaves on a download: flags, time, the downloading app.
    xattr -r -w com.apple.quarantine "0081;$(printf '%x' "$(date +%s)");Firefox;" "$copy"
  fi

  echo
  echo "=== $label"
  codesign --verify --deep --strict "$copy" 2>&1 | sed 's/^/codesign: /' | head -3
  spctl --assess --type execute -vv "$copy" 2>&1 | sed 's/^/spctl: /' | head -4
  # In the background and into a file: while Gatekeeper has a dialog up, open does not
  # return, and the browser it starts would keep a pipe open.
  open "$copy" >"$work/$label.open" 2>&1 </dev/null &
  sleep 25
  sed 's/^/open: /' "$work/$label.open"
  if pgrep -f "$copy/Contents/MacOS" >/dev/null; then
    echo "result: Ventus is running"
  else
    echo "result: Ventus did not start"
  fi
  if screencapture -x "$work/$label.png" 2>/dev/null &&
    sips -Z 1400 -s format jpeg -s formatOptions 50 "$work/$label.png" --out "$work/$label.jpg" >/dev/null 2>&1; then
    echo "VENTUS-SHOT first-launch-$label $(base64 -i "$work/$label.jpg" | tr -d '\n')"
  else
    echo "no picture of the screen"
  fi
  pkill -f "$copy/Contents/MacOS" || true
  pkill -f "open $copy" || true
  # Puts away a Gatekeeper dialog; macOS starts the agent again when it needs it.
  killall CoreServicesUIAgent 2>/dev/null || true
  sleep 3
}

try unsigned-downloaded "$unsigned" yes
try signed-downloaded "$signed" yes
try unsigned-quarantine-removed "$unsigned" no
try signed-quarantine-removed "$signed" no
