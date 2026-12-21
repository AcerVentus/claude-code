#!/usr/bin/env python3
"""Track the Firefox release Ventus is built from.

Ventus is Firefox plus the files in this directory. upstream.json records which Firefox
release that is ("the pin") together with the SHA-512 of its source archive. This script
is the only thing that changes the pin, and the only thing that downloads from Mozilla.

    upstream.py status           compare the pin with Mozilla's latest release
    upstream.py bump             move the pin to the latest release, if it is newer
    upstream.py bump-build       same Firefox, another Ventus build (153.8.0esr-2)
    upstream.py info             print the pinned versions and the release tag
    upstream.py release-notes    print the notes for a release of the pinned version
    upstream.py fetch-source     download, verify and unpack the pinned source
    upstream.py fetch-binary     download, verify and unpack Mozilla's own build of the
                                 pinned version (the UI tests run against it)

Every download is checked twice. Mozilla signs a SHA512SUMS file for each release with
its release key; the key's fingerprint is pinned below, so a file is accepted only if
its hash appears in a SHA512SUMS that carries a valid signature from that key. The
source archive must also match the hash in upstream.json, which was recorded when the
pin was moved and reviewed in git.

Needs Python 3.9+, gpg and tar. No third-party packages.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import html
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
PIN_FILE = ROOT / "upstream.json"

VERSIONS_URL = "https://product-details.mozilla.org/1.0/firefox_versions.json"
ARCHIVE_URL = "https://archive.mozilla.org/pub/firefox/releases"
ADVISORY_SITE = "https://www.mozilla.org"

# "Mozilla Software Releases <release@mozilla.com>". This is the long-lived primary
# key; Mozilla signs releases with subkeys of it that are replaced every two years.
MOZILLA_RELEASE_KEY = "14F26682D0916CDD81E37B6D61B7B526D98F0353"

CHANNELS = {
    # channel: (key in firefox_versions.json, page listing its security advisories)
    "esr": ("FIREFOX_ESR", "/en-US/security/known-vulnerabilities/firefox-esr/"),
    "release": ("LATEST_FIREFOX_VERSION", "/en-US/security/known-vulnerabilities/firefox/"),
}

VERSION_RE = re.compile(r"(\d{1,4})\.(\d{1,3})(?:\.(\d{1,3}))?(esr)?")
USER_AGENT = "ventus-upstream-check"


class UpstreamError(Exception):
    pass


# ---------------------------------------------------------------------------
# Versions
# ---------------------------------------------------------------------------


def parse_version(version: str) -> tuple[int, int, int]:
    """'153.8.0esr' -> (153, 8, 0). Raises on anything that is not a release version."""
    match = VERSION_RE.fullmatch(version or "")
    if not match:
        raise UpstreamError(f"Not a Firefox release version: {version!r}")
    return int(match.group(1)), int(match.group(2)), int(match.group(3) or 0)


def bare_version(version: str) -> str:
    """'153.8.0esr' -> '153.8.0'. This is the version Firefox itself reports."""
    parse_version(version)
    return version.removesuffix("esr")


def ventus_version(pin: dict) -> str:
    """
    The version of a Ventus build: Mozilla's own number for the Firefox release it is
    built from, so that one look tells which Mozilla fixes a copy of Ventus has, on
    every platform. A second Ventus build of the same Firefox release (a fix of
    Ventus's own, made with bump-build) is "153.8.0esr-2", and so on.
    """
    parse_version(pin["version"])
    build = int(pin["build"])
    return pin["version"] if build == 1 else f"{pin['version']}-{build}"


def release_tag(pin: dict) -> str:
    return f"ventus-v{ventus_version(pin)}"


def load_pin() -> dict:
    pin = json.loads(PIN_FILE.read_text(encoding="utf-8"))
    if pin.get("channel") not in CHANNELS:
        raise UpstreamError(f"upstream.json: channel must be one of {', '.join(CHANNELS)}")
    parse_version(pin.get("version"))
    if not re.fullmatch(r"[0-9a-f]{128}", pin.get("source_sha512", "")):
        raise UpstreamError("upstream.json: source_sha512 must be 128 hex digits")
    if not isinstance(pin.get("build"), int) or pin["build"] < 1:
        raise UpstreamError("upstream.json: build must be a positive whole number")
    return pin


def save_pin(pin: dict) -> None:
    PIN_FILE.write_text(json.dumps(pin, indent=2) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# Downloads
# ---------------------------------------------------------------------------


def http_get(url: str, attempts: int = 4) -> bytes:
    """Fetch a small file into memory."""
    for attempt in range(1, attempts + 1):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code in (403, 404):
                raise UpstreamError(f"{url}: HTTP {error.code}") from error
            if attempt == attempts:
                raise UpstreamError(f"{url}: {error}") from error
            time.sleep(2**attempt)
    raise AssertionError("unreachable")


def download(url: str, target: pathlib.Path, attempts: int = 4) -> str:
    """Download a large file to disk and return its SHA-512."""
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(target.name + ".part")
    for attempt in range(1, attempts + 1):
        digest = hashlib.sha512()
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=120) as response, open(partial, "wb") as out:
                while chunk := response.read(1 << 20):
                    out.write(chunk)
                    digest.update(chunk)
            partial.replace(target)
            return digest.hexdigest()
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as error:
            partial.unlink(missing_ok=True)
            if attempt == attempts:
                raise UpstreamError(f"{url}: {error}") from error
            time.sleep(2**attempt)
    raise AssertionError("unreachable")


def sha512_of(path: pathlib.Path) -> str:
    digest = hashlib.sha512()
    with open(path, "rb") as handle:
        while chunk := handle.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


# ---------------------------------------------------------------------------
# Mozilla's signatures
# ---------------------------------------------------------------------------


def gpg(home: pathlib.Path, *args: str, stdin: bytes | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["gpg", "--homedir", str(home), "--batch", "--no-tty", "--status-fd", "1", *args],
        input=stdin,
        capture_output=True,
        check=False,
    )


def signature_state(status: str, key: str) -> str:
    """
    What gpg's --status-fd output says about a detached signature: "good" (made by `key`,
    which is in order), "expired" (made by `key`, which has since expired) or "bad"
    (anything else, including a revoked key and an expired signature).
    """
    words = [line.split()[1:] for line in status.splitlines() if line.startswith("[GNUPG:] ")]
    kinds = [fields[0] for fields in words if fields]
    if any(kind in ("BADSIG", "ERRSIG", "REVKEYSIG", "EXPSIG") for kind in kinds):
        return "bad"
    # "VALIDSIG <signing key> ... <primary key>": the last field is the primary key the
    # signing subkey belongs to. Whatever else the KEY file holds, only a signature that
    # leads back to the pinned key counts, and there must be exactly one.
    valid = [fields for fields in words if fields and fields[0] == "VALIDSIG"]
    if len(valid) != 1 or valid[0][-1] != key:
        return "bad"
    verdicts = [kind for kind in kinds if kind in ("GOODSIG", "EXPKEYSIG")]
    if verdicts == ["GOODSIG"]:
        return "good"
    if verdicts == ["EXPKEYSIG"]:
        return "expired"
    return "bad"


def verified_checksums(version: str, pinned_source_sha512: str | None = None) -> dict[str, str]:
    """
    Download the release's SHA512SUMS, check Mozilla's signature on it and return
    {path within the release directory: sha512}.

    Mozilla's signing keys expire every couple of years, so the signature on an older
    release eventually reads "good, but the key has expired". That is accepted only for
    a release that is already pinned, and only when the signed list still holds the
    source hash recorded in upstream.json when the key was current. A new release must
    carry a signature from a key that is in order.
    """
    parse_version(version)
    base = f"{ARCHIVE_URL}/{version}"
    key = http_get(f"{base}/KEY")
    sums = http_get(f"{base}/SHA512SUMS")
    signature = http_get(f"{base}/SHA512SUMS.asc")

    with tempfile.TemporaryDirectory(prefix="ventus-gpg-") as temp:
        home = pathlib.Path(temp)
        home.chmod(0o700)
        imported = gpg(home, "--import", stdin=key)
        if imported.returncode != 0:
            raise UpstreamError(f"gpg could not import Mozilla's KEY file: {imported.stderr.decode(errors='replace')}")
        (home / "SHA512SUMS").write_bytes(sums)
        (home / "SHA512SUMS.asc").write_bytes(signature)
        result = gpg(home, "--verify", str(home / "SHA512SUMS.asc"), str(home / "SHA512SUMS"))
        status = result.stdout.decode(errors="replace")

    checksums = {}
    for line in sums.decode("utf-8", errors="replace").splitlines():
        digest, _, name = line.partition("  ")
        if re.fullmatch(r"[0-9a-f]{128}", digest) and name:
            checksums[name.strip()] = digest

    state = signature_state(status, MOZILLA_RELEASE_KEY)
    if state == "good" and result.returncode != 0:
        state = "bad"
    if state == "expired":
        if pinned_source_sha512 and checksums.get(source_path(version)) == pinned_source_sha512:
            print(f"note: Mozilla's signing key for Firefox {version} has expired since the release; the signed list matches the pinned hash.")
        else:
            raise UpstreamError(
                f"SHA512SUMS for Firefox {version} is signed with a Mozilla key that has EXPIRED, and this "
                "release is not pinned yet. Refusing to use it."
            )
    elif state != "good":
        raise UpstreamError(
            f"SHA512SUMS for Firefox {version} is NOT signed by Mozilla's release key "
            f"({MOZILLA_RELEASE_KEY}). Refusing to use this release.\n{result.stderr.decode(errors='replace')}"
        )
    return checksums


def source_path(version: str) -> str:
    return f"source/firefox-{version}.source.tar.xz"


# ---------------------------------------------------------------------------
# Security advisories
# ---------------------------------------------------------------------------


def advisories_for(channel: str, version: str) -> list[dict]:
    """
    The security advisories Mozilla lists as fixed in this version, as
    [{"id": "mfsa2026-133", "impact": "high", "title": ..., "url": ...}].

    This is information for the commit message and release notes. The pin moves to any
    newer release whether or not this finds advisories, so a change to the page's
    layout cannot hold back an update.
    """
    major, minor, patch = parse_version(version)
    number = f"{major}.{minor}.{patch}" if patch else f"{major}.{minor}"
    if channel != "esr" and not minor and not patch:
        number = str(major)
    anchor = ("firefoxesr" if channel == "esr" else "firefox") + number
    page = http_get(ADVISORY_SITE + CHANNELS[channel][1]).decode("utf-8", errors="replace")

    start = re.search(r'<h3[^>]*\bid="' + re.escape(anchor) + r'"', page)
    if not start:
        return []
    end = page.find("<h3", start.end())
    section = page[start.end() : end if end != -1 else len(page)]
    found = []
    for href, impact, title in re.findall(
        r'<a href="(/[a-zA-Z-]+/security/advisories/mfsa\d{4}-\d+/)"[^>]*>\s*'
        r'<span class="level ([a-z]+)">[^<]*</span>\s*([^<]*?)\s*</a>',
        section,
    ):
        found.append(
            {
                "id": href.rstrip("/").rsplit("/", 1)[-1],
                "impact": impact,
                "title": html.unescape(title),
                "url": ADVISORY_SITE + href,
            }
        )
    return found


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------


def latest_version(channel: str) -> str:
    versions = json.loads(http_get(VERSIONS_URL))
    version = versions.get(CHANNELS[channel][0], "")
    parse_version(version)
    if (channel == "esr") != version.endswith("esr"):
        raise UpstreamError(f"Mozilla reports {version!r} as the latest {channel} version, which does not look like one")
    return version


def write_outputs(values: dict[str, str]) -> None:
    """Hand values to later steps of a GitHub Actions job."""
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as handle:
            for key, value in values.items():
                handle.write(f"{key}={value}\n")


def describe_update(old: dict, new: dict) -> str:
    """A commit message for moving the pin."""
    lines = [f"Ventus: update Firefox base to {new['version']}", ""]
    lines.append(f"Moves the Firefox release Ventus is built from, from {old['version']} to {new['version']}.")
    lines.append(f"Mozilla's signature on the release's checksums was verified against its release key.")
    if parse_version(old["version"])[0] != parse_version(new["version"])[0]:
        lines += ["", "This is a new major version of Firefox. Check the Ventus interface carefully."]
    lines.append("")
    if new["advisories"]:
        lines.append("Security advisories fixed in this release:")
        for advisory in new["advisories"]:
            lines.append(f"- {advisory['id'].upper()} ({advisory['impact']}): {advisory['title']}")
            lines.append(f"  {advisory['url']}")
    else:
        lines.append("Mozilla lists no security advisories for this release (yet).")
    return "\n".join(lines) + "\n"


def cmd_status(args) -> int:
    pin = load_pin()
    latest = latest_version(pin["channel"])
    newer = parse_version(latest) > parse_version(pin["version"])
    print(f"Channel:  {pin['channel']}")
    print(f"Pinned:   Firefox {pin['version']} (Ventus {ventus_version(pin)})")
    print(f"Latest:   Firefox {latest}")
    print("An update is available." if newer else "Ventus is on the latest release.")
    write_outputs({"update_available": str(newer).lower(), "latest": latest, "pinned": pin["version"]})
    return 0


def cmd_bump(args) -> int:
    pin = load_pin()
    latest = latest_version(pin["channel"])
    if parse_version(latest) <= parse_version(pin["version"]):
        print(f"Firefox {pin['version']} is the latest {pin['channel']} release. Nothing to do.")
        write_outputs({"updated": "false", "version": pin["version"], "tag": release_tag(pin)})
        return 0

    print(f"Firefox {latest} is out (pinned: {pin['version']}). Verifying Mozilla's signature...")
    checksums = verified_checksums(latest)
    digest = checksums.get(source_path(latest))
    if not digest:
        # The release is announced before its source archive is uploaded. Try again later.
        raise UpstreamError(f"Mozilla's SHA512SUMS for {latest} does not list {source_path(latest)} yet")

    try:
        advisories = advisories_for(pin["channel"], latest)
    except UpstreamError as error:
        print(f"warning: could not read the security advisories: {error}", file=sys.stderr)
        advisories = []

    new = dict(pin)
    new.update(
        version=latest,
        source_sha512=digest,
        build=1,
        updated=datetime.date.today().isoformat(),
        advisories=advisories,
    )
    save_pin(new)
    message = describe_update(pin, new)
    if args.message_file:
        pathlib.Path(args.message_file).write_text(message, encoding="utf-8")
    print(message)
    write_outputs({"updated": "true", "version": latest, "tag": release_tag(new)})
    return 0


def cmd_bump_build(args) -> int:
    pin = load_pin()
    pin["build"] += 1
    pin["updated"] = datetime.date.today().isoformat()
    save_pin(pin)
    print(f"Ventus {ventus_version(pin)} (Firefox {pin['version']})")
    write_outputs({"version": pin["version"], "tag": release_tag(pin)})
    return 0


def cmd_info(args) -> int:
    pin = load_pin()
    values = {
        "firefox_version": pin["version"],
        "ventus_version": ventus_version(pin),
        "tag": release_tag(pin),
        "channel": pin["channel"],
    }
    for key, value in values.items():
        print(f"{key}={value}")
    write_outputs(values)
    return 0


def release_notes(pin: dict) -> str:
    version = ventus_version(pin)
    lines = [f"Ventus {version}, built from Firefox {pin['version']}.", ""]
    lines.append("### Security fixes in this Firefox release")
    lines.append("")
    if pin.get("advisories"):
        for advisory in pin["advisories"]:
            lines.append(f"- [{advisory['id'].upper()}]({advisory['url']}) ({advisory['impact']}): {advisory['title']}")
    else:
        lines.append("Mozilla lists no security advisories for this release.")
    lines += [
        "",
        "### Install",
        "",
        f"- **Windows (64-bit):** download and run `ventus-{version}-windows-x64-setup.exe`. It asks where to install",
        "  Ventus; to update, run the new installer and keep the folder it offers. Your tabs, Spaces, passwords and",
        "  settings are kept. The build is not code-signed, so Windows SmartScreen warns the first time: choose",
        f"  *More info*, then *Run anyway*. (`ventus-{version}-windows-x64.zip` holds the same files, to run Ventus",
        "  without installing it.)",
        f"- **macOS, Apple silicon:** `ventus-{version}-macos-arm64.dmg`. **macOS, Intel:** `ventus-{version}-macos-x64.dmg`.",
        "  Open it and drag Ventus to Applications. The build is not notarised by Apple, so the first time you open it",
        "  macOS says *“Ventus” Not Opened*. Choose *Done*, open *System Settings › Privacy & Security*, scroll down and",
        "  choose *Open Anyway*. Or run `xattr -dr com.apple.quarantine /Applications/Ventus.app` in Terminal once.",
    ]
    return "\n".join(lines)


def cmd_release_notes(args) -> int:
    print(release_notes(load_pin()))
    return 0


def unpack(archive: pathlib.Path, dest: pathlib.Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    # GNU and BSD tar both refuse to write outside the target directory.
    subprocess.run(["tar", "-xf", str(archive), "-C", str(dest), "--no-same-owner"], check=True)


def cmd_fetch_source(args) -> int:
    pin = load_pin()
    version = pin["version"]
    dest = pathlib.Path(args.dest).resolve()
    tree = dest / f"firefox-{bare_version(version)}"
    if tree.exists():
        if not args.force:
            raise UpstreamError(f"{tree} already exists. Remove it or pass --force.")
        shutil.rmtree(tree)

    archive = pathlib.Path(args.cache or dest).resolve() / f"firefox-{version}.source.tar.xz"
    if archive.is_file() and sha512_of(archive) == pin["source_sha512"]:
        print(f"Using {archive}")
    else:
        print(f"Downloading the Firefox {version} source...")
        download(f"{ARCHIVE_URL}/{version}/{source_path(version)}", archive)

    actual = sha512_of(archive)
    if actual != pin["source_sha512"]:
        archive.unlink(missing_ok=True)
        raise UpstreamError(f"The source archive does not match upstream.json.\n  expected {pin['source_sha512']}\n  got      {actual}")
    if verified_checksums(version, pin["source_sha512"]).get(source_path(version)) != actual:
        raise UpstreamError("The hash in upstream.json is not in Mozilla's signed SHA512SUMS for this release.")
    print("Checksum and Mozilla's signature are good. Unpacking...")
    unpack(archive, dest)
    if not (tree / "mach").is_file():
        raise UpstreamError(f"Expected the archive to unpack to {tree}")
    if not args.keep_archive:
        archive.unlink()
    print(tree)
    write_outputs({"source_dir": str(tree)})
    return 0


def cmd_fetch_binary(args) -> int:
    pin = load_pin()
    version = pin["version"]
    if not re.fullmatch(r"[a-z0-9_-]+", args.platform) or not re.fullmatch(r"[A-Za-z-]+", args.locale):
        raise UpstreamError("Bad platform or locale")
    prefix = f"{args.platform}/{args.locale}/"
    checksums = verified_checksums(version, pin["source_sha512"])
    wanted = (f"firefox-{version}.tar.xz", f"firefox-{version}.tar.bz2")
    candidates = [name for name in checksums if name.startswith(prefix) and name[len(prefix):] in wanted]
    if len(candidates) != 1:
        raise UpstreamError(f"Expected one archive under {prefix} in SHA512SUMS, found {candidates}")
    name = candidates[0]
    dest = pathlib.Path(args.dest).resolve()
    if (dest / "firefox").exists():
        shutil.rmtree(dest / "firefox")
    archive = dest / pathlib.PurePosixPath(name).name
    print(f"Downloading Mozilla's build of Firefox {version} for {args.platform}...")
    actual = download(f"{ARCHIVE_URL}/{version}/{name}", archive)
    if actual != checksums[name]:
        archive.unlink(missing_ok=True)
        raise UpstreamError(f"{name} does not match Mozilla's signed checksum")
    unpack(archive, dest)
    archive.unlink()
    print(dest / "firefox")
    write_outputs({"firefox_dir": str(dest / "firefox")})
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("status", help="compare the pin with Mozilla's latest release").set_defaults(run=cmd_status)

    bump = commands.add_parser("bump", help="move the pin to the latest release, if it is newer")
    bump.add_argument("--message-file", help="write a commit message describing the update to this file")
    bump.set_defaults(run=cmd_bump)

    commands.add_parser("bump-build", help="same Firefox, new Ventus build number").set_defaults(run=cmd_bump_build)
    commands.add_parser("info", help="print the pinned versions").set_defaults(run=cmd_info)
    commands.add_parser("release-notes", help="print the notes for a release").set_defaults(run=cmd_release_notes)

    source = commands.add_parser("fetch-source", help="download, verify and unpack the pinned source")
    source.add_argument("--dest", required=True, help="directory to unpack into")
    source.add_argument("--cache", help="directory to keep the archive in (default: --dest)")
    source.add_argument("--keep-archive", action="store_true", help="do not delete the archive after unpacking")
    source.add_argument("--force", action="store_true", help="replace an existing source tree")
    source.set_defaults(run=cmd_fetch_source)

    binary = commands.add_parser("fetch-binary", help="download, verify and unpack Mozilla's build")
    binary.add_argument("--dest", required=True)
    binary.add_argument("--platform", default="linux-x86_64")
    binary.add_argument("--locale", default="en-US")
    binary.set_defaults(run=cmd_fetch_binary)

    args = parser.parse_args(argv)
    try:
        return args.run(args)
    except UpstreamError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
