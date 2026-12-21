// Fields: places in the text that the app fills in (page number, date, title ...).
// A field node has attrs { kind, fmt, name, instr, text }. `text` is what it showed last.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n) => String(n).padStart(2, '0');

/** A date written to a Word "date picture" such as  d MMMM yyyy  or  HH:mm . */
export function formatDate(date, picture) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const h12 = d.getHours() % 12 || 12;
  return String(picture || 'd MMMM yyyy').replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|am\/pm|AM\/PM/g, (tok, lit) => {
    if (lit !== undefined) return lit;
    switch (tok) {
      case 'yyyy': return String(d.getFullYear());
      case 'yy': return pad(d.getFullYear() % 100);
      case 'MMMM': return MONTHS[d.getMonth()];
      case 'MMM': return MONTHS[d.getMonth()].slice(0, 3);
      case 'MM': return pad(d.getMonth() + 1);
      case 'M': return String(d.getMonth() + 1);
      case 'dddd': return DAYS[d.getDay()];
      case 'ddd': return DAYS[d.getDay()].slice(0, 3);
      case 'dd': return pad(d.getDate());
      case 'd': return String(d.getDate());
      case 'HH': return pad(d.getHours());
      case 'H': return String(d.getHours());
      case 'hh': return pad(h12);
      case 'h': return String(h12);
      case 'mm': return pad(d.getMinutes());
      case 'm': return String(d.getMinutes());
      case 'ss': return pad(d.getSeconds());
      case 's': return String(d.getSeconds());
      case 'am/pm': return d.getHours() < 12 ? 'am' : 'pm';
      default: return d.getHours() < 12 ? 'AM' : 'PM';
    }
  });
}
export const DATE_PICTURES = ['d MMMM yyyy', 'dddd, d MMMM yyyy', 'MMMM d, yyyy', 'dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd', 'd MMM yyyy', 'MMMM yyyy'];
export const TIME_PICTURES = ['HH:mm', 'h:mm am/pm', 'HH:mm:ss'];

const SIMPLE = { page: 'PAGE', numpages: 'NUMPAGES', sectionpages: 'SECTIONPAGES', title: 'TITLE', author: 'AUTHOR', subject: 'SUBJECT', filename: 'FILENAME' };
const quote = (s) => `"${String(s).replace(/"/g, "'")}"`;
/** The Word field code for a field node. */
export function fieldInstruction(a) {
  switch (a.kind) {
    case 'date': return `DATE \\@ ${quote(a.fmt || 'd MMMM yyyy')}`;
    case 'time': return `TIME \\@ ${quote(a.fmt || 'HH:mm')}`;
    case 'seq': return `SEQ ${String(a.name || 'Figure').replace(/\s+/g, '_')} \\* ARABIC`;
    case 'ref': return `REF ${a.name || ''} \\h`;
    case 'pageref': return `PAGEREF ${a.name || ''} \\h`;
    case 'other': return String(a.instr || '').trim();
    default: return SIMPLE[a.kind] || String(a.instr || '').trim();
  }
}
/** The field node attrs for a Word field code; fields this app does not fill in keep their code. */
export function parseInstruction(instr, shown = '') {
  const s = String(instr || '').trim();
  const word = (s.split(/\s+/)[0] || '').toUpperCase();
  const pic = /\\@\s*(?:"([^"]*)"|(\S+))/.exec(s);
  const base = { kind: 'other', fmt: null, name: null, instr: null, text: shown };
  for (const [kind, w] of Object.entries(SIMPLE)) if (w === word) return { ...base, kind };
  if (word === 'DATE' || word === 'CREATEDATE' || word === 'SAVEDATE' || word === 'PRINTDATE') {
    if (word !== 'DATE') return { ...base, instr: s };
    return { ...base, kind: 'date', fmt: pic ? pic[1] ?? pic[2] : 'd MMMM yyyy' };
  }
  if (word === 'TIME') return { ...base, kind: 'time', fmt: pic ? pic[1] ?? pic[2] : 'HH:mm' };
  if (word === 'SEQ') return { ...base, kind: 'seq', name: (s.split(/\s+/)[1] || 'Figure').replace(/_/g, ' ') };
  if (word === 'REF' || word === 'PAGEREF') return { ...base, kind: word.toLowerCase(), name: s.split(/\s+/)[1] || '' };
  return { ...base, instr: s };
}
/**
 * What a field shows. ctx: { page, pages, sectionPages, pageFmt(n), meta, fileName, now, seq }.
 * Returns null for fields this app leaves as they were (their last text stays).
 */
export function fieldText(a, ctx) {
  switch (a.kind) {
    case 'page': return ctx.page !== undefined ? (ctx.pageFmt ? ctx.pageFmt(ctx.page) : String(ctx.page)) : null;
    case 'numpages': return ctx.pages !== undefined ? String(ctx.pages) : null;
    case 'sectionpages': return ctx.sectionPages !== undefined ? String(ctx.sectionPages) : null;
    case 'date': return formatDate(ctx.now || new Date(), a.fmt || 'd MMMM yyyy');
    case 'time': return formatDate(ctx.now || new Date(), a.fmt || 'HH:mm');
    case 'title': return (ctx.meta && ctx.meta.title) || '';
    case 'author': return (ctx.meta && ctx.meta.author) || '';
    case 'subject': return (ctx.meta && ctx.meta.subject) || '';
    case 'filename': return ctx.fileName || '';
    case 'seq': return ctx.seq !== undefined ? String(ctx.seq) : null;
    default: return null;
  }
}
export const FIELD_LABELS = { page: 'Page number', numpages: 'Number of pages', sectionpages: 'Pages in this section', date: 'Date', time: 'Time', title: 'Title', author: 'Author', subject: 'Subject', filename: 'File name', seq: 'Caption number', ref: 'Cross-reference', pageref: 'Page of a bookmark', other: 'Field' };
