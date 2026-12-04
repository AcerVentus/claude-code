// Turning data into words: times, sizes, system notices, previews, errors.

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const shortDateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long' });

const DAY = 24 * 3600 * 1000;

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function clock(ts) {
  return timeFormat.format(ts);
}

/** A stable key for the calendar day of a timestamp. */
export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** "Today", "Yesterday", a weekday within the last week, otherwise a date. */
export function dayLabel(ts, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return weekdayFormat.format(ts);
  return dateFormat.format(ts);
}

/** Compact time for the chat list. */
export function listTime(ts, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days <= 0) return clock(ts);
  if (days === 1) return 'Yesterday';
  if (days < 7) return weekdayFormat.format(ts);
  return shortDateFormat.format(ts);
}

export function lastSeen(ts, now = Date.now()) {
  const minutes = Math.floor((now - ts) / 60000);
  if (minutes < 1) return 'last seen just now';
  if (minutes < 60) return `last seen ${minutes} min ago`;
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days <= 0) return `last seen today at ${clock(ts)}`;
  if (days === 1) return `last seen yesterday at ${clock(ts)}`;
  return `last seen ${shortDateFormat.format(ts)}`;
}

export function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function list(names) {
  if (names.length <= 1) return names.join('');
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The sentence for a system notice. `who(id)` gives "You" or a display name. */
export function systemText(sys, engine) {
  // labelOf adds the username where a display name alone could be someone else.
  const who = (id) => (id === engine.me ? 'You' : engine.labelOf(id));
  const whom = (id) => (id === engine.me ? 'you' : engine.labelOf(id));
  switch (sys.k) {
    case 'created':
      return `${who(sys.by)} created the group “${sys.name}”`;
    case 'added-you':
      return `${who(sys.by)} added you to the group`;
    case 'added':
      return `${who(sys.by)} added ${list(sys.who.map(whom))}`;
    case 'removed':
      return `${who(sys.by)} removed ${whom(sys.who)}`;
    case 'removed-you':
      return `${who(sys.by)} removed you from the group`;
    case 'left':
      return `${who(sys.who)} left the group`;
    case 'you-left':
      return 'You left the group';
    case 'renamed':
      return `${who(sys.by)} renamed the group to “${sys.name}”`;
    case 'admin':
      return sys.who === engine.me ? 'You are now the group admin' : `${who(sys.who)} is now the group admin`;
    case 'undecryptable':
      return `A message from ${who(sys.who)} could not be decrypted. The secure session has been renewed; ask them to send it again.`;
    case 'key-accepted':
      return `You accepted a new security key for ${who(sys.who)}`;
    case 'renamed-contact':
      return `This contact's name changed from “${sys.was}” to “${sys.now}”. Their username is what identifies them.`;
    default:
      return 'Notice';
  }
}

/** One-line summary of a conversation's latest entry for the chat list. */
export function previewText(last, engine, isGroup) {
  if (!last) return '';
  if (last.kind === 'sys') return systemText(last.sys, engine);
  let body;
  if (last.deleted) body = 'Message deleted';
  else if (last.att && last.text) body = `${last.att.image ? 'Photo' : last.att.name} · ${last.text}`;
  else if (last.att) body = last.att.image ? 'Photo' : last.att.name;
  else body = last.text ?? '';
  if (last.sender === engine.me) return `You: ${body}`;
  if (isGroup) return `${engine.labelOf(last.sender)}: ${body}`;
  return body;
}

const ERRORS = {
  'bad-username': 'Usernames are 3–20 characters: lowercase letters, digits and underscores.',
  'bad-display-name': 'Please enter a name of up to 40 characters. It cannot be “You”.',
  'bad-name': 'Please enter a name.',
  'username-taken': 'That username is already taken.',
  'invite-required': 'This server needs a valid invite code to sign up.',
  'rate-limited': 'Too many attempts. Please wait a little and try again.',
  'not-found': 'Nobody was found with that username.',
  self: 'That is you.',
  network: 'Could not reach the server. Check your connection and try again.',
  'bad-backup': 'That file is not a Sotto backup.',
  'bad-passphrase': 'The passphrase does not match this backup.',
  'weak-passphrase': 'Use a passphrase of at least 8 characters.',
  'unknown-user': 'This account no longer exists on the server.',
  'too-long': 'That message is too long.',
  'too-large': 'That file is too large to send.',
  'empty-file': 'That file is empty.',
  blocked: 'You have blocked this contact.',
  'not-member': 'You are no longer in this group.',
  'not-admin': 'Only the group admin can do that.',
  'group-full': 'This group is full.',
  'leave-first': 'Leave the group before deleting it.',
  'attachment-expired': 'This attachment is no longer available on the server.',
  'attachment-corrupt': 'This attachment could not be verified and was discarded.',
  'attachment-missing': 'This attachment is no longer on this device.',
  superseded: 'This account is now active on another device.',
  'identity-mismatch':
    'The server answered with a different account than the one you already know under that username. Nothing was sent. If this keeps happening, do not trust this server.',
  busy: 'The server is busy. Please try again in a moment.',
  timeout: 'The connection was too slow. Please try again.',
};

export function errorText(e) {
  return ERRORS[e?.code] ?? 'Something went wrong. Please try again.';
}

const SEND_ERRORS = {
  'key-change': 'Not sent: their security key changed',
  gone: 'Not sent: this account no longer exists',
  'not-member': 'Not sent: you are no longer in this group',
  expired: 'Not sent: could not reach the server in time',
  'attachment-missing': 'Not sent: the file is no longer on this device',
  'too-large': 'Not sent: the file is too large',
  full: 'Not sent: they have too many messages waiting. Try again once they have been online',
  'no-session': 'Not sent: a secure session could not be set up',
  'bad-bundle': 'Not sent: the server gave out keys that did not check out',
};

export function sendErrorText(code) {
  return SEND_ERRORS[code] ?? 'Not sent';
}

const MISSED_REASONS = {
  'key-change': 'their security key changed',
  gone: 'the account no longer exists',
  full: 'they have too many messages waiting',
  'no-session': 'a secure session could not be set up',
  'bad-bundle': 'the server gave out keys that did not check out',
};

/**
 * For a group message that reached only some members: who it missed and why.
 * @param {Record<string, string>} missed member id -> reason
 * @returns {string | null}
 */
export function missedText(missed, engine) {
  const ids = Object.keys(missed ?? {});
  if (ids.length === 0) return null;
  const names = ids.length <= 3 ? list(ids.map((id) => engine.labelOf(id))) : `${ids.length} members`;
  const reasons = new Set(Object.values(missed));
  const why = reasons.size === 1 ? MISSED_REASONS[[...reasons][0]] : null;
  return `Not sent to ${names}${why ? `: ${why}` : ''}`;
}

// A link ends at whitespace, quotes, angle brackets, and at the invisible
// characters that change text direction (which could make an address read as
// a different one).
const URL_RE = /\bhttps?:\/\/[^\s<>"'\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gi;
const TRAILING = new Set('.,;:!?)]}');

/**
 * Splits text into plain parts and safe web links.
 * @returns {Array<{text: string, href?: string}>}
 */
export function linkify(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    // Trailing punctuation is almost never part of the address.
    let end = match[0].length;
    while (end > 0 && TRAILING.has(match[0][end - 1])) end -= 1;
    const raw = match[0].slice(0, end);
    let href = null;
    try {
      const url = new URL(raw);
      if (url.protocol === 'http:' || url.protocol === 'https:') href = url.href;
    } catch {
      href = null;
    }
    if (!href) continue;
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ text: raw, href });
    last = match.index + raw.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
