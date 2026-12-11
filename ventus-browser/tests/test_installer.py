#!/usr/bin/env python3
"""Run the Windows installer on a real machine and check what it leaves behind.

    python tests/test_installer.py <setup.exe> <folder of an unzipped Ventus>

Runs on a Windows machine that GitHub Actions provides, and nowhere else: it installs
and uninstalls Ventus and deletes the Ventus profile of the account it runs as.

What it checks, in order:

  1. A silent install into a folder of our choosing puts Ventus there, with its
     policies and its uninstaller, and tells Windows where it is.
  2. The installer, run by hand, asks where to install on its first page after the
     welcome, and offers the folder Ventus is already in.
  3. Run again without being told where, it updates that same folder.
  4. Ventus started from the installed folder makes a profile. Started from another
     folder (the unzipped copy), it carries on with that profile instead of making
     a second one.
  5. Uninstalling removes the program and leaves the profile.
"""

from __future__ import annotations

import configparser
import ctypes
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

PROGRAM = "ventus.exe"


class Failure(Exception):
    pass


def check(condition: bool, message: str) -> None:
    if not condition:
        raise Failure(message)
    print(f"  ok: {message}")


def wait_for(what: str, test, seconds: float = 120.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = test()
        if value:
            return value
        time.sleep(0.5)
    raise Failure(f"timed out after {seconds:.0f} s waiting for {what}")


def same_folder(a: str, b: str) -> bool:
    return os.path.normcase(os.path.normpath(a.strip().strip('"'))) == os.path.normcase(os.path.normpath(b))


# ---------------------------------------------------------------------------
# The installer's window
# ---------------------------------------------------------------------------

WM_GETTEXT, WM_COMMAND, IDOK, SMTO_ABORTIFHUNG = 0x000D, 0x0111, 1, 0x0002


def window_text(user32, handle: int) -> str:
    """A window's text, or nothing from a window that does not answer within a second."""
    buffer = ctypes.create_unicode_buffer(1024)
    result = ctypes.c_size_t()
    user32.SendMessageTimeoutW(handle, WM_GETTEXT, 1023, buffer, SMTO_ABORTIFHUNG, 1000, ctypes.byref(result))
    return buffer.value


def class_name(user32, handle: int) -> str:
    buffer = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(handle, buffer, 256)
    return buffer.value


def setup_user32():
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.SendMessageTimeoutW.argtypes = [
        wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p, wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t),
    ]
    user32.SendMessageTimeoutW.restype = ctypes.c_ssize_t
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetDlgItem.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetDlgItem.restype = wintypes.HWND
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    return user32


def windows(user32, parent: int | None = None) -> list[int]:
    from ctypes import wintypes

    found: list[int] = []
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def collect(handle, _):
        found.append(handle)
        return True

    callback = callback_type(collect)
    if parent is None:
        user32.EnumWindows(callback, 0)
    else:
        user32.EnumChildWindows(wintypes.HWND(parent), callback, 0)
    return found


def buttons(user32, top: int) -> list[str]:
    return [text.replace("&", "") for kind, text in visible_controls(user32, top) if kind == "Button"]


def installer_window(user32) -> int | None:
    """
    The wizard: a dialog called Ventus with a Next button. (The window that shows the
    installer unpacking itself, before the wizard, is also a dialog called Ventus.)
    """
    for handle in windows(user32):
        if user32.IsWindowVisible(handle) and class_name(user32, handle) == "#32770" and "Ventus" in window_text(user32, handle):
            if any(text.startswith("Next") for text in buttons(user32, handle)):
                return handle
    return None


def visible_controls(user32, top: int) -> list[tuple[str, str]]:
    return [
        (class_name(user32, child), window_text(user32, child))
        for child in windows(user32, top)
        if user32.IsWindowVisible(child)
    ]


def folder_field(user32, top: int) -> str | None:
    """The text of the folder box, when the page that asks for the folder is showing."""
    for kind, text in visible_controls(user32, top):
        if kind == "Edit" and (":\\" in text or text.startswith("\\\\")):
            return text
    return None


def check_wizard(setup: pathlib.Path, installed: pathlib.Path) -> None:
    from ctypes import wintypes

    user32 = setup_user32()
    process = subprocess.Popen([str(setup)])
    try:
        top = wait_for("the installer's window", lambda: installer_window(user32), 180)
        print(f"  the installer's window: {window_text(user32, top)!r}")
        time.sleep(2)
        first = visible_controls(user32, top)
        check(folder_field(user32, top) is None, "the first page is the welcome, not yet the folder")
        # What the Next button sends its dialog. (A click posted to the button itself is
        # lost when the dialog is not the active window.)
        user32.PostMessageW(top, WM_COMMAND, IDOK, user32.GetDlgItem(top, IDOK) or 0)
        try:
            folder = wait_for("the page that asks for the folder", lambda: folder_field(user32, top), 30)
        except Failure:
            print(f"  first page: {first}")
            print(f"  now showing: {visible_controls(user32, top)}")
            raise
        check(True, "pressing Next on the welcome page leads straight to the folder question")
        check(same_folder(folder, str(installed)), f"it offers the folder Ventus is already in ({folder})")
        check(any("Browse" in text for text in buttons(user32, top)), "there is a Browse button to pick another folder")
    finally:
        # Close it without installing. /T takes the unpacked setup program with it.
        owner = wintypes.DWORD()
        top = installer_window(user32)
        if top:
            user32.GetWindowThreadProcessId(top, ctypes.byref(owner))
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(owner.value)], capture_output=True)
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(process.pid)], capture_output=True)
        process.wait(timeout=60)


# ---------------------------------------------------------------------------
# Profiles
# ---------------------------------------------------------------------------


def profile_home() -> pathlib.Path:
    return pathlib.Path(os.environ["APPDATA"]) / "Ventus"


def read_profiles() -> tuple[dict[str, str], list[str]]:
    """Install section -> its default profile, and the paths of all profiles."""
    files = sorted(profile_home().rglob("profiles.ini"))
    if not files:
        return {}, []
    parser = configparser.RawConfigParser()
    parser.optionxform = str
    try:
        parser.read(files[0], encoding="utf-8")
    except (configparser.Error, OSError, UnicodeError):
        # Caught while the browser was writing it. The caller looks again.
        return {}, []
    installs = {name: parser.get(name, "Default", fallback="") for name in parser.sections() if name.startswith("Install")}
    profiles = [parser.get(name, "Path", fallback="") for name in parser.sections() if name.startswith("Profile")]
    return installs, profiles


def run_once(program: pathlib.Path, expect_installs: int) -> None:
    """Start Ventus as a person would (no profile named), let it settle, and close it."""
    with tempfile.TemporaryDirectory() as temp:
        process = subprocess.Popen([str(program), "--headless", "--screenshot", str(pathlib.Path(temp) / "page.png"), "about:blank"])
        try:
            wait_for(f"{program} to pick its profile", lambda: len(read_profiles()[0]) >= expect_installs, 120)
            try:
                process.wait(timeout=60)
            except subprocess.TimeoutExpired:
                pass
        finally:
            subprocess.run(["taskkill", "/F", "/T", "/IM", PROGRAM], capture_output=True)
            process.wait(timeout=60)
            time.sleep(3)


def check_profiles(installed: pathlib.Path, unzipped: pathlib.Path) -> pathlib.Path:
    shutil.rmtree(profile_home(), ignore_errors=True)

    run_once(installed / PROGRAM, 1)
    installs, profiles = read_profiles()
    print(f"  after the first start: installs {installs}, profiles {profiles}")
    check(len(installs) == 1 and all(installs.values()), "the installed Ventus made itself a profile")
    first = next(iter(installs.values()))
    folder = next(path for path in profile_home().rglob("*") if path.is_dir() and path.as_posix().endswith(first))
    (folder / "ventus-test-marker").write_text("kept", encoding="utf-8")

    run_once(unzipped / PROGRAM, 2)
    installs, after = read_profiles()
    print(f"  after a start from another folder: installs {installs}, profiles {after}")
    check(len(installs) == 2, "the copy in another folder is known as a second install")
    check(set(installs.values()) == {first}, "and it uses the profile that was already there")
    check(after == profiles, "no second, empty profile was made")
    return folder


# ---------------------------------------------------------------------------


def newest_change(folder: pathlib.Path) -> int:
    """When a file in the folder, or in its uninstall folder, was last written."""
    files = [path for path in [*folder.iterdir(), *(folder / "uninstall").iterdir()] if path.is_file()]
    return max(path.stat().st_mtime_ns for path in files)


def registered_folders() -> list[str]:
    import winreg

    found = []
    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, r"Software\Microsoft\Windows\CurrentVersion\Uninstall", 0, winreg.KEY_READ | view) as uninstall:
                    for index in range(winreg.QueryInfoKey(uninstall)[0]):
                        name = winreg.EnumKey(uninstall, index)
                        if not name.startswith("Ventus"):
                            continue
                        with winreg.OpenKey(uninstall, name, 0, winreg.KEY_READ | view) as entry:
                            found.append(winreg.QueryValueEx(entry, "InstallLocation")[0])
            except OSError:
                continue
    return found


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    hosted = os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
    if sys.platform != "win32" or not hosted:
        print("error: this installs and uninstalls Ventus and deletes its profile. It only runs on a Windows machine provided by GitHub Actions.")
        return 2
    setup = pathlib.Path(sys.argv[1]).resolve()
    unzipped = pathlib.Path(sys.argv[2]).resolve()
    # No spaces: the installer reads its options from one line of text, and a quoted
    # option is easy to get wrong from here.
    target = pathlib.Path(os.environ.get("RUNNER_TEMP", tempfile.gettempdir())) / "VentusInstallTest" / "Ventus"
    default = pathlib.Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Ventus"

    try:
        check(setup.is_file() and (unzipped / PROGRAM).is_file(), "the installer and the unzipped copy are here")
        check(" " not in str(target), "the folder to install into has no spaces in its name")
        check(not default.exists() and not target.exists() and not registered_folders(), "Ventus is not installed yet")

        print("1. A silent install into a chosen folder")
        subprocess.run(f'"{setup}" /S /InstallDirectoryPath={target}', check=True, timeout=900)
        wait_for("the installed program", lambda: (target / PROGRAM).is_file(), 300)
        check((target / "distribution" / "policies.json").is_file(), "the policies are installed with it")
        check((target / "uninstall" / "helper.exe").is_file(), "so is the uninstaller")
        check(not default.exists(), "nothing was put in Program Files instead")
        folders = wait_for("Windows to list Ventus as installed", registered_folders, 60)
        check(any(same_folder(folder, str(target)) for folder in folders), f"Windows lists Ventus as installed in that folder ({folders})")

        print("2. The installer asks where to install")
        check_wizard(setup, target)

        print("3. Installing again, without saying where, updates the same folder")
        stamp = newest_change(target)
        time.sleep(2)
        subprocess.run(f'"{setup}" /S', check=True, timeout=900)
        wait_for("the program to be back", lambda: (target / PROGRAM).is_file(), 300)
        check(not default.exists(), "it did not start a second copy in Program Files")
        check(newest_change(target) > stamp, "it installed into the chosen folder again")
        check((target / "distribution" / "policies.json").is_file(), "the policies are still there after the update")

        print("4. The profile follows Ventus to a new folder")
        profile = check_profiles(target, unzipped)

        print("5. Uninstalling leaves the profile")
        subprocess.run([str(target / "uninstall" / "helper.exe"), "/S"], check=False, timeout=600)
        wait_for("the program to be removed", lambda: not (target / PROGRAM).exists(), 300)
        check((profile / "ventus-test-marker").is_file(), "the profile and what is in it are still there")
    except (Failure, subprocess.SubprocessError, OSError) as error:
        print(f"FAILED: {error}")
        return 1
    finally:
        subprocess.run(["taskkill", "/F", "/T", "/IM", PROGRAM], capture_output=True)
    print("The installer does what it should.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
