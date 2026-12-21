// What comes back from the file reader, turned into a project.
//
// The file reader is the helper program of the desktop app (reader/README.md). It turns a Microsoft
// Project .mpp, .mpt or .mpx file into Microsoft Project XML, and a Primavera P6 XML file into a
// Primavera XER file; those two this app reads itself (mspdi.js, xer.js). Beside the converted file
// the reader gives a few facts about the original (`info`), which are put to use here.
import { fromMspdi } from './mspdi.js';
import { fromXer } from './xer.js';
import { baselineFromRows } from './ops.js';
import { parseMoment, iso } from './time.js';

/** What the file reader calls the kinds of file it reads, in words. */
export const READER_KINDS = { MPP: 'Microsoft Project', MPX: 'Microsoft Project exchange (MPX)', MPD: 'Microsoft Project database', MSPDI: 'Microsoft Project XML', PMXML: 'Primavera P6 XML', XER: 'Primavera XER' };

/**
 * @param {string} text  the converted file
 * @param {'mspdi'|'xer'} to  what it was converted to
 * @param {object} info  the reader's answer: { type, name, projects, baseline?, dates? }
 * @returns {{ doc, foreign: string, from: string, notes: string[], fileDates: Map|undefined }}
 */
export function fromConverted(text, to, info = {}) {
  const read = to === 'xer' ? fromXer(text) : fromMspdi(text);
  const { doc, notes } = read;
  let { fileDates } = read;
  if (to === 'xer') {
    if (typeof info.name === 'string' && info.name.trim()) doc.name = info.name.trim().slice(0, 200);
    if (Array.isArray(info.dates)) {
      // the dates as the file itself gives them, by activity ID (the converted file carries the converter's)
      const given = new Map(info.dates.filter((d) => d && typeof d.id === 'string' && parseMoment(d.start) != null && parseMoment(d.finish) != null).map((d) => [d.id, d]));
      fileDates = new Map();
      for (const t of doc.tasks) { const d = t.code ? given.get(t.code) : null; if (d) fileDates.set(t.id, { start: iso(parseMoment(d.start)), finish: iso(parseMoment(d.finish)) }); }
    }
    if (Array.isArray(info.baseline)) {
      // in Primavera a baseline is a project of its own inside the file
      const kept = baselineFromRows(doc, info.baseline, 0);
      if (kept) notes.unshift(`The baseline in the file was kept as the baseline of ${kept} ${kept === 1 ? 'task' : 'tasks'}.`);
    }
  }
  if (info.projects > 1 && !notes.some((n) => /holds \d+ projects/.test(n))) notes.unshift(`The file holds ${info.projects} projects; the first one was opened.`);
  const type = String(info.type || '').slice(0, 30);
  return { doc, foreign: (type || 'other').toLowerCase(), from: READER_KINDS[type] || type || 'project', notes, fileDates };
}
