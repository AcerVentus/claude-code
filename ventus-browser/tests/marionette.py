"""A minimal Marionette client, with no dependencies beyond the standard library.

Marionette is the remote-control server built into Firefox (start the browser with
--marionette). In the "chrome" context its scripts run inside the browser window itself,
which is how the tests drive and inspect the Ventus interface.
"""

from __future__ import annotations

import base64
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time


class MarionetteError(RuntimeError):
    pass


class Marionette:
    def __init__(self, port: int, timeout: float = 60.0):
        self.port = port
        self.timeout = timeout
        self.sock: socket.socket | None = None
        self._msg_id = 0
        self._buf = b""

    def connect(self) -> None:
        deadline = time.time() + self.timeout
        last_error: Exception | None = None
        while time.time() < deadline:
            try:
                self.sock = socket.create_connection(("127.0.0.1", self.port), timeout=5)
                self.sock.settimeout(self.timeout)
                self._read()  # the server greeting
                return
            except OSError as error:
                last_error = error
                self.sock = None
                time.sleep(0.25)
        raise MarionetteError(f"Could not connect to Marionette on port {self.port}: {last_error}")

    def _read(self):
        assert self.sock is not None
        while b":" not in self._buf:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise MarionetteError("Marionette closed the connection")
            self._buf += chunk
        length, _, rest = self._buf.partition(b":")
        size = int(length)
        while len(rest) < size:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise MarionetteError("Marionette closed the connection")
            rest += chunk
        self._buf = rest[size:]
        return json.loads(rest[:size])

    def send(self, command: str, params: dict | None = None):
        assert self.sock is not None
        self._msg_id += 1
        payload = json.dumps([0, self._msg_id, command, params or {}]).encode()
        self.sock.sendall(str(len(payload)).encode() + b":" + payload)
        while True:
            message = self._read()
            if message[0] == 1 and message[1] == self._msg_id:
                _, _, error, result = message
                if error:
                    raise MarionetteError(f"{command}: {error.get('error')}: {error.get('message')}")
                return result

    def new_session(self) -> None:
        self.send("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {}}})
        self.send("WebDriver:SetTimeouts", {"script": 30000, "pageLoad": 30000})

    def set_context(self, context: str) -> None:
        self.send("Marionette:SetContext", {"value": context})

    def execute(self, script: str, args: list | None = None):
        result = self.send("WebDriver:ExecuteScript", {"script": script, "args": args or []})
        return result.get("value") if isinstance(result, dict) else result

    def execute_async(self, script: str, args: list | None = None):
        """Run a script that finishes by calling its last argument with the result."""
        result = self.send("WebDriver:ExecuteAsyncScript", {"script": script, "args": args or []})
        return result.get("value") if isinstance(result, dict) else result

    def screenshot(self, path: str | os.PathLike) -> None:
        result = self.send("WebDriver:TakeScreenshot", {"full": True})
        data = result["value"] if isinstance(result, dict) else result
        pathlib.Path(path).write_bytes(base64.b64decode(data))

    def wait_for(self, script: str, timeout: float = 20.0, message: str = ""):
        """Poll a chrome script until it returns something truthy."""
        deadline = time.time() + timeout
        value = None
        while time.time() < deadline:
            value = self.execute(script)
            if value:
                return value
            time.sleep(0.15)
        raise MarionetteError(f"Timed out waiting for: {message or script} (last value: {value!r})")

    def close(self) -> None:
        if self.sock is not None:
            try:
                self.sock.close()
            finally:
                self.sock = None


class Browser:
    """Start a headless Firefox (or Ventus) with a throwaway profile and a Marionette link."""

    def __init__(
        self,
        binary: str | os.PathLike,
        prefs: dict | None = None,
        profile: str | os.PathLike | None = None,
        width: int = 1440,
        height: int = 900,
        port: int = 2828,
        headless: bool = True,
    ):
        self.binary = str(binary)
        self.headless = headless
        self.prefs = prefs or {}
        self.width = width
        self.height = height
        self.port = port
        self._own_profile = profile is None
        self.profile = pathlib.Path(profile or tempfile.mkdtemp(prefix="ventus-profile-"))
        self.process: subprocess.Popen | None = None
        self.client = Marionette(port)

    def start(self) -> Marionette:
        prefs = {
            "marionette.port": self.port,
            "browser.shell.checkDefaultBrowser": False,
            "browser.aboutwelcome.enabled": False,
            "browser.startup.homepage_override.mstone": "ignore",
            "startup.homepage_welcome_url": "about:blank",
            "startup.homepage_welcome_url.additional": "",
            "datareporting.policy.dataSubmissionPolicyBypassNotification": True,
            "browser.tabs.warnOnClose": False,
            "browser.warnOnQuit": False,
            "browser.sessionstore.resume_from_crash": False,
            "toolkit.startup.max_resumed_crashes": -1,
            "ui.prefersReducedMotion": 1,
        }
        prefs.update(self.prefs)
        lines = [f"user_pref({json.dumps(k)}, {json.dumps(v)});" for k, v in prefs.items()]
        self.profile.mkdir(parents=True, exist_ok=True)
        (self.profile / "user.js").write_text("\n".join(lines) + "\n", encoding="utf-8")

        env = dict(os.environ)
        env["MOZ_CRASHREPORTER_DISABLE"] = "1"
        if self.headless:
            env.update(MOZ_HEADLESS="1", MOZ_HEADLESS_WIDTH=str(self.width), MOZ_HEADLESS_HEIGHT=str(self.height))
        else:
            env.pop("MOZ_HEADLESS", None)
        self.log = open(self.profile / "browser.log", "ab")
        arguments = [
            self.binary,
            "--marionette",
            "--remote-allow-system-access",
            "--no-remote",
            "--profile",
            str(self.profile),
        ]
        if not self.headless:
            arguments += ["--width", str(self.width), "--height", str(self.height)]
        if sys.platform == "win32":
            # Firefox on Windows starts through a launcher process that exits at
            # once. This keeps it around, so that stop() waits for the real browser.
            arguments.append("--wait-for-browser")
        self.process = subprocess.Popen(
            arguments,
            env=env,
            stdout=self.log,
            stderr=subprocess.STDOUT,
        )
        try:
            self.client.connect()
            self.client.new_session()
            self.client.set_context("chrome")
        except BaseException:
            # Do not leave a browser holding the Marionette port.
            self.process.kill()
            self.stop()
            raise
        return self.client

    def stop(self, flag: str = "eForceQuit") -> None:
        try:
            if self.client.sock is not None:
                try:
                    self.client.send("Marionette:Quit", {"flags": [flag]})
                except (MarionetteError, OSError):
                    pass
                self.client.close()
        finally:
            if self.process is not None:
                try:
                    self.process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    self.process.wait()
                self.process = None
            if getattr(self, "log", None) is not None:
                self.log.close()
                self.log = None

    def restart(self) -> Marionette:
        """Quit and start again on the same profile, to test what survives a restart."""
        # An orderly quit, so that the session is saved the way it is for a user.
        self.stop("eAttemptQuit")
        self.client = Marionette(self.port)
        return self.start()

    def cleanup(self) -> None:
        self.stop()
        if self._own_profile:
            shutil.rmtree(self.profile, ignore_errors=True)

    def browser_log(self) -> str:
        try:
            return (self.profile / "browser.log").read_text(errors="replace")
        except OSError:
            return ""
