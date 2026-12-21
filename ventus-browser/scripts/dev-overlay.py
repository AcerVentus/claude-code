#!/usr/bin/env python3
"""Lay the Ventus interface over a stock Firefox, for development and for the UI tests.

A real Ventus build compiles the interface into the browser (see scripts/integrate.py).
That takes hours. This script gives the same interface in seconds: it copies an unpacked
Firefox of the pinned version and adds an AutoConfig file that, at startup, registers
chrome://ventus/ straight from this checkout, applies prefs/ventus.js as default prefs and
hooks the same window-startup entry points the real build uses.

    scripts/dev-overlay.py /path/to/unpacked/firefox /path/to/output

The result is for development only. It keeps Firefox's name and its updater, and its
AutoConfig runs unsandboxed. Never ship it.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
COMPONENT = ROOT / "src/browser/components/ventus"

AUTOCONFIG_PREFS = """\
// Added by Ventus scripts/dev-overlay.py. Development only.
pref("general.config.filename", "ventus-dev.cfg");
pref("general.config.obscure_value", 0);
pref("general.config.sandbox_enabled", false);
"""

AUTOCONFIG_TEMPLATE = """\
// Ventus development overlay. The first line of an AutoConfig file is skipped.
(function () {
  const CONTENT_DIR = %(content_dir)s;
  const CATEGORIES = %(categories)s;
  try {
    const file = path => {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(path);
      return f;
    };
    // chrome://ventus/content/ -> the checkout's content directory.
    const manifest = Services.dirsvc.get("TmpD", Ci.nsIFile);
    manifest.append("ventus-dev.manifest");
    manifest.createUnique(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600);
    const out = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(Ci.nsIFileOutputStream);
    out.init(manifest, 0x02 | 0x08 | 0x20, 0o600, 0);
    const line = "content ventus " + Services.io.newFileURI(file(CONTENT_DIR)).spec + "\\n";
    out.write(line, line.length);
    out.close();
    Components.manager.QueryInterface(Ci.nsIComponentRegistrar).autoRegister(manifest);

    for (const [category, entry, value] of CATEGORIES) {
      Services.catMan.addCategoryEntry(category, entry, value, false, true);
    }

    // The same default prefs the real build compiles in (prefs/ventus.js, pasted in below
    // when the overlay was made).
    const defaults = Services.prefs.getDefaultBranch("");
    const pref = (name, value) => {
      switch (typeof value) {
        case "boolean": defaults.setBoolPref(name, value); break;
        case "number": defaults.setIntPref(name, value); break;
        default: defaults.setStringPref(name, String(value));
      }
    };
%(prefs)s
    defaults.setStringPref("ventus.dev.status", "ok");
  } catch (error) {
    Services.prefs.getDefaultBranch("").setStringPref("ventus.dev.status", "failed: " + error + "\\n" + (error.stack || ""));
  }
})();
"""


def read_categories() -> list[list[str]]:
    """The category lines of ventus.manifest, which the real build registers natively."""
    entries = []
    for raw in (COMPONENT / "ventus.manifest").read_text(encoding="utf-8").splitlines():
        parts = raw.split()
        if len(parts) == 4 and parts[0] == "category":
            entries.append(parts[1:])
    if not entries:
        sys.exit("No category lines found in ventus.manifest")
    return entries


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("firefox", type=pathlib.Path, help="an unpacked Firefox (the directory holding application.ini)")
    parser.add_argument("output", type=pathlib.Path, help="where to write the overlaid copy")
    parser.add_argument("--in-place", action="store_true", help="modify the Firefox directory instead of copying it")
    args = parser.parse_args()

    source = args.firefox.resolve()
    if not (source / "application.ini").is_file():
        sys.exit(f"{source} does not look like an unpacked Firefox (no application.ini)")

    target = source
    if not args.in_place:
        target = args.output.resolve()
        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(source, target, symlinks=True)

    prefs_dir = target / "defaults" / "pref"
    prefs_dir.mkdir(parents=True, exist_ok=True)
    (prefs_dir / "ventus-autoconfig.js").write_text(AUTOCONFIG_PREFS, encoding="utf-8")
    (target / "ventus-dev.cfg").write_text(
        AUTOCONFIG_TEMPLATE
        % {
            "content_dir": json.dumps(str(COMPONENT / "content")),
            "prefs": (ROOT / "prefs" / "ventus.js").read_text(encoding="utf-8"),
            "categories": json.dumps(read_categories()),
        },
        encoding="utf-8",
    )

    policies = ROOT / "policies" / "policies.json"
    if policies.is_file():
        (target / "distribution").mkdir(exist_ok=True)
        shutil.copyfile(policies, target / "distribution" / "policies.json")

    print(f"Ventus development overlay ready: {target}")


if __name__ == "__main__":
    main()
