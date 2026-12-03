#!/usr/bin/env python3
"""Check prefs/ventus.js against a Firefox source tree.

    scripts/check-prefs.py /path/to/firefox-source

Fails when the file has a line that is not a plain pref("name", value); or when a
Firefox preference it sets is no longer mentioned anywhere in the places Firefox defines
and reads preferences. A preference that upstream renamed or removed would otherwise
silently stop doing anything, which matters most for the security settings.
"""

from __future__ import annotations

import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PREF_LINE = re.compile(r'^pref\("([A-Za-z0-9_.\-]+)", (true|false|-?\d+|"(?:[^"\\]|\\.)*")\);$')

# Where upstream defines preferences. Searched first because it is fast.
DEFINITION_FILES = [
    "browser/app/profile/firefox.js",
    "modules/libpref/init/all.js",
    "modules/libpref/init/StaticPrefList.yaml",
    "toolkit/components/telemetry/app/TelemetryUtils.sys.mjs",
]
# Preferences that are only read from code, with no default defined anywhere.
SEARCH_DIRS = ["browser", "toolkit", "modules", "netwerk", "security", "dom", "extensions", "services", "uriloader"]


def read_prefs(path: pathlib.Path) -> list[str]:
    names = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        line = line.strip()
        if not line or line.startswith("//"):
            continue
        match = PREF_LINE.match(line)
        if not match:
            sys.exit(f"{path}:{number}: not a plain pref(\"name\", value); line: {line}")
        names.append(match.group(1))
    duplicates = sorted({name for name in names if names.count(name) > 1})
    if duplicates:
        sys.exit(f"{path}: set more than once: {', '.join(duplicates)}")
    return names


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    source = pathlib.Path(sys.argv[1])
    names = read_prefs(ROOT / "prefs" / "ventus.js")
    upstream = [name for name in names if not name.startswith("ventus.")]

    haystack = ""
    for relative in DEFINITION_FILES:
        path = source / relative
        if path.is_file():
            haystack += path.read_text(encoding="utf-8", errors="replace")
    missing = [name for name in upstream if f'"{name}"' not in haystack and f"name: {name}\n" not in haystack]

    still_missing = []
    for name in missing:
        found = subprocess.run(
            ["grep", "-rIlF", "--include=*.js", "--include=*.mjs", "--include=*.cpp", "--include=*.h",
             "--include=*.yaml", "--include=*.json", "--include=*.rs", "-m1", "-e", name, *SEARCH_DIRS],
            cwd=source, capture_output=True, text=True,
        )
        if not found.stdout.strip():
            still_missing.append(name)

    print(f"{len(names)} preferences, {len(upstream)} of them Firefox's.")
    if still_missing:
        print("Not found in this Firefox source (renamed or removed upstream?):")
        for name in still_missing:
            print(f"  {name}")
        sys.exit(1)
    print("All of them exist in this Firefox source.")


if __name__ == "__main__":
    main()
