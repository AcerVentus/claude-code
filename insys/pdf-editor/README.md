# InSys PDF Editor

Version 1.4.1. A PDF viewer and editor for Mac and Windows, part of the InSys
suite. It runs entirely on your own computer: files are never uploaded, and the
app makes no network requests.

![The icon family](../design/icons/family.png)

## What it does

**View.** Continuous scrolling, zoom and fit, page thumbnails, bookmarks, text
search, text selection and copy, light and dark themes, printing,
password-protected files, fillable forms.

**Room for the page.** The tools stand in a slim column at the left edge and
name themselves when pointed at; the options for the tool in use float at the
foot of the page and are hidden while you read. Above the document there are
only the tabs and one bar. The tool column is always one column wide: on a
short window its buttons get smaller, and if they still do not fit, the last
ones move under a More tools button. A warning about the document (signed,
locked by its author) shows under the bar and can be dismissed with its x.

**Pointers you can see.** Over the page the app draws its own pointers (the
text bar, the hands, the crosshair, move and resize): dark with a white edge,
so they show on white paper, on dark pages and on pictures alike, whatever
theme the computer is in.

**Tabs.** Every PDF you open gets a tab along the top of the window, so
several files stay open side by side and one click switches between them. Each
tab keeps its own place, zoom, changes and undo history, and shows a dot while
it has changes that are not saved. Drag tabs to reorder them. Drag a tab out of
the window (or right-click it, or use Window, Move Tab to New Window) to give
it a window of its own; drop it on another window, or use Window, Merge All
Windows, to bring them back together. Unsaved changes travel with the tab.

**Comment.** Highlight, underline and strike out text; sticky notes with your
name and the date. Comments are saved as real PDF comments, so other PDF apps
show them, and comments made in other apps show up here and can be edited.

**Edit.** Add text in any of 28 included fonts or any font installed on the
computer (Times New Roman, Arial, Calibri and so on), with a searchable font
list. Add pictures, boxes, ellipses, lines, arrows and freehand drawing. Change
existing text (the old words are covered and your new words are written in
their place). Whiteout. Redaction in any colour that really removes what is
under it. Move, resize, restyle, copy, paste, undo and redo.

**Pages.** Reorder by dragging thumbnails, rotate, insert blank pages, insert
other PDFs or pictures, combine pictures into a PDF. Delete or extract the page
on screen (or the pages picked in the thumbnails), or type a range such as
`2-5, 8` to delete or extract many pages in one go. Split a document into files
of the same number of pages, or at the ranges you give (`1-3, 4-10, 11-`), one
file for each range.

**Sign.** Draw, type or import a signature and place it on the page. Sign with
a certificate (a `.p12` or `.pfx` digital ID) so that others can check the file
has not been changed since; the app can also create a digital ID for you.

**Tools.** Compress (four strengths), set or remove a password (AES-256),
watermark, page numbers, flatten forms, export pages as pictures, export text,
document properties.

## Running it

You need [Node.js](https://nodejs.org) 20 or later.

```
cd insys/pdf-editor
npm install
npm start
```

To build an installer, run this on the kind of computer it is for:

```
npm run dist:mac     # Mac: .dmg files for Apple silicon and Intel, in dist/
npm run dist:win     # Windows: an installer and a portable .exe, in dist/
```

The `InSys PDF Editor` workflow on GitHub does the same on real Mac and Windows
machines whenever this folder changes, and keeps the installers as downloads
on the workflow run.

**The installers are not signed with a paid developer certificate.** On a Mac,
the first time you open the app, right-click it and choose Open (or allow it
under System Settings, Privacy & Security). On Windows, SmartScreen will show
"Windows protected your PC"; choose More info, then Run anyway. Signing the
installers needs an Apple Developer account and a Windows code-signing
certificate.

## How it is built

| Part | Where | What it does |
|---|---|---|
| Desktop shell | `main.js`, `preload.js` | Windows, menus, file dialogs, reading and writing files. The only code that touches the disk. |
| The app | `app/` | Everything you see. Runs sandboxed, with no access to the disk or the network except through the shell. |
| Viewing | [pdf.js](https://mozilla.github.io/pdf.js/) | Draws pages, text selection, search, forms. |
| Writing | [pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (the maintained `@cantoo` fork) | Every change to a file. |
| Signatures | [node-forge](https://github.com/digitalbazaar/forge) | Certificates and the signature itself. |
| Fonts | [fontkit](https://github.com/cantoo-scribe/fontkit) and 28 families from [Google Fonts](https://fonts.google.com) | Puts the letters you used into the PDF. The included fonts are under the SIL Open Font License or Apache 2.0; each licence is copied to `app/vendor/fonts/licenses/`. |
| Look | `../design/` | The InSys suite stylesheet and icons, shared with other InSys apps. |

Safety rules the shell enforces: the page can only write to a file or folder
you picked in a file dialog; files are written to a temporary file first and
then swapped in, so a crash cannot leave half a PDF; the page cannot navigate
away or open windows; requests for camera, microphone and the like are refused.
The app asks the internet for nothing: requests to web addresses are cancelled,
the app is started with no way to look up a server by name, and the spelling
checker is kept from downloading a dictionary. A desktop test reads the app's
own record of its network activity and fails if a web address appears in it.

`npm run serve` runs the same app in a browser at `http://127.0.0.1:8377`,
which is how most of the tests drive it. Opening and saving then go through
the browser's file picker and downloads.

## Tests

```
python3 -m pip install -r tests/requirements.txt
python3 tests/make_fixtures.py        # makes the test PDFs
npm install --no-save playwright && npx playwright install chromium
npm test                              # on Linux without a screen: xvfb-run -a npm test
```

Some tests also use `pdftotext`, `pdftoppm` and `pdfsig` from poppler, and
`openssl`.

The tests drive the app the way a person would (clicking, dragging, typing)
and then check the saved file with other programs rather than with the app
itself: pypdf, pdfium and poppler read the text, pictures, comments,
passwords and signatures back. `tests/desktop.test.mjs` starts the real
desktop app, opens a file, edits it, saves through the menu and checks the
file on disk.

## Known limits in 1.4.1

- **Edits become part of the page.** After saving, added text, shapes and
  pictures cannot be picked up and moved again (comments can). Undo works until
  you close the file.
- **Changing existing text** covers the old text and writes the new text over
  it. The old words are hidden, not removed: use Redact to remove something for
  good. The replacement uses a standard font (sans, serif or mono), not the
  document's own.
- **Fonts.** Text is saved as real, searchable text when the chosen font has
  the letters (most included fonts cover Western and Central European
  languages; Noto Sans, Noto Serif, Arimo, Tinos and Cousine also cover Greek
  and Cyrillic). Arabic, Hebrew, Indic and Thai writing, letters the font does
  not have, colour (emoji) fonts, and fonts whose maker forbids embedding are
  saved as a sharp picture of the text: it looks right but cannot be searched.
  Save says so when that happens. A font with no bold or italic of its own is
  shown and saved in its plain style.
- **Saving does not depend on a font.** Every font is tried out before it is
  written into the file. One that cannot be cut down to the letters used goes
  in whole (up to 4 MB); one that cannot go in at all has its text saved as a
  picture. An item that cannot be written is left out and named, and the rest
  of the document is saved.
- **Spelling** is checked as you type on the Mac only, where the system does
  it. On Windows the built-in checker would download its dictionary from the
  internet, so it is off.
- **Times New Roman, Arial and Calibri** belong to the computer, not the app.
  They appear under "On this computer" in the desktop app. Tinos, Arimo and
  Carlito are included look-alikes with the same letter widths, for computers
  that lack the originals.
- **Redaction** turns the whole page into a picture, so its remaining text can
  no longer be selected or searched.
- **Certificate signatures:** RSA digital IDs only. A digital ID you create in
  the app is self-made, so other apps will say the signature is valid but the
  signer is not verified. The app adds signatures and warns when a file already
  has one; it does not check other people's signatures.
- A file cannot be both password-protected and certificate-signed.
- Files that forbid changes (owner restrictions) open read-only.
- Compression shrinks pictures. Files that are mostly text will not get much
  smaller, and a few unusual picture formats are left as they are.
- No OCR: scanned pages stay pictures.
- Page thumbnails show the page as last saved, without edits not yet saved.
