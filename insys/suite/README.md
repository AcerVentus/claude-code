# InSys Suite

Version 1.2.0. One installer for every InSys app, for Mac and Windows: the PDF
Editor, Sheets, Photo, Tracker, Writer, Projects, Video and Slides. It runs entirely on
your own computer. Nothing is uploaded, and neither the suite nor any app in it
makes a network request. For that reason the suite has no updater either: a new
version is a new installer.

![The suite icon](../design/icons/suite/icon-512.png)

## New in 1.2

- **The installer asks which apps you want.** A page with a tick box for each
  app: all of them, or any selection. Run the installer again later to add an
  app or take one off; it starts from what is installed. An app that was left
  out has no file on the disk, no Start menu entry and no file type, and the
  home window says which apps are not installed.
  - **Windows:** the page comes after the choice of folder. Without questions
    (`/S`) every app is installed, or the ones chosen last time; `/APPS=sheets,writer`
    or `/APPS=all` names them.
  - **Mac:** a new installer package (`.pkg`), opened by the Mac's own
    Installer. The tick boxes are its "Installation Type" step. The disk
    image (`.dmg`) is still made: it cannot ask anything and holds every app.
- **The program is locked down as it ships.** It cannot be made to run someone
  else's code: not as plain Node (`ELECTRON_RUN_AS_NODE`), not through
  `NODE_OPTIONS`, not through a debugger (`--inspect`, `--remote-debugging-port`),
  and it loads its own code only from the sealed archive it was built with.
  Each app is one file whose SHA-256 was written down when the suite was built;
  the suite checks it before it starts the app and refuses an app whose file
  was changed afterwards.
- **Every installer comes with its SHA-256** (`SHA256SUMS-Mac.txt`,
  `SHA256SUMS-Windows.txt`) and with a signed record, kept by GitHub, of the
  workflow run and commit that built it. See "Checking a download" below.
- **Windows: a document with a space in its folder's name opens safely.** The
  command a file type runs is now quoted in full (`"...\InSys Suite.exe" "%1"`).
- With the apps of this round: PDF Editor 1.6.1, Sheets 1.1.2, Photo 1.0.3,
  Tracker 1.0.3, Writer 1.1.2, Projects 1.1.2, Video 1.0.2, Slides 1.0.0. In
  every app a link now asks before it leaves the app, and Photo's Export says
  how large the file will be (see each app's README). Video 1.0.2 keeps a
  film's colours as the file holds them on a Mac that decodes with its own
  hardware.

## New in 1.1

- **InSys Slides 1.0 is in the suite.** It has its tile on the home window,
  and PowerPoint files (.pptx, .ppsx, .potx, .pptm) open in it.

## What you get

- **A home window** with a tile for each app. Click a tile, or move to it with
  the arrow keys and press Enter, and the app opens in its own window.
- **Every app as itself.** An app started from the suite is the same code as
  the app installed alone, at the same version, and it keeps its settings and
  recent files in the same place. Someone who used InSys Writer on its own
  finds everything where they left it.
- **Documents open the right app.** The suite registers every file type the
  apps register when installed alone (`.pdf`, `.xlsx`, `.csv`, `.psd`, `.docx`,
  `.txt`, `.istrack`, `.isproj`, `.insysvideo` and the rest). Double-click a
  document and its app opens, with no home window in between.
- **Windows:** each app has its own entry in the Start menu, under InSys Suite,
  with its own icon, and its own button on the taskbar. Right-click the suite
  on the taskbar for a list of the apps.
- **Mac:** each app shows its own icon in the Dock while it runs. The suite's
  Dock menu and its Apps menu list the apps.

## Checking a download

The installers are not signed with a certificate (see the limits below), so
these two checks are how to tell that a file is the one the build made.

```sh
# 1. The file is whole and unchanged: its SHA-256 matches the list beside it
shasum -a 256 -c SHA256SUMS-Mac.txt                 # Mac
Get-FileHash .\InSys-Suite-1.2.0-win-x64.exe        # Windows: compare with SHA256SUMS-Windows.txt

# 2. The file was built by this repository's workflow, from a commit you can read
gh attestation verify InSys-Suite-1.2.0-mac-arm64.pkg --repo AcerVentus/claude-code
```

The second check needs the GitHub command line tool and an internet
connection, on any computer; the suite itself never goes online. It proves
where a file was built, not that the code is free of faults.

## Known limits

- **Unsigned.** The installers carry no certificate (the Mac build is signed
  "ad hoc"). On a Mac, the first time you open the installer package or the
  suite, right-click it and choose Open (or allow it under System Settings,
  Privacy & Security). On Windows, SmartScreen shows a warning: choose More
  info, then Run anyway. A certificate from Apple and one for Windows would
  remove both warnings; they have to be bought by the publisher.
- **Mac: the installer package puts the suite in `/Applications`** and asks
  for an administrator's password. To remove the suite, move it to the Trash.
- **The check of an app's file before it starts guards against a damaged or
  swapped file,** not against someone who already controls the computer and
  can replace the whole program.
- **On a Mac every app is named "InSys Suite" in the menu bar and under its
  Dock icon.** The icon is the app's own. macOS takes that name from the
  program on disk, and the suite is one program.
- **On a Mac the apps are started from the home window, the Dock menu or a
  document,** not from Launchpad: there is one entry there, the suite.
- **No updater,** because the suite never goes online.
- The suite and an app installed alone can both be on one computer. They share
  the app's settings and will not run the same app twice at once.

## How it is built

The suite is one Electron program. What it does depends on how it is started:

| Started | It does |
| --- | --- |
| plain | shows the home window |
| with `--insys-app=<id>` | runs that app: takes the app's name and version, then loads the app's own `main.js` |
| with a document | starts the app that file type belongs to, as its own process, and ends |

Each app runs in a process of its own, so one app that stops does not take the
others with it, and the apps' code needs no change to live in the suite.

| Path | What it is |
| --- | --- |
| `main.js` | Chooses between the home window and an app, starts apps, passes documents on. |
| `registry.cjs` | The apps that are installed, which app a file type belongs to, and the SHA-256 check of an app's file. |
| `home/` | The home window. It may load only its own files and reach nothing else. |
| `scripts/assemble.mjs` | Copies each app (the `files` of its `package.json`) into `apps/<id>`, packs it as one file `packed/<id>.asar`, writes `apps/apps.json` (name, version, file types, SHA-256 and size of the file), gathers the icons, and has `installer-nsh.mjs` write the Windows installer's page. The apps of the suite are its `APP_IDS`. |
| `scripts/installer-nsh.mjs` | Windows: the installer's page with the tick boxes, and what follows from the answer (shortcuts, file types, the files of apps left out). |
| `scripts/make-pkg.mjs` | Mac: builds the installer package, one small package for the program and one for each app. |
| `builder.config.cjs` | The installer recipe, and the switches ("fuses") that lock the program down. |
| `scripts/checksums.mjs` | Writes the SHA-256 list of the installers, or checks a folder of installers against it. |
| `scripts/check-dependencies.mjs` | Checks every lockfile and what was installed from npm (see "Where the code comes from"). |
| `scripts/check-hardened.mjs` | Runs a build as it ships, without a debugger: the home window, every installed app, and each locked door. |
| `scripts/test-apps.mjs` | Runs every app's own desktop tests against the suite's program. |
| `scripts/probe-start.mjs` | Starts apps each way they are started (by the flag or the environment, with and without a file to open) and checks that the window gets ready. Where one does not, it prints what the windows show, what the page and the program wrote, and pictures of the window and the screen; on a Mac also where a program that stopped answering stands (`sample`), and whether the Mac's icon service answers a question put outside the suite (an app that opens a file waits for that service). `test-apps.mjs` runs it first. |
| `scripts/check-install.ps1` | Windows: installs the suite with a choice of apps, checks files, shortcuts, icons and file types, and removes it again. |
| `scripts/check-pkg.mjs` | Mac: the same for the installer package, including the program's seal. |

The folders `apps/`, `packed/`, `icons/` and `home/vendor/` are made by
`assemble.mjs` and are not kept in the repository.

`assemble.mjs` measures an app's packed file only once the whole file is on the
disk. The packing library (`@electron/asar` 3.4.1) reports that it is done
before its last bytes are written; on a slow disk the SHA-256 written into the
suite was that of a file a few thousand bytes short, and the installed suite
then called the complete app damaged. That happened once, on GitHub's macOS 26
Intel machine in December 2026, and the install check stopped the build
(`check-pkg.mjs`: "the installed file is not the one the suite was built
with"). The packing step now waits until the file has the size its own table
of contents gives it, and checks every packed file once more before it writes
the list. `tests/assemble.test.mjs` slows the disk down the same way and fails
without the wait.

Installed, each app is the file `resources/apps/<id>.asar` (on a Mac
`Contents/Resources/apps/<id>.asar`). The list of apps and their checksums is
inside the program's own archive, which the installer never changes.

### Where the code comes from

Nothing is fetched while an app runs. What is fetched while it is built is
pinned:

- Every package comes from the npm registry at the exact version and SHA-512
  in the app's `package-lock.json`. The build installs with
  `npm ci --ignore-scripts`, so no package runs a script of its own, and then
  runs each app's own `npm run vendor`.
- `check-dependencies.mjs` fails the build when a lockfile entry comes from
  anywhere else or has no checksum, when a new package wants to run an install
  script, when an installed package would be compiled on install
  (`binding.gyp`), or when the registry knows an advisory that is not on the
  list of known ones. The known ones are all in the packaging tool, not in
  what ships.
- The workflow's actions are pinned to a commit, not to a name that can be
  moved. The installers are built, checksummed, attested and uploaded before
  any test tool is installed on the machine.
- The Java runtime for InSys Projects' file reader is downloaded by SHA-256
  (see `../projects/reader/README.md`).

### The build the tests drive

The tests steer the program through a debugger, and the program as it ships
takes none. `npm run dist:test` makes a twin in `dist-test/` that differs only
in that: it is never uploaded. `check-hardened.mjs` runs against the real
build.

### Adding an app

Add its folder name to `APP_IDS` in `scripts/assemble.mjs` and its packaged-app
tests to `PACKED_TESTS` in `scripts/test-apps.mjs`. Its name, version, file
types and icon are read from the app. `assemble.mjs` stops if two apps claim
one file type.

## Build and test

Every app must be installed first (`npm ci` in each app folder), because the
suite is put together from them.

```sh
npm ci --ignore-scripts
npm run check:deps   # the lockfiles and what was installed
npm run assemble     # put the apps together under apps/ and packed/
npm start            # the home window, from source

npm run dist:mac     # Mac: .pkg and .dmg for Apple silicon and Intel, in dist/
npm run dist:win     # Windows: the Setup program, in dist/
npm run dist:linux   # Linux: an unpacked program in dist/, for testing only
npm run dist:test    # the twin the tests drive, in dist-test/
```

In each app folder: `npm ci --ignore-scripts && npm run vendor`.

The `dist` scripts first build the file reader of InSys Projects for the
systems the installer is for (see `../projects/reader/README.md`).

```sh
npm test                                         # the suite's own tests, from source
INSYS_SUITE_EXE=<the twin's program> npm test    # the same against a packed build
node scripts/test-apps.mjs --exe <the twin's program>    # every app's desktop tests inside the suite
node scripts/check-hardened.mjs --exe <the shipped program>   # the real build, without a debugger
```

The tests need Playwright (`npm install --no-save playwright@1.63.0`), and on
Linux a display (`xvfb-run -a`). The suite's tests check that the home window
lists every app, that each app starts in the suite under its own name, version
and settings folder, that a document goes to its app, and that the home window
asks the internet for nothing (read from the engine's own network log).

`.github/workflows/insys-suite.yml` does all of this on Linux, Mac (Apple
silicon and Intel) and Windows and keeps the installers and their SHA-256
lists as the run's artifacts. On Windows and on both kinds of Mac it also runs
the installer itself: with some apps left out, again to see the choice was
kept, with every app, with apps taken off again, and the removal; each time
it checks what is on the disk and runs the installed program as it ships.
