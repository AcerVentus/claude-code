# Ventus

A browser with Arc's layout, built on Firefox.

Ventus is a fork of Firefox: it is compiled from Mozilla's source code with its own
name, its own interface on top, and security settings turned up. It keeps Firefox's
engine, its extensions and its sync. A job checks Mozilla for a new Firefox release
every day and rebuilds Ventus on it, so that Mozilla's security fixes reach Ventus
within about a day.

Builds are made for Windows (64-bit) and macOS (Apple silicon and Intel).

> Ventus is not made or endorsed by Mozilla, or by The Browser Company. "Firefox" is
> a trademark of the Mozilla Foundation; "Arc" is a trademark of The Browser Company.

## What it looks like

Everything lives in a sidebar on the left; the page gets the rest of the window as a
rounded card.

- **Sidebar.** Navigation buttons and the address field at the top, then your
  Favorites, then the tabs of the current Space, with the Space switcher at the bottom.
- **Favorites.** Pinned tabs, drawn as a grid of tiles. They are the same in every Space.
- **Spaces.** Named sets of tabs, each with its own colour and icon, which tint the
  whole window. Switching Space swaps the tab list. A Space can be *isolated*: its tabs
  then open in a container of their own, so the logins in a "Work" Space stay apart
  from the ones in "Home".
- **Pinned and today's tabs.** Tabs above the divider are pinned in their Space and
  stay. Tabs below it are today's: new tabs open at the top, *Clear* closes them all,
  and tabs you have not looked at for a week are closed for you (they stay in History
  and in *Reopen Closed Tab*; the period is in the Library menu).
- **Command bar.** New Tab does not open a blank tab. It opens the address field in
  the middle of the window; the tab is created when you choose something.
- **Hide the sidebar.** Collapse it for a full-window page; move the pointer to the
  left edge and it slides out over the page.
- **Split view.** Firefox's own: select two tabs, right-click, *Add Split View*.
- **Library.** The button at the bottom left opens History, Bookmarks, Downloads,
  Extensions and Settings.

| | Windows and Linux | macOS |
| --- | --- | --- |
| Command bar (new tab) | Ctrl+T | ⌘T |
| Close the command bar | Esc | Esc |
| Focus the address field | Ctrl+L | ⌘L |
| Show or hide the sidebar | Ctrl+S | ⌘S |
| Copy the page's address | Ctrl+Shift+C | ⌘⇧C |
| Go to Space 1–9 | Alt+1–9 | ⌃1–9 |
| Previous or next Space | Ctrl+Alt+← / → | ⌘⌃← / → |

Ctrl+S and Ctrl+Shift+C replace Firefox's Save Page and Inspector shortcuts (both are
still in the menus). Set `ventus.shortcuts.enabled` to `false` in `about:config` to get
Firefox's shortcuts back, and `ventus.enabled` to `false` to get Firefox's whole layout
back.

## Security and privacy

Ventus starts from Firefox's security and changes these defaults
([`prefs/ventus.js`](prefs/ventus.js), [`policies/policies.json`](policies/policies.json)):

- **Tracking protection** is set to Strict, with Global Privacy Control on and
  tracking parameters stripped from links.
- **HTTPS-Only mode** is on: Ventus asks before loading a page without encryption.
- **uBlock Origin** is installed on first run, from Mozilla's add-on site. Its button
  is in the Extensions panel (the puzzle piece).
- **Telemetry, studies and crash reports** to Mozilla are off, and so are sponsored
  shortcuts and suggestions.
- **Extensions must be signed** by Mozilla. This is compiled in and cannot be turned off.
- Stricter TLS (no insecure renegotiation, certificate pinning enforced, revocation
  checked with CRLite), no speculative connections to links you have not clicked,
  scripts disabled in PDFs, and punycode shown for look-alike domain names.
- Websites see the same browser name as in Firefox, so using Ventus does not make
  you easier to tell apart.

All of these are defaults, not locks, except extension signing.

What Ventus does **not** have, compared with Firefox:

- **Signed installers.** The builds are not signed with a Windows code-signing
  certificate or notarised by Apple; both cost money and need an identity. Windows
  SmartScreen and macOS Gatekeeper therefore warn the first time you open Ventus (the
  release notes say how to proceed). Compare your download with `SHA256SUMS` in the
  release.
- **Google Safe Browsing**, unless you add a key. Firefox's phishing and malware
  warnings use a Google API key that belongs to Mozilla. To turn them on, create a
  Safe Browsing API key in Google Cloud and save it as the repository secret
  `VENTUS_SAFEBROWSING_API_KEY`; the next build includes it. uBlock Origin's own
  malware lists work either way.
- **Automatic installation of updates.** Ventus checks the releases of this repository
  once a day and shows *Update available* at the bottom of the sidebar, once the
  release has the package for your platform. Clicking it opens the download page; you
  install the new version yourself.

## Updates from Mozilla

[`upstream.json`](upstream.json) names the Firefox release Ventus is built from, with
the SHA-512 of its source archive. Ventus follows Firefox's Extended Support Release
(`"channel": "esr"`), which gets every security fix but changes its interface only
once a year, so the Ventus interface rarely needs adjusting. Set the channel to
`"release"` to follow the regular four-weekly releases instead.

Every day, [`ventus-upstream-sync.yml`](../.github/workflows/ventus-upstream-sync.yml):

1. asks Mozilla which release is the latest on the channel;
2. if it is newer, downloads the release's checksums and checks that they are signed
   by Mozilla's release key, whose fingerprint is pinned in
   [`scripts/upstream.py`](scripts/upstream.py);
3. runs the interface tests against the new release and applies Ventus to its source;
4. commits the new pin to `main`, listing the security advisories Mozilla fixed;
5. builds Ventus for Windows and macOS, tests the builds on real Windows and macOS
   machines, and publishes the release. Ventus then shows *Update available*.

If step 3 fails because Firefox changed something Ventus depends on, nothing is
committed and the run fails, which GitHub reports to the repository owner by email.
It fails again each day until Ventus is fixed.

In step 5 each platform is on its own. A package is published as soon as it has passed
its tests, so a platform that fails, or that GitHub has no machine free to test (it is
often short of Apple silicon Macs), does not keep a security fix from the others. The
release notes then list what is missing, and each following day's run builds the same
commit again and adds the missing package once it passes
([`scripts/release.py`](scripts/release.py)). Two things to know about the schedule:
GitHub only runs it from the `main` branch, and it pauses scheduled jobs in a
repository that has had no activity for 60 days (it emails first; one click resumes them).

## Install

Download from the repository's [releases](https://github.com/AcerVentus/claude-code/releases) (the ones tagged `ventus-v…`):

- **Windows:** unzip `ventus-…-windows-x64.zip` anywhere and run `ventus.exe`. There
  is no installer yet: Ventus does not register itself with Windows until you choose
  *Make default* in Settings.
- **macOS:** open the `.dmg` for your Mac (`arm64` for Apple silicon, `x64` for Intel)
  and drag Ventus to Applications. The first time you open it, macOS says
  *“Ventus” Not Opened*, because the build is not notarised by Apple: choose *Done*,
  open *System Settings › Privacy & Security*, scroll down and choose *Open Anyway*.
  macOS asks once per download. `xattr -dr com.apple.quarantine /Applications/Ventus.app`
  in Terminal does the same.

Ventus keeps its profile apart from Firefox's, and the two can be installed side by
side. To bring your bookmarks, passwords and history over, use *Import browser data*
in Settings, or sign in to your Mozilla account to sync.

## Building it yourself

On Linux (x86-64), with about 45 GB of free disk and a few hours:

```bash
scripts/build.sh windows-x64 /path/to/workdir
```

The targets are `windows-x64`, `macos-arm64`, `macos-x64` and `linux-x64`. Windows and
macOS are cross-compiled from Linux, as Mozilla's own releases are. The script
downloads and verifies the Firefox source, applies Ventus to it
([`scripts/integrate.py`](scripts/integrate.py)), lets Firefox's build system fetch its
compilers and SDKs, and leaves the package in `workdir/out`. The macOS package is an
archive of `Ventus.app`; [`scripts/package-macos.sh`](scripts/package-macos.sh) signs
it and makes the disk image, on a Mac. The archive is not for installing from: the app
in it is not signed yet, and macOS calls a downloaded copy of it *damaged*.
[`tests/first-launch-macos.sh`](tests/first-launch-macos.sh) shows in the test log what
macOS does with a downloaded copy of each.

## Working on the interface

The interface is plain JavaScript and CSS in
[`src/browser/components/ventus/content`](src/browser/components/ventus/content), and
it can be tried without compiling anything:

```bash
python3 scripts/upstream.py fetch-binary --dest /tmp/ventus-dev
```

```bash
python3 scripts/dev-overlay.py /tmp/ventus-dev/firefox /tmp/ventus-dev/overlay
```

```bash
/tmp/ventus-dev/overlay/firefox --no-remote --profile /tmp/ventus-dev/profile
```

That is Mozilla's build of the pinned Firefox with the Ventus interface, prefs and
policies loaded from this checkout (restart it to pick up a change). The tests drive
the same thing:

```bash
VENTUS_BINARY=/tmp/ventus-dev/overlay/firefox python3 -m unittest -v tests/test_ui.py
```

`scripts/verify.sh <workdir>` runs everything that can be checked without a build.

To try a change in a compiled Ventus without compiling again, lay the interface files
and policies over an unpacked build (the folder that holds `application.ini`):

```bash
python3 scripts/refresh-package.py /path/to/unpacked/ventus
```

The *Ventus package tests* workflow does this on every push that changes the
interface, the policies or the tests: it takes the newest packages built on the
branch, refreshes them and runs the tests on Windows and on Intel and Apple silicon
Macs. That takes minutes. A change to prefs, branding or build options needs a real
build, which the *Ventus build* workflow starts by itself.

| Path | What it is |
| --- | --- |
| `upstream.json` | The Firefox release Ventus is built from |
| `src/` | Files added to the Firefox source: the Ventus interface |
| `prefs/`, `policies/` | Default settings and enterprise policies |
| `branding/` | The Ventus icon in each format, drawn by `scripts/make-branding.py` |
| `mozconfigs/` | Build options, shared and per platform |
| `scripts/` | Update tracking, source integration, build, packaging, checks |
| `tests/` | Interface tests (run in a real browser) and script tests |

## Licence

The files in this directory are under the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/),
like the Firefox code they extend.
