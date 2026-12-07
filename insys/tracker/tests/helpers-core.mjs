// Shared set-up for the engine tests: a small workspace built through the same
// operations the window uses.
import { Store } from '../app/js/core/store.js';
import { newWorkspace } from '../app/js/core/model.js';
import * as ops from '../app/js/core/ops.js';

export const TODAY = '2026-03-09'; // a Monday
export const NOW = `${TODAY}T10:00:00Z`;

/** A store with one project "Apollo" (APO), three people and a few labels. */
export function fixture() {
  const store = new Store(newWorkspace({ name: 'Test', userName: 'Mia' }));
  const ids = store.commit('set up', (d) => {
    const ana = ops.addPerson(d, { name: 'Ana Ruiz' }), ben = ops.addPerson(d, { name: 'Ben Okafor' });
    const bug = ops.addLabel(d, { name: 'bug' }), ui = ops.addLabel(d, { name: 'ui' });
    const project = ops.addProject(d, { name: 'Apollo' });
    return { ana, ben, bug, ui, project, me: d.s.settings.me };
  }, { now: NOW });
  const add = (input, now = NOW) => store.commit('add', (d) => ops.addTask(d, { projectId: ids.project, ...input }), { now });
  const set = (id, patch, now = NOW) => store.commit('edit', (d) => ops.updateTask(d, id, patch), { now });
  const status = (name, projectId = ids.project) => store.index.project(projectId).statuses.find((s) => s.name === name).id;
  const task = (id) => store.index.task(id);
  const run = (fn, now = NOW) => store.commit('do', fn, { now });
  return { store, ids, add, set, status, task, run, ops };
}
