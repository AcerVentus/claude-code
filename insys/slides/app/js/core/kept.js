// What a file holds that this app keeps but cannot change or play yet, in words for the person
// who opened it. Nothing here changes the deck.
import { walkShapes } from './model.js';

// A slide's timing also holds how a video or a sound on it starts. That alone is no animation.
const ANIMATES = /<p:(anim|animEffect|animMotion|animRot|animScale|animClr|set)\b/;
const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** The counts: { animated, transitions, chart, diagram, equation, ink, model, object, video, audio, comments, macros }. */
export function keptCounts(deck) {
  const c = { animated: 0, transitions: 0, chart: 0, diagram: 0, equation: 0, ink: 0, model: 0, object: 0, video: 0, audio: 0, comments: 0, macros: false };
  for (const id of deck.order) {
    const s = deck.slides[id];
    if (s.keep && s.keep.timing && ANIMATES.test(s.keep.timing)) c.animated++;
    if (s.transition && s.transition.type === 'other') c.transitions++;
    walkShapes(s.shapes, (sh) => {
      if (sh.kind === 'kept') { const k = sh.what === '3D model' ? 'model' : sh.what; c[Object.hasOwn(c, k) ? k : 'object']++; }
      if (sh.av === 'video') c.video++; else if (sh.av === 'audio') c.audio++;
    });
  }
  if (deck.pkg) for (const name of deck.pkg.keys()) {
    if (/^ppt\/comments\/[^/]+\.xml$/i.test(name)) c.comments++;
    if (/vbaProject\.bin$/i.test(name)) c.macros = true;
  }
  return c;
}
/** One or two sentences for the notice under the bar, or '' when the file holds nothing of the kind. */
export function keptNotice(deck) {
  const c = keptCounts(deck);
  const list = [];
  if (c.animated) list.push(`animations on ${n(c.animated, 'slide', 'slides')} (not played in the show)`);
  if (c.transitions) list.push(`${n(c.transitions, 'transition', 'transitions')} of a kind that plays as a fade here`);
  if (c.video) list.push(`${n(c.video, 'video', 'videos')} (shown as a still picture)`);
  if (c.audio) list.push(n(c.audio, 'sound', 'sounds'));
  if (c.chart) list.push(n(c.chart, 'chart', 'charts'));
  if (c.diagram) list.push(n(c.diagram, 'diagram', 'diagrams'));
  if (c.equation) list.push(n(c.equation, 'equation', 'equations'));
  if (c.ink) list.push(n(c.ink, 'ink drawing', 'ink drawings'));
  if (c.model) list.push(n(c.model, '3D model', '3D models'));
  if (c.object) list.push(n(c.object, 'embedded object', 'embedded objects'));
  if (c.comments) list.push('comments');
  let text = list.length ? `This file has things InSys Slides keeps but cannot change yet: ${list.join(', ')}. They stay in the file when you save.` : '';
  if (c.macros) text += `${text ? ' ' : ''}This file has macros. InSys Slides never runs them, and keeps them when you save.`;
  return text;
}
