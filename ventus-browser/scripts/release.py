#!/usr/bin/env python3
"""Publish Ventus packages as a GitHub release, one platform at a time if need be.

    release.py status           is the pinned version fully released? (for workflows)
    release.py status --no-retry    the same, without asking for another build
    release.py publish DIR      publish the tested packages in DIR

A release of Ventus is for three platforms: Windows (an installer, and a zip of the
same files for running Ventus without installing it), macOS on Apple silicon and macOS
on Intel. Each platform is published as soon as it has passed its tests, without
waiting for the others, because the reason to release is usually a security fix from Mozilla and a
platform whose package is ready should get it. A package can be late for a passing
reason (GitHub often has no Apple silicon machine free to test on) or for a real one
(its tests fail).

So a release may start out with fewer than three platforms. Its notes say which are
missing, the browser's update notice stays quiet on a platform that has no package
yet (VentusUpdates.sys.mjs), and `status` tells the update job to build the release's
own commit again, after which `publish` adds what is missing. A package that is
already in a release is never replaced.

Runs in GitHub Actions: needs the gh command with GH_TOKEN, GITHUB_REPOSITORY, and
for `publish` a checkout of the commit the packages were built from.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile

import upstream

# What each platform's files are called after "ventus-<version>-". VentusUpdates.sys.mjs
# looks for the zip and the disk images.
PACKAGES = {
    "Windows": ["windows-x64-setup.exe", "windows-x64.zip"],
    "macOS on Apple silicon": ["macos-arm64.dmg"],
    "macOS on Intel": ["macos-x64.dmg"],
}
CHECKSUMS = "SHA256SUMS"
MISSING_HEADING = "### Not in this release yet"
VERIFY_HEADING = "### Check your download"


class ReleaseError(Exception):
    pass


def package_names(pin: dict) -> dict[str, str]:
    """File name -> platform, for the packages of the pinned version."""
    version = upstream.ventus_version(pin)
    return {f"ventus-{version}-{ending}": platform for platform, endings in PACKAGES.items() for ending in endings}


def gh(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(["gh", *args], capture_output=True, text=True)
    if check and result.returncode != 0:
        raise ReleaseError(f"gh {' '.join(args[:3])} failed: {result.stderr.strip()}")
    return result


def repository() -> str:
    name = os.environ.get("GITHUB_REPOSITORY", "")
    if name.count("/") != 1:
        raise ReleaseError("GITHUB_REPOSITORY is not set")
    return name


def find_release(tag: str) -> dict | None:
    """The release with this tag as GitHub describes it, or None when there is none."""
    result = gh("api", f"repos/{repository()}/releases/tags/{tag}", check=False)
    if result.returncode == 0:
        return json.loads(result.stdout)
    if "HTTP 404" in result.stderr:
        return None
    # Anything else (GitHub unreachable, no permission) must not pass for "not released".
    raise ReleaseError(f"could not look up release {tag}: {result.stderr.strip()}")


def head_commit() -> str:
    return subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()


def asset_names(release: dict) -> set[str]:
    return {asset["name"] for asset in release.get("assets", [])}


def missing_platforms(pin: dict, present: set[str]) -> list[str]:
    missing = [platform for name, platform in package_names(pin).items() if name not in present]
    return list(dict.fromkeys(missing))


def with_verification(notes: str, pin: dict) -> str:
    """Release notes with the section on checking a download, once."""
    if VERIFY_HEADING in notes:
        return notes
    example = next(iter(package_names(pin)))
    return notes.rstrip("\n") + "\n" + "\n".join(
        [
            "",
            VERIFY_HEADING,
            "",
            "GitHub keeps a signed record for each package, saying that it was built by this repository's",
            "build workflow and from which commit. With the [GitHub CLI](https://cli.github.com) you can check",
            "that the file you downloaded is the one that was built:",
            "",
            f"    gh attestation verify {example} --repo {repository()}",
            "",
            f"`{CHECKSUMS}` lists the checksum of each download. It tells you the download arrived whole;",
            "it comes from the same place as the download, so it is not proof of where the file came from.",
            "",
        ]
    )


def with_missing(notes: str, missing: list[str]) -> str:
    """Release notes with their closing list of missing packages brought up to date."""
    text = notes.split(MISSING_HEADING)[0].rstrip("\n")
    if missing:
        text += "\n".join(
            [
                "",
                "",
                MISSING_HEADING,
                "",
                *[f"- {platform}" for platform in missing],
                "",
                "A package is published once it has passed its tests on that platform. The update",
                "job tries again and adds it here when it has.",
            ]
        )
    return text + "\n"


def sha256_of(path: pathlib.Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def parse_checksums(text: str) -> dict[str, str]:
    sums = {}
    for line in text.splitlines():
        digest, _, name = line.partition("  ")
        if digest and name:
            sums[name] = digest
    return sums


def format_checksums(sums: dict[str, str]) -> str:
    return "".join(f"{digest}  {name}\n" for name, digest in sorted(sums.items()))


def annotate(kind: str, message: str) -> None:
    """A line GitHub Actions shows on the run's summary page."""
    print(f"::{kind}::{message}")


def cmd_status(args) -> int:
    pin = upstream.load_pin()
    tag = upstream.release_tag(pin)
    release = find_release(tag)
    missing = None if release is None else missing_platforms(pin, asset_names(release))
    if args.no_retry and (release is None or missing):
        # Every try builds all three platforms, which takes hours. The update job
        # asks at every check, and tries again only at some of them.
        what = "There is no release yet" if release is None else f"There is no package for {', '.join(missing)} yet"
        print(f"{tag}: {what}. Not this time: another build is tried a few times a day.")
        upstream.write_outputs({"build": "false", "ref": ""})
        return 0
    if release is None:
        print(f"There is no release {tag} yet: building it from main.")
        upstream.write_outputs({"build": "true", "ref": "main"})
        return 0
    if missing:
        print(f"Release {tag} has no package for {', '.join(missing)} yet: building {tag} again.")
        upstream.write_outputs({"build": "true", "ref": tag})
        return 0
    print(f"Ventus {tag} is released for every platform. Nothing to build.")
    upstream.write_outputs({"build": "false", "ref": ""})
    return 0


def cmd_publish(args) -> int:
    pin = upstream.load_pin()
    tag = upstream.release_tag(pin)
    expected = package_names(pin)
    directory = pathlib.Path(args.directory)
    found = sorted(path for path in directory.iterdir() if path.is_file()) if directory.is_dir() else []
    unexpected = [path.name for path in found if path.name not in expected]
    if unexpected:
        raise ReleaseError(
            f"{', '.join(unexpected)}: not a package of {upstream.ventus_version(pin)}. Expected {', '.join(expected)}."
        )
    if not found:
        raise ReleaseError("no package passed its tests, so there is nothing to publish")

    head = head_commit()
    release = find_release(tag)
    with tempfile.TemporaryDirectory() as temp:
        notes_file = pathlib.Path(temp) / "notes.md"
        sums_file = pathlib.Path(temp) / CHECKSUMS
        if release is None:
            missing = missing_platforms(pin, {path.name for path in found})
            notes_file.write_text(with_missing(with_verification(upstream.release_notes(pin), pin), missing), encoding="utf-8")
            sums_file.write_text(format_checksums({path.name: sha256_of(path) for path in found}), encoding="utf-8")
            gh(
                *("release", "create", tag, *map(str, found), str(sums_file)),
                *("--repo", repository(), "--target", head),
                *("--title", f"Ventus {upstream.ventus_version(pin)}", "--notes-file", str(notes_file)),
            )
            print(f"Published {tag} with {', '.join(path.name for path in found)}.")
        else:
            tagged = gh("api", f"repos/{repository()}/commits/{tag}", "--jq", ".sha").stdout.strip()
            if tagged != head:
                annotate(
                    "warning",
                    f"Release {tag} already exists and was built from another commit, so nothing was published. "
                    "To release this change, run ventus-browser/scripts/upstream.py bump-build and push.",
                )
                return 0
            present = asset_names(release)
            new = [path for path in found if path.name not in present]
            missing = missing_platforms(pin, present | {path.name for path in new})
            if not new:
                print(f"Release {tag} already has every package built here.")
            else:
                sums = {}
                if CHECKSUMS in present:
                    gh("release", "download", tag, "--repo", repository(), "--pattern", CHECKSUMS, "--dir", temp)
                    sums = parse_checksums(sums_file.read_text(encoding="utf-8"))
                sums.update({path.name: sha256_of(path) for path in new})
                sums_file.write_text(format_checksums(sums), encoding="utf-8")
                # Keeps whatever the notes say now, apart from the list of missing packages.
                body = release.get("body") or with_verification(upstream.release_notes(pin), pin)
                notes_file.write_text(with_missing(body, missing), encoding="utf-8")
                gh("release", "upload", tag, "--repo", repository(), *map(str, new))
                gh("release", "upload", tag, "--repo", repository(), str(sums_file), "--clobber")
                gh("release", "edit", tag, "--repo", repository(), "--notes-file", str(notes_file))
                print(f"Added {', '.join(path.name for path in new)} to {tag}.")
    if missing:
        annotate(
            "warning",
            f"Release {tag} has no package for {', '.join(missing)} yet. "
            "The update job (ventus-upstream-sync.yml) builds it again and adds it.",
        )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    status = commands.add_parser("status", help="is the pinned version fully released?")
    status.add_argument("--no-retry", action="store_true", help="report what is missing without asking for another build")
    status.set_defaults(run=cmd_status)
    publish = commands.add_parser("publish", help="publish the tested packages in a directory")
    publish.add_argument("directory")
    publish.set_defaults(run=cmd_publish)
    args = parser.parse_args(argv)
    try:
        return args.run(args)
    except (ReleaseError, upstream.UpstreamError) as error:
        annotate("error", str(error))
        return 1


if __name__ == "__main__":
    sys.exit(main())
