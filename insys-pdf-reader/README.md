# InSys Pdf Reader

A PDF reader and editor that runs entirely on your own computer, for macOS and
Windows. Part of the InSys suite of apps.

Nothing you open is uploaded anywhere: the app has no network features, and the
page that displays your documents is blocked from making network requests.

## What it does

**Read**
- Fast page rendering with zoom, fit-width and fit-page, full screen, light and dark appearance
- Page thumbnails, bookmarks and a comments list in the sidebar
- Find in document (match case, whole words), selectable and copyable text, clickable links
- Opens password-protected files (RC4 and AES, 40 to 256 bit)

**Comment and mark up**
- Highlight, underline and strike through text
- Sticky notes, free-hand drawing, rectangles, ellipses, lines and arrows
- A comment on any markup; colours, line widths and opacity
- Comments are saved as standard PDF annotations, so other PDF apps show them and this app can edit them again later

**Edit**
- Add text boxes (sans, serif and monospaced fonts with bold and italic; scripts the standard PDF fonts cannot show, such as Chinese or Arabic, are placed as an image of the text)
- Add images, stamps (Approved, Draft, Confidential … or your own text)
- White-out to cover content, and true redaction that removes content for good
- Fill in PDF forms; flatten forms and comments into the page

**Organise pages**
- Rotate, delete, duplicate and reorder (drag thumbnails), crop
- Insert blank pages, pages from other PDFs, or images as pages
- Combine several PDFs (one bookmark per source file), extract pages, split a document
- Create a PDF from images; add, rename and delete bookmarks

**Sign**
- Draw, type or import a picture of your signature and place it anywhere; saved signatures are kept for next time
- Digital signatures with a digital ID (`.p12` / `.pfx`): visible or invisible, with reason and location
- Create a self-signed digital ID inside the app
- Check the digital signatures of a document (has the signed content been altered?)

**Protect and clean up**
- Password to open (AES-256) and usage restrictions (printing, copying, changing …)
- Remove hidden information: metadata, attachments, scripts, thumbnails, private application data
- Edit document properties (title, author, subject, keywords)

**Compress**
- Four levels from lossless repacking to strong image downsampling, with a before/after size preview you confirm before anything changes

**Output**
- Print, export pages as PNG or JPEG, export text
- Watermarks (text or image), headers, footers, page numbers and Bates numbering

Unlimited undo and redo for everything, including page operations.

## Run it

You need [Node.js](https://nodejs.org/) 22.12 or newer (the current LTS is fine).

```bash
npm install
```

```bash
npm start
```

That builds the app and opens the desktop window. You can also pass a file:
`npm run app -- path/to/file.pdf` (after one `npm run build`).

## Build an installer

Build on the system you are building for: the Mac app on a Mac, the Windows
installer on Windows.

macOS (produces a `.dmg` and a `.zip` in `release/`, for Apple Silicon and Intel):

```bash
npm run dist:mac
```

Windows (produces an installer and a portable `.exe` in `release/`):

```bash
npm run dist:win
```

The installed app registers itself for `.pdf` files, so "Open with ▸ InSys Pdf
Reader" works. Which app opens PDFs by default stays your choice: *Settings ▸
Apps ▸ Default apps* on Windows, *Get Info ▸ Open with ▸ Change All* on macOS.

### Unsigned builds

The builds are not signed with a paid developer certificate, so the operating
system warns the first time:

- **macOS**: right-click the app and choose *Open*, then *Open* again. (The app is
  ad-hoc signed, which is what Apple Silicon needs to run it at all.)
- **Windows**: on the SmartScreen prompt choose *More info ▸ Run anyway*.

If you have certificates, set them up as described in the
[electron-builder code signing guide](https://www.electron.build/code-signing)
and change `build.mac.identity` in `package.json`.

## Use it in a browser instead

The same app also runs as a plain web page, with downloads in place of native
file dialogs:

```bash
npm run web
```

## Keyboard

| | Windows | macOS |
|---|---|---|
| Open, save, save as | Ctrl+O, Ctrl+S, Ctrl+Shift+S | ⌘O, ⌘S, ⇧⌘S |
| Print, find | Ctrl+P, Ctrl+F (F3 next) | ⌘P, ⌘F (⌘G next) |
| Undo, redo | Ctrl+Z, Ctrl+Y | ⌘Z, ⇧⌘Z |
| Zoom in, out; fit page, actual size, fit width | Ctrl + / − ; Ctrl+0, 1, 2 | ⌘ + / − ; ⌘0, 1, 2 |
| Rotate page | Ctrl+] and Ctrl+[ | ⌘] and ⌘[ |
| Tools | V select · H hand · U highlight · K strike through · N note · D draw · R rectangle · O ellipse · L line · A arrow · T text · I image · S signature · E white-out · X redact | same |
| Selected object | arrow keys move (Shift: faster), Delete removes, Ctrl+C / Ctrl+V copy and paste | same with ⌘ |

The full list is under *Help ▸ Keyboard shortcuts*.

## Things to know

These are deliberate limits, stated plainly so nothing surprises you:

- **Existing text and images in a PDF cannot be edited in place.** You can cover
  them (white-out), remove them (redact) and add new text and images on top.
- **Added text, images, stamps and white-out become part of the page when you save.**
  Until you close the document they stay movable; after reopening the saved file
  they no longer are. Comments and markup stay editable.
- **White-out only hides.** The content underneath is still in the file. To remove
  content, use *Redact* and apply the redactions.
- **Redaction turns each affected page into an image**, so nothing recoverable is
  left behind. Text on those pages can no longer be selected or searched, and
  form fields and comments on them become part of the image.
- **A redaction mark removes nothing until you apply it.** Marks you have not
  applied are saved with the document (as standard redaction annotations), so
  you can continue later. The app asks before saving, printing, exporting or
  extracting while marks are pending, because the marked content is still there.
- **No text recognition (OCR).** Scanned documents stay images.
- **Digital signature checks cover integrity only**: whether the signed content
  was changed after signing. The app does not judge whether the signer's
  certificate is trustworthy, expired or revoked.
- **Digital IDs must use RSA keys.** Signing a password-protected document is not
  supported; remove the protection first.
- **Usage restrictions set by someone else** (a file that opens without a password
  but forbids, say, printing) are not carried over into copies you save, unless
  you set them again under *Tools ▸ Protect*.
- **Documents with two passwords** (one to open, one for permissions) keep their
  protection when you save. If you opened one with the open password, the
  permissions password is not known to the app; the saved copy keeps the same
  restrictions under a new random permissions password. If you opened an
  AES-256 file with the permissions password, the open password cannot be read
  from the file; the app tells you, and the saved copy opens with the password
  you entered. In both cases *Tools ▸ Protect* lets you set passwords yourself.
- **A forgotten password cannot be recovered.**
- Scripts inside PDFs are never run. Form calculations that rely on them do not
  update.
- Changing a digitally signed document and saving it invalidates the signature;
  the app warns before doing so. Saving an unchanged signed document, or adding
  another signature to it, keeps existing signatures valid.

## Tests

The engine and the app are tested against independent tools (qpdf, poppler,
OpenSSL) rather than against themselves.

```bash
npm test
```

runs the engine tests. They need Python 3 with `pikepdf`, `reportlab` and
`Pillow`, plus `pdftotext`, `pdfinfo`, `pdfimages`, `pdftoppm`, `pdfsig`
(poppler-utils) and `openssl` on the path.

```bash
npm run test:e2e
```

drives the real interface in a browser and the real desktop app, saving files
and checking them with the same tools. It additionally needs
[Playwright](https://playwright.dev/) (`npm install --no-save playwright`, then
`npx playwright install chromium`). On Linux without a screen, run it under
`xvfb-run -a`.

## For developers

```
electron/      desktop shell: main process, safe file writing, the preload bridge
src/pdf/       PDF engine, independent of browser and Electron (bytes in, bytes out)
src/model.js   the editable objects (comments, text, images, …)
src/app/       interface: viewer, tools, dialogs, commands, sidebar
src/main.js    start-up
tests/unit/    engine tests            tests/e2e/   interface and desktop tests
build/         application icons (regenerate with `npm run icons`)
```

- `npm run dev` serves the interface with live reload at http://127.0.0.1:5173.
- The page runs sandboxed without Node access. It reaches the file system only
  through the functions in `electron/preload.cjs`, and the main process only
  writes to files the user picked, opened or dropped in that window.
- Saving (`electron/files.cjs`) overwrites the existing file in place, so links,
  permissions, tags and the creation date stay as they were. To survive a crash
  or power cut during that moment, the complete new content is first written to
  `~name.pdf.tmp` next to the file and removed afterwards. If such a copy is
  found when the document is opened again, the app offers to restore it.
- Suite conventions: application id `com.insys.pdfreader`, CSS classes prefixed
  `ix-`, colours and spacing defined as CSS variables at the top of
  `src/styles.css` (`--accent` and friends) with light and dark sets.

Built with [PDF.js](https://mozilla.github.io/pdf.js/),
[pdf-lib](https://github.com/cantoo-scribe/pdf-lib) and
[node-forge](https://github.com/digitalbazaar/forge).
