# InSys Slides

Version 1.0.0, "Build and present". A presentation app for Mac and Windows,
part of the InSys suite: build a deck of slides and present it, with PowerPoint
files (.pptx) in and out. It runs entirely on your own computer: a presentation
is one file, nothing is uploaded, and the app makes no network requests.

![The Slides icon](../design/icons/slides/icon-512.png)

This is the first of six planned releases. Charts and diagrams you can edit,
animations, video and sound that play, comments and other file formats come in
later ones (see "What 1.0 does not do" below).

## What it does

**Slides.** A list of small slides at the left: add, duplicate, delete, hide,
drag into another order, copy and paste, also from one presentation into
another, where the slides take the look of the presentation they arrive in.
*All slides* shows the whole deck as a grid, *Outline* shows the titles and can
change them. Speaker notes sit under the slide and stay closed until you ask
for them. Slides are 16:9 unless you choose 4:3, A4, Letter or a size of your
own. Zoom from 10% to 400% or fit the window. Several presentations are open
as tabs; a tab can be dragged out to a window of its own and back.

**Text.** Text boxes and the placeholders of the layout; bullets and numbers
nine levels deep; columns; 18 font families that travel with the app (among
them look-alikes for Arial, Times New Roman, Calibri and Cambria) plus the
fonts on the computer; size, bold, italic, underline, strikethrough,
superscript and subscript, colour, highlight, letter spacing, line and
paragraph spacing, alignment. Text that does not fit shrinks as it does in
PowerPoint, or the box grows with it. Find and replace. Spelling is checked
with word lists inside the app (English, American or British).

**Shapes.** All 187 shapes of the PowerPoint file format, with their yellow
handles (the roundness of a corner, the head of an arrow). Lines, arrows and
connectors that stay on the shapes they join. Fill with a colour, a gradient,
a picture or a pattern; outline with width, dashes and arrowheads; shadow,
glow, soft edges, reflection, transparency. Order, align, space evenly, group,
rotate, flip, copy the look of one item to another, exact position and size.
While you drag, lines show where an item lines up with another, with a guide
or with the middle of the slide.

**Pictures.** PNG, JPEG, GIF, WebP, SVG and BMP, from a file, the clipboard or
dropped on the slide. Crop, also to a shape; resize, rotate, replace;
brightness and contrast; a description for screen readers; and *Make the
pictures smaller*, which brings a presentation full of photos down to a size
that can be sent.

**Tables.** Rows and columns in and out, cells joined and split, 28 table
styles with header row, total row and bands, borders and colours for the cells
you pick.

**Themes and layouts.** Twelve themes of InSys's own, each in four colour
variants, each with eleven layouts (title, title and content, section header,
two content, comparison, title only, blank, content with caption, picture
with caption, quote, three columns). The master view changes a layout or the
master for every slide that uses it. The theme of any PowerPoint file or
template can be taken into a presentation.

**Presenting.** The show fills the screen, from the first slide or the one on
screen, or plays in the window. With a second screen the audience gets that
screen and you get the presenter view: this slide, the next one, your notes, a
clock and a timer. With one screen the audience's picture is a window of its
own, to drag to a projector or share in a call. Laser pointer, pen and
highlighter, black or white screen, jump to a slide by its number, zoom into a
part of the slide. The keys are PowerPoint's. Hidden slides are skipped, links
lead to other slides, files and web addresses (a web address opens in your
browser, never inside the app). Eight transitions (Cut, Fade, Push, Wipe,
Split, Cover, Uncover, Zoom) with speed and direction, and slides that move on
by themselves after a time.

**Out of the app.** A PDF of the slides (one page a slide, at the slide's own
size, with text that can be searched), of notes pages, or of handouts with 2,
3, 4, 6 or 9 slides a page, for all slides or a range such as `2-5, 8`. Every
slide as a PNG or JPEG. Printing.

**Safety nets.** Undo and redo without a limit. A copy of every presentation
with unsaved changes is kept a few seconds after you stop working; after a
crash it is brought back as unsaved. Closing with unsaved changes asks first.
Recent files. Light and dark, or following the computer.

## PowerPoint files

.pptx is the app's own format: there is no InSys-only kind of file. Templates
(.potx) and shows (.ppsx) open and save too; a show named at the start goes
straight into the show.

The rule is: **what Slides does not touch is not lost.** A slide you did not
change is written back byte for byte. On a slide you did change, every piece
the app does not understand is put back as it was. When a file holds such
things, a notice under the top bar says which, and its x puts it away.

| In the file | In Slides 1.0 |
| --- | --- |
| Charts | Drawn, can be moved and resized, data cannot be changed; kept |
| Diagrams (SmartArt) | Drawn from the drawing PowerPoint stores of them; kept |
| Animations | Not played; kept |
| Transitions other than the eight | Play as a fade; kept |
| Video and sound | The cover picture is shown; the film or sound is kept |
| Comments | Not shown; kept |
| Equations, 3D models, ink, embedded files | Drawn from their stored picture; kept |
| EMF and WMF pictures | Shown as a labelled box; kept |
| Macros | Never run; kept when the file is saved as .pptm |
| A file with a password | Refused, in plain words |

## Keys

Help, *Keyboard shortcuts* lists them all. The main ones (Ctrl is ⌘ on a Mac):

| | |
| --- | --- |
| New slide | Ctrl+M |
| Duplicate | Ctrl+D |
| Group, ungroup | Ctrl+G, Ctrl+Shift+G |
| Copy while dragging | Ctrl+drag (⌥ on a Mac) |
| Place freely, without lining up | Alt+drag (⌘ on a Mac) |
| Find and replace | Ctrl+F |
| Show from the first slide, from this slide | F5, Shift+F5 |
| Presenter view | Alt+F5 |
| In the show: next, previous | Space or →, Backspace or ← |
| In the show: go to a slide | its number, then Enter |
| In the show: black, white | B, W |
| End the show | Escape |

## The window

Slides follows the suite's design system (`../design`): tools in one column at
the left of the slide, never a ribbon across the top; the options for the tool
or the selection float at the foot of the slide; every bar stays one row and
moves what does not fit behind *More*; notices have an x; pointing at a
control changes colours only. The app's colour is Golden Saffron
(`#f2bd2c` / `#c98a06`).

## Run it

```
npm install
npm start          # the desktop app
npm run serve      # the same window in a browser, for development
```

`npm install` copies the fonts, the word lists, the suite's shared files and
the bundled libraries into `app/vendor` (`scripts/vendor.mjs`).

## Tests

```
pip install -r tests/requirements.txt
xvfb-run -a npm test       # everything (on a Mac or Windows: npm test)
npm run test:core          # the engine only, no window
```

- `tests/core-*.test.mjs`: the engine in Node. Files are checked three ways:
  read back by Slides, checked against the file format's own schemas
  (`tests/validate.py`, `tests/xsd`), and opened by python-pptx, a program that
  shares no code with this app. `tests/make_fixtures.py` makes the PowerPoint
  files the tests open, with python-pptx.
- `tests/ui-*.test.mjs`: the window in a browser, worked with the mouse and
  the keyboard as a person does.
- `tests/desktop.test.mjs`: the real desktop app: files on disk, the menu,
  PDF export, the show's windows, a crash and the copy brought back, and a
  read of the app's own record of its network activity, which must hold no
  web address. `INSYS_APP_EXE` points it at a packaged build.

`.github/workflows/insys-slides.yml` runs all of it on Linux, and the engine
and desktop tests on a Mac and on Windows, from source and against the
packaged app, and keeps the installers (`InSys-Slides-Mac`,
`InSys-Slides-Windows`) for 30 days. The installers are not signed.

## How it is built

Electron 45, plain ES modules, no framework.

- `app/js/core/`: the presentation as plain data, every edit with undo, the
  reader and writer of PowerPoint files, the shapes' geometry, the themes.
  Runs in Node as well as in the window.
- `app/js/render/`: a slide drawn as SVG. The editor, the slide list, the
  show, the PDF and the pictures all use this one drawing.
- `app/js/`: the window. Text is typed in a ProseMirror editor laid over the
  shape.
- `main.js`, `preload.js`: the desktop side. The page is sandboxed and reaches
  the computer only through a small bridge: it can write only a file chosen in
  a dialog and read only a file chosen, dropped or listed as recent.
- Offline: `app/vendor/suite/offline.cjs` (from `../design/js`) gives the app
  no way to reach a server.

## What 1.0 does not do

- Charts and diagrams cannot be made or changed (planned for 1.1).
- Animations are not played or made; no morph transition (1.2).
- Video and sound do not play; the show cannot be recorded (1.3).
- Comments are not shown; no compare, no password (1.4).
- No .odp, no old .ppt (2.0).
- The outline changes titles only. Several selected items are moved and
  aligned together but not resized together. Marks made with the pen during a
  show are not saved. After undo, nothing is selected.
- EMF and WMF pictures are not drawn.
- Spelling is checked in English only.

## Not yet verified

Checked so far by the tests above and by PowerPoint-independent tools only.
Nobody has yet opened a file saved by Slides in Microsoft PowerPoint itself,
run the show on a real projector or second screen (the tests make up a second
screen), printed on paper, or installed from the dmg or the Setup by hand.

## Licences

InSys Slides: MIT. The shapes' definitions and the test schemas come from the
Office Open XML standard, ECMA-376 (`licenses/ECMA-376.txt`). Fonts: SIL Open
Font Licence or Apache Licence 2.0 (`app/vendor/fonts/licenses`). ProseMirror
and fflate: MIT. Word lists: see `app/vendor/dictionaries/LICENSE`.
