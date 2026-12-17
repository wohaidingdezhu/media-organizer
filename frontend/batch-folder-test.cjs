// 直接驱动控制器，完整页面中的按钮、筛选和弹窗由 workspace-test.cjs 验证。
const assert = require('node:assert/strict');
const {loadView} = require('./view-test-dom.cjs');
const {createBatchFolder} = loadView('batch-folder.jsx');

async function verifyBatch() {
  const items = Array.from({length: 104}, (_, index) => ({
    id: String(index), path: 'generated/' + index + (index % 2 ? '.jpg' : '.mp4'),
  }));
  const rows = items.map(item => ({...item, before: item.path, after: 'new/' + item.path, changed: true}));
  const valid = {folder: 'new', revision: 'v1', changed_count: items.length, reset_count: 0, items: rows};
  let state, actions, busy = false, preview = valid, applied;
  const writes = [];
  const dialog = {
    addEventListener() {}, querySelector: () => ({focus() {}}),
    showModal() { this.open = true; }, close() { this.open = false; },
  };
  const view = createBatchFolder(dialog, {
    busy: () => busy,
    matches: current => current === items,
    setBusy(value) { busy = value; view.refresh(); },
    async request(body) {
      if (body.action === 'folder-preview') return preview;
      writes.push(body);
      if (body.revision === 'v1') throw Error('整理计划已变化');
      return {items};
    },
    apply(report, ids) { applied = ids; },
  }, (next, handlers) => { state = next; actions = handlers; });

  view.open(items, 'new');
  for (const invalid of [
    {folder: 'other'}, {revision: ''}, {changed_count: 103},
    {items: [{...rows[0], after: ''}, ...rows.slice(1)]},
    {items: rows.slice(1)}, {items: [rows[1], ...rows.slice(1)]},
    {items: [{...rows[0], path: 'generated/other.mp4'}, ...rows.slice(1)]},
  ]) {
    preview = {...valid, ...invalid};
    await actions.check();
    assert(state.error && !state.preview && !busy);
    await actions.save();
    assert.equal(writes.length, 0);
  }
  preview = valid;
  await actions.check();
  assert.equal(state.preview, valid);
  actions.edit('edited');
  await actions.save();
  assert.equal(writes.length, 0, 'editing must invalidate the old preview');
  actions.edit('new');
  await actions.check();
  await actions.save();
  assert(dialog.open && state.error.includes('整理计划已变化') && !state.preview);
  assert.equal(state.folder, 'new');
  await actions.save();
  assert.equal(writes.length, 1, 'no blind retry after a failed save');
  preview = {...valid, revision: 'v2'};
  await actions.check();
  await actions.save();
  assert(!dialog.open && !busy);
  assert.deepEqual(applied, items.map(item => item.id));
  assert.deepEqual(writes[1], {action: 'folder-apply', ids: applied, folder: 'new', revision: 'v2'});
}

verifyBatch().catch(err => { console.error(err); process.exitCode = 1; });
