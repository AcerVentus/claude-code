# InSys Suite

Version 1.1.0. One installer for every InSys app, for Mac and Windows: the PDF
Editor, Sheets, Photo, Tracker, Writer, Projects, Video and Slides. It runs entirely on
your own computer. Nothing is uploaded, and neither the suite nor any app in it
makes a network request. For that reason the suite has no updater either: a new
version is a new installer.

![The suite icon](../design/icons/suite/icon-512.png)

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

## Known limits

- **Unsigned.** The installers carry no certificate (the Mac build is signed
  "ad hoc"). On a Mac, the first time you open the suite, right-click it and
  choose Open (or allow it under System Settings, Privacy & Security). On
  Windows, SmartScreen shows a warning: choose More info, then Run anyway.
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
| `registry.cjs` | The list of apps and which app a file type belongs to. |
| `home/` | The home window. It may load only its own files and reach nothing else. |
| `scripts/assemble.mjs` | Copies each app (the `files` of its `package.json`) into `apps/<id>`, writes `apps/apps.json`, gathers the icons, and writes the Windows installer's list of Start menu shortcuts. The apps of the suite are its `APP_IDS`. |
| `builder.config.cjs` | The installer recipe. File types come from `apps/apps.json`. |
| `scripts/test-apps.mjs` | Runs every app's own desktop tests against the suite's program. |
| `scripts/check-install.ps1` | Windows: installs the suite, checks the shortcuts, icons and file types, and removes it again. |

The folders `apps/`, `icons/` and `home/vendor/` are made by `assemble.mjs` and
are not kept in the repository.

### Adding an app

Add its folder name to `APP_IDS` in `scripts/assemble.mjs` and its packaged-app
tests to `PACKED_TESTS` in `scripts/test-apps.mjs`. Its name, version, file
types and icon are read from the app. `assemble.mjs` stops if two apps claim
one file type.

## Build and test

Every app must be installed first (`npm ci` in each app folder), because the
suite is put together from them.

```sh
npm ci
npm run assemble     # put the apps together under apps/
npm start            # the home window, from source

npm run dist:mac     # Mac: .dmg files for Apple silicon and Intel, in dist/
npm run dist:win     # Windows: the Setup program, in dist/
npm run dist:linux   # Linux: an unpacked program in dist/, for testing only
```

The `dist` scripts first build the file reader of InSys Projects for the
systems the installer is for (see `../projects/reader/README.md`).

```sh
npm test                                         # the suite's own tests, from source
INSYS_SUITE_EXE=<the suite's program> npm test   # the same against a packed build
node scripts/test-apps.mjs --exe <the suite's program>   # every app's desktop tests inside the suite
```

The tests need Playwright (`npm install --no-save playwright@1.63.0`), and on
Linux a display (`xvfb-run -a`). The suite's tests check that the home window
lists every app, that each app starts in the suite under its own name, version
and settings folder, that a document goes to its app, and that the home window
asks the internet for nothing (read from the engine's own network log).

`.github/workflows/insys-suite.yml` does all of this on Linux, Mac and Windows
and keeps the installers as the run's artifacts. On Windows it also installs
the suite, checks what was installed, runs the suite's tests against it, and
uninstalls it.
