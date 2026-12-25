# InSys Writer

Version 1.1.2. A word processor for Mac and Windows, part of the InSys suite:
letters, reports and long documents on real pages, with Word files (.docx) in
and out. It runs entirely on your own computer: a document is one file, nothing
is uploaded, and the app makes no network requests.

![The Writer icon](../design/icons/writer/icon-512.png)

## New in 1.1.2

Found by the security check of the whole suite before the consolidated
installers.

- **A link asks before it leaves the app.** A file from someone else can carry
  a link whose words say one address while it leads to another. A click on a
  link now shows the address it really leads to and opens it in your web
  browser or mail program only when you choose Open. Nothing but web and mail
  addresses (and telephone numbers) can leave the app at all, and a web address that hides its real
  site behind a name and password in front of it is refused.

## New in 1.1.1

Found by the check of the whole suite before the installers.

- **The app really does ask the internet for nothing.** On Windows and Linux
  the engine under the app fetched its spelling word list from a Google
  server each time the app started. Now the word lists are inside the app
  (English, with American or British spelling),
  the app is given no way to reach a server, and the desktop test reads the
  app's own record of its network activity and fails if a web address appears
  in it. On a Mac the system checks spelling, as before.
- **Spelling follows the language of the document, in English.** A document
  in English (United Kingdom), (India) or (Australia) is checked with British
  spelling, one in English (United States) with American. A document in any
  other language is not underlined: its word list is not in the app. Before,
  that word list was fetched from the internet.

## New in 1.1

Fixes first made in InSys PDF Editor, brought to Writer.

- **A PDF of a range of pages.** File, Export, *PDF of a range of pages…* takes
  pages such as `2-5, 8` and saves a PDF of those pages only. Ranges may be
  typed loosely (`2 - 5`, `2 to 5`, `7-` for "7 to the last page"). Pages are
  counted from the first page of the document. The document is not changed.
- **The top bar stays one row with nothing cut off.** On the smallest window
  the buttons at the right (Print, PDF) were cut off. Now the app's name goes
  and the tabs stand closer on a narrow window, and when a tab for a table, a
  picture or headers still needs the room, the buttons at the right move under
  a **More** button (⋯) at the end of the bar.
- **No dark line under the menu bar on Windows.** The window behind the page
  now has the colour of the row of tabs in the theme in use, and the window
  follows the theme chosen in the app.

## What it does

**Pages as they will print.** The document is shown as sheets of paper with
their margins, headers, footers and page numbers, and the PDF and the printout
have the same pages as the screen. There is also a web layout without pages, a
focus mode that hides everything but the text, and zoom from 25% to 400%.

**Text.** 18 font families that travel with the app (among them look-alikes for
Arial, Times New Roman, Calibri and Cambria) plus the fonts on the computer;
size, bold, italic, underline styles, strikethrough, superscript and subscript,
small capitals, colour, highlight, change of case, a format painter and
"clear formatting".

**Paragraphs.** Alignment, indents, first-line and hanging indents, spacing
before and after, line spacing, tab stops with leaders, borders and shading,
"keep with next", "keep lines together" and "start on a new page".

**Styles and themes.** Title, Subtitle, six heading levels, Quote, Caption and
the rest; change a style and every paragraph that uses it follows; make new
styles; switch the whole document to another theme of fonts and colours.

**Lists.** Bullets, numbers and check lists, nine levels deep, several number
formats, "start again at 1". Typing `- ` or `1. ` starts a list.

**Tables.** Insert from a grid, add and delete rows and columns, join and split
cells, drag column borders, table styles, a heading row, cell colours and
alignment.

**Pictures.** From a file, the clipboard or by dropping them on the page;
resize with the corner handles, wrap text on the left or right, outline,
description for screen readers, captions that number themselves.

**Page layout.** Paper sizes (A4, Letter, Legal, A3, A5 and others, or your
own), portrait and landscape, margins, one to six columns, page and column
breaks, sections with their own paper, margins, columns and page numbering,
headers and footers (also a different first page, and different odd and even
pages), page numbers in several formats, a watermark, a page colour and a
border round the page.

**References.** A contents list made from the headings that keeps itself up to
date, footnotes and endnotes, bookmarks, links to web pages and to places in
the document, captions for figures and tables.

**Review.** Tracked changes with the author and time of each one, shown marked,
"as it will be" or "as it was", accepted or rejected one by one or all at once;
comments with replies and "resolved"; find and replace with match case, whole
words and patterns; spelling as you type, in English with American or British
spelling to suit the language of the document (the desktop app); word count; read aloud; a lock against accidental changes.

**Files.** Opens and saves Word documents (.docx) and templates (.dotx). Also
opens Markdown, web pages and plain text, and exports PDF, a web page, Markdown
and plain text. Several documents sit in tabs. Six templates to start from:
blank, letter, résumé, report, meeting notes and essay. The desktop app keeps a
copy of unsaved work every few seconds and brings it back after a crash.

**Window.** The InSys family look in Harbour blue, light and dark; a tool strip
with Home, Insert, Layout, References, Review and View tabs (and Table, Picture
and Header tabs that appear when they apply); a side panel with the headings,
the comments and the changes; a full menu bar and the usual keys (press
`Ctrl+/`, on a Mac `Cmd+/`, for the list).

## Run it

```
npm install
npm start
```

`npm install` also copies the libraries and fonts the app ships with into
`app/vendor` (see `scripts/vendor.mjs`). `npm run serve` serves the same window
to a browser, which is what the tests drive; there, saving downloads the file.

Installers: `npm run dist:mac` and `npm run dist:win` (each on its own system).
The workflow `.github/workflows/insys-writer.yml` builds both on pull requests
and attaches them to the run as `InSys-Writer-Mac` and `InSys-Writer-Windows`.
The installers are not signed with a certificate (the Mac app is signed "ad
hoc"), so the system asks for confirmation the first time the app is opened.

## How it is built

- `main.js`, `preload.js`: the desktop shell (Electron). The page is sandboxed
  and can only write files the user chose in a dialog.
- `app/js/core/`: the document engine, which needs no window and runs in Node:
  the document model and styles, list numbering, fields, the Word reader and
  writer, Markdown.
- `app/js/editor/`: the editor (on ProseMirror): the schema, the commands, page
  layout, tracked changes, the small editors for headers, footers and notes.
- `app/js/`: the window: tool strip, side panel, dialogs, document tabs, files.
- `app/doc.css` is how a document looks (screen and print); `app/styles.css` is
  the window. The shared look comes from `../design/suite.css`.

A document is plain data (JSON); the whole of it, with styles, numbering,
comments and settings, is what the Word writer turns into a .docx.

`prosemirror-view` is pinned to 1.42.9 on purpose: 1.43 and later changed how
the mouse is handled, and this app was tested against the earlier line.

## Tests

```
xvfb-run -a npm test        # on Linux; plain "npm test" on Mac and Windows
```

91 tests, about a minute. They need Playwright with Chromium and Python with
`tests/requirements.txt`; poppler (`pdftotext`, `pdfinfo`) and LibreOffice add
checks and are skipped when missing. Set `INSYS_OOXML_SCHEMAS` to a folder with
the Office Open XML schemas (`wml.xsd`) to check every saved file against them.

- `tests/core-*.test.mjs`: the engine in Node: what is written reads back the
  same; files are checked by python-docx, the schemas and LibreOffice; a file
  written by python-docx is read.
- `tests/ui-*.test.mjs`: the real window in a browser: editing, review, page
  layout (including that the PDF has the same pages as the screen) and files.
- `tests/desktop.test.mjs`: the real desktop app: files on disk, the menu, the
  close question, PDF export, crash recovery. `INSYS_APP_EXE` points it at a
  packaged build; `INSYS_WRITER_DATA` moves the app's settings to another folder.

## Known limits

- Footnotes are listed together at the end of the document's text, not at the
  foot of each page. They are saved as real footnotes, so Word puts them at the
  foot of the page.
- A "continuous" section break starts a new page.
- In a section with several columns, a page break moves on to the next column.
- A table's heading row is not repeated when the table runs on to another page.
- Changes to the structure of a table (rows and columns added or removed) are
  not tracked; changes to the text in it are.
- In the "as it will be" view, a paragraph break that was deleted still shows
  as a break until the change is accepted.
- No text boxes, drawn shapes, charts, equations or mail merge. In a Word file
  that has them, the text of text boxes and equations comes in as ordinary
  text, charts and shapes are left out, and a note says so when the file opens.
  Saving that file from Writer does not put them back.
- No ruler across the top; indents and tab stops are set in dialogs.
- Printing on paper uses the printer's own paper size and has not been tried on
  a printer; the PDF follows the document's page sizes.
- Old Word files (.doc) are not opened.
- One window; documents are tabs in it.
- Not yet tried by anyone: installing by hand from the installers, and opening
  saved files in Microsoft Word itself (python-docx, the Office schemas and
  LibreOffice were used).
