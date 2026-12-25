# InSys Projects

Version 1.1.2. Project scheduling for Mac and Windows, part of the InSys suite:
an outline of tasks with a Gantt chart, links with lags, constraints and
calendars, the critical path with slack, resources with leveling, costs,
baselines and earned value. It is the suite's answer to Microsoft Project and
Primavera, with its own look and its own code, and it works with both: it
opens Microsoft Project files (`.mpp`, `.mpt`, `.mpx`, XML) and Primavera
files (XER, P6 XML), and writes Project XML, XER and P6 XML for them to open.
It runs entirely on your own computer: a plan is one file, nothing is
uploaded, and the app makes no network requests.

![The Projects icon](../design/icons/projects/icon-512.png)

InSys Tracker is for a team's day-to-day tasks (boards, sprints, who does what
this week). InSys Projects is for the schedule itself: what depends on what,
what drives the end date, who is overloaded, what it costs and how far the
plan has drifted from what was agreed.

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

## New in 1.1.1

Found by the check of the whole suite before the installers.

- **The app really does ask the internet for nothing.** On Windows and Linux
  the engine under the app fetched its spelling word list from a Google
  server each time the app started. Now the word lists are inside the app
  (English, with American or British spelling to suit the system),
  the app is given no way to reach a server, and the desktop test reads the
  app's own record of its network activity and fails if a web address appears
  in it. On a Mac the system checks spelling, as before.

## What it does

**Tasks in an outline.** Type a name in the first empty row and a task is
there. Indent tasks under another to make a summary, to any depth; a summary
takes its dates, work and cost from the tasks under it and folds shut. WBS
numbers, milestones, notes, priorities, estimated durations (`5d?`), durations
in minutes, hours, days, weeks or months, and elapsed durations (`3ed`, time on
the clock, for things like drying and curing). Copy, cut and paste whole tasks
with the links among them. Every change can be undone, one step at a time.

**Links.** All four kinds (finish to start, start to start, finish to finish,
start to finish), each with a lag or a lead in working time (`2FS+3d`,
`4SS-1d`), in elapsed time (`+2ed`) or as a share of the earlier task
(`+50%`). Type them in the Predecessors column, press Link, or drag from one
bar to another. Links on summary tasks work. A link that would run in a
circle is refused.

**Constraints and deadlines.** As soon or as late as possible; start or finish
no earlier than, no later than, or exactly on a date; a deadline that does not
move the task but limits its slack and is flagged when missed. Typing a start
date sets "start no earlier than" and says so. A task can also be placed by
hand, which links and constraints then leave alone.

**Calendars.** Any number of them: the working hours of each weekday, holidays
and days with other hours, and calendars based on another calendar. One is the
project's; a task or a resource can have its own (a night shift, a crew that
works Saturdays), and a task is then worked when both it and its people work.

**The schedule.** Worked out again after every change, to the minute: early
and late dates, total and free slack, and the critical path in red. Progress
counts: work that is done keeps its actual dates and what is left is scheduled
after it, with a task that stopped and takes up again later drawn in two
parts.

**Resources.** People and crews (with the share of their time they can give),
materials (with a unit, such as sheets or metres) and costs (such as a permit
fee). Assign them in the Resources column (`Ana, Crew[200%], Cable[40]`) or in
the Assign dialog, to several tasks at once. Task types as in Microsoft
Project: fixed units, fixed duration or fixed work, effort driven or not, so
that adding a second person halves the task or doubles the work as you choose.

**Leveling.** When someone is asked for more than they have, Level resources
delays the less pressing tasks until nobody is: by priority or by dates and
slack, optionally only within slack so that the end date never moves, for
chosen resources and dates. It only adds delays, so Clear leveling gives the
plan back exactly.

**Cost.** Hourly, daily, weekly, monthly or yearly rates, a cost per use, the
price of a material, fixed costs on tasks, each accrued at the start, at the
end or as the work goes. Cost per task, per resource, per phase and over time.

**Baselines and tracking.** Eleven baselines (the dates, work and cost of the
plan at the time). The Tracking Gantt draws each task over its baseline, and
the variance columns say how far it moved. Update progress marks work as done
up to a date as the plan said, or moves what is left to after it. Earned value
from the status date: planned value, earned value, actual cost, the two
variances and indexes, and the estimate at completion.

**Eight views.**

- *Gantt chart*: the table and the bars. Drag a bar to move it, its end to
  change its length, from one bar to another to link them. Zoom from hours to
  years, or fit the whole project in the window.
- *Tracking Gantt*: the same against the baseline, with progress.
- *Network diagram*: a box per task in the order the links give, the critical
  path in red.
- *Task usage* and *Resource usage*: work or cost per day, week, month or
  quarter, by task with the people on it or by person with their tasks. Weeks
  in which someone is overloaded are in red.
- *Resource sheet*: the table of resources, with rates and calendars.
- *Resource graph*: one resource over time against what they can give.
- *Reports*: project overview, cost and cash flow, earned value, against the
  baseline, resources, critical tasks, milestones.

**Files.** Plans are saved as `.isproj` (plain JSON). The table of any view
goes out as CSV.

**Working with Microsoft Project and Primavera.**

| | Opens | Writes |
| --- | --- | --- |
| Microsoft Project `.mpp` (Project 98 to today), `.mpt`, `.mpx` | yes | no: write Project XML, which Project opens |
| Microsoft Project XML ("XML Format" in Project's Save As) | yes | yes |
| Primavera XER | yes | yes |
| Primavera P6 XML | yes | yes, with the baseline inside |

File, Open takes any of them. A message then says what kind of file it was
and whether every task has the same dates here as in the file, or how many
do not; Save keeps the plan as an `.isproj`, and the other program's file is
never written to. File, Export writes the plan for the other program, and
says at once what that format cannot carry. What travels both ways: the
outline, durations, all four kinds of link with lags, constraints and
deadlines, calendars with their exceptions, resources and assignments, rates
and costs, progress with actual dates, and notes. For Primavera also the
activity ID of each task (a column here, kept from the file or numbered
A1010, A1020 and so on), fixed costs and cost resources (as Primavera
expenses), and baselines: P6 XML carries the baseline inside the file; for
XER, where a baseline is a project of its own, File, Export, **Baseline as
Primavera XER** writes it as a second file and Project, Set Baseline, **Take
the baseline from a file** reads one, matching tasks by activity ID and then
by name.

`.mpp` and P6 XML are read by a small helper that ships inside the app and is
built on the open-source MPXJ library (see `reader/README.md`). No Java or
anything else needs to be installed.

**Print and PDF.** Every view, on A4, A3, Letter, Legal or Tabloid paper,
upright or on its side. Choose the rows by their numbers (`1-20, 35`, `12-`),
a range of dates, which columns go beside the chart and how many pages wide
the dates may run; the dialog says how many pages that makes before anything
is printed. A sheet that shows part of the plan says which part.

**The window.** The views and project tools are a column of buttons at the
left; what works on the selection is one row across the top. On a narrow
window the tools that do not fit move under **More tools** (⋯) at the end of
the row: the row never wraps onto a second line and nothing slides off the
edge. On a short window the buttons at the left get smaller, and past that
the last ones move under More tools too: the column never grows a second
column. Messages across the top can be closed. Light and dark themes, or
follow the system.

**Safe by design.** The page that draws the window is sandboxed and has no
access to the computer; it can only read and write the files chosen in a
dialog. A save is written to a temporary file first and then put in place, so
a crash cannot leave half a plan behind. Text in a CSV that a spreadsheet
would take for a formula is written as text.

## Running it

```
cd insys/projects
npm install
npm start
```

`npm run reader` builds the helper that opens `.mpp` and Primavera P6 XML
(a download of about 250 MB the first time, checked against checksums; see
`reader/README.md`). Without it everything else works, and the app says so
when such a file is opened.

`npm run serve` serves the page alone at http://127.0.0.1:8381 for a browser
(saving becomes a download there; `.mpp` and P6 XML need the desktop app). The installers are built by
`npm run dist:mac` and `npm run dist:win`; the workflow
`.github/workflows/insys-projects.yml` builds both on every pull request and
keeps them as the artifacts **InSys-Projects-Mac** and
**InSys-Projects-Windows**. The Mac build is signed ad hoc (no Apple
certificate), so the first time you open it, right-click the app and choose
Open.

## How it is built

An Electron app in plain ES modules, with no bundler and no libraries in the
page.

- `app/js/core/` is the engine. It runs in Node as it does in the window:
  time and calendars, durations, the model and its file, the outline, the
  scheduler (`schedule.js`), cost and earned value (`cost.js`), leveling
  (`level.js`), work over time (`usage.js`), the editing rules with undo
  (`ops.js`, `store.js`), Microsoft Project XML (`mspdi.js`, on its own small
  XML reader), Primavera XER (`xer.js`), and what the file reader hands back
  (`reader.js`, `compare.js`).
- `reader/` is the file reader for `.mpp` and Primavera P6 XML: a small Java
  program on the MPXJ library with its own trimmed Java runtime, built by
  `scripts/reader.mjs` and packed beside the app. It turns such a file into
  Project XML or XER, which the engine reads itself, so every file goes
  through the same reader and scheduler.
- `app/js/views/` has one file per view; `grid.js` is the table they share,
  `dialogs.js` the dialogs, `print.js` the paper.
- `main.js` and `preload.js` are the desktop shell: windows, the menu bar,
  file dialogs, recent files, PDF.
- The look comes from the suite's design system in `../design` (`suite.css`,
  the one-row tool bar and the range parser), copied into `app/vendor/suite`
  by `scripts/vendor.mjs` at install.

## Tests

```
pip install -r tests/requirements.txt    # MPXJ, needs Java
npm run reader                            # the file reader, for the tests with real files
xvfb-run -a npm test                      # Linux; on Mac and Windows: npm test
```

153 tests, about three minutes.

- **The engine** (83 tests): hand-worked schedules, slack, editing rules,
  files out and back in, activity IDs, expenses and baselines to and from
  Primavera.
- **Real files** (11 tests): eleven files written by Microsoft Project
  (Project 98, 2003, 2007 and 2013) and Primavera P6 are opened through the
  file reader, and the dates worked out here must be the dates in the file.
  A plan is written as P6 XML with its baseline and read back. Where the
  files come from is in `tests/files/README.md`. Skipped where the reader is
  not built; the workflow builds it and fails if these would be skipped.
- **Against MPXJ.** MPXJ is an independent open-source library that reads and
  writes Microsoft Project and Primavera files and has its own implementation
  of Microsoft Project's scheduling rules. Several hundred made-up projects
  (links of every kind, lags, leads, constraints, deadlines, holidays, summary
  links, night-shift and round-the-clock calendars) are written as Project
  XML, scheduled by MPXJ, and compared with our dates, slack and critical
  tasks. MPXJ also reads the XML and XER files we write, and we read the ones
  it writes. These tests are skipped where MPXJ is not installed; the Linux job
  of the workflow fails if they would be.
- **The window** in Chromium (44 tests): typing and editing, every view and
  dialog, files, CSV, print with ranges (the pages promised, laid out and in
  the PDF must agree), the tool row and the rail at every window size, the
  dark theme.
- **The desktop app** itself (15 tests): the sandbox, saving and opening
  through the system dialogs, the menu bar, exports, PDF, recent files, a
  file named on the command line, closing with unsaved changes, opening
  `.mpp` and P6 XML, writing P6 XML, a file with a password, a baseline to
  and from a Primavera file. Set `INSYS_APP_EXE` to test a packaged build;
  the workflow does that on Mac and Windows, with the file reader as packed
  in the installer.

## How well files from other programs open

The dates in the window are always worked out by this app, never copied from
the file, so the fair test is whether they come out as the other program had
them. While 1.1 was built, every Microsoft Project file in MPXJ's own test
collection was opened this way once, by hand.

- 690 files (`.mpp` from Project 98 to Project 2019, a few `.mpx` and `.mpd`):
  679 opened. The other 11 are refused with a sentence, and MPXJ itself does
  not read them either: 7 Project 98 database files, 3 with a password, and
  one German-language `.mpx`.
- Those 679 hold 8,886 tasks with dates. 8,782 of them (98.8%) have the same
  dates here as in the file; in 468 of the 503 files that give dates, every
  task does.

The files that differ are about things in "Known limits" below: hours typed
into single days, tasks split by hand, work in progress on a contour, and
tasks placed by hand outside working hours. Of 13 Primavera files (7 XER, 6
P6 XML), all opened, and all dates matched except three tasks in one file
that are in progress with the rest of their work placed earlier than this
app's model allows.

Three rules of Microsoft Project were found this way and are now followed: a
task with a date of its own before the project start sits there and what
follows it follows it; of two calendar exceptions on the same day the more
specific one wins; and work that is not spread evenly is read at its average
units, which keeps the dates, the work and the cost.

## Known limits in 1.1

What it does not do yet:

- **`.mpp` files are opened, not written.** Nothing but Microsoft Project
  writes them. Export Microsoft Project XML, which Project opens with File,
  Open. Files protected with a password are refused with a sentence; Project
  98 database files (`.mpd`) are not opened.
- **A file that holds several projects** (a Primavera export can) opens the
  first one, and says so.
- **No recurring tasks, no subprojects or links between files, no custom
  fields, no task splitting by hand** (a task is in two parts only when work
  stopped and takes up again later).
- **A summary's percent complete** is worked out from its tasks; typing it
  only works for 0% and 100%, which mark everything under it.
- **No overtime work.** The overtime rate is kept and written to files, but
  work is always costed at the standard rate. A resource's rate and
  availability do not change over time.
- **Work is spread evenly** over a task (a flat contour), and actual cost
  follows percent complete: actual work or cost cannot be typed per day.
- **The network diagram shows plain tasks**, not summaries; a link on a
  summary is drawn to the tasks that start or end it.
- **Leveling delays whole tasks.** It does not split a task around a busy
  spell or change who is assigned.

What other programs' formats cannot carry, said in the app at the time:

- **Microsoft Project XML**: Project knows base calendars and a resource's
  own calendar, so a calendar based on another is written out in full (the
  working days come out the same; the tie to the other calendar is lost).
- **Primavera XER and P6 XML**: elapsed durations become a round-the-clock
  calendar; deadlines become "finish on or before" constraints; links on
  summaries move to the tasks under them, because Primavera links only plain
  tasks; fixed costs and cost resources become expenses (a fixed cost on a
  summary task is left out, and said); activities are listed by their ID, as
  Primavera lists them. An XER file holds no baseline: it goes in a file of
  its own, or inside P6 XML.
- **From Microsoft Project**: recurring tasks come in as the plain tasks they
  are made of; custom fields, views, filters and formatting are not read;
  work typed into single days is spread evenly. Dates from a Primavera file are worked
  out again here by these rules, and Primavera's own rules differ in places
  (how progress and the data date push work, for one), so the app counts and
  reports the tasks whose dates came out different.

Where this app differs from MPXJ's scheduler on purpose (the tests' header in
`tests/core-mpxj.test.mjs` has the detail): a lead never pulls a task from
inside the project to before the project's start; a start link out of a summary follows the
summary's real start; a summary is critical when a task under it is; with
lags in elapsed time or tasks on different calendars, late dates are kept to
the minute here (starting a task at its late date never delays the project),
and only the early dates are compared with MPXJ.

Not checked by a person yet: the installers on a real Mac and a real Windows
PC (the workflow starts both packaged apps and runs the desktop tests on
them; the Apple silicon build's file reader is checked for the right kind of
program but cannot be started on the workflow's Intel Mac), opening the files
this app writes in Microsoft Project or Primavera themselves (files written
by both are read here, and MPXJ reads what is written here, but neither
program was at hand), and paper from a real printer (PDFs are checked).
