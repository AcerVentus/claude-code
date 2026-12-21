// The project file (.insysvideo): a zip that holds the project as JSON and a small picture of each
// piece of media for the bin. The footage itself is never copied into it and never changed.
import { zipSync, unzipSync, strToU8, strFromU8 } from '../../vendor/fflate.js';
import { FORMAT, VERSION, problems, baseClip, TITLE_DEFAULTS } from './model.js';

export const EXT = 'insysvideo';
export const MIMETYPE = 'application/x-insys-video';
const MAX_JSON = 64 * 1024 * 1024;

/** A project as the bytes of a file. `thumbs` maps media ids to JPEG bytes. */
export function packProject(project, thumbs = new Map()) {
  const bad = problems(project);
  if (bad.length) throw new Error(`The project could not be saved: ${bad[0]}.`);
  const files = {
    mimetype: [strToU8(MIMETYPE), { level: 0 }],
    'project.json': strToU8(JSON.stringify(project)),
  };
  for (const [id, jpeg] of thumbs) if (project.media.some((m) => m.id === id) && jpeg && jpeg.length) files[`thumbs/${id}.jpg`] = [jpeg, { level: 0 }];
  return zipSync(files, { level: 6 });
}

/** Bring a project written by an earlier version up to this one, and fill in anything a clip lacks. */
function upgrade(project) {
  for (const track of project.tracks || []) {
    track.locked = !!track.locked; track.muted = !!track.muted; track.solo = !!track.solo; track.gainDb = Number(track.gainDb) || 0;
    track.clips = (track.clips || []).map((c) => ({ ...baseClip(), ...c, title: c.type === 'title' ? { ...TITLE_DEFAULTS, ...(c.title || {}) } : null }));
  }
  project.markers = project.markers || [];
  project.version = VERSION;
  return project;
}

/** Read the bytes of a project file. Returns { project, thumbs }. Throws with words for the person when it cannot. */
export function unpackProject(bytes) {
  let files;
  try {
    files = unzipSync(bytes, { filter: (f) => f.name === 'mimetype' || f.name === 'project.json' || (/^thumbs\/[\w-]+\.jpg$/.test(f.name) && f.originalSize < 4 * 1024 * 1024) });
  } catch { throw new Error('This file is not an InSys Video project, or it is damaged.'); }
  if (!files['project.json']) throw new Error('This file is not an InSys Video project.');
  if (files['project.json'].length > MAX_JSON) throw new Error('This project file is larger than this version can open.');
  let project;
  try { project = JSON.parse(strFromU8(files['project.json'])); } catch { throw new Error('This project file is damaged: its contents cannot be read.'); }
  if (!project || project.format !== FORMAT) throw new Error('This file is not an InSys Video project.');
  if (!(project.version >= 1)) throw new Error('This project file has no version and cannot be opened.');
  if (project.version > VERSION) throw new Error('This project was saved by a newer version of InSys Video. Update the app to open it.');
  project = upgrade(project);
  const bad = problems(project);
  if (bad.length) throw new Error(`This project file is damaged (${bad[0]}).`);
  const thumbs = new Map();
  for (const [name, data] of Object.entries(files)) { const m = /^thumbs\/([\w-]+)\.jpg$/.exec(name); if (m) thumbs.set(m[1], data); }
  return { project, thumbs };
}
