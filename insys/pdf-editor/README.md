# InSys PDF Editor

Version 1.6.1. A PDF viewer and editor for Mac and Windows, part of the InSys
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

**Edits stay editable.** Text, shapes, pictures, whiteout and signatures you
add can be selected, moved, retyped, restyled and deleted again after the file
has been saved, closed and reopened, on this computer or on any other with
InSys PDF Editor. Other PDF software shows and prints them as ordinary page
content. Only redaction is final. When you want the rest to be final as well,
Tools, Make edits permanent turns them into ordinary page content for good.
See "How edits stay editable" below.

**Pages.** Reorder by dragging thumbnails, rotate, insert blank pages, insert
other PDFs or pictures, combine pictures into a PDF. Delete or extract the page
on screen (or the pages picked in the thumbnails), or type a range such as
`2-5, 8` to delete or extract many pages in one go. Split a document into files
of the same number of pages, or at the ranges you give (`1-3, 4-10, 11-`), one
file for each range.

**Sign.** Draw, type or import a signature and place it on the page. Sign with
a certificate (a `.p12` or `.pfx` digital ID) so that others can check the file
has not been changed since; the app can also create a digital ID for you.

**Tools.** Compress (four levels or your own settings, with the expected size
shown before you decide), set or remove a password (AES-256),
watermark, page numbers, flatten forms, make edits permanent, export pages as
pictures, export text, document properties.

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
A link in a PDF never opens by itself (since 1.6.1): a click shows the address
the link really leads to, which can differ from the words on the page, and
hands it to your web browser or mail program only when you choose Open. Only
web and mail addresses can leave the app, and a web address that hides its real
site behind a name and password in front of it is refused.
The app asks the internet for nothing: requests to web addresses are cancelled,
the app is started with no way to look up a server by name, and the spelling
checker is kept from downloading a dictionary. A desktop test reads the app's
own record of its network activity and fails if a web address appears in it.

## How edits stay editable

The model is the one Nitro PDF describes for its own editor: what you add sits
on a layer above the page's own content, both are saved "in the same file as
separate objects", items on the layer "can be edited, moved or deleted" without
touching what is under them, and flattening is the step that moves them into
the page for good
([Nitro: annotation layer and content layer](https://gonitro.com/user-guide/pro/article/annotation-layer-and-content-layer),
[Nitro: flattening text](https://cs.gonitro.com/quicklinks/flattening-text)).
The code here is our own (`app/js/layer.js`, `app/js/reopen.js`).

What Save writes for each page that has added items:

- every item as a small drawing of its own (a Form XObject);
- one last content stream that only places those drawings, so any PDF viewer
  shows, prints and searches them as part of the page;
- under the page's `/PieceInfo` entry, which the PDF standard reserves for an
  application's own data, the list of items and references to their drawings
  and pictures.

What Open does: if a page's layer is exactly as it was written, the placing
stream is taken off the page and the items come back as objects. If another
program has rewritten the page so that this can no longer be checked, the
edits simply stay part of the page; nothing is ever shown twice.

Rules that follow from this:

- **Untouched means unchanged.** An item you did not change keeps the drawing
  it already has in the file, byte for byte. So text in a font that the second
  computer does not have still looks the same in the file; on screen it is
  shown in a similar font, and a notice says which fonts are missing.
- **Deleted means gone.** The drawing of an item you delete or change, a
  picture you take off the page and a font no text needs any more are removed
  from the file, not just hidden. The file does not grow from save to save.
- **Redaction is final.** A redacted page is turned into a picture. The
  redaction and everything that touches it become part of that picture, and
  nothing about them is stored. Items elsewhere on that page stay editable.
- **Comments** are real PDF comments, as before, and stay editable too.
- Items travel with their page when pages are moved, extracted, split off or
  inserted into another document.

`npm run serve` runs the same app in a browser at `http://127.0.0.1:8377`,
which is how most of the tests drive it. Opening and saving then go through
the browser's file picker and downloads.

## How Compress works

Tools > Compress offers four levels (Light, Balanced, Strong, Maximum) and the
settings behind them, which can be set by hand:

- **Picture quality**, 10 to 95 percent, in steps of one.
- **Picture resolution** in dots per inch, from 600 down to 50, or "keep every
  picture at its size". The app reads each page's drawing instructions
  (`app/js/placement.js`) to learn how large every picture is shown, and keeps
  as many pixels as that size needs at the chosen resolution. A picture shown
  one inch wide at 150 dots per inch keeps 150 pixels across; the same picture
  filling the page keeps about 1240. Used in several places, the largest
  counts. Where the size cannot be read with certainty (a picture used only by
  a pattern or an annotation, or instructions the reader does not trust), the
  picture is taken to fill a whole page, which never asks for too few pixels.
- **Turn colour pictures grey.**
- **Turn every page into a picture** (what Maximum does), at the chosen
  resolution and quality.

Light is 82 percent at 220 dots per inch, Balanced 62 percent at 150, Strong
42 percent at 96, Maximum pages as pictures at 50 percent and 110.

**Expected size.** As soon as the dialog opens, and again after every change,
the app does the compression itself in the background and shows the size the
saved file will have, with what you added and any password included. While it
works, it shows a running guess ("about 3.2 MB") from the pictures done so
far. The number shown at the end is not an estimate: it is the size of the
document that Compress then hands you, so pressing Compress is instant. Sizes
already worked out are remembered while the dialog is open. Nothing is
changed until Compress is pressed, and Undo takes it back.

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
file on disk; it also closes the app and starts it again with a brand new
profile, twice, to go on editing what the first session saved.
`tests/reopen.test.mjs` does the same for every kind of item in fresh copies
of the app: ten rounds of open, change and save, page operations, passwords,
redaction, a computer without the font, and files another program rewrote.
`tests/compress.test.mjs` checks that the expected size shown in the Compress
dialog is the size of the file that is then saved (plain, with added items,
with a password, as page pictures), that every setting moves it the right way,
and, with pypdf, that pictures keep the pixels their size on the page calls
for.

## Known limits in 1.6

- **Files saved by version 1.4.1 or earlier** have their edits as part of the
  page; those cannot be picked up again. Everything saved from 1.5 on can.
- **Another PDF program** that rewrites a page (an optimiser, "print to PDF",
  some editors) can leave the edits on it as ordinary page content. They still
  look the same; they are just no longer offered for editing.
- **Whiteout and "change existing text" cover, they do not remove.** As the
  cover stays an editable item, anyone with this app can move it aside. Use
  Redact to remove something for good, or Make edits permanent to fix the
  cover in place (the words under it are then still in the file).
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
- **Redaction** turns the whole page into a picture, so the page's own
  remaining text can no longer be selected or searched. Text and shapes you
  added that do not touch a redaction stay real and editable.
- **Certificate signatures:** RSA digital IDs only. A digital ID you create in
  the app is self-made, so other apps will say the signature is valid but the
  signer is not verified. The app adds signatures and warns when a file already
  has one; it does not check other people's signatures.
- A file cannot be both password-protected and certificate-signed.
- Files that forbid changes (owner restrictions) open read-only.
- Compression shrinks pictures. Files that are mostly text will not get much
  smaller, and a few unusual picture formats are left as they are (CMYK
  pictures, 1-bit and 16-bit pictures, JPEG 2000).
- Compress does not shrink a picture you added since the file was last opened;
  the expected size shows that honestly. Save, open the file again, then
  compress.
- A picture that Compress made smaller stays that size if it is enlarged on
  the page later.
- No OCR: scanned pages stay pictures.
- A file whose password was removed with version 1.4.1 or earlier still holds
  a leftover record of that protection. Opening and saving it once with 1.5
  clears it out.
