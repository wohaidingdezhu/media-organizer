from test_support import make_symlink
"""All sources and destinations here are freshly generated temporary data."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import sys
import time
import unittest
from unittest import mock

import file_operations as operations
from media_actions import MediaActions, file_signature, media_id
from organization_plan import OrganizationPlan


class OperationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.source, self.report, self.destination = [self.root / name for name in ('source', 'report', 'destination')]
        for path in (self.source, self.report, self.destination):
            path.mkdir()
        self.records = []
        for index in range(2):
            path = self.source / f'generated-{index}.png'
            path.write_bytes(b'generated photo ' + bytes([index]) * 64)
            info = path.stat()
            self.records.append({'path': str(path), 'kind': '照片', 'bytes': info.st_size,
                'mtime': info.st_mtime, 'source_signature': file_signature(info),
                'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'suggested_path': f'照片/旅行/{path.name}'})
        self.document = {'roots': [str(self.source)], 'files': self.records, 'duplicates': []}
        self.media = MediaActions(self.document)
        self.plan = OrganizationPlan(self.report, self.document)
        self.ids = [media_id(item['path']) for item in self.records]
        self.plan.set_states(self.ids, 'include')
        self.ops = operations.FileOperations(self.report, self.media, lambda: self.plan)
        self.before = {item['path']: (Path(item['path']).read_bytes(), Path(item['path']).stat().st_mtime_ns) for item in self.records}

    def finished(self, identifier):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            job = self.ops.snapshot(identifier)
            if job['status'] != 'running':
                return job
            time.sleep(.01)
        self.fail('generated batch did not finish')

    def recorded_job(self, number=1, mode='copy', status='cancelled', items=None):
        job = {'id': f'{number:024x}', 'mode': mode, 'status': status,
               'created_at': f'2026-10-04 12:00:{number:02d}', 'total': 2, 'items': items or [],
               'planned_items': [{'path': record['path'], 'target': str(self.destination/record['suggested_path']),
                                  'bytes': record['bytes']} for record in self.records]}
        self.ops._save_job(job)
        return job

    def test_complete_history_keeps_old_handled_paths_beyond_recent_twenty(self):
        old = self.recorded_job(mode='trash', status='complete')
        old['items'] = [dict(item, status='success') for item in old['planned_items']]
        self.ops._save_job(old)
        for number in range(2, 23):
            job = self.recorded_job(number, status='complete')
            job['items'] = [dict(item, status='success') for item in job['planned_items']]
            self.ops._save_job(job)
        reopened = operations.FileOperations(self.report, self.media, lambda: self.plan)
        with mock.patch.object(self.media, 'validate', side_effect=AssertionError('must not read originals')):
            history = reopened.history()
        self.assertEqual(history['record_count'], 22)
        self.assertEqual(len(history['jobs']), 20)
        self.assertNotIn(old['id'], [job['id'] for job in history['jobs']])
        for mode in ('copy', 'trash'):
            self.assertEqual(history['handled'][mode], sorted(self.before))

    def test_remaining_excludes_success_in_other_batches_including_old_history(self):
        job = self.recorded_job(24)
        for number in range(1, 23):
            other = self.recorded_job(number, status='complete')
            other['planned_items'] = [other['planned_items'][0 if number == 1 else 1]]
            other['total'] = 1
            other['items'] = [dict(item, status='success') for item in other['planned_items']]
            self.ops._save_job(other)
        self.assertNotIn(f'{1:024x}', [entry['id'] for entry in self.ops.history()['jobs']])
        with mock.patch.object(self.media, 'validate', side_effect=AssertionError('must not read originals')):
            result = self.ops.remaining(job['id'])
        self.assertEqual(result['ids'], [])
        self.assertEqual(len(result['skipped']), 2)
        self.assertTrue(all('成功' in item['reason'] for item in result['skipped']))

    def test_remaining_only_selects_known_cancelled_or_unstarted_and_never_executes(self):
        job = self.recorded_job()
        job['items'] = [dict(job['planned_items'][0], status='cancelled')]
        self.ops._save_job(job)
        self.plan.set_target(self.ids[0], 'review-again/photo.png')
        with mock.patch.object(self.media, 'validate', side_effect=AssertionError('must not read originals')), \
             mock.patch.object(operations, 'copy_one') as copy, mock.patch.object(operations, 'trash_one') as trash:
            result = self.ops.remaining(job['id'])
            self.assertEqual(result['ids'], self.ids)
            self.assertEqual(result['skipped'], [])
            copy.assert_not_called(); trash.assert_not_called()
        with self.assertRaises(ValueError):
            self.ops.preview('copy', result['ids'], str(self.destination))
        self.plan.set_states(self.ids, 'include')
        preview = self.ops.preview('copy', result['ids'], str(self.destination))
        self.assertEqual(Path(preview['items'][0]['target']).parts[-2:], ('review-again', 'photo.png'))
        self.assertFalse(any(self.destination.iterdir()))
        self.assertEqual(self.before, {path: (Path(path).read_bytes(), Path(path).stat().st_mtime_ns) for path in self.before})

    def test_remaining_skips_failed_unknown_processing_and_interrupted_results(self):
        for state in ('failed', 'unknown', 'processing'):
            job = self.recorded_job(status='stopped')
            job['items'] = [dict(job['planned_items'][0], status=state)]
            self.ops._save_job(job)
            with self.subTest(state=state):
                result = self.ops.remaining(job['id'])
                self.assertEqual(result['ids'], self.ids[1:])
                self.assertEqual(result['skipped'][0]['path'], self.records[0]['path'])
        job = self.recorded_job(status='running')
        with self.assertRaises(ValueError):
            self.ops.remaining(job['id'])
        other = self.recorded_job(2)
        self.assertEqual(self.ops.remaining(other['id'])['ids'], [])

    def test_remaining_reads_only_requested_report_ids_and_still_checks_the_saved_plan(self):
        job = self.recorded_job(mode='trash')
        self.plan.set_states(self.ids, 'pending')
        with mock.patch.object(self.plan, '_effective_items', side_effect=AssertionError('rebuilt all targets')), \
             mock.patch.object(self.media, 'validate', side_effect=AssertionError('opened original')):
            self.assertEqual(self.ops.remaining(job['id'])['ids'], self.ids)

        self.plan.set_states(self.ids, 'include')
        with mock.patch.object(self.plan, '_snapshot', side_effect=AssertionError('rebuilt folder totals')):
            self.assertEqual(self.ops.remaining(job['id'])['ids'], self.ids)
        saved = self.report / operations.STATE_FILE
        invalid = json.loads(saved.read_text(encoding='utf-8'))
        invalid['targets'] = {self.ids[1]: self.records[0]['suggested_path']}
        saved.write_text(json.dumps(invalid), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '冲突'):
            self.ops.remaining(job['id'])

    def test_remaining_refuses_broken_inventory_or_unreadable_history(self):
        job = self.recorded_job()
        broken = self.recorded_job(2, status='stopped')
        broken['items'] = [dict(broken['planned_items'][0], target='/synthetic/inconsistent', status='cancelled')]
        self.ops._save_job(broken)
        with self.assertRaises(ValueError):
            self.ops.remaining(job['id'])
        self.assertEqual(len(self.ops.history()['warnings']), 1)
        broken['items'] = []
        broken['planned_items'][1] = broken['planned_items'][0]
        self.ops._save_job(broken)
        with self.assertRaises(ValueError):
            self.ops.remaining(broken['id'])
        self.assertFalse(any(self.destination.iterdir()))

    def test_copy_is_confirmed_verified_keeps_originals_and_records_survive_restart(self):
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        self.assertFalse(any(self.destination.iterdir()))
        job = self.finished(self.ops.start(preview['token'])['id'])
        self.assertEqual(job['status'], 'complete')
        for source, result in zip(self.records, job['items']):
            self.assertEqual(Path(result['target']).read_bytes(), Path(source['path']).read_bytes())
            self.assertEqual(result['sha256'], source['sha256'])
            self.assertEqual(Path(result['target']).stat().st_mtime_ns, Path(source['path']).stat().st_mtime_ns)
        self.assertEqual(self.before, {path: (Path(path).read_bytes(), Path(path).stat().st_mtime_ns) for path in self.before})
        reopened = operations.FileOperations(self.report, self.media, lambda: self.plan)
        self.assertEqual(reopened.snapshot(job['id']), job)
        self.assertEqual(reopened.history()['jobs'][0], job)
        self.assertEqual(reopened.request_stop(job['id']), job)
        if sys.platform != 'win32':
            self.assertEqual((self.report/'operations'/f"{job['id']}.json").stat().st_mode & 0o777, 0o600)
        with self.assertRaises(ValueError):
            self.ops.start(preview['token'])

    def test_existing_case_equivalent_and_symlink_targets_never_overwrite(self):
        folder = self.destination/'照片'/'旅行'
        folder.mkdir(parents=True)
        existing = folder/'GENERATED-0.PNG'
        existing.write_bytes(b'keep this target')
        with self.assertRaises(ValueError):
            self.ops.preview('copy', self.ids[:1], str(self.destination))
        self.assertEqual(existing.read_bytes(), b'keep this target')
        other = self.root/'other'
        other.mkdir()
        make_symlink(self.destination/'link', other, target_is_directory=True)
        self.plan.set_target(self.ids[0], 'link/photo.png')
        self.plan.set_states(self.ids[:1], 'include')
        with self.assertRaises(OSError):
            self.ops.preview('copy', self.ids[:1], str(self.destination))
        self.assertEqual(list(other.iterdir()), [])

    def test_copy_preview_and_confirmation_list_each_shared_target_folder_once_per_check(self):
        records = []
        for number in range(200):
            video = number % 2
            path = self.source / f'样例-{number}.{"mp4" if video else "jpg"}'
            path.write_bytes(bytes([number]))
            info = path.stat()
            records.append(dict(path=str(path), kind='视频' if video else '照片', bytes=1,
                                mtime=info.st_mtime, source_signature=file_signature(info),
                                suggested_path=f'2026/12/{path.name}'))
        document = dict(self.document, files=records)
        report = self.root / 'many-copies'
        report.mkdir()
        plan = OrganizationPlan(report, document)
        ids = [media_id(record['path']) for record in records]
        plan.set_states(ids, 'include')
        ops = operations.FileOperations(report, MediaActions(document), lambda: plan)
        folder = self.destination / '2026' / '12'
        folder.mkdir(parents=True)
        (folder / 'existing.jpg').write_bytes(b'keep')
        with mock.patch.object(operations.os, 'listdir', wraps=operations.os.listdir) as listing:
            preview = ops.preview('copy', ids, str(self.destination))
            self.assertEqual([item['id'] for item in preview['items']], ids)
            self.assertEqual(listing.call_count, 3)
            listing.reset_mock()
            ops._validate_copy_plan(ops.previews[preview['token']])
            self.assertEqual(listing.call_count, 3)
        # 预览后出现的大写同名文件即使排在最后，也必须阻止整批启动。
        collision = folder / '样例-199.MP4'
        collision.write_bytes(b'keep existing video')
        with self.assertRaisesRegex(ValueError, '不会覆盖'):
            ops.start(preview['token'])
        self.assertEqual(collision.read_bytes(), b'keep existing video')
        self.assertEqual(len(list(folder.iterdir())), 2)
        self.assertFalse((report / 'operations').exists())

    def test_copy_rechecks_unicode_target_after_lock_even_with_a_missing_sibling_folder(self):
        self.plan.set_target(self.ids[0], 'missing/first.png')
        self.plan.set_target(self.ids[1], 'album/café.png')
        self.plan.set_states(self.ids, 'include')
        album = self.destination / 'album'
        album.mkdir()
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        collision = album / 'cafe\u0301.png'
        lock = self.ops._job_lock

        def add_conflict_before_lock():
            collision.write_bytes(b'keep existing photo')
            return lock()

        with mock.patch.object(self.ops, '_job_lock', side_effect=add_conflict_before_lock):
            with self.assertRaisesRegex(ValueError, '不会覆盖'):
                self.ops.start(preview['token'])
        self.assertFalse((self.destination / 'missing').exists())
        self.assertEqual(collision.read_bytes(), b'keep existing photo')
        self.assertFalse(operations._BATCH_LOCK.locked())

    def test_copy_destination_checks_all_roots_without_walking_unrelated_media(self):
        class IndexedRecords(dict):
            def values(self):
                raise AssertionError('walked every media path for a disjoint destination')

        sibling = self.root / 'source-backup'
        sibling.mkdir()
        nested = self.source / 'output'
        nested.mkdir()
        second = self.destination / 'second'
        second.mkdir()
        video = second / 'video.mp4'
        video.write_bytes(b'generated')
        extra = dict(path=str(video), kind='视频', bytes=video.stat().st_size, mtime=video.stat().st_mtime)
        document = dict(self.document, roots=[str(self.source), str(second)], files=self.records + [extra])
        media = MediaActions(document)
        ops = operations.FileOperations(self.report, media, lambda: self.plan)
        with mock.patch.object(media, 'records', IndexedRecords(media.records)):
            preview = ops.preview('copy', self.ids, str(sibling))
            self.assertEqual([item['id'] for item in preview['items']], self.ids)
        # 即使这批只选第一个来源，也不能把副本放进另一来源或含有原件的上级目录。
        for destination in (self.source, nested, second, self.destination, self.root):
            with self.subTest(destination=destination), self.assertRaisesRegex(ValueError, '原媒体|扫描来源'):
                ops.preview('copy', self.ids, str(destination))
        self.assertFalse(list(sibling.iterdir()))

    def test_copy_rejects_conflict_with_unselected_item_after_preview(self):
        preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
        saved = self.report / operations.STATE_FILE
        changed = json.loads(saved.read_text(encoding='utf-8'))
        changed['states'][self.ids[1]] = 'hold'
        changed['targets'] = {self.ids[1]: self.records[0]['suggested_path'].upper()}
        saved.write_text(json.dumps(changed), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '冲突'):
            self.ops.start(preview['token'])
        self.assertFalse(list(self.destination.iterdir()))
        self.assertFalse((self.report / 'operations').exists())

    def test_copy_rechecks_plan_without_folder_statistics_or_stale_selection(self):
        plan_for_edit = OrganizationPlan(self.report, self.document)
        with mock.patch.object(self.plan, '_snapshot', side_effect=AssertionError('rebuilt folder totals')):
            preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
            plan_for_edit.set_states(self.ids[:1], 'hold')
            with self.assertRaisesRegex(ValueError, '分类计划已变化'):
                self.ops.start(preview['token'])
            self.assertFalse(list(self.destination.iterdir()))
            plan_for_edit.set_states(self.ids[:1], 'include')
            new_preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
            result = self.finished(self.ops.start(new_preview['token'])['id'])
            self.assertEqual(result['status'], 'complete')
            self.assertEqual(result['items'][0]['sha256'], self.records[0]['sha256'])

    def test_unsafe_destination_pending_items_and_insufficient_space_are_rejected(self):
        for destination in (str(self.source), str(self.root), 'relative', str(self.source/'new')):
            with self.subTest(destination=destination), self.assertRaises((OSError, ValueError)):
                self.ops.preview('copy', self.ids, destination)
        self.plan.set_states(self.ids[:1], 'pending')
        with self.assertRaises(ValueError):
            self.ops.preview('copy', self.ids, str(self.destination))
        self.plan.set_states(self.ids, 'include')
        with mock.patch.object(operations.os, 'free_bytes', return_value=0), self.assertRaises(ValueError):
            self.ops.preview('copy', self.ids, str(self.destination))

    def test_changed_source_plan_or_destination_after_preview_cannot_execute(self):
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        self.plan.set_target(self.ids[0], '照片/other.png')
        with self.assertRaises(ValueError):
            self.ops.start(preview['token'])
        self.plan.set_states(self.ids, 'include')
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        self.destination.rename(self.root/'original-destination')
        self.destination.mkdir()
        with self.assertRaises(ValueError):
            self.ops.start(preview['token'])
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        Path(self.records[0]['path']).write_bytes(b'changed generated source')
        with self.assertRaises(ValueError):
            self.ops.start(preview['token'])
        self.assertFalse((self.report/'operations').exists())

    def test_copy_detects_changes_during_read_and_leaves_no_partial_file(self):
        source = Path(self.records[0]['path'])
        original = operations.os.read
        mutated = False
        def change_after_read(fd, count):
            nonlocal mutated
            data = original(fd, count)
            if not mutated:
                mutated = True
                source.write_bytes(b'temporary mutation during copy')
            return data
        with mock.patch.object(operations.os, 'read', side_effect=change_after_read), self.assertRaises(ValueError):
            operations.copy_one(self.media, self.ids[0], str(self.destination), self.records[0]['suggested_path'], self.records[0]['source_signature'])
        self.assertEqual(list(self.destination.rglob('*.png')), [])
        self.assertFalse(any(path.name.startswith('.media-copy') for path in self.destination.rglob('*')))

    def test_copy_reports_transfer_and_verification_progress(self):
        progress = []
        record = self.records[0]
        operations.copy_one(self.media, self.ids[0], str(self.destination), record['suggested_path'],
                            record['source_signature'], progress=lambda amount, phase: progress.append((amount, phase)))
        phases = {phase for amount, phase in progress}
        self.assertIn('copying', phases)
        self.assertIn('verifying', phases)
        self.assertEqual(progress[-1], (record['bytes'], 'verified'))
        self.assertEqual(Path(record['path']).read_bytes(), self.before[record['path']][0])

    def test_batch_failure_keeps_successful_copy_and_stops(self):
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        original = operations.copy_one
        count = 0
        def fail_second(*args):
            nonlocal count
            count += 1
            if count == 2:
                raise OSError('generated destination failure')
            return original(*args)
        with mock.patch.object(operations, 'copy_one', side_effect=fail_second):
            job = self.finished(self.ops.start(preview['token'])['id'])
        self.assertEqual(job['status'], 'stopped')
        self.assertEqual([item['status'] for item in job['items']], ['success', 'failed'])
        self.assertTrue(Path(job['items'][0]['target']).is_file())
        self.assertEqual(self.before, {path: (Path(path).read_bytes(), Path(path).stat().st_mtime_ns) for path in self.before})

    @mock.patch.object(operations.sys, 'platform', 'darwin')
    def test_trash_requires_preview_keeps_duplicate_and_never_uses_permanent_delete(self):
        self.document['duplicates'] = [{'paths': [item['path'] for item in self.records]}]
        plan = OrganizationPlan(self.report, self.document)
        self.ops.plan = lambda: plan
        with mock.patch.object(operations, 'trash_helper', return_value=Path('/synthetic/trash-component')):
            with self.assertRaises(ValueError):
                self.ops.preview('trash', self.ids)
            preview = self.ops.preview('trash', self.ids[:1])
            with mock.patch.object(operations.subprocess, 'run', return_value=type('Answer', (), {'returncode': 0, 'stdout': '{"ok": true, "trashed_path": "/synthetic/Trash/sample.png"}'})()) as run:
                job = self.finished(self.ops.start(preview['token'])['id'])
            self.assertEqual(job['status'], 'complete')
            command = run.call_args.args[0]
            self.assertEqual(command, [str(Path('/synthetic/trash-component'))])
            payload = json.loads(run.call_args.kwargs['input'])
            self.assertEqual(payload['path'], self.records[0]['path'])
            self.assertEqual(payload['signature'], self.records[0]['source_signature'])
            self.assertNotIn('shell', run.call_args.kwargs)
        # Native Trash is mocked; no personal files or real Trash were touched.
        self.assertEqual(self.before, {path: (Path(path).read_bytes(), Path(path).stat().st_mtime_ns) for path in self.before})

    @mock.patch.object(operations.sys, 'platform', 'darwin')
    def test_expiration_unknown_outcome_and_interrupted_journal_are_visible(self):
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        self.ops.previews[preview['token']]['expires'] = 0
        with self.assertRaises(ValueError):
            self.ops.start(preview['token'])
        with mock.patch.object(operations, 'trash_helper', return_value=Path('/synthetic/trash')):
            preview = self.ops.preview('trash', self.ids[:1])
            with mock.patch.object(operations.subprocess, 'run', side_effect=subprocess.TimeoutExpired('trash', 60)):
                job = self.finished(self.ops.start(preview['token'])['id'])
            self.assertEqual(job['items'][0]['status'], 'unknown')
        job['status'] = 'running'
        self.ops._save_job(job)
        reopened = operations.FileOperations(self.report, self.media, lambda: self.plan)
        self.assertEqual(reopened.snapshot(job['id'])['status'], 'interrupted')
        with self.assertRaises(ValueError):
            reopened.snapshot('../escape')

    def test_unwritable_or_symlink_journal_prevents_any_action(self):
        make_symlink(self.report/'operations', self.destination, target_is_directory=True)
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        with self.assertRaises(ValueError):
            self.ops.start(preview['token'])
        self.assertEqual(list(self.destination.iterdir()), [])

    def test_cleanup_requires_fresh_report_and_accessible_retained_duplicate(self):
        with mock.patch.object(operations, 'trash_helper', return_value=Path('/synthetic/trash')):
            self.records[0].pop('source_signature')
            with self.assertRaisesRegex(ValueError, '旧报告'):
                self.ops.preview('trash', self.ids[:1])
            self.records[0]['source_signature'] = file_signature(Path(self.records[0]['path']).stat())
            document = {**self.document, 'duplicates': [{'paths': [record['path'] for record in self.records]}]}
            plan = OrganizationPlan(self.report, document)
            self.ops.plan = lambda: plan
            preview = self.ops.preview('trash', self.ids[:1])
            Path(self.records[1]['path']).unlink()  # Generated sample only.
            with self.assertRaisesRegex(ValueError, '保留'):
                self.ops.preview('trash', self.ids[:1])
            with mock.patch.object(operations, 'trash_one') as trash:
                job = self.finished(self.ops.start(preview['token'])['id'])
                trash.assert_not_called()
            self.assertEqual(job['status'], 'stopped')
            self.assertTrue(Path(self.records[0]['path']).is_file())

    def test_trash_preview_limits_work_to_selected_groups_and_checks_every_keeper(self):
        class IndexedRecords(dict):
            def items(self):
                raise AssertionError("preview scanned the whole media library")

        selected, kept, records, groups = [], [], [], []
        for number in range(201):
            paths = []
            video = number % 2
            for side in range(2):
                path = self.source / f'pair-{number}-{side}.{"mp4" if video else "jpg"}'
                path.write_bytes(f'generated-{number}'.encode())
                info = path.stat()
                records.append({'path': str(path), 'kind': '视频' if video else '照片',
                                'bytes': info.st_size, 'mtime': info.st_mtime,
                                'source_signature': file_signature(info), 'suggested_path': path.name})
                paths.append(str(path))
            groups.append({'paths': paths})
            if number:
                selected.append(media_id(paths[1]))
                kept.append(media_id(paths[0]))
        document = dict(self.document, files=records, duplicates=groups)
        report = self.root / 'preview-many'
        report.mkdir()
        media, plan = MediaActions(document), OrganizationPlan(report, document)
        media.records = IndexedRecords(media.records)
        ops = operations.FileOperations(report, media, lambda: plan)
        plan.set_target(selected[-1], 'edited/last.jpg')
        with mock.patch.object(operations, 'trash_helper'), \
             mock.patch.object(plan, '_effective_items', side_effect=AssertionError('rebuilt all targets')), \
             mock.patch.object(media, 'validate', wraps=media.validate) as validate:
            preview = ops.preview('trash', selected)
            self.assertEqual([item['id'] for item in preview['items']], selected)
            self.assertEqual(preview['items'][-1]['relative'], 'edited/last.jpg')
            self.assertCountEqual([call.args[0] for call in validate.call_args_list], selected + kept)
            with self.assertRaisesRegex(ValueError, '至少保留'):
                ops.preview('trash', [selected[-1], kept[-1]])
            Path(media.records[kept[-1]]['path']).unlink()
            with self.assertRaisesRegex(ValueError, '保留文件'):
                ops.preview('trash', selected)

    def test_trash_preview_rejects_browse_only_keeper_and_accepts_another_valid_copy(self):
        first = self.records[0]
        path = self.source / 'retained.png'
        path.write_bytes(Path(first['path']).read_bytes())
        info = path.stat()
        third = dict(first, path=str(path), mtime=info.st_mtime, source_signature=file_signature(info),
                     suggested_path=path.name)
        files = [first, dict(first, path=str(self.source / 'archived.png'), browse_only=True), third]
        with mock.patch.object(operations, 'trash_helper'):
            for count in (2, 3):
                document = dict(self.document, files=files[:count],
                                duplicates=[{'paths': [entry['path'] for entry in files[:count]]}])
                report = self.root / f'keeper-{count}'
                report.mkdir()
                plan = OrganizationPlan(report, document)
                ops = operations.FileOperations(report, MediaActions(document), lambda: plan)
                if count == 2:
                    with self.assertRaisesRegex(ValueError, '保留文件'):
                        ops.preview('trash', self.ids[:1])
                else:
                    preview = ops.preview('trash', self.ids[:1])
                    self.assertEqual([item['id'] for item in preview['items']], self.ids[:1])

    def test_trash_preview_rechecks_included_conflicts_without_folder_stats(self):
        with mock.patch.object(operations, 'trash_helper'), \
             mock.patch.object(self.plan, '_snapshot', side_effect=AssertionError('rebuilt folder totals')):
            self.ops.preview('trash', self.ids[:1])
            saved = self.report / operations.STATE_FILE
            invalid = json.loads(saved.read_text(encoding='utf-8'))
            invalid['targets'] = {self.ids[1]: self.records[0]['suggested_path']}
            saved.write_text(json.dumps(invalid), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, '冲突'):
                self.ops.preview('trash', self.ids[:1])

    def test_batch_checks_only_current_duplicate_group(self):
        records, groups, selected = [], [], []
        for number in range(104):
            paths = []
            for side in range(2):
                path = self.source / f'group-{number:03d}-{side}.jpg'
                path.write_bytes(f'generated-{number}'.encode())
                info = path.stat()
                records.append({'path': str(path), 'kind': '照片', 'bytes': info.st_size,
                    'mtime': info.st_mtime, 'source_signature': file_signature(info),
                    'suggested_path': f'照片/{path.name}'})
                paths.append(str(path))
            groups.append({'paths': paths})
            selected.append(media_id(paths[0]))
        document = {'roots': [str(self.source)], 'files': records, 'duplicates': groups}
        report = self.root / 'report-many'; report.mkdir()
        media, plan = MediaActions(document), OrganizationPlan(report, document)
        ops = operations.FileOperations(report, media, lambda: plan)
        snapshot = {record['id']: record for record in plan.snapshot()['items']}
        index = ops._duplicate_index(selected, snapshot)
        with mock.patch.object(media, 'validate', wraps=media.validate) as validate:
            for identifier in selected:
                ops._check_kept_duplicates(selected, index=index, focus_id=identifier)
        self.assertEqual(validate.call_count, 104)
        # Exercise the real batch orchestration, with the system trash replaced.
        with mock.patch.object(operations, 'trash_helper', return_value=Path('/synthetic/trash')), \
             mock.patch.object(operations, 'trash_one', return_value={'trashed_path': 'generated'}) as trash, \
             mock.patch.object(media, 'validate', wraps=media.validate) as validate, \
             mock.patch.object(plan, 'trash_items', wraps=plan.trash_items) as read_plan:
            preview = ops.preview('trash', selected)
            identifier = ops.start(preview['token'])['id']
            # This performs over 200 durable journal writes for 104 files.
            # Busy Windows CI disks can legitimately exceed 15 seconds; this
            # is a correctness test, not a storage-speed benchmark.
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                job = ops.snapshot(identifier)
                if job['status'] != 'running':
                    break
                time.sleep(.01)
            if job['status'] == 'running':
                ops.request_stop(identifier)
                stop_deadline = time.monotonic() + 30
                while time.monotonic() < stop_deadline and ops.snapshot(identifier)['status'] == 'running':
                    time.sleep(.05)
                self.fail('批量操作超时，已请求安全停止')
        self.assertEqual(job['status'], 'complete')
        self.assertEqual(trash.call_count, 104)
        # With the trash function replaced, items are checked in the preview
        # and at start; each keeper is checked once at preview and once at runtime.
        self.assertEqual(validate.call_count, 416)
        self.assertEqual(read_plan.call_count, 2)

    def test_batch_rechecks_keeper_and_never_counts_another_selected_file(self):
        third = self.source / 'generated-third.png'
        third.write_bytes(b'generated retained duplicate')
        info = third.stat()
        extra = {'path': str(third), 'kind': '照片', 'bytes': info.st_size,
                 'mtime': info.st_mtime, 'source_signature': file_signature(info),
                 'suggested_path': '照片/旅行/' + third.name}
        document = {**self.document, 'files': self.records + [extra],
                    'duplicates': [{'paths': [r['path'] for r in self.records + [extra]]}]}
        report = self.root / 'report-three'; report.mkdir()
        media, plan = MediaActions(document), OrganizationPlan(report, document)
        ops = operations.FileOperations(report, media, lambda: plan)
        selected = [media_id(record['path']) for record in self.records]
        with mock.patch.object(operations, 'trash_helper', return_value=Path('/synthetic/trash')):
            preview = ops.preview('trash', selected)
            calls = []
            def trash(_media, identifier, _signature):
                calls.append(identifier)
                third.unlink()  # Simulate an external change between items.
                return {'trashed_path': 'generated'}
            with mock.patch.object(operations, 'trash_one', side_effect=trash):
                identifier = ops.start(preview['token'])['id']
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    job = ops.snapshot(identifier)
                    if job['status'] != 'running':
                        break
                    time.sleep(.01)
        self.assertEqual(calls, selected[:1])
        self.assertEqual(job['status'], 'stopped')
        self.assertEqual(job['items'][1]['status'], 'failed')
        self.assertIn(str(third), job['items'][1]['error'])
        self.assertIn('当前文件未删除', job['items'][1]['error'])
        self.assertIn('查看完成记录', job['items'][1]['error'])
        self.assertTrue(all(Path(record['path']).exists() for record in self.records))

    def test_batch_stops_if_plan_is_replaced_between_files(self):
        with mock.patch.object(operations, 'trash_helper', return_value=Path('/synthetic/trash')):
            preview = self.ops.preview('trash', self.ids)
            def trash(_media, identifier, _signature):
                (self.report / 'organization-plan.json').write_text('invalid generated plan', encoding='utf-8')
                return {'trashed_path': 'generated'}
            with mock.patch.object(operations, 'trash_one', side_effect=trash) as trash_mock:
                job = self.finished(self.ops.start(preview['token'])['id'])
        self.assertEqual(trash_mock.call_count, 1)
        self.assertEqual(job['status'], 'stopped')
        self.assertEqual(job['items'][1]['status'], 'failed')
        self.assertTrue(all(Path(record['path']).exists() for record in self.records))

    def test_plan_marker_detects_same_size_edit_even_if_mtime_is_restored(self):
        path = self.report / 'organization-plan.json'
        original = path.read_bytes()
        info = path.stat()
        signature = operations.file_signature
        # Simulate a platform where the stable identity timestamp does not
        # change when contents are edited in place.
        def stable_time(st):
            return signature(st)[:4] + [0]
        with mock.patch.object(operations, 'file_signature', side_effect=stable_time):
            before = self.ops._plan_marker()
            path.write_bytes(b'X' + original[1:])
            os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
            after = self.ops._plan_marker()
        self.assertNotEqual(before, after)

    def test_controller_cannot_quit_during_file_operations(self):
        operations._BATCH_LOCK.acquire()
        try:
            callback = mock.Mock()
            with self.assertRaisesRegex(ValueError, '等待完成'):
                operations.shutdown_when_idle(callback)
            callback.assert_not_called()
        finally:
            operations._BATCH_LOCK.release()

    def test_live_batch_progress_is_shared_with_another_viewer(self):
        entered, release = threading.Event(), threading.Event()
        original = operations.copy_one
        def paused_copy(*args):
            args[-2](23, 'copying')
            entered.set()
            if not release.wait(5):
                raise ValueError('generated test timed out')
            return original(*args)
        preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
        reopened = operations.FileOperations(self.report, self.media, lambda: self.plan)
        with mock.patch.object(operations, 'copy_one', side_effect=paused_copy):
            job = self.ops.start(preview['token'])
            try:
                self.assertTrue(entered.wait(2))
                snapshot = reopened.snapshot(job['id'])
                self.assertEqual(snapshot['status'], 'running')
                self.assertEqual(snapshot['items'][0]['processed_bytes'], 23)
                self.assertEqual(reopened.history()['jobs'][0], snapshot)
                with self.assertRaises(ValueError):
                    reopened.remaining(job['id'])
                callback = mock.Mock()
                with self.assertRaisesRegex(ValueError, '等待完成'):
                    reopened.update_plan(callback)
                callback.assert_not_called()
            finally:
                release.set()
                result = self.finished(job['id'])
        self.assertEqual(result['status'], 'complete')
        self.assertEqual(reopened.snapshot(job['id'])['status'], 'complete')

    def test_another_process_lock_reports_live_status_and_prevents_execution(self):
        identifier = 'f' * 24
        job = {'id': identifier, 'mode': 'copy', 'status': 'running',
               'created_at': '2026-10-04 12:00:00', 'total': 1, 'items': []}
        self.ops._save_job(job)
        lock = self.report/'operations'/'.batch-lock'
        lock.write_text(identifier)
        script = ('import portable_lock as fcntl,os,sys; fd=os.open(sys.argv[1],os.O_RDWR); '
                  'fcntl.flock(fd,fcntl.LOCK_EX); print("locked",flush=True); sys.stdin.read(1); '
                  'assert os.path.isfile(sys.argv[2]); print("stop received",flush=True)')
        child = subprocess.Popen([sys.executable, '-c', script, str(lock), str(lock.parent/('.stop-'+identifier))],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(child.stdout.readline().strip(), 'locked')
            self.assertEqual(self.ops.snapshot(identifier)['status'], 'external_running')
            self.assertEqual(self.ops.history()['jobs'][0]['status'], 'external_running')
            self.assertTrue(self.ops.request_stop(identifier)['stop_requested'])
            preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
            with self.assertRaisesRegex(ValueError, '另一服务'):
                self.ops.start(preview['token'])
            with self.assertRaisesRegex(ValueError, '另一服务'):
                self.ops.update_plan(lambda: self.plan.set_states(self.ids, 'hold'))
            self.assertEqual(list(self.destination.iterdir()), [])
        finally:
            output, _ = child.communicate('x', timeout=5)
            self.assertIn('stop received', output)
        self.assertEqual(self.ops.snapshot(identifier)['status'], 'interrupted')
        self.assertEqual(self.ops.update_plan(lambda: self.plan.set_states(self.ids, 'hold'))['counts']['hold'], 2)

    def test_corrupt_history_is_visible_without_hiding_valid_records(self):
        preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
        job = self.finished(self.ops.start(preview['token'])['id'])
        directory = self.report/'operations'
        (directory/('a'*24+'.json')).write_text('{broken generated json')
        (directory/('b'*24+'.json')).write_text(json.dumps({
            'id': 'b'*24, 'mode': 'copy', 'status': 'running', 'total': 1, 'items': [None]}))
        reopened = operations.FileOperations(self.report, self.media, lambda: self.plan)
        history = reopened.history()
        self.assertEqual(history['jobs'], [job])
        self.assertEqual(len(history['warnings']), 2)
        self.assertTrue((directory/('a'*24+'.json')).exists())

    def test_plan_is_revalidated_after_acquiring_process_lock(self):
        preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
        original = self.ops._job_lock
        def concurrent_edit():
            self.plan.set_states(self.ids[:1], 'hold')
            return original()
        with mock.patch.object(self.ops, '_job_lock', side_effect=concurrent_edit):
            with self.assertRaisesRegex(ValueError, '分类计划已变化'):
                self.ops.start(preview['token'])
        self.assertEqual(list(self.destination.iterdir()), [])
        self.assertFalse(operations._BATCH_LOCK.locked())

    def test_thread_start_failure_releases_locks_and_does_not_show_live_job(self):
        preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
        with mock.patch.object(operations.threading.Thread, 'start', side_effect=RuntimeError('generated failure')):
            with self.assertRaises(RuntimeError):
                self.ops.start(preview['token'])
        self.assertEqual(self.ops.history()['jobs'][0]['status'], 'interrupted')
        self.assertEqual(list(self.destination.iterdir()), [])
        self.assertFalse(operations._BATCH_LOCK.locked())
        self.ops.update_plan(lambda: self.plan.set_states(self.ids, 'hold'))

    def test_completion_during_lock_probe_is_not_reported_as_interrupted(self):
        identifier = 'e'*24
        job = {'id': identifier, 'mode': 'copy', 'status': 'running', 'total': 1, 'items': []}
        self.ops._save_job(job)
        def finished_before_probe(_):
            job.update(status='complete', items=[{'path': self.records[0]['path'],
                'target': str(self.destination/'sample.png'), 'status': 'success'}])
            self.ops._save_job(job)
            return False
        for history in (False, True):
            with self.subTest(history=history):
                job.update(status='running', items=[])
                self.ops._save_job(job)
                with mock.patch.object(self.ops, '_record_is_active', side_effect=finished_before_probe):
                    result = self.ops.history()['jobs'][0] if history else self.ops.snapshot(identifier)
                    self.assertEqual(result['status'], 'complete')

    def test_cancel_copy_during_transfer_and_verification_cleans_only_temporary(self):
        record = self.records[0]
        for phase in ('copying', 'verifying'):
            stop = threading.Event()
            def progress(amount, current):
                if current == phase and amount > 0:
                    stop.set()
            with self.subTest(phase=phase), self.assertRaises(operations.OperationCancelled):
                operations.copy_one(self.media, self.ids[0], str(self.destination), record['suggested_path'],
                    record['source_signature'], progress=progress, cancelled=stop.is_set)
            self.assertEqual(list(self.destination.rglob('*.png')), [])
            self.assertFalse(any(path.name.startswith('.media-copy-') for path in self.destination.rglob('*')))
            self.assertEqual(Path(record['path']).read_bytes(), self.before[record['path']][0])

    def test_stop_at_verification_start_does_not_read_the_copy(self):
        record = self.records[0]
        stop = threading.Event()
        fdopen = operations.os.fdopen
        class VerificationStream:
            def __init__(self, stream):
                self.stream = stream
            def __enter__(self):
                return self
            def __exit__(self, *args):
                self.stream.close()
            def read(self, size):
                self_test.fail('停止后不应继续读取副本')
        self_test = self
        def tracked_open(descriptor, mode, *args, **kwargs):
            stream = fdopen(descriptor, mode, *args, **kwargs)
            return VerificationStream(stream) if mode == 'rb' and stop.is_set() else stream
        def progress(amount, phase):
            if phase == 'verifying':
                stop.set()
        with mock.patch.object(operations.os, 'fdopen', side_effect=tracked_open), self.assertRaises(operations.OperationCancelled):
            operations.copy_one(self.media, self.ids[0], str(self.destination), record['suggested_path'],
                                record['source_signature'], progress=progress, cancelled=stop.is_set)
        self.assertFalse(any(path.name.startswith('.media-copy-') for path in self.destination.rglob('*')))
        self.assertEqual(Path(record['path']).read_bytes(), self.before[record['path']][0])

    def test_stop_at_end_of_transfer_skips_expensive_sync(self):
        record = self.records[0]
        stop = threading.Event()
        read = operations.os.read
        def stop_at_eof(descriptor, size):
            chunk = read(descriptor, size)
            if not chunk:
                stop.set()
            return chunk
        with mock.patch.object(operations.os, 'read', side_effect=stop_at_eof), \
             mock.patch.object(operations.os, 'fsync') as sync, \
             self.assertRaises(operations.OperationCancelled):
            operations.copy_one(self.media, self.ids[0], str(self.destination), record['suggested_path'],
                                record['source_signature'], cancelled=stop.is_set)
        sync.assert_not_called()
        self.assertFalse(any(path.name.startswith('.media-copy-') for path in self.destination.rglob('*')))
        self.assertEqual(Path(record['path']).read_bytes(), self.before[record['path']][0])

    def test_stop_before_first_file_keeps_complete_pending_list(self):
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        queued = []
        with mock.patch.object(operations.threading.Thread, 'start', autospec=True, side_effect=queued.append):
            job = self.ops.start(preview['token'])
        try:
            self.assertTrue(self.ops.request_stop(job['id'])['stop_requested'])
            self.assertTrue(self.ops.request_stop(job['id'])['stop_requested'])
        finally:
            queued[0].run()
        result = self.ops.snapshot(job['id'])
        self.assertEqual(result['status'], 'cancelled')
        self.assertEqual(result['items'], [])
        self.assertEqual([item['path'] for item in result['planned_items']], [record['path'] for record in self.records])
        self.assertEqual(self.ops.remaining(job['id'])['ids'], self.ids)
        self.assertFalse(any(self.destination.iterdir()))
        self.assertEqual(self.ops.request_stop(job['id']), result)
        self.assertEqual(operations.FileOperations(self.report, self.media, lambda: self.plan).snapshot(job['id']), result)

    def test_stop_after_copy_is_published_keeps_verified_copy(self):
        record = self.records[0]
        stop = threading.Event()
        def progress(amount, phase):
            if phase == 'verified':
                stop.set()
        result = operations.copy_one(self.media, self.ids[0], str(self.destination), record['suggested_path'],
            record['source_signature'], progress=progress, cancelled=stop.is_set)
        self.assertTrue(stop.is_set())
        self.assertEqual(Path(result['target']).read_bytes(), self.before[record['path']][0])
        self.assertEqual(result['sha256'], record['sha256'])
        self.assertFalse(list(self.destination.rglob('.media-copy-*')))

    def test_stop_from_second_viewer_keeps_completed_copy_and_releases_locks(self):
        entered, release = threading.Event(), threading.Event()
        original = operations.copy_one
        count = 0
        def pause_second(*args):
            nonlocal count
            count += 1
            if count == 2:
                entered.set()
                if not release.wait(5):
                    raise ValueError('generated test timeout')
            return original(*args)
        reopened = operations.FileOperations(self.report, self.media, lambda: self.plan)
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        with mock.patch.object(operations, 'copy_one', side_effect=pause_second):
            job = self.ops.start(preview['token'])
            try:
                self.assertTrue(entered.wait(2))
                self.assertTrue(reopened.request_stop(job['id'])['stop_requested'])
            finally:
                release.set()
                result = self.finished(job['id'])
        self.assertEqual(result['status'], 'cancelled')
        self.assertEqual([item['status'] for item in result['items']], ['success', 'cancelled'])
        self.assertEqual(reopened.remaining(job['id'])['ids'], self.ids[1:])
        self.assertEqual(Path(result['items'][0]['target']).read_bytes(), self.before[result['items'][0]['path']][0])
        self.assertFalse(Path(result['items'][1]['target']).exists())
        self.ops.update_plan(lambda: self.plan.set_states(self.ids, 'hold'))

    def test_stop_trash_waits_for_current_system_result_and_preserves_unknown_outcome(self):
        for unknown in (False, True):
            entered, release = threading.Event(), threading.Event()
            def paused_trash(*args):
                entered.set()
                if not release.wait(5):
                    raise ValueError('generated test timeout')
                if unknown:
                    raise operations.OutcomeUnknown('generated uncertain system result')
                return {'trashed_path': '/synthetic/Trash/generated.png'}
            with self.subTest(unknown=unknown), mock.patch.object(operations, 'trash_helper', return_value=Path('/synthetic/trash')):
                preview = self.ops.preview('trash', self.ids)
                with mock.patch.object(operations, 'trash_one', side_effect=paused_trash) as trash:
                    job = self.ops.start(preview['token'])
                    try:
                        self.assertTrue(entered.wait(2))
                        self.ops.request_stop(job['id'])
                    finally:
                        release.set()
                        result = self.finished(job['id'])
                    self.assertEqual(trash.call_count, 1)
            self.assertEqual(result['status'], 'stopped' if unknown else 'cancelled')
            self.assertEqual(result['items'][0]['status'], 'unknown' if unknown else 'success')
            self.assertEqual(len(result['planned_items']), 2)
        self.assertEqual(self.before, {path: (Path(path).read_bytes(), Path(path).stat().st_mtime_ns) for path in self.before})

    def test_stop_marker_symlink_is_rejected_and_does_not_touch_target(self):
        preview = self.ops.preview('copy', self.ids[:1], str(self.destination))
        queued = []
        with mock.patch.object(operations.threading.Thread, 'start', autospec=True, side_effect=queued.append):
            job = self.ops.start(preview['token'])
        marker = self.report/'operations'/('.stop-'+job['id'])
        victim = self.root/'generated-unrelated.txt';victim.write_bytes(b'keep this sample')
        try:
            make_symlink(marker, victim)
            with self.assertRaises(OSError):
                self.ops.request_stop(job['id'])
        finally:
            queued[0].run()
        self.assertEqual(self.ops.snapshot(job['id'])['status'], 'stopped')
        self.assertEqual(victim.read_bytes(), b'keep this sample')
        self.assertEqual(list(self.destination.iterdir()), [])

    def test_cleanup_failure_is_reported_as_problem_instead_of_safe_stop(self):
        original_copy, original_unlink = operations.copy_one, operations.os.unlink
        def stop_after_transfer(*args):
            progress = args[-2]
            def stop(amount, phase):
                progress(amount, phase)
                if phase == 'copying' and amount > 0:
                    self.ops.request_stop(next(iter(self.ops.jobs)))
            return original_copy(*args[:-2], stop, args[-1])
        def fail_only_generated_temporary(path, *args, **kwargs):
            if str(path).startswith('.media-copy-'):
                raise OSError('generated temporary cleanup failure')
            return original_unlink(path, *args, **kwargs)
        preview = self.ops.preview('copy', self.ids, str(self.destination))
        with mock.patch.object(operations, 'copy_one', side_effect=stop_after_transfer), \
             mock.patch.object(operations.os, 'unlink', side_effect=fail_only_generated_temporary):
            result = self.finished(self.ops.start(preview['token'])['id'])
        self.assertEqual(result['status'], 'stopped')
        self.assertEqual(result['items'][0]['status'], 'failed')
        self.assertIn('cleanup failure', result['items'][0]['error'])
        self.assertEqual(len(list(self.destination.rglob('.media-copy-*'))), 1)
        self.assertFalse(Path(result['items'][0]['target']).exists())
        self.assertEqual(self.before, {path: (Path(path).read_bytes(), Path(path).stat().st_mtime_ns) for path in self.before})
