// Tests of the pure parts of the interface (wording, link detection) and a
// check on the source files themselves.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorText, linkify, missedText, previewText, sendErrorText, systemText } from '../web/js/ui/format.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const engine = {
  me: 'me',
  nameOf: (id) => ({ me: 'Me', a: 'Ada', b: 'Bo', c: 'Cy', d: 'Di', twin: 'Ada' })[id] ?? 'Unknown',
  labelOf: (id) => (id === 'twin' ? 'Ada (@ada_two)' : engine.nameOf(id)),
};

test('links: only web addresses, trailing punctuation left out', () => {
  assert.deepEqual(linkify('no links here'), [{ text: 'no links here' }]);
  assert.deepEqual(linkify('see https://example.com/a?b=1). ok'), [
    { text: 'see ' },
    { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
    { text: '). ok' },
  ]);
  assert.deepEqual(linkify('HTTP://Example.com'), [{ text: 'HTTP://Example.com', href: 'http://example.com/' }]);
  for (const text of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'file:///etc/passwd', 'https://', 'xhttps://example.com']) {
    assert.ok(linkify(text).every((p) => !p.href), text);
  }
  // Everything in the text is still there, in order.
  const messy = 'a https://x.test/1, b <https://y.test/2> "https://z.test/3" c';
  assert.equal(linkify(messy).map((p) => p.text).join(''), messy);
  assert.deepEqual(linkify(messy).filter((p) => p.href).map((p) => p.href), ['https://x.test/1', 'https://y.test/2', 'https://z.test/3']);
});

test('links: a character that reverses text cannot be part of an address', () => {
  // Shown right-to-left this would read as "http://x.test/exe.jpg".
  const parts = linkify('http://x.test/\u202egpj.exe');
  assert.deepEqual(parts[0], { text: 'http://x.test/', href: 'http://x.test/' });
  assert.equal(parts.length, 2);
  for (const mark of ['\u061c', '\u200e', '\u200f', '\u202a', '\u202d', '\u2066', '\u2069']) {
    const link = linkify(`https://a.test/x${mark}y`).find((p) => p.href);
    assert.equal(link.text, 'https://a.test/x');
  }
});

test('links: long runs of punctuation do not slow the page down', () => {
  const started = Date.now();
  const text = `https://a.test/${'.'.repeat(300_000)}x https://b.test/${'!'.repeat(300_000)} ${'https://c.test/). '.repeat(20_000)}`;
  const parts = linkify(text);
  assert.equal(parts.map((p) => p.text).join(''), text);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test('notices, previews and errors read as sentences', () => {
  assert.equal(systemText({ k: 'created', by: 'me', name: 'Club' }, engine), 'You created the group “Club”');
  assert.equal(systemText({ k: 'added', by: 'a', who: ['me', 'b', 'c'] }, engine), 'Ada added you, Bo and Cy');
  assert.equal(systemText({ k: 'removed', by: 'me', who: 'b' }, engine), 'You removed Bo');
  assert.equal(systemText({ k: 'admin', who: 'me' }, engine), 'You are now the group admin');
  assert.match(systemText({ k: 'renamed-contact', who: 'a', was: 'Ada', now: 'Adah' }, engine), /from “Ada” to “Adah”/);
  assert.equal(systemText({ k: 'something-new' }, engine), 'Notice');
  assert.equal(systemText({ k: 'removed', by: 'a', who: 'twin' }, engine), 'Ada removed Ada (@ada_two)', 'a shared name comes with its username');
  assert.equal(previewText({ kind: 'msg', sender: 'twin', text: 'hi' }, engine, true), 'Ada (@ada_two): hi');
  for (const k of ['added-you', 'removed-you', 'left', 'you-left', 'renamed', 'undecryptable', 'key-accepted']) {
    const text = systemText({ k, by: 'a', who: 'b', name: 'N' }, engine);
    assert.ok(text.length > 5 && !/undefined|null|\[object/.test(text), `${k}: ${text}`);
  }

  assert.equal(previewText(null, engine, false), '');
  assert.equal(previewText({ kind: 'msg', sender: 'me', text: 'hi' }, engine, false), 'You: hi');
  assert.equal(previewText({ kind: 'msg', sender: 'a', text: 'hi' }, engine, true), 'Ada: hi');
  assert.equal(previewText({ kind: 'msg', sender: 'a', att: { name: 'x.pdf', image: false } }, engine, false), 'x.pdf');
  assert.equal(previewText({ kind: 'msg', sender: 'a', deleted: true }, engine, false), 'Message deleted');

  assert.equal(missedText(undefined, engine), null);
  assert.equal(missedText({}, engine), null);
  assert.equal(missedText({ a: 'key-change' }, engine), 'Not sent to Ada: their security key changed');
  assert.equal(missedText({ a: 'gone', b: 'full' }, engine), 'Not sent to Ada and Bo');
  assert.equal(missedText({ a: 'full', b: 'full', c: 'full', d: 'full' }, engine), 'Not sent to 4 members: they have too many messages waiting');

  for (const code of ['key-change', 'gone', 'full', 'no-session', 'bad-bundle', 'not-member', 'expired']) {
    assert.match(sendErrorText(code), /^Not sent: /, code);
  }
  assert.equal(sendErrorText('whatever'), 'Not sent');
  for (const code of ['identity-mismatch', 'bad-display-name', 'rate-limited', 'network', 'attachment-corrupt']) {
    assert.notEqual(errorText({ code }), errorText({ code: 'nope' }), code);
  }
  assert.equal(errorText(undefined), 'Something went wrong. Please try again.');
});

test('source files contain no invisible characters and nothing a strict page would refuse', () => {
  // Invisible and direction-changing characters belong in escape sequences,
  // where a reviewer can see them.
  const hidden = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0]/;
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'data' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|css|html|md|json)$/.test(entry.name)) files.push(full);
    }
  };
  walk(ROOT);
  assert.ok(files.length > 20);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const line = text.split('\n').findIndex((l) => hidden.test(l));
    assert.equal(line, -1, `${path.relative(ROOT, file)}:${line + 1} has an invisible character`);
  }
  // The client never builds markup from strings or evaluates text as code.
  for (const file of files.filter((f) => f.startsWith(path.join(ROOT, 'web')) && f.endsWith('.js'))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const banned of [/\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function\(/]) {
      assert.doesNotMatch(text, banned, path.relative(ROOT, file));
    }
  }
  const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'no inline scripts');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /https?:\/\//i, 'nothing is loaded from another site');
});
