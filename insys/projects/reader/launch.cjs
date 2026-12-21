// How the file reader is started. Shared by the app (main.js) and the tests, so that both run it
// the same way. See reader/README.md.
'use strict';
const path = require('node:path');

/** The name of this system as the build script spells it: mac-arm64, mac-x64, win-x64, linux-x64. */
function systemKey(platform = process.platform, arch = process.arch) {
  return `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[platform] || platform}-${arch}`;
}
/**
 * Where the reader's parts are. Packed in an installer they sit in one folder (lib, runtime);
 * built from source they are under reader/dist, with one runtime per system.
 */
function readerPaths(base, { packaged = false, platform = process.platform, arch = process.arch } = {}) {
  const runtime = packaged ? path.join(base, 'runtime') : path.join(base, systemKey(platform, arch), 'runtime');
  return { lib: path.join(base, 'lib'), java: path.join(runtime, 'bin', platform === 'win32' ? 'java.exe' : 'java') };
}
/**
 * The command line. Memory is capped; no window or dock icon; and the language, country and time
 * zone are fixed so that a file reads the same on every computer (dates in these files carry no zone).
 */
function javaArgs(lib, args) {
  return [
    '-Xmx1024m', '-Xss4m', '-XX:+UseSerialGC', '-Djava.awt.headless=true', '-Dfile.encoding=UTF-8',
    '-Duser.language=en', '-Duser.country=US', '-Duser.timezone=UTC',
    '-cp', path.join(lib, '*'), 'insys.reader.Convert', ...args,
  ];
}
/** The environment without the options a computer sets for every Java program: they are no business of this one. */
function javaEnv(env = process.env) {
  const out = { ...env };
  for (const k of ['JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'CLASSPATH']) delete out[k];
  return out;
}
/** The reader's answer: the last line it printed, which is JSON. Null when it printed none. */
function readAnswer(stdout) {
  const line = String(stdout || '').trim().split(/\r?\n/).pop() || '';
  try { const answer = JSON.parse(line); return answer && typeof answer === 'object' ? answer : null; } catch { return null; }
}
module.exports = { systemKey, readerPaths, javaArgs, javaEnv, readAnswer };
