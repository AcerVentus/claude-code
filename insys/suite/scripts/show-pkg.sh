#!/bin/bash
# Mac: opens the installer package in the Mac's own Installer, steps to the page with the tick
# boxes and takes a picture of the screen at each step, then closes the Installer without
# installing anything (the installation itself asks for a password; check-pkg.mjs does it without
# the window). The pictures are for a person to look at: this script checks nothing, and gives
# up quietly where the computer does not let a script press buttons.
#
#   scripts/show-pkg.sh dist/InSys-Suite-1.2.0-mac-arm64.pkg dist/installer-pictures
pkg="$1"; out="${2:-dist/installer-pictures}"
[ -f "$pkg" ] || { echo "no such package: $pkg"; exit 0; }
mkdir -p "$out"
# a picture of the screen; a smaller copy of it also goes into the log as text, so that it can be
# read back where the run's files cannot be fetched
picture() {
  screencapture -x "$out/$1.png" || return 0
  echo "picture: $out/$1.png"
  sips -Z 1400 -s format jpeg -s formatOptions 60 "$out/$1.png" --out "$out/$1.jpg" >/dev/null 2>&1 || return 0
  echo "PICTURE-BEGIN $1.jpg"; base64 -i "$out/$1.jpg" | fold -w 4000; echo "PICTURE-END $1.jpg"
}
press() {
  osascript -e "tell application \"System Events\" to tell process \"Installer\" to click (first button of window 1 whose name is \"$1\")" >/dev/null 2>&1 \
    || osascript -e "tell application \"System Events\" to tell process \"Installer\" to click (first button of group 1 of window 1 whose name is \"$1\")" >/dev/null 2>&1
}
shows() {
  osascript -e "tell application \"System Events\" to tell process \"Installer\" to return (exists (first button of window 1 whose name is \"$1\")) or (exists (first button of group 1 of window 1 whose name is \"$1\"))" 2>/dev/null | grep -q true
}
open -a Installer "$pkg"
for i in $(seq 1 30); do pgrep -x Installer >/dev/null && break; sleep 1; done
sleep 8
osascript -e 'tell application "Installer" to activate' >/dev/null 2>&1
picture mac-1-as-it-opens
for step in 2 3 4 5; do
  if shows "Install"; then echo "the page that offers Install is on screen"; break; fi
  press "Continue" || { echo "could not press Continue (step $step)"; break; }
  sleep 4
  picture "mac-$step"
done
# the names on screen, for the log
osascript -e 'tell application "System Events" to tell process "Installer" to return name of every UI element of window 1' 2>&1 | head -5
osascript -e 'tell application "Installer" to quit' >/dev/null 2>&1
sleep 2
pkill -x Installer 2>/dev/null
exit 0
