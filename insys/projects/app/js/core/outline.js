// The outline: tasks are one list, top to bottom, and each has a level. A task with deeper
// tasks straight under it is a summary of them. Nothing else is stored about the tree; this
// file works the rest out.

/**
 * @param {object[]} tasks  the project's tasks in order
 * @returns {{ index: Map<string, number>, parent: number[], summary: boolean[], children: number[][], end: number[], roots: number[], wbs: string[] }}
 *   parent[i] is the row of the summary above, or -1; end[i] is the row after the last task under i.
 */
export function outline(tasks) {
  const n = tasks.length;
  const index = new Map(), parent = new Array(n).fill(-1), summary = new Array(n).fill(false), children = Array.from({ length: n }, () => []), end = new Array(n).fill(0), roots = [], wbs = new Array(n).fill('');
  const stack = []; // rows of the open summaries, one for each level above the current row
  for (let i = 0; i < n; i++) {
    index.set(tasks[i].id, i);
    const level = Math.max(0, Math.min(tasks[i].level || 0, stack.length));
    while (stack.length > level) end[stack.pop()] = i;
    if (stack.length) { const p = stack[stack.length - 1]; parent[i] = p; summary[p] = true; children[p].push(i); } else roots.push(i);
    stack.push(i);
  }
  while (stack.length) end[stack.pop()] = n;
  const number = (list, prefix) => list.forEach((i, k) => { wbs[i] = tasks[i].wbs || `${prefix}${k + 1}`; number(children[i], `${wbs[i]}.`); });
  number(roots, '');
  return { index, parent, summary, children, end, roots, wbs };
}

/** Rows of every task under row i that is not itself a summary. */
export function leavesUnder(o, i) {
  const out = [];
  for (let k = i + 1; k < o.end[i]; k++) if (!o.summary[k]) out.push(k);
  return out;
}
/**
 * The same rows, nearest first: the tasks straight under the summary, then those under each summary inside it.
 * When two tasks under a summary start together, the first in this order stands for the summary's start.
 */
export function leavesNearestFirst(o, i, out = []) {
  for (const k of o.children[i]) if (!o.summary[k]) out.push(k);
  for (const k of o.children[i]) if (o.summary[k]) leavesNearestFirst(o, k, out);
  return out;
}
/** True when row a is a summary above row b. */
export const isAbove = (o, a, b) => a !== b && b > a && b < o.end[a];
