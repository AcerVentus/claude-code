#!/usr/bin/env python3
"""Tests of scripts/upstream.py, release.py and refresh-package.py that need no network.

    python3 -m unittest -v tests/test_scripts.py

The signature test makes a throwaway GnuPG key, so it needs gpg.
"""

from __future__ import annotations

import importlib.util
import io
import json
import os
import pathlib
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import release  # noqa: E402
import upstream  # noqa: E402

ADVISORY_PAGE = """
<h3 id="firefoxesr153.9" class="level-heading"><a href="#firefoxesr153.9">#</a> Fixed in Firefox ESR 153.9</h3>
<ul>
  <li class="level-item"><a href="/en-US/security/advisories/mfsa2026-140/" data-version="firefoxesr153.9">
    <span class="level critical">2026-140</span> Security Vulnerabilities fixed in Firefox ESR 153.9</a></li>
  <li class="level-item"><a href="/en-US/security/advisories/mfsa2026-141/"><span class="level moderate">2026-141</span> A &amp; B</a></li>
</ul>
<h3 id="firefoxesr153.8" class="level-heading">Fixed in Firefox ESR 153.8</h3>
<ul>
  <li class="level-item"><a href="/en-US/security/advisories/mfsa2026-133/"><span class="level high">2026-133</span> Older</a></li>
</ul>
"""


class VersionTest(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(upstream.parse_version("153.8.0esr"), (153, 8, 0))
        self.assertEqual(upstream.parse_version("161.0"), (161, 0, 0))
        self.assertGreater(upstream.parse_version("153.10.0esr"), upstream.parse_version("153.9.1esr"))
        for bad in ("", None, "153", "153.8.0b2", "153.8.0esr; rm -rf /", "../153.8.0", "latest"):
            with self.assertRaises(upstream.UpstreamError, msg=repr(bad)):
                upstream.parse_version(bad)

    def test_names(self):
        # Ventus carries Mozilla's number for the Firefox release it is built from.
        pin = {"version": "153.8.0esr", "build": 1}
        self.assertEqual(upstream.ventus_version(pin), "153.8.0esr")
        self.assertEqual(upstream.release_tag(pin), "ventus-v153.8.0esr")
        self.assertEqual(upstream.ventus_version({"version": "161.0.2", "build": 1}), "161.0.2")
        # A further Ventus build of the same Firefox release says so.
        pin["build"] = 3
        self.assertEqual(upstream.ventus_version(pin), "153.8.0esr-3")
        self.assertEqual(upstream.release_tag(pin), "ventus-v153.8.0esr-3")
        with self.assertRaises(upstream.UpstreamError):
            upstream.ventus_version({"version": "153.8.0esr; rm -rf /", "build": 1})

    def test_pin_file_is_valid(self):
        pin = upstream.load_pin()
        self.assertIn(pin["channel"], upstream.CHANNELS)


class AdvisoryTest(unittest.TestCase):
    def test_only_the_requested_version(self):
        with mock.patch.object(upstream, "http_get", return_value=ADVISORY_PAGE.encode()):
            found = upstream.advisories_for("esr", "153.9.0esr")
        self.assertEqual(
            found,
            [
                {
                    "id": "mfsa2026-140",
                    "impact": "critical",
                    "title": "Security Vulnerabilities fixed in Firefox ESR 153.9",
                    "url": "https://www.mozilla.org/en-US/security/advisories/mfsa2026-140/",
                },
                {
                    "id": "mfsa2026-141",
                    "impact": "moderate",
                    "title": "A & B",
                    "url": "https://www.mozilla.org/en-US/security/advisories/mfsa2026-141/",
                },
            ],
        )

    def test_unknown_version_or_changed_page_gives_nothing(self):
        with mock.patch.object(upstream, "http_get", return_value=ADVISORY_PAGE.encode()):
            self.assertEqual(upstream.advisories_for("esr", "153.9.1esr"), [])
        with mock.patch.object(upstream, "http_get", return_value=b"<html>redesigned</html>"):
            self.assertEqual(upstream.advisories_for("esr", "153.9.0esr"), [])


@unittest.skipUnless(shutil.which("gpg"), "needs gpg")
class SignatureTest(unittest.TestCase):
    """SHA512SUMS is only trusted when signed by the pinned key."""

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="ventus-test-gpg-")
        cls.home = pathlib.Path(cls.temp.name)
        cls.home.chmod(0o700)
        cls.sums = (("ab" * 64) + "  source/firefox-200.0.source.tar.xz\n").encode()
        (cls.home / "SHA512SUMS").write_bytes(cls.sums)
        cls.gpg("--passphrase", "", "--pinentry-mode", "loopback", "--quick-generate-key", "Test <test@example.invalid>", "ed25519", "sign", "never")
        listing = cls.gpg("--with-colons", "--fingerprint").stdout.decode()
        cls.fingerprint = next(line.split(":")[9] for line in listing.splitlines() if line.startswith("fpr:"))
        cls.key = cls.gpg("--armor", "--export").stdout
        cls.gpg("--passphrase", "", "--pinentry-mode", "loopback", "--armor", "--detach-sign", "--output", str(cls.home / "SHA512SUMS.asc"), str(cls.home / "SHA512SUMS"))
        cls.signature = (cls.home / "SHA512SUMS.asc").read_bytes()

    @classmethod
    def tearDownClass(cls):
        subprocess.run(["gpgconf", "--homedir", str(cls.home), "--kill", "all"], capture_output=True, check=False)
        cls.temp.cleanup()

    @classmethod
    def gpg(cls, *args):
        return subprocess.run(["gpg", "--homedir", str(cls.home), "--batch", "--no-tty", *args], capture_output=True, check=True)

    def fake_get(self, sums=None):
        files = {"KEY": self.key, "SHA512SUMS": sums if sums is not None else self.sums, "SHA512SUMS.asc": self.signature}
        return lambda url, attempts=4: files[url.rsplit("/", 1)[-1]]

    def test_signature_by_another_key_is_refused(self):
        # Validly signed, but not by the key that is pinned.
        with mock.patch.object(upstream, "http_get", self.fake_get()):
            with self.assertRaises(upstream.UpstreamError) as caught:
                upstream.verified_checksums("200.0")
        self.assertIn("NOT signed", str(caught.exception))

    def test_signature_by_the_pinned_key_is_accepted(self):
        with mock.patch.object(upstream, "http_get", self.fake_get()), mock.patch.object(upstream, "MOZILLA_RELEASE_KEY", self.fingerprint):
            sums = upstream.verified_checksums("200.0")
        self.assertEqual(sums, {"source/firefox-200.0.source.tar.xz": "ab" * 64})

    def test_expired_key_is_accepted_only_for_the_pinned_release(self):
        expired = mock.patch.object(upstream, "signature_state", return_value="expired")
        with mock.patch.object(upstream, "http_get", self.fake_get()), expired:
            with self.assertRaises(upstream.UpstreamError) as caught:
                upstream.verified_checksums("200.0")
            self.assertIn("EXPIRED", str(caught.exception))
            with self.assertRaises(upstream.UpstreamError):
                upstream.verified_checksums("200.0", "ef" * 64)
            self.assertEqual(upstream.verified_checksums("200.0", "ab" * 64), {"source/firefox-200.0.source.tar.xz": "ab" * 64})

    def test_altered_checksums_are_refused(self):
        altered = self.sums.replace(b"ab", b"cd", 1)
        with mock.patch.object(upstream, "http_get", self.fake_get(altered)), mock.patch.object(upstream, "MOZILLA_RELEASE_KEY", self.fingerprint):
            with self.assertRaises(upstream.UpstreamError):
                upstream.verified_checksums("200.0")


class SignatureStateTest(unittest.TestCase):
    """What gpg reports decides; a signature that merely parses is not enough."""

    KEY = "A" * 40
    VALID = f"[GNUPG:] VALIDSIG {'B' * 40} 2026-11-01 1793491200 0 4 0 22 10 00 {KEY}"

    def state(self, *lines):
        return upstream.signature_state("\n".join(lines), self.KEY)

    def test_good_signature_from_the_pinned_key(self):
        self.assertEqual(self.state("[GNUPG:] NEWSIG", "[GNUPG:] GOODSIG 1234 Mozilla", self.VALID), "good")

    def test_expired_key_is_reported_as_such(self):
        self.assertEqual(self.state("[GNUPG:] EXPKEYSIG 1234 Mozilla", self.VALID), "expired")

    def test_revoked_key_is_bad_even_though_the_signature_is_valid(self):
        self.assertEqual(self.state("[GNUPG:] REVKEYSIG 1234 Mozilla", self.VALID), "bad")

    def test_expired_signature_is_bad(self):
        self.assertEqual(self.state("[GNUPG:] EXPSIG 1234 Mozilla", self.VALID), "bad")

    def test_bad_or_missing_signature_is_bad(self):
        self.assertEqual(self.state("[GNUPG:] BADSIG 1234 Mozilla"), "bad")
        self.assertEqual(self.state("[GNUPG:] ERRSIG 1234 22 10 00 1793491200 9"), "bad")
        self.assertEqual(self.state(), "bad")
        self.assertEqual(self.state(self.VALID), "bad")

    def test_another_key_or_a_second_signature_is_bad(self):
        other = self.VALID.replace(self.KEY, "C" * 40)
        self.assertEqual(self.state("[GNUPG:] GOODSIG 1234 Someone", other), "bad")
        self.assertEqual(self.state("[GNUPG:] GOODSIG 1234 Mozilla", self.VALID, "[GNUPG:] GOODSIG 99 Someone", other), "bad")

    def test_versions_must_match_in_full(self):
        for bad in ("153.8.0esr\n", "153.8.0esr/../x", " 153.8.0", "153"):
            with self.assertRaises(upstream.UpstreamError):
                upstream.parse_version(bad)


class BumpTest(unittest.TestCase):
    def run_bump(self, latest, pin):
        with tempfile.TemporaryDirectory() as temp:
            pin_file = pathlib.Path(temp) / "upstream.json"
            pin_file.write_text(json.dumps(pin), encoding="utf-8")
            message = pathlib.Path(temp) / "message"
            patches = [
                mock.patch.object(upstream, "PIN_FILE", pin_file),
                mock.patch.object(upstream, "latest_version", return_value=latest),
                mock.patch.object(upstream, "verified_checksums", return_value={upstream.source_path(latest): "cd" * 64}),
                mock.patch.object(upstream, "advisories_for", return_value=[{"id": "mfsa2026-140", "impact": "high", "title": "T", "url": "https://www.mozilla.org/x"}]),
            ]
            for patch in patches:
                patch.start()
            try:
                code = upstream.main(["bump", "--message-file", str(message)])
            finally:
                for patch in patches:
                    patch.stop()
            return code, json.loads(pin_file.read_text()), message.read_text() if message.exists() else None

    PIN = {"channel": "esr", "version": "153.8.0esr", "source_sha512": "ab" * 64, "build": 4, "updated": "2026-01-01", "advisories": []}

    def test_newer_release_moves_the_pin(self):
        code, pin, message = self.run_bump("153.9.0esr", dict(self.PIN))
        self.assertEqual(code, 0)
        self.assertEqual((pin["version"], pin["source_sha512"], pin["build"]), ("153.9.0esr", "cd" * 64, 1))
        self.assertEqual(pin["advisories"][0]["id"], "mfsa2026-140")
        self.assertIn("update Firefox base to 153.9.0esr", message)
        self.assertIn("MFSA2026-140", message)

    def test_same_or_older_release_changes_nothing(self):
        for latest in ("153.8.0esr", "153.7.1esr"):
            code, pin, message = self.run_bump(latest, dict(self.PIN))
            self.assertEqual(code, 0)
            self.assertEqual(pin, self.PIN)
            self.assertIsNone(message)


def load_refresh_package():
    spec = importlib.util.spec_from_file_location("refresh_package", ROOT / "scripts" / "refresh-package.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def firefox_style_zip(files: dict) -> bytes:
    """A zip laid out the way Firefox writes omni.ja: the list of files comes first."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for index, (name, body) in enumerate(files.items()):
            archive.writestr(name, body, zipfile.ZIP_DEFLATED if index % 2 else zipfile.ZIP_STORED)
    data = buffer.getvalue()
    end = data.rfind(b"PK\x05\x06")
    count, size, offset = struct.unpack_from("<HII", data, end + 10)
    listing = bytearray(data[offset : offset + size])
    position = 0
    for _ in range(count):
        name_length, extra_length, comment_length = struct.unpack_from("<HHH", listing, position + 28)
        local, = struct.unpack_from("<I", listing, position + 42)
        struct.pack_into("<I", listing, position + 42, local + size)
        position += 46 + name_length + extra_length + comment_length
    tail = bytearray(data[end:])
    struct.pack_into("<I", tail, 16, 0)
    return bytes(listing) + data[:offset] + bytes(tail)


class RefreshPackageTest(unittest.TestCase):
    def setUp(self):
        self.refresh = load_refresh_package()
        self.app = pathlib.Path(tempfile.mkdtemp(prefix="ventus-refresh-test-"))
        self.addCleanup(shutil.rmtree, self.app, ignore_errors=True)
        (self.app / "browser").mkdir()
        self.files = {
            "chrome.manifest": b"manifest chrome/chrome.manifest\n",
            "chrome/browser/content/browser/browser.js": b"// Firefox\n" * 500,
            "chrome/browser/content/ventus/VentusGlue.sys.mjs": b"// an older Ventus\n",
            "chrome/browser/content/ventus/removed.css": b"/* no longer part of Ventus */\n",
            "defaults/preferences/firefox.js": b'pref("a.firefox.pref", 1);\npref("ventus.prefs.start", true);\npref("ventus.dropped", true);\n',
        }
        (self.app / "browser" / "omni.ja").write_bytes(firefox_style_zip(self.files))

    def write_ini(self, version: str) -> None:
        (self.app / "application.ini").write_text(f"[App]\nVendor=Ventus\nName=Ventus\nVersion={version}\n", encoding="utf-8")

    def test_python_cannot_read_the_layout_but_the_script_can(self):
        omni = self.app / "browser" / "omni.ja"
        with self.assertRaises(zipfile.BadZipFile):
            zipfile.ZipFile(omni)
        self.assertEqual(dict(self.refresh.read_archive(omni)), self.files)

    def test_replaces_the_interface_the_settings_and_the_policies_only(self):
        self.write_ini(upstream.bare_version(upstream.load_pin()["version"]))
        with mock.patch.object(sys, "argv", ["refresh-package.py", str(self.app)]):
            self.refresh.main()
        with zipfile.ZipFile(self.app / "browser" / "omni.ja") as archive:
            after = {name: archive.read(name) for name in archive.namelist()}
        content = ROOT / "src/browser/components/ventus/content"
        expected = {name: body for name, body in self.files.items() if "/ventus/" not in name}
        prefs = after.pop("defaults/preferences/firefox.js").decode("utf-8")
        del expected["defaults/preferences/firefox.js"]
        self.assertTrue(prefs.startswith('pref("a.firefox.pref", 1);\n'))
        self.assertNotIn("ventus.dropped", prefs)
        self.assertEqual(prefs.count('pref("ventus.prefs.start", true);'), 1)
        self.assertIn((ROOT / "prefs" / "ventus.js").read_text(encoding="utf-8").strip(), prefs)
        self.assertIn(f'pref("ventus.build.version", "{upstream.ventus_version(upstream.load_pin())}");', prefs)
        for path in content.iterdir():
            expected[f"chrome/browser/content/ventus/{path.name}"] = path.read_bytes()
        self.assertEqual(after, expected)
        self.assertEqual(
            json.loads((self.app / "distribution" / "policies.json").read_text(encoding="utf-8")),
            json.loads((ROOT / "policies" / "policies.json").read_text(encoding="utf-8")),
        )

    def test_an_older_build_gets_the_settings_added_after_its_own(self):
        text = self.refresh.refresh_prefs('pref("x", 1);\npref("privacy.old", true);\n', "\n// Ventus\npref(\"privacy.old\", false);\n")
        self.assertEqual(text, 'pref("x", 1);\npref("privacy.old", true);\n\n// Ventus\npref("privacy.old", false);\n')

    def test_refuses_a_build_of_another_firefox_version(self):
        self.write_ini("1.0")
        with mock.patch.object(sys, "argv", ["refresh-package.py", str(self.app)]), self.assertRaises(SystemExit) as raised:
            self.refresh.main()
        self.assertIn("pinned", str(raised.exception))



class FakeGitHub:
    """Stands in for release.gh: the releases of one repository, kept in memory."""

    def __init__(self):
        self.releases = {}  # tag -> {"commit", "body", "title", "assets": {name: bytes}}
        self.broken = False

    def __call__(self, *args, check=True):
        args = list(args)
        if self.broken:
            return subprocess.CompletedProcess(args, 1, "", "gh: Bad Gateway (HTTP 502)")
        if args[0] == "api":
            kind, tag = args[1].split("/")[-2:]
            found = self.releases.get(tag)
            if found is None:
                return subprocess.CompletedProcess(args, 1, "{}", "gh: Not Found (HTTP 404)")
            if kind == "commits":
                return subprocess.CompletedProcess(args, 0, found["commit"] + "\n", "")
            described = {"tag_name": tag, "body": found["body"], "assets": [{"name": name} for name in found["assets"]]}
            return subprocess.CompletedProcess(args, 0, json.dumps(described), "")
        action, tag, rest = args[1], args[2], args[3:]
        options, files = {}, []
        while rest:
            word = rest.pop(0)
            if word == "--clobber":
                options[word] = True
            elif word.startswith("--"):
                options[word] = rest.pop(0)
            else:
                files.append(pathlib.Path(word))
        assert options.pop("--repo") == "example/ventus", args
        if action == "create":
            assert tag not in self.releases
            self.releases[tag] = {
                "commit": options["--target"],
                "title": options["--title"],
                "body": pathlib.Path(options["--notes-file"]).read_text(encoding="utf-8"),
                "assets": {path.name: path.read_bytes() for path in files},
            }
        elif action == "upload":
            for path in files:
                assert options.get("--clobber") or path.name not in self.releases[tag]["assets"], path.name
                self.releases[tag]["assets"][path.name] = path.read_bytes()
        elif action == "download":
            name = options["--pattern"]
            (pathlib.Path(options["--dir"]) / name).write_bytes(self.releases[tag]["assets"][name])
        elif action == "edit":
            self.releases[tag]["body"] = pathlib.Path(options["--notes-file"]).read_text(encoding="utf-8")
        else:
            raise AssertionError(args)
        return subprocess.CompletedProcess(args, 0, "", "")


class ReleaseTest(unittest.TestCase):
    PIN = {"version": "153.8.0esr", "build": 2, "channel": "esr", "advisories": []}
    TAG = "ventus-v153.8.0esr-2"
    WINDOWS = "ventus-153.8.0esr-2-windows-x64.zip"
    SETUP = "ventus-153.8.0esr-2-windows-x64-setup.exe"
    ARM = "ventus-153.8.0esr-2-macos-arm64.dmg"
    INTEL = "ventus-153.8.0esr-2-macos-x64.dmg"

    def setUp(self):
        self.github = FakeGitHub()
        self.outputs = {}
        self.temp = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.temp)
        for patch in (
            mock.patch.object(release, "gh", self.github),
            mock.patch.object(release, "head_commit", lambda: "c0ffee"),
            mock.patch.object(upstream, "load_pin", lambda: dict(self.PIN)),
            mock.patch.object(upstream, "write_outputs", self.outputs.update),
            mock.patch.dict("os.environ", {"GITHUB_REPOSITORY": "example/ventus"}),
            mock.patch("sys.stdout", new_callable=io.StringIO),
        ):
            self.printed = patch.start()
            self.addCleanup(patch.stop)

    def packages(self, *names):
        directory = pathlib.Path(tempfile.mkdtemp(dir=self.temp))
        for name in names:
            (directory / name).write_bytes(b"package " + name.encode())
        return str(directory)

    def checksums(self):
        return release.parse_checksums(self.github.releases[self.TAG]["assets"]["SHA256SUMS"].decode())

    def test_notes_say_how_to_check_a_download_once(self):
        with mock.patch.dict(os.environ, {"GITHUB_REPOSITORY": "someone/ventus"}):
            notes = release.with_verification(upstream.release_notes(self.PIN), self.PIN)
            again = release.with_verification(notes, self.PIN)
        self.assertIn(f"gh attestation verify ventus-{upstream.ventus_version(self.PIN)}-windows-x64-setup.exe --repo someone/ventus", notes)
        self.assertEqual(notes, again)
        # The list of missing packages still goes last and can be rewritten.
        missing = release.with_missing(notes, ["macOS on Intel"])
        self.assertTrue(missing.index(release.VERIFY_HEADING) < missing.index(release.MISSING_HEADING))
        self.assertEqual(release.with_missing(missing, []), notes.rstrip("\n") + "\n")

    def test_status(self):
        self.assertEqual(release.main(["status"]), 0)
        self.assertEqual(self.outputs, {"build": "true", "ref": "main"})

        self.github.releases[self.TAG] = {"commit": "c0ffee", "body": "", "assets": {self.WINDOWS: b"", self.SETUP: b"", self.INTEL: b""}}
        self.assertEqual(release.main(["status"]), 0)
        self.assertEqual(self.outputs, {"build": "true", "ref": self.TAG})

        # Windows without its installer is not complete either.
        self.outputs.clear()
        self.github.releases[self.TAG]["assets"][self.ARM] = b""
        del self.github.releases[self.TAG]["assets"][self.SETUP]
        self.assertEqual(release.main(["status"]), 0)
        self.assertEqual(self.outputs, {"build": "true", "ref": self.TAG})
        self.assertEqual(release.missing_platforms(self.PIN, {self.INTEL, self.ARM}), ["Windows"])

        self.github.releases[self.TAG]["assets"][self.SETUP] = b""
        self.assertEqual(release.main(["status"]), 0)
        self.assertEqual(self.outputs, {"build": "false", "ref": ""})

    def test_status_between_tries(self):
        """Most checks only look for a new Firefox, and leave an unfinished release for later."""
        self.assertEqual(release.main(["status", "--no-retry"]), 0)
        self.assertEqual(self.outputs, {"build": "false", "ref": ""})

        self.github.releases[self.TAG] = {"commit": "c0ffee", "body": "", "assets": {self.WINDOWS: b"", self.SETUP: b"", self.INTEL: b""}}
        self.outputs.clear()
        self.assertEqual(release.main(["status", "--no-retry"]), 0)
        self.assertEqual(self.outputs, {"build": "false", "ref": ""})
        # The try that is due still asks for the build.
        self.assertEqual(release.main(["status"]), 0)
        self.assertEqual(self.outputs, {"build": "true", "ref": self.TAG})

        self.github.releases[self.TAG]["assets"][self.ARM] = b""
        self.assertEqual(release.main(["status", "--no-retry"]), 0)
        self.assertEqual(self.outputs, {"build": "false", "ref": ""})

    def test_a_github_failure_does_not_pass_for_an_unreleased_version(self):
        self.github.broken = True
        self.assertEqual(release.main(["status"]), 1)
        self.assertEqual(self.outputs, {})
        self.assertEqual(release.main(["publish", self.packages(self.WINDOWS)]), 1)

    def test_publishes_the_packages_that_are_ready_and_adds_the_rest_later(self):
        self.assertEqual(release.main(["publish", self.packages(self.WINDOWS, self.SETUP, self.INTEL)]), 0)
        published = self.github.releases[self.TAG]
        self.assertEqual(published["commit"], "c0ffee")
        self.assertEqual(published["title"], "Ventus 153.8.0esr-2")
        self.assertEqual(sorted(published["assets"]), ["SHA256SUMS", self.INTEL, self.SETUP, self.WINDOWS])
        self.assertEqual(sorted(self.checksums()), [self.INTEL, self.SETUP, self.WINDOWS])
        self.assertIn(release.MISSING_HEADING, published["body"])
        self.assertIn("- macOS on Apple silicon\n", published["body"])
        self.assertNotIn("- Windows\n", published["body"])
        self.assertIn("::warning::", self.printed.getvalue())
        windows_sum = self.checksums()[self.WINDOWS]

        # The next day's build of the same commit. Windows was built again and differs,
        # but the package people already downloaded stays as it is.
        published["body"] = "Edited by hand.\n\n" + published["body"]
        again = pathlib.Path(self.packages(self.WINDOWS, self.ARM))
        (again / self.WINDOWS).write_bytes(b"a later build")
        self.assertEqual(release.main(["publish", str(again)]), 0)
        self.assertEqual(sorted(published["assets"]), ["SHA256SUMS", self.ARM, self.INTEL, self.SETUP, self.WINDOWS])
        self.assertEqual(published["assets"][self.WINDOWS], b"package " + self.WINDOWS.encode())
        self.assertEqual(self.checksums()[self.WINDOWS], windows_sum)
        self.assertEqual(self.checksums()[self.ARM], release.sha256_of(again / self.ARM))
        self.assertNotIn(release.MISSING_HEADING, published["body"])
        self.assertTrue(published["body"].startswith("Edited by hand.\n\nVentus 153.8.0esr-2, built from Firefox 153.8.0esr."))
        self.assertEqual(release.main(["status"]), 0)
        self.assertEqual(self.outputs, {"build": "false", "ref": ""})

    def test_a_complete_release_has_no_missing_list(self):
        self.assertEqual(release.main(["publish", self.packages(self.WINDOWS, self.SETUP, self.ARM, self.INTEL)]), 0)
        self.assertNotIn(release.MISSING_HEADING, self.github.releases[self.TAG]["body"])
        self.assertNotIn("::warning::", self.printed.getvalue())

    def test_a_release_is_not_added_to_from_another_commit(self):
        before = {"commit": "0ddba11", "body": "notes", "assets": {self.WINDOWS: b"released"}}
        self.github.releases[self.TAG] = {**before, "assets": dict(before["assets"])}
        self.assertEqual(release.main(["publish", self.packages(self.WINDOWS, self.ARM, self.INTEL)]), 0)
        self.assertEqual(self.github.releases[self.TAG], before)
        self.assertIn("bump-build", self.printed.getvalue())

    def test_refuses_to_publish_nothing_or_anything_else(self):
        self.assertEqual(release.main(["publish", self.packages()]), 1)
        self.assertEqual(release.main(["publish", str(self.temp / "missing")]), 1)
        self.assertEqual(release.main(["publish", self.packages(self.WINDOWS, "ventus-153.8.0esr-macos-x64.dmg")]), 1)
        self.assertEqual(release.main(["publish", self.packages(self.WINDOWS, "notes.txt")]), 1)
        self.assertEqual(self.github.releases, {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
