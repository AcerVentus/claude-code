#!/usr/bin/env python3
"""Lay this checkout's interface files over an already compiled Ventus.

Compiling Ventus takes an hour or more. Most changes are to the interface (the files
under src/browser/components/ventus/content), the default settings (prefs/ventus.js) or
the policies, and none of those needs the compiler: the interface files and the
settings sit in the build's browser/omni.ja archive and policies.json is a file next to
it. This script replaces them in an unpacked build, so that a change can be tried on
Windows and macOS in minutes.

    scripts/refresh-package.py /path/to/app

where /path/to/app is the directory that holds application.ini: the unpacked "ventus"
folder on Windows, Ventus.app/Contents/Resources on macOS.

It does not touch anything else. A change to branding/, the build options, the
category entries in ventus.manifest or the Firefox version needs a real build
(scripts/build.sh). On macOS, sign the app again afterwards (scripts/package-macos.sh
does both when VENTUS_REFRESH=1).
"""

from __future__ import annotations

import argparse
import configparser
import json
import os
import pathlib
import shutil
import struct
import sys
import zipfile
import zlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import integrate  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
PREFS = "defaults/preferences/firefox.js"
CONTENT = ROOT / "src/browser/components/ventus/content"
MARKER = "content/ventus/VentusGlue.sys.mjs"


def read_archive(path: pathlib.Path) -> list[tuple[str, bytes]]:
    """Read every file in a zip archive, in order.

    Firefox writes omni.ja with the list of files at the front instead of the back.
    That is a valid zip, but Python's zipfile refuses it, so read the list here.
    """
    data = path.read_bytes()
    end = data.rfind(b"PK\x05\x06")
    if end < 0:
        raise SystemExit(f"{path}: not a zip archive")
    count, size, offset = struct.unpack_from("<HII", data, end + 10)
    entries = []
    position = offset
    for _ in range(count):
        if data[position : position + 4] != b"PK\x01\x02":
            raise SystemExit(f"{path}: damaged list of files")
        method, = struct.unpack_from("<H", data, position + 10)
        compressed, _plain, name_length, extra_length, comment_length = struct.unpack_from("<IIHHH", data, position + 20)
        local, = struct.unpack_from("<I", data, position + 42)
        name = data[position + 46 : position + 46 + name_length].decode("utf-8")
        position += 46 + name_length + extra_length + comment_length

        if data[local : local + 4] != b"PK\x03\x04":
            raise SystemExit(f"{path}: damaged entry {name}")
        local_name, local_extra = struct.unpack_from("<HH", data, local + 26)
        start = local + 30 + local_name + local_extra
        body = data[start : start + compressed]
        if method == 8:
            body = zlib.decompress(body, -15)
        elif method != 0:
            raise SystemExit(f"{path}: {name} uses compression method {method}, which this script cannot read")
        entries.append((name, body))
    return entries


def refresh_prefs(text: str, block: str) -> str:
    """
    Replace the settings Ventus appended to Firefox's defaults with this checkout's.
    A build from before the block had a first line to find keeps its old block; the new
    one goes after it, and later lines win.
    """
    start = text.find(integrate.PREFS_START)
    if start >= 0:
        text = text[:start]
    return text.rstrip("\n") + "\n" + block


def refresh_interface(omni: pathlib.Path, prefs_block: str) -> int:
    entries = read_archive(omni)
    if sum(name == PREFS for name, _ in entries) != 1:
        raise SystemExit(f"{omni}: expected one {PREFS}")
    entries = [(name, refresh_prefs(body.decode("utf-8"), prefs_block).encode("utf-8") if name == PREFS else body) for name, body in entries]
    markers = [name for name, _ in entries if name.endswith(MARKER)]
    if len(markers) != 1:
        raise SystemExit(f"{omni}: expected one {MARKER}, found {markers or 'none'}. Is this a Ventus build?")
    prefix = markers[0][: -len("VentusGlue.sys.mjs")]

    fresh = {
        prefix + path.relative_to(CONTENT).as_posix(): path.read_bytes()
        for path in sorted(CONTENT.rglob("*"))
        if path.is_file()
    }
    kept = [(name, body) for name, body in entries if not name.startswith(prefix)]

    temporary = omni.with_name(omni.name + ".new")
    with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, body in kept + sorted(fresh.items()):
            info = zipfile.ZipInfo(name, date_time=(2010, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, body)
    os.replace(temporary, omni)
    return len(fresh)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("app", type=pathlib.Path, help="the directory of an unpacked Ventus that holds application.ini")
    args = parser.parse_args()

    app = args.app.resolve()
    ini = configparser.ConfigParser(interpolation=None)
    if not ini.read(app / "application.ini", encoding="utf-8"):
        sys.exit(f"{app} does not look like an unpacked browser (no application.ini)")
    built = ini.get("App", "Version", fallback="")
    pinned = json.loads((ROOT / "upstream.json").read_text(encoding="utf-8"))["version"].removesuffix("esr")
    if built != pinned:
        sys.exit(f"{app} is built from Firefox {built}, but this checkout is pinned to {pinned}. Build it again with scripts/build.sh.")

    pin = json.loads((ROOT / "upstream.json").read_text(encoding="utf-8"))
    brand = json.loads((ROOT / "brand.json").read_text(encoding="utf-8"))
    count = refresh_interface(app / "browser" / "omni.ja", integrate.prefs_block(brand, pin))
    (app / "distribution").mkdir(exist_ok=True)
    shutil.copyfile(ROOT / "policies/policies.json", app / "distribution" / "policies.json")
    print(f"Refreshed {count} interface files, the default settings and policies.json in {app}")


if __name__ == "__main__":
    main()
