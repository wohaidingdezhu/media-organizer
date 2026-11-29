"""Opening generated photo/video identities is shared across every browse surface."""
import unittest

import test_direct_cleanup


SETUP = r'''
const html=fs.readFileSync(root+'/organization.html','utf8');
const start=html.includes('const mediaOpenPending')?html.indexOf('const mediaOpenPending'):html.indexOf('async function openMedia(');
scope.page=0;scope.filters=['search'];scope.renderWorkspaceMedia=()=>{};scope.renderDuplicateGroups=()=>{};
const pending=[];scope.fetch=(route,options)=>new Promise((resolve,reject)=>pending.push({route,body:JSON.parse(options.body),resolve,reject}));
vm.runInContext(html.slice(start,html.indexOf('function updateSelection()',start)),scope);
const reply=(n,message)=>pending[n].resolve({ok:true,json:async()=>({message})});
const picks=[...scope.selected];
let scenarioFinished=false;process.once('beforeExit',()=>{if(!scenarioFinished){console.error('Generated action scenario did not finish');process.exitCode=1;}});
'''


class OriginalOpenLockTests(unittest.TestCase):
    node = test_direct_cleanup.DirectCleanupTests.node

    def test_same_video_or_photo_cannot_launch_again_but_another_file_can(self):
        self.node(SETUP + r'''
(async()=>{
a.kind='视频';const first=scope.openMedia(a,'open');
scope.openMedia(a,'open');scope.openMedia(a,'reveal');
assert.equal(pending.length,1);assert.equal(pending[0].body.id,a.id);
const other=scope.openMedia(b,'open');assert.equal(pending.length,2);
assert(!scope.saving&&!scope.operating);assert.deepEqual([...scope.selected],picks);
reply(0,'旧播放器响应');await first;reply(1,'照片已打开');await other;
assert.equal($('notice').textContent,'照片已打开');
const retry=scope.openMedia(a,'reveal');assert.equal(pending.length,3);reply(2,'已定位');await retry;
})().then(()=>{scenarioFinished=true;}).catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_failure_releases_the_file_and_keeps_external_busy_state(self):
        self.node(SETUP + r'''
(async()=>{
const button=new E('button'),first=scope.openMedia(a,'open',button);
pending[0].reject(Error('文件已移走'));await first;
assert($('error').textContent.includes('文件已移走'));assert(!button.disabled);
const retry=scope.openMedia(a,'reveal',button);assert.equal(pending.length,2);
scope.operating=true;reply(1,'定位完成');await retry;
assert(scope.operating&&button.disabled);assert.deepEqual([...scope.selected],picks);
})().then(()=>{scenarioFinished=true;}).catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_old_response_cannot_overwrite_another_action_or_a_new_browse_context(self):
        self.node(SETUP + r'''
(async()=>{
const first=scope.openMedia(a,'open'),second=scope.openMedia(b,'open');
pending[1].reject(Error('当前照片无法打开'));await second;
reply(0,'旧视频已启动');await first;
assert($('error').textContent.includes('当前照片无法打开'));assert.equal($('notice').textContent,'');
const offPage=scope.openMedia(a,'open');scope.page=1;
pending[2].reject(Error('旧页错误'));await offPage;
assert($('error').hidden);assert.equal($('notice').textContent,'');
assert.deepEqual([...scope.selected],picks);
})().then(()=>{scenarioFinished=true;}).catch(error=>{console.error(error);process.exitCode=1;});
''')

    def test_unavailable_handled_or_busy_media_never_requests_an_open(self):
        self.node(SETUP + r'''
(async()=>{
scope.mediaAvailable=false;scope.openMedia(a,'open');scope.mediaAvailable=true;
scope.handledTrash.add(a.path);scope.openMedia(a,'open');scope.handledTrash.clear();
scope.saving=true;scope.openMedia(a,'open');scope.saving=false;
scope.operating=true;scope.openMedia(a,'open');scope.operating=false;
scope.mediaIds[a.path]='changed';scope.openMedia(a,'open');
assert.equal(pending.length,0);assert.deepEqual([...scope.selected],picks);
})().then(()=>{scenarioFinished=true;}).catch(error=>{console.error(error);process.exitCode=1;});
''')


if __name__ == '__main__':
    unittest.main()
