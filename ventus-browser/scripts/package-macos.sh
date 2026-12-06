#!/usr/bin/env bash
# Turn the archive of Ventus.app that the Linux cross-build produces into a disk image.
#
#     scripts/package-macos.sh <ventus-...-macos-arm64.tar.gz> <output directory>
#
# Runs on a Mac. The app is signed first, because macOS on Apple silicon refuses to
# start an app whose signature is missing or broken. Without an Apple Developer ID the
# signature is "ad hoc": it proves nothing about who made the app, so Gatekeeper still
# warns the first time the app is opened (see the README).
#
# Leaves the unpacked, signed app in <output directory>/app for the tests to run.
#
# With VENTUS_REFRESH=1 the app first gets this checkout's interface files and policies
# (scripts/refresh-package.py), to try a change on an existing build. Such a disk image
# is for testing, not for release.

set -euo pipefail

archive="${1:?usage: package-macos.sh <archive> <output directory>}"
out="${2:?usage: package-macos.sh <archive> <output directory>}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"

rm -rf "$out/app" "$out/dmg"
mkdir -p "$out/app" "$out/dmg"
tar -xf "$archive" -C "$out/app"

apps=()
while IFS= read -r path; do apps+=("$path"); done < <(find "$out/app" -maxdepth 3 -name '*.app' -type d)
if [[ ${#apps[@]} -ne 1 ]]; then
  echo "error: expected one .app in $archive, found ${#apps[@]}" >&2
  exit 1
fi
app="${apps[0]}"

if [[ ${VENTUS_REFRESH:-} == 1 ]]; then
  python3 "$(dirname "$0")/refresh-package.py" "$app/Contents/Resources"
fi

xattr -cr "$app"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"

cp -R "$app" "$out/dmg/"
ln -s /Applications "$out/dmg/Applications"
# What tests/first-launch-macos.sh sees macOS do with a downloaded copy.
cat > "$out/dmg/Read me first.txt" <<'TEXT'
Installing Ventus

1. Drag Ventus onto Applications.
2. Open Ventus from Applications. The first time, macOS says:

       "Ventus" Not Opened
       Apple could not verify "Ventus" is free of malware ...

   Ventus is not notarised by Apple, which is what this means. Choose Done.
3. Open System Settings > Privacy & Security, scroll down to
   "Ventus was blocked to protect your Mac" and choose Open Anyway.

macOS asks once. Instead of steps 2 and 3 you can run this in Terminal:

    xattr -dr com.apple.quarantine /Applications/Ventus.app

If macOS says Ventus "is damaged and can't be opened", the copy is not the
one from this disk image. Install it from here again.
TEXT
name="$(basename "$archive" .tar.gz)"
hdiutil create -volname Ventus -srcfolder "$out/dmg" -ov -format UDZO "$out/$name.dmg"
rm -rf "$out/dmg"
echo "Built $out/$name.dmg"
