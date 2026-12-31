const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM, VirtualConsole} = require('jsdom');

const source = fs.readFileSync(0, 'utf8');
const photo = {id: 'photo:1', title: '旅行.png', kind: '照片', username: '张三',
  user_id: 'u', files: [{id: 'a'.repeat(64), path: 'C:\\pics\\旅行.png'}]};
const movie = {id: 'movie:2', title: '电影', kind: '电影', username: '未分配',
  user_id: '', files: [{id: 'b'.repeat(64), path: '/films/movie.mp4'}]};
let failRefresh = false;
let data = {revision: 'r', users: [{id: 'u', name: '张三', file_count: 1, media_count: 1}], items: [photo, movie]};
const errors = [];
const virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', error => errors.push(error.message));
const calls = [];
let failApply = false;
let delayPreview = false;
const pending = [];
let alterReply = result => result;
function planReply(payload) {
  const files = payload.ids.flatMap(id => data.items.find(item => item.id === id).files);
  const items = files.map(({id, path}) => ({id, path, before: 'old', after: '用户/张三/' + id, changed: true}));
  return {revision: 'plan-r', targets_digest: 'digest', saved: payload.action === 'plan-apply',
    ids: files.map(file => file.id), items, changed_count: items.length, name_conflict_count: 0};
}
let finishAssign;
const dom = new JSDOM(source, {
  url: 'http://127.0.0.1:43210/generated/users.html', runScripts: 'dangerously', virtualConsole,
  beforeParse(window) {
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    window.fetch = async (route, options) => {
      const reply = (data, ok = true) => ({ok, json: async () => data});
      if (route === 'api/media') return reply({ids_by_path: {}, available: false});
      if (route === 'api/operations') return reply({jobs: [], warnings: []});
      assert.equal(route, 'api/users');
      if (!options?.body) return failRefresh ? reply({error: '分类读取中断'}, false) : reply(data);
      const payload = JSON.parse(options.body);
      calls.push(payload);
      if (payload.action === 'assign') return new Promise((resolve, reject) => {
        finishAssign = (alter = null) => {
          finishAssign = null;
          if (alter instanceof Error) return reject(alter);
          const username = data.users.find(user => user.id === payload.user_id)?.name || '未分配';
          const updated = {...data, revision: data.revision + '-saved', items: data.items.map(item =>
            payload.ids.includes(item.id) ? {...item, user_id: payload.user_id, username} : item)};
          if (!alter) data = updated;
          resolve(reply(alter ? alter(updated) : updated));
        };
      });
      if (payload.action === 'plan-preview' && delayPreview) {
        // 模拟已经发出的旧请求，即便客户端取消也可能迟到。
        return new Promise((resolve, reject) => pending.push({
          signal: options.signal, finish: () => resolve(reply(alterReply(planReply(payload)))), reject,
        }));
      }
      if (payload.action === 'plan-apply' && failApply) return reply({error: '用户名已变化'}, false);
      if (payload.action.startsWith('plan-')) return reply(alterReply(planReply(payload)));
      return reply(data);
    };
  },
});
const {window} = dom;
const {document} = window;
const node = id => document.getElementById(id);

async function until(condition, reason) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(reason);
}
function change(id, value) {
  const element = node(id);
  const input = element.tagName === 'INPUT';
  const prototype = input ? window.HTMLInputElement.prototype : window.HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
  element.dispatchEvent(new window.Event(input ? 'input' : 'change', {bubbles: true}));
}

async function verify() {
  const cards = () => [...document.querySelectorAll('#user-media article')];
  const button = label => [...document.querySelectorAll('#user-list button')].find(button => button.textContent === label);
  await until(() => node('user-create') && !node('user-create').disabled, 'user workspace starts');
  assert(node('user-plan').disabled);
  change('media-search', 'C:\\pics');
  await until(() => cards().length === 1 && cards()[0].textContent.includes(photo.title), 'Windows path search');
  change('media-search', '');
  change('user-filter', 'unassigned');
  change('media-kind', '电影');
  await until(() => cards().length === 1 && cards()[0].textContent.includes(movie.title), 'owner and kind filters');
  node('user-reset').click();
  await until(() => cards().length === 2, 'reset filters');
  button('改名').click();
  await until(() => node('user-editor').open, 'rename opens the dialog');
  change('user-name', '张三改名');
  node('user-editor-save').click();
  await until(() => !node('user-editor').open, 'save closes rename');
  assert.deepEqual(calls[0], {action: 'rename', user_id: 'u', name: '张三改名', revision: 'r'});
  node('user-select-page').click();
  await until(() => node('user-selected').textContent.includes('已勾选 2'), 'batch selection');
  assert(node('user-assign').disabled, 'picking items must not default to clearing their owner');
  assert(node('user-plan').disabled);
  assert.match(node('user-selected').textContent, /1 项未分配/);
  node('user-assign').click();
  assert.equal(calls.length, 1);
  change('assign-user', 'u');
  await until(() => !node('user-assign').disabled, 'explicit assignment enables saving');
  node('user-assign').click();
  node('user-assign').click();
  await until(() => finishAssign && node('user-assign').disabled, 'assignment shows the waiting state');
  assert.match(node('user-assign').textContent, /正在保存 2 项/);
  assert.equal(calls.filter(call => call.action === 'assign').length, 1);
  finishAssign();
  await until(() => !node('user-assign').disabled, 'assign without clearing selection');
  assert.deepEqual(calls[1].ids, [photo.id, movie.id]);
  change('photo-layout', 'year');
  await Promise.resolve();
  node('user-plan').click();
  await until(() => node('user-plan-dialog').open || node('user-error').textContent, 'preview opens the plan');
  assert(node('user-plan-dialog').open, node('user-error').textContent || errors.join(' '));
  assert.equal(calls[2].photo_layout, 'year');
  assert.equal(calls[2].revision, 'r-saved');
  assert(node('user-plan-items').textContent.includes(photo.files[0].path));
  node('user-plan-save').click();
  node('user-plan-save').click();
  await until(() => !node('user-plan-dialog').open, 'saved plan closes the preview');
  assert.equal(calls.filter(call => call.action === 'plan-apply').length, 1);
  assert.equal(calls[3].plan_revision, 'plan-r');
  assert.equal(calls[3].targets_digest, 'digest');
  assert(node('user-notice').querySelector('a').getAttribute('href').startsWith('organize.html#user-plan='));
  failApply = true;
  node('user-plan').click();
  await until(() => node('user-plan-dialog').open, 'preview again');
  node('user-plan-save').click();
  await until(() => node('user-plan-error').textContent.includes('已变化'), 'stale plan keeps its error');
  assert(node('user-plan-save').disabled);
  assert(node('user-plan-dialog').open);
  node('user-plan-cancel').click();
  await until(() => !node('user-plan-dialog').open, 'cancel on error');
  button('删除').click();
  await until(() => node('user-delete-dialog').open, 'delete username opens confirmation');
  node('user-delete-cancel').click();
  await until(() => !node('user-delete-dialog').open, 'cancel delete');
  assert(!calls.some(call => call.action === 'delete'));
  // 104 个归属单元可一起保存。电影分段展开后共 201 个文件，分类计划需先减选。
  const photos = Array.from({length: 103}, (_, i) => ({...photo, id: 'photo:' + i,
    files: [{id: i.toString(16).padStart(64, '0'), path: 'generated/' + i + '.jpg'}]}));
  const film = {...movie, user_id: 'u', username: '张三',
    files: Array.from({length: 98}, (_, i) => ({id: (i+200).toString(16).padStart(64, '0'), path: 'generated/part-' + i + '.mp4'}))};
  data = {...data, revision: 'batch', items: [...photos, film]};
  node('user-refresh').click();
  await until(() => cards().length === 50 && !node('user-refresh').disabled, 'read new groups');
  assert.match(node('user-selected').textContent, /已勾选 0 项/);
  for (let page = 1; page <= 3; page++) {
    node('user-select-page').click();
    await until(() => node('user-selected').textContent.includes('已勾选 ' + Math.min(50 * page, 104) + ' 项'), 'select across pages');
    if (page < 3) {
      node('user-next').click();
      await until(() => node('user-page').textContent.includes('第 ' + (page + 1) + '/'), 'next page');
    }
  }
  node('user-select-page').click();
  assert.match(node('user-selected').textContent, /201 个文件/);
  assert(!node('user-assign').disabled && node('user-plan').disabled);
  const previous = calls.length;
  node('user-plan').click();
  assert.equal(calls.length, previous, 'no oversized preview request');
  change('media-kind', '照片');
  failRefresh = true;
  node('user-refresh').click();
  await until(() => node('user-error').textContent.includes('分类读取中断'), 'refresh failure');
  assert.match(node('user-selected').textContent, /104 项/);
  failRefresh = false;
  node('user-refresh').click();
  await until(() => !node('user-refresh').disabled && !node('user-error').textContent, 'refresh retry');
  assert.match(node('user-selected').textContent, /104 项.*201 个文件/);
  assert(cards().every(card => card.querySelector('input').checked));
  cards()[0].querySelector('input').click();
  await until(() => !node('user-plan').disabled, '200 files can be previewed');
  assert.match(node('user-selected').textContent, /103 项.*200 个文件/);
  node('user-plan').click();
  await until(() => node('user-plan-dialog').open, 'preview reduced selection');
  assert.deepEqual(calls.at(-1).ids, [...photos.slice(1), film].map(item => item.id));
  assert.equal(node('user-plan-items').children.length, 200);
  node('user-plan-cancel').click();
  await until(() => !node('user-plan-dialog').open, 'close 200-file plan');

  delayPreview = true;
  node('user-plan').click();
  node('user-plan').click();
  await until(() => pending.length === 1 && node('user-plan-stop'), 'slow preview can be stopped');
  assert(node('user-clear').disabled && node('user-plan').disabled);
  node('user-plan-stop').click();
  await until(() => !node('user-plan').disabled, 'cancel without waiting for old response');
  assert(pending[0].signal.aborted);
  node('user-plan').click();
  await until(() => pending.length === 2 && node('user-plan-stop'), 'new request after cancellation');
  pending[0].finish();
  await new Promise(resolve => setImmediate(resolve));
  assert(!node('user-plan-dialog').open && node('user-plan').disabled, 'late success cannot replace active request');
  node('user-plan-stop').click();
  await until(() => !node('user-plan').disabled, 'second cancel');
  pending[1].reject(Error('stale failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(node('user-error').textContent, '');
  assert.match(node('user-selected').textContent, /103 项.*200 个文件/);

  const saves = () => calls.filter(call => call.action === 'plan-apply').length;
  const before = saves();
  for (const alter of [
    result => ({...result, items: result.items.slice(1)}),
    result => ({...result, items: [result.items[1], ...result.items.slice(1)]}),
    result => ({...result, targets_digest: ''}),
  ]) {
    alterReply = alter;
    const count = pending.length;
    node('user-plan').click();
    await until(() => pending.length > count && node('user-plan-stop'), 'preview pending');
    pending[count].finish();
    await until(() => !node('user-plan').disabled &&
      node('user-error').textContent.includes('重新预览'), 'invalid preview rejected');
    assert(!node('user-plan-dialog').open && node('user-plan-save').disabled);
  }
  assert.equal(saves(), before);

  delayPreview = false;
  failApply = false;
  alterReply = result => result.saved ? {...result, ids: result.ids.slice(1)} : result;
  node('user-plan').click();
  await until(() => node('user-plan-dialog').open, 'retry valid preview');
  node('user-plan-save').click();
  await until(() => node('user-plan-error').textContent.includes('未确认'), 'incomplete save is not success');
  assert(node('user-plan-save').disabled && !node('user-notice').querySelector('a'));
  assert.equal(saves(), before + 1);
  node('user-plan-cancel').click();
  await until(() => !node('user-plan-dialog').open, 'close uncertain save');
  change('assign-user', 'unassigned');
  await until(() => node('user-assign').textContent.includes('解除'), 'explicit unassignment');
  // 电影被筛选隐藏，仍要核对跨页勾选的全部分段。异常回执和网络中断均不得当成成功。
  for (const fault of [
    new Error('连接中断'),
    result => ({...result, items: undefined}),
    result => ({...result, items: result.items.slice(0, -1)}),
    result => ({...result, items: [...result.items, result.items.at(-1)]}),
    result => ({...result, items: [...result.items.slice(0, -1), film]}),
    result => {
      result.items.at(-1).files = film.files.slice().reverse();
      return result;
    },
  ]) {
    node('user-assign').click();
    await until(() => finishAssign, 'attempt to save assignment');
    finishAssign(fault);
    await until(() => node('user-error').textContent.includes('刷新分类'), 'uncertain assignment');
    assert(!node('user-notice').textContent.includes('已保存'));
    assert(node('user-assign').disabled && node('user-plan').disabled);
    assert.match(node('user-selected').textContent, /103 项.*200 个文件/);
    node('user-assign-refresh').click();
    await until(() => !node('user-assign').disabled && !node('user-plan').disabled, 'retry after refresh');
    assert(!node('user-assign-refresh'));
    assert.equal(node('assign-user').value, 'unassigned');
  }
  node('user-assign').click();
  await until(() => finishAssign && calls.at(-1).action === 'assign', 'unassign request');
  assert.equal(calls.at(-1).user_id, '');
  assert.equal(calls.at(-1).ids.length, 103);
  finishAssign();
  await until(() => !node('user-refresh').disabled, 'unassign complete');
  assert.equal(node('assign-user').value, '', 'do not carry unassignment into the next batch');
  assert.match(node('user-selected').textContent, /103 项未分配/);
  assert(node('user-plan').disabled && node('user-assign').disabled);
  data = {...data, revision: 'mixed', items: [{...film, user_id: 'mixed', username: '归属不一致'}, photo]};
  node('user-reset').click();
  node('user-refresh').click();
  await until(() => cards().length === 2 && !node('user-refresh').disabled, 'regrouped film');
  node('user-select-page').click();
  change('media-kind', '照片');
  await until(() => cards().length === 1 && node('user-selected').textContent.includes('已勾选 2'), 'hide mixed movie');
  assert.match(node('user-selected').textContent, /1 项未分配或归属不一致/);
  assert(node('user-plan').disabled);
  assert.deepEqual(errors, []);
}

verify().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => window.close());
