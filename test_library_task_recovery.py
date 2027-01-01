"""Generated 200-file batches survive view changes; no real desktop operation."""
import hashlib
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest import mock

import file_operations
from media_actions import MediaActions, file_signature, media_id
from organization_plan import OrganizationPlan
from workspace_data import write_json
from library_backup import allowed, export_backup
import test_direct_cleanup


class LibraryTaskRecoveryTests(unittest.TestCase):
    def test_existing_running_batch_can_be_watched_and_closed_without_restarting_or_stopping(self):
        test_direct_cleanup.DirectCleanupTests.node(self, r'''
(async()=>{
const body=new E();let closed=0,poll;const id='f'.repeat(24);
Object.assign(scope,{document:{body,createElement:t=>new E(t),querySelector:()=>null},clearTimeout(){},setTimeout(fn){poll=fn;return 1;},fetch:async(path,options)=>{requests.push({path,options});return {ok:true,json:async()=>({id,mode:'trash',status:'running',total:200,items:[{path:a.path,status:'success'},{path:b.path,status:'processing'}]})};}});
vm.runInContext(fs.readFileSync(root+'/report_actions.js','utf8'),scope);
scope.reportTrashProgress(id,()=>closed++);await new Promise(setImmediate);
const dialog=body.children[0],buttons=dialog.children.at(-1).children;assert(dialog.open);assert(buttons[2].hidden);assert(!buttons[1].hidden);assert(dialog.children[1].children[0].textContent.includes('1/200'));assert.equal(requests.length,1);assert.equal(requests[0].options?.method,undefined);
buttons[0].onclick();assert(!dialog.isConnected);assert.equal(closed,1);await poll();assert.equal(requests.length,1);
scope.reportTrashProgress('../outside');assert.equal(body.children.length,0);
})().catch(e=>{console.error(e);process.exitCode=1;});
''')

    def test_interrupted_batch_lists_success_unknown_and_unstarted_without_retry(self):
        test_direct_cleanup.DirectCleanupTests.node(self, r'''
(async()=>{
const body=new E(),id='f'.repeat(24);Object.assign(scope,{document:{body,createElement:t=>new E(t),querySelector:()=>null},clearTimeout(){},setTimeout(){return 1;},fetch:async(path)=>{requests.push(path);return {ok:true,json:async()=>({id,mode:'trash',status:'interrupted',error:'需先核对结果',total:3,items:[{path:a.path,status:'success'},{path:b.path,status:'unknown',error:'结果未确认'}],planned_items:[{path:a.path},{path:b.path},{path:'/generated/unstarted.mp4'}]})};}});
vm.runInContext(fs.readFileSync(root+'/report_actions.js','utf8'),scope);scope.reportTrashProgress(id);await new Promise(setImmediate);
const dialog=body.children[0],content=dialog.children[1],buttons=dialog.children.at(-1).children,list=content.children.find(n=>n.tagName==='UL');
assert(content.children[0].textContent.includes('需先核对结果'));assert.equal(list.children.length,3);assert(list.children[0].textContent.startsWith('已完成'));assert(list.children[1].textContent.includes('结果未确认'));assert(list.children[2].textContent.startsWith('未开始'));assert(buttons.find(n=>n.textContent==='继续核对未处理项').hidden);assert.equal(requests.length,1);
})().catch(e=>{console.error(e);process.exitCode=1;});
''')

    def test_200_file_safe_cancel_survives_restart_and_new_library_revision(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            source, first, second, journal = [root / name for name in ('source', 'library-first', 'library-second', 'library-actions')]
            for directory in (source, first, second, journal):
                directory.mkdir()
            records = []
            for number in range(200):
                path = source / ('样例-%03d.jpg' % number)
                content = ('generated %d' % number).encode()
                path.write_bytes(content)
                records.append({'path': str(path), 'kind': '照片', 'bytes': len(content),
                                'mtime': path.stat().st_mtime, 'source_signature': file_signature(path.stat()),
                                'sha256': hashlib.sha256(content).hexdigest(), 'suggested_path': '照片/' + path.name})
            doc = {'roots': [str(source)], 'files': records, 'duplicates': []}
            media = MediaActions(doc)
            plan = OrganizationPlan(first, doc)
            ops = file_operations.FileOperations(first, media, lambda: plan, operation_root=journal)
            ids = [media_id(record['path']) for record in records]
            calls = []
            def trash(*args, **kwargs):
                calls.append(args)
                job = next(iter(ops.jobs.values()))
                ops.request_stop(job['id'])
                return {'trashed_path': 'generated/mock-trash'}
            with mock.patch.object(file_operations, 'trash_helper', return_value=Path('generated-helper')), mock.patch.object(file_operations, 'trash_one', side_effect=trash):
                preview = ops.preview('trash', ids)
                job = ops.start(preview['token'])
                deadline = time.monotonic() + 10
                while ops.snapshot(job['id'])['status'] == 'running' and time.monotonic() < deadline:
                    time.sleep(.01)
            self.assertEqual(len(calls), 1)
            self.assertEqual(ops.snapshot(job['id'])['status'], 'cancelled')
            next_plan = OrganizationPlan(second, doc)
            reopened = file_operations.FileOperations(second, MediaActions(doc), lambda: next_plan, operation_root=journal)
            remaining = reopened.remaining(job['id'])
            self.assertEqual(remaining['ids'], ids[1:])
            self.assertEqual(remaining['ids_by_path'], {record['path']: media_id(record['path']) for record in records[1:]})
            self.assertEqual(len(remaining['skipped']), 1)
            self.assertEqual(reopened.history()['record_count'], 1)
            # A new scan can see a restored file at the same path. Old journals
            # cannot falsely hide it, but resume still conservatively skips it.
            self.assertEqual(reopened.history()['handled']['trash'], [])
            self.assertEqual(ops.history()['handled']['trash'], [records[0]['path']])
            self.assertEqual(len(list(source.iterdir())), 200)
            self.assertTrue(all(path.read_bytes().startswith(b'generated ') for path in source.iterdir()))
            self.assertTrue(allowed('library-actions/operations/' + job['id'] + '.json'))
            self.assertFalse(allowed('library-actions/operations/../../outside.json'))
            report = root / 'scan-generated'
            report.mkdir()
            write_json(report, 'report.json', doc)
            (report / 'report.html').write_text('generated', encoding='utf-8')
            import io, zipfile
            with zipfile.ZipFile(io.BytesIO(export_backup(root))) as archive:
                self.assertIn('library-actions/operations/' + job['id'] + '.json', archive.namelist())

    def test_resume_opens_new_confirmation_without_starting_or_repeating_completed_files(self):
        test_direct_cleanup.DirectCleanupTests.node(self, r'''
(async()=>{
const ids=Array.from({length:199},(_,n)=>(n+2).toString(16).padStart(64,'0')),body=new E();let closed=0;
Object.assign(scope,{document:{body,createElement:t=>new E(t),querySelector:()=>null},clearTimeout(){},setTimeout(){return 1;},fetch:async(path,options)=>{requests.push({path,options});return {ok:true,json:async()=>path.endsWith('/remaining')?{mode:'trash',ids,ids_by_path:Object.fromEntries(ids.map(id=>[id+'.jpg',id])),skipped:[{path:a.path}]}:{mode:'trash',token:'fresh',bytes:ids.length,items:ids.map(id=>({id,bytes:1,path:id+'.jpg'}))}};}});
vm.runInContext(fs.readFileSync(root+'/report_actions.js','utf8'),scope);
await scope.reportResumeTrash('f'.repeat(24),()=>{},()=>{},()=>closed++);await new Promise(setImmediate);
assert.equal(closed,1);assert.equal(body.children.length,1);assert(body.children[0].open);
assert(!body.children[0].children.at(-1).children[2].disabled,'a valid recovery still requires explicit confirmation');
assert.equal(requests.length,2);assert(requests[1].path.endsWith('/preview'));assert.deepEqual(JSON.parse(requests[1].options.body).ids,ids);assert.equal(requests.filter(r=>r.path.endsWith('/start')).length,0);
})().catch(e=>{console.error(e);process.exitCode=1;});
''')

    def test_invalid_remaining_scope_keeps_current_window_without_opening_preview(self):
        test_direct_cleanup.DirectCleanupTests.node(self, r'''
(async()=>{
const body=new E(),errors=[];let closed=0;
Object.assign(scope,{document:{body,createElement:t=>new E(t),querySelector:()=>null}});
vm.runInContext(fs.readFileSync(root+'/report_actions.js','utf8'),scope);
for(const result of [
  {ids:[a.id,b.id],ids_by_path:{[a.path]:a.id}},
  {ids:[a.id,a.id],ids_by_path:scope.mediaIds},
  {ids:[a.id],ids_by_path:{[b.path]:b.id}},
  {ids:[a.id],ids_by_path:{[a.path]:a.id,[b.path]:a.id}},
]){
  scope.fetch=async path=>{requests.push(path);return {ok:true,json:async()=>({mode:'trash',...result})};};
  await scope.reportResumeTrash('f'.repeat(24),()=>{},text=>errors.push(text),()=>closed++);
}
assert.equal(errors.length,4);assert(errors.every(text=>text.includes('清单不一致')));
assert.equal(closed,0);assert.equal(body.children.length,0);
assert(requests.every(path=>path.endsWith('/remaining')));
})().catch(e=>{console.error(e);process.exitCode=1;});
''')

    def test_closing_stopped_job_while_loading_remaining_never_reopens_dialog(self):
        test_direct_cleanup.DirectCleanupTests.node(self, r'''
(async()=>{
const body=new E(),jobId='f'.repeat(24);let finishRemaining,closed=0;
Object.assign(scope,{document:{body,createElement:t=>new E(t),querySelector:()=>null},clearTimeout(){},setTimeout(){return 1;},fetch:async(path)=>{
  requests.push(path);
  if(path.endsWith('/remaining'))return new Promise(resolve=>{finishRemaining=()=>resolve({ok:true,json:async()=>({mode:'trash',ids:[a.id],skipped:[]})});});
  return {ok:true,json:async()=>({id:jobId,mode:'trash',status:'cancelled',total:1,items:[],planned_items:[{path:a.path}]})};
}});
vm.runInContext(fs.readFileSync(root+'/report_actions.js','utf8'),scope);
scope.reportTrashProgress(jobId,()=>closed++);await new Promise(setImmediate);
const dialog=body.children[0],actions=dialog.children.at(-1).children,resume=actions.find(button=>button.textContent==='继续核对未处理项');
assert(!resume.hidden);const pending=resume.onclick();assert(resume.disabled);actions[0].onclick();assert(!dialog.isConnected);assert.equal(closed,1);
finishRemaining();await pending;await new Promise(setImmediate);
assert.equal(body.children.length,0);assert.equal(closed,1);assert.equal(requests.filter(path=>path.endsWith('/preview')).length,0);assert.equal(requests.filter(path=>path.endsWith('/start')).length,0);
})().catch(e=>{console.error(e);process.exitCode=1;});
''')

    def test_stale_resume_request_cannot_open_a_preview_or_show_late_error(self):
        test_direct_cleanup.DirectCleanupTests.node(self, r'''
(async()=>{
const body=new E();let finish,current=true,status=[];
Object.assign(scope,{document:{body,createElement:t=>new E(t),querySelector:()=>null},fetch:()=>new Promise(resolve=>{finish=resolve;})});
vm.runInContext(fs.readFileSync(root+'/report_actions.js','utf8'),scope);
const pending=scope.reportResumeTrash('f'.repeat(24),()=>{},text=>status.push(text),()=>{},()=>current);
current=false;finish({ok:true,json:async()=>({mode:'trash',ids:[a.id],skipped:[]})});await pending;
assert.equal(body.children.length,0);assert.deepEqual(status,[]);
current=true;const failed=scope.reportResumeTrash('f'.repeat(24),()=>{},text=>status.push(text),()=>{},()=>current);
current=false;finish({ok:false,json:async()=>({error:'offline'})});await failed;
assert.equal(body.children.length,0);assert.deepEqual(status,[]);
})().catch(e=>{console.error(e);process.exitCode=1;});
''')


if __name__ == '__main__':
    unittest.main()
