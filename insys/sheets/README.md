# InSys Sheets

Version 1.1.2. A spreadsheet for Mac and Windows, part of the InSys suite. It
opens and saves Excel workbooks (`.xlsx`) and CSV files, and it runs entirely on
your own computer: files are never uploaded, and the app makes no network
requests.

![The icon family](../design/icons/family.png)

## New in 1.1.2

Found by the security check of the whole suite before the consolidated
installers.

- **A link asks before it leaves the app.** A file from someone else can carry
  a link whose words say one address while it leads to another. A click on a
  link now shows the address it really leads to and opens it in your web
  browser or mail program only when you choose Open. Nothing but web and mail
  addresses can leave the app at all, and a web address that hides its real
  site behind a name and password in front of it is refused.
- **The page is told plainly that it has no camera, microphone, location or
  notices.** Asking for one was already refused; now the app also answers no
  when the page merely checks whether it has one.

- **Asking where a cell is before the first frame is drawn no longer fails.**
  The app said it was ready a moment before it had drawn the grid, and in that
  moment the grid could not say where a cell was. Found by a test that asked
  at just that moment on one of GitHub's machines.

## New in 1.1.1

Found by the check of the whole suite before the installers.

- **The app really does ask the internet for nothing.** On Windows and Linux
  the engine under the app fetched its spelling word list from a Google
  server each time the app started. Now the word lists are inside the app
  (English, with American or British spelling to suit the system),
  the app is given no way to reach a server, and the desktop test reads the
  app's own record of its network activity and fails if a web address appears
  in it. On a Mac the system checks spelling, as before.

## New in 1.1

Fixes first made in InSys PDF Editor, brought to Sheets.

- **The tool row is always one row.** It used to wrap onto a second row on a
  window under about 1340 pixels wide and take that height from the cells. Now
  the tools that do not fit move under a **More tools** button (⋯) at the end
  of the row. They are the same tools: they show the state of the cell and
  work as they do in the row.
- **The note about a file can be dismissed with its x.** When a workbook holds
  things the app does not keep, the line above the cells says so. Its x sends
  it away for as long as that workbook is open; it shows again when the file
  is opened again.
- **Delete a range of rows or columns.** Data, *Delete a range of rows…* takes
  row numbers such as `2-5, 8`; *Delete a range of columns…* takes letters such
  as `B-D, F`. Ranges may be typed loosely (`2 - 5`, `2 to 5`, `2:5`, `7-` for
  "7 to the last row in use"). Everything goes in one step, and one Undo brings
  it back. Both are also in the menu of a row or column heading.
- **No dark line under the menu bar on Windows.** The window behind the page
  now has the colour of the app bar in the theme in use, and the window
  follows the theme chosen in the app.

## What it does

**Cells and formulas.** A grid of 1,048,576 rows and 16,384 columns, as in
Excel. 406 functions with the same names and arguments as Excel: maths,
statistics, text, dates, lookups (VLOOKUP, XLOOKUP, INDEX, MATCH), logic (IF,
IFS, SWITCH, LET), finance (PMT, NPV, IRR, XIRR), database functions and
engineering conversions. Dynamic arrays that spill (FILTER, SORT, UNIQUE,
SEQUENCE, TEXTSPLIT and the rest). Named ranges. Formulas across sheets. While
you type a formula the app suggests functions, shows their arguments, lets you
point at cells with the mouse or the arrow keys, and F4 switches between `A1`,
`$A$1`, `A$1` and `$A1`. Undo and redo for everything.

**Formats.** Fonts, sizes, bold, italic, underline, strike through, text and
fill colours, borders, alignment, wrapping, merged cells, format painter.
Number formats use Excel's own codes (`#,##0.00`, `0%`, `yyyy-mm-dd`,
`[Red]-0.0;0.0` and so on), with ready-made currency, percent, date, time,
fraction and scientific formats.

**Pivot tables.** Choose the fields for rows, columns, values and filters.
Sum, count, count of numbers, distinct count, average, largest, smallest,
product, standard deviation and variance; values as a share of the grand
total, of the row or of the column.
Subtotals and grand totals. A pivot table is refreshed when you ask
(Data, Refresh pivot tables), as in Excel.

**Charts.** Column, bar, line, area, pie, doughnut and scatter; stacked
columns and bars; a line on top of columns. Charts follow their cells, show the
values under the mouse, and can be moved, resized, edited and printed. They
are saved as standard Excel charts, and charts in workbooks from other
programs are read.

**Conditional formatting.** Greater than, less than, between, equal, text
contains, duplicates, top and bottom values, above and below average, blanks,
errors, a formula of your own, colour scales and data bars. A rules manager to
edit, reorder and delete.

**Data tools.** Sort by one or several columns. Filter by values, by
condition or by top values. Data validation with drop-down lists, number, date
and text-length limits, custom formulas and your own messages. Find and
replace across the sheet or the workbook. Remove duplicates. Text to columns.
Freeze panes. Hide rows and columns. Fill handle with series (1, 2, 3; Mon,
Tue; Jan, Feb). Paste special (values, formulas, formats, swap rows and
columns). Links to web pages, mail addresses and places in the workbook.

**Sheets and files.** Add, rename, duplicate, move, colour and delete sheets.
Open `.xlsx`, `.xlsm` (without its macros), `.csv` and `.tsv`. Save as `.xlsx`
or `.csv`. Print the sheet or the selection. Light and dark themes. Zoom.

Keyboard shortcuts follow Excel (More, Keyboard shortcuts lists them).

## Running it

You need [Node.js](https://nodejs.org) 20 or later.

```
cd insys/sheets
npm install
npm start
```

To build an installer, run this on the kind of computer it is for:

```
npm run dist:mac     # Mac: .dmg files for Apple silicon and Intel, in dist/
npm run dist:win     # Windows: an installer and a portable .exe, in dist/
```

The `InSys Sheets` workflow on GitHub does the same on real Mac and Windows
machines whenever this folder changes in a pull request, and keeps the
installers as downloads on the workflow run.

**The installers are not signed with a paid developer certificate.** On a Mac,
the first time you open the app, right-click it and choose Open (or allow it
under System Settings, Privacy & Security). On Windows, SmartScreen will show
"Windows protected your PC"; choose More info, then Run anyway. Signing needs
an Apple Developer account and a Windows code-signing certificate.

## How it is built

- `main.js`, `preload.js`: the desktop shell (Electron). The page is sandboxed,
  has no access to Node, and may only write to files you chose in a dialog.
- `app/js/core/`: the workbook itself, with no dependence on the screen: cells
  and recalculation (`model.js`), the formula language (`formula.js`, `eval.js`
  and the `fn-*.js` function libraries), number formats, editing operations
  with undo, pivot tables, conditional formats and validation, charts, and
  reading and writing `.xlsx` and `.csv`.
- `app/js/`: the window: the grid drawn on a canvas (`grid.js`), the cell
  editor, charts drawn as SVG, dialogs and menus.
- `../design/`: the look shared by all InSys apps. Sheets uses the Fern accent.

The only library the app ships with is [fflate](https://github.com/101arrowz/fflate)
(MIT), for the zip container of `.xlsx` files.

## Tests

```
xvfb-run -a npm test        # Linux; on Mac and Windows: npm test
```

The tests need Playwright, Python with the packages in
`tests/requirements.txt`, and (for one extra check) LibreOffice.

- **Formulas:** 788 formulas are calculated here and in LibreOffice, and the
  answers must agree. The few places where Excel and LibreOffice differ are
  listed in `tests/formula-cases.mjs` with the Excel answer.
- **Files:** workbooks written by the app are read back with openpyxl and with
  LibreOffice, and (when `INSYS_OOXML_SCHEMAS` points at the Office Open XML
  schemas) checked against the schemas. Workbooks made by openpyxl and by
  LibreOffice are opened here.
- **The window:** the page is driven with a real mouse and keyboard in
  Chromium: typing, formulas, copy and paste, formats, sheets, sort, filter,
  find, rules, validation, charts, pivot tables, opening, saving, CSV, printing.
- **The desktop app:** `tests/desktop.test.mjs` starts the real app, opens a
  workbook from the command line, uses the native menu, saves to disk, and
  checks the unsaved-changes prompt. Set `INSYS_APP_EXE` to test a packaged
  build.

## Known limits in 1.1

- **Pivot tables are InSys Sheets' own.** A pivot table made here is saved in
  the workbook as its result cells plus its definition, so Excel shows the
  numbers but not a pivot table it can change. Excel's own pivot tables open
  here as plain values; build a new one from the same data.
- **Not kept when a workbook is opened and saved:** macros, comments and
  notes, pictures and shapes, Excel tables (they become plain ranges),
  sparklines, slicers, sheet protection, page setup and print areas, split
  panes, icon-set conditional formats, chart kinds the app does not draw
  (radar, bubble, stock, surface), and chart styling beyond type, data, titles
  and legend. The app lists what it found of these when it opens a file, so
  keep the original if they matter.
- **Function names are English**, and arguments are separated by commas.
- **Formula features not there yet:** the intersection operator (a space
  between two ranges), references to whole Excel tables (`Table1[Column]`),
  references across several sheets (`Sheet1:Sheet3!A1`), LAMBDA, and array
  constants with mixed row lengths. A formula that uses one of them shows
  `#NAME?` or is refused with a message; the original formula text is kept in
  the file.
- **Circular references** show `#CIRC!`; there is no iterative calculation.
- **Dates** use the 1900 system. A file that counts from 1904 is converted
  when it is opened.
- **CSV** files hold the values of one sheet, written in full (dates as
  `yyyy-mm-dd`, numbers with all their digits), not their formats. The app
  asks before saving a sheet with formulas or formatting as CSV.
- **Printing** lays out the sheet or the selection as a table with its charts
  below it, up to 5,000 rows and 100 columns. There is no page-break preview,
  and headers and footers are the system's.
- **Very large sheets:** every formula is recalculated after each change. On
  the machine the tests run on, 100,000 formula cells take about a tenth of a
  second per change; a million would be over a second.
- **Old `.xls` files** are not opened. Save them as `.xlsx` in Excel first.
- No autosave and no file recovery after a crash.
- One person at a time: there is no sharing or co-editing.
