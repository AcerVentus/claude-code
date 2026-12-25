# InSys Tracker

Version 1.0.3. A project and task tracker for Mac and Windows, part of the InSys
suite: lists, boards, a timeline with dependencies and a critical path, a
calendar, sprints, workload and reports. It runs entirely on your own computer:
a workspace is one file, nothing is uploaded, and the app makes no network
requests.

![The Tracker icon](../design/icons/tracker/icon-512.png)

## New in 1.0.3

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

## New in 1.0.2

Found by the check of the whole suite before the installers.

- **Double-click a task's name to rename it.** The box to type in appeared and
  was gone again at once, because each click of the double-click also opened
  the details panel and drew the list again. (F2 worked.) Now the box stays,
  and a list that is drawn again while a name is half typed keeps what was
  typed.

- **"Saved" means the file is written.** The status at the foot of the window
  said "Saved" as soon as a write had started, and a new workspace said it
  before its first write, while the file was still empty. On a slow disk a
  window closed at that moment could leave an empty file behind. Now it says
  "Saving…" until the write has finished, and closing waits for it.
- **The app really does ask the internet for nothing.** On Windows and Linux
  the engine under the app fetched its spelling word list from a Google
  server each time the app started. Now the word lists are inside the app
  (English, with American or British spelling to suit the system), the app is
  given no way to reach a server, and the desktop test reads the app's own
  record of its network activity and fails if a web address appears in it. On
  a Mac the system checks spelling, as before.

## New in 1.0.1

Fixes first made in InSys PDF Editor, brought to Tracker.

- **The options of a view never slide off the edge.** On a narrow window the
  options at the right of the tool row (Group, Sort, Show finished, Columns and
  the like) were out of sight. Now the ones that do not fit move under a
  **More options** button (⋯) at the end of the row. The name of the place and
  the filter box always stay.
- **No dark line under the menu bar on Windows.** The window behind the page
  now has the colour of the app bar in the theme in use, and the window
  follows the theme chosen in the app.

## What it does

**Projects and tasks.** Any number of projects, each with its own short code
(`WEB-12`), colour, lead, dates and workflow. Tasks have a type (task,
milestone, bug, feature, epic), status, assignee, priority, start and due
dates, an estimate, progress, points, labels, a description with simple
formatting and links, subtasks to any depth, a checklist, comments, links to
web pages and documents, logged time with a timer, a reminder, and a history of
who changed what. Tasks can repeat (every day, week, month or year; a weekly
task on chosen weekdays): finishing one makes the next.

**Eight views of the same work.**

- *Overview*: what is open, due, overdue and done; a card per project with its
  health (on track, at risk, off track); what is coming up; what changed lately.
- *List*: every task as a row. Click a cell to change it, tick rows to change
  many at once, group and sort, choose the columns. In a project it is an
  outline you can drag into order.
- *Board*: columns by status, person or priority, with optional rows; drag
  cards between them. Columns can have a limit that warns when it is passed.
- *Timeline*: a Gantt chart. Drag a bar to move it, its ends to change its
  length, the dot at its end onto another bar to link the two. Milestones,
  summary bars, non-working days, zoom from days to quarters, the critical path
  with the spare days of every other task, and a saved baseline to compare with.
- *Calendar*: a month or a week; drag a task to another day.
- *Sprints*: plan sprints from the backlog, start and complete them, with a
  burndown chart for the running sprint and velocity across finished ones.
- *Workload*: hours per person per week or day against what they have time
  for, from estimates spread over each task's working days.
- *Reports*: created and completed per week, open tasks over time, by status,
  priority, person and label, time logged, sprint velocity; exported as an
  Excel workbook.

**Scheduling.** A working calendar (which weekdays are worked, days off, hours
in a day). Links between tasks of all four kinds (finish to start, start to
start, finish to finish, start to finish) with waiting days or overlap. A
project can keep linked tasks in order by itself, pushing what waits when
something moves or runs late, or you tidy the schedule when you choose. Links
that would form a circle are refused.

**Workflows, fields and rules.** Each project chooses its statuses and what
counts as not started, in progress and done. Extra fields (text, number, date,
choice, tick box). Rules that do routine steps: when a task is created, changes
status, is assigned or changes priority, set its status, person, priority,
label, progress or due date, or add a comment.

**Finding things.** A filter box that understands `@ana #bug !high
status:"in review" due:week is:overdue is:blocked is:critical`, saved filters,
quick filters, and a search across tasks, projects and commands (Ctrl+K). The
same marks work while typing a new task: `Write the privacy page @ben #legal
!high due:fri est:4`.

**Getting work in and out.** Templates for a software release, a marketing
campaign, an event, onboarding, a bug tracker and a building project, and any
project can be saved as a template of your own. Import CSV from other tools
(columns from Jira, Asana, Trello and Microsoft Project exports are recognised
by name, the rest you match by hand) and Microsoft Project XML. Export CSV,
Excel (`.xlsx`), calendar events (`.ics`) and Microsoft Project XML. Print any
view or save it as a PDF.

**Safe by design.** Every change saves itself, written to a temporary file and
swapped in, so a crash cannot leave half a file. Each time the app is started,
the file as it was before the first change is kept beside it as `.bak`. Undo and redo for 200 steps.
Deleted tasks wait in a bin. Reminders for tasks that are due. Light and dark
themes.

## Running it

You need [Node.js](https://nodejs.org) 20 or later.

```
cd insys/tracker
npm install
npm start
```

To build an installer, run this on the kind of computer it is for:

```
npm run dist:mac     # Mac: .dmg files for Apple silicon and Intel, in dist/
npm run dist:win     # Windows: an installer and a portable .exe, in dist/
```

The `InSys Tracker` workflow on GitHub does the same on real Mac and Windows
machines whenever this folder changes in a pull request, and keeps the
installers as downloads on the workflow run.

**The installers are not signed with a paid developer certificate.** On a Mac,
the first time you open the app, right-click it and choose Open (or allow it
under System Settings, Privacy & Security). On Windows, SmartScreen will show
"Windows protected your PC"; choose More info, then Run anyway. Signing needs
an Apple Developer account and a Windows code-signing certificate.

New workspaces are kept in `Documents/InSys Tracker` as `.istrack` files. The
app reopens the one you had open last.

## How it is built

- `main.js`, `preload.js`: the desktop shell (Electron). The page is sandboxed,
  has no access to Node, and may only write files you chose in a dialog or
  workspaces the app made for you.
- `app/js/core/`: the tracker itself, with no dependence on the screen: the
  workspace and its undo history (`store.js`, `model.js`), every change a
  person can make (`ops.js`), the working calendar (`dates.js`), scheduling and
  the critical path (`schedule.js`), filters, sorting and grouping
  (`query.js`), the numbers behind the charts (`reports.js`), templates, and
  reading and writing CSV, Excel, calendar and Microsoft Project files.
- `app/js/`: the window: one file per view in `views/`, the task details, the
  dialogs, the charts drawn as SVG.
- `../design/`: the look shared by all InSys apps. Tracker uses the Iris accent.

The only library the app ships with is [fflate](https://github.com/101arrowz/fflate)
(MIT), for the zip container of `.xlsx` files.

Chart colours were checked with a colour-vision simulation for each theme:
series that share a chart stay distinguishable for the common kinds of colour
blindness, every chart with two or more series has a legend, and status is
always written out as well as coloured.

## Tests

```
xvfb-run -a npm test        # Linux; on Mac and Windows: npm test
```

98 tests, about half a minute. They need Playwright and Python with the
packages in `tests/requirements.txt`; the Microsoft Project checks also need
Java and are skipped without it.

- **The engine (57 tests):** dates and working calendars, every operation and
  its undo, scheduling with all four kinds of link, critical path and spare
  days, repeating tasks, rules, sprints, filters, report numbers, templates.
- **Files:** Excel workbooks written by the app are read back with openpyxl,
  calendar files with icalendar, and Microsoft Project XML with MPXJ (the
  library other planning tools use to read Project files), which also writes
  files that the app then imports.
- **The window (33 tests):** the page is driven with a real mouse and keyboard
  in Chromium, in light and dark: adding and editing tasks, bulk changes,
  filters, the details panel, dragging cards on the board, bars and links on
  the timeline and tasks on the calendar, sprints from planning to completion,
  workload, reports, import and export, settings, rules and templates.
- **The desktop app (8 tests):** `tests/desktop.test.mjs` starts the real app,
  makes a workspace, checks that changes reach the disk by themselves, uses the
  native menu, the system file dialogs and PDF export, closes with a change
  still being saved, and starts again. Set `INSYS_APP_EXE` to test a packaged
  build.

## Known limits in 1.0

- **One person, one computer.** There are no accounts, and two people cannot
  work in the same workspace at the same time. People in a workspace are names
  you assign work to. To share, send the `.istrack` file, or keep it in a
  synced folder and open it from one computer at a time: if two computers save
  the same file, the later save wins.
- **No attachments inside the workspace.** A task can link to files and web
  pages, but the files themselves are not stored in the workspace.
- **No email or chat notifications.** Reminders appear on this computer while
  the app is open.
- **No resource levelling.** Workload shows who has too much; it does not move
  tasks to fix it. There are no costs, rates or budgets, and no per-person
  calendars: everyone shares the workspace's working week and days off.
- **Microsoft Project:** the XML format (File, Save As, XML in Project) is read
  and written; `.mpp` files are not. Tasks, outline, dates, links, progress,
  milestones, people and the working week come across; costs, baselines,
  custom fields and per-resource calendars do not.
- **Imports from other tools** go through their CSV exports. There is no live
  connection to Jira, Asana, Trello or anything else, and comments, attachments
  and history do not come across.
- **Time of day.** Tasks have dates, not hours: nothing is planned to the
  hour, and estimates are spread evenly over a task's working days.
- **No form for outside requests, no portfolio roll-ups beyond the overview,
  no goals or OKRs, no wiki pages.**
- **Not checked by hand yet:** installing from the `.dmg` and the Windows
  installer, opening the exported Project XML in Microsoft Project itself (MPXJ
  was used instead), and printing on paper.
