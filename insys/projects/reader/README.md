# The file reader

InSys Projects reads and writes Microsoft Project XML and Primavera XER with
its own code (`app/js/core/mspdi.js`, `xer.js`). Two kinds of file it does not
read by itself:

- **Microsoft Project `.mpp`** (and `.mpt` templates and the old `.mpx`). The
  `.mpp` format is closed and binary, and differs from one version of Project
  to the next.
- **Primavera P6 XML**, Primavera's other exchange format beside XER.

For those the app runs a small helper program, the file reader. It is built
on [MPXJ](https://www.mpxj.org), an open-source library by Jon Iles that has
read these formats for twenty years. The reader does one thing: it turns a
file into one of the two formats the app reads itself.

| File | Is turned into | Then read by |
| --- | --- | --- |
| `.mpp`, `.mpt`, `.mpx`, and other schedule files MPXJ recognises | Microsoft Project XML | `mspdi.js` |
| Primavera P6 XML | Primavera XER | `xer.js` |
| (writing) a plan as XER, with its baseline as a second XER | Primavera P6 XML | Primavera |

So every file, whichever way it comes in, goes through the same reader and
the same scheduler as before, and the dates shown are worked out by this app
and compared with the dates in the file.

## What is in it

- `src/insys/reader/Convert.java`: the program. `Convert --in FILE --out FILE
  --to mspdi|xer|pmxml [--baseline FILE]`. It prints one line of JSON: what
  the file was, or why it could not be read (`password`, `unknown`,
  `unreadable`, `memory`).
- `launch.cjs`: how the app and the tests start it (memory cap, no window,
  fixed language and time zone, the computer's own Java options ignored).
- `NOTICE.txt`: the licences of what is shipped.
- `dist/` (built, not in the repository): MPXJ and its libraries, the
  compiled reader, and a Java runtime per system.

**No Java is needed on the computer.** The installers carry a small Java
runtime cut with `jlink` from Eclipse Temurin 21 that holds only the parts
the reader uses. It is used by this app alone and is not installed
system-wide. It makes each installer about 50 to 75 MB larger.

The reader is started only when such a file is opened or written, gets the
file as a copy in a temporary folder that is deleted afterwards, has three
minutes, and makes no network requests. The page of the app still has no
access to the computer: it hands the bytes to the shell (`main.js`,
`convertFile`) and gets bytes back.

## Building it

```
npm run reader
```

downloads MPXJ 16.12.0 (from the Python package index, where its author
publishes it with all its libraries) and the Temurin Java kit for this
computer, checks each against the SHA-256 checksum written in
`scripts/reader.mjs`, compiles `Convert.java` and cuts the runtime. It takes
about a minute the first time; downloads are kept in `reader/cache`.
`npm run dist:mac` and `npm run dist:win` do this for the systems the
installer is for before packing. `--jdk PATH` (or `INSYS_JDK`) uses a Java 21
kit that is already on the computer instead of downloading one.

Without the reader the app works as before, and says "The file reader has not
been built" when an `.mpp` or P6 XML file is opened.

To move to a newer MPXJ or Java: change the version, the address and the
checksum in `scripts/reader.mjs`, run `npm run reader` and the tests.

## Licences

MPXJ is under the GNU Lesser General Public License, version 2.1 or later.
It is shipped unchanged, as separate `.jar` files beside the app (in the
installed app: `resources/reader/lib`), so it can be replaced by another
version, as that licence asks. The libraries MPXJ uses (Apache POI and
others) are under the Apache License 2.0 and similar licences; the Java
runtime is OpenJDK under the GPL version 2 with the Classpath Exception. The
licence texts are shipped in `resources/reader/legal`. The reader's own code
(`Convert.java`) is part of this app.

"Microsoft Project" and "Primavera" are trademarks of Microsoft and Oracle.
InSys Projects is not made or endorsed by either.
