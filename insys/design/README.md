# InSys suite design

One look for every InSys app, so they read as a family the moment you see their
icons side by side or open two of them next to each other.

![The icon family](icons/family.png)

This folder is the source of that look:

| File | What it is |
|---|---|
| `suite.css` | Colours, sizes, the window layout and the common controls. Every app links it. |
| `js/overflow.js` | `keepOneRow`: a row of tools that stays one row, with a "More tools" tray for what does not fit. Apps copy it into `app/vendor/suite`. |
| `js/ranges.js` | Number ranges as people type them (`2-5, 8`): `parseRanges`, `parseGroups`, `formatRanges`. For pages, rows and anything else that is counted. |
| `js/offline.cjs` | For an app's main process: the app is given no way to reach a server, web requests are cancelled, and the spelling checker gets its word lists from inside the app. Every InSys app is offline only. |
| `js/offline-check.mjs` | `checkOffline`: the desktop test that goes with it. Starts the app with the engine's network record on and fails if a web address appears, or if a misspelt word is not known. |
| `dictionaries/` | The spelling word lists (English, American and British) that `offline.cjs` hands to the engine, with their licence and how to update them. |
| `icons/build.mjs` | The icon recipe. One entry per app; run it to produce every icon file. |
| `icons/<app>/` | The finished icons: `icon.svg`, `icon-small.svg`, `icon-windows.svg`, and for shipping apps `icon.png`, `icon.icns` (macOS), `icon.ico` (Windows). |
| `icons/family.png` | The picture above. |
| `overview/shots.mjs` | Takes the window pictures for the overview from the apps as they are now: starts each built app in its browser mode, gives it a small made-up sample and photographs it. Run `npm install` in each app, then `node insys/design/overview/shots.mjs --out <folder of window pictures>`. |
| `overview/build.mjs` | Draws the "suite so far" picture: every app's icon, status, version and window, and the plan for the single suite installer. Statuses and wording live in its `SUITE` list; it stops if an app with code is listed as planned. Run `shots.mjs` first, then `node insys/design/overview/build.mjs --shots <folder of window pictures> --out <folder>`. |

InSys PDF Editor is the first app built on it. Icons whose app is not built yet
(their `status` in `build.mjs` is not `shipping`) are proposals: only their SVG
drawings are written.

## The icon family

Every InSys icon is built from the same four parts.

1. **The tile.** A rounded square (corner radius 22.5% of its side) filled with
   the app's colour, lighter at the top and deeper at the bottom, with a faint
   light edge along the top.
2. **The glyph.** One simple white object that says what the app works on: a
   page, a list, a grid. It is a solid shape, with details cut out in the tile's
   deep colour. No letters, no outlines.
3. **The spark.** At most one small touch of highlighter yellow (`#ffc83d`)
   marking the thing the app does: the highlighted line in PDF Editor, the
   selected cell in a spreadsheet.
4. **The shelf.** A short, soft white bar under the glyph. It is the same in
   every icon and is the family's signature: each app's object sits on the same
   shelf.

Sizes of 32 pixels and below use the *small* drawing: the tile fills the whole
square and the glyph is simplified, so it stays readable in a taskbar or a tab.

**Mac and Windows use different margins.** A Mac icon keeps empty space around
the tile (the tile is 824 of 1024 pixels), because macOS expects it. Windows
shows icons edge to edge, so the same drawing would look small beside other
apps there. The Windows icon (`icon.ico`, drawn in `icon-windows.svg`) is the
same drawing enlarged until the tile is 992 of 1024 pixels. `build.mjs` does
this for every app, so never put a Mac-margin picture into an `.ico`.

### Colours

Each app owns one colour pair. Pick a hue as far as possible from every pair
already taken, and at least 30 degrees away. (The rule was 40 degrees while the
wheel had six colours. Lagoon, the seventh, sits about 30 degrees from Fern and
from Harbour: the only gap of 40 left was lime, which looks closer to Fern to
the eye than teal does and carries a white glyph poorly. Iris was first drawn
at hue 236, only 24 degrees from Harbour; it was moved to hue 249, which is 37
degrees from Harbour and 48 from Orchid. Harbour was first given to Tracker and
Iris to Writer; the two were swapped so that the word processor is the blue one
and the tracker the violet one. Saffron was first drawn at hue 37, only 19
degrees from Ember; when Slides was built it was moved to hue 45, which is 27
degrees from Ember: three short of the rule, because any further toward yellow
the white glyph grows faint.)

| App | Colour | Light | Deep |
|---|---|---|---|
| PDF Editor | Ember | `#f47a45` | `#cf3d18` |
| InSys Tracker | Iris | `#9180f5` | `#5540c6` |
| InSys Writer | Harbour | `#4a94ea` | `#1f5fb4` |
| InSys Sheets | Fern | `#3fb97a` | `#177a48` |
| InSys Photo | Orchid | `#d768dc` | `#8f239c` |
| InSys Video | Lagoon | `#2ec4c6` | `#0b7a82` |
| InSys Slides | Saffron | `#f2bd2c` | `#c98a06` |
| InSys Projects | Cerise | `#f0628f` | `#b61f57` |
| InSys Suite (the one installer, `insys/suite`) | Graphite | `#5d6673` | `#262b33` |

### Adding an icon for a new app

1. Open `icons/build.mjs` and add an entry to `APPS`: a name, the colour pair,
   and the glyph as SVG drawn in white inside the glyph box (x 312 to 712,
   y 232 to 672 on a 1024 grid). Use the `c` argument wherever a detail is cut
   out of the white.
2. Set `status: 'shipping'` to get the `.png`, `.icns` and `.ico` files.
3. Run `node insys/design/icons/build.mjs` and look at `icons/family.png`. The
   new icon should look like a sibling of the others at both sizes.

The script needs Node 20 or later and Playwright's Chromium, which it uses to
turn the drawings into pictures.

## The window

Every InSys app lays its window out the same way, top to bottom:

```
+--------------------------------------------------------------------+
| Document tabs  [ report.pdf x ][ form.pdf x ] +                    |  36px
+--------------------------------------------------------------------+
| App bar      [icon] Name | file actions | navigation     search, menus |  44px
+----+----------------+----------------------------------------------+
| T  | Side panel     |  Stage                                       |
| o  | tabs on top,   |  the document, or the app's main content,    |
| o  | 232px wide     |  on the "sunken" background                  |
| l  |                |                                              |
| s  |                |        ( options for the tool in use )       |
+----+----------------+----------------------------------------------+
| Status bar   what to do next                       facts about the file |  26px
+--------------------------------------------------------------------+
```

The document is what the window is for, so nothing but the tabs and the app bar
sits above it. (Manu, 2026-12-08: a tool ribbon across the top "cuts a good
part of the document"; tools go at the left.)

- **Document tabs.** For apps that keep several documents open in one window.
  One tab per document in a row at the very top, shown only while something is
  open. The tab of the document on screen is joined to the app bar and has a
  line in the app's colour along its top. A document with unsaved changes shows
  a dot in the app's colour where its close button is. A plus button at the end
  opens another document. Tabs can be dragged into another order, dragged out
  of the window to become a window of their own, and dropped on another window
  to join it. Markup: `.ix-doctabs` holding a `.list` of `.ix-doctab` (with
  `.active` and `.dirty`); see InSys PDF Editor (`app/js/main.js`, "tabs").
- **App bar.** Starts with the app's small icon and its short name ("PDF
  Editor"), then what you do to the whole file (Open, Save, Print, Undo, Redo),
  then moving around in it. Search and menus sit at the right end.
- **Tool rail.** Present only in apps that have tools. A slim column of icons
  at the left edge (`.ix-rail`, 45px wide), from the app bar down to the status
  bar. A button shows its name and one line on what it does beside the rail as
  soon as it is pointed at (`.ix-tip`), so no labels are needed. A thin line
  starts each group of tools. The tool in use is tinted with the app's colour.
  The rail is always one column and never grows wider (Manu, 2026-12-10: the
  column splitting in two "takes double the normal tool space"). When the
  window is too short the buttons get smaller (`.tight`), and if that is not
  enough the last tools move under a "More tools" button at the foot of the
  rail (see `fitRail` in InSys PDF Editor).
  Do not put tools in a row across the top: it takes height from the document.
  (`.ix-strip`, the old row, is still in the stylesheet for apps not yet moved.)
- **A row of tools is one row.** The same rule on its side, for every row of
  tools across the top (the app bar, and `.ix-strip` where an app still has
  one): it never wraps onto a second line and nothing slides out of reach off
  its edge. Give the row `.ix-fit` through `keepOneRow` in `js/overflow.js`:
  the tools that do not fit move, last ones first, into a tray (`.ix-tray`)
  that opens under a "More tools" button at the end of the row. The tray holds
  the same controls, so they keep their state. (InSys Sheets 1.1 was the first:
  its tool row used to wrap onto a second line on a window under about 1340
  pixels wide.)
- **Notices.** A message about the document (`.ix-notice`, under the app bar)
  always has an x that dismisses it; it then stays away for as long as that
  document is open. Nothing that takes room from the document is permanent.
- **The window behind the page.** On Windows a one-pixel strip of the window
  itself can show between the native menu bar and the page. Give the window
  the colour of the topmost row of the page in the theme in use (`--raised`
  where the app bar is on top, `--surface` where a row of document tabs is),
  repaint it when the theme changes, and have the window follow the theme
  chosen in the app (`windowBackground`, `paintWindows` and the `set-theme`
  message in each app's `main.js`). Otherwise a light window in a dark system
  shows a dark line across its top.
- **Tool options.** What can be set for the tool in use, or for the selected
  item, floats in a small bar at the foot of the stage (`.ix-float`). It lies
  over the stage rather than taking a row, so the document does not move when
  it comes and goes, and it is hidden while there is nothing to set. Leave room
  under the last page so the page can be scrolled clear of it. Menus opened
  from it open upwards.
- **Side panel.** Navigation within the file, as tabs. It can be hidden.
- **Stage.** The one place where the work happens. With nothing open it shows
  a centred card: the large icon, the app's name, one line on what it does, and
  one main button in the app's colour.
- **Status bar.** Left: one plain sentence saying what the current tool does.
  Right: facts (size, page, saved or not).

Dialogs are centred cards with a 3 pixel line in the app's colour along the
top, the main button at the bottom right in the app's colour, Cancel to its
left. Messages that need no answer appear as a dark "toast" above the status
bar and go away by themselves.

Hover and press feedback is the same everywhere and lives in `suite.css`: only
colours change, they ease over `--ease` (0.12 seconds), and nothing moves or
changes size. Do not add hover effects that shift, grow or animate anything
else; they flicker when the mouse sweeps across a bar.

Light and dark themes are both required. "Match this computer" is the default.

## Using `suite.css` in an app

```html
<link rel="stylesheet" href="suite.css">
<link rel="stylesheet" href="styles.css">   <!-- the app's own -->
<body class="ix-app">
  <header class="ix-top">
    <div class="ix-bar"> <span class="ix-mark"><img src="icon-small.svg" alt=""><span>PDF Editor</span></span> ... </div>
    <div class="ix-bar ix-strip"> ... </div>
  </header>
  <main class="ix-work">
    <aside class="ix-side"> ... </aside>
    <section class="ix-stage"> ... </section>
  </main>
  <footer class="ix-status"> ... </footer>
</body>
```

The app's own stylesheet starts by setting its colour, and that is the only
colour it should need to define:

```css
:root { --accent: #d9481c; --accent-ink: #ffffff; --accent-hover: #bf3b14; --accent-soft: #fde9e0; }
:root[data-theme="dark"] { --accent: #f2703f; --accent-ink: #1a0a04; --accent-hover: #f58a60; --accent-soft: #3d1c10; }
```

`--accent` is the app's colour at a strength that white text is readable on
(slightly deeper than the icon's light colour). `--accent-soft` is a pale tint
of it for selected things.

Set the theme by putting `data-theme="light"` or `data-theme="dark"` on the
`<html>` element.

Shared pieces an app gets from `suite.css`: bar buttons (`.tb`), tool buttons
(`.tool`), separators (`.sep`), tabs (`.tabs`, `.tab`), menus (`.menu`), dialogs
(`.backdrop`, `.dlg`, `.field`, `.radio`, `.seg`), the welcome card (`.card`),
toasts (`.ix-toasts`, `.toast`) and the busy overlay (`.ix-busy`). PDF Editor's
`app/js/ui.js` (dialogs, menus, toasts) and `app/js/icons.js` (line icons) are
written to be copied into the next app as they are.

The neutral colours are the ones the existing InSys tracker already uses, so it
can move onto `suite.css` without changing how it looks.

## Wording

- Short, plain sentences. Say what will happen, not how it works.
- Buttons are verbs: "Compress", "Add to every page", "Save changes".
- Sentence case everywhere: "Page numbers", not "Page Numbers".
- When something cannot be undone or has a cost, say so before it happens.
