"""Safe handling of stale library entries using generated temporary media."""
import hashlib
import json
from pathlib import Path
import tempfile
import time
import threading
import unittest
from unittest import mock
from urllib.parse import urlsplit

import file_operations
import library_server
from media_actions import MediaActions, file_signature, media_id
from test_library_server import MemoryServer, request
from test_support import make_symlink, stop_file_checks


class MissingRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.output = Path(self.temp.name).resolve()
        self.source = self.output / 'source'
        self.source.mkdir()
        self.report = self.output / 'scan-test'
        self.report.mkdir()
        self.paths = [self.source / 'left.jpg', self.source / 'right.jpg']
        for path in self.paths:
            path.write_bytes(b'generated identical test image')
        digest = hashlib.sha256(self.paths[0].read_bytes()).hexdigest()
        records = []
        for path in self.paths:
            info = path.stat()
            records.append({'path': str(path), 'kind': '照片', 'bytes': info.st_size,
                            'mtime': info.st_mtime, 'sha256': digest,
                            'source_signature': file_signature(info),
                            'suggested_path': '照片/' + path.name})
        self.doc = {'roots': [str(self.source)], 'files': records,
                    'duplicates': [{'paths': [str(p) for p in self.paths],
                                    'sha256': digest, 'bytes_each': records[0]['bytes']}],
                    'video_library': {'groups': []}}
        (self.report / 'report.json').write_text(json.dumps(self.doc), encoding='utf-8')
        with mock.patch.object(library_server, 'ThreadingHTTPServer', MemoryServer):
            self.server, url = library_server.create_library_server(self.report, self.output)
        self.prefix = urlsplit(url).path.removesuffix('library.html')
        self.origin = f'http://127.0.0.1:{self.server.server_port}'
        self.addCleanup(stop_file_checks, self.server.missing_monitor)

    def test_fixture_cleanup_waits_for_active_file_check_before_removing_source(self):
        monitor = self.server.missing_monitor
        cleanup, args, kwargs = self._cleanups[-1]
        entered, release = threading.Event(), threading.Event()
        stopping, finished = threading.Event(), threading.Event()
        failures = []
        original_stop = monitor.stop

        def blocked(_identifier):
            entered.set()
            release.wait(3)
            return 'available'

        def signal_stop():
            original_stop()
            stopping.set()

        def close_fixture_monitor():
            try:
                cleanup(*args, **kwargs)
            except BaseException as error:
                failures.append(error)
            finally:
                finished.set()

        with mock.patch.object(monitor.media, 'availability', side_effect=blocked), mock.patch.object(monitor, 'stop', side_effect=signal_stop):
            self.assertTrue(monitor.request_scan(force=True))
            self.assertTrue(entered.wait(2))
            waiter = threading.Thread(target=close_fixture_monitor)
            waiter.start()
            try:
                self.assertTrue(stopping.wait(2) or finished.is_set())
                self.assertFalse(finished.is_set(), 'temporary sources could be removed while their check still runs')
            finally:
                release.set()
                waiter.join(3)
            self.assertFalse(waiter.is_alive())
            self.assertEqual(failures, [])
            self.assertFalse(monitor.status()['scanning'])

    def run_check(self):
        monitor = self.server.missing_monitor
        deadline = time.monotonic() + 3
        while monitor.snapshot()[1]['scanning'] and time.monotonic() < deadline:
            time.sleep(.005)
        self.assertTrue(monitor.request_scan(force=True))
        while monitor.snapshot()[1]['scanning'] and time.monotonic() < deadline:
            time.sleep(.005)
        self.assertFalse(monitor.snapshot()[1]['scanning'])

    def preview(self, path):
        with mock.patch.object(file_operations, 'trash_helper', return_value=Path('/temporary/mock')):
            headers, body = request(self.server, self.prefix + 'api/operations/preview', 'POST',
                                    {'mode': 'trash', 'ids': [media_id(str(path))]}, origin=self.origin)
        return headers, json.loads(body)

    def test_missing_check_can_retry_when_background_thread_cannot_start(self):
        from missing_monitor import MissingMonitor
        for priority_only in (False, True):
            with self.subTest(priority_only=priority_only):
                monitor = MissingMonitor(MediaActions(self.doc), delay=0)
                self.addCleanup(monitor.stop)
                path = str(self.paths[0])
                if priority_only:
                    monitor.mark_missing([path])
                run = monitor.recheck_missing if priority_only else lambda: monitor.request_scan(force=True)
                with mock.patch('missing_monitor.threading.Thread.start', side_effect=RuntimeError('thread unavailable')):
                    with self.assertRaisesRegex(OSError, '后台文件检查暂时无法启动'):
                        run()
                paths, status = monitor.snapshot()
                self.assertFalse(status['scanning'])
                if priority_only:
                    self.assertIn(path, paths)
                    self.assertIn(path, monitor.priority)
                self.assertTrue(run())
                deadline = time.monotonic() + 3
                while monitor.status()['scanning'] and time.monotonic() < deadline:
                    time.sleep(.005)
                self.assertFalse(monitor.status()['scanning'])
                self.assertNotIn(path, monitor.snapshot()[0])

    def test_failed_background_check_returns_retryable_response(self):
        monitor = self.server.missing_monitor
        self.run_check()
        with monitor.lock:
            monitor.completed_at = 0
        with mock.patch('missing_monitor.threading.Thread.start', side_effect=RuntimeError('thread unavailable')):
            headers, body = request(self.server, self.prefix + 'api/media/availability')
        self.assertIn('503', headers)
        self.assertIn('请稍后重试', json.loads(body)['error'])
        self.assertFalse(monitor.status()['scanning'])
        headers, body = request(self.server, self.prefix + 'api/media/availability')
        self.assertIn('200 OK', headers)
        self.assertIn('scanning', json.loads(body))

    def center(self):
        headers, body = request(self.server, self.prefix + 'api/center')
        self.assertIn('200 OK', headers)
        return json.loads(body)

    def test_missing_retained_file_hides_until_it_returns_and_no_file_is_deleted(self):
        self.paths[1].unlink()
        headers, result = self.preview(self.paths[0])
        self.assertIn('400', headers)
        self.assertIn(str(self.paths[1]), result['error'])
        self.assertEqual(result['missing_count'], 1)
        self.assertTrue(self.paths[0].is_file())
        center = self.center()
        self.assertEqual(center['missing_files'], 1)
        self.assertEqual(len(center['items']), 1)
        self.paths[1].write_bytes(b'generated identical test image')
        self.run_check()
        self.assertEqual(self.center()['missing_files'], 0)
        self.assertEqual(len(self.center()['items']), 2)
        self.assertEqual(self.center()['unavailable_files'], 0)

    def test_selected_missing_file_hides_but_disconnected_root_never_hides(self):
        self.paths[0].unlink()
        headers, result = self.preview(self.paths[0])
        self.assertIn('400', headers)
        self.assertEqual(result['missing_count'], 1)
        self.assertEqual(self.center()['missing_files'], 1)
        # Center loading starts an asynchronous check. Drain it before renaming
        # the generated directory: Windows rejects renames while it is in use.
        self.run_check()
        # An inaccessible root is not evidence of a missing file and restores
        # the previously hidden entry until the source is available again.
        self.source.rename(self.output / 'offline')
        self.run_check()
        self.assertEqual(self.center()['missing_files'], 0)
        self.assertEqual(len(self.center()['items']), 2)
        self.assertEqual(self.center()['unavailable_files'], 2)

    def test_permission_errors_and_changed_device_do_not_claim_missing(self):
        manager = MediaActions(self.doc)
        identifier = media_id(str(self.paths[0]))
        with mock.patch('media_actions.checked_stat', side_effect=PermissionError('denied')):
            self.assertEqual(manager.availability(identifier), 'unavailable')
        manager.records[identifier]['source_signature'][0] += 1
        self.paths[0].unlink()
        self.assertEqual(manager.availability(identifier), 'unavailable')

    def test_symlink_replacement_is_not_mistaken_for_missing(self):
        manager = MediaActions(self.doc)
        identifier = media_id(str(self.paths[0]))
        self.paths[0].unlink()
        make_symlink(self.paths[0], self.paths[1])
        self.assertEqual(manager.availability(identifier), 'unavailable')
        with self.assertRaises(ValueError):
            manager.validate(identifier)

    def test_changed_retained_file_explains_which_file_and_stops(self):
        self.paths[1].write_bytes(b'changed generated data')
        headers, result = self.preview(self.paths[0])
        self.assertIn('400', headers)
        self.assertIn(str(self.paths[1]), result['error'])
        self.assertIn('当前文件未删除', result['error'])
        self.assertNotIn('missing_count', result)
        self.assertTrue(all(path.is_file() for path in self.paths))

    def test_background_check_finds_moved_file_without_attempting_delete(self):
        self.paths[0].unlink()
        # Viewing a catalog kicks off one asynchronous check, not a full scan
        # on the request thread. Poll the tiny status endpoint for completion.
        initial = self.center()
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            headers, body = request(self.server, self.prefix + 'api/media/availability')
            self.assertIn('200 OK', headers)
            status = json.loads(body)
            if not status['scanning']:
                break
            time.sleep(.005)
        self.assertEqual(status['checked'], 2)
        self.assertEqual(status['missing_count'], 1)
        self.assertFalse(self.server.missing_monitor.request_scan(), 'full check must not repeat on each request')
        self.assertGreaterEqual(status['revision'], initial['availability_revision'])
        center = self.center()
        self.assertEqual(center['missing_files'], 1)
        self.assertEqual(center['availability_revision'], status['revision'])
        self.assertTrue(self.paths[1].is_file())

    def test_checks_do_not_overlap_and_stop_on_service_close(self):
        from missing_monitor import MissingMonitor
        manager = MediaActions(self.doc)
        entered, release = threading.Event(), threading.Event()
        def slow(_identifier):
            entered.set()
            release.wait(3)
            return 'available'
        monitor = MissingMonitor(manager, delay=0)
        self.addCleanup(release.set)
        with mock.patch.object(manager, 'availability', side_effect=slow):
            self.assertTrue(monitor.request_scan())
            self.assertTrue(entered.wait(2))
            self.assertFalse(monitor.request_scan(force=True))
            monitor.stop()
            release.set()
            deadline = time.monotonic() + 3
            while monitor.snapshot()[1]['scanning'] and time.monotonic() < deadline:
                time.sleep(.005)
            self.assertFalse(monitor.snapshot()[1]['scanning'])
            self.assertEqual(monitor.snapshot()[1]['checked'], 1)
            self.assertFalse(monitor.request_scan(force=True))

    def test_abandoned_view_pauses_slow_disk_checks_but_can_be_reopened(self):
        from missing_monitor import MissingMonitor
        manager = MediaActions(self.doc)
        entered, release = threading.Event(), threading.Event()
        def slow(_identifier):
            entered.set()
            release.wait(3)
            return 'available'
        monitor = MissingMonitor(manager, delay=0)
        self.addCleanup(monitor.stop)
        self.addCleanup(release.set)
        with mock.patch.object(manager, 'availability', side_effect=slow) as available:
            self.assertTrue(monitor.request_scan())
            self.assertTrue(entered.wait(2))
            monitor.pause()
            release.set()
            deadline = time.monotonic() + 3
            while monitor.status()['scanning'] and time.monotonic() < deadline:
                time.sleep(.005)
            self.assertFalse(monitor.status()['scanning'])
            self.assertEqual(available.call_count, 1)
            self.assertTrue(monitor.request_scan())
            deadline = time.monotonic() + 3
            while monitor.status()['scanning'] and time.monotonic() < deadline:
                time.sleep(.005)
            self.assertEqual(monitor.status()['checked'], 2)
            self.assertEqual(available.call_count, 3)
            self.assertFalse(monitor.request_scan())

    def test_center_returns_while_background_file_check_is_blocked(self):
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def slow(_identifier):
            entered.set()
            release.wait(3)
            return 'available'
        with mock.patch.object(self.server.missing_monitor.media, 'availability', side_effect=slow):
            start = time.monotonic()
            self.center()
            self.assertLess(time.monotonic() - start, 1)
            self.assertTrue(entered.wait(2))
            self.assertTrue(self.server.missing_monitor.status()['scanning'])
            self.server.missing_monitor.stop()
            release.set()

    def test_refresh_rechecks_restored_file_without_waiting_for_full_scan_interval(self):
        self.paths[0].unlink()
        self.run_check()
        self.assertEqual(self.center()['missing_files'], 1)
        self.paths[0].write_bytes(b'restored generated image')
        headers, body = request(self.server, self.prefix + 'api/media/availability/recheck', 'POST', {}, origin=self.origin)
        self.assertIn('200 OK', headers)
        self.assertEqual(json.loads(body)['queued'], 1)
        deadline = time.monotonic() + 3
        while self.server.missing_monitor.status()['scanning'] and time.monotonic() < deadline:
            time.sleep(.005)
        self.assertEqual(self.center()['missing_files'], 0)
        self.assertEqual(len(self.center()['items']), 2)

    def test_recheck_request_rejects_an_untrusted_origin(self):
        headers, _ = request(self.server, self.prefix + 'api/media/availability/recheck', 'POST', {}, origin='http://example.invalid')
        self.assertIn('403', headers)
        self.assertFalse(self.server.missing_monitor.status()['scanning'])

    def test_manual_confirmation_cannot_be_overwritten_by_an_older_background_check(self):
        from missing_monitor import MissingMonitor
        manager = MediaActions(self.doc)
        identifier = media_id(str(self.paths[0]))
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def slow(current):
            if current == identifier:
                entered.set()
                release.wait(3)
            return 'unavailable'
        monitor = MissingMonitor(manager, delay=0)
        self.addCleanup(monitor.stop)
        with mock.patch.object(manager, 'availability', side_effect=slow):
            self.assertTrue(monitor.request_scan())
            self.assertTrue(entered.wait(2))
            monitor.mark_missing([str(self.paths[0])])
            release.set()
            deadline = time.monotonic() + 3
            while monitor.status()['scanning'] and time.monotonic() < deadline:
                time.sleep(.005)
            self.assertIn(str(self.paths[0]), monitor.snapshot()[0])
            self.assertNotIn(str(self.paths[0]), monitor.unavailable)

    def test_confirmed_missing_replaces_previous_unavailable_status(self):
        from missing_monitor import MissingMonitor
        manager = MediaActions(self.doc)
        monitor = MissingMonitor(manager, delay=0)
        self.addCleanup(monitor.stop)
        path = str(self.paths[0])
        with mock.patch.object(manager, 'availability', return_value='unavailable'):
            self.assertTrue(monitor.request_scan(force=True))
            deadline = time.monotonic() + 3
            while monitor.status()['scanning'] and time.monotonic() < deadline:
                time.sleep(.005)
        before = monitor.status()
        self.assertEqual(before['unavailable_count'], 2)
        monitor.mark_missing([path])
        paths, status = monitor.snapshot()
        self.assertIn(path, paths)
        self.assertEqual(status['missing_count'], 1)
        self.assertEqual(status['unavailable_count'], 1)
        self.assertGreater(status['revision'], before['revision'])
        monitor.mark_missing([path])
        self.assertEqual(monitor.status()['revision'], status['revision'])

    def test_recheck_has_priority_during_long_full_check(self):
        from missing_monitor import MissingMonitor
        manager = MediaActions(self.doc)
        first, second = map(lambda path: media_id(str(path)), self.paths)
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        calls = []
        def slow(identifier):
            calls.append(identifier)
            if identifier == first:
                entered.set()
                release.wait(3)
            return 'available'
        monitor = MissingMonitor(manager, delay=0)
        self.addCleanup(monitor.stop)
        monitor.mark_missing([str(self.paths[1])])
        with mock.patch.object(manager, 'availability', side_effect=slow):
            self.assertTrue(monitor.request_scan())
            self.assertTrue(entered.wait(2))
            self.assertEqual(monitor.recheck_missing(), 1)
            release.set()
            deadline = time.monotonic() + 3
            while monitor.status()['scanning'] and time.monotonic() < deadline:
                time.sleep(.005)
            self.assertEqual(calls, [first, second, second])
            self.assertNotIn(str(self.paths[1]), monitor.snapshot()[0])


if __name__ == '__main__':
    unittest.main()
