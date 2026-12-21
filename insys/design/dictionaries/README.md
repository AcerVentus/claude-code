# Spelling dictionaries

The word lists the InSys apps check spelling with on Windows and Linux. (On a
Mac the system checks spelling itself, with the languages chosen in System
Settings, and these files are not used.)

| File | Language |
| --- | --- |
| `en-US-10-2.bdic` | English (United States) |
| `en-GB-10-2.bdic` | English (United Kingdom) |

Why they are here: the engine under the apps (Electron) would otherwise fetch
these files from a Google server the first time an app starts, and the InSys
apps make no network requests. Each app copies them into `app/vendor/dictionaries`
when it is installed for development (`scripts/vendor.mjs`), so they are inside
the installed app, and `../js/offline.cjs` puts them where the engine looks
before the app starts.

Where they come from: `hunspell_dictionaries.zip`, published with every
Electron release at https://github.com/electron/electron/releases. These are
the files of Electron 45.8.2, unchanged (the same files as in 45.6.1).
`LICENSE` is the licence file of that archive and covers them.

SHA-256:

    b0d80e6b6c5491879365e176ecbd98074602a663429bcfcfb0a5a8375c051f13  en-US-10-2.bdic
    e014c23d2215f093205343b9b8805e17c8d8e115d314d93fd5ba51eadf05cff2  en-GB-10-2.bdic

When Electron moves to a new major version: the file names carry a version
(`-10-2`). If the engine starts asking for another one, the files here no
longer match and spelling stops being checked (nothing is downloaded: the
apps cancel the request). Each app's desktop test "spelling is checked with
the dictionary inside the app" then fails. Take the new files from that
release's archive, and update the table, the checksums and `DICTIONARIES` in
`../js/offline.cjs`.

To add a language: add its `.bdic` file here and its entry to `DICTIONARIES`.
Each is about half a megabyte in every app's installer.
