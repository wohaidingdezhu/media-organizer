"""Large readonly checks can be abandoned without changing picks or executing files."""
import unittest

import test_direct_cleanup


SETUP = r'''
vm.runInContext(management.slice(management.indexOf('function notifyReview('),management.indexOf('async function submitExecution(')),scope);
let now=0;const intervals=new Map();scope.Date={now:()=>now};
scope.setInterval=fn=>{const id=intervals.size+1;intervals.set(id,fn);return id;};
scope.clearInterval=id=>intervals.delete(id);
const pending=[];scope.api=(route,body)=>new Promise((resolve,reject)=>{pending.push({route,body,resolve,reject});});
scope.selected=new Set(Array.from({length:200},(_,i)=>(i+1).toString(16).padStart(64,'0')));
const picks=[...scope.selected];
const reply=(token='new')=>({mode:'trash',token,bytes:200*1073741824,
 items:picks.map((id,index)=>({id,bytes:1073741824,path:(index%2?'C:\\generated\\video.mp4':'/generated/photo.jpg')+index}))});
for(const item of reply().items)scope.mediaIds[item.path]=item.id;
'''

DUPLICATE_SETUP = r'''
let duplicateActions;Object.assign(scope,{mediaOpenPending:new Map(),photos:new Map(),
 mountDuplicateReview:(host,actions)=>{duplicateActions=actions;return()=>{};}});
vm.runInContext(fs.readFileSync(root+'/duplicate_review.js','utf8'),scope);
'''


class PreviewWaitTests(unittest.TestCase):
    node = test_direct_cleanup.DirectCleanupTests.node

    def test_same_count_selection_change_during_preview_requires_a_new_token(self):
        self.node(SETUP + r'''
(async()=>{
const checking=scope.previewOperation('trash');
scope.selected.delete(picks[0]);scope.selected.add(a.id);
pending[0].resolve(reply());await checking;
assert(!$('execution-confirm').checked&&$('execution-confirm').disabled);
assert($('execution-error').textContent.includes('重新预览'));
scope.selected=new Set(picks);scope.syncExecutionControls();
assert(!scope.executionPreview.token&&$('execution-start').disabled);
assert.equal(pending.length,1);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_group_confirmation_ignores_unrelated_picks_but_locks_after_keeper_is_trashed(self):
        self.node(SETUP + DUPLICATE_SETUP + r'''
(async()=>{
const checking=duplicateActions.preview(a,[b]);
pending[0].resolve({mode:'trash',token:'group',items:[b],bytes:12});await checking;
$('execution-confirm').checked=true;$('execution-confirm').onchange();
scope.selected.clear();scope.syncExecutionControls();
assert(!$('execution-start').disabled);
scope.handledTrash.add(a.path);scope.syncExecutionControls();
assert(!$('execution-confirm').checked&&$('execution-start').disabled);
assert($('execution-error').textContent.includes('重新预览'));
assert.equal(pending.length,1);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_cancel_settles_the_caller_before_the_readonly_request_returns(self):
        self.node(SETUP + r'''
(async()=>{
let settled=false;
const first=scope.previewOperation('trash').then(result=>{assert(result?.cancelled);settled=true;});
$('execution-cancel').onclick();await new Promise(setImmediate);
assert(settled,'caller still waits for the abandoned server request');
assert(!scope.saving&&!$('execution').open);assert.deepEqual([...scope.selected],picks);
pending[0].reject(Error('取消后的后台响应'));await new Promise(setImmediate);await first;
assert($('error').hidden);assert.equal(intervals.size,0);assert.equal(pending.length,1);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_cancelled_duplicate_check_cannot_reuse_another_request_error(self):
        self.node(SETUP + DUPLICATE_SETUP + r'''
(async()=>{
const first=duplicateActions.preview(a,[b]);$('execution-cancel').onclick();
scope.error('另一次请求的错误');pending[0].resolve(reply('abandoned'));
await first;
assert($('error').textContent.includes('另一次请求的错误'));
assert.deepEqual([...scope.selected],picks);assert.equal(pending.length,1);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_current_duplicate_failure_still_reaches_its_group(self):
        self.node(SETUP + DUPLICATE_SETUP + r'''
(async()=>{
const first=duplicateActions.preview(a,[b]);pending[0].reject(Error('本组文件已变化'));
await assert.rejects(first,/本组文件已变化/);
assert(!scope.saving&&!$('execution').open);assert.deepEqual([...scope.selected],picks);
assert.equal(intervals.size,0);assert.equal(pending.length,1);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_duplicate_start_removes_only_this_group_and_does_not_leak_the_keeper(self):
        self.node(SETUP + DUPLICATE_SETUP + r'''
vm.runInContext(management.slice(management.indexOf('async function submitExecution('),management.indexOf('function activeOperation(')),scope);
Object.assign(scope,{monitorRevision:0,operationTimer:null,clearTimeout(){},refreshOperations(){},browse:{risk:'selected'}});
(async()=>{
const unrelated=picks.slice(0,102);
async function confirm(preview,token){
  const check=pending.shift();
  assert.deepEqual([...check.body.ids],[b.id]);
  check.resolve({mode:'trash',token,items:[b],bytes:12});
  await preview;
  $('execution-confirm').checked=true;
  $('execution-confirm').onchange();
  const starting=scope.submitExecution();
  await scope.submitExecution();
  assert.equal(pending.length,1);
  const request=pending.shift();
  assert.equal(request.route,'api/operations/start');
  assert.deepEqual({...request.body},{token});
  assert.deepEqual([...scope.selected],[...unrelated,a.id,b.id]);
  request.resolve({id:'e'.repeat(24)});
  await starting;
  assert.equal(scope.browse.risk,'selected');
}
scope.selected=new Set([...unrelated,a.id,b.id]);
await confirm(duplicateActions.preview(a,[b]),'group');
assert.deepEqual([...scope.selected],unrelated);
scope.operating=false;
scope.selected.add(a.id);scope.selected.add(b.id);
await confirm(scope.previewTrashItem(b),'single');
assert.deepEqual([...scope.selected],[...unrelated,a.id]);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_invalid_or_already_handled_duplicate_members_cannot_replace_picks(self):
        self.node(SETUP + DUPLICATE_SETUP + r'''
(async()=>{
await assert.rejects(duplicateActions.preview(a,[a]),/重新核对/);
await assert.rejects(duplicateActions.preview(a,[{path:'missing'}]),/重新核对/);
scope.handledTrash.add(a.path);
await assert.rejects(duplicateActions.preview(a,[b]),/重新核对/);
assert.equal(pending.length,0);
assert.deepEqual([...scope.selected],picks);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_200_file_check_opens_immediately_tracks_wait_and_cancels_late_success(self):
        self.node(SETUP + r'''
(async()=>{
const waiting=scope.previewOperation('trash');
assert($('execution').open);assert($('execution-start').disabled&&$('execution-confirm').disabled);
assert.equal($('execution-cancel').textContent,'取消等待');assert(scope.saving);
assert.equal(pending.length,1);assert.deepEqual(Array.from(pending[0].body.ids),picks);
now=5000;for(const fn of intervals.values())fn();
assert($('execution-error').textContent.includes('已等待 5 秒'));
await scope.previewOperation('trash');assert.equal(pending.length,1);
$('execution-cancel').onclick();assert(!$('execution').open&&!scope.saving);assert.equal(intervals.size,0);
pending[0].resolve(reply('old'));await waiting;
assert(!$('execution').open&&!scope.executionPreview);assert.deepEqual([...scope.selected],picks);
assert.equal(pending.length,1);assert($('notice').textContent.includes('取消'));
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_cancelled_result_cannot_replace_or_unlock_a_new_pending_check(self):
        self.node(SETUP + r'''
(async()=>{
const old=scope.previewOperation('trash');$('execution-cancel').onclick();
const current=scope.previewOperation('copy');
pending[0].resolve(reply('stale'));await old;
assert(scope.saving&&$('execution').open&&$('execution-start').disabled);
assert(!scope.executionPreview);assert.equal(intervals.size,1);
pending[1].resolve({...reply('current'),mode:'copy'});await current;
assert.equal(scope.executionPreview.token,'current');assert(!scope.saving&&$('execution').open);
assert(!$('execution-confirm').checked&&$('execution-start').disabled);assert.equal(intervals.size,0);
assert.deepEqual([...scope.selected],picks);assert.equal(pending.length,2);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_late_failure_does_not_erase_new_preview_or_show_an_old_error(self):
        self.node(SETUP + r'''
(async()=>{
const old=scope.previewOperation('trash');$('execution-cancel').onclick();
const current=scope.previewOperation('trash');pending[1].resolve(reply('current'));await current;
pending[0].reject(Error('旧磁盘错误'));await old;
assert.equal(scope.executionPreview.token,'current');assert($('execution').open&&!scope.saving);
assert($('error').hidden);assert.deepEqual([...scope.selected],picks);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_failure_unlocks_and_retains_picks_for_an_explicit_retry(self):
        self.node(SETUP + r'''
(async()=>{
const first=scope.previewOperation('trash');pending[0].reject(Error('磁盘未连接'));await first;
assert(!$('execution').open&&!scope.saving);assert($('error').textContent.includes('磁盘未连接'));
assert.deepEqual([...scope.selected],picks);assert.equal(intervals.size,0);
const retry=scope.previewOperation('trash');pending[1].resolve(reply());await retry;
assert($('execution').open&&!$('execution-confirm').checked&&$('execution-start').disabled);
assert($('error').hidden);assert.equal(pending.length,2);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_unavailable_dialog_releases_wait_lock_without_requesting_file_work(self):
        self.node(SETUP + r'''
(async()=>{
$('execution').showModal=()=>{throw Error('窗口暂不可用');};
await scope.previewOperation('trash');
assert(!scope.saving&&!$('execution').open);assert.equal(intervals.size,0);
assert($('error').textContent.includes('窗口暂不可用'));
assert.deepEqual([...scope.selected],picks);assert.equal(pending.length,0);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_cancelled_photo_check_cannot_copy_a_new_error_into_the_picture_viewer(self):
        self.node(SETUP + r'''
(async()=>{
$('picture-viewer').open=true;
const old=scope.previewTrashItem(a);$('execution-cancel').onclick();
const current=scope.previewOperation('trash');pending[1].reject(Error('新请求磁盘断连'));await current;
pending[0].resolve(reply('old'));await old;
assert($('error').textContent.includes('新请求磁盘断连'));
assert.equal(vm.runInContext('pictureError',scope),'');
assert.deepEqual([...scope.selected],picks);assert.equal(pending.length,2);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_quick_copy_escape_ignores_late_result_and_preserves_external_busy_state(self):
        self.node(SETUP + r'''
(async()=>{
const waiting=scope.previewOperation('copy',false,false,{destination:'C:\\generated\\copies',all_batches:true});
assert.equal(pending[0].route,'api/operations/quick-preview');assert(pending[0].body.all_batches);
assert.equal(pending[0].body.destination,'C:\\generated\\copies');
scope.operating=true;let prevented=false;
$('execution').events.cancel({preventDefault(){prevented=true;}});
assert(prevented&&!$('execution').open&&!scope.saving&&scope.operating);
pending[0].resolve({...reply(),mode:'copy',quick:true});await waiting;
assert(!$('execution').open&&!scope.executionPreview);assert.equal(intervals.size,0);
assert.deepEqual([...scope.selected],picks);assert.equal(pending.length,1);
})().catch(error=>{console.error(error);process.exitCode=1;});
''')


if __name__ == '__main__':
    unittest.main()
