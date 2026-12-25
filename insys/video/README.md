# InSys Video

Version 1.0.2. A video editor for Mac and Windows, part of the InSys suite. You
bring in films, sound and pictures, cut them together on a timeline, add titles
and transitions, and export the result as a film file. It runs entirely on your
own computer: footage is never uploaded, and the app makes no network requests.

![The icon family](../design/icons/family.png)

1.0 is the first of six planned releases, "Edit and export". Colour grading,
the sound mixer, effects and professional formats come in later releases; see
"Known limits in 1.0" below.

## What it does

**Media.** Bring files in with Import or by dropping them on the window. Each
one gets a thumbnail, a waveform and its details (length, size, frame rate, how
it is coded). Search the list, open a file in the source viewer, mark the part
you want with a start and an end. When footage has moved, the app says which
files are missing and finds them again from a folder you point at.

**Formats in.** MP4, MOV, MKV, WebM and MPEG-TS films coded as H.264, VP9 or
AV1, and as H.265 (HEVC) where the computer's graphics card decodes it. Sound
as AAC, MP3, Opus, Vorbis, FLAC and WAV, in a film or as a file of its own.
Surround sound (5.1, 7.1) is folded down to two channels as it is read, with
the centre channel, where speech is, on both sides. PNG, JPEG and WebP
pictures as stills. A film a phone stored sideways is shown
upright. A file the app cannot read is refused with the reason in plain words.

**Two viewers.** The source viewer shows one file, the timeline viewer shows
the film you are making. Step frame by frame, jump a second, go to the cut
before or after, play with J, K and L (again for double speed, backwards too),
loop, and set the listening level. Timecode is shown everywhere, with
drop-frame counting for 29.97 and 59.94 frames a second.

**The timeline.** Any number of picture and sound tracks. Insert, overwrite,
append and replace from the source viewer. Tools at the left: select and move,
blade, ripple trim, roll, slip, slide and hand. Clips snap to cuts, markers and
the playhead (hold Alt for one drag without). A film's picture and sound stay
linked until you unlink them. Cut, copy, paste, delete, delete and close the
gap. Markers with names and colours. Each track can be locked, muted or heard
alone, and picture tracks can be hidden.

**Each clip.** Position, size, turn, crop, flip, opacity and 8 blend modes for
the picture; level, left-right balance, fade in and fade out for the sound;
speed from 10% to 1000%; switch a clip off without deleting it.

**Transitions and titles.** Cross dissolve, dip to a colour, wipe and push (in
four directions) at the start or end of any picture clip, and a crossfade for
sound. Titles with a font, size, weight, slant, colour, outline, a band behind the
words, alignment and line height; they stay text and can be changed at any
time.

**Proxies.** For footage that is too heavy to play smoothly, the app makes a
small copy of a film (540 lines) and plays that instead. Exports always read
the original files.

**Export.** MP4 (H.264 with AAC sound), WebM (AV1 or VP9 with Opus sound), or
the sound alone as WAV. Choose the size (from the project's own down to 240
lines), one of three qualities, and the whole timeline or only the part between
the marks. The picture you export is drawn by the same code as the picture you
saw while editing. One frame can be saved as a PNG picture.

**Projects.** A project is one `.insysvideo` file that holds the timeline and
points at your footage; the footage itself is not copied. Undo and redo of up
to 200 steps. Work is kept every 30 seconds while you edit and offered back
after a crash, and saving keeps the previous version beside the file as
`.bak`. Save never loses a file it cannot fully write.

Light and dark themes (dark to start with, as is usual for film work). Help,
Keyboard shortcuts lists the keys.

## Running it

You need [Node.js](https://nodejs.org) 20 or later.

```
cd insys/video
npm install
npm start
```

To build an installer, run this on the kind of computer it is for:

```
npm run dist:mac     # Mac: .dmg files for Apple silicon and Intel, in dist/
npm run dist:win     # Windows: an installer and a portable .exe, in dist/
```

The `InSys Video` workflow on GitHub does the same on real Mac and Windows
machines whenever this folder changes in a pull request, and keeps the
installers as downloads on the workflow run.

**The installers are not signed with a paid developer certificate.** On a Mac,
the first time you open the app, right-click it and choose Open (or allow it
under System Settings, Privacy & Security). On Windows, SmartScreen will show
"Windows protected your PC"; choose More info, then Run anyway. Signing needs
an Apple Developer account and a Windows code-signing certificate.

Help, About InSys Video says what the computer in front of you can do: whether
frames are drawn on the graphics card, and which kinds of film it reads and
writes. View, Performance check plays a test and reports the speed.

## How it is built

- `main.js`, `preload.js`: the desktop shell (Electron 45). The page is
  sandboxed and has no access to Node. It may read only footage you chose or
  dropped, and write only to files you chose in a dialog. The shared
  `offline.cjs` from `../design` cancels every request to a web address.
- `app/js/core/`: the film as data, with no dependence on the screen: exact
  time as whole frames and fractions (`time.js`), the project (`model.js`),
  every edit as a function from one project to the next (`ops.js`), undo
  (`history.js`), what is on screen and in the speakers at a given frame
  (`plan.js`, `mix.js`), a plain reference renderer (`raster.js`), colour
  conversion for export (`yuv.js`) and the project file (`project.js`).
- `app/js/engine/`: one background worker that reads films (`media.js`), draws
  frames on the graphics card (`gpu.js`, WebGPU) or without one (`cpu.js`),
  draws titles, makes proxies and waveforms, and exports. The sound plays
  through a small audio worklet and is the clock the picture follows.
- `app/js/`: the window: viewers and players, the timeline, the panels,
  dialogs and menus.
- `../design/`: the look shared by all InSys apps. Video uses the Lagoon accent.

Films are decoded and encoded by the coders built into Electron (WebCodecs),
which use the computer's own hardware where they can. The app ships with two
libraries: [Mediabunny](https://mediabunny.dev) (MPL-2.0), which reads and
writes the film containers, and [fflate](https://github.com/101arrowz/fflate)
(MIT), which packs the project file. Their licences are inside the app. No
FFmpeg, x264 or x265 is included.

**Colours as the file holds them (1.0.2).** A Mac's own decoder hands its
frames over marked in a way that bends their brightness curve when a frame
goes straight to the graphics card (BT.709 read as Apple's gamma 1.96): a
film looked lighter on such a Mac than elsewhere, and lighter again each time
it was exported and brought back. On a Mac the engine now copies each frame of
ordinary (not HDR) film and marks it sRGB first, so only the YUV to RGB step
is done, with the file's own matrix and range (`ownColours` in
`engine/media.js`). AV1 is read by the program's own decoder on a Mac: the
Mac's decoder failed on every frame on GitHub's Apple silicon machine and the
film showed black. An export, and a frame drawn to order, now take every frame
of film as bytes even on a computer whose viewer sends frames straight to the
graphics card, so an exported film is the same film on every computer; the
viewer keeps the fast way, which can differ from the export along sharp colour
edges and by a few levels of 255 in a flat colour (up to five in the test
films, in blue; of the two, the graphics card's figure was the closer one, so
the exact way is the same everywhere but not yet the last word in accuracy).
The test "a film
marked BT.709 shows the colours it holds" checks the colours on every
computer, with HEVC where a computer can write and read it, and prints what
each decoder gives there. Found when the suite was first tested on Apple
silicon; 1.0 and 1.0.1 have these faults on Macs that decode with their own
hardware.

## Tests

```
xvfb-run -a npm test        # Linux; on Mac and Windows: npm test
npm run test:core           # the data model only, in a second
npm run test:app            # the tests that start the real app
```

The tests need Playwright. Where `ffmpeg` is installed it is used as a second
opinion: it makes films of the kinds people bring and the app must read them
frame for frame. Without it those tests are skipped and say so.

- **The model** (`core-*.test.mjs`): time arithmetic and timecode, every edit
  operation with its refusals, undo, and what plays at each frame.
- **The engine** (`app-engine`, `app-formats`, `app-play`): every test film
  carries its frame number in the picture and a beep at each second, so the
  tests can tell exactly which frame and which sample came out. Each frame is
  read back in any order from H.264, VP9 and AV1; the graphics-card renderer
  and the reference renderer must draw the same picture; sound must land on
  the right sample; playing must keep picture and sound together; an export
  is read back frame for frame.
- **The window** (`app-ui`, `app-more`): the real app is driven with a mouse
  and keyboard at a person's speed: importing, the viewers, every timeline
  tool, titles, transitions, the panels, small windows, both themes, proxies
  and export.
- **The desktop** (`desktop.test.mjs`): saving and its guards, the
  unsaved-changes question, opening from the command line, backups, a moved
  project, missing footage, recovery after a crash, and a check of the app's
  own network record that fails if any web address appears in it. Set
  `INSYS_APP_EXE` to test a packaged build.
- **Browser mode** (`ui-browser.test.mjs`): the same page in a plain browser
  (`npm run serve`), which is how the suite overview photographs it.

`INSYS_VIDEO_GPU=off` starts the app without the graphics card, to test the
slower path every computer has.

## Known limits in 1.0

InSys Video 1.0 cuts and exports. It is the first step toward an editor of the
DaVinci Resolve kind, not yet one. Not in 1.0:

- **No colour grading, scopes, sound mixer, effects, keyframes or
  compositing.** These are the planned releases 1.1 to 2.0. A clip's settings
  hold one value for the whole clip; nothing can change over time except
  through a transition or a fade.
- **Professional formats are not read or written:** no ProRes, DNxHR, MXF or
  camera RAW, no 10-bit or HDR pipeline (everything is 8-bit, BT.709), no
  EDL, XML or AAF exchange. Such a file is refused with a message that says
  why.
- **No Dolby or DTS sound.** A film whose sound is AC-3, E-AC-3 or DTS comes
  in with its picture, and the app says that its sound cannot be decoded.
- **H.265 (HEVC) depends on the computer.** It opens only where the graphics
  card decodes it, and it is never written.
- **Changing a clip's speed changes the pitch of its sound**, as a tape
  would. No reverse, no speed ramps, no frame blending.
- **Export uses the encoders built into the system.** H.264 is written by the
  graphics card where there is one and by a simpler software encoder
  otherwise. Software encoders let colour in large flat areas trail a frame or
  two behind; this was measured on test films and is slight on real footage.
  On Linux, where no AAC encoder exists, an MP4 gets Opus sound and the export
  dialog says so.
- **Titles are plain:** one style per title, no animation, no rolling
  credits, no subtitles track.
- **Sound is stereo.** The timeline and every export have two channels.
- **Replace needs enough material:** new media must be at least as long as
  the clip it replaces.
- **Switching a track's lock, mute or eye is an undo step.**
- **Heavy footage.** The viewer copies each finished frame back from the
  graphics card before showing it, which costs some speed. On a computer with
  no usable graphics card everything still works, but slowly; proxies help.
- **Not yet tried by a person on real hardware:** 4K camera footage, a range
  of graphics cards, and installing from the `.dmg` and `.exe` by hand. The
  tests run on GitHub's Mac and Windows machines, which have no real graphics
  card.
