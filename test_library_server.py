from test_support import sample_path
from test_support import make_symlink
"""Report viewing checks use generated temporary reports and an in-memory HTTP handler."""
from email.message import Message
import io
import json
import shutil
import subprocess
from pathlib import Path
import tempfile
import time
import unittest
from unittest import mock
from urllib.parse import urlsplit

import library_server as viewer
import file_operations
from media_actions import file_signature, media_id


class MemoryServer:
    server_port = 43210

    def __init__(self, address, handler):
        self.handler = handler


def request(server, path, method="GET", payload=None, host=None, origin=None, extra_headers=None):
    handler = object.__new__(server.handler)
    handler.server = server
    handler.path = path
    handler.command = method
    handler.request_version = "HTTP/1.1"
    handler.requestline = f"{method} {path} HTTP/1.1"
    handler.headers = Message()
    handler.headers["Host"] = host or f"127.0.0.1:{server.server_port}"
    for key, value in (extra_headers or {}).items():
        handler.headers[key] = value
    if origin is not None:
        handler.headers["Origin"] = origin
    body = b"" if payload is None else json.dumps(payload).encode("utf-8")
    handler.headers["Content-Type"] = "application/json"
    handler.headers["Content-Length"] = str(len(body))
    handler.rfile = io.BytesIO(body)
    handler.wfile = io.BytesIO()
    getattr(handler, f"do_{method}")()
    headers, body = handler.wfile.getvalue().split(b"\r\n\r\n", 1)
    return headers.decode("latin1"), body


class ReportServerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.output = Path(self.temporary.name)
        self.report = self.output / "scan-example"
        self.report.mkdir()
        self.key = "a" * 64
        (self.report / "report.json").write_text(json.dumps({
            "video_library": {"groups": [{"tag_key": self.key}]},
            "files": [{"path": sample_path('/synthetic/photo.jpg'), "kind": "照片", "bytes": 12,
                       "suggested_path": "照片/2026/10/photo.jpg"},
                      {"path": sample_path('/synthetic/video.mp4'), "kind": "视频", "bytes": 24,
                       "suggested_path": "视频/旅行/video.mp4"}],
            "duplicates": []
        }))
        self.page = b"<!doctype html><html><body><main>sample</main></body></html>"
        for name in ("report.html", "library.html"):
            (self.report / name).write_bytes(self.page)

    def server(self, **options):
        with mock.patch.object(viewer, "ThreadingHTTPServer", MemoryServer):
            server, url = viewer.create_library_server(self.report, self.output, **options)
        self.prefix = urlsplit(url).path.removesuffix("library.html")
        return server

    def test_dashboard_navigation_is_visible_escaped_and_does_not_change_disk(self):
        dashboard = 'http://127.0.0.1:45678/token/?example="a"&mode=reports'
        server = self.server(dashboard_url=dashboard)
        for name in ("report.html", "library.html"):
            headers, body = request(server, self.prefix + name)
            self.assertIn("200 OK", headers)
            self.assertIn('返回控制台'.encode(), body)
            self.assertIn(b'target="_top"', body)
            self.assertIn(b'&quot;a&quot;&amp;mode=reports', body)
            self.assertIn(f"Content-Length: {len(body)}", headers)
            self.assertEqual((self.report / name).read_bytes(), self.page)
        plain = self.server()
        body = request(plain, self.prefix + "report.html")[1]
        self.assertIn(self.page, body)
        self.assertIn(b"function reportActionOpen", body)
        self.assertEqual((self.report / "report.html").read_bytes(), self.page)

    def test_existing_report_classification_is_upgraded_without_rewriting_the_saved_html(self):
        path = self.report / 'report.html'
        old_html = b'<html><body><script id="classification-data" type="application/json">[]</script></body></html>'
        path.write_bytes(old_html)
        (self.report / 'report.json').write_text(json.dumps({
            "summary": {"files": 1, "duplicate_groups": 0, "hardlinks": 0, "redundant_logical_bytes": 0},
            "duplicates": [], "similar": {"pairs": [], "eligible": 0, "truncated": False},
            "previews": {}, "video_groups": [], "issues": [], "skipped": {},
            "files": [{"kind": "照片", "path": sample_path('/generated/sample.png'),
                       "suggested_path": "照片/sample.png", "reason": "样例"}],
            "roots": [], "created_at": "2026-10-01", "options": {"distance": 6},
            "image_inspection": {"note": "样例"},
        }), encoding='utf-8')
        server = self.server()
        headers, body = request(server, self.prefix + 'report.html')
        self.assertIn('200 OK', headers)
        self.assertEqual(body.count(b'<script data-media-frontend>'), 1)
        self.assertIn(b'id="report-classification"', body)
        self.assertIn(b"connect-src 'self'; frame-src 'self'", body)
        self.assertIn(b'mountReportDialog', body)
        self.assertEqual(path.read_bytes(), old_html)

    def test_only_local_dashboard_addresses_are_accepted(self):
        for url in ("https://127.0.0.1:123/a", "http://localhost:123/a",
                    "http://127.0.0.1:123@evil.example/a", "http://127.0.0.1:0/",
                    "http://127.0.0.1:99999/", "http://127.0.0.1:123/\nfoo"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                self.server(dashboard_url=url)

    def test_served_report_actions_allow_only_same_origin_and_leave_offline_policy_unchanged(self):
        page = b'''<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src 'self' file: data:"></head><body>generated</body></html>'''
        (self.report / 'report.html').write_bytes(page)
        server = self.server()
        headers, body = request(server, self.prefix + 'report.html')
        self.assertIn('200 OK', headers)
        self.assertIn(b"connect-src 'self'; frame-src 'self'", body)
        self.assertIn(b"default-src 'none'", body)
        self.assertNotIn(b"frame-src *", body)
        self.assertIn(b'function reportActionOpen', body)
        self.assertEqual((self.report / 'report.html').read_bytes(), page)

    def test_organizing_workspace_uses_shipped_page_and_dashboard_navigation(self):
        assets = self.output / "assets"
        assets.mkdir()
        page = assets / "organization.html"
        page.write_bytes(self.page)
        (self.report / "organize.html").write_text("ignored report page")
        server = self.server(dashboard_url="http://127.0.0.1:45678/dashboard/")
        with mock.patch.object(viewer, "__file__", str(assets / "library_server.py")):
            headers, body = request(server, self.prefix + "organize.html")
        self.assertIn("200 OK", headers)
        self.assertIn(b"<main>sample</main>", body)
        self.assertNotIn(b"ignored report page", body)
        self.assertIn("返回控制台".encode(), body)
        self.assertIn(f"Content-Length: {len(body)}", headers)
        self.assertEqual(page.read_bytes(), self.page)

    def test_legacy_reports_open_without_tags_and_reject_tag_writes(self):
        for document in ({}, {"video_library": {"groups": [{"title": "旧影片"}]}}):
            (self.report / "report.json").write_text(json.dumps(document))
            server = self.server()
            headers, body = request(server, self.prefix + "report.html")
            self.assertIn("200 OK", headers)
            headers, body = request(server, self.prefix + "api/tags")
            self.assertEqual(json.loads(body), {"groups": {}, "editable": False})
            headers, _ = request(server, self.prefix + "api/tags", "POST", {"key": self.key, "tags": ["标签"]})
            self.assertIn("400 Bad Request", headers)
            self.assertFalse((self.output / "library-tags.json").exists())

    def test_existing_library_gets_current_controls_without_overwriting_saved_report(self):
        document = {"created_at": "2026-10-03", "video_library": {
            "groups": [], "issues": [], "video_files": 0, "duplicate_files": 0}}
        (self.report / "report.json").write_text(json.dumps(document))
        server = self.server()
        headers, body = request(server, self.prefix + "library.html")
        self.assertIn("200 OK", headers)
        self.assertIn('未标记已观看'.encode(), body)
        self.assertIn(b"api/media/action", body)
        self.assertIn(b"tags/toggle", body)
        self.assertEqual((self.report / "library.html").read_bytes(), self.page)

    def test_photo_wall_notes_and_operation_confirmation_api_use_generated_files(self):
        source = self.output/'generated-source';source.mkdir()
        photo = source/'generated.png';photo.write_bytes(b'generated photo sample')
        destination = self.output/'generated-destination';destination.mkdir()
        info = photo.stat()
        document = {'roots': [str(source.resolve())], 'files': [{
            'path': str(photo.resolve()), 'kind': '照片', 'bytes': info.st_size, 'mtime': info.st_mtime,
            'source_signature': file_signature(info), 'suggested_path': '照片/2026/10/generated.png'}],
            'duplicates': [], 'video_library': {'groups': [{'tag_key': self.key}]}}
        (self.report/'report.json').write_text(json.dumps(document))
        before = photo.read_bytes(), photo.stat().st_mtime_ns
        server = self.server()
        headers, body = request(server, self.prefix+'photos.html')
        self.assertIn('200 OK', headers)
        self.assertIn('确认移到废纸篓'.encode(), body)
        self.assertNotIn(b'@@MANAGEMENT@@', body)
        self.assertNotIn(b'@@ISSUE_LIST@@', body)
        self.assertIn(b'Generated by npm run build:ui.', body)
        headers, body = request(server, self.prefix+'api/photos')
        item = json.loads(body)['items'][0]
        self.assertEqual(item['name'], photo.name)
        headers, body = request(server, self.prefix+'api/notes', 'POST', {'key': self.key, 'rating': 4, 'note': '生成样例备注'})
        self.assertIn('200 OK', headers)
        self.assertEqual(json.loads(request(server, self.prefix+'api/notes')[1])['groups'][self.key]['rating'], 4)
        saved = (self.output/'library-notes.json').read_bytes()
        headers, _ = request(server, self.prefix+'api/notes', 'POST', {'key': self.key, 'rating': 6})
        self.assertIn('400 Bad Request', headers)
        self.assertEqual((self.output/'library-notes.json').read_bytes(), saved)
        revision = json.loads(request(server, self.prefix+'api/organization')[1])['revision']
        request(server, self.prefix+'api/organization', 'POST', {'ids': [item['id']], 'state': 'include',
                                                                  'revision': revision})
        payload = {'mode': 'copy', 'ids': [item['id']], 'destination': str(destination.resolve())}
        for origin in (None, 'http://evil.example'):
            headers, _ = request(server, self.prefix+'api/operations/preview', 'POST', payload, origin=origin)
            self.assertIn('403 Forbidden', headers)
        origin = f'http://127.0.0.1:{server.server_port}'
        headers, body = request(server, self.prefix+'api/operations/preview', 'POST', payload, origin=origin)
        preview = json.loads(body)
        self.assertFalse(list(destination.iterdir()))
        headers, body = request(server, self.prefix+'api/operations/start', 'POST', {'token': preview['token']}, origin=origin)
        self.assertIn('200 OK', headers)
        identifier = json.loads(body)['id']
        deadline = time.monotonic()+5
        while time.monotonic()<deadline:
            job = json.loads(request(server, self.prefix+'api/operations/'+identifier)[1])
            if job['status'] != 'running':
                break
            time.sleep(.01)
        self.assertEqual(job['status'], 'complete')
        self.assertEqual(Path(job['items'][0]['target']).read_bytes(), before[0])
        self.assertEqual((photo.read_bytes(), photo.stat().st_mtime_ns), before)

    def test_plan_updates_are_blocked_during_file_operations(self):
        server = self.server()
        before = json.loads(request(server, self.prefix+'api/organization')[1])
        identifier = before['items'][0]['id']
        file_operations._BATCH_LOCK.acquire()
        try:
            for payload in ({'ids': [identifier], 'state': 'hold'},
                            {'action': 'target', 'id': identifier, 'target': 'other/photo.jpg'}):
                headers, body = request(server, self.prefix+'api/organization', 'POST', {**payload, 'revision': before['revision']})
                self.assertIn('400 Bad Request', headers)
                self.assertIn('等待完成', json.loads(body)['error'])
        finally:
            file_operations._BATCH_LOCK.release()
        self.assertEqual(json.loads(request(server, self.prefix+'api/organization')[1]), before)

    def test_stop_requires_same_origin_and_known_report_job(self):
        server = self.server()
        for origin in (None, 'http://evil.example'):
            headers, _ = request(server, self.prefix+'api/operations/stop', 'POST',
                                 {'id': 'a'*24}, origin=origin)
            self.assertIn('403 Forbidden', headers)
        for identifier in ('../escape', 'a'*24):
            headers, _ = request(server, self.prefix+'api/operations/stop', 'POST',
                                 {'id': identifier}, origin=f'http://127.0.0.1:{server.server_port}')
            self.assertIn('400 Bad Request', headers)
        self.assertFalse((self.report/'operations').exists())

    def test_remaining_api_is_read_only_and_uses_current_report_ids(self):
        path = self.report/'report.json'
        document = json.loads(path.read_text())
        document['roots'] = [sample_path('/synthetic')]
        for item in document['files']:
            item['mtime'] = 0
        path.write_text(json.dumps(document))
        directory = self.report/'operations'; directory.mkdir()
        job = {'id': 'a'*24, 'mode': 'copy', 'status': 'cancelled', 'total': 1, 'items': [],
               'planned_items': [{'path': sample_path('/synthetic/photo.jpg'), 'target': sample_path('/synthetic-target/photo.jpg'), 'bytes': 12}]}
        journal = directory/(job['id']+'.json'); journal.write_text(json.dumps(job))
        before = {file: file.read_bytes() for file in (path, journal)}
        server = self.server()
        with mock.patch.object(file_operations, 'copy_one') as copy, mock.patch.object(file_operations, 'trash_one') as trash:
            headers, body = request(server, self.prefix+'api/operations/'+job['id']+'/remaining')
            self.assertIn('200 OK', headers)
            self.assertEqual(json.loads(body)['ids'], [media_id(sample_path('/synthetic/photo.jpg'))])
            copy.assert_not_called(); trash.assert_not_called()
        self.assertEqual(before, {file: file.read_bytes() for file in before})
        headers, body = request(server, self.prefix+'api/operations')
        self.assertIn('200 OK', headers)
        self.assertEqual(json.loads(body)['record_count'], 1)
        self.assertEqual(json.loads(body)['handled'], {'copy': [], 'trash': []})

    def test_storage_api_is_cached_report_only_and_embeds_current_controls(self):
        before = (self.report/'report.json').read_bytes(); server = self.server()
        with mock.patch.object(viewer, 'storage_catalog', wraps=viewer.storage_catalog) as catalog:
            for _ in range(2):
                headers, body = request(server, self.prefix+'api/storage')
                self.assertIn('200 OK', headers)
                self.assertEqual(json.loads(body)['logical_bytes'], 36)
            self.assertEqual(catalog.call_count, 1)
        for page in ('photos.html', 'organize.html'):
            headers, body = request(server, self.prefix+page)
            self.assertIn('200 OK', headers)
            self.assertNotIn(b'@@STORAGE_CLEANUP@@', body)
            self.assertIn('清理候选篮'.encode(), body)
            self.assertIn(b'async function mutateBasket', body)
        self.assertEqual((self.report/'report.json').read_bytes(), before)
        self.assertFalse((self.report/'cleanup-basket.json').exists())

    def test_basket_api_persists_candidates_requires_origin_and_never_starts_operations(self):
        server = self.server(); identifier = media_id(sample_path('/synthetic/photo.jpg'))
        payload = {'action': 'add', 'ids': [identifier]}
        for origin in (None, 'http://evil.example'):
            headers, _ = request(server, self.prefix+'api/basket', 'POST', payload, origin=origin)
            self.assertIn('403 Forbidden', headers)
        self.assertFalse((self.report/'cleanup-basket.json').exists())
        origin = f'http://127.0.0.1:{server.server_port}'
        with mock.patch.object(file_operations, 'copy_one') as copy, mock.patch.object(file_operations, 'trash_one') as trash:
            headers, body = request(server, self.prefix+'api/basket', 'POST', payload, origin=origin)
            self.assertIn('200 OK', headers)
            self.assertEqual(json.loads(body)['ids'], [identifier])
            copy.assert_not_called(); trash.assert_not_called()
        reopened = self.server()
        self.assertEqual(json.loads(request(reopened, self.prefix+'api/basket')[1])['ids'], [identifier])
        self.assertFalse(list((self.report/'operations').glob('*.json')))
        state = (self.report/'cleanup-basket.json').read_bytes()
        file_operations._BATCH_LOCK.acquire()
        try:
            headers, _ = request(reopened, self.prefix+'api/basket', 'POST', {'action': 'clear', 'ids': []}, origin=origin)
            self.assertIn('400 Bad Request', headers)
        finally:
            file_operations._BATCH_LOCK.release()
        self.assertEqual((self.report/'cleanup-basket.json').read_bytes(), state)

    def test_duplicate_group_api_is_report_only_and_cached_with_current_ui(self):
        from test_media_catalog import CatalogTests
        document = CatalogTests().duplicate_document()
        (self.report/'report.json').write_text(json.dumps(document))
        before = (self.report/'report.json').read_bytes()
        server = self.server()
        with mock.patch.object(viewer, 'exact_duplicate_catalog', wraps=viewer.exact_duplicate_catalog) as catalog:
            for _ in range(2):
                headers, body = request(server, self.prefix+'api/duplicates')
                self.assertIn('200 OK', headers)
                self.assertEqual(json.loads(body)['counts']['groups'], 1)
            self.assertEqual(catalog.call_count, 1)
        headers, body = request(server, self.prefix+'organize.html')
        self.assertIn('200 OK', headers)
        self.assertIn(b'id="duplicate-section"', body)
        self.assertNotIn(b'@@DUPLICATE_REVIEW@@', body)
        self.assertIn(b'mountDuplicateReview', body)
        self.assertEqual((self.report/'report.json').read_bytes(), before)
        self.assertFalse((self.report/'operations').exists())

    def test_react_workspaces_keep_duplicate_and_cleanup_workflows(self):
        server = self.server()
        pages = {
            key: request(server, self.prefix + key + '.html')[1].decode('utf-8')
            for key in ('organize', 'photos')
        }
        node = shutil.which('node')
        self.assertIsNotNone(node, 'React browser regression requires Node.js')
        script = Path(__file__).parent / 'frontend' / 'workspace-test.cjs'
        result = subprocess.run(
            [node, str(script)], input=json.dumps(pages), capture_output=True,
            text=True, encoding='utf-8', timeout=45,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_react_media_center_browsing_and_batch_review(self):
        server = self.server()
        headers, page = request(server, self.prefix + 'center.html')
        self.assertIn('200 OK', headers)
        self.assertIn(b'mountCenterGallery', page)
        self.assertIn(b'mountCenterReview', page)
        self.assertIn(b'mountCenterDetail', page)
        node = shutil.which('node')
        self.assertIsNotNone(node, 'React browser regression requires Node.js')
        script = Path(__file__).parent / 'frontend' / 'center-workflow-test.cjs'
        result = subprocess.run(
            [node, str(script)], input=page.decode('utf-8'), capture_output=True,
            text=True, encoding='utf-8', timeout=45,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_csv_download_uses_safe_attachment_name(self):
        name = '影片 清单.csv' if viewer.sys.platform == 'win32' else '影片"清单.csv'
        content = '影片,数量\n例子,1\n'.encode()
        (self.report / name).write_bytes(content)
        server = self.server()
        headers, body = request(server, self.prefix + name)
        self.assertIn('Content-Disposition: attachment; filename="_____.csv";', headers)
        self.assertIn("filename*=UTF-8''", headers)
        self.assertEqual(body, content)

    def test_host_token_traversal_and_symlinks_are_rejected(self):
        server = self.server()
        (self.output / "outside.csv").write_text("outside report")
        make_symlink(self.report / "escape.csv", self.output / "outside.csv")
        (self.output / "outside").mkdir()
        (self.output / "outside" / "poster.png").write_bytes(b"sample")
        make_symlink(self.report / "covers", self.output / "outside", target_is_directory=True)
        for path in ("/wrong/report.html", self.prefix + "../outside.csv",
                     self.prefix + "%2e%2e/outside.csv", self.prefix + "escape.csv",
                     self.prefix + "covers/poster.png", self.prefix + "foo%00.csv"):
            with self.subTest(path=path):
                self.assertIn("404 Not Found", request(server, path)[0])
        self.assertIn("404 Not Found", request(server, self.prefix + "report.html", host="evil.example")[0])
        (self.report / "report.json").unlink()
        make_symlink(self.report / "report.json", self.output / "outside.csv")
        with self.assertRaises(OSError):
            self.server()

    def test_report_viewers_share_tag_lock_and_saved_tags(self):
        first = self.server()
        first_prefix = self.prefix
        second = self.server()
        self.assertIs(first.tag_lock, second.tag_lock)
        headers, body = request(first, first_prefix + "api/tags", "POST",
                                {"key": self.key, "tags": ["旅行", "收藏"]})
        self.assertIn("200 OK", headers)
        headers, body = request(second, self.prefix + "api/tags")
        self.assertEqual(json.loads(body)["groups"][self.key], ["旅行", "收藏"])

    def test_oversized_tag_save_keeps_existing_file(self):
        path = self.output / "library-tags.json"
        viewer.save_tags(path, {self.key: ["原标签"]})
        before = path.read_bytes()
        with mock.patch.object(viewer, "MAX_TAG_FILE", len(before)), self.assertRaises(ValueError):
            viewer.save_tags(path, {self.key: ["更长的新标签"]})
        self.assertEqual(path.read_bytes(), before)

    def test_organization_api_persists_decisions_and_exports_only_included_files(self):
        server = self.server()
        headers, body = request(server, self.prefix + "api/organization")
        self.assertIn("200 OK", headers)
        items = json.loads(body)["items"]
        self.assertFalse((self.report / "organization-plan.json").exists())
        headers, body = request(server, self.prefix + "api/organization", "POST",
                                {"ids": [items[0]["id"]], "state": "include", "revision": json.loads(body)["revision"]})
        self.assertIn("200 OK", headers)
        self.assertEqual(json.loads(body)["counts"]["include"], 1)
        request(server, self.prefix + "api/organization", "POST",
                {"ids": [items[1]["id"]], "state": "hold", "revision": json.loads(body)["revision"]})
        reopened = self.server()
        headers, body = request(reopened, self.prefix + "api/organization")
        self.assertEqual(json.loads(body)["counts"], {"total": 2, "pending": 0, "include": 1, "hold": 1})
        headers, body = request(reopened, self.prefix + "organization.json")
        self.assertIn('Content-Disposition: attachment; filename="organization.json"', headers)
        exported = json.loads(body)
        self.assertEqual(exported["mode"], "review_only")
        self.assertEqual([item["path"] for item in exported["items"]], [sample_path('/synthetic/photo.jpg')])
        headers, body = request(reopened, self.prefix + "organization.csv")
        self.assertIn("text/csv", headers)
        self.assertIn(sample_path('/synthetic/photo.jpg').encode(), body)
        self.assertNotIn(sample_path('/synthetic/video.mp4').encode(), body)

    def test_stale_review_never_includes_a_target_edited_in_another_window(self):
        server = self.server()
        route = self.prefix + "api/organization"
        initial = json.loads(request(server, route)[1])
        ids = [item["id"] for item in initial["items"]]
        headers, body = request(server, route, "POST", {
            "action": "target", "id": ids[0], "target": "新目录/photo.jpg",
            "revision": initial["revision"],
        })
        self.assertIn("200 OK", headers)
        latest = json.loads(body)
        path = self.report / "organization-plan.json"
        saved = path.read_bytes()
        for state in ("include", "hold", "pending"):
            headers, body = request(server, route, "POST", {
                "ids": ids, "state": state, "revision": initial["revision"],
            })
            self.assertIn("409 Conflict", headers)
            self.assertEqual(json.loads(body)["plan"], latest)
            self.assertEqual(path.read_bytes(), saved)
        for extra in ({}, {"revision": None}, {"revision": ""}, {"revision": 123}):
            headers, _ = request(server, route, "POST", {"ids": ids, "state": "include", **extra})
            self.assertIn("400 Bad Request", headers)
            self.assertEqual(path.read_bytes(), saved)
        headers, body = request(server, route, "POST", {
            "ids": ids[1:], "state": "include", "revision": latest["revision"],
        })
        self.assertIn("200 OK", headers)
        self.assertEqual([row["state"] for row in json.loads(body)["items"]], ["pending", "include"])

    def test_large_state_update_is_atomic_and_does_not_expand_other_request_limits(self):
        report = self.report / "report.json"
        data = json.loads(report.read_text())
        data["files"] = [{**data["files"][i % 2],
                          "path": sample_path(f"/synthetic/{i}/sample." + ("mp4" if i % 2 else "jpg")),
                          "suggested_path": f"分类/{i}/sample." + ("mp4" if i % 2 else "jpg")}
                         for i in range(1001)]
        report.write_text(json.dumps(data))
        server = self.server()
        route = self.prefix + "api/organization"
        origin = f"http://127.0.0.1:{server.server_port}"
        plan = json.loads(request(server, route)[1])
        ids = [item["id"] for item in plan["items"]]
        payload = {"ids": ids[:1000], "state": "hold", "revision": plan["revision"]}
        self.assertGreater(len(json.dumps(payload)), viewer.MAX_REQUEST)
        headers, body = request(server, route, "POST", payload, origin=origin)
        self.assertIn("200 OK", headers, body[:128])
        self.assertEqual(json.loads(body)["counts"]["hold"], 1000)
        state = self.report / "organization-plan.json"
        saved = state.read_bytes()
        revision = json.loads(body)["revision"]
        for path, invalid in [(route, {"ids": ids, "state": "pending", "revision": revision}),
                              (route, {"ids": ids[:999] + ["f"*64], "state": "pending", "revision": revision}),
                              (route, {"ids": ids[:999] + [ids[0]], "state": "include", "revision": revision}),
                              (route, {**payload, "action": "folder-preview", "folder": "新目录"}),
                              (self.prefix + "api/operations/preview", {"ids": ids[:1000], "mode": "trash"})]:
            headers, body = request(server, path, "POST", invalid, origin=origin)
            self.assertIn("400 Bad Request", headers)
            if "state" not in invalid or "action" in invalid:
                self.assertIn("请求过大", json.loads(body)["error"])
            self.assertEqual(state.read_bytes(), saved)
        reopened = self.server()
        self.assertEqual(json.loads(request(reopened, self.prefix + "api/organization")[1])["counts"]["hold"], 1000)

    def test_organization_rejects_invalid_requests_and_preserves_damaged_state(self):
        server = self.server()
        plan = json.loads(request(server, self.prefix + "api/organization")[1])
        items = plan["items"]
        for payload in ([], {}, {"ids": ["unknown"], "state": "include", "revision": plan["revision"]},
                        {"ids": [items[0]["id"]], "state": "move", "revision": plan["revision"]}):
            headers, _ = request(server, self.prefix + "api/organization", "POST", payload)
            self.assertIn("400 Bad Request", headers)
        headers, _ = request(server, self.prefix + "api/organization", "POST",
                             {"ids": [items[0]["id"]], "state": "include"}, origin="http://evil.example")
        self.assertIn("403 Forbidden", headers)
        state = self.report / "organization-plan.json"
        state.write_bytes(b"{broken")
        for route in ("api/organization", "organization.csv", "organization.json"):
            self.assertIn("500 Internal Server Error", request(server, self.prefix + route)[0])
        headers, _ = request(server, self.prefix + "api/organization", "POST",
                             {"ids": [items[0]["id"]], "state": "include", "revision": plan["revision"]})
        self.assertIn("400 Bad Request", headers)
        self.assertEqual(state.read_bytes(), b"{broken")
        self.assertIn("200 OK", request(server, self.prefix + "report.html")[0])

    def test_organization_target_edit_api_validates_persists_and_restores(self):
        server = self.server()
        plan = json.loads(request(server, self.prefix + "api/organization")[1])
        item = plan["items"][0]
        before = (self.report / "report.json").read_bytes()
        headers, body = request(server, self.prefix + "api/organization", "POST",
                                {"action": "target", "id": item["id"], "target": "照片/自定义/photo.jpg",
                                 "revision": plan["revision"]})
        self.assertIn("200 OK", headers)
        self.assertTrue(json.loads(body)["items"][0]["target_edited"])
        revision = json.loads(body)["revision"]
        saved = (self.report / "organization-plan.json").read_bytes()
        for target in (None, "照片/旧窗口/photo.jpg"):
            headers, body = request(server, self.prefix + "api/organization", "POST",
                                    {"action": "target", "id": item["id"], "target": target,
                                     "revision": plan["revision"]})
            self.assertIn("400 Bad Request", headers)
            self.assertIn("整理计划已变化", json.loads(body)["error"])
            self.assertEqual((self.report / "organization-plan.json").read_bytes(), saved)
        for payload in ({"action": "target", "id": item["id"], "target": "../escape.jpg", "revision": revision},
                        {"action": "target", "id": item["id"], "revision": revision},
                        {"action": "target", "id": item["id"], "target": None}, {"action": "move"}):
            headers, _ = request(server, self.prefix + "api/organization", "POST", payload)
            self.assertIn("400 Bad Request", headers)
            self.assertEqual((self.report / "organization-plan.json").read_bytes(), saved)
        reopened = self.server()
        self.assertEqual(json.loads(request(reopened, self.prefix + "api/organization")[1])["items"][0]["suggested_path"],
                         "照片/自定义/photo.jpg")
        headers, body = request(reopened, self.prefix + "api/organization", "POST",
                                {"action": "target", "id": item["id"], "target": None, "revision": revision})
        self.assertIn("200 OK", headers)
        self.assertFalse(json.loads(body)["items"][0]["target_edited"])
        self.assertEqual((self.report / "report.json").read_bytes(), before)

    def test_media_actions_require_same_origin_and_scanned_file_identity(self):
        source = self.output / "generated.mp4"
        source.write_bytes(b"synthetic media")
        info = source.stat()
        document = {"roots": [str(self.output.resolve())], "files": [{
            "path": str(source.resolve()), "kind": "视频", "bytes": info.st_size,
            "mtime": info.st_mtime, "source_signature": file_signature(info)}]}
        (self.report / "report.json").write_text(json.dumps(document))
        server = self.server()
        headers, body = request(server, self.prefix + "api/media")
        identifier = media_id(str(source.resolve()))
        self.assertEqual(json.loads(body)["ids_by_path"][str(source.resolve())], identifier)
        payload = {"id": identifier, "action": "reveal"}
        with mock.patch.object(viewer.MediaActions, "perform", return_value={"ok": True}) as perform:
            for origin in (None, "http://evil.example"):
                headers, _ = request(server, self.prefix + "api/media/action", "POST", payload, origin=origin)
                self.assertIn("403 Forbidden", headers)
            perform.assert_not_called()
            headers, _ = request(server, self.prefix + "api/media/action", "POST", payload,
                                 origin=f"http://127.0.0.1:{server.server_port}")
            self.assertIn("200 OK", headers)
            perform.assert_called_once_with(identifier, "reveal")

    def test_watch_and_favorite_toggles_preserve_current_custom_tags(self):
        server = self.server()
        viewer.save_tags(self.output / "library-tags.json", {self.key: ["旅行"]})
        for tag in ("已观看", "收藏"):
            headers, _ = request(server, self.prefix + "api/tags/toggle", "POST",
                                 {"key": self.key, "tag": tag, "enabled": True})
            self.assertIn("200 OK", headers)
        groups = json.loads(request(server, self.prefix + "api/tags")[1])["groups"]
        self.assertEqual(groups[self.key], ["旅行", "已观看", "收藏"])
        request(server, self.prefix + "api/tags/toggle", "POST",
                {"key": self.key, "tag": "已观看", "enabled": False})
        self.assertEqual(viewer.load_tags(self.output / "library-tags.json")[self.key], ["旅行", "收藏"])
        saved = (self.output / "library-tags.json").read_bytes()
        for tag, enabled in (("自动删除", True), ("收藏", "true"), ([], True)):
            headers, _ = request(server, self.prefix + "api/tags/toggle", "POST",
                                 {"key": self.key, "tag": tag, "enabled": enabled})
            self.assertIn("400 Bad Request", headers)
            self.assertEqual((self.output / "library-tags.json").read_bytes(), saved)


if __name__ == "__main__":
    unittest.main()
