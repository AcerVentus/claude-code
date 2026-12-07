#!/usr/bin/env bash
# Build Ventus for one platform, from Mozilla's source archive to a package.
#
#     scripts/build.sh <target> <work directory>
#
# <target> is the name of a file in mozconfigs/: windows-x64, macos-arm64, macos-x64
# or linux-x64. The work directory needs about 45 GB free; the build takes a few hours
# on a small machine. Runs on Linux (x86-64): Windows and macOS are cross-compiled, the
# way Mozilla builds its own releases.
#
# Needs python3, gpg, tar, xz, curl and, for Windows, msiextract (the msitools
# package), which unpacks Microsoft's SDK. Everything else is downloaded: the Firefox source (verified against Mozilla's signature), the
# compilers and SDKs (by Firefox's own bootstrap) and Rust (by rustup).
#
# Optional environment:
#   VENTUS_SAFEBROWSING_KEYFILE  file holding a Google Safe Browsing API key. Without
#                                it Ventus is built without Google Safe Browsing.

set -euo pipefail

target="${1:?usage: build.sh <target> <work directory>}"
work="${2:?usage: build.sh <target> <work directory>}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ ! -f "$root/mozconfigs/$target" || "$target" == common ]]; then
  echo "error: unknown target '$target'" >&2
  exit 1
fi

mkdir -p "$work"
work="$(cd "$work" && pwd)"
out="$work/out"
mkdir -p "$out"

echo "::group::Firefox source"
info="$(python3 "$root/scripts/upstream.py" info)"
ventus_version="$(sed -n 's/^ventus_version=//p' <<<"$info")"
python3 "$root/scripts/upstream.py" fetch-source --dest "$work/src" --force
tree="$(echo "$work"/src/firefox-*/)"
tree="${tree%/}"
python3 "$root/scripts/integrate.py" "$tree"
echo "::endgroup::"

echo "::group::Rust"
# Firefox's bootstrap fetches every tool except Rust. Use the Rust release Mozilla
# built this Firefox with: a newer one can fail to compile older Firefox code.
rust_version="$(python3 - "$tree" <<'PY'
import pathlib, re, sys
tree = pathlib.Path(sys.argv[1])
text = (tree / "taskcluster/kinds/toolchain/rust.yml").read_text(encoding="utf-8")
version = None
for block in re.split(r"\n(?=\S)", text):
    if re.search(r"^\s+default: linux64-rust\s*$", block, re.M):
        match = re.search(r"'--channel', '(\d+\.\d+\.\d+)'", block)
        if match:
            version = match.group(1)
if not version:
    util = (tree / "python/mozboot/mozboot/util.py").read_text(encoding="utf-8")
    version = re.search(r'MINIMUM_RUST_VERSION = "([\d.]+)"', util).group(1)
print(version)
PY
)"
case "$target" in
  windows-x64) rust_target=x86_64-pc-windows-msvc ;;
  macos-arm64) rust_target=aarch64-apple-darwin ;;
  macos-x64) rust_target=x86_64-apple-darwin ;;
  *) rust_target= ;;
esac
rustup_version=1.29.3
rustup_sha256=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
export RUSTUP_HOME="${RUSTUP_HOME:-$work/rustup}" CARGO_HOME="${CARGO_HOME:-$work/cargo}"
if [[ ! -x "$CARGO_HOME/bin/rustup" ]]; then
  # A fixed release of Rust's installer, checked against the hash recorded here, so
  # that what installs the compiler is the same program every time.
  curl --proto '=https' --tlsv1.2 --silent --show-error --fail --retry 4 \
    --output "$work/rustup-init" \
    "https://static.rust-lang.org/rustup/archive/$rustup_version/x86_64-unknown-linux-gnu/rustup-init"
  echo "$rustup_sha256  $work/rustup-init" | sha256sum --check --quiet
  chmod +x "$work/rustup-init"
  "$work/rustup-init" -y --no-modify-path --profile minimal --default-toolchain none
  rm -f "$work/rustup-init"
fi
export PATH="$CARGO_HOME/bin:$PATH"
rustup toolchain install "$rust_version" --profile minimal ${rust_target:+--target "$rust_target"}
rustup default "$rust_version"
rustc --version
echo "::endgroup::"

echo "::group::Configure"
export MOZBUILD_STATE_PATH="$work/mozbuild"
export MOZ_NOSPAM=1
mozconfig="$work/mozconfig"
{
  cat "$root/mozconfigs/common" "$root/mozconfigs/$target"
  echo
  echo "mk_add_options MOZ_OBJDIR=$work/obj"
  if [[ -n "${VENTUS_SAFEBROWSING_KEYFILE:-}" ]]; then
    echo "ac_add_options --with-google-safebrowsing-api-keyfile=$VENTUS_SAFEBROWSING_KEYFILE"
  fi
} >"$mozconfig"
export MOZCONFIG="$mozconfig"
cd "$tree"
./mach --no-interactive configure
echo "::endgroup::"

echo "::group::Build"
./mach --no-interactive build
echo "::endgroup::"

echo "::group::Package"
./mach --no-interactive package
# dist/ also holds side products with similar names (…xpt_artifacts.zip and others).
# The package is the one named ventus-<version>.<locale>.<platform>.<zip|tar.gz|tar.xz>.
packages=()
while IFS= read -r path; do packages+=("$path"); done < <(
  find "$work/obj/dist" -maxdepth 1 -type f | grep -E '/ventus-[0-9.]+\.en-US\.[a-z0-9-]+\.(zip|tar\.gz|tar\.xz)$' || true
)
if [[ ${#packages[@]} -ne 1 ]]; then
  echo "error: expected one package in $work/obj/dist, found: ${packages[*]:-none}" >&2
  ls -la "$work/obj/dist" >&2
  exit 1
fi
package="${packages[0]}"
case "$package" in
  *.zip) extension=zip ;;
  *.tar.gz) extension=tar.gz ;;
  *) extension=tar.xz ;;
esac
# The policies are half of the hardening, and the packager leaves out whatever its
# manifest does not list. Refuse a package that lost them.
if [[ $extension == zip ]]; then listing="$(unzip -Z1 "$package")"; else listing="$(tar -tf "$package")"; fi
if ! grep -q '/distribution/policies\.json$' <<<"$listing"; then
  echo "error: $package does not contain distribution/policies.json" >&2
  exit 1
fi
result="$out/ventus-$ventus_version-$target.$extension"
cp "$package" "$result"
if [[ $target == windows-* ]]; then
  # For Windows the packaging step also makes the installer, from the same files.
  # It lands beside the zip, or in a folder below it, depending on the Firefox version.
  name="${package##*/}"
  name="${name%.zip}.installer.exe"
  installer="$(find "$work/obj/dist" -maxdepth 3 -name "$name" -type f -print -quit)"
  if [[ -z "$installer" ]]; then
    echo "error: the build made no installer named $name under $work/obj/dist" >&2
    find "$work/obj/dist" -maxdepth 3 -name '*.exe' -not -path '*/bin/*' >&2 || true
    exit 1
  fi
  cp "$installer" "$out/ventus-$ventus_version-$target-setup.exe"
  result+=" and $out/ventus-$ventus_version-$target-setup.exe"
fi
echo "::endgroup::"
echo "Built $result"
