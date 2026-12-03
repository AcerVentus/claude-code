#!/usr/bin/env python3
"""Tests of scripts/upstream.py and scripts/refresh-package.py that need no network.

    python3 -m unittest -v tests/test_scripts.py

The signature test makes a throwaway GnuPG key, so it needs gpg.
"""

from __future__ import annotations

import importlib.util
import io
import json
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
        pin = {"version": "153.8.0esr", "build": 3}
        self.assertEqual(upstream.ventus_version(pin), "153.8.0-3")
        self.assertEqual(upstream.release_tag(pin), "ventus-v153.8.0-3")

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

    def test_altered_checksums_are_refused(self):
        altered = self.sums.replace(b"ab", b"cd", 1)
        with mock.patch.object(upstream, "http_get", self.fake_get(altered)), mock.patch.object(upstream, "MOZILLA_RELEASE_KEY", self.fingerprint):
            with self.assertRaises(upstream.UpstreamError):
                upstream.verified_checksums("200.0")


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
        }
        (self.app / "browser" / "omni.ja").write_bytes(firefox_style_zip(self.files))

    def write_ini(self, version: str) -> None:
        (self.app / "application.ini").write_text(f"[App]\nVendor=Ventus\nName=Ventus\nVersion={version}\n", encoding="utf-8")

    def test_python_cannot_read_the_layout_but_the_script_can(self):
        omni = self.app / "browser" / "omni.ja"
        with self.assertRaises(zipfile.BadZipFile):
            zipfile.ZipFile(omni)
        self.assertEqual(dict(self.refresh.read_archive(omni)), self.files)

    def test_replaces_the_interface_and_the_policies_only(self):
        self.write_ini(upstream.bare_version(upstream.load_pin()["version"]))
        with mock.patch.object(sys, "argv", ["refresh-package.py", str(self.app)]):
            self.refresh.main()
        with zipfile.ZipFile(self.app / "browser" / "omni.ja") as archive:
            after = {name: archive.read(name) for name in archive.namelist()}
        content = ROOT / "src/browser/components/ventus/content"
        expected = {name: body for name, body in self.files.items() if "/ventus/" not in name}
        for path in content.iterdir():
            expected[f"chrome/browser/content/ventus/{path.name}"] = path.read_bytes()
        self.assertEqual(after, expected)
        self.assertEqual(
            json.loads((self.app / "distribution" / "policies.json").read_text(encoding="utf-8")),
            json.loads((ROOT / "policies" / "policies.json").read_text(encoding="utf-8")),
        )

    def test_refuses_a_build_of_another_firefox_version(self):
        self.write_ini("1.0")
        with mock.patch.object(sys, "argv", ["refresh-package.py", str(self.app)]), self.assertRaises(SystemExit) as raised:
            self.refresh.main()
        self.assertIn("pinned", str(raised.exception))


if __name__ == "__main__":
    unittest.main(verbosity=2)
