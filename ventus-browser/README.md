# Ventus

A browser with Arc's layout, built on Firefox.

Ventus is a fork of Firefox: it is compiled from Mozilla's source code with its own
name, its own interface on top, and security settings turned up. It keeps Firefox's
engine, its extensions and its sync. A job checks Mozilla for a new Firefox release
every two hours and rebuilds Ventus on it, so that Mozilla's security fixes reach
Ventus the same day, usually within about five hours.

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
  whole window. Switching Space swaps the tab list. A Space can be *isolated*: new tabs
  in it then open in a container of their own, so its cookies and site data, and with
  them the accounts you are signed in to, stay apart from the ones in other Spaces.
  Saved passwords, history and bookmarks are shared by every Space.
- **Pinned and today's tabs.** Tabs above the divider are pinned in their Space and
  stay. Tabs below it are today's: new tabs open at the top, *Clear* closes them all,
  and tabs you have not looked at for a week are closed for you (they stay in History
  and in *Reopen Closed Tab*; the period is in the Library menu). Drag a tab to put it
  in order; drag it across the divider to pin or unpin it. (Dropping one tab on another
  does not make a tab group, which is what made tabs hard to drop where you meant. Tab
  groups are still in a tab's right-click menu; set
  `browser.tabs.dragDrop.createGroup.enabled` to `true` in `about:config` to make them by
  dragging again.)
- **Command bar.** New Tab does not open a blank tab. It opens the address field in
  the middle of the window; the tab is created when you choose something.
- **Hide the sidebar.** Collapse it for a full-window page; move the pointer to the
  left edge and it slides out over the page. Each window has its own sidebar: it can
  be open in one and hidden in another. A new window, or a tab dragged out into one,
  starts like the window it came from, and a restored window comes back as it was.
- **Resize the sidebar.** Drag its edge beside the page. Made narrow, the buttons at
  the top move into two rows so that none is lost; dragged almost to the window's
  edge, the sidebar snaps shut (drag back out before letting go to keep it). Escape
  gives up a drag, and a double-click on the edge gives the usual width. The width
  is kept per window as well.
- **Swipe back and forward.** Two fingers swiped sideways on the trackpad go back
  and forward, with the pointer anywhere in the window: on the page, on the sidebar
  (open, or slid in over the page) or at the window's edge. Firefox takes the swipe
  on the page only.
- **Split view.** Firefox's own: select two tabs, right-click, *Add Split View*.
- **Reader View.** On an article, a page icon appears at the end of the address field:
  it shows the article alone, without the page around it. Also in the Library menu.
  Firefox's own, and it works on the page already loaded: nothing is sent anywhere.
- **Moving the window.** Drag it by the strip above the page, or by any empty part of
  the sidebar.
- **Library.** The button at the bottom left opens History, Bookmarks, Downloads,
  Extensions and Settings.

| | Windows and Linux | macOS |
| --- | --- | --- |
| Command bar (new tab) | Ctrl+T | ⌘T |
| Close the command bar | Esc | Esc |
| Focus the address field | Ctrl+L | ⌘L |
| Show or hide the sidebar | Ctrl+S | ⌘S |
| Copy the page's address | Ctrl+Shift+C | ⌘⇧C |
| Reader View | F9 (Linux: Ctrl+Alt+R) | ⌘⌥R |
| Go to Space 1–9 | Alt+1–9 | ⌃1–9 |
| Previous or next Space | Ctrl+Alt+← / → | ⌘⌃← / → |

Ctrl+S and Ctrl+Shift+C replace Firefox's Save Page and Inspector shortcuts (both are
still in the menus). Set `ventus.shortcuts.enabled` to `false` in `about:config` to get
Firefox's shortcuts back, and `ventus.enabled` to `false` to get Firefox's whole layout
back.

## Security and privacy

Ventus starts from Firefox's security and changes these defaults
([`prefs/ventus.js`](prefs/ventus.js), [`policies/policies.json`](policies/policies.json)):

- **Tracking protection** is switched to Strict the first time Ventus runs (trackers,
  fingerprinting scripts, cross-site cookies and tracking parameters in links are
  blocked), with Global Privacy Control on.
- **HTTPS-Only mode** is on: Ventus asks before loading a page without encryption.
- **Encrypted DNS.** The names of the sites you visit are looked up over HTTPS (DNS
  over HTTPS, Firefox's *Increased Protection*, through the resolver Cloudflare runs
  under Mozilla's privacy terms) instead of in the clear. If that fails, Ventus falls
  back to your network's DNS. Change or turn it off under Settings › Privacy &
  Security › DNS over HTTPS.
- **uBlock Origin** is installed on first run, from Mozilla's add-on site. Its button
  is in the Extensions panel (the puzzle piece).
- **Nothing is reported.** Telemetry, studies, remote experiments and crash reports
  to Mozilla are off, and so are sponsored shortcuts, sponsored and online
  suggestions, and the weather and stories on the new tab page.
- **What you type stays here until you press Return.** Search suggestions, which
  send each keystroke in the address field to the search engine, are off, and Ventus
  makes no connections to links you have not clicked.
- **Extensions must be signed** by Mozilla. This is compiled in and cannot be turned off.
- **Less left on disk.** Cookies and what you typed into forms are not written into
  the file that restores your tabs after a restart.
- No insecure TLS renegotiation, certificate pinning enforced, scripts disabled in
  PDFs, punycode shown for look-alike domain names, and debugging of the browser
  itself, or from another program or machine, is switched off. Revoked certificates are
  recognised from a list Firefox downloads (CRLite), so Ventus does not ask the
  certificate's issuer about each site you visit.
- On macOS the app is signed with the hardened runtime, as Firefox is: another program
  cannot load its own code into Ventus or attach to it as a debugger.
- Websites see the same browser name and version as in Firefox.

These are defaults you can change in Settings, with three exceptions: extension
signing is compiled in, and telemetry, studies and Firefox's own updater are switched
off by policy.

**Passwords.** Ventus adds no code that reads, stores or sends passwords, form data,
cookies or the content of pages. The password manager and Sync are Firefox's own,
unchanged, and Sync encrypts your data on your machine before it is uploaded. One
thing worth doing yourself: set a *Primary Password* (Settings › Privacy & Security).
Without one, saved passwords are stored on disk in a way any program running under
your account can undo; with one, they are encrypted with it.

### What Ventus connects to by itself

Left alone on a new profile, Ventus contacts these services and no others, all over
HTTPS:

| Service | Why |
| --- | --- |
| Mozilla, Remote Settings | Lists of revoked certificates, blocked add-ons and trackers |
| Mozilla, add-on site | Installing uBlock Origin and keeping extensions up to date |
| Mozilla, push service | Notifications from sites you have allowed to send them |
| Mozilla, Cisco and Google, once | The OpenH264 video codec (video calls) and the Widevine component (Netflix, Spotify and the like) |
| Cloudflare | DNS over HTTPS |
| GitHub | The check for a new Ventus release, every hour. It sends nothing about you or your installation |
| uBlock Origin's list hosts | Its filter lists |
| Google Safe Browsing | Only in a build that was given a key (see below): updates of its lists of harmful sites. Ventus never asks Google about a file you download |

[`tests/network_audit.py`](tests/network_audit.py) checks this on every build, on
Windows and on both kinds of Mac: it runs Ventus behind a recording proxy and fails
if the browser sends anything unencrypted, contacts a telemetry, experiment or
advertising host, or contacts any host that is not on the list.
[`tests/test_addons.py`](tests/test_addons.py) checks there that uBlock Origin
installs, is signed and blocks, that extensions install from addons.mozilla.org, and
that an unsigned extension is refused.

What Ventus does **not** have, compared with Firefox:

- **Signed installers.** The builds are not signed with a Windows code-signing
  certificate or notarised by Apple; both cost money and need an identity. Windows
  SmartScreen and macOS Gatekeeper therefore warn the first time you open Ventus (the
  release notes say how to proceed). What a download does carry is a signed record,
  kept by GitHub, that it was built by this repository's build workflow and from
  which commit: `gh attestation verify <file> --repo AcerVentus/claude-code` checks
  it. That shows the file is the one built here from the published source; it is not
  a substitute for a publisher's signature. `SHA256SUMS` in the release only tells
  you the download arrived whole.
- **Google Safe Browsing**, unless you add a key. Firefox's phishing and malware
  warnings use a Google API key that belongs to Mozilla. To turn them on, create a
  Safe Browsing API key in Google Cloud and save it as the repository secret
  `VENTUS_SAFEBROWSING_API_KEY`; the next build includes it. uBlock Origin's own
  malware lists work either way. One part of Safe Browsing is off in every build:
  Firefox asks Google about each program you download, sending the download's address,
  the page it came from and the file's name and fingerprint. Google only answers
  browsers it has an agreement with, so Ventus does not ask.
- **An address on screen while the sidebar is hidden.** With the sidebar collapsed
  the page fills the window, and the address and padlock are out of sight until you
  move the pointer to the left edge or press Ctrl+L (⌘L). A page cannot hide the
  sidebar by itself, but check the address before typing a password into a page you
  did not expect.
- **Automatic installation of updates.** Ventus checks the releases of this repository
  every hour. Once a release has the package for your platform, a bar across the top of
  the page says so and *Update available* stays at the bottom of the sidebar. Either
  opens the download page; you install the new version yourself.

## Updates from Mozilla

[`upstream.json`](upstream.json) names the Firefox release Ventus is built from, with
the SHA-512 of its source archive. Ventus follows Firefox's Extended Support Release
(`"channel": "esr"`), which gets every security fix but changes its interface only
once a year, so the Ventus interface rarely needs adjusting. Set the channel to
`"release"` to follow the regular four-weekly releases instead.

Ventus carries the version number of the Firefox release it is built from: Ventus
153.8.0esr is Firefox 153.8.0esr with the Ventus interface, on every platform, so the
number alone tells you which of Mozilla's security fixes you have. A second Ventus
release on the same Firefox (`scripts/upstream.py bump-build`) gets a suffix:
153.8.0esr-2.

Every two hours, [`ventus-upstream-sync.yml`](../.github/workflows/ventus-upstream-sync.yml):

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
It fails again at each check until Ventus is fixed.

In step 5 each platform is on its own. A package is published as soon as it has passed
its tests, so a platform that fails, or that GitHub has no machine free to test (it is
often short of Apple silicon Macs), does not keep a security fix from the others. The
release notes then list what is missing, and each following day's run builds the same
commit again and adds the missing package once it passes
([`scripts/release.py`](scripts/release.py)). Three things to know about the schedule:
GitHub only runs it from the `main` branch; it pauses scheduled jobs in a repository
that has had no activity for 60 days (it emails first; one click resumes them); and it
does not promise to start a scheduled run at all. In a fork it skips most of them, so
a two-hourly schedule there comes to about one check a day.

[`scripts/update-watch.sh`](scripts/update-watch.sh) covers that. Run once a day, it
starts the update job unless GitHub has started it since 15:00 UTC, waits for it,
starts again any job GitHub cancelled for lack of a Mac, and reports what happened.

## Install

Download from the repository's [releases](https://github.com/AcerVentus/claude-code/releases) (the ones tagged `ventus-v…`):

- **Windows:** run `ventus-…-windows-x64-setup.exe`. It asks where to install Ventus
  (it offers `C:\Program Files\Ventus`, or the folder Ventus is already in) and adds
  it to the Start menu and to Windows' list of installed apps. **To update**, run the
  newer installer and leave the folder as offered: the program is replaced, and
  everything of yours stays. The installer is Firefox's, with its reports to Mozilla
  taken out; it is not code-signed, so SmartScreen warns the first time (*More info*,
  then *Run anyway*). `ventus-…-windows-x64.zip` holds the same files, for running
  Ventus from a folder without installing it.
- **macOS:** open the `.dmg` for your Mac (`arm64` for Apple silicon, `x64` for Intel)
  and drag Ventus to Applications. The first time you open it, macOS says
  *“Ventus” Not Opened*, because the build is not notarised by Apple: choose *Done*,
  open *System Settings › Privacy & Security*, scroll down and choose *Open Anyway*.
  macOS asks once per download. `xattr -dr com.apple.quarantine /Applications/Ventus.app`
  in Terminal does the same.

Your tabs, Spaces, bookmarks, passwords and settings are not in the program's folder.
They are in your profile (`%APPDATA%\Ventus` on Windows,
`~/Library/Application Support/Ventus` on macOS), which no installer, update or
uninstall touches. Firefox gives each folder it runs from a profile of its own; Ventus
does not: a copy in a new folder (a newer zip unpacked next to the old one, the
installer after the zip, the app moved into Applications) carries on with the profile
you were using. Close the old copy first: while it is open the profile is in use, and
starting the new copy only opens another window of the old one.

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

The tests that drag tabs need a browser window on a screen and are skipped without
one. On a Linux machine with no display, put `xvfb-run -a` in front of the command.

`scripts/verify.sh <workdir>` runs everything that can be checked without a build.

To try a change in a compiled Ventus without compiling again, lay the interface files,
default settings and policies over an unpacked build (the folder that holds
`application.ini`):

```bash
python3 scripts/refresh-package.py /path/to/unpacked/ventus
```

The *Ventus package tests* workflow does this on every push that changes the
interface, the settings, the policies or the tests: it takes the newest packages built
on the branch, refreshes them and runs the tests on Windows and on Intel and Apple
silicon Macs. That takes minutes. A change to branding, build options, the installer
or anything else `scripts/integrate.py` does to Firefox's source needs a real build, which the *Ventus build* workflow starts by itself.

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
