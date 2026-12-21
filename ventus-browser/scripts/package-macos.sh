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
# The signature turns on the hardened runtime, as Mozilla's does for Firefox: macOS
# then refuses to let another program load code into Ventus through the environment
# or attach to it as a debugger, which is how a program running as the same user
# would otherwise read what the browser holds in memory. scripts/macos-entitlements/
# lists what each program in the app may still do.
#
# Leaves the unpacked, signed app in <output directory>/app for the tests to run.
#
# With VENTUS_REFRESH=1 the app first gets this checkout's interface files, default
# settings and policies (scripts/refresh-package.py), to try a change on an existing
# build. Such a disk image is for testing, not for release, and is named "-preview".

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

entitlements="$(cd "$(dirname "$0")" && pwd)/macos-entitlements"
xattr -cr "$app"
# Everything first, inside out, as a helper. Then the programs that need more, the
# inner ones before the app, whose signature covers theirs.
codesign --force --deep --sign - --options runtime --entitlements "$entitlements/helper.plist" "$app"
programs=("$app")
while IFS= read -r path; do
  programs+=("$path")
  case "$(basename "$path")" in
    plugin-container.app) codesign --force --sign - --options runtime --entitlements "$entitlements/content.plist" "$path" ;;
  esac
done < <(find "$app/Contents" -name '*.app' -type d)
codesign --force --sign - --options runtime --entitlements "$entitlements/browser.plist" "$app"
codesign --verify --deep --strict "$app"

# Check what was asked for is what the app has: the hardened runtime on every program,
# and none of the entitlements that would undo it.
while IFS= read -r path; do
  if file -b "$path" | grep -q 'Mach-O.*executable'; then programs+=("$path"); fi
done < <(find "$app/Contents/MacOS" -maxdepth 1 -type f)
for path in "${programs[@]}"; do
  details="$(codesign --display --verbose=2 --entitlements - --xml "$path" 2>&1 || true)"
  if ! grep -Eq 'flags=0x[0-9a-f]+\(([a-z-]+,)*runtime(,[a-z-]+)*\)' <<<"$details"; then
    echo "error: $path is not signed with the hardened runtime" >&2
    exit 1
  fi
  if grep -Eq 'get-task-allow|allow-dyld-environment-variables|disable-executable-page-protection|allow-unsigned-executable-memory' <<<"$details"; then
    echo "error: $path carries an entitlement that weakens the hardened runtime" >&2
    exit 1
  fi
done
echo "Signed ${#programs[@]} programs with the hardened runtime."
codesign --display --verbose=2 --entitlements - "$app" 2>&1 | sed 's/^/  /'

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
if [[ ${VENTUS_REFRESH:-} == 1 ]]; then
  name="$name-preview"
fi
hdiutil create -volname Ventus -srcfolder "$out/dmg" -ov -format UDZO "$out/$name.dmg"
rm -rf "$out/dmg"
echo "Built $out/$name.dmg"
