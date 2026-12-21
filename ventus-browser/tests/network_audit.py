#!/usr/bin/env python3
"""List every host the browser contacts by itself, and fail on any it should not.

    VENTUS_BINARY=/path/to/ventus python3 tests/network_audit.py [--seconds 150]

Starts the browser with a new, empty profile and nothing but a proxy setting, sends
all of its traffic through a recording proxy on this machine, leaves it alone for a
while with one ordinary page open, and prints where it connected. No test harness is
attached, because Firefox quietens itself when one is.

The proxy sees the host and port of each connection, which is what a network observer
sees, and nothing inside the encrypted ones. A request made without encryption is
visible in full, is not passed on, and fails the audit.

The audit fails when the browser, left alone,
  - makes any request without encryption,
  - contacts a telemetry, experiment or advertising host, or
  - contacts a host that is not on the short list of services below.

Run it against a real build: Mozilla's own Firefox binary, which the development
overlay uses, has services compiled in that a Ventus build does not.
"""

from __future__ import annotations

import argparse
import os
import pathlib
import select
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

# The page the browser is given to open. Reserved for documentation and tests.
PAGE = "https://example.com/"

# Services a hardened Firefox still needs, by host suffix, and why.
EXPECTED = {
    "example.com": "the page opened for this audit",
    "firefox.settings.services.mozilla.com": "Remote Settings: revoked certificates, blocked add-ons, tracker lists",
    "firefox-settings-attachments.cdn.mozilla.net": "Remote Settings: the lists themselves",
    "content-signature-2.cdn.mozilla.net": "the signatures on Remote Settings data",
    "firefox-settings.mozilla-backup.org": "Remote Settings: Mozilla's second address for the same service",
    "mozilla.cloudflare-dns.com": "encrypted DNS lookups (DNS over HTTPS)",
    "aus5.mozilla.org": "the list of video codec and DRM components, which Firefox downloads on first run",
    "ciscobinary.openh264.org": "the OpenH264 video codec, for video calls",
    "update.googleapis.com": "the Widevine DRM component, for services such as Netflix",
    "www.google.com": "the Widevine DRM component, for services such as Netflix",
    "gvt1.com": "the Widevine DRM component, for services such as Netflix",
    "dl.google.com": "the Widevine DRM component, for services such as Netflix",
    "addons.mozilla.org": "installing and updating uBlock Origin",
    "services.addons.mozilla.org": "add-on update checks",
    "versioncheck.addons.mozilla.org": "add-on update checks",
    "versioncheck-bg.addons.mozilla.org": "add-on update checks",
    "addons.cdn.mozilla.net": "add-on downloads",
    "tracking-protection.cdn.mozilla.net": "tracker lists for Enhanced Tracking Protection",
    "shavar.services.mozilla.com": "tracker lists for Enhanced Tracking Protection",
    "push.services.mozilla.com": "web push notifications",
    "api.github.com": "the Ventus update check",
    "raw.githubusercontent.com": "uBlock Origin's filter lists",
    "ublockorigin.github.io": "uBlock Origin's filter lists",
    "ublockorigin.pages.dev": "uBlock Origin's filter lists",
    "cdn.jsdelivr.net": "uBlock Origin's filter lists",
    "cdn.statically.io": "uBlock Origin's filter lists",
    "easylist.to": "uBlock Origin's filter lists",
    "pgl.yoyo.org": "uBlock Origin's filter lists",
    "malware-filter.gitlab.io": "uBlock Origin's filter lists",
    "curbengh.github.io": "uBlock Origin's filter lists",
    "publicsuffix.org": "the list of domain endings uBlock Origin works with",
    "safebrowsing.googleapis.com": "Google Safe Browsing (only in a build given a key)",
}

# Never, whatever else is allowed.
FORBIDDEN = {
    "incoming.telemetry.mozilla.org": "telemetry",
    "telemetry.mozilla.org": "telemetry",
    "normandy.cdn.mozilla.net": "remote experiments",
    "classify-client.services.mozilla.com": "remote experiments",
    "experiments.mozilla.org": "remote experiments",
    "crash-reports.mozilla.com": "crash reports",
    "crash-stats.mozilla.org": "crash reports",
    "merino.services.mozilla.com": "online address bar suggestions",
    "ads.mozilla.org": "sponsored content",
    "contile.services.mozilla.com": "sponsored shortcuts",
    "spocs.getpocket.com": "sponsored stories",
    "getpocket.cdn.mozilla.net": "recommended stories",
    "location.services.mozilla.com": "locating the user by network",
    "detectportal.firefox.com": "captive portal checks, which are not encrypted",
    "google-analytics.com": "analytics",
}


def matches(host: str, names) -> str | None:
    for name in names:
        if host == name or host.endswith("." + name):
            return name
    return None


class Recorder:
    """A proxy that notes where each connection goes."""

    def __init__(self):
        self.started = time.monotonic()
        self.seen = []  # (seconds, "https" | "http", host, port, detail)
        self.lock = threading.Lock()
        self.server = socket.create_server(("127.0.0.1", 0))
        self.port = self.server.getsockname()[1]
        upstream = urllib.parse.urlsplit(os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or "")
        self.upstream = (upstream.hostname, upstream.port) if upstream.hostname else None
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try:
                client, _ = self.server.accept()
            except OSError:
                return
            threading.Thread(target=self._serve, args=(client,), daemon=True).start()

    def _note(self, kind, host, port, detail=""):
        with self.lock:
            self.seen.append((time.monotonic() - self.started, kind, host.lower(), port, detail))

    def _serve(self, client):
        remote = None
        try:
            client.settimeout(30)
            head = b""
            while b"\r\n\r\n" not in head and len(head) < 65536:
                chunk = client.recv(4096)
                if not chunk:
                    return
                head += chunk
            words = head.split(b"\r\n", 1)[0].decode("latin-1").split(" ")
            if len(words) < 2:
                return
            method, target = words[0], words[1]
            if method != "CONNECT":
                url = urllib.parse.urlsplit(target)
                self._note("http", url.hostname or "?", url.port or 80, f"{method} {target[:120]}")
                client.sendall(b"HTTP/1.1 502 Not passed on\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
                return
            host, _, port = target.rpartition(":")
            self._note("https" if port == "443" else "tunnel", host.strip("[]"), int(port))
            if self.upstream:
                # Another proxy stands between this machine and the internet: hand over.
                remote = socket.create_connection(self.upstream, timeout=30)
                remote.sendall(head)
            else:
                remote = socket.create_connection((host.strip("[]"), int(port)), timeout=30)
                client.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
            client.settimeout(None)
            remote.settimeout(None)
            while True:
                readable, _, _ = select.select([client, remote], [], [], 300)
                if not readable:
                    return
                for source in readable:
                    data = source.recv(65536)
                    if not data:
                        return
                    (remote if source is client else client).sendall(data)
        except OSError:
            pass
        finally:
            for sock in (client, remote):
                if sock is not None:
                    try:
                        sock.close()
                    except OSError:
                        pass


def run(binary: str, seconds: int) -> list:
    recorder = Recorder()
    profile = pathlib.Path(tempfile.mkdtemp(prefix="ventus-audit-"))
    prefs = {
        "network.proxy.type": 1,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": recorder.port,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": recorder.port,
        "network.proxy.no_proxies_on": "",
        "network.proxy.allow_hijacking_localhost": True,
        # Questions a person would be asked, not network behaviour.
        "browser.shell.checkDefaultBrowser": False,
        "browser.warnOnQuit": False,
    }
    lines = []
    for name, value in prefs.items():
        text = "true" if value is True else "false" if value is False else value if isinstance(value, int) else f'"{value}"'
        lines.append(f'user_pref("{name}", {text});')
    (profile / "user.js").write_text("\n".join(lines) + "\n", encoding="utf-8")
    env = dict(os.environ, MOZ_HEADLESS="1", MOZ_CRASHREPORTER_DISABLE="1")
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"):
        env.pop(name, None)
    arguments = [binary, "--no-remote", "--profile", str(profile), PAGE]
    if sys.platform == "win32":
        arguments.insert(1, "--wait-for-browser")
    with open(profile / "browser.log", "ab") as log:
        process = subprocess.Popen(arguments, env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise SystemExit(f"error: the browser stopped by itself after {seconds - (deadline - time.monotonic()):.0f} s")
                time.sleep(1)
        finally:
            if sys.platform == "win32":
                # The process started is a launcher; the browser is its child.
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, check=False)
            process.terminate()
            try:
                process.wait(20)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(20)
    recorder.server.close()
    shutil.rmtree(profile, ignore_errors=True)
    with recorder.lock:
        return list(recorder.seen)


def report(seen: list) -> int:
    hosts = {}
    for seconds, kind, host, port, detail in seen:
        entry = hosts.setdefault((kind, host, port), {"count": 0, "first": seconds, "detail": detail})
        entry["count"] += 1
    problems = []
    print(f"{'first':>6}  {'times':>5}  {'':6} {'host':52} purpose")
    for (kind, host, port), entry in sorted(hosts.items(), key=lambda item: item[1]["first"]):
        forbidden = matches(host, FORBIDDEN)
        expected = matches(host, EXPECTED)
        if kind != "https":
            verdict = "NOT ENCRYPTED" if kind == "http" else f"unexpected port {port}"
            problems.append(f"{host}: {verdict} {entry['detail']}".strip())
        elif forbidden:
            verdict = f"FORBIDDEN: {FORBIDDEN[forbidden]}"
            problems.append(f"{host}: {FORBIDDEN[forbidden]}")
        elif expected:
            verdict = EXPECTED[expected]
        else:
            verdict = "UNKNOWN"
            problems.append(f"{host}: not a host Ventus is expected to contact")
        print(f"{entry['first']:5.0f}s  {entry['count']:5}  {kind:6} {host:52} {verdict}")
    if not hosts:
        problems.append("nothing was contacted at all, not even the page: the audit did not work")
    elif not any(host == "example.com" for _, host, _ in hosts):
        problems.append("the page was never requested: the audit did not work")
    print()
    if problems:
        print("FAILED")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print(f"OK: {len(hosts)} hosts, all encrypted, all expected")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--seconds", type=int, default=150, help="how long to leave the browser alone")
    args = parser.parse_args()
    binary = os.environ.get("VENTUS_BINARY")
    if not binary:
        raise SystemExit("error: set VENTUS_BINARY to the browser to audit")
    return report(run(binary, args.seconds))


if __name__ == "__main__":
    sys.exit(main())
