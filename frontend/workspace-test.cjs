const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM, VirtualConsole} = require('jsdom');

const {organize, photos} = JSON.parse(fs.readFileSync(0, 'utf8'));
const identifier = value => value.toString(16).padStart(64, '0');
const items = Array.from({length: 201}, (_, index) => ({
  id: identifier(index + 1), name: `样例-${index + 1}.jpg`,
  path: index % 2 ? `G:\\测试\\样例-${index + 1}.jpg` : `/generated/照片/样例-${index + 1}.jpg`,
  bytes: 12, kind: '照片', state: 'pending', selectable: true, mtime: null,
  sidecars: [], duplicate_group: 1, suggested_path: `照片/样例-${index + 1}.jpg`,
}));
const groups = [
  {number: 1, sha256: 'a'.repeat(64), bytes_each: 12, redundant_logical_bytes: 2400, items},
  ...Array.from({length: 10}, (_, index) => {
    const other = items.slice(0, 2).map((item, position) => ({...item, id: identifier(300 + index * 2 + position),
      path: `/synth/video-${index}-${position}.mp4`, name: `Video ${index} ${position}`, kind: '视频'}));
    return {number: index + 2, sha256: identifier(index + 1), bytes_each: 12, redundant_logical_bytes: 12, items: other};
  }),
];
const get = (document, id) => document.getElementById(id);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, reason) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (fn()) return;
    await pause(10);
  }
  assert.fail(reason);
}

function fixture(html, route, initialJobs = [], sourceItems = items, readSettings = null) {
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error.message));
  const calls = [];
  const basket = new Set(), resultRequests = [], copyRequests = [], remainingRequests = [], mediaRequests = [], previewRequests = [], basketRequests = [], userRequests = [];
  const folderRequests = []; let delayFolders = false;
  let delayResults = false, delayBasket = false, delayUsers = false, userSnapshot = {revision:'initial',items:[],users:[]};
  let dupeLoads = 0;
  let completePreview, rejectPreview, completeStop, completeHistory, failStart;
  let operationJobs = initialJobs, delayHistory = false;
  const history = () => ({jobs:operationJobs, record_count:operationJobs.length,
    warnings:[], handled:{copy:[],trash:[]}});
  const dom = new JSDOM(html, {
    url: 'http://127.0.0.1:43210/generated/' + route, runScripts: 'dangerously', virtualConsole: console,
    beforeParse(window) {
      window.Element.prototype.scrollIntoView = () => {};
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new window.Event('close'));
      };
      window.fetch = async (path, options) => {
        const payload = options?.body ? JSON.parse(options.body) : null;
        calls.push({path, payload});
        const reply = value => ({ok: true, json: async () => value});
        if (/^api\/operations\/[a-f0-9]+\/remaining$/.test(path)) {
          return new Promise((resolve, reject) => remainingRequests.push({
            resolve:advice => resolve(reply(advice)), reject, signal:options?.signal,
          }));
        }
        switch (path) {
          case 'api/media':
            return reply({available: true, ids_by_path: Object.fromEntries(sourceItems.map(item => [item.path, item.id]))});
          case 'api/organization':
            if(delayFolders && ['folder-preview','folder-apply'].includes(payload?.action))return new Promise((resolve,reject)=>folderRequests.push({payload,signal:options.signal,resolve:value=>resolve(reply(value)),reject}));
            if(payload?.action==='folder-preview')return reply({folder:payload.folder,revision:'r',
              changed_count:payload.ids.length,reset_count:payload.ids.length,
              items:sourceItems.filter(item=>payload.ids.includes(item.id)).map(item=>({id:item.id,path:item.path,before:item.suggested_path,after:payload.folder+'/'+item.name,changed:true}))});
            return reply({revision:'initial', items:sourceItems, counts: {total: sourceItems.length, pending: sourceItems.length, include: 0, hold: 0}, folder_count: 1, review: {blocked: 0}});
          case 'api/photos':
            return reply({items: sourceItems.filter(item => item.kind === '照片').map(item => ({...item, month: '2026/11', preview: 'previews/sample.png'}))});
          case 'api/users':
            if(delayUsers)return new Promise((resolve,reject)=>userRequests.push({payload,resolve:value=>resolve(reply(value)),reject}));
            return reply(userSnapshot);
          case 'api/changes':
            return reply({message: '没有前次扫描', items: []});
          case 'api/roots':
            return reply({roots: []});
          case 'api/operations':
            if (delayHistory) return new Promise(resolve => {
              completeHistory = () => {delayHistory = false; resolve(reply(history()));};
            });
            return reply(history());
          case 'api/operations/start':
            return new Promise((resolve, reject) => {failStart = () => reject(Error('模拟提交连接中断'));});
          case 'api/operations/stop':
            delayHistory = true;
            return new Promise((resolve, reject) => {
              completeStop = succeeds => {
                if (!succeeds) return reject(Error('停止请求连接中断'));
                operationJobs = operationJobs.map(job => ({...job, stop_requested:true}));
                resolve(reply({stopped:true}));
              };
            });
          case 'api/media/action':
            return new Promise((resolve, reject) => mediaRequests.push({
              payload, resolve:() => resolve(reply({message:'已请求系统打开'})), reject,
            }));
          case 'api/organized-results/action':
            return new Promise((resolve, reject) => copyRequests.push({
              payload, resolve:() => resolve(reply({opened:true})), reject,
            }));
          case 'api/organized-results':
            if (delayResults) return new Promise((resolve, reject) => resultRequests.push({
              resolve:data => resolve(reply(data)), reject,
            }));
            return reply({items:[], message:'生成样例记录'});
          case 'api/organize-settings':
            return reply(readSettings ? await readSettings() : {destination: '', all_batches: false, revision:'r1'});
          case 'api/duplicates':
            if (++dupeLoads === 1) return {ok: false, json: async () => ({error: '临时读取失败'})};
            return reply({groups, warnings: [], counts: {groups: 11, files: 221, redundant_logical_bytes: 2520}});
          case 'api/storage':
            return reply({logical_bytes: 2412, duplicate_logical_bytes: 2400, hardlink_references: 0, warnings: [],
              roots: [], kinds: [], photo_months: [], folders: [], largest: sourceItems.slice(0, 100), largest_limit: 100});
          case 'api/basket':
            if (delayBasket) return new Promise((resolve,reject)=>basketRequests.push({payload,resolve:value=>resolve(reply(value)),reject}));
            if (payload?.action === 'add') for (const id of payload.ids) basket.add(id);
            return reply({ids: [...basket], limit: 200});
          case 'api/operations/preview':
          case 'api/operations/quick-preview':
            return new Promise((resolve, reject) => {
              rejectPreview = reject;
              completePreview = value => resolve(reply(value || {mode: 'trash', token: 'test-only', bytes: payload.ids.length * 12,
                items: sourceItems.filter(item => payload.ids.includes(item.id)), skipped: []}));
              previewRequests.push({resolve:completePreview, reject});
            });
          default:
            throw Error('Unexpected API ' + path);
        }
      };
    },
  });
  return {dom, errors, calls, folderRequests, deferFolders:()=>{delayFolders=true;}, userRequests, setUsers:value=>{userSnapshot=value;}, deferUsers:()=>{delayUsers=true;}, basketRequests, deferBasket:()=>{delayBasket=true;}, resultRequests, copyRequests, remainingRequests, mediaRequests, previewRequests, failPreview:message=>rejectPreview(Error(message)), deferResults:() => {delayResults = true;}, finish: preview => completePreview(preview),
    failStart:() => failStart(), stop:succeeds => completeStop(succeeds), updateJobs:jobs => {operationJobs = jobs;},
    finishHistory:() => {assert(completeHistory); completeHistory(); completeHistory = null;},
    waitingHistory:() => Boolean(completeHistory)};
}
function change(window, element, value) {
  const input = element.tagName === 'INPUT';
  const prototype = input ? window.HTMLInputElement.prototype : window.HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value);
  element.dispatchEvent(new window.Event(input ? 'input' : 'change', {bubbles: true}));
}

async function verifyDuplicates() {
  const {dom, errors, calls, finish} = fixture(organize, 'organize.html#duplicates');
  const {document} = dom.window;
  const node = id => get(document, id);
  const textButton = label => [...document.querySelectorAll('#duplicate-groups button')].find(button => button.textContent === label);
  try {
    assert(node('duplicate-panel').open, 'Direct duplicate link opens the React panel immediately');
    await until(() => node('duplicate-retry'), 'retry shown on temporary failure');
    assert.match(node('duplicate-summary').textContent, /临时读取失败/);
    node('duplicate-retry').click();
    await until(() => document.querySelectorAll('.duplicate-group').length === 10, 'first duplicate page');
    node('duplicate-next').click();
    await until(() => document.querySelectorAll('.duplicate-group').length === 1, 'second duplicate page');
    change(dom.window, node('duplicate-search'), 'G:\\测试');
    await until(() => node('duplicate-page').textContent.includes('第 1/1'), 'search resets duplicate page');
    const preview = () => textButton('预览清理其余副本');
    assert(preview().disabled, 'Require an explicit keeper');
    document.querySelector('[aria-label="选作本组保留项 样例-1.jpg"]').click();
    assert(preview().disabled, 'Require expanding all members');
    for (const expected of [100, 150, 200, 201]) {
      [...document.querySelectorAll('#duplicate-groups button')].find(button => button.textContent.startsWith('再显示')).click();
      await until(() => document.querySelectorAll('.duplicate-member').length === expected, 'expand each chunk');
    }
    await until(() => !preview().disabled, 'keeper and all members visible');
    preview().click();
    preview().click();
    const requests = calls.filter(call => call.path === 'api/operations/preview');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].payload.ids.length, 200);
    assert(!requests[0].payload.ids.includes(items[0].id));
    finish();
    await until(() => node('execution').open && !dom.window.eval('saving'), 'existing confirmation opens once');
    assert(node('execution-start').disabled, 'the operation still requires confirmation');
    assert(node('execution-items').textContent.includes(items[0].path));
    node('execution-next').click();
    assert(node('execution-items').textContent.includes(items[0].path), 'retained file stays visible on the next confirmation page');
    node('execution-cancel').click();
    assert(!node('execution').open);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyCancelledDuplicateReview() {
  const source = [...items, ...groups.slice(1).flatMap(group => group.items)];
  const ui = fixture(organize, 'organize.html#duplicates', [], source);
  const {dom, calls, errors, previewRequests} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const articles = () => [...document.querySelectorAll('.duplicate-group')];
  const preview = group => [...group.querySelectorAll('button')].find(button => button.textContent === '预览清理其余副本');
  try {
    await until(() => node('duplicate-retry'), 'retry generated duplicate load');
    node('duplicate-retry').click();
    await until(() => articles().length === 10, 'photo and video duplicate groups ready');
    const photoGroup = articles()[0], videoGroup = articles()[1];
    // 在主清单跨三页勾选后，单独核对 201 张照片，再切到两段视频。
    const run = code => dom.window.eval(code);
    run('selected=new Set(data.items.slice(0,104).map(item=>item.id));browse.risk="selected";page=2;render()');
    const picks = Array.from(run('selected'));
    const unchanged = () => {
      assert.equal(run('selected.size'),104,'independent duplicate preview replaced the main batch');
      assert.deepEqual(Array.from(run('selected')),picks);
      assert.equal(run('browse.risk'),'selected');
      assert.equal(run('page'),2);
    };
    for (const count of [100, 150, 200, 201]) {
      [...photoGroup.querySelectorAll('button')].find(button => button.textContent.startsWith('再显示')).click();
      await until(() => photoGroup.querySelectorAll('.duplicate-member').length === count, 'expand photo group');
    }
    photoGroup.querySelector('[aria-label="选作本组保留项 样例-1.jpg"]').click();
    await until(() => !preview(photoGroup).disabled, 'photo keeper chosen');
    preview(photoGroup).click();
    assert.equal(previewRequests.length, 1);
    assert.equal(calls.filter(call => call.path === 'api/operations/preview')[0].payload.ids.length, 200);
    node('execution-cancel').click();
    const keeper = videoGroup.querySelector('[aria-label="选作本组保留项 Video 0 0"]');
    await until(() => !keeper.disabled, 'cancel releases review before old response');
    unchanged();
    keeper.click();await until(() => !preview(videoGroup).disabled, 'video keeper remains available');
    preview(videoGroup).click();assert.equal(previewRequests.length, 2);
    assert.deepEqual(calls.filter(call => call.path === 'api/operations/preview')[1].payload.ids, [groups[1].items[1].id]);

    previewRequests[0].reject(Error('旧照片组磁盘断连'));
    await pause(20);
    assert(node('execution').open && node('execution-error').textContent.includes('正在核对'));
    assert(node('error').hidden && !photoGroup.querySelector('.error'));
    previewRequests[1].reject(Error('当前视频组磁盘断连'));
    await until(() => videoGroup.querySelector('.error') && !preview(videoGroup).disabled, 'only current group receives failure');
    assert(videoGroup.querySelector('.error').textContent.includes('当前视频组磁盘断连'));
    assert(!photoGroup.querySelector('.error'));
    assert.equal(keeper.getAttribute('aria-pressed'), 'true');
    unchanged();

    preview(videoGroup).click();previewRequests[2].resolve();
    await until(() => node('execution').open && !dom.window.eval('saving'), 'video retry reaches confirmation');
    assert(node('execution-items').textContent.includes(groups[1].items[1].path));
    assert(!node('execution-confirm').checked && node('execution-start').disabled);
    node('execution-cancel').click();
    unchanged();
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyWorkspace() {
  const {dom, errors, calls, finish} = fixture(photos, 'photos.html');
  const {document} = dom.window;
  const node = id => get(document, id);
  try {
    await until(() => document.querySelectorAll('#photo-wall .photo-card').length === 50 &&
      !document.querySelector('#photo-wall input').disabled, 'photo route shows interactive cards');
    assert.equal(node('rows').children.length, 0, 'the hidden table is not rendered');
    const card = document.querySelector('#photo-wall .photo-card');
    card.querySelector('input').click();
    await until(() => node('selection').textContent.includes('已勾选 1'), 'React selection is reflected in the operation toolbar');
    assert(card.querySelector('input').checked, 'selection remains checked after the toolbar updates');
    card.querySelector('.photo-preview-button').click();
    assert(node('picture-viewer').open, 'preview enters the photo viewer');
    node('picture-viewer').close();
    card.querySelector('[data-trash-id]').click();
    const preview = calls.filter(call => call.path === 'api/operations/preview');
    assert.deepEqual(preview.map(call => call.payload.ids), [[items[0].id]]);
    finish();
    await until(() => node('execution').open && !dom.window.eval('saving'), 'single photo goes through confirmation');
    node('execution-cancel').click();
    node('advanced-options').open = true;
    node('storage-panel').open = true;
    await until(() => node('storage-page'), 'storage data loads on opening');
    change(dom.window, node('storage-view'), 'largest');
    await until(() => document.querySelectorAll('.storage-row').length === 20, 'largest list is paginated');
    node('storage-next').click();
    await until(() => node('storage-page').textContent.includes('第 2/5'), 'next storage page');
    const add = document.querySelector('.storage-row [aria-label^="加入候选篮"]');
    add.click();
    await until(() => add.textContent === '已在候选篮', 'adding from the storage list reflects the persisted candidate');
    assert.equal(calls.filter(call => call.path === 'api/basket' && call.payload?.action === 'add').length, 1);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    change(dom.window, node('view-mode'), 'list');
    await until(() => node('rows').children.length === 50, 'switching to table renders React rows');
    assert.equal(node('photo-wall').children.length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyResultNavigation() {
  const ui = fixture(organize, 'organize.html');
  const {dom, calls, errors, resultRequests} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const copied = items.slice(0, 65).map(item => ({...item, target:'/copies/旅行/' + item.name,
    folder:'/copies/旅行', result_parts:['/copies','旅行'], can_open:true}));
  const result = message => ({items:copied, message});
  try {
    await until(() => !node('organized-refresh').disabled &&
      node('organized-message').textContent.includes('生成样例记录'), 'initial result load');
    ui.deferResults();
    node('organized-refresh').click();
    await until(() => resultRequests.length === 1, 'manual result refresh');
    assert(node('organized-refresh').disabled);
    assert(node('organized-message').textContent.includes('正在读取'));
    resultRequests[0].resolve(result('已读取样例'));
    await until(() => document.querySelectorAll('#organized-items article').length === 50, 'copied photo cards');
    document.querySelector('#organized-folders button').click();
    document.querySelector('#organized-folders button').click();
    node('organized-next').click();
    assert(node('organized-page').textContent.includes('2/2'));
    const ancestor = document.querySelector('#organized-breadcrumbs button');
    ancestor.focus();
    const stale = dom.window.eval('refreshOrganizedResults()');
    const fresh = dom.window.eval('refreshOrganizedResults()');
    await until(() => resultRequests.length === 3, 'overlapping background refreshes');
    resultRequests[2].resolve(result('最新记录'));
    await fresh;
    assert.equal(document.querySelector('#organized-breadcrumbs button'), ancestor);
    assert.equal(document.activeElement, ancestor);
    assert(node('organized-page').textContent.includes('2/2'));
    assert.equal(document.querySelectorAll('#organized-items article').length, 15);
    resultRequests[1].resolve({items:[], message:'旧空结果'});
    await stale;
    assert(node('organized-message').textContent.includes('最新记录'));
    assert.equal(document.querySelectorAll('#organized-items article').length, 15);
    const failed = dom.window.eval('refreshOrganizedResults()');
    resultRequests[3].reject(Error('模拟断连'));
    await failed;
    assert(node('organized-message').textContent.includes('模拟断连'));
    assert(!node('organized-refresh').disabled);
    assert(node('organized-page').textContent.includes('2/2'));
    assert.equal(document.querySelectorAll('#organized-items article').length, 15);
    assert.equal(calls.filter(call => call.path === 'api/organized-results/action').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyOrganizedCopyCards() {
  const ui = fixture(organize, 'organize.html');
  const {dom, errors, resultRequests, copyRequests} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const copied = items.slice(0, 65).map((item, index) => ({...item, id:'copy-' + index,
    target:'/copies/旅行/' + item.name, folder:'/copies/旅行', result_parts:['/copies','旅行'], can_open:true}));
  copied[1] = {...copied[1], kind:'视频', name:'样例-2.mp4', path:'/generated/video.mp4',
    target:'/copies/旅行/样例-2.mp4', bytes:100 * 1024 ** 3};
  const result = {items:copied, message:'生成的照片和视频副本'};
  const card = id => document.querySelector('[data-organized-id="' + id + '"]');
  const action = (id, name) => card(id).querySelector('[data-copy-action="' + name + '"]');
  try {
    await until(() => !node('organized-refresh').disabled &&
      node('organized-message').textContent.includes('生成样例记录'), 'result browser ready');
    ui.deferResults();
    node('organized-refresh').click();
    resultRequests[0].resolve(result);
    await until(() => card('copy-0') && card('copy-1'), 'React copy cards ready');
    assert(card('copy-1').textContent.includes('100.00 GB'));
    const photo = card('copy-0'), image = photo.querySelector('img');
    assert(image && image.getAttribute('src') === 'previews/sample.png');
    image.dispatchEvent(new dom.window.Event('error'));
    await until(() => photo.querySelector('.photo-placeholder'), 'broken preview has a visible fallback');
    assert(photo.textContent.includes('预览读取失败'));
    const play = action('copy-1', 'open');
    play.focus();
    play.click();
    play.click();
    assert(play.disabled && play.textContent.includes('正在打开'));
    assert.equal(copyRequests.length, 1);
    assert.deepEqual(copyRequests[0].payload, {id:'copy-1', action:'open'});
    const refreshing = dom.window.eval('refreshOrganizedResults()');
    resultRequests[1].resolve(result);
    await refreshing;
    assert.equal(action('copy-1', 'open'), play);
    assert.equal(document.activeElement, play);
    assert.equal(card('copy-0'), photo);
    assert(photo.querySelector('.photo-placeholder'));
    node('organized-next').click();
    node('organized-previous').click();
    assert(action('copy-1', 'open').disabled);
    action('copy-1', 'open').click();
    assert.equal(copyRequests.length, 1);
    copyRequests[0].resolve();
    await until(() => !action('copy-1', 'open').disabled, 'video launch unlocks after completion');

    action('copy-0', 'open').click();
    card('copy-0').querySelector('.photo-preview-button').click();
    assert(node('picture-viewer').open);
    const viewerActions = [...document.querySelectorAll('#picture-body [data-copy-id]')];
    assert(viewerActions.length === 2 && viewerActions.every(button => button.disabled));
    viewerActions[0].click();
    viewerActions[1].click();
    assert.equal(copyRequests.length, 2);
    assert.deepEqual(copyRequests[1].payload, {id:'copy-0', action:'open'});
    node('picture-close').click();
    copyRequests[1].reject(Error('模拟副本已移走'));
    await until(() => !action('copy-0', 'open').disabled, 'failed photo launch can be retried');
    assert(node('error').textContent.includes('模拟副本已移走'));

    dom.window.eval('error()');
    action('copy-0', 'open').click();
    node('organized-next').click();
    copyRequests[2].reject(Error('旧页面的错误'));
    await pause(20);
    assert(node('error').hidden, 'off-page action errors do not replace the current feedback');
    assert(node('organized-page').textContent.includes('2/2'));
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyCancellablePreviewWait() {
  const ui = fixture(photos, 'photos.html');
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  try {
    await until(() => document.querySelector('#photo-wall input')?.disabled === false, 'photo list ready');
    dom.window.eval('selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    const before = dom.window.eval('JSON.stringify([...selected])');
    node('trash-files').click();
    assert(node('execution').open, 'slow checks show the React dialog immediately');
    assert(node('execution-error').textContent.includes('正在核对'));
    assert(node('execution-help').textContent.includes('后台只读核对可能继续'));
    assert(node('execution-confirm').disabled && node('execution-start').disabled);
    assert.equal(node('execution-cancel').textContent, '取消等待');
    node('execution-cancel').click();
    assert(!node('execution').open && !dom.window.eval('saving'));
    ui.finish();
    await pause(20);
    assert(!node('execution').open, 'cancelled late success cannot reopen the modal');
    assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);

    node('trash-files').click();
    const cancel = new dom.window.Event('cancel', {cancelable:true});
    node('execution').dispatchEvent(cancel);
    assert(cancel.defaultPrevented && !node('execution').open);
    ui.failPreview('旧请求连接中断');
    await pause(20);
    assert(node('error').hidden, 'old error is ignored after Escape');

    node('trash-files').click();
    ui.failPreview('模拟磁盘断连');
    await until(() => !node('execution').open && !dom.window.eval('saving'), 'failed check releases controls');
    assert(node('error').textContent.includes('模拟磁盘断连'));
    assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);
    // 用相同数量的错误结果和跨页缺项重放预览，不允许确认或丢掉原勾选。
    const batch = items.slice(0,200);
    for (const wrong of [
      {items:batch.slice(0,199), bytes:199*12},
      {items:[...batch.slice(0,199), items[200]]},
      {items:[...batch.slice(0,199), {...batch[199], path:items[200].path}]},
      {items:[...batch.slice(0,199), batch[0]]},
      {mode:'copy'}, {bytes:1}, {token:' '},
    ]) {
      node('trash-files').click();
      ui.finish({mode:'trash',token:'mismatch',items:batch,bytes:200*12,...wrong});
      await until(() => !dom.window.eval('saving'), 'check completed');
      assert(!node('execution').open && !dom.window.eval('executionPreview'), 'invalid preview must not be confirmable');
      assert(node('error').textContent.includes('清单'));
      assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);
      node('execution-start').click();
    }
    node('trash-files').click();
    ui.finish();
    await until(() => node('execution').open && !dom.window.eval('saving'), 'explicit retry reaches confirmation');
    assert(!node('execution-confirm').checked && node('execution-start').disabled);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyPendingSubmission() {
  const ui = fixture(photos, 'photos.html');
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  try {
    await until(() => document.querySelector('#photo-wall input')?.disabled === false, 'photo selection ready');
    document.querySelector('#photo-wall input').click();
    document.querySelector('#photo-wall [data-trash-id]').click();
    ui.finish();
    await until(() => node('execution').open && !dom.window.eval('saving'), 'single-photo confirmation');
    node('execution-confirm').click();
    assert(!node('execution-start').disabled);
    node('execution-start').click();
    node('execution-start').click();
    assert(node('execution-start').disabled);
    assert(node('execution-start').textContent.includes('正在提交'));
    await dom.window.eval('refreshOperations()');
    dom.window.eval('saving=false; syncBrowseControls()');
    node('execution-confirm').dispatchEvent(new dom.window.Event('change'));
    await node('execution-start').onclick();
    assert(node('execution-start').disabled);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 1);
    assert(node('execution-cancel').disabled);
    for (let index = 0; index < 3; index++) {
      const key = new dom.window.KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true, repeat:index > 0});
      document.body.dispatchEvent(key);
      assert(key.defaultPrevented, 'pending submission blocks repeated native Escape');
    }
    const cancel = new dom.window.Event('cancel', {cancelable:true});
    node('execution').dispatchEvent(cancel);
    assert(cancel.defaultPrevented && node('execution').open);
    ui.failStart();
    await until(() => !node('execution').open && !dom.window.eval('saving'), 'uncertain submission releases the dialog');
    assert.equal(dom.window.eval('selected.size'), 1);
    assert(node('error').textContent.includes('启动请求未确认'));
    assert.equal(node('execution-start').textContent, '确认执行');
    await node('execution-start').onclick();
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 1);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyExternalBatchConfirmation() {
  const ui = fixture(photos, 'photos.html');
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const job = {id:'b'.repeat(24), mode:'copy', status:'external_running', total:1,
    items:[], planned_items:[{path:'/generated/other.mp4', target:'/copies/other.mp4', bytes:12}]};
  const trashButton = () => document.querySelector('#photo-wall [data-trash-id]');
  async function openPreview() {
    // The photo wall commits separately from the operation history and dialog.
    await until(() => trashButton()?.disabled === false, 'photo preview action re-enabled');
    const index = ui.previewRequests.length;
    trashButton().click();
    assert.equal(ui.previewRequests.length, index + 1, 'one fresh preview per enabled click');
    ui.previewRequests[index].resolve();
    await until(() => node('execution').open && !dom.window.eval('saving'), 'React confirmation ready');
  }
  try {
    await until(() => document.querySelector('#photo-wall input')?.disabled === false, 'photo row ready');
    document.querySelector('#photo-wall input').click();
    await openPreview();
    node('execution-confirm').click();
    assert(!node('execution-start').disabled);
    ui.updateJobs([job]);
    await dom.window.eval('refreshOperations()');
    assert(node('execution-start').disabled && node('execution-confirm').disabled);
    assert(node('execution-error').textContent.includes('当前清单暂不能提交'));
    await until(() => trashButton()?.disabled, 'external operation blocks new photo previews');
    assert(!node('execution-cancel').disabled);
    node('execution-cancel').click();
    assert(!node('execution').open);
    assert.equal(dom.window.eval('selected.size'), 1);

    ui.updateJobs([]);
    await dom.window.eval('refreshOperations()');
    await openPreview();
    assert(!node('execution-confirm').checked);
    ui.updateJobs([job]);
    await dom.window.eval('refreshOperations()');
    const key = new dom.window.KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true});
    document.body.dispatchEvent(key);
    assert(!key.defaultPrevented, 'an external batch allows native Escape');
    const escape = new dom.window.Event('cancel', {cancelable:true});
    node('execution').dispatchEvent(escape);
    assert(escape.defaultPrevented && !node('execution').open);
    assert.equal(dom.window.eval('selected.size'), 1);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.equal(calls.filter(call => call.path === 'api/operations/stop').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyLargeConfirmation() {
  const ui = fixture(organize, 'organize.html');
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const files = Array.from({length:5000}, (_, index) => ({
    id:identifier(index+1), bytes:Math.floor(100 * 1024 ** 3 / 5000) + Number(index < (100 * 1024 ** 3) % 5000),
    path:'/generated/' + index + (index % 2 ? '.mp4' : '.jpg'),
    target:'/copies/' + (index % 2 ? '电影/样例/' : '照片/2026/11/') + index,
    relative:(index % 2 ? '电影/样例/' : '照片/2026/11/') + index,
    role:index % 2 ? '视频' : '照片',
  }));
  let walks = 0;
  Object.defineProperty(files, Symbol.iterator, {value:function* () {
    walks++;
    yield* Array.prototype.values.call(this);
  }});
  files.map = () => {throw Error('a confirmation page traversed every file');};
  const skipped = Array.from({length:151}, (_, index) => ({path:'/skipped/' + index, reason:'模拟磁盘断连'}));
  try {
    await until(() => !node('quick-preview').disabled, 'copy preview can be requested');
    change(dom.window,node('quick-destination'),'/copies');
    node('quick-all-batches').click();
    node('quick-preview').click();
    await until(() => calls.some(call => call.path === 'api/operations/quick-preview'), 'quick preview request');
    ui.finish({mode:'copy', quick:true, destination:'/copies', bundle:false, bundle_kind:null, queue:true, batch_count:25, items:files, skipped,
      groups:[{notes:['请核对样例日期']}], bytes:100 * 1024 ** 3, token:'generated-only'});
    await until(() => node('execution').open && !dom.window.eval('saving'), 'large confirmation opens');
    const initialWalks = walks;
    assert(initialWalks > 0);
    assert(node('execution-summary').textContent.includes('100.00 GB'));
    assert(node('execution-items').textContent.includes('自动执行 25 批'));
    assert(node('execution-items').textContent.includes('视频'));
    assert(node('execution-items').textContent.includes('照片'));
    assert(node('execution-start').disabled);
    assert.equal(node('execution-items').querySelectorAll('div.path').length, 200);
    node('execution-items').scrollTop = 300;
    node('execution-next').click();
    assert.equal(node('execution-items').scrollTop, 0);
    assert.equal(walks, initialWalks, 'paging reuses the summary');
    for (let page = 2; page < 52; page++) node('execution-next').click();
    assert(node('execution-page').textContent.includes('52/52'));
    assert(node('execution-items').textContent.includes('/skipped/150'));
    assert(node('execution-items').textContent.includes('模拟磁盘断连'));
    assert.equal(node('execution-items').querySelectorAll('div.path').length, 51);
    assert.equal(walks, initialWalks);
    assert(node('execution-next').disabled);
    node('execution-cancel').click();
    assert(!node('execution').open);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyOperationProgress() {
  const planned = items.map(item => ({...item, target:item.path + '.copy'}));
  planned[0] = {...planned[0], bytes:100 * 1024 ** 3};
  const job = {id:'a'.repeat(24), mode:'copy', quick:true, queue:true, completed_batches:0,
    batch_count:2, total:201, status:'running', planned_items:planned,
    items:[{...planned[0], status:'processing', phase:'copying', processed_bytes:1024}]};
  const ui = fixture(organize, 'organize.html', [job]);
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const button = label => [...document.querySelectorAll('#operations button')].find(b => b.textContent === label);
  const refresh = async () => {
    const count = calls.filter(call => call.path === 'api/operations').length;
    node('refresh-operations').click();
    await until(() => calls.filter(call => call.path === 'api/operations').length > count, 'operation history request');
    await pause(20);
  };
  try {
    await until(() => button('安全停止整个整理任务'), 'operation card ready');
    assert(node('operations').textContent.includes('100.00 GB'), 'large-file size is retained');
    assert(node('operations').textContent.includes('正在复制'), 'active large-file transfer is visible');
    const rows = [...document.querySelectorAll('#operations pre')];
    const first = rows.find(row => row.textContent.includes(planned[1].path));
    const selection = dom.window.getSelection(), range = document.createRange();
    range.selectNodeContents(first);
    selection.addRange(range);
    const selectedText = selection.toString();
    await refresh();
    assert(first.isConnected, 'poll keeps the file row attached');
    assert.equal(selection.toString(), selectedText, 'poll retains selected path text');
    assert.equal(document.querySelectorAll('#operations pre').length, 51);
    const search = document.querySelector('#operations input[type="search"]');
    const filter = document.querySelector('#operations select');
    search.focus();
    change(dom.window, search, '样例-150');
    await until(() => node('operations').textContent.includes('明细 1/201 项'), 'off-page file search');
    await refresh();
    assert.equal(document.querySelector('#operations input[type="search"]'), search);
    assert.equal(document.activeElement, search);
    assert.equal(search.value, '样例-150');
    change(dom.window, search, '');
    change(dom.window, filter, 'pending');
    await until(() => node('operations').textContent.includes('明细 200/201 项'), 'pending filter');
    await refresh();
    assert.equal(filter.value, 'pending');
    assert(node('operations').textContent.includes('明细 200/201 项'));
    change(dom.window, filter, '');
    await until(() => node('operations').textContent.includes('明细 201/201 项'), 'all-file filter');
    button('下一页明细').click();
    assert(node('operations').textContent.includes('第 2/5 页'));
    await refresh();
    assert(node('operations').textContent.includes('第 2/5 页'));
    assert.equal(document.querySelectorAll('#operations pre').length, 51);

    const stop = button('安全停止整个整理任务');
    stop.click();
    stop.click();
    assert.equal(stop.textContent, '正在提交停止请求…');
    assert(stop.disabled);
    assert.equal(calls.filter(call => call.path === 'api/operations/stop').length, 1);
    ui.updateJobs([job]);
    dom.window.eval('renderOperationCards(' + JSON.stringify({jobs:[job],warnings:[]}) + ')');
    assert(stop.disabled, 'poll cannot unlock an in-flight stop');
    ui.stop(false);
    await until(ui.waitingHistory, 'failed stop reconciles history');
    assert(stop.disabled);
    ui.finishHistory();
    await until(() => !stop.disabled, 'failed stop can be retried after reconciliation');
    assert(node('error').textContent.includes('停止请求连接中断'));

    stop.click();
    ui.stop(true);
    await until(ui.waitingHistory, 'accepted stop reconciles history');
    assert(stop.disabled);
    ui.finishHistory();
    await until(() => stop.textContent === '正在安全停止…', 'server acknowledges stop');
    assert(stop.disabled);
    assert.equal(calls.filter(call => call.path === 'api/operations/stop').length, 2);
    ui.updateJobs([{...job, status:'cancelled', stop_requested:true}]);
    await refresh();
    assert(stop.hidden);
    assert(node('operations').textContent.includes('需核对 1'));
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    ui.updateJobs([]);
    await refresh();
    assert.equal(document.querySelectorAll('#operations pre').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyWallUserControls() {
  const ui=fixture(photos,'photos.html');
  const {dom,errors,userRequests}=ui,{document}=dom.window;
  const host=()=>get(document,'wall-user-controls');
  const select=label=>host().querySelector(`[aria-label="${label}"]`);
  const button=prefix=>[...host().querySelectorAll('button')].find(node=>node.textContent.startsWith(prefix));
  const snapshot={revision:'r',users:[{id:'u',name:'张三'}],items:items.map((item,index)=>({
    id:'photo:'+index,title:item.name,kind:'照片',user_id:'',username:'未分配',files:[{id:item.id,path:item.path}]}))};
  try {
    await until(()=>button('刷新用户名')&&!button('刷新用户名').disabled,'username toolbar ready');
    ui.setUsers(snapshot);await dom.window.eval('wallUsers.load()');
    dom.window.eval('selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    const assign=select('选择归属用户名'),filter=select('按用户名筛选');
    assert(button('保存勾选项归属').disabled,'a blank owner must never remove 200 assignments');
    assert(assign.options[0].disabled);
    change(dom.window,assign,'u');filter.focus();dom.window.eval('wallUsers.update()');
    assert.equal(document.activeElement,filter);assert.equal(assign.value,'u');
    ui.deferUsers();const save=button('保存勾选项归属');save.click();save.click();
    assert.equal(userRequests.length,1);assert.equal(userRequests[0].payload.ids.length,200);
    assert.equal(userRequests[0].payload.user_id,'u');assert.equal(userRequests[0].payload.revision,'r');
    assert(save.disabled&&save.textContent==='正在保存归属…');
    dom.window.eval('wallUsers.update()');assert.equal(button('正在保存归属'),save);
    userRequests[0].reject(Error('归属版本冲突'));
    await until(()=>!button('刷新用户名').disabled,'failed save allows refresh');
    assert(save.disabled,'uncertain save requires a refresh');
    assert(host().textContent.includes('归属版本冲突'));assert.equal(dom.window.eval('selected.size'),200);
    button('刷新用户名').click();button('正在读取用户名').click();assert.equal(userRequests.length,2);
    userRequests[1].resolve({...snapshot,revision:'r2'});
    await until(()=>!save.disabled,'refresh recovers current revision');assert.equal(assign.value,'u');
    save.click();assert.equal(userRequests[2].payload.revision,'r2');
    userRequests[2].resolve({...snapshot,revision:'r3',items:snapshot.items.map((unit,index)=>index<200?{...unit,user_id:'u',username:'张三'}:unit)});
    await until(()=>!save.disabled,'assignment completes');
    assert(host().textContent.includes('已保存 200 项归属'));
    dom.window.eval('selected.add(data.items[200].id);render()');assert(save.disabled&&save.textContent.includes('201'));
    assert(host().textContent.includes('最多 200 项'));
    dom.window.eval('selected=new Set([data.items[0].id,"missing"]);render()');
    assert(save.disabled,'missing rows must not result in a partial assignment');
    dom.window.eval('selected=new Set([data.items[0].id]);render()');
    button('刷新用户名').click();
    userRequests[3].resolve({...snapshot,revision:'r4',users:[]});
    await until(()=>button('刷新用户名')&&!button('刷新用户名').disabled,'removed user refresh');
    assert.equal(assign.value,'','removed owner cannot remain selected');
    assert(save.disabled);
    change(dom.window,assign,'unassigned');
    assert(save.textContent.includes('解除'));
    save.click();
    assert.equal(userRequests[4].payload.user_id,'');
    userRequests[4].resolve({...snapshot,revision:'r5',items:snapshot.items.slice(1)});
    await until(()=>button('刷新用户名')&&!button('刷新用户名').disabled,'bad receipt permits refresh');
    assert(save.disabled && host().textContent.includes('未确认'));
    assert.equal(dom.window.eval('selected.size'),1);
    button('刷新用户名').click();
    userRequests[5].resolve({...snapshot,revision:'r6'});
    await until(()=>button('刷新用户名')&&!button('刷新用户名').disabled,'recover after incomplete response');
    change(dom.window,assign,'unassigned');
    save.click();
    userRequests[6].resolve({...snapshot,revision:'r7'});
    await until(()=>host().textContent.includes('已解除 1 项归属'),'explicit removal succeeds');
    assert(save.disabled && assign.value==='');
    assert.deepEqual(errors,[]);
  } finally {dom.window.close();}
}

async function verifyBasketControls() {
  const ui = fixture(photos, 'photos.html');
  const {dom, basketRequests, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document,id);
  try {
    await until(()=>node('basket-refresh')&&!node('basket-refresh').disabled,'React basket ready');
    dom.window.eval('data.items=data.items.map((item,index)=>({...item,kind:index%2?"视频":"照片"}));selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    ui.deferBasket();
    const add=node('basket-add');add.click();add.click();
    assert.equal(basketRequests.length,1);
    assert.equal(basketRequests[0].payload.ids.length,200);
    assert(add.disabled&&add.textContent==='正在加入…');
    assert(node('basket-summary').textContent.includes('正在保存'));
    dom.window.eval('updateBasketControls()');
    assert.equal(node('basket-add'),add);
    assert(add.disabled);
    basketRequests[0].reject(Error('模拟候选保存失败'));
    await until(()=>!add.disabled,'basket failure allows retry');
    assert.equal(dom.window.eval('selected.size'),200);
    assert(node('basket-summary').textContent.includes('模拟候选保存失败'));
    add.click();basketRequests[1].resolve({ids:items.slice(0,200).map(item=>item.id),limit:200});
    await until(()=>!node('basket-clear').disabled,'saved candidates ready');
    node('basket-refresh').click();node('basket-refresh').click();
    assert.equal(basketRequests.length,3);
    assert(node('basket-select').disabled&&node('basket-view').disabled);
    dom.window.eval('showBasket(true)');
    assert.equal(dom.window.eval('selected.size'),200,'pending refresh preserves current picks');
    basketRequests[2].resolve({ids:items.slice(0,200).map(item=>item.id),limit:200});
    await until(()=>!node('basket-select').disabled,'refresh completes');
    const enterFolder=()=>document.querySelector('#folder-browser [aria-label^="进入文件夹 "]').click();
    const ownerFilter=()=>document.querySelector('[aria-label="按用户名筛选"]');
    enterFolder();
    change(dom.window,ownerFilter(),'unassigned');
    assert.equal(dom.window.eval('visible.length'),0,'owner filter actually restricts the view');
    node('basket-view').click();
    assert.equal(dom.window.eval('visible.length'),200,'basket view clears stale folder and owner filters');
    assert.equal(ownerFilter().value,'');
    enterFolder();change(dom.window,ownerFilter(),'unassigned');
    dom.window.eval('mediaIds[data.items[0].path]="changed-identity"');
    node('basket-select').click();
    assert.equal(dom.window.eval('visible.length'),200,'all candidates remain visible for review');
    assert.equal(dom.window.eval('selected.size'),199);
    assert(!dom.window.eval('selected.has(data.items[0].id)'));
    enterFolder();change(dom.window,ownerFilter(),'unassigned');
    dom.window.eval('storageFilter("kind","视频")');
    assert.equal(dom.window.eval('visible.length'),100,'storage jump clears stale folder and owner filters');
    node('basket-select').click();
    node('basket-clear').click();node('basket-clear').click();
    assert.equal(basketRequests.length,4);
    assert.equal(basketRequests[3].payload.action,'clear');
    basketRequests[3].resolve({ids:[],limit:200});
    await until(()=>node('basket-summary').textContent.includes('0/200'),'candidate clear finishes');
    assert.equal(dom.window.eval('selected.size'),0);
    assert.equal(calls.filter(call=>call.path.startsWith('api/operations/')&&['preview','start'].some(name=>call.path.endsWith(name))).length,0);
    assert.deepEqual(errors,[]);
  } finally {dom.window.close();}
}

async function verifyWorkspaceBatchLimits() {
  const source = items.map((item,index) => ({...item, state:'include', kind:index%2?'视频':'照片'}));
  const ui = fixture(organize, 'organize.html', [], source);
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document,id);
  const run = code => dom.window.eval(code);
  try {
    await until(() => document.querySelector('#rows [data-trash-id]')?.disabled === false && run('basketReady'), 'mixed media ready');
    for(let page=0;page<5;page++) {
      if(page)node('next').click();
      node(page%2?'select-page':'select-all-current').click();
    }
    assert.equal(run('selected.size'),201);
    assert(node('trash-files').disabled && node('copy-files').disabled && node('batch-folder').disabled);
    assert(node('selection').textContent.includes('减少 1 项'));
    assert(!node('hold').disabled && !node('include').disabled,'plan status has a separate limit');
    assert(node('basket-add').disabled && node('basket-summary').textContent.includes('超出 1 项'));
    node('trash-files').click();node('copy-files').click();node('basket-add').click();
    assert(!ui.previewRequests.length && !calls.some(c=>c.path==='api/basket' && c.payload));

    await until(() => document.querySelectorAll('#rows input').length===1, 'last page ready');
    document.querySelector('#rows [data-trash-id]').click();
    assert.equal(ui.previewRequests.length,1,'single file preview stays available');
    node('execution-cancel').click();
    assert.equal(run('selected.size'),201);
    change(dom.window,node('risk'),'selected');
    for(let page=0;page<4;page++)node('next').click();
    await until(() => document.querySelectorAll('#rows input').length===1 && !document.querySelector('#rows input').disabled,'selected tail ready');
    document.querySelector('#rows input').click();
    assert.equal(run('selected.size'),200);
    assert.equal(run('visible.length'),200);
    assert.equal(run('page'),3,'last deselection should collapse the empty page');
    assert(!node('trash-files').disabled && !node('copy-files').disabled && !node('basket-add').disabled);
    run('acceptBasket({ids:[...selected].slice(0,1),limit:200});updateBasketControls()');
    assert(!node('basket-add').disabled,'a selected file already in the basket must not count twice');
    run('acceptBasket({ids:[data.items.find(item=>!selected.has(item.id)).id],limit:200});updateBasketControls()');
    assert(node('basket-add').disabled && node('basket-summary').textContent.includes('超出 1 项'));
    node('trash-files').click();
    assert.equal(calls.filter(c=>c.path==='api/operations/preview').at(-1).payload.ids.length,200);
    node('execution-cancel').click();
    assert(!calls.some(c=>c.path==='api/operations/start'));
    assert.deepEqual(errors,[]);
  } finally {dom.window.close();}
}

async function verifyFilterTransitions() {
  const source=items.map((item,i)=>({...item, kind:i?'照片':'视频'}));
  const {dom,calls,errors}=fixture(photos,'photos.html',[],source);
  const {window}=dom, node=id=>get(window.document,id);
  try {
    await until(()=>window.eval('!!data&&!saving&&!operating&&photos.size===200'),'photo filters ready');
    change(window,node('photo-month'),'2026/11');
    change(window,node('kind'),'');
    assert.equal(node('view-mode').value,'list','all media must also show videos');
    assert.equal(window.eval('visible.length'),201);
    change(window,node('photo-month'),'2026/11');
    assert.equal(window.eval('visible.length'),200);
    change(window,node('kind'),'视频');
    assert.equal(node('photo-month').value,'');
    assert(node('photo-month').disabled);
    assert.equal(window.eval('visible.length'),1);
    change(window,node('kind'),'');
    node('select-all-current').click();
    node('next').click();
    node('select-page').click();
    const search=node('search');
    const compose=value=>{
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(search,value);
      search.dispatchEvent(new window.InputEvent('input',{bubbles:true,isComposing:true}));
    };
    search.dispatchEvent(new window.CompositionEvent('compositionstart',{bubbles:true}));
    compose('yang');
    assert.equal(window.eval('selected.size'),100,'uncommitted text must not clear the selection');
    assert.equal(window.eval('page'),1);
    assert.equal(window.eval('visible.length'),201);
    compose('');
    search.dispatchEvent(new window.CompositionEvent('compositionend',{bubbles:true}));
    assert.equal(window.eval('selected.size'),100);
    change(window,search,'  ');
    assert.equal(window.eval('selected.size'),100);
    assert.equal(window.eval('page'),1,'whitespace does not change the results');
    change(window,node('sort'),'name');
    assert.equal(window.eval('selected.size'),100);
    assert(node('browse-options-summary').textContent.includes('1 项生效'));
    search.dispatchEvent(new window.CompositionEvent('compositionstart',{bubbles:true}));
    compose('样例-199');
    search.dispatchEvent(new window.CompositionEvent('compositionend',{bubbles:true}));
    assert.equal(window.eval('visible.length'),1);
    assert.equal(window.eval('selected.size'),0);
    node('select-all-current').click();
    change(window,node('risk'),'selected');
    node('clear').click();
    assert.equal(window.eval('visible.length'),0);
    assert(!node('exit-selected').hidden);
    node('exit-selected').click();
    assert.equal(window.eval('visible.length'),1);
    assert.equal(search.value,'样例-199');
    assert.equal(node('sort').value,'name');
    change(window,search,'JPG');
    node('select-all-current').click();
    change(window,search,' jpg ');
    assert.equal(window.eval('selected.size'),50);
    assert.equal(search.value,' jpg ');
    node('reset-filters').click();
    assert.equal(search.value,'');
    assert.equal(window.eval('selected.size'),0);
    assert.equal(node('browse-options-summary').textContent,'筛选与排序');
    assert(!calls.some(c=>c.path==='api/operations/start'));
    assert.deepEqual(errors,[]);
  } finally {window.close();}
}

async function verifyBrowseSelectionScope() {
  const video = {...items[0], kind:'视频', name:'生成视频.mp4', path:'G:\\生成\\video.mp4'};
  const ui = fixture(organize, 'organize.html', [], [video, ...items.slice(1)]);
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  try {
    await until(() => document.querySelector('#rows input')?.disabled === false, 'mixed list ready');
    dom.window.eval('selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    let before = dom.window.eval('JSON.stringify([...selected])');
    change(dom.window, node('sort'), 'size');
    assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);
    node('next').click();node('previous').click();
    assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);
    assert(node('selection').textContent.includes('本页 50 项（可跨页选择）'));
    change(dom.window, node('risk'), 'selected');
    change(dom.window, node('view-mode'), 'wall');
    assert.equal(dom.window.eval('selected.size'), 0, 'mixed to photo scope cannot retain hidden videos');
    assert.equal(node('risk').value,'');
    assert.equal(dom.window.eval('visible.length'),200,'photo wall must not stay in an empty selection');
    dom.window.eval('selected=new Set(data.items.filter(item=>item.kind==="照片").map(item=>item.id));render()');
    before = dom.window.eval('JSON.stringify([...selected])');
    change(dom.window, node('view-mode'), 'list');change(dom.window, node('view-mode'), 'wall');
    assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);
    change(dom.window, node('search'), '样例-1');
    assert.equal(dom.window.eval('selected.size'), 0, 'changing the actual filter still clears selection');
    dom.window.eval('selected=new Set([visible[0].id])');
    change(dom.window,node('risk'),'selected');
    change(dom.window,node('sort'),'name');
    assert.equal(dom.window.eval('selected.size'),1);
    assert.equal(dom.window.eval('visible.length'),1);
    change(dom.window,node('search'),'样例-199');
    assert.equal(node('risk').value,'');
    assert(node('notice').textContent.includes('退出“只看当前勾选”'));
    assert.equal(dom.window.eval('visible[0].name'),'样例-199.jpg');
    assert.equal(dom.window.eval('selected.size'),0);
    assert(node('trash-files').disabled);
    node('select-all-current').click();
    change(dom.window,node('risk'),'selected');
    await node('refresh').onclick();
    assert.equal(node('risk').value,'','refresh must leave the cleared selection scope');
    assert.equal(dom.window.eval('selected.size'),0);
    assert.equal(dom.window.eval('visible.length'),1);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyQuickSettings() {
  let finishRead;
  const delayed = new Promise(resolve => {finishRead=resolve;});
  const {dom,errors,calls} = fixture(organize,'organize.html',[],items,()=>delayed);
  const node = id => get(dom.window.document,id);
  try {
    await until(()=>node('quick-destination')?.disabled===false,'editable while loading settings');
    const destination = 'G:\\新目录\\副本';
    change(dom.window,node('quick-destination'),destination);
    assert(node('quick-save-settings').disabled);
    finishRead({revision:'initial',destination:'/generated/old',all_batches:true});
    await until(()=>!node('quick-save-settings').disabled,'settings loaded');
    assert.equal(node('quick-destination').value,destination);
    assert.equal(node('quick-all-batches').checked,false,'late read must not broaden the draft');
    const writes=[];
    const originalFetch=dom.window.fetch;
    dom.window.fetch=(path,options)=>{
      if(path!=='api/organize-settings')return originalFetch(path,options);
      if(!options?.body)return Promise.resolve({ok:true,json:async()=>({revision:'new',destination:'',all_batches:true})});
      return new Promise((resolve,reject)=>writes.push({payload:JSON.parse(options.body),resolve,reject}));
    };
    node('quick-save-settings').click();
    node('quick-save-settings').click();
    assert.equal(writes.length,1);
    assert(node('quick-destination').disabled && node('quick-correct').disabled);
    assert.deepEqual(writes[0].payload,{action:'preferences',destination,all_batches:false,revision:'initial'});
    writes[0].reject(Error('设置已变化'));
    await until(()=>node('quick-reload')&&!node('quick-reload').disabled,'settings can be read again');
    node('quick-reload').click();
    await until(()=>!node('quick-reload'),'updated revision');
    assert.equal(node('quick-destination').value,destination);
    node('quick-save-settings').click();
    assert.deepEqual(writes[1].payload,{...writes[0].payload,revision:'new'});
    writes[1].resolve({ok:true,json:async()=>({revision:'saved',destination,all_batches:false})});
    await until(()=>!node('quick-preview').disabled,'retry successful');
    node('quick-preview').click();
    const preview=calls.find(call=>call.path==='api/operations/quick-preview');
    assert.deepEqual(preview.payload,{destination,all_batches:false});
    assert(!calls.some(call=>call.path==='api/operations/start'));
    assert.deepEqual(errors,[]);
  } finally { dom.window.close(); }
}

async function verifyCrossPageReviewConflict() {
  const source = items.slice(0,104).map((item,index) => ({...item,kind:index%2?'视频':'照片'}));
  const {dom,errors,calls} = fixture(organize,'organize.html',[],source);
  const run = code => dom.window.eval(code);
  const node = id => get(dom.window.document,id);
  try {
    await until(()=>node('select-all-current')?.disabled===false && run('basketReady'),'review ready');
    for (let page=0;page<3;page++) {
      if (page) node('next').click();
      node('select-all-current').click();
    }
    change(dom.window,node('risk'),'selected');
    node('next').click();
    node('next').click();
    const picks = Array.from(run('selected'));
    assert.equal(picks.length,104);
    const writes = [];
    const originalFetch = dom.window.fetch;
    dom.window.fetch=(path,options)=>{
      if (path!=='api/organization') return originalFetch(path,options);
      return new Promise((resolve,reject)=>writes.push({payload:JSON.parse(options.body),resolve,reject}));
    };
    node('include').click();
    node('include').click();
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0].payload,{ids:picks,state:'include',revision:'initial'});
    assert(node('review-message').textContent.includes('正在保存 104 项'));
    assert(node('trash-files').disabled && node('clear').disabled && node('previous').disabled);
    const rows = source.map(item=>({...item}));
    rows[0].suggested_path='其他目录/更新.jpg';
    rows[51].state='hold';
    rows[103].selectable=false;
    const latest = {...run('data'),revision:'current',items:rows};
    writes[0].resolve({ok:false,status:409,json:async()=>({error:'整理计划已变化，本批未保存。',plan:latest})});
    await until(()=>!run('saving'),'stale review unlocked');
    const kept = picks.filter((_,index)=>![0,51,103].includes(index));
    assert.equal(writes.length,1,'must not replay an outdated review');
    assert.deepEqual(Array.from(run('selected')),kept);
    assert.equal(run('page'),2);
    assert.equal(run('visible.length'),101);
    assert(node('review-message').textContent.includes('本批未保存'));
    assert(node('review-message').textContent.includes('取消勾选 3 项'));
    assert(!node('include').disabled && node('copy-files').disabled);
    node('include').click();
    assert.deepEqual(writes[1].payload,{ids:kept,state:'include',revision:'current'});
    writes[1].reject(Error('临时断开'));
    await until(()=>!run('saving'),'failed review unlocked');
    assert(node('review-message').textContent.includes('临时断开'));
    assert.deepEqual(Array.from(run('selected')),kept);
    node('include').click();
    assert.deepEqual(writes[2].payload,writes[1].payload);
    const updated=rows.map(row=>kept.includes(row.id)?{...row,state:'include'}:row);
    writes[2].resolve({ok:true,json:async()=>({...latest,revision:'saved',items:updated})});
    await until(()=>!run('saving'),'review retry saved');
    assert(!node('copy-files').disabled);
    assert.deepEqual(Array.from(run('selected')),kept);
    assert.equal(run('data.items[51].state'),'hold');
    node('clear').click();
    assert(!node('review-message'));
    assert(!calls.some(call=>call.path==='api/operations/start'));
    assert.deepEqual(errors,[]);
  } finally {dom.window.close();}
}

async function verifyTargetEditor() {
  const {dom,errors} = fixture(organize,'organize.html');
  const node = id => get(dom.window.document,id);
  const edit = () => node('rows').querySelector('button[aria-label^="调整分类位置"]');
  const run = code=>dom.window.eval(code);
  try {
    await until(()=>edit()?.disabled===false,'editor ready');
    run('selected=new Set(data.items.slice(0,104).map(item=>item.id));page=2;render()');
    change(dom.window,node('risk'),'selected');
    node('next').click();
    node('next').click();
    const picks=Array.from(run('selected'));
    assert.equal(picks.length,104);
    const pending=[];
    const originalFetch=dom.window.fetch;
    dom.window.fetch=(path,options)=>{
      if(path!=='api/organization')return originalFetch(path,options);
      return new Promise((resolve,reject)=>pending.push({payload:JSON.parse(options.body),resolve,reject}));
    };
    edit().click();
    const staleRow=run('pageItems[0]');
    const target='旅行/自定义.jpg';
    change(dom.window,node('editor-target'),target);
    node('editor-save').click();
    node('editor-save').click();
    assert.equal(pending.length,1);
    assert.deepEqual(pending[0].payload,{action:'target',id:identifier(101),target,revision:'initial'});
    const cancel=new dom.window.Event('cancel',{cancelable:true});
    node('target-editor').dispatchEvent(cancel);
    assert(cancel.defaultPrevented && node('target-editor').open && node('editor-cancel').disabled);
    pending[0].reject(Error('暂时无法保存'));
    await until(()=>!node('editor-error').hidden,'path save error');
    assert.equal(node('editor-target').value,target);
    assert.equal(dom.window.document.activeElement,node('editor-target'));
    assert.deepEqual(Array.from(run('selected')),picks);
    node('editor-save').click();
    const updated={...run('data'),revision:'saved',items:items.map((item,i)=>i===100 ?
      {...item,suggested_path:target,target_edited:true}:item)};
    pending[1].resolve({ok:true,json:async()=>updated});
    await until(()=>!node('target-editor').open,'editor saved');
    assert.deepEqual(Array.from(run('selected')),picks);
    assert.equal(node('risk').value,'selected');
    assert.equal(run('page'),2);
    // 模拟弹窗关闭时旧行的 React 回调还未替换，不能把旧路径与新版本号一起提交。
    assert.equal(node('rows').querySelector('.target-path').textContent,target);
    run('workspaceMediaActions').reset({...staleRow,target_edited:true});
    assert.equal(pending.length,2,'stale reset must not submit');
    run('workspaceMediaActions').edit(staleRow);
    assert.equal(node('editor-target').value,target);
    node('editor-cancel').click();
    edit().click();
    assert.equal(node('editor-target').value,target);
    node('editor-cancel').click();
    change(dom.window,node('folder'),'照片');
    await until(()=>edit()?.getAttribute('aria-label').endsWith(' 样例-1.jpg'),'new folder page rendered');
    run('workspaceMediaActions').edit(staleRow);
    assert(!node('target-editor').open,'ignore clicks from the previous page');
    node('select-all-current').click();
    assert(run('selected.size')>1);
    const count=run('selected.size');
    edit().click();
    change(dom.window,node('editor-target'),'旅行/又一张.jpg');
    node('editor-save').click();
    assert.equal(pending[2].payload.revision,'saved');
    const changed=updated.items.map(item=>item.id===pending[2].payload.id ?
      {...item,suggested_path:pending[2].payload.target,target_edited:true}:item);
    pending[2].resolve({ok:true,json:async()=>({...updated,items:changed})});
    await until(()=>!node('target-editor').open,'moved outside current folder filter');
    assert.equal(run('selected.size'),count-1);
    assert(!run('selected').has(pending[2].payload.id));
    assert.deepEqual(errors,[]);
  } finally { dom.window.close(); }
}

async function verifyActivityFilters() {
  const source=items.map((item,index)=>({...item,kind:index%2?'视频':'照片'}));
  const {dom,calls,errors,previewRequests}=fixture(organize,'organize.html',[],source);
  const run=code=>dom.window.eval(code),node=id=>get(dom.window.document,id);
  const filter=risk=>change(dom.window,node('risk'),risk);
  try {
    await until(()=>node('rows').querySelector('input')?.disabled===false,'activity controls ready');
    const fetch=dom.window.fetch;
    const handled={copy:[],trash:[]};
    const poll=()=>run('refreshOperations()');
    let offline=false;
    dom.window.fetch=async (path,options)=>{
      if(path!=='api/operations')return fetch(path,options);
      if(offline)throw Error('模拟断线');
      return {ok:true,json:async()=>({jobs:[],record_count:0,warnings:[],handled})};
    };
    filter('remaining');
    run('workspaceMediaActions.select(visible[0],true);workspaceMediaActions.select(visible[101],true)');
    node('next').click();node('next').click();
    node('trash-files').click();
    previewRequests[0].resolve();
    await until(()=>!node('execution-confirm').disabled,'first cleanup scope ready');
    node('execution-confirm').click();
    assert(!node('execution-start').disabled);
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    assert(node('execution-start').disabled);
    await until(()=>!node('execution-start').disabled,'unchanged preview remains confirmed after refresh');
    handled.copy=[source[0].path];
    dom.window.dispatchEvent(new dom.window.Event('focus'));
    assert(node('execution-start').disabled,'refocus must lock the old confirmation during refresh');
    await until(()=>node('execution-error').textContent.includes('已变化'),'refocus invalidates a changed preview');
    assert.equal(run('visible.length'),200);
    assert.equal(run('page'),2);
    assert.deepEqual(Array.from(run('selected')),[source[101].id],'newly hidden photo must not stay in the next cleanup');
    assert(node('execution-start').disabled && !node('execution-confirm').checked,'old scope still confirmed');
    assert(node('execution-error').textContent.includes('重新预览'));
    node('execution-start').click();
    assert(!calls.some(call=>call.path==='api/operations/start'));
    node('execution-cancel').click();
    node('trash-files').click();
    assert.deepEqual(calls.filter(call=>call.path==='api/operations/preview').at(-1).payload.ids,[source[101].id]);
    node('execution-cancel').click();
    filter('copied');
    assert.equal(run('visible[0].id'),source[0].id);
    handled.copy=[source[1].path];
    await poll();
    assert.equal(run('visible[0].id'),source[1].id,'same count, different path');
    filter('trashed');
    handled.trash=[source[2].path];
    await poll();
    assert.equal(run('visible[0].id'),source[2].id);
    filter('remaining');
    assert.equal(run('visible.length'),199);
    run('workspaceMediaActions.select(visible[0],true);workspaceMediaActions.select(visible[1],true)');
    filter('selected');
    offline=true;
    await poll();
    assert(node('trash-files').disabled && run('selected.size')===2);
    offline=false;
    handled.trash=[source[0].path];
    await poll();
    assert.deepEqual(Array.from(run('visible'),item=>item.id),[source[3].id]);
    assert(!node('trash-files').disabled);
    assert.deepEqual(errors,[]);
  } finally { dom.window.close(); }
}

async function verifyWorkspaceSelectionScale() {
  await verifyActivityFilters();
  const {dom,calls,errors} = fixture(organize, 'organize.html');
  const node = id => get(dom.window.document,id);
  try {
    await until(() => dom.window.document.querySelector('#rows input')?.disabled === false, 'selection controls ready');
    let reads = 0;
    const large = Array.from({length:50000},(_,i)=>({...items[i%items.length],id:identifier(i+1),path:'generated/'+i}));
    dom.window.generated = new Proxy(large,{get(target,key){if(typeof key==='string' && /^\d+$/.test(key))reads++;return target[key];}});
    dom.window.eval('data.items=generated;selected=new Set(data.items.slice(0,104).map(item=>item.id));updateSelection()');
    reads=0;
    dom.window.eval('workspaceMediaActions.select(data.items[104],true)');
    assert(reads<1000,'one checkbox traversed the whole report: '+reads);
    assert(node('selection').textContent.includes('已勾选 105 项'));
    // 不在“只看勾选”范围时，目录预览也不应触发五万行重新筛选。
    dom.window.eval('render()');
    await until(()=>node('rows').textContent.includes('generated/0'),'generated first page ready');
    reads=0;
    const fetchForScale=dom.window.fetch;
    dom.window.fetch=async()=>({ok:false,json:async()=>({error:'模拟超时'})});
    node('rows').querySelector('button[aria-label^="调整分类位置"]').click();
    change(dom.window,node('editor-target'),'目标/样例.jpg');
    node('editor-save').click();
    await until(()=>node('editor-error')?.textContent.includes('模拟超时'),'editor failure on large report');
    node('editor-cancel').click();
    assert.equal(reads,0,'editing and retryable errors must leave the large report untouched');
    node('batch-folder').click();
    change(dom.window,node('batch-folder-input'),'目标/新目录');
    node('batch-folder-preview').click();
    await until(()=>node('batch-folder-error').textContent.includes('模拟超时'),'preview can be retried');
    node('batch-folder-cancel').click();
    assert.equal(reads,0,'batch folder preview must use the existing index');
    node('hold').click();
    await until(()=>!dom.window.eval('saving')&&node('review-message')?.textContent.includes('模拟超时'),'retryable state save');
    assert.equal(dom.window.eval('selected.size'),105);
    assert.equal(reads,0,'waiting and failed saves must not refilter 50,000 report rows');
    const stopped={id:'f'.repeat(24),mode:'trash',status:'cancelled',total:200,
      items:[],planned_items:large.slice(0,200).map(({path})=>({path,target:'回收站'}))};
    dom.window.eval('renderOperationCards('+JSON.stringify({jobs:[stopped]})+')');
    await dom.window.eval('reviewRemaining("'+stopped.id+'")');
    assert(node('operations').textContent.includes('模拟超时'));
    assert.equal(dom.window.eval('selected.size'),105);
    assert.equal(reads,0,'failed recovery traversed report rows');
    dom.window.eval('renderOperationCards({jobs:[]})');
    dom.window.fetch=fetchForScale;
    const waiting=dom.window.eval("previewOperation('trash')");
    assert(node('execution').open);
    node('execution-cancel').click();
    await waiting;
    assert.equal(reads,0,'opening and cancelling a preview must not refilter 50,000 report rows');
    assert.equal(dom.window.eval('selected.size'),105);
    // 复制大文件时，每秒只有字节进度变化。切回窗口还会同时刷新操作和候选篮。
    const transfer={path:large[0].path,target:'generated-copy/0',bytes:100*1024**3,
      status:'processing',phase:'copying',processed_bytes:0};
    const job={id:'b'.repeat(24),mode:'copy',status:'running',total:1,items:[transfer]};
    const history={jobs:[job],record_count:1,warnings:[],handled:{copy:[],trash:[]}};
    dom.window.fetch=async (path,options)=>path==='api/operations'
      ? {ok:true,json:async()=>history}:fetchForScale(path,options);
    const poll=()=>dom.window.eval('refreshOperations()');
    for(let tick=1;tick<=3;tick++){
      transfer.processed_bytes=tick*1024**3;
      await poll();
    }
    await until(()=>node('operations').textContent.includes('3.00 GB'),'live transfer progress');
    await until(()=>node('rows').querySelector('input').disabled,'active job locks picks');
    const progressReads=reads;
    history.jobs=[];
    history.handled.copy=[large[0].path];
    await dom.window.eval('Promise.all([refreshOperations(),refreshBasket()])');
    assert.deepEqual([progressReads,reads],[0,0],'progress and refocus traversed report rows');
    assert.equal(dom.window.eval('selected.size'),105);
    await until(()=>!node('rows').querySelector('input').disabled,'progress releases picks');
    assert(node('rows').textContent.includes('已有复制成功记录'));
    await dom.window.eval("mutateBasket('add',[...selected])");
    assert.equal(reads,0,'adding to the basket traversed report rows');
    change(dom.window,node('risk'),'remaining');
    assert.equal(dom.window.eval('visible.length'),49999);
    reads=0;
    await poll();
    assert.equal(reads,0,'unchanged operation filters traversed report rows');
    change(dom.window,node('risk'),'');
    dom.window.eval('selected=new Set(generated.slice(0,105).map(item=>item.id));updateSelection()');
    dom.window.fetch=fetchForScale;
    dom.window.eval('visible=generated;page=0;renderWorkspacePage()');
    reads=0;
    node('next').click();
    assert.equal(dom.window.eval('pageItems[0].id'),identifier(51));
    assert.equal(dom.window.eval('selected.size'),105);
    assert(reads<=50,'paging read outside the next 50 rows: '+reads);
    const run = code => dom.window.eval(code);
    let checks=0;
    dom.window.generatedIds = new Proxy(Object.fromEntries(large.slice(0,205).map(item=>[item.path,item.id])), {
      get(target,key){checks++;return target[key];},
    });
    run('mediaIds=generatedIds;selected=new Set([...selected].reverse());render()');
    const folderButton = () => [...node('folder-browser').querySelectorAll('button')].find(button=>button.textContent.includes('筛选结果'));
    checks=0;
    change(dom.window,dom.window.document.querySelector('[aria-label="搜索文件夹"]'),'样例');
    const folderChecks=checks;
    assert(folderButton().disabled && folderButton().textContent.includes('超过 200'));
    folderButton().click();
    assert.equal(run('selected.size'),105,'over-limit pick must not replace the selection with a partial batch');
    reads=0;
    change(dom.window,node('risk'),'selected');
    assert.equal(run('pageItems[0].id'),identifier(1),'scan order must survive reverse selection');
    node('next').click();
    node('next').click();
    await until(()=>dom.window.document.querySelectorAll('#rows input').length===5,'selected last page ready');
    dom.window.document.querySelector('#rows input').click();
    assert.equal(run('visible.length'),104);
    assert.equal(run('pageItems[0].id'),identifier(102));
    assert(folderButton().textContent.includes('104 项'));
    node('select-all-current').click();
    assert.equal(run('selected.size'),100);
    assert(node('page-label').textContent.includes('第 2/2 页'));
    assert.equal(run('pageItems[0].id'),identifier(51));
    node('clear').click();
    assert.equal(run('visible.length'),0);
    assert(folderButton().disabled && folderButton().textContent.includes('0 项'));
    run('basketIds=new Set(generated.slice(0,201).reverse().map(item=>item.id));handledTrash.add("generated/0")');
    change(dom.window,node('risk'),'basket');
    assert.equal(run('pageItems[0].id'),identifier(1));
    assert(!folderButton().disabled && folderButton().textContent.includes('200 项'));
    folderButton().click();
    assert.equal(run('selected.size'),200);
    assert.equal(run('visible[0].id'),identifier(2));
    assert.equal(run('visible.at(-1).id'),identifier(201));
    assert(reads<1000 && folderChecks<=201,'selected review read '+reads+' report rows and folder search checked '+folderChecks+' paths');
    reads=0;
    node('basket-select').click();
    assert.equal(run('selected.size'),200);
    assert.equal(run('[...selected][0]'),identifier(2),'skip trashed items and retain scan order');
    node('batch-folder').click();
    assert(node('batch-folder-dialog').open);
    assert(node('batch-folder-summary').textContent.includes('200 项'));
    node('batch-folder-cancel').click();
    assert.equal(run('selected.size'),200);
    run('selected=new Set([visible[200].id,visible[1].id]);updateSelection()');
    node('compare').click();
    assert(node('picture-viewer').open);
    assert.equal(run('pictureSequence[0].id'),identifier(2));
    assert.equal(run('pictureSequence[1].id'),identifier(201));
    node('picture-viewer').close();
    const originalFetch=dom.window.fetch;
    dom.window.fetch=async path=>({ok:true,json:async()=>({
      photo_ids:[identifier(201),identifier(2)],counts:{照片:2},items:[large[200],large[1]],skipped:[],
    })});
    // 候选篮第 1 项已有清理记录，核对从仍可用的第 2 项发起。
    await run('openBundleReview(visible[1])');
    assert(!node('bundle-review-select').disabled);
    node('bundle-review-close').click();
    dom.window.fetch=originalFetch;
    run('basketIds.clear();handledTrash.clear()');
    assert(reads<1000,'basket, folder, compare and bundle actions read '+reads+' report rows');
    dom.window.eval('data.items=data.items.slice(0,1001).map(item=>({...item,bytes:1}));selected=new Set(data.items.map(item=>item.id));updateSelection()');
    assert(node('selection').textContent.includes('1001 B'),'new report must invalidate old sizes');
    assert(node('include').disabled && node('hold').disabled && node('pending-action').disabled);
    assert(!node('clear').disabled && node('selection').textContent.includes('1000'));
    dom.window.eval('selected.delete(data.items[0].id);updateSelection()');
    assert(!node('include').disabled && !node('hold').disabled && !node('pending-action').disabled);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyBundleReviewFlow() {
  for (const video of [false,true]) {
    const kind=video?'视频':'照片';
    const source=items.slice(0,3).map(item=>({...item,kind}));
    const {dom,calls,errors}=fixture(video?organize:photos,video?'organize.html':'photos.html',[],source);
    const {window}=dom;
    const node=id=>get(window.document,id);
    const read=code=>window.eval(code);
    const selector=(video?'#rows':'#photo-wall')+' button[aria-label^="'+(video?'影片整组核对':'配套文件核对')+' "]';
    const route=(video?'api/movie-bundles/':'api/photo-bundles/')+source[0].id;
    const originalFetch=window.fetch;
    let attempts=0;
    window.fetch=async(path,options)=>{
      if(path!==route)return originalFetch(path,options);
      attempts++;
      if(attempts===1)return {ok:false,json:async()=>({error:'模拟暂时离线'})};
      const members=attempts===2?[source[1].id]:[source[1].id,source[0].id];
      return {ok:true,json:async()=>({
        ...(video?{media_kind:kind,media_ids:members,group_key:'film',grouping_revision:'v1',title:'样例影片'}
          :{photo_ids:members}),
        counts:{[kind]:2},message:'只读核对',skipped:[],items:source.slice(0,2).map(item=>({...item,label:kind})),
      })};
    };
    try {
      await until(()=>window.document.querySelector(selector)&&!read('saving||operating'),'bundle action ready');
      read('selected=new Set([data.items[2].id]);updateSelection()');
      window.document.querySelector(selector).click();
      await until(()=>node('bundle-review-retry')?.hidden===false,'retry available after a read failure');
      assert(node('bundle-review-error').textContent.includes('离线'));
      node('bundle-review-retry').click();
      await until(()=>node('bundle-review-reason')?.textContent.includes('不一致'),'wrong group explained');
      assert(node('bundle-review-select').disabled);
      node('bundle-review-select').click();
      assert.equal(read('[...selected].join()'),source[2].id);
      assert(!node('bundle-review-retry').hidden,'a mismatched group can be reloaded without leaving the dialog');
      node('bundle-review-retry').click();
      assert(node('bundle-review-dialog').open);
      await until(()=>node('bundle-review-select')?.disabled===false,'valid group can be selected');
      assert(!node('bundle-review-reason'));
      assert.equal(read('[...selected].join()'),source[2].id,'retry must not commit a new selection');
      assert(node('bundle-review-title').textContent.includes(video?'影片整组核对':'照片配套文件核对'));
      node('bundle-review-select').click();
      await until(()=>!node('bundle-review-dialog').open&&!read('saving'),'selection committed');
      assert.equal(read('[...selected].join()'),source.slice(0,2).map(item=>item.id).join());
      assert.equal(node('kind').value,kind);
      assert.equal(node('risk').value,'selected');
      assert.equal(node('view-mode').value,video?'list':'wall');
      assert.equal(read('page'),0);
      assert(node('notice').textContent.includes('替换'));
      assert.equal(attempts,video?4:3,'only movies need an edition recheck');
      assert(!calls.some(call=>call.path.startsWith('api/operations/')||call.path==='api/organization'&&call.payload));
      assert.deepEqual(errors,[]);
    } finally {window.close();}
  }
}

async function verifyFolderTreeReuse() {
  const {dom,errors} = fixture(organize,'organize.html');
  const {document} = dom.window;
  const node = id => get(document,id);
  const run = script => dom.window.eval(script);
  try {
    await until(() => document.querySelector('#rows input')?.disabled === false,'folder workspace ready');
    let reads=0, namesRead=0;
    const source=Array.from({length:5000},(_,i)=>({
      ...items[i%items.length],id:identifier(i+1),kind:i%2?'视频':'照片',
      get name(){namesRead++;return '样例-'+i;},path:'/generated/'+i,suggested_path:'分类/待核对/'+i,
      get source_folder(){reads++;return i%2?'G:\\样例\\影片':'/generated/照片';},
    }));
    dom.window.generated=source;
    run('data.items=generated;render()');
    const summary=()=>document.querySelector('#folder-browser [role="status"]').textContent;
    assert(summary().includes('照片 2500 · 视频 2500'));
    reads=0;
    change(dom.window,node('search'),'样例-499');
    assert.equal(run('visible.length'),11);
    namesRead=0;
    change(dom.window,node('search'),'样例-4999');
    assert.equal(run('visible.length'),1);
    assert(namesRead<100,'narrower search read '+namesRead+' names instead of the previous matches');
    assert.equal(reads,0,'search rebuilt unchanged folder tree');
    namesRead=0;
    change(dom.window,node('search'),' 样例-4999 ');
    assert.equal(namesRead,0,'equivalent query must not re-read rows');
    change(dom.window,node('search'),'样例-499');
    assert.equal(run('visible.length'),11,'backspace restores prior matches');
    change(dom.window,node('search'),'样例-5000');
    assert.equal(run('visible.length'),0);
    change(dom.window,node('search'),'样例-20');
    assert.equal(run('visible.length'),111,'replacing a zero-result query searches the whole scope');
    change(dom.window,node('sort'),'name');
    change(dom.window,node('search'),'样例-201');
    assert.equal(run('visible[0].name'),'样例-201','refining a search keeps natural sort order');
    run('data.items=generated.slice();data.items[0]={...generated[0],name:"样例-2010-new"};render()');
    change(dom.window,node('search'),'样例-2010');
    assert.equal(run('visible.length'),2,'same-size report replacement must include new matches');
    change(dom.window,node('search'),'');
    change(dom.window,node('kind'),'视频');
    assert(summary().includes('照片 0 · 视频 2500'));
    assert.equal(run('visible.length'),2500);
    const mode=document.querySelector('[aria-label="文件夹浏览目录"]');
    change(dom.window,mode,'target');
    const cards=()=>document.querySelector('#folder-browser .folder-grid').textContent;
    assert(cards().includes('分类'));
    run('data.items=data.items.map(item=>({...item,suggested_path:"已调整/"+item.id}));render()');
    assert(cards().includes('已调整')&&!cards().includes('分类'),'same-size plan replacement must refresh folders');
    change(dom.window,mode,'source');
    assert(cards().includes('影片'));
    // 空间统计可以跳转到前 1000 项以外的原目录。控件和实际结果必须保持一致。
    run('data.items=generated.slice(0,1001).map((item,i)=>({...item,source_folder:"/generated/"+String(i).padStart(4,"0")}));buildFolders();resetListFilters();render()');
    assert.equal(node('source-folder').options.length,1001);
    run('storageFilter("folder","/generated/1000")');
    assert.equal(node('source-folder').value,'/generated/1000');
    assert.equal(run('visible.length'),1);
    assert.equal(run('visible[0].id'),identifier(1001));
    node('reset-filters').click();
    assert.equal(node('source-folder').value,'');
    assert.equal(node('source-folder').options.length,1001);
    assert.deepEqual(errors,[]);
  } finally {dom.window.close();}
}

async function verifySharedVideoOpen() {
  const video = {...items[0], kind:'视频', name:'生成视频.mp4', path:'G:\\生成\\video.mp4'};
  const ui = fixture(organize, 'organize.html', [], [video, ...items.slice(1)]);
  const {dom, mediaRequests, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const play = () => document.querySelector('[aria-label="播放影片 生成视频.mp4"]');
  const reveal = () => document.querySelector('[aria-label="在 文件管理器 定位 生成视频.mp4"]');
  try {
    await until(() => play()?.disabled === false, 'video row ready');
    dom.window.eval('selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    const before = dom.window.eval('JSON.stringify([...selected])');
    play().click();play().click();
    assert.equal(mediaRequests.length, 1);
    node('next').click();await until(() => !play(), 'video leaves current page');
    node('previous').click();await until(() => play(), 'video row remounts');
    assert(play().disabled && reveal().disabled);
    play().click();reveal().click();assert.equal(mediaRequests.length, 1);
    mediaRequests[0].resolve();await until(() => !play().disabled, 'player request finishes');
    reveal().click();assert.equal(mediaRequests.length, 2);
    assert.equal(mediaRequests[1].payload.action, 'reveal');
    assert(reveal().textContent === '正在定位…' && play().disabled);
    mediaRequests[1].reject(Error('模拟视频磁盘断连'));
    await until(() => !play().disabled && !node('error').hidden, 'video failure unlocks retry');
    assert(node('error').textContent.includes('模拟视频磁盘断连'));
    play().click();mediaRequests[2].resolve();await until(() => !play().disabled, 'video retry finishes');
    assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifySharedOriginalOpen() {
  const ui = fixture(photos, 'photos.html');
  const {dom, mediaRequests, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const card = () => document.querySelector('#photo-wall .photo-card');
  const galleryOpen = () => card()?.querySelector('[aria-label^="打开原图 "]');
  const viewerOpen = () => [...node('picture-body').querySelectorAll('button')].find(button => !button.hasAttribute('data-trash-id'));
  try {
    await until(() => galleryOpen()?.disabled === false, 'photo actions ready');
    dom.window.eval('selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    const before = dom.window.eval('JSON.stringify([...selected])');
    galleryOpen().click();
    assert.equal(mediaRequests.length, 1);
    change(dom.window, node('view-mode'), 'list');
    await until(() => document.querySelector('#rows [aria-label^="打开照片 "]'), 'list replaces photo cards');
    let same = document.querySelector('#rows [aria-label^="打开照片 "]');
    assert(same.disabled && same.textContent === '正在打开…');
    same.click();
    node('next').click();
    await until(() => node('page-label').textContent.includes('第 2/') &&
      !document.querySelector(`[aria-label="打开照片 ${items[0].name}"]`), 'leave pending file page');
    node('previous').click();
    await until(() => node('page-label').textContent.includes('第 1/') &&
      document.querySelector(`[aria-label="打开照片 ${items[0].name}"]`), 'return to pending file page');
    same = document.querySelector('#rows [aria-label^="打开照片 "]');
    assert(same.disabled, 'remount keeps the shared request lock');

    node('advanced-options').open = true;
    node('duplicate-open').click();
    await until(() => node('duplicate-retry'), 'generated first load fails');
    node('duplicate-retry').click();
    await until(() => document.querySelector('.duplicate-member'), 'duplicate member loaded');
    const member = document.querySelector('.duplicate-member');
    assert(member.querySelector('[aria-label^="打开原图 "]').disabled);
    member.querySelector('[aria-label^="打开原图 "]').click();
    member.querySelector('.photo-preview-button').click();
    assert(node('picture-viewer').open && viewerOpen().disabled);
    assert.equal(mediaRequests.length, 1);
    mediaRequests[0].reject(Error('已离开入口的错误'));
    await until(() => !viewerOpen().disabled, 'failed request releases all surfaces');
    assert(node('error').hidden && node('picture-error').hidden);

    viewerOpen().click();
    assert.equal(mediaRequests.length, 2);
    node('picture-close').click();
    change(dom.window, node('view-mode'), 'wall');
    await until(() => galleryOpen(), 'return to photo wall');
    assert(galleryOpen().disabled, 'viewer request also locks the gallery');
    mediaRequests[1].reject(Error('关闭大图前的错误'));
    await until(() => !galleryOpen().disabled, 'closed viewer request releases gallery');
    assert(node('error').hidden);
    galleryOpen().click();
    mediaRequests[2].reject(Error('当前文件无法打开'));
    await until(() => !galleryOpen().disabled && !node('error').hidden, 'current failure stays visible and retryable');
    assert(node('error').textContent.includes('当前文件无法打开'));
    galleryOpen().click();
    mediaRequests[3].resolve();
    await until(() => !galleryOpen().disabled, 'explicit retry completes');
    assert.deepEqual(mediaRequests[3].payload, {id:items[0].id, action:'open'});
    assert.equal(dom.window.eval('JSON.stringify([...selected])'), before);
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyPhotoViewerActions() {
  const ui = fixture(photos, 'photos.html');
  const {dom, mediaRequests, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const open = () => [...node('picture-body').querySelectorAll('button')].find(button => !button.hasAttribute('data-trash-id'));
  const trash = () => node('picture-body').querySelector('[data-trash-id]');
  try {
    await until(() => document.querySelector('#photo-wall .photo-card .photo-preview-button'), 'photo cards ready');
    const card = document.querySelector('#photo-wall .photo-card');
    card.querySelector('input').click();
    card.querySelector('.photo-preview-button').click();
    const image = node('picture-body').querySelector('img'), first = open();
    first.click(); first.click();
    assert.equal(mediaRequests.length, 1);
    assert(first.disabled && first.textContent === '正在打开…');
    const next = node('picture-next');
    next.focus();
    dom.window.eval('syncBrowseControls()');
    assert.equal(document.activeElement, next, 'refresh retains keyboard navigation focus');
    assert.equal(open(), first, 'refresh retains the original-file action');
    assert.equal(node('picture-body').querySelector('img'), image, 'refresh retains the loaded photo');
    assert(open().disabled);
    node('picture-next').click();
    assert(node('picture-body').textContent.includes(items[1].path));
    mediaRequests[0].reject(Error('第一张照片已移走'));
    await pause(20);
    assert(node('picture-error').hidden, 'late original-file error cannot pollute another photo');
    node('picture-previous').click();
    open().click();
    assert.equal(mediaRequests.length, 2);
    node('picture-close').click();
    card.querySelector('.photo-preview-button').click();
    assert(open().disabled, 'reopening cannot duplicate the same pending request');
    mediaRequests[1].reject(Error('关闭前的打开错误'));
    await until(() => !open().disabled, 'failed original open allows retry');
    assert(node('picture-error').hidden, 'closed session error cannot pollute reopened photo');
    open().click();
    mediaRequests[2].resolve();
    await until(() => !open().disabled, 'original open completes');
    assert.deepEqual(mediaRequests[2].payload, {id:items[0].id, action:'open'});

    trash().click(); trash().click();
    assert.equal(calls.filter(call => call.path === 'api/operations/preview').length, 1);
    ui.failPreview('至少保留一份');
    await until(() => !node('picture-error').hidden, 'delete refusal is visible inside the viewer');
    assert(node('picture-error').textContent.includes('至少保留一份'));
    assert.deepEqual([...dom.window.eval('selected')], [items[0].id]);
    trash().click();
    node('picture-next').click();
    ui.failPreview('上一张照片的核对失败');
    await pause(20);
    assert(node('picture-error').hidden, 'late delete refusal cannot pollute another photo');
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyPhotoViewerFallback() {
  const ui = fixture(photos, 'photos.html');
  const {dom, calls, errors} = ui, {document} = dom.window;
  const node = id => get(document, id);
  const visibleFallbacks = () => [...node('picture-body').querySelectorAll('.photo-placeholder')].filter(element => !element.hidden);
  try {
    await until(() => document.querySelector('#photo-wall .photo-card img'), 'photo previews ready');
    dom.window.eval('viewPictures(data.items.slice(0,2))');
    assert(node('picture-viewer').open);
    const images = [...node('picture-body').querySelectorAll('img')];
    assert.equal(images.length, 2);
    const requestCount = calls.length;
    images[0].dispatchEvent(new dom.window.Event('error'));
    images[0].dispatchEvent(new dom.window.Event('error'));
    assert(images[0].hidden);
    assert(!images[1].hidden, 'one failed preview does not hide the other photo');
    assert.equal(visibleFallbacks().length, 1, 'repeated errors create one fallback');
    assert(visibleFallbacks()[0].textContent.includes('可打开原图'));
    assert.equal(images[0].previousElementSibling, visibleFallbacks()[0], 'fallback stays in the preview position');
    images[1].dispatchEvent(new dom.window.Event('error'));
    assert.equal(visibleFallbacks().length, 2);
    assert.equal([...node('picture-body').querySelectorAll('button')].filter(button => button.textContent === '打开原图' && !button.disabled).length, 2);
    assert.equal(calls.length, requestCount, 'preview failure does not open files or start tasks');
    node('picture-close').click();
    document.querySelector('#photo-wall .photo-card img').click();
    assert(!node('picture-body').querySelector('img').hidden, 'reopening retries the thumbnail');
    assert.equal(visibleFallbacks().length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

async function verifyBatchFolderReviewContext() {
  const ui=fixture(photos,'photos.html');const {dom,calls,errors}=ui,{document}=dom.window;
  const node=id=>get(document,id);
  try {
    await until(()=>dom.window.eval('!!data&&!saving&&!operating')&&document.querySelector('[aria-label="按用户名筛选"]'),'batch controls ready');
    dom.window.eval('selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    change(dom.window,document.querySelector('[aria-label="按用户名筛选"]'),'unassigned');
    assert.equal(dom.window.eval('visible.length'),0);
    assert.equal(node('batch-folder').textContent,'批量调整分类目录');
    node('batch-folder').click();
    assert(node('batch-folder-dialog').open);
    change(dom.window,node('batch-folder-input'),'照片/重新核对');
    node('batch-folder-preview').click();
    await until(()=>!node('batch-folder-save').disabled,'200-file directory preview ready');
    change(dom.window,node('batch-folder-input'),'照片/新目录');
    assert(node('batch-folder-save').disabled && !node('batch-folder-items').children.length);
    node('batch-folder-save').click();
    assert(!calls.some(call=>call.payload?.action==='folder-apply'));
    node('batch-folder-preview').click();
    await until(()=>!node('batch-folder-save').disabled,'edited directory preview ready');
    node('batch-folder-save').click();
    await until(()=>!node('batch-folder-dialog').open,'directory plan saved');
    assert.equal(dom.window.eval('selected.size'),200);
    assert.equal(dom.window.eval('visible.length'),200,'saved plan stays visible across owner filters');
    assert.equal(node('risk').value,'selected');
    assert.equal(calls.filter(call=>call.payload?.action==='folder-apply').length,1);
    assert.equal(calls.filter(call=>call.path==='api/operations/start').length,0);
    assert.deepEqual(errors,[]);
  } finally {dom.window.close();}
}


async function verifyBatchFolderPendingControls() {
  const source=items.map((item,index)=>({...item,kind:index%2?'视频':'照片',
    suggested_path:index ? item.suggested_path : item.name}));
  const ui=fixture(organize,'organize.html',[],source);
  const {dom,calls,errors,folderRequests}=ui,{document}=dom.window;
  const node=id=>get(document,id);
  const locked=()=>['input','preview','save'].forEach(suffix=>assert(node('batch-folder-'+suffix).disabled, suffix+' must wait'));
  try {
    await until(()=>dom.window.eval('!!data&&!saving&&!operating'),'mixed media ready');
    dom.window.eval('selected=new Set([data.items[0].id]);render()');
    node('batch-folder').click();
    assert.equal(node('batch-folder-input').value,'');
    assert(node('batch-folder-preview').disabled, 'the root label is not a valid prefilled folder');
    node('batch-folder-cancel').click();
    dom.window.eval('selected=new Set(data.items.slice(0,200).map(item=>item.id));render()');
    node('batch-folder').click();change(dom.window,node('batch-folder-input'),'核对/混合媒体');
    ui.deferFolders();node('batch-folder-preview').click();locked();
    assert(node('batch-folder-preview').textContent.includes('正在核对'));
    node('batch-folder-preview').click();
    assert.equal(folderRequests.length,1);assert(node('batch-folder-dialog').open);
    assert.equal(node('batch-folder-cancel').textContent,'停止等待');
    node('batch-folder-cancel').click();
    const stopped=folderRequests.shift();
    assert(stopped.signal.aborted);
    assert(!dom.window.eval('saving') && node('batch-folder-dialog').open);
    assert.equal(node('batch-folder-input').value,'核对/混合媒体');
    assert.equal(dom.window.eval('selected.size'),200);
    node('batch-folder-preview').click();
    const escape=new dom.window.Event('cancel',{cancelable:true});
    node('batch-folder-dialog').dispatchEvent(escape);assert(escape.defaultPrevented);
    const escaped=folderRequests.shift();
    assert(escaped.signal.aborted && !node('batch-folder-preview').disabled);
    node('batch-folder-preview').click();
    // 模拟网络层不理会取消，旧请求的成功与失败都不能改变新请求。
    stopped.resolve({items:[],changed_count:1});escaped.reject(Error('旧请求'));
    await pause(0);locked();
    assert(!node('batch-folder-error').textContent);
    assert(node('batch-folder-summary').textContent.includes('正在核对'));
    folderRequests[0].reject(Error('核对暂时失败'));
    await until(()=>!node('batch-folder-preview').disabled,'preview failure unlocks controls');
    assert(!node('batch-folder-input').disabled&&!node('batch-folder-cancel').disabled);
    assert.equal(dom.window.eval('selected.size'),200);assert(node('batch-folder-save').disabled);
    assert.equal(node('batch-folder-input').value,'核对/混合媒体');
    node('batch-folder-preview').click();
    folderRequests[1].resolve({folder:'核对/混合媒体',revision:'r',changed_count:200,reset_count:200,items:source.slice(0,200).map(item=>({id:item.id,path:item.path,before:item.suggested_path,after:'核对/混合媒体/'+item.name,changed:true}))});
    await until(()=>!node('batch-folder-save').disabled,'explicit retry ready');node('batch-folder-save').click();locked();
    assert(node('batch-folder-save').textContent.includes('正在保存'));
    assert(node('batch-folder-cancel').disabled);
    const saveEscape=new dom.window.Event('cancel',{cancelable:true});
    node('batch-folder-dialog').dispatchEvent(saveEscape);assert(saveEscape.defaultPrevented);
    node('batch-folder-save').click();node('batch-folder-cancel').click();assert.equal(folderRequests.length,3);
    folderRequests[2].reject(Error('计划已变化'));
    await until(()=>!node('batch-folder-cancel').disabled,'save failure unlocks controls');
    assert(node('batch-folder-save').disabled);assert.equal(dom.window.eval('selected.size'),200);
    assert(node('batch-folder-error').textContent.includes('计划已变化'));
    node('batch-folder-preview').click();
    dom.window.eval('handledTrash.add(data.items[0].path);render()');
    folderRequests[3].resolve({folder:'核对/混合媒体',revision:'r2',changed_count:200,reset_count:200,
      items:source.slice(0,200).map(item=>({...item,before:item.suggested_path,after:'核对/混合媒体/'+item.name,changed:true}))});
    await until(()=>node('batch-folder-cancel').textContent==='取消','late response after selection changed');
    assert(node('batch-folder-error').textContent.includes('文件已变化'));
    assert(folderRequests[3].signal.aborted);
    await pause(0);
    assert(node('batch-folder-save').disabled);
    node('batch-folder-save').click();
    assert.equal(folderRequests.length,4,'stale batch must not be saved');
    assert.equal(dom.window.eval('selected.size'),199);
    node('batch-folder-cancel').click();assert(!node('batch-folder-dialog').open);
    assert(!node('batch-folder-items'),'release the closed preview');
    assert.equal(calls.filter(call=>call.path==='api/operations/start').length,0);assert.deepEqual(errors,[]);
  } finally {dom.window.close();}
}

async function verifyOperationRecovery() {
  const planned = items.slice(0,200).map(item => ({...item, target:item.path + '.copy'}));
  const job = {id:'c'.repeat(24), mode:'copy', total:planned.length, status:'cancelled', planned_items:planned,
    items:[{...planned[0], status:'cancelled'}]};
  const ui = fixture(organize, 'organize.html', [job]);
  const {dom, calls, errors, remainingRequests} = ui, {document} = dom.window;
  const button = label => [...document.querySelectorAll('#operations button')].find(b => b.textContent === label);
  const recoveryButton = () => button('核对此批次未处理项');
  const refresh = async jobs => {
    if (jobs) ui.updateJobs(jobs);
    const count = calls.filter(call => call.path === 'api/operations').length;
    get(document, 'refresh-operations').click();
    await until(() => calls.filter(call => call.path === 'api/operations').length > count, 'recovery history refresh');
    await pause(20);
  };
  const selectedIds = () => JSON.stringify(dom.window.eval('[...selected]'));
  try {
    await until(() => recoveryButton() && !recoveryButton().disabled, 'recoverable stopped batch');
    const recover = recoveryButton();
    recover.click(); recover.click();
    assert.equal(remainingRequests.length, 1, 'repeat recovery sends one request');
    assert.equal(recover.textContent, '正在核对未处理项…');
    assert(document.querySelector('#operations [role="status"]').textContent.includes('请稍候'));
    await refresh();
    assert(recover.disabled, 'poll does not unlock pending recovery');
    remainingRequests[0].reject(Error('模拟核对连接中断'));
    await until(() => !recover.disabled, 'failed recovery allows retry');
    assert(document.querySelector('#operations [role="status"]').textContent.includes('模拟核对连接中断'));

    const owner=document.querySelector('[aria-label="按用户名筛选"]');
    change(dom.window,owner,'unassigned');
    assert.equal(dom.window.eval('visible.length'),0,'old owner filter restricts recovery list');
    recover.click();
    const skipped = planned.map(({path}) => ({path,reason:'请核对磁盘状态'}));
    const advice = {mode:job.mode, ids:items.slice(1,3).map(item => item.id),
      skipped:[skipped[0],...skipped.slice(3)], message:'已完成项保留。'};
    remainingRequests[1].resolve(advice);
    await until(() => !recover.disabled, 'recovery result returns');
    assert.equal(selectedIds(), JSON.stringify(advice.ids));
    assert.equal(dom.window.eval('visible.length'),2,'recovered picks are visible across owner filters');
    const result = document.querySelector('#operations [role="status"]');
    assert(result.textContent.includes('已勾选 2 项，跳过 198 项'));
    assert.equal(result.querySelectorAll('p.path').length, 50, 'skip reasons render one page');
    const details = result.querySelector('details'); details.open = true;
    for (let page = 1; page < 4; page++) button('下一页跳过原因').click();
    assert(result.textContent.includes(planned[199].path));
    assert.equal(result.querySelectorAll('p.path').length, 48);
    assert(button('下一页跳过原因').disabled);
    await refresh();
    assert.equal(result.querySelector('details'), details);
    assert(details.open, 'refresh retains expanded reasons');
    assert(result.textContent.includes('第 4/4 页'));

    const before = selectedIds();
    change(dom.window,owner,'unassigned');
    recover.click();
    remainingRequests[2].resolve({...advice, ids:[], skipped});
    await until(() => !recover.disabled, 'empty recovery result returns');
    assert.equal(selectedIds(), before, 'all skipped must keep existing picks');
    assert.equal(dom.window.eval('visible.length'),0,'all skipped must preserve owner filter');
    assert(result.textContent.includes('已保留当前勾选'));
    assert(result.textContent.includes('第 1/4 页'));
    assert.equal(result.querySelectorAll('p.path').length,50);

    recover.click();
    await refresh([]);
    assert(!dom.window.eval('saving')&&remainingRequests[3].signal.aborted,'removed job must release the waiting screen');
    remainingRequests[3].resolve({...advice, ids:[items[10].id], skipped:skipped.filter((_,i)=>i!==10)});
    await pause(20);
    assert.equal(selectedIds(), before, 'removed history response cannot replace selection');
    assert.equal(document.querySelectorAll('#operations .operation').length, 0);

    await refresh([job]);
    recoveryButton().click();
    const other = {...job, id:'d'.repeat(24), status:'running'};
    await refresh([job, other]);
    assert(remainingRequests[4].signal.aborted,'new job invalidates a pending review');
    remainingRequests[4].resolve({...advice, ids:[items[11].id], skipped:skipped.filter((_,i)=>i!==11)});
    await pause(20);
    assert.equal(selectedIds(), before, 'new active operation blocks stale recovery selection');
    await refresh([job]);
    const picks=items.slice(0,104).map(item=>item.id);
    dom.window.eval('wallUsers.reset();selected=new Set(data.items.slice(0,104).map(item=>item.id));page=2;render()');
    recoveryButton().click();
    button('取消等待').click();
    await until(()=>recoveryButton()?.disabled===false,'cancel unlocks before the server replies');
    assert(remainingRequests[5].signal.aborted);
    assert.equal(selectedIds(),JSON.stringify(picks));
    assert.equal(dom.window.eval('page'),2);
    assert(document.querySelector('#operations [role="status"]').textContent.includes('已取消等待'));
    recoveryButton().click();
    remainingRequests[5].resolve(advice);
    await pause(20);
    assert(dom.window.eval('saving'),'late reply must not release the retry lock');
    assert.equal(selectedIds(),JSON.stringify(picks));
    remainingRequests[6].resolve({mode:'copy',ids:planned.map(row=>row.id),skipped:[]});
    await until(()=>recoveryButton()?.disabled===false,'200-file retry finished');
    assert.equal(selectedIds(),JSON.stringify(planned.map(row=>row.id)));
    assert.equal(calls.filter(call => call.path === 'api/operations/start').length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
}

(async () => { await verifyCrossPageReviewConflict(); await verifyQuickSettings(); await verifyTargetEditor(); await verifyDuplicates(); await verifyCancelledDuplicateReview(); await verifyWorkspace(); await verifyOperationProgress(); await verifyOperationRecovery(); await verifyBatchFolderReviewContext(); await verifyBatchFolderPendingControls(); await verifyPhotoViewerFallback(); await verifyPhotoViewerActions(); await verifySharedOriginalOpen(); await verifySharedVideoOpen(); await verifyFilterTransitions();await verifyBrowseSelectionScope(); await verifyWorkspaceBatchLimits(); await verifyWorkspaceSelectionScale(); await verifyFolderTreeReuse(); await verifyBundleReviewFlow(); await verifyBasketControls(); await verifyWallUserControls(); await verifyLargeConfirmation(); await verifyExternalBatchConfirmation(); await verifyCancellablePreviewWait(); await verifyPendingSubmission(); await verifyResultNavigation(); await verifyOrganizedCopyCards(); })().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
