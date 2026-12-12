# Real files the tests open

These are files written by Microsoft Project and Primavera themselves, not by
this app. The tests (`core-reader.test.mjs`, `desktop.test.mjs`) open each one
the way the app does and check that the dates worked out here are the dates
the file itself gives. They are test data from two open-source projects, kept
here unchanged apart from two file names.

## `tika/`

From the Apache Tika 3.2.3 source release (test documents of
`tika-parser-microsoft-module`), Apache License 2.0.
https://tika.apache.org

| File | What it is |
| --- | --- |
| `testPROJECT2003.mpp` | Saved by Project 2003 (the MPP9 format) |
| `testPROJECT2007.mpp` | The same plan saved by Project 2007 (MPP12) |

## `mpxj/`

From the test data of MPXJ 16.12.0 (`junit/data` in its distribution), GNU
Lesser General Public License 2.1 or later. https://www.mpxj.org

| File | What it is |
| --- | --- |
| `task-links-project2013-mpp14.mpp` | Project 2013 (MPP14): every kind of link, with lags |
| `task-links-project2000-mpp8.mpp` | The same in the format of Project 98 (MPP8) |
| `bug2.mpp` | Tasks dated before the project start date |
| `calendar-exception-precedence-weekly.mpp` | A calendar whose exceptions overlap |
| `password-protected-mpp9.mpp` | A file with a password, which must be refused |
| `sample.mpx` | MPX, the exchange format of Project 98 and earlier |
| `percent-complete-8.4.pmxml` | Primavera P6 8.4 XML with work in progress |
| `predecessor-calendar-p6.xml` | Primavera P6 XML (`PredecessorCalendar.xml` there) |
| `predecessor-calendar.xer` | A Primavera XER file (`PredecessorCalendar.xer` there; a different small project) |

A much larger set (690 Microsoft Project files and 13 Primavera files from
the same MPXJ distribution) was run once by hand while this was built; the
result is in the app's README under "How well files from other programs
open".
