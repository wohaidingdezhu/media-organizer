# coding: utf-8
"""Generated media: source preferences, personal videos, confirmed queues/results."""
import json
from pathlib import Path
import shutil
import subprocess
import threading
from types import SimpleNamespace
import unittest
from unittest import mock
from urllib.parse import urlsplit

import file_operations
import test_simple_organize as fixtures
import library_server
from file_operations import FileOperations
from media_actions import MediaActions, media_id
from organize_settings import OrganizeSettings
from organized_results import catalog, perform
from simple_organize import propose_simple_copy
from test_library_server import MemoryServer, request
from test_support import make_symlink


class WorkflowTests(unittest.TestCase):
    setUp = fixtures.SimpleOrganizeTests.setUp
    file = fixtures.SimpleOrganizeTests.file
    scan = fixtures.SimpleOrganizeTests.scan
    wait = fixtures.SimpleOrganizeTests.wait

    def setup_workflow(self):
        report, document, plan, _ = self.scan()
        settings = OrganizeSettings(self.output, lambda: document)
        operations = FileOperations(report, MediaActions(document), lambda: plan, document=lambda: document, options=settings.snapshot)
        return report, document, plan, settings, operations

    def save(self, settings, **payload):
        return settings.update({'revision': settings.snapshot()['revision'], **payload})

    def batch_sample(self, count=202):
        for number in range(count):
            self.file('20210506_%04d.jpg' % number)
        return self.setup_workflow()

    def test_personal_camera_videos_by_month_but_explicit_movies_stay_movies(self):
        self.file('IMG_20210506_123456.MOV'); self.file('VID_20220304.mp4')
        self.file('ABC-123.mp4'); self.file('UnknownMovie.mp4')
        _, _, _, _, ops = self.setup_workflow()
        preview = ops.quick_preview(str(self.destination), True)
        targets = {Path(item['path']).name: item['relative'] for item in preview['items']}
        self.assertEqual(targets['IMG_20210506_123456.MOV'], '家庭视频/2021/05/IMG_20210506_123456.MOV')
        self.assertEqual(targets['VID_20220304.mp4'], '家庭视频/2022/03/VID_20220304.mp4')
        self.assertTrue(targets['ABC-123.mp4'].startswith('电影/'))
        self.assertTrue(targets['UnknownMovie.mp4'].startswith('电影/待确认地区/'))
        self.assertEqual(self.wait(ops, ops.start(preview['token']))['status'], 'complete')

    def test_saved_preferences_reload_are_source_scoped_and_use_revision_conflicts(self):
        photo = self.file('a.jpg')
        _, document, _, settings, ops = self.setup_workflow()
        initial = settings.snapshot()
        self.save(settings, action='preferences', destination=str(self.destination), all_batches=True)
        reopened = OrganizeSettings(self.output, document)
        self.assertEqual(reopened.snapshot()['destination'], str(self.destination))
        with self.assertRaisesRegex(ValueError, '已变化'):
            settings.update({'revision': initial['revision'], 'action': 'preferences', 'destination':'', 'all_batches':True})
        other = {**document, 'files': [{**item, 'root': str(self.base/'another-source')} for item in document['files']]}
        self.assertEqual(OrganizeSettings(self.output, other).snapshot()['destination'], '')
        for changes in ({'destination':'relative'}, {'all_batches':'true'}):
            with self.assertRaises(ValueError):
                self.save(settings, action='preferences', **{'destination':str(self.destination), 'all_batches':True, **changes})
        self.assertEqual(photo.read_bytes(), b'generated a.jpg')

    def test_corrections_persist_region_home_video_and_photo_pair_month_without_plan_mutation(self):
        jpg=self.file('IMG.jpg'); raw=self.file('IMG.dng'); movie=self.file('ABC-123.mp4'); phone=self.file('VID_20220304.mp4')
        _, _, plan, settings, ops = self.setup_workflow(); before=plan.snapshot()
        self.save(settings, action='correct', ids=[media_id(str(jpg))], field='month', value='2019/04')
        self.save(settings, action='correct', ids=[media_id(str(movie))], field='region', value='国产')
        self.save(settings, action='correct', ids=[media_id(str(phone))], field='month', value='2020/02')
        preview=ops.quick_preview(str(self.destination), True)
        values={item['path']:item['relative'] for item in preview['items']}
        self.assertTrue(values[str(jpg)].startswith('照片/2019/04/'))
        self.assertTrue(values[str(raw)].startswith('照片/2019/04/'))
        self.assertTrue(values[str(movie)].startswith('电影/国产/'))
        self.assertTrue(values[str(phone)].startswith('家庭视频/2020/02/'))
        self.assertEqual(plan.snapshot(), before)
        self.save(settings, action='correct', ids=[media_id(str(raw))], field='reset', value='')
        self.assertNotIn(str(jpg), settings.snapshot()['corrections'])
        with self.assertRaises(ValueError):
            self.save(settings, action='correct', ids=[media_id(str(jpg))], field='month', value='2026/13')

    def test_explicit_phone_movie_override_does_not_duplicate_same_named_photo(self):
        video=self.file('IMG_20210506.mp4'); self.file('IMG_20210506.jpg')
        _, _, _, settings, ops=self.setup_workflow()
        self.save(settings, action='correct', ids=[media_id(str(video))], field='region', value='日韩')
        preview=ops.quick_preview(str(self.destination), True)
        self.assertEqual(len(preview['items']), 2)
        self.assertEqual({item['role'] for item in preview['items']}, {'照片','影片'})
        self.assertTrue(next(item for item in preview['items'] if item['role']=='影片')['relative'].startswith('电影/日韩/'))

    def test_one_confirmation_runs_two_durable_batches_and_reopened_results_have_identities(self):
        report, document, plan, _, ops = self.batch_sample()
        preview=ops.quick_preview(str(self.destination), True)
        self.assertTrue(preview['queue']); self.assertEqual(preview['batch_count'],2)
        self.assertEqual(len(preview['items']),202); self.assertFalse(list(self.destination.iterdir()))
        self.assertNotIn('_batches', preview)
        job=self.wait(ops,ops.start(preview['token']))
        self.assertEqual(job['status'],'complete',job)
        self.assertEqual(job['completed_batches'],2); self.assertEqual(len(job['items']),202)
        reopened=FileOperations(report,MediaActions(document),lambda:plan,document=document)
        self.assertEqual(reopened.snapshot(job['id'])['status'],'complete')
        self.assertEqual(len(reopened.history()['jobs']),1)
        self.assertEqual(len(reopened.history()['handled']['copy']),202)
        copies=catalog(reopened);self.assertEqual(len(copies),202)
        self.assertTrue(all(item['can_open'] for item in copies))
        with mock.patch('system_integration.open_path') as opening:
            perform(reopened,copies[0]['id'],'open');opening.assert_called_once_with(copies[0]['target'],reveal=False)
        self.assertFalse(reopened.quick_preview(str(self.destination),True)['items'])

    def test_queue_safe_stop_before_first_file_records_all_unstarted_files(self):
        _, _, _, _, ops=self.batch_sample()
        preview=ops.quick_preview(str(self.destination),True); queued=[]
        with mock.patch('file_operations.threading.Thread.start',autospec=True,side_effect=queued.append):
            job=ops.start(preview['token'])
        try:
            ops.request_stop(job['id'])
        finally:
            queued[0].run()
        final=ops.snapshot(job['id'])
        self.assertEqual(final['status'],'cancelled')
        self.assertEqual(len(final['planned_items']),202)
        self.assertFalse(final['items']);self.assertFalse(list(self.destination.iterdir()))
        self.assertEqual(len(ops.quick_preview(str(self.destination),True)['items']),202)

    def test_queue_transition_waits_for_snapshot_reader_before_replacing_child_journal(self):
        import copy_queue
        lock = threading.RLock()
        entered, saved = threading.Event(), threading.Event()
        child = {'id': 'generated-child', 'status': 'queued'}
        job = {'id': 'generated-parent', 'status': 'running'}
        failures = []
        records = []

        def stop_requested(_identifier):
            entered.set()
            return False

        def save(value):
            records.append((value['id'], value['status']))
            if value is child:
                saved.set()

        def run_child(value, *_args, **_kwargs):
            with lock:
                value['status'] = 'complete'
                save(value)

        operations = SimpleNamespace(lock=lock, report_key='generated',
            _stop_requested=stop_requested, _save_job=save, _run=run_child)

        def work():
            try:
                copy_queue.run(operations, job, [(child, {})], 123)
            except BaseException as error:
                failures.append(error)

        with mock.patch('portable_fs.close') as close, mock.patch('file_operations._BATCH_LOCK') as batch_lock:
            lock.acquire()
            worker = threading.Thread(target=work)
            worker.start()
            try:
                self.assertTrue(entered.wait(2))
                self.assertFalse(saved.wait(.1), 'child journal replaced while snapshot reader owns the lock')
            finally:
                lock.release()
                worker.join(3)
            self.assertFalse(worker.is_alive())
            self.assertEqual(failures, [])
            self.assertEqual(records, [('generated-child', 'running'), ('generated-child', 'complete'), ('generated-parent', 'complete')])
            close.assert_called_once_with(123)
            batch_lock.release.assert_called_once()
        self.assertEqual(job['status'], 'complete')

    def test_history_waits_for_journal_writer_before_reading_records(self):
        _, _, _, _, ops = self.batch_sample(1)
        preview = ops.quick_preview(str(self.destination), True)
        job = self.wait(ops, ops.start(preview['token']))
        entered, read, listed = threading.Event(), threading.Event(), threading.Event()
        answers, failures = [], []
        original = ops._read_job
        original_listdir = file_operations.os.listdir

        def listdir(*args, **kwargs):
            listed.set()
            return original_listdir(*args, **kwargs)

        def read_job(*args, **kwargs):
            read.set()
            return original(*args, **kwargs)

        def history():
            entered.set()
            try:
                answers.append(ops.history())
            except BaseException as error:
                failures.append(error)

        with mock.patch.object(ops, '_read_job', side_effect=read_job), \
                mock.patch.object(file_operations.os, 'listdir', side_effect=listdir):
            worker = threading.Thread(target=history)
            try:
                with ops.lock:
                    worker.start()
                    self.assertTrue(entered.wait(2))
                    self.assertFalse(listed.wait(.1), 'history listed a half-prepared queue while its writer held the lock')
                    self.assertFalse(read.is_set(), 'history opened a journal while its writer held the lock')
            finally:
                worker.join(3)
        self.assertFalse(worker.is_alive())
        self.assertEqual(failures, [])
        self.assertEqual(answers[0]['warnings'], [])
        self.assertEqual(answers[0]['jobs'][0]['id'], job['id'])

    def test_queue_progress_expands_once_per_poll_without_caching_child_journals(self):
        report, document, plan, _, ops = self.batch_sample()
        preview = ops.quick_preview(str(self.destination), True)
        queued = []
        with mock.patch('file_operations.threading.Thread.start', autospec=True, side_effect=queued.append):
            job = ops.start(preview['token'])
        reopened = FileOperations(report, MediaActions(document), lambda: plan)

        def poll(service, status, stopping=False):
            with mock.patch.object(service, '_read_job', wraps=service._read_job) as reading:
                history = service.history()
            reads = [call.args[0] for call in reading.call_args_list]
            self.assertEqual(reads.count(job['id']), 1)
            for child in job['batch_ids']:
                self.assertEqual(reads.count(child), 2, 'one parent expansion plus independent child validation')
            self.assertEqual(history['warnings'], [])
            self.assertEqual(history['record_count'], 1)
            current, = history['jobs']
            self.assertEqual(current['status'], status)
            if status == 'running':
                self.assertEqual(current['stop_requested'], stopping)
            self.assertEqual(len(current['planned_items']), 202)
            self.assertEqual(current['completed_batches'], 0)
            self.assertFalse(current['items'])
            current['planned_items'].clear()

        try:
            poll(ops, 'running')
            poll(reopened, 'running')
            ops.request_stop(job['id'])
            poll(ops, 'running', stopping=True)
            poll(reopened, 'running', stopping=True)
        finally:
            ops.request_stop(job['id'])
            queued[0].run()
        poll(ops, 'cancelled')
        poll(reopened, 'cancelled')
        # 写入最终状态失败时，不能用旧的磁盘状态覆盖内存中的失败提示。
        local = ops.jobs[job['id']]
        with mock.patch.dict(local, status='stopped', error='模拟日志写入失败'):
            stopped, = ops.history()['jobs']
            self.assertEqual(stopped['status'], 'stopped')
            self.assertEqual(stopped['error'], '模拟日志写入失败')
        journal = report / 'operations' / (job['id'] + '.json')
        record = json.loads(journal.read_text(encoding='utf-8'))
        record['batch_ids'].reverse()
        ops._save_job(record)
        self.assertTrue(ops.history()['warnings'], 'disk order no longer matches the confirmed queue')
        self.assertFalse(list(self.destination.iterdir()))

    def test_detached_child_warns_even_if_its_parent_filename_exists(self):
        _, _, _, _, ops = self.batch_sample(1)
        parent = 'a' * 24
        ops._save_job(dict(id=parent, mode='copy', status='cancelled', items=[], total=1))
        for key in ('0' * 24, 'f' * 24):
            ops._save_job(dict(id=key, queue_parent=parent, mode='copy', quick=True,
                               status='queued', items=[], total=1))
        history = ops.history()
        self.assertEqual([job['id'] for job in history['jobs']], [parent])
        self.assertEqual(len(history['warnings']), 1)
        self.assertIn(parent, history['warnings'][0])
        self.assertIn('2 个子批次', history['warnings'][0])
        with self.assertRaisesRegex(ValueError, '操作记录'):
            ops.quick_preview(str(self.destination), True)
        self.assertFalse(list(self.destination.iterdir()))

    def test_queue_does_not_count_incomplete_or_contradictory_child_results(self):
        _, _, _, _, ops = self.setup_workflow()
        parent = dict(id='a' * 24, mode='copy', quick=True, queue=True, status='stopped',
                      batch_ids=['b' * 24, 'c' * 24], items=[], total=201)
        ops._save_job(parent)

        def completed_child(key, numbers):
            planned = [dict(path=str(self.source / f'{n}.jpg'), target=str(self.destination / f'{n}.jpg'))
                       for n in numbers]
            return dict(id=key, queue_parent=parent['id'], mode='copy', quick=True, status='complete',
                        planned_items=planned, total=len(planned), items=[dict(item, status='success') for item in planned])

        ops._save_job(completed_child(parent['batch_ids'][0], range(200)))
        child = completed_child(parent['batch_ids'][1], [200])
        ops._save_job(child)
        self.assertEqual(len(ops.history()['handled']['copy']), 201)
        for status, results in [('complete', []), ('complete', [dict(child['items'][0], status='failed')]),
                                ('queued', child['items'])]:
            with self.subTest(status=status, results=results):
                ops._save_job(dict(child, status=status, items=results))
                history = ops.history()
                self.assertTrue(history['warnings'])
                self.assertFalse(history['jobs'])
                self.assertFalse(history['handled']['copy'])
                with self.assertRaisesRegex(ValueError, '操作记录'):
                    ops.quick_preview(str(self.destination), True)
        ops._save_job(child)
        self.assertFalse(ops.history()['warnings'])
        self.assertFalse(list(self.destination.iterdir()))

    def test_terminal_queue_state_waits_for_snapshot_lock_in_success_and_failure(self):
        import copy_queue
        for fail in (False, True):
            with self.subTest(fail=fail):
                lock = threading.RLock()
                child_done, resume, published = threading.Event(), threading.Event(), threading.Event()
                class ObservedJob(dict):
                    def __setitem__(self, key, value):
                        super().__setitem__(key, value)
                        if key == 'status' and value != 'running':
                            published.set()
                    def update(self, **values):
                        for key, value in values.items():
                            self[key] = value
                job = ObservedJob(id='generated-parent', status='running')
                child = {'id': 'generated-child', 'status': 'queued'}
                failures, saved = [], []
                def run_child(value, *_args, **_kwargs):
                    with lock:
                        value['status'] = 'complete'
                    child_done.set()
                    if not resume.wait(3):
                        raise RuntimeError('generated reader did not release worker')
                    if fail:
                        raise OSError('generated finalization failure')
                operations = SimpleNamespace(lock=lock, report_key='generated',
                    _stop_requested=lambda _id: False, _save_job=lambda value: saved.append(dict(value)), _run=run_child)
                def work():
                    try:
                        copy_queue.run(operations, job, [(child, {})], 123)
                    except BaseException as error:
                        failures.append(error)
                with mock.patch('portable_fs.close') as close, mock.patch('file_operations._BATCH_LOCK') as batch_lock:
                    worker = threading.Thread(target=work)
                    worker.start()
                    try:
                        self.assertTrue(child_done.wait(2))
                        with lock:
                            resume.set()
                            self.assertFalse(published.wait(.1), 'terminal state changed while a snapshot reader held the lock')
                            self.assertEqual(job['status'], 'running')
                    finally:
                        resume.set()
                        worker.join(3)
                    self.assertFalse(worker.is_alive())
                    self.assertEqual(failures, [])
                    self.assertTrue(published.is_set())
                    self.assertEqual(saved[-1]['status'], 'stopped' if fail else 'complete')
                    if fail:
                        self.assertIn('generated finalization failure', saved[-1]['error'])
                    close.assert_called_once_with(123)
                    batch_lock.release.assert_called_once()

    def test_source_changed_in_second_batch_stops_queue_and_does_not_retry(self):
        _, _, _, _, ops=self.batch_sample();preview=ops.quick_preview(str(self.destination),True)
        original=file_operations.copy_one;calls=[]
        def changed_after_copy(*args,**kwargs):
            answer=original(*args,**kwargs);calls.append(args[1])
            if len(calls)==200:
                Path(preview['items'][200]['path']).write_bytes(b'changed source after first batch')
            return answer
        with mock.patch('file_operations.copy_one',side_effect=changed_after_copy):
            final=self.wait(ops,ops.start(preview['token']))
        self.assertEqual(final['status'],'stopped')
        self.assertEqual(sum(item['status']=='success' for item in final['items']),200)
        self.assertEqual(final['items'][-1]['status'],'failed',final)
        self.assertEqual(len(calls),200)
        self.assertTrue(all(Path(item['path']).is_file() for item in preview['items']))
        self.assertTrue(any('不会自动重试' in item['reason'] for item in ops.quick_preview(str(self.destination),True)['skipped']))

    def test_confirmation_rechecks_corrections_and_queue_journal_missing_child_is_not_complete(self):
        report, document, plan, settings, ops=self.batch_sample()
        preview=ops.quick_preview(str(self.destination),True)
        self.save(settings,action='correct',ids=[preview['items'][0]['id']],field='month',value='2018/03')
        with self.assertRaisesRegex(ValueError,'重新预览'):
            ops.start(preview['token'])
        self.assertFalse(list(self.destination.iterdir()))
        preview=ops.quick_preview(str(self.destination),True);queued=[]
        with mock.patch('file_operations.threading.Thread.start',autospec=True,side_effect=queued.append):
            job=ops.start(preview['token'])
        try:
            with self.assertRaisesRegex(ValueError,'正在执行'):
                ops.update_plan(lambda:None)
            ops.request_stop(job['id'])
        finally:
            queued[0].run()
        (report/'operations'/(job['batch_ids'][0]+'.json')).unlink()
        reopened=FileOperations(report,MediaActions(document),lambda:plan,document=document)
        self.assertTrue(reopened.history()['warnings'])
        with self.assertRaises(ValueError):
            reopened.quick_preview(str(self.destination),True)

    def test_result_open_refuses_replaced_or_linked_copy_and_old_records_have_no_open(self):
        self.file('a.jpg');report,document,plan,_,ops=self.setup_workflow()
        preview=ops.quick_preview(str(self.destination),True);final=self.wait(ops,ops.start(preview['token']))
        item,=catalog(ops);Path(item['target']).write_bytes(b'changed copied file')
        with mock.patch('system_integration.open_path') as opening:
            with self.assertRaises(ValueError):perform(ops,item['id'],'open')
            opening.assert_not_called()
        journal=report/'operations'/(final['id']+'.json');record=json.loads(journal.read_text(encoding='utf-8'))
        record['items'][0].pop('target_signature');journal.write_text(json.dumps(record),encoding='utf-8')
        reopened=FileOperations(report,MediaActions(document),lambda:plan,document=document)
        self.assertFalse(catalog(reopened)[0]['can_open'])
        with self.assertRaises(ValueError):perform(reopened,catalog(reopened)[0]['id'],'reveal')

    def test_http_settings_results_and_queue_preview_require_current_origin(self):
        self.file('VID_20220304.mp4');report,_,_,_,_=self.setup_workflow()
        with mock.patch.object(library_server,'ThreadingHTTPServer',MemoryServer):server,url=library_server.create_library_server(report,self.output)
        prefix=urlsplit(url).path.removesuffix('library.html');origin='http://127.0.0.1:43210'
        headers,body=request(server,prefix+'api/organize-settings');self.assertIn('200',headers);settings=json.loads(body)
        payload={'action':'preferences','revision':settings['revision'],'destination':str(self.destination),'all_batches':True}
        for route,value in [('api/organize-settings',payload),('api/organized-results/action',{'id':'x','action':'open'})]:
            self.assertIn('403',request(server,prefix+route,'POST',value)[0])
            self.assertIn('403',request(server,prefix+route,'POST',value,origin='https://example.com')[0])
        self.assertIn('200',request(server,prefix+'api/organize-settings','POST',payload,origin=origin)[0])
        headers,body=request(server,prefix+'api/operations/quick-preview','POST',{'destination':str(self.destination),'all_batches':True},origin=origin)
        self.assertIn('200',headers);self.assertTrue(json.loads(body)['items'][0]['relative'].startswith('家庭视频/'))
        self.assertIn('200',request(server,prefix+'api/organized-results')[0])
        self.assertFalse(list(self.destination.iterdir()))

    def test_saved_settings_are_backed_up_and_restored_snapshots_cannot_open_original_copies(self):
        from library_backup import export_backup, validate_backup, restore_backup
        self.file('a.jpg'); report, document, plan, settings, ops=self.setup_workflow()
        self.save(settings, action='preferences', destination=str(self.destination), all_batches=True)
        files,_=validate_backup(export_backup(self.output))
        self.assertIn('organize-settings.json', files)
        restored=restore_backup(self.output,files)
        restored_doc=json.loads((restored/report.name/'report.json').read_text(encoding='utf-8'))
        restored_ops=FileOperations(restored/report.name,MediaActions(restored_doc),lambda:plan,document=restored_doc)
        self.assertFalse(catalog(restored_ops))
        with self.assertRaises(ValueError):
            OrganizeSettings(restored,restored_doc).update({'action':'preferences'})

    def test_cyclic_or_nested_queue_references_are_rejected_without_recursion(self):
        report, _, _, _, ops=self.batch_sample();preview=ops.quick_preview(str(self.destination),True);queued=[]
        with mock.patch('file_operations.threading.Thread.start',autospec=True,side_effect=queued.append):
            job=ops.start(preview['token'])
        ops.request_stop(job['id']);queued[0].run()
        parent=json.loads((report/'operations'/(job['id']+'.json')).read_text(encoding='utf-8'))
        child=report/'operations'/(job['batch_ids'][0]+'.json')
        child.write_text(json.dumps({**parent,'id':job['batch_ids'][0]}),encoding='utf-8')
        with self.assertRaisesRegex(ValueError,'嵌套'):
            ops.snapshot(job['id'])

    def test_actual_preview_renderer_pages_every_confirmed_and_skipped_item(self):
        node=shutil.which('node');self.assertIsNotNone(node)
        code=r'''
const fs=require('fs'),vm=require('vm');
class E{constructor(t,s){this.tagName=(t||'div').toUpperCase();this.textContent=s||'';this.children=[];}append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}}
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,new E());return nodes.get(id);};
const items=Array.from({length:203},(_,i)=>({path:'/src/'+i+'.jpg',relative:'照片/2021/05/'+i+'.jpg',target:'/copies/'+i+'.jpg',role:'照片'}));
const skipped=Array.from({length:151},(_,i)=>({path:'/skip/'+i,reason:'问题'+i}));const scope={$,saving:false,operating:false,make:(t,c,s)=>new E(t,s),executionPreview:{quick:true,queue:true,batch_count:2,items,skipped,groups:[]}};
const path=require('path'),{mountTestExecutionPreview,mountTestExecutionControls}=require(path.join(path.dirname(process.argv[1]),'frontend/view-test-dom.cjs'));
scope.mountExecutionPreview=host=>mountTestExecutionPreview(host,tag=>new E(tag));
scope.mountExecutionControls=(host,actions)=>mountTestExecutionControls(host,actions,tag=>new E(tag),node=>nodes.set(node.id,node));
vm.createContext(scope);
const source=fs.readFileSync(process.argv[1],'utf8');vm.runInContext(source.slice(source.indexOf('let executionPage='),source.indexOf('async function previewOperation')),scope);scope.renderExecutionPreview();
if(!JSON.stringify($('execution-items').children).includes('自动执行 2 批'))throw Error('queue scope missing');
for(let page=1;page<4;page++)$('execution-next').onclick();
if(!JSON.stringify($('execution-items').children).includes('/skip/150'))throw Error('last skipped item unreachable');if(!$('execution-next').disabled)throw Error('last page must stop');if(!$('execution-page').textContent.includes('4/4'))throw Error('wrong page count');
'''
        result=subprocess.run([node,'-e',code,str(Path(__file__).parent/'management.js')],capture_output=True,text=True,encoding='utf-8',timeout=15)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_actual_issue_and_result_ui_support_search_paging_csv_and_copy_actions(self):
        node=shutil.which('node');self.assertIsNotNone(node)
        code=r'''
const fs=require('fs'),vm=require('vm'),browse=require(process.argv[2]);
const ui=require(process.argv[3]).createIssueListTest(value=>{csv=value;});
class E{constructor(t,s){this.tagName=(t||'div').toUpperCase();this.textContent=s||'';this.children=[];this.value='';this.attrs={};}append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}setAttribute(k,v){this.attrs[k]=v;}getAttribute(k){return this.attrs[k];}click(){this.clicked=true;}}
const nodes=new Map(),$=id=>{const actual=ui.find(id);if(actual)return actual;if(!nodes.has(id))nodes.set(id,new E());return nodes.get(id);};let csv,action;
const copies=Array.from({length:51},(_,i)=>({id:'copy'+i,path:'/src/'+i+'.jpg',target:'/copies/2026/10/file'+i+'.jpg',folder:'/copies/2026/10',name:'file'+i+'.jpg',kind:'照片',bytes:2,can_open:true}));
const scope={...browse,$,mountIssueList:ui.mount,mountQuickSettings:ui.mountSettings,data:{items:[]},make:(t,c,s)=>new E(t,s),saving:false,operating:false,selected:new Set(),mediaIds:{},picture(){},fileSize:String,render(){},error(m){throw Error(m);},Blob,URL:{createObjectURL(blob){csv=blob;return 'blob:generated';},revokeObjectURL(){}},setTimeout(f){f();},api:async(route,body)=>{if(route==='api/organized-results')return {items:copies,message:'success records'};if(route==='api/organized-results/action'){action=body;return {opened:true};}return {destination:'/copies',all_batches:true,revision:'saved'};}};
const path=require('path'),{mountTestOrganizedNavigation,mountTestOrganizedCopies}=require(path.join(path.dirname(process.argv[1]),'frontend/view-test-dom.cjs'));
scope.mountOrganizedNavigation=(breadcrumbs,folders,onNavigate)=>mountTestOrganizedNavigation(breadcrumbs,folders,onNavigate,tag=>new E(tag));
scope.photos=new Map();scope.photoPreviewSource=()=>'';scope.syncExecutionControls=()=>{};
scope.mountOrganizedCopies=(host,actions)=>mountTestOrganizedCopies(host,actions,tag=>new E(tag));
vm.createContext(scope);const source=fs.readFileSync(process.argv[1],'utf8');vm.runInContext(source.slice(source.indexOf('// Source-scoped preferences')),scope);
(async()=>{await scope.refreshOrganizedResults();if(!$('organized-summary').textContent.includes('51 项'))throw Error('result count');$('organized-folders').children[0].onclick();$('organized-next').onclick();if(!JSON.stringify($('organized-items').children).includes('file50.jpg'))throw Error('result pagination');const button=$('organized-items').children[0].children.find(e=>e.textContent==='查看整理照片');await button.onclick();if(action.id!=='copy50'||action.action!=='open')throw Error('wrong copy action');$('organized-search').value='file10.jpg';$('organized-search').oninput();if(!$('organized-summary').textContent.includes('1 项'))throw Error('result search');
const skipped=Array.from({length:151},(_,i)=>({path:i===150?'=unsafe':'/skip/'+i,reason:i%2?'缺少身份':'已暂缓'}));scope.syncQuickIssueControls();scope.updateQuickIssues({items:[],skipped});await ui.click($('quick-issues-next'));await ui.click($('quick-issues-next'));await ui.click($('quick-issues-next'));if(!$('quick-issues-list').textContent.includes('=unsafe'))throw Error('issue pagination');await ui.change($('quick-issues-search'),'=unsafe');if(!$('quick-issues-summary').textContent.includes('1/151'))throw Error('issue search');await ui.click($('quick-issues-export'));const body=await csv.text();if(!body.includes('/skip/0')||!body.includes("'=unsafe")||body.split('\r\n').length!==152)throw Error('complete safe CSV');})().catch(e=>{console.error(e);process.exitCode=1;});
'''
        result=subprocess.run([node,'-e',code,str(Path(__file__).parent/'management.js'),str(Path(__file__).parent/'management_browse.js'),str(Path(__file__).parent/'frontend/issue-list-test.cjs')],capture_output=True,text=True,encoding='utf-8',timeout=15)
        self.assertEqual(result.returncode,0,result.stderr)

    def test_copy_result_tree_starts_at_chosen_destination_and_links_are_refused(self):
        photo=self.file('20210506_IMG.jpg');_,_,_,_,ops=self.setup_workflow()
        preview=ops.quick_preview(str(self.destination),True)
        self.assertEqual(self.wait(ops,ops.start(preview['token']))['status'],'complete')
        item,=catalog(ops)
        self.assertEqual(item['result_parts'],[str(self.destination),'照片','2021','05'])
        copied=Path(item['target']);copied.unlink();make_symlink(copied,photo)
        with mock.patch('system_integration.open_path') as opening:
            with self.assertRaises((OSError,ValueError)):
                perform(ops,item['id'],'open')
            opening.assert_not_called()

    def test_unreadable_size_journal_is_refused_before_creating_operation_records(self):
        self.file('a.jpg');report,_,_,_,ops=self.setup_workflow()
        with self.assertRaisesRegex(ValueError,'大小上限'):
            ops._save_job({'id':'a'*24,'data':'x'*(4*1024*1024)})
        self.assertFalse((report/'operations').exists())
        self.assertFalse(list(self.destination.iterdir()))

    def test_repeat_preview_separates_successful_groups_and_deliberate_holds(self):
        photo=self.file('20210506_ready.jpg'); held=self.file('held.jpg')
        _, document, plan, _, ops=self.setup_workflow()
        plan.set_states([media_id(str(held))], 'hold')
        preview=ops.quick_preview(str(self.destination),True)
        self.assertEqual(len(preview['items']),1)
        self.assertEqual(self.wait(ops,ops.start(preview['token']))['status'],'complete')
        before={item['path']:Path(item['path']).read_bytes() for item in document['files']}
        preview=ops.quick_preview(str(self.destination),True)
        self.assertIsNone(preview['token']);self.assertFalse(preview['items'])
        self.assertEqual({item['path']:item['category'] for item in preview['skipped']},
                         {str(photo):'handled',str(held):'held'})
        self.assertEqual(before,{path:Path(path).read_bytes() for path in before})

    def test_partial_and_uncertain_group_history_stays_visible_for_review(self):
        jpg=self.file('IMG.jpg');raw=self.file('IMG.dng')
        _, document, plan, _, _=self.setup_workflow()
        success={'path':str(jpg),'status':'success'}
        job={'mode':'copy','status':'cancelled','items':[success]}
        def propose():
            return propose_simple_copy(document,plan.snapshot(),{'jobs':[job]})
        partial=propose()
        self.assertFalse(partial['units'])
        self.assertEqual({item['category'] for item in partial['skipped']},{'review'})
        self.assertTrue(all('部分' in item['reason'] for item in partial['skipped']))
        job['items'].append({'path':str(raw),'status':'success'})
        self.assertEqual({item['category'] for item in propose()['skipped']},{'handled'})
        job.update(error='日志未确认',planned_items=[{'path':str(jpg)},{'path':str(raw)}])
        self.assertEqual({item['category'] for item in propose()['skipped']},{'review'})
        job.pop('error');job['status']='interrupted'
        self.assertEqual({item['category'] for item in propose()['skipped']},{'review'})

    def test_destination_collision_is_an_actionable_issue_not_a_success_record(self):
        self.file('20210506_photo.jpg');_,_,_,_,ops=self.setup_workflow()
        preview=ops.quick_preview(str(self.destination),True)
        target=Path(preview['items'][0]['target']);target.parent.mkdir(parents=True);target.write_bytes(b'existing')
        preview=ops.quick_preview(str(self.destination),True)
        self.assertFalse(preview['items']);self.assertIsNone(preview['token'])
        self.assertEqual(preview['skipped'][0]['category'],'review')
        self.assertEqual(target.read_bytes(),b'existing')

    def test_actual_triage_ui_bulk_selection_filters_busy_state_and_correction(self):
        node=shutil.which('node');self.assertIsNotNone(node)
        code=r'''
const fs=require('fs'),vm=require('vm'),browse=require(process.argv[2]);
const ui=require(process.argv[3]).createIssueListTest(value=>{csv=value;});
class E{constructor(t,s){this.tagName=(t||'div').toUpperCase();this.textContent=s||'';this.children=[];this.value='';this.attrs={};}append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}setAttribute(k,v){this.attrs[k]=v;}getAttribute(k){return this.attrs[k];}click(){}querySelectorAll(tag){return this.children.flatMap(e=>[...(e.type==='checkbox'&&tag==='input'?[e]:[]),...e.querySelectorAll(tag)]);}}
const nodes=new Map(),$=id=>{const actual=ui.find(id);if(actual)return actual;if(!nodes.has(id))nodes.set(id,new E());return nodes.get(id);};let csv,correction;
const media=Array.from({length:205},(_,i)=>({path:'/video/'+i+'.mp4',id:'v'+i,kind:'视频'}));media.push({path:'/photo/a.jpg',id:'photo',kind:'照片'});
const scope={...browse,$,mountIssueList:ui.mount,mountQuickSettings:ui.mountSettings,make:(t,c,s)=>new E(t,s),data:{items:media},saving:false,operating:false,executionPreview:{token:'old'},selected:new Set(['unrelated']),mediaIds:Object.fromEntries(media.map(item=>[item.path,item.id])),picture(){},fileSize:String,render(){scope.syncQuickIssueControls();},error(m){throw Error(m);},Blob,URL:{createObjectURL(b){csv=b;return 'blob:sample';},revokeObjectURL(){}},setTimeout(f){f();},api:async(route,body)=>{if(route==='api/organized-results')return {items:[],message:'records'};if(body?.action==='correct')correction=body;return {destination:'',all_batches:true,revision:'saved'};}};
const path=require('path'),{mountTestOrganizedNavigation,mountTestOrganizedCopies}=require(path.join(path.dirname(process.argv[1]),'frontend/view-test-dom.cjs'));
scope.mountOrganizedNavigation=(breadcrumbs,folders,onNavigate)=>mountTestOrganizedNavigation(breadcrumbs,folders,onNavigate,tag=>new E(tag));
scope.photos=new Map();scope.photoPreviewSource=()=>'';scope.syncExecutionControls=()=>{};
scope.mountOrganizedCopies=(host,actions)=>mountTestOrganizedCopies(host,actions,tag=>new E(tag));
vm.createContext(scope);const source=fs.readFileSync(process.argv[1],'utf8');vm.runInContext(source.slice(source.indexOf('// Source-scoped preferences')),scope);
(async()=>{
await new Promise(resolve=>setImmediate(resolve));
scope.syncQuickIssueControls();scope.updateQuickIssues({skipped:[],items:[{path:'/named.jpg',relative:'照片/2021/05/待确认.jpg'},{path:'/named.mp4',relative:'电影/日韩/待确认片名/待确认.mp4'},{path:'/unknown.jpg',relative:'照片/待确认日期/a.jpg'},{path:'/unknown.mp4',relative:'电影/待确认地区/a/a.mp4'}]});
if(!$('quick-issues-counts').textContent.includes('需处理 2 项'))throw Error('filename mistaken for classification uncertainty');
const skipped=media.map(item=>({path:item.path,reason:'需要核对'}));
skipped.push({path:'/attachment.nfo',reason:'附件待核对'},{path:'/handled.jpg',reason:'成功',category:'handled'},{path:'/held.jpg',reason:'暂缓',category:'held'});
scope.mediaIds['/handled.jpg']='handled';scope.mediaIds['/held.jpg']='held';
scope.syncQuickIssueControls();scope.updateQuickIssues({items:[],skipped});
if(!$('quick-issues-counts').textContent.includes('需处理 207 项')||!$('quick-issues-counts').textContent.includes('已有成功记录 1 项'))throw Error('category counts');
const issueList=$('quick-issues-list'),firstCheck=issueList.querySelectorAll('input')[0];
firstCheck.focus();await ui.click(firstCheck);
if(issueList.querySelectorAll('input')[0]!==firstCheck||firstCheck.ownerDocument.activeElement!==firstCheck)throw Error('checkbox replaced, losing keyboard focus');
if(!$('quick-issues-summary').textContent.includes('已勾选 1 项')||$('quick-issues-clear').disabled)throw Error('manual selection not reflected');
await ui.click(firstCheck);
if(!$('quick-issues-summary').textContent.includes('已勾选 0 项')||!$('quick-issues-clear').disabled)throw Error('manual deselection not reflected');
await ui.click($('quick-issues-select'));if(!$('quick-issues-summary').textContent.includes('已勾选 200 项')||!$('quick-issues-selection-note').textContent.includes('还有 6 项'))throw Error('cross-page bounded selection');
const beforeBusyPage=$('quick-issues-summary').textContent;scope.operating=true;scope.syncQuickIssueControls();if(!$('quick-issues-next').disabled)throw Error('pagination enabled during operation');await ui.click($('quick-issues-next'));if($('quick-issues-summary').textContent!==beforeBusyPage)throw Error('page changed during operation');scope.operating=false;scope.syncQuickIssueControls();if($('quick-issues-next').disabled)throw Error('pagination did not recover');
for(let i=0;i<3;i++)await ui.click($('quick-issues-next'));if(!Array.from($('quick-issues-list').querySelectorAll('input')).every(e=>e.checked))throw Error('later pages not selected');
await ui.change($('quick-issues-kind'),'照片');if(!$('quick-issues-summary').textContent.includes('已勾选 0 项'))throw Error('hidden selection survived');
await ui.click($('quick-issues-select'));if(!$('quick-issues-summary').textContent.includes('已勾选 1 项'))throw Error('photo filter');
await ui.change($('quick-issues-kind'),'视频');await ui.change($('quick-issues-search'),'/video/204.mp4');await ui.click($('quick-issues-select'));
await ui.change($('quick-correction-field'),'month');await ui.change($('quick-correction-field'),'region');await ui.change($('quick-region'),'日韩');
if($('quick-region').hidden||!$('quick-month').hidden||!$('quick-category').hidden)throw Error('irrelevant correction fields visible');
scope.operating=true;scope.syncQuickIssueControls();if(!$('quick-issues-select').disabled||!$('quick-issues-kind').disabled||!Array.from($('quick-issues-list').querySelectorAll('input')).every(e=>e.disabled))throw Error('busy controls enabled');
await ui.click($('quick-correct'));if(correction)throw Error('busy correction submitted');scope.operating=false;scope.syncQuickIssueControls();
await ui.click($('quick-correct'));await new Promise(resolve=>setImmediate(resolve));if(correction.ids.join()!=='v204'||correction.value!=='日韩'||scope.executionPreview!==null)throw Error('wrong correction or stale preview');
if(!scope.selected.has('unrelated'))throw Error('main media selection changed');
await ui.change($('quick-issues-kind'),'');await ui.change($('quick-issues-search'),'');await ui.change($('quick-issues-status'),'handled');
if(!$('quick-issues-select').disabled||!Array.from($('quick-issues-list').querySelectorAll('input')).every(e=>e.disabled))throw Error('completed records selectable');
await ui.click($('quick-issues-export'));const body=await csv.text();if(body.split('\r\n').length!==210||!body.includes('已有成功记录')||!body.includes('/video/0.mp4'))throw Error('filtered export lost records');
const macPath='/generated/2024/Cafe\u0301/photo.jpg',windowsPath='\\\\NAS\\Share\\2024\\CAFÉ\\film.mp4';
await ui.change($('quick-issues-status'),'review');
scope.data.items.push({path:windowsPath,kind:'视频'});
scope.mediaIds[windowsPath]='generated-video';
scope.syncQuickIssueControls();scope.updateQuickIssues({items:[],skipped:[
  {path:macPath,reason:'日期待确认'},
  {path:windowsPath,reason:'地区待确认'},
  {path:'C:\\Generated\\2023\\Café\\photo.jpg',reason:'日期待确认'}
]});
await ui.change($('quick-issues-search'),'待确认　2024  CAFÉ');
const paths=Array.from(issueList.children).map(row=>row.children[1]?.textContent);
if(paths.join('\n')!==[macPath,windowsPath].join('\n'))throw Error('keywords across path and reason missed Unicode-equivalent matches');
await ui.change($('quick-issues-reason'),'地区待确认');
if(issueList.children.length!==1||issueList.children[0].children[1].textContent!==windowsPath)throw Error('reason filter ignored during search');
await ui.change($('quick-issues-status'),'all');
await ui.change($('quick-issues-kind'),'视频');
await ui.change($('quick-issues-reason'),'地区待确认');
await ui.click($('quick-issues-select'));
if(!$('quick-issues-summary').textContent.includes('已勾选 1 项'))throw Error('generated item not selected');
scope.syncQuickIssueControls();scope.updateQuickIssues({items:[],skipped:[{path:windowsPath,reason:'地区待确认'},{path:macPath,reason:'日期待确认'}]});
if($('quick-issues-status').value!=='all'||$('quick-issues-kind').value!=='视频'||$('quick-issues-search').value!=='待确认　2024  CAFÉ'||$('quick-issues-reason').value!=='地区待确认')throw Error('preview lost active filters');
if(!$('quick-issues-summary').textContent.includes('已勾选 0 项')||issueList.children.length!==1||issueList.children[0].children[1].textContent!==windowsPath)throw Error('preview carried stale selection or ignored filters');
scope.syncQuickIssueControls();scope.updateQuickIssues({items:[],skipped:[{path:windowsPath,reason:'地区仍待确认'}]});
if($('quick-issues-reason').value||issueList.children[0].children[1]?.textContent!==windowsPath)throw Error('obsolete reason blocked refreshed results');
await ui.change($('quick-issues-kind'),'');
await ui.change($('quick-issues-search'),'');
const uncertain=[
  {path:'/generated/photo.jpg',relative:'照片/待确认日期/photo.jpg'},
  {path:'/generated/clip.mp4',relative:'家庭视频/待确认日期/clip.mp4'},
  {path:'/generated/film.mp4',relative:'电影/待确认地区/film/film.mp4'}
];
scope.data.items.push(...uncertain.map((item,index)=>({path:item.path,kind:index?'视频':'照片'})));
scope.syncQuickIssueControls();scope.updateQuickIssues({items:uncertain,skipped:[]});
const reasonSelect=$('quick-issues-reason');
if(Array.from(reasonSelect.children).map(option=>option.value).join('|')!=='|待确认日期|待确认地区')throw Error('equivalent reasons split by file path');
await ui.change(reasonSelect,'待确认日期');
if(Array.from(issueList.children).map(row=>row.children[1].textContent).join('|')!=='/generated/photo.jpg|/generated/clip.mp4')throw Error('date filter did not include photos and home videos');
await ui.change($('quick-issues-kind'),'视频');
if(reasonSelect.value!=='待确认日期'||issueList.children.length!==1||issueList.children[0].children[1].textContent!=='/generated/clip.mp4')throw Error('media filter discarded an applicable reason');
await ui.change(reasonSelect,'待确认地区');
await ui.change($('quick-issues-kind'),'照片');
if(reasonSelect.value||issueList.children[0].children[1]?.textContent!=='/generated/photo.jpg')throw Error('inapplicable reason blocked photo results');
await ui.change($('quick-issues-kind'),'视频');
await ui.change(reasonSelect,'待确认日期');
await ui.change($('quick-issues-status'),'review');
if(reasonSelect.value!=='待确认日期')throw Error('status filter discarded an applicable reason');
await ui.change($('quick-issues-search'),'家庭视频');
if(issueList.children.length!==1||issueList.children[0].children[1].textContent!=='/generated/clip.mp4')throw Error('search lost suggested path detail');
scope.syncQuickIssueControls();scope.updateQuickIssues({items:[{...uncertain[1],relative:'家庭视频/待确认日期/new/clip.mp4'}],skipped:[]});
if(reasonSelect.value!=='待确认日期'||issueList.children[0].children[1]?.textContent!=='/generated/clip.mp4')throw Error('renamed destination reset the reason filter');
await ui.click($('quick-issues-export'));
if(!(await csv.text()).includes('家庭视频/待确认日期/new/clip.mp4'))throw Error('export lost detailed reason');
})().catch(e=>{console.error(e);process.exitCode=1;});
'''
        result=subprocess.run([node,'-e',code,str(Path(__file__).parent/'management.js'),str(Path(__file__).parent/'management_browse.js'),str(Path(__file__).parent/'frontend/issue-list-test.cjs')],capture_output=True,text=True,encoding='utf-8',timeout=15)
        self.assertEqual(result.returncode,0,result.stderr)


if __name__=='__main__':unittest.main()
