#!/usr/bin/env python3
"""Turn an unpacked Firefox source tree into the Ventus source tree.

    scripts/integrate.py /path/to/firefox-153.8.0

Ventus changes Firefox in as few places as it can, so that it keeps applying when
Mozilla releases an update:

  browser/components/ventus/     added: the Ventus interface (src/ in this directory)
  browser/branding/ventus/       added: Firefox's unofficial branding, with the Ventus
                                 name and icon (branding/ in this directory)
  browser/components/moz.build   one line, to build the new component
  browser/app/profile/firefox.js prefs/ventus.js appended to the default prefs
  browser/app/distribution/      policies/policies.json added, and built in
  browser/moz.configure          the vendor name, which decides where profiles live,
                                 and the browser name websites are told
  browser/app/macbuild/.../Info.plist.in
                                 use the Ventus .icns rather than Mozilla's compiled icon
  browser/installer/windows/     the Windows installer: always asks for the folder,
                                 reports nothing to Mozilla, is named Ventus
  toolkit/moz.configure          Mozilla's desktop launcher is not built
  toolkit/profile/nsToolkitProfileService.cpp
                                 a copy of Ventus in a new folder keeps the profile in use

Each edit names the exact text it expects to find. If Mozilla has changed that text the
script stops and says which edit failed, and nothing is built from a half-edited tree.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import upstream  # noqa: E402

STAMP = ".ventus-integrated"


class IntegrationError(Exception):
    pass


def read(path: pathlib.Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError as error:
        raise IntegrationError(f"{path}: {error.strerror}. Has Firefox moved this file?") from error


def replace_once(path: pathlib.Path, old: str, new: str) -> None:
    """Replace the one occurrence of old in the file. Anything else is an error."""
    text = read(path)
    count = text.count(old)
    if count != 1:
        raise IntegrationError(
            f"{path}: expected to find this text once, found it {count} times:\n    {old.strip()}\n"
            "Firefox has changed here. Update scripts/integrate.py to match."
        )
    path.write_text(text.replace(old, new), encoding="utf-8")


def sub_line(path: pathlib.Path, pattern: str, replacement: str) -> None:
    """Replace the one line matching pattern."""
    text = read(path)
    new, count = re.subn(pattern, lambda _: replacement, text, flags=re.MULTILINE)
    if count != 1:
        raise IntegrationError(
            f"{path}: expected one line matching {pattern!r}, found {count}.\n"
            "Firefox has changed here. Update scripts/integrate.py to match."
        )
    path.write_text(new, encoding="utf-8")


def js_string(value: str) -> str:
    return json.dumps(value)


# ---------------------------------------------------------------------------
# The steps
# ---------------------------------------------------------------------------


def add_component(tree: pathlib.Path) -> None:
    target = tree / "browser/components/ventus"
    shutil.copytree(ROOT / "src/browser/components/ventus", target)
    replace_once(tree / "browser/components/moz.build", '    "urlbar",\n', '    "urlbar",\n    "ventus",\n')


# The first line of the block below as it ends up in a compiled build, where comments
# are gone. scripts/refresh-package.py looks for it to replace the block.
PREFS_START = 'pref("ventus.prefs.start", true);'


def prefs_block(brand: dict, pin: dict) -> str:
    """Everything Ventus appends to Firefox's default prefs."""
    prefs = read(ROOT / "prefs/ventus.js")
    # firefox.js goes through Mozilla's preprocessor, which reads a leading "#" as a
    # directive.
    for number, line in enumerate(prefs.splitlines(), 1):
        if line.lstrip().startswith("#"):
            raise IntegrationError(f"prefs/ventus.js:{number}: a line may not start with '#'")
    releases = f"https://api.github.com/repos/{brand['repository']}/releases?per_page=100"
    block = [
        "",
        "// ---------------------------------------------------------------------------",
        "// Ventus. Appended by scripts/integrate.py; later lines win over earlier ones.",
        "// ---------------------------------------------------------------------------",
        PREFS_START,
        prefs.rstrip("\n"),
        "",
        "// This build.",
        f'pref("ventus.build.version", {js_string(upstream.ventus_version(pin))});',
        f'pref("ventus.build.firefox", {js_string(pin["version"])});',
        f'pref("ventus.update.url", {js_string(releases)});',
        "",
    ]
    return "\n".join(block)


def add_prefs(tree: pathlib.Path, brand: dict, pin: dict) -> None:
    path = tree / "browser/app/profile/firefox.js"
    text = read(path)
    path.write_text(text.rstrip("\n") + "\n" + prefs_block(brand, pin), encoding="utf-8")


def add_policies(tree: pathlib.Path) -> None:
    directory = tree / "browser/app/distribution"
    policies = json.loads(read(ROOT / "policies/policies.json"))  # must be valid JSON
    (directory / "policies.json").write_text(json.dumps(policies, indent=2) + "\n", encoding="utf-8")
    build = directory / "moz.build"
    if 'DIST_SUBDIR = ""' not in read(build):
        raise IntegrationError(f"{build}: no longer installs into the application directory")
    with open(build, "a", encoding="utf-8") as handle:
        handle.write('\n# Ventus\nFINAL_TARGET_FILES.distribution += [\n    "policies.json",\n]\n')
    # Building the file is not enough: the packager only takes what the package
    # manifest lists, and it lists distribution/ for Mozilla's own builds only.
    replace_once(
        tree / "browser/installer/package-manifest.in",
        "#if defined(BUILT_BY_MOZILLA)\n@RESPATH@/distribution/*\n#endif\n",
        "#if defined(BUILT_BY_MOZILLA)\n@RESPATH@/distribution/*\n#endif\n\n; Ventus\n@RESPATH@/distribution/policies.json\n",
    )


def add_branding(tree: pathlib.Path, brand: dict) -> None:
    name = brand["name"]
    home = f"https://github.com/{brand['repository']}"
    source = tree / "browser/branding/unofficial"
    target = tree / "browser/branding/ventus"
    if not source.is_dir():
        raise IntegrationError(f"{source}: Firefox's unofficial branding is gone")
    shutil.copytree(source, target)

    # The Ventus icon in place of the Nightly one. Every file must replace an existing
    # one: a file Firefox no longer uses would silently do nothing.
    ours = ROOT / "branding"
    for path in sorted(p for p in ours.rglob("*") if p.is_file()):
        relative = path.relative_to(ours)
        if not (target / relative).is_file():
            raise IntegrationError(f"browser/branding/unofficial/{relative} no longer exists; update scripts/make-branding.py")
        shutil.copyfile(path, target / relative)

    sub_line(target / "configure.sh", r"^MOZ_APP_DISPLAYNAME=.*$", f"MOZ_APP_DISPLAYNAME={name}")
    sub_line(target / "configure.sh", r"^MOZ_MACBUNDLE_ID=.*$", f"MOZ_MACBUNDLE_ID={brand['mac_bundle_id']}")

    ftl = target / "locales/en-US/brand.ftl"
    for key in ("-brand-shorter-name", "-brand-short-name", "-brand-shortcut-name", "-brand-full-name", "-brand-product-name"):
        sub_line(ftl, rf"^{re.escape(key)} = .*$", f"{key} = {name}")
    sub_line(ftl, r"^-vendor-short-name = .*$", f"-vendor-short-name = {brand['vendor']}")

    properties = target / "locales/en-US/brand.properties"
    for key in ("brandShorterName", "brandShortName", "brandFullName"):
        sub_line(properties, rf"^{key}=.*$", f"{key}={name}")

    nsi = target / "branding.nsi"
    for key, value in (
        ("BrandFullNameInternal", name),
        ("BrandFullName", name),
        ("CompanyName", brand["vendor"]),
        ("URLInfoAbout", home),
        ("HelpLink", home),
        ("URLSystemRequirements", home),
    ):
        sub_line(nsi, rf'^!define {key}\s+".*"$', f'!define {key} "{value}"')

    prefs = target / "pref/firefox-branding.js"
    for key in ("app.update.url.manual", "app.update.url.details"):
        sub_line(prefs, rf'^pref\("{re.escape(key)}",.*$', f'pref("{key}", {js_string(home + "/releases")});')


def add_installer(tree: pathlib.Path, brand: dict) -> None:
    """
    The Windows installer: Firefox's own (the build makes it next to the zip), changed
    in three ways.
    """
    nsis = tree / "browser/installer/windows/nsis"

    # 1. It always asks where to install. Firefox first offers "Standard" or "Custom"
    #    and only a custom install shows the folder. Here every install is a custom
    #    one and that question is skipped. The folder offered is the one Ventus is
    #    already installed in, if any (LeaveOptionsCommon looks it up), so installing
    #    a newer version over an older one is: run the installer, press Next.
    replace_once(
        nsis / "installer.nsi",
        "Function preOptions\n",
        "Function preOptions\n"
        "  ; Ventus: no Standard or Custom. Every install asks for the folder.\n"
        "  StrCpy $InstallType ${INSTALLTYPE_CUSTOM}\n"
        "  ${LeaveOptionsCommon}\n"
        "  Abort\n"
        "\n",
    )

    # 2. It tells Mozilla nothing. Firefox's installer reports each install to
    #    Mozilla's telemetry server (Windows version, whether it was an upgrade, how
    #    long each page was open...), and its uninstaller sends a last report and
    #    offers a survey on mozilla.com. The reports are still put together, because
    #    much else hangs off that code, but they are never sent.
    replace_once(
        nsis / "telemetry.nsh",
        "  nsJSON::Set /http ping\n",
        "  ; Ventus: the report is not sent.\n",
    )
    replace_once(
        nsis / "uninstaller.nsi",
        '    HttpPostFile::Post $6 "Content-Type: application/json$\\r$\\n" $5\n',
        '    ; Ventus: the report is not sent, only deleted below.\n    Push "not sent"\n',
    )
    replace_once(
        nsis / "uninstaller.nsi",
        "!define MUI_FINISHPAGE_SHOWREADME\n"
        "!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED\n"
        "!define MUI_FINISHPAGE_SHOWREADME_TEXT $(UN_SURVEY_CHECKBOX_LABEL)\n"
        "!define MUI_FINISHPAGE_SHOWREADME_FUNCTION un.Survey\n",
        "; Ventus: no survey.\n",
    )
    # Firefox notes in the registry that its launcher may report failures, until the
    # browser's first start corrects the note from its settings. Start with "no".
    replace_once(
        nsis / "installer.nsi",
        'WriteRegDWORD HKCU ${MOZ_LAUNCHER_SUBKEY} "$INSTDIR\\${FileMainEXE}|Telemetry" 1\n',
        'WriteRegDWORD HKCU ${MOZ_LAUNCHER_SUBKEY} "$INSTDIR\\${FileMainEXE}|Telemetry" 0\n',
    )
    # Nothing may be left that sends. These are the ways an installer script has. The
    # stub installer, which downloads Firefox, is a separate program that the 64-bit
    # build does not make; its files are the only ones passed over.
    shared = tree / "toolkit/mozapps/installer/windows/nsis"
    scripts = [path for folder in (nsis, shared) for path in sorted(folder.glob("*.ns[ih]"))]
    if len(scripts) < 10:
        raise IntegrationError(f"{nsis}: the installer's scripts have moved. Update scripts/integrate.py.")
    for path in scripts:
        if "stub" in path.name:
            continue
        text = read(path)
        for call in ("nsJSON::Set /http", "HttpPostFile::Post", "InetBgDL::", "inetc::", "NSISdl::"):
            if call in text:
                raise IntegrationError(f"{path}: still contains {call}. Update scripts/integrate.py.")

    # 3. It is called Ventus while it unpacks, and in Windows' list of installed apps
    #    it is published by Ventus, not by Mozilla.
    replace_once(nsis / "shared.nsh", '"Publisher" "Mozilla" 0', '"Publisher" "${CompanyName}" 0')
    replace_once(tree / "browser/installer/windows/app.tag", 'Title="Mozilla Firefox"', f'Title="{brand["name"]}"')


def drop_desktop_launcher(tree: pathlib.Path) -> None:
    """
    Windows builds of Firefox come with desktop-launcher.exe, a small program meant to
    be put on the Desktop: it starts Firefox, and when it cannot find Firefox it
    downloads Mozilla's installer and runs it. It looks for Firefox, not for Ventus,
    so in a Ventus folder all it could ever do is the download. It is not built.
    """
    replace_once(
        tree / "toolkit/moz.configure",
        "    def desktop_launcher_enabled(abi):\n        return abi == \"msvc\"\n",
        "    def desktop_launcher_enabled(abi):\n        return False  # Ventus\n",
    )


def keep_profile(tree: pathlib.Path) -> None:
    """
    A copy of Ventus in a new folder carries on with the profile already in use.

    Firefox gives every folder it is run from a profile of its own, so that Firefox
    Nightly and Firefox proper, installed side by side, do not share one. For Ventus
    that rule only ever loses things: unzip a new version next to the old one, or move
    from the zip to the installer, and the browser comes up empty, tabs and Spaces and
    passwords apparently gone. So on its first run from a folder, when there are
    profiles from other folders, Ventus takes the most recently used of them.

    Firefox already has the code that adopts another folder's profile, for folders
    whose name changed case. This points that code at the profile found.
    """
    replace_once(
        tree / "toolkit/profile/nsToolkitProfileService.cpp",
        "  if (mIsFirstRun && mUseDedicatedProfile &&\n"
        "      !mInstallSection.Equals(mLegacyInstallSection)) {\n",
        """  if (mIsFirstRun && mUseDedicatedProfile) {
    // Ventus: on the first run from this folder, carry on with the profile
    // that was last used from another folder instead of starting an empty one.
    // The block below adopts the default profile of mLegacyInstallSection.
    nsCString ventusDefault;
    if (NS_FAILED(mProfileDB.GetString(mLegacyInstallSection.get(), "Default",
                                       ventusDefault)) ||
        ventusDefault.IsEmpty()) {
      PRTime ventusNewest = 0;
      for (const nsCString& ventusInstall : GetKnownInstalls()) {
        nsCString ventusWanted;
        if (ventusInstall.Equals(mInstallSection) ||
            NS_FAILED(mProfileDB.GetString(ventusInstall.get(), "Default",
                                           ventusWanted)) ||
            ventusWanted.IsEmpty()) {
          continue;
        }
        for (RefPtr<nsToolkitProfile> ventusProfile : mProfiles) {
          bool ventusIsRelative;
          nsCString ventusDescriptor;
          GetProfileDescriptor(ventusProfile, &ventusIsRelative,
                               ventusDescriptor);
          if (!ventusDescriptor.Equals(ventusWanted)) {
            continue;
          }
          // A profile whose folder is gone is not one to carry on with.
          nsCOMPtr<nsIFile> ventusRoot = ventusProfile->GetRootDir();
          bool ventusExists = false;
          if (!ventusRoot || NS_FAILED(ventusRoot->Exists(&ventusExists)) ||
              !ventusExists) {
            break;
          }
          // prefs.js is written every time a profile is used.
          PRTime ventusUsed = 1;
          nsCOMPtr<nsIFile> ventusPrefs;
          if (NS_SUCCEEDED(ventusRoot->Clone(getter_AddRefs(ventusPrefs))) &&
              NS_SUCCEEDED(ventusPrefs->AppendNative("prefs.js"_ns))) {
            PRTime ventusModified = 0;
            if (NS_SUCCEEDED(
                    ventusPrefs->GetLastModifiedTime(&ventusModified)) &&
                ventusModified > ventusUsed) {
              ventusUsed = ventusModified;
            }
          }
          if (ventusUsed > ventusNewest) {
            ventusNewest = ventusUsed;
            mLegacyInstallSection = ventusInstall;
          }
          break;
        }
      }
    }
  }

  if (mIsFirstRun && mUseDedicatedProfile &&
      !mInstallSection.Equals(mLegacyInstallSection)) {
""",
    )


def set_vendor(tree: pathlib.Path, brand: dict) -> None:
    # Profiles then live under "Ventus" (for example %APPDATA%\Ventus\Ventus on Windows),
    # never inside a Firefox profile directory.
    #
    # Websites still see "Firefox" in the User-Agent header. Without the second line
    # the name "Ventus" is added to it, which makes its users stand out. (Neither value
    # can be given in a mozconfig; the build only takes them from here.)
    replace_once(
        tree / "browser/moz.configure",
        'imply_option("MOZ_APP_VENDOR", "Mozilla")\n',
        f'imply_option("MOZ_APP_VENDOR", "{brand["vendor"]}")\nimply_option("MOZ_APP_UA_NAME", "Firefox")\n',
    )


def use_icns(tree: pathlib.Path) -> None:
    # Info.plist names an icon inside Assets.car, a compiled asset catalogue that can
    # only be made with Apple's tools and that holds Mozilla's Nightly icon. Without
    # the name, macOS uses CFBundleIconFile: the Ventus firefox.icns.
    replace_once(
        tree / "browser/app/macbuild/Contents/Info.plist.in",
        "\t<key>CFBundleIconName</key>\n\t<string>AppIcon</string>\n",
        "",
    )


def check_python_syntax(tree: pathlib.Path) -> None:
    for relative in (
        "browser/components/moz.build",
        "browser/components/ventus/moz.build",
        "browser/app/distribution/moz.build",
        "browser/moz.configure",
        "toolkit/moz.configure",
    ):
        try:
            compile(read(tree / relative), relative, "exec")
        except SyntaxError as error:
            raise IntegrationError(f"{relative}: {error}") from error


def integrate(tree: pathlib.Path) -> dict:
    if not (tree / "browser/components/moz.build").is_file() or not (tree / "mach").is_file():
        raise IntegrationError(f"{tree} is not a Firefox source tree")
    if (tree / STAMP).exists():
        raise IntegrationError(f"{tree} has already been integrated. Start from a fresh copy of the Firefox source.")

    brand = json.loads(read(ROOT / "brand.json"))
    for key in ("name", "vendor", "mac_bundle_id"):
        if not re.fullmatch(r"[A-Za-z][A-Za-z0-9]{0,30}", brand.get(key, "")):
            raise IntegrationError(f"brand.json: {key} must be a single plain word")
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", brand.get("repository", "")):
        raise IntegrationError("brand.json: repository must look like owner/name")

    pin = upstream.load_pin()
    display = read(tree / "browser/config/version_display.txt").strip()
    if upstream.parse_version(display) != upstream.parse_version(pin["version"]):
        raise IntegrationError(f"{tree} is Firefox {display}, but upstream.json pins {pin['version']}")

    add_component(tree)
    add_prefs(tree, brand, pin)
    add_policies(tree)
    add_branding(tree, brand)
    add_installer(tree, brand)
    drop_desktop_launcher(tree)
    keep_profile(tree)
    set_vendor(tree, brand)
    use_icns(tree)
    check_python_syntax(tree)

    stamp = {"ventus": upstream.ventus_version(pin), "firefox": pin["version"]}
    (tree / STAMP).write_text(json.dumps(stamp) + "\n", encoding="utf-8")
    return stamp


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("tree", help="an unpacked, unmodified Firefox source tree of the pinned version")
    args = parser.parse_args()
    try:
        stamp = integrate(pathlib.Path(args.tree).resolve())
    except (IntegrationError, upstream.UpstreamError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"Ventus {stamp['ventus']} is ready to build in {args.tree}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
