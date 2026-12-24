# InSys Photo

Version 1.0.3. A photo editor with layers for Mac and Windows, part of the InSys
suite. It opens and saves PNG, JPEG, WebP and Photoshop (`.psd`) files and its
own project files, and it runs entirely on your own computer: pictures are
never uploaded, and the app makes no network requests.

![The icon family](../design/icons/family.png)

## New in 1.0.3

Found by the security check of the whole suite before the consolidated
installers.

- **Export says how large the file will be.** The Export dialog now shows the
  expected size for the format, quality and background chosen, a moment after
  each change. It is the size of the real file, not a guess: the dialog makes
  the file, and Export writes that very file. (The PDF Editor's Compress has
  shown its expected size since 1.6; this brings Photo in line.)
- **The page is told plainly that it has no camera, microphone, location or
  notices.** Asking for one was already refused; now the app also answers no
  when the page merely checks whether it has one.

## New in 1.0.2

Found by the check of the whole suite before the installers.

- **The app really does ask the internet for nothing.** On Windows and Linux
  the engine under the app fetched a spelling dictionary from a Google server
  each time the app started, although Photo checks no spelling. That is
  switched off, requests to web addresses are cancelled, and the desktop test
  now reads the app's own record of its network activity and fails if a web
  address appears in it.

## New in 1.0.1

Fixes first made in InSys PDF Editor, brought to Photo.

- **The menus stay in reach on a narrow window.** Under about 1000 pixels wide
  the menus at the right of the top bar (Adjust, Filter, View and ⋯) slid out
  of sight. Now the buttons at the left drop their words, and under 850 pixels
  the app's name, so every menu is on view down to the smallest window.
- **Tool options never slide off the edge.** The options of the tool in use
  that do not fit move under a **More options** button (⋯) at the end of the
  row, in place of a row that had to be scrolled sideways with nothing to show
  that it could be.
- **No dark line under the menu bar on Windows.** The window behind the page
  now has the colour of the app bar in the theme in use, and the window
  follows the theme chosen in the app.

## What it does

**Layers.** Any number of layers with opacity, 16 blend modes (multiply,
screen, overlay, soft light, colour, luminosity and the rest), show and hide,
lock, rename, reorder by dragging, duplicate, merge down, merge visible and
flatten. Layer masks that you paint on, make from a selection, invert, apply
or delete. Adjustment layers that change everything below them and can be
changed again later. Layer effects: drop shadow, outer glow, outline and
colour overlay.

**Selections.** Rectangle, ellipse, lasso, polygon lasso, magic wand and quick
selection. Add to, take from and intersect a selection (Shift, Alt, Shift+Alt).
Feather, grow, shrink, border, invert, select by colour, select what is on a
layer. Fill, outline, clear, copy, cut, "new layer from the selection", crop to
the selection. Every tool, adjustment and filter works only inside the
selection when there is one.

**Painting and drawing.** Brush, pencil and eraser with size, hardness,
opacity and flow. Paint bucket and gradients (linear and radial). Text layers
that stay text: change the words, font, size, colour and alignment later.
Rectangles, ellipses and lines. Eyedropper. Painting and background colours
with a colour picker and swatches.

**Retouching.** Clone stamp, healing brush, spot healing, red eye, dodge,
burn, sponge, blur, sharpen and smudge. "Remove what is selected" fills a
selected area from its surroundings.

**Adjustments.** Brightness and contrast, levels (with a histogram), curves,
exposure, vibrance, hue and saturation, colour balance, temperature and tint,
black and white, photo filter, channel mixer, invert, posterise, threshold,
gradient map, remove colour, sepia, auto contrast and auto tone. Each one shows
the result on the picture while you move the sliders, and each is also
available as an adjustment layer.

**Filters.** Gaussian, box, motion and zoom blur; sharpen, unsharp mask and
high pass; add noise and reduce noise; pixelate, halftone dots, find edges,
emboss, soft glow and vignette; twirl, bulge and pinch, and ripple. All with a
live preview, and "repeat the last filter".

**Transforming.** Move, free transform (scale, rotate, flip, with handles or
exact numbers), crop with a ratio, picture size, canvas size, trim, rotate and
flip the whole picture or one layer.

**History.** Undo and redo of up to 100 steps, and a History panel where you
click a step to go back to it.

**Files.** Open PNG, JPEG (turned upright when the camera stored it sideways),
WebP, GIF, BMP, AVIF, Photoshop files and InSys Photo projects, from a dialog,
by dropping them on the window, or from the clipboard. Add pictures as layers.
Save a project (`.insysphoto`) to keep everything; save a Photoshop file to
carry layers, masks and blend modes to other programs; save or export PNG,
JPEG (with a quality and a colour behind see-through parts) and WebP. Save
never flattens layers without asking. Copy and paste pictures to and from
other programs.

Light and dark themes. Keyboard shortcuts follow the usual ones for photo
editors (V, M, L, W, C, B, E, G, S, J, T, Ctrl/Cmd+T, Ctrl/Cmd+J, Ctrl/Cmd+L and
so on; More, Keyboard shortcuts lists them).

## Running it

You need [Node.js](https://nodejs.org) 20 or later.

```
cd insys/photo
npm install
npm start
```

To build an installer, run this on the kind of computer it is for:

```
npm run dist:mac     # Mac: .dmg files for Apple silicon and Intel, in dist/
npm run dist:win     # Windows: an installer and a portable .exe, in dist/
```

The `InSys Photo` workflow on GitHub does the same on real Mac and Windows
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
- `app/js/core/`: the picture itself, with no dependence on the screen: pixel
  buffers and resampling (`pixels.js`), blend modes and compositing
  (`blend.js`, `render.js`), the document with its layers and undo history
  (`document.js`), every editing operation (`ops.js`), selections, brushes and
  retouching tools, adjustments, filters, layer effects, and reading and
  writing PNG, projects and Photoshop files.
- `app/js/`: the window: the canvas view, the tools, the panels (layers,
  history, colour), dialogs and menus.
- `../design/`: the look shared by all InSys apps. Photo uses the Orchid accent.

The app ships with two libraries: [fflate](https://github.com/101arrowz/fflate)
(MIT), for compression in PNG and project files, and
[ag-psd](https://github.com/Agamnentzar/ag-psd) (MIT), for Photoshop files.

## Tests

```
xvfb-run -a npm test        # Linux; on Mac and Windows: npm test
```

The tests need Playwright and Python with the packages in
`tests/requirements.txt` (Pillow, NumPy, psd-tools).

- **The engine:** blend modes, compositing, resampling, blurs, adjustments,
  histograms and selections are computed here and again by Pillow and NumPy
  (`tests/oracle.py`), and the answers must agree. Undo is checked by running
  long random sequences of edits and stepping back through every one.
- **Files:** PNG, JPEG, WebP and Photoshop files written by the app are read
  back with Pillow and psd-tools; files made by those are opened here.
  Projects must come back identical, layer for layer.
- **The window:** the page is driven with a real mouse and keyboard in
  Chromium: every tool, every adjustment and filter panel, selections, layers,
  masks, effects, text, transforms, opening, saving, exporting, dropping
  files, the clipboard and the question about unsaved changes.
- **The desktop app:** `tests/desktop.test.mjs` starts the real app, opens a
  picture from the command line, uses the native menu, saves to disk, and
  checks the clipboard, more windows and the unsaved-changes prompt. Set
  `INSYS_APP_EXE` to test a packaged build.

## Known limits in 1.0

InSys Photo covers the everyday core of a layered photo editor. It does not do
everything Photoshop does. Not in 1.0:

- **Layer groups, smart objects, and vector paths (the pen tool).** Shapes
  are drawn as pixels.
- **Liquify, perspective and warp transforms, content-aware scale, lens
  correction, and the neural filters.** "Remove what is selected" and the
  healing tools fill from nearby pixels; they do not invent new content.
- **Only 8 bits per channel, RGB.** No CMYK, no 16-bit or 32-bit editing, no
  colour profiles: pictures are treated as sRGB. A 16-bit PNG opens, reduced
  to 8 bits. A Photoshop file in CMYK or with 16 or 32 bits is refused with a
  message that says how to convert it.
- **No camera RAW files**, no TIFF, no HEIC, no animated GIF (the first frame
  opens).
- **Photoshop files carry pixels, not everything.** Layers, masks, opacity,
  blend modes, names and visibility go both ways. Text and effects are written
  as pixels, and adjustment layers are left out when saving a `.psd`; text,
  effects, adjustment layers, groups and smart objects in a `.psd` from
  Photoshop open as plain pixel layers or are skipped. The app says what it
  left out. Keep a project file for your own work.
- **Text** has one font, size and colour per layer; no text on a path, no
  paragraph boxes.
- **No actions, scripting, batch processing or printing.**
- **Size.** Pictures up to 16,000 pixels on a side. Very large pictures with
  many layers use a lot of memory, and filters on them take seconds.
- **Drawing tablets.** Pen pressure sets the size of the brush, but this has
  not been tried with a real tablet.
