"""Loopback reports and library data, with explicitly confirmed file operations."""
import html
import json
import mimetypes
import portable_fs as os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import weakref
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, unquote, urlsplit
import webbrowser

from organization_plan import MAX_UPDATE_IDS, OrganizationPlan, ReviewConflict
from media_actions import MediaActions
from file_operations import FileOperations
from cleanup_basket import CleanupBasket
from workspace_data import data_lock
from media_catalog import photo_catalog, root_status, previous_scan, load_notes, save_notes, clean_note, exact_duplicate_catalog, storage_catalog


MAX_TAG_FILE = 1024 * 1024
MAX_REQUEST = 16 * 1024
# A state change can carry 1,000 quoted SHA-256 IDs plus JSON separators.
MAX_STATE_REQUEST = MAX_UPDATE_IDS * 68 + 256
_TAG_LOCKS = {}
_TAG_LOCKS_LOCK = threading.Lock()


def clean_tags(values):
    if not isinstance(values, list) or len(values) > 20:
        raise ValueError("标签必须是最多 20 项的列表")
    result, seen = [], set()
    for value in values:
        if not isinstance(value, str):
            raise ValueError("标签必须是文字")
        tag = value.strip()
        if not 1 <= len(tag) <= 32 or any(ord(char) < 32 for char in tag):
            raise ValueError("每个标签应为 1–32 个可见字符")
        if tag.casefold() not in seen:
            result.append(tag)
            seen.add(tag.casefold())
    return result


def load_tags(path):
    path = Path(path)
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    except FileNotFoundError:
        return {}
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_TAG_FILE:
            raise ValueError("标签文件不是常规文件或过大")
        raw = stream.read(MAX_TAG_FILE + 1)
    if len(raw) > MAX_TAG_FILE:
        raise ValueError("标签文件过大")
    try:
        document = json.loads(raw)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f"标签文件格式错误：{error}") from error
    if not isinstance(document, dict) or document.get("version") != 1 or not isinstance(document.get("groups"), dict):
        raise ValueError("标签文件格式错误")
    groups = {}
    for key, values in document["groups"].items():
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{64}", key):
            raise ValueError("标签文件含无效影片标识")
        groups[key] = clean_tags(values)
    return groups


def save_tags(path, groups):
    path = Path(path)
    body = json.dumps({"version": 1, "groups": groups}, ensure_ascii=False, indent=2).encode("utf-8")
    if len(body) > MAX_TAG_FILE:
        raise ValueError("标签总量过大，请先减少部分标签")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("wb", dir=path.parent,
                                         prefix=".library-tags-", delete=False) as stream:
            temporary = Path(stream.name)
            os.fchmod(stream.fileno(), 0o600)
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _dashboard_link(url):
    if url is None:
        return b""
    if not isinstance(url, str) or any(ord(char) < 32 or ord(char) == 127 for char in url):
        raise ValueError("控制台地址无效")
    try:
        parsed = urlsplit(url)
        valid = (parsed.scheme == "http" and parsed.hostname == "127.0.0.1"
                 and parsed.port is not None and parsed.port > 0
                 and parsed.netloc == f"127.0.0.1:{parsed.port}")
    except ValueError:
        valid = False
    if not valid:
        raise ValueError("控制台地址必须是本机 HTTP 地址")
    return (f'<nav aria-label="报告导航" style="padding:12px 20px;background:#102b36;'
            f'border-bottom:1px solid #45606a;font:600 15px/1.5 system-ui,sans-serif">'
            f'<a href="{html.escape(url, quote=True)}" target="_top" '
            f'style="display:inline-block;color:#fff;text-decoration:underline;'
            f'text-underline-offset:3px">← 返回控制台</a></nav>').encode("utf-8")


def _open_report_file(report_dir, parts):
    """Open beneath the report directory without following file/directory links."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    directory = os.open(report_dir, flags | getattr(os, "O_DIRECTORY", 0))
    try:
        for part in parts[:-1]:
            child = os.open(part, flags | getattr(os, "O_DIRECTORY", 0), dir_fd=directory)
            os.close(directory)
            directory = child
        descriptor = os.open(parts[-1], flags, dir_fd=directory)
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            os.close(descriptor)
            raise OSError("报告文件不是常规文件")
        return os.fdopen(descriptor, "rb")
    finally:
        os.close(directory)


def create_library_server(report_dir, output_dir, *, dashboard_url=None, pending_provider=None):
    dashboard_link = _dashboard_link(dashboard_url)
    report_dir = Path(report_dir).resolve(strict=True)
    output_dir = Path(output_dir).resolve(strict=True)
    if not report_dir.is_dir() or output_dir not in report_dir.parents:
        raise ValueError("影片报告目录无效")
    with _open_report_file(report_dir, ("report.json",)) as stream:
        document = json.load(stream)
    if not isinstance(document, dict):
        raise ValueError("报告内容无效")
    organization = None
    media = MediaActions(document)
    from preview_repair import PreviewRepair
    preview_repair = PreviewRepair(report_dir, media, document)
    organization_lock = threading.Lock()

    def get_organization():
        nonlocal organization
        with organization_lock:
            if organization is None:
                organization = OrganizationPlan(report_dir, document)
            return organization
    library = document.get("video_library")
    library_page = None
    live_assets, live_revision, live_document = {}, None, document
    live_lock = threading.Lock()

    def browsing_document():
        nonlocal live_revision, live_document
        if not document.get('unified_library') or pending_provider is None:
            return document
        with live_lock:
            pending = pending_provider()
            revision = pending.get('revision', '') if pending else ''
            if revision != live_revision:
                from unified_library import with_pending
                live_document = with_pending(document, pending)
                live_assets.update(live_document.get('preview_sources', {}))
                live_revision = revision
            return live_document

    def current_document(source=None):
        from movie_grouping import load_assignments, apply_grouping, assignments_revision
        from movie_attachments import attach_summaries
        from media_scan import build_video_library
        values = load_assignments(output_dir)
        source = document if source is None else source
        art = source.get('video_library')
        records = source.get('files', [])
        if not records or not all(all(key in file for key in ('root', 'name', 'mtime', 'hash_status', 'suggested_path')) for file in records):
            return {**source, 'video_library': {**(art or {}), 'grouping_revision': assignments_revision(values)}}
        base = build_video_library(records, source.get('sidecars', []), source.get('duplicates', []),
                                   source.get('issues', []), source.get('folder_groups', []), load_tags(tag_path))
        grouped = apply_grouping(base, values, art_library=art)
        tags = load_tags(tag_path)
        for group in grouped['groups']:
            group['tags'] = tags.get(group['tag_key'], [])
        grouped['grouping_revision'] = assignments_revision(values)
        return attach_summaries({**source, 'video_library': grouped})

    def current_library_page():
        nonlocal library_page
        if isinstance(library, dict):
            try:
                from media_scan import render_video_library
                library_page = render_video_library(current_document()).encode("utf-8")
            except (KeyError, TypeError, ValueError):
                return None
        return library_page

    groups = library.get("groups", []) if isinstance(library, dict) else []
    allowed_keys = {group["tag_key"] for group in groups if isinstance(group, dict)
                    and isinstance(group.get("tag_key"), str)
                    and re.fullmatch(r"[0-9a-f]{64}", group["tag_key"])} if isinstance(groups, list) else set()
    tag_path = output_dir / "library-tags.json"
    note_path = output_dir / "library-notes.json"
    from organize_settings import OrganizeSettings
    organize_settings = OrganizeSettings(output_dir, current_document)
    from media_center import CenterState, center_catalog
    center_state = CenterState(output_dir)
    # Only hide paths positively confirmed missing while their scan root is
    # reachable. This is an in-memory view; reconnecting a disk or replacing a
    # file restores visibility and never alters the original report or media.
    from missing_monitor import MissingMonitor
    missing_monitor = MissingMonitor(media)
    def center_snapshot():
        history = operations.history()
        missing_monitor.request_scan()
        absent, availability = missing_monitor.snapshot()
        source = browsing_document()
        blocked = {file['path'] for file in source['files'] if file.get('browse_only')}
        absent -= blocked
        with data_lock(output_dir):
            result = center_catalog(current_document(source), center_state.snapshot(), load_notes(note_path), set(history['handled']['trash']) | absent)
        result['scan_revision'] = source.get('scan_revision', '')
        if source.get('pending_scan') or source.get('scan_complete'):
            access = media.snapshot()
            result['media_access'] = {**access, 'ids_by_path': {path: identifier for path, identifier in access['ids_by_path'].items() if path not in blocked}}
        result['missing_files'] = len(absent)
        result['unavailable_files'] = availability.get('unavailable_count', 0)
        result['availability_revision'] = availability['revision']
        result['hidden_files'] -= len(absent - set(history['handled']['trash']))
        result['operation_state'] = {'running': any(job['status'] in {'running', 'external_running'} for job in history['jobs']),
                                     'warnings': history['warnings'],
                                     'unfinished': [{'id': job['id'], 'total': job['total'], 'status': job['status'],
                                                     'completed': sum(item['status'] == 'success' for item in job['items']),
                                                     'created_at': job.get('created_at', ''),
                                                     'can_resume': job['status'] in {'stopped', 'cancelled'} and not job.get('error') and bool(job.get('planned_items'))}
                                                    for job in history['jobs'] if job.get('mode') == 'trash' and job['status'] != 'complete'],
                                     'resumable': [{'id': job['id'], 'total': job['total'], 'created_at': job.get('created_at', '')}
                                                   for job in history['jobs'] if job['status'] in {'stopped', 'cancelled'} and job.get('mode') == 'trash'
                                                   and not job.get('error') and job.get('planned_items')]}
        return preview_repair.apply(result)
    operations = FileOperations(report_dir, media, get_organization, document=current_document, options=organize_settings.snapshot,
                                operation_root=os.ensure_private_directory(output_dir / "library-actions") if document.get("unified_library") else None)
    from media_users import UserCatalog
    users = UserCatalog(output_dir, current_document)
    def current_keys():
        return {group['tag_key'] for group in current_document().get('video_library', {}).get('groups', [])
                if isinstance(group, dict) and isinstance(group.get('tag_key'), str)
                and re.fullmatch(r'[0-9a-f]{64}', group['tag_key'])}
    basket = None
    def get_basket():
        nonlocal basket
        with organization_lock:
            if basket is None:
                basket = CleanupBasket(report_dir, document)
            return basket
    changes = None
    duplicate_data = None
    storage_data = None

    def read_document(path):
        with _open_report_file(path, ("report.json",)) as stream:
            if os.fstat(stream.fileno()).st_size > 128 * 1024 * 1024:
                raise ValueError("报告过大")
            return json.load(stream)
    token = secrets.token_urlsafe(24)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def route(self):
            if self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}":
                return None
            try:
                path = unquote(urlsplit(self.path).path)
            except ValueError:
                return None
            prefix = f"/{token}/"
            return path[len(prefix):] if path.startswith(prefix) else None

        def send_json(self, status, value):
            body = json.dumps(value, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def send_export(self, body, content_type, filename):
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def send_video(self, identifier):
            """Stream only a verified scanned file; no path-based public endpoint."""
            from media_actions import file_signature
            sent = False
            try:
                record, expected = media.validate_for_view(identifier)
                if record['kind'] != '视频':
                    raise ValueError('请选择本库的视频文件')
                types = {'.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm'}
                content_type = types.get(Path(record['path']).suffix.lower())
                if not content_type:
                    raise ValueError('此格式请用系统播放器打开')
                with os.pinned_source(record['path']) as (descriptor, _, __):
                    info = os.fstat(descriptor)
                    if file_signature(info) != file_signature(expected):
                        raise ValueError('视频已变化，请重新扫描')
                    total = info.st_size
                    start, end = 0, total - 1
                    requested = self.headers.get('Range')
                    if requested:
                        match = re.fullmatch(r'bytes=(\d*)-(\d*)', requested)
                        if not match or not any(match.groups()) or max(map(len, match.groups())) > 20:
                            self.send_error(416); return
                        left, right = match.groups()
                        if left:
                            start = int(left); end = min(int(right), total-1) if right else total-1
                        else:
                            start = max(0, total-int(right))
                    if not total or start > end or start >= total:
                        self.send_response(416);self.send_header('Content-Range', f'bytes */{total}');self.send_header('Content-Length', '0');self.end_headers();return
                    self.send_response(206 if requested else 200)
                    self.send_header('Content-Type', content_type)
                    self.send_header('Content-Length', str(end-start+1))
                    self.send_header('Accept-Ranges', 'bytes')
                    self.send_header('Cache-Control', 'no-store')
                    self.send_header('X-Content-Type-Options', 'nosniff')
                    if requested:self.send_header('Content-Range', f'bytes {start}-{end}/{total}')
                    self.end_headers()
                    sent = True
                    os.lseek(descriptor, start, os.SEEK_SET)
                    remaining = end-start+1
                    while remaining:
                        chunk = os.read(descriptor, min(1024*1024, remaining))
                        if not chunk:break
                        self.wfile.write(chunk);remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError):
                return
            except (OSError, ValueError) as error:
                if not sent:self.send_json(400, {'error': str(error)})
                else:self.close_connection = True

        def do_GET(self):
            nonlocal changes, duplicate_data, storage_data
            route = self.route()
            if route is None:
                self.send_error(404)
                return
            if route == "api/media":
                self.send_json(200, media.snapshot())
                return
            if route == 'api/media/availability':
                try:
                    missing_monitor.request_scan()
                    self.send_json(200, missing_monitor.status())
                except OSError as error:
                    self.send_json(503, {'error': str(error)})
                return
            if route.startswith('api/video/'):
                self.send_video(route.removeprefix('api/video/'))
                return
            if route == 'api/center':
                try:
                    self.send_json(200, center_snapshot())
                except (OSError, ValueError, KeyError, TypeError) as error:
                    self.send_json(400, {'error': str(error)})
                return
            if route == 'api/scan':
                try:
                    pending = pending_provider(revision_only=True) if document.get('unified_library') and pending_provider else None
                    if pending and pending.get('finished') and pending.get('report') in document.get('source_reports', []):
                        pending = None
                    self.send_json(200, {'revision': pending.get('revision', '') if pending else ''})
                except (OSError, ValueError, KeyError, TypeError) as error:
                    self.send_json(400, {'error': str(error)})
                return
            if route in {"api/users", "api/photos", "api/duplicates", "api/storage", "api/basket", "api/roots", "api/changes", "api/notes", "api/operations", "api/organize-settings", "api/organized-results"} or route.startswith(("api/operations/", "api/photo-bundles/", "api/movie-bundles/")):
                try:
                    if route == 'api/organize-settings':
                        result = organize_settings.snapshot()
                    elif route == 'api/organized-results':
                        from organized_results import catalog
                        result = {'items': [{key: value for key, value in item.items() if not key.startswith('_')} for item in catalog(operations)],
                                  'message': '显示本报告已成功复制的记录，不遍历目标磁盘；打开前重新核对副本身份。外部新增、移动和删除请重新扫描目标目录。'}
                    elif route == 'api/users':
                        result = users.snapshot()
                    elif route == "api/photos":
                        result = photo_catalog(document)
                    elif route.startswith('api/photo-bundles/'):
                        from photo_bundle import photo_bundle_audit
                        result = photo_bundle_audit(document, route.removeprefix('api/photo-bundles/'), get_organization().snapshot()['items'])
                    elif route.startswith('api/movie-bundles/'):
                        from movie_bundle import movie_bundle_audit
                        result = movie_bundle_audit(current_document(), route.removeprefix('api/movie-bundles/'), get_organization().snapshot()['items'])
                    elif route == "api/storage":
                        if storage_data is None:
                            storage_data = storage_catalog(document)
                        result = storage_data
                    elif route == "api/basket":
                        result = get_basket().snapshot()
                    elif route == "api/duplicates":
                        if duplicate_data is None:
                            duplicate_data = exact_duplicate_catalog(document)
                        result = duplicate_data
                    elif route == "api/roots":
                        result = root_status(media.roots)
                    elif route == "api/changes":
                        if changes is None:
                            changes = previous_scan(report_dir, document, read_document)
                        result = changes
                    elif route == "api/notes":
                        with self.server.tag_lock, data_lock(output_dir):
                            notes = load_notes(note_path)
                        result = {"groups": {key: notes.get(key, {"rating": 0, "note": ""}) for key in current_keys()}}
                    elif route == "api/operations":
                        result = operations.history()
                    elif route.endswith("/remaining"):
                        result = operations.remaining(route.removeprefix("api/operations/").removesuffix("/remaining"))
                    else:
                        result = operations.snapshot(route.removeprefix("api/operations/"))
                    self.send_json(200, result)
                except (OSError, ValueError, KeyError, TypeError) as error:
                    self.send_json(400, {"error": str(error)})
                return
            if route in {"api/organization", "organization.csv", "organization.json"}:
                try:
                    organization = get_organization()
                    if route == "api/organization":
                        self.send_json(200, organization.snapshot())
                    elif route == "organization.csv":
                        self.send_export(organization.export_csv(), "text/csv; charset=utf-8", "organization.csv")
                    else:
                        body = json.dumps(organization.export_document(), ensure_ascii=False,
                                          indent=2).encode("utf-8")
                        self.send_export(body, "application/json; charset=utf-8", "organization.json")
                except (OSError, ValueError) as error:
                    self.send_json(500, {"error": str(error)})
                return
            if route == "api/tags":
                try:
                    keys = current_keys()
                    tags = load_tags(tag_path) if keys else {}
                except (OSError, ValueError) as error:
                    self.send_json(500, {"error": str(error)})
                    return
                self.send_json(200, {"groups": {key: tags.get(key, []) for key in keys},
                                     "editable": bool(keys)})
                return
            if route == "":
                route = "library.html"
            parts = Path(route).parts
            if (not parts or Path(route).is_absolute() or "\x00" in route
                    or any(part in {"..", "."} or part.startswith(".") for part in parts)):
                self.send_error(404)
                return
            if not (len(parts) == 1 and Path(route).suffix.lower() in {".html", ".json", ".csv"}
                    or len(parts) == 2 and parts[0] in {"covers", "previews", "stills"} and Path(route).suffix.lower() == ".png"):
                self.send_error(404)
                return
            if route in preview_repair.cached_routes:
                try:
                    body = preview_repair.read_cached(route)
                except (OSError, ValueError):
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'image/png')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if route in document.get('preview_sources', {}) or route in live_assets:
                from scan_cache import valid_thumbnail
                for source in live_assets.get(route, document.get('preview_sources', {}).get(route, [])):
                    if (len(source) != 3 or not re.fullmatch(r'scan-[A-Za-z0-9_-]{1,120}', source[0])
                            or source[1] not in {'previews', 'covers'} or not re.fullmatch(r'[A-Za-z0-9_-]+\.png', source[2])):
                        continue
                    try:
                        body = os.read_private_file(output_dir, tuple(source), 2 * 1024 * 1024)
                        if not valid_thumbnail(body):
                            continue
                    except (OSError, ValueError):
                        continue
                    self.send_response(200)
                    self.send_header('Content-Type', 'image/png')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_error(404)
                return
            try:
                assets = {"organize.html": "organization.html", "photos.html": "organization.html", "users.html": "media_users.html", "center.html": "media_center.html"}
                page_dir = Path(__file__).resolve().parent if route in assets else report_dir
                stream = _open_report_file(page_dir, (assets[route],) if route in assets else parts)
            except (OSError, ValueError):
                self.send_error(404)
                return
            with stream:
                body = current_library_page() if route == "library.html" else None
                if route in assets:
                    body = stream.read()
                    if b'@@ISSUE_LIST@@' in body:
                        with _open_report_file(page_dir, ('issue_list_bundle.js',)) as script:
                            body = body.replace(b'@@ISSUE_LIST@@', script.read())
                if route == 'center.html':
                    with _open_report_file(page_dir, ('media_center.js',)) as script:
                        body = body.replace(b'@@MEDIA_CENTER@@', script.read())
                if route in {'organize.html', 'photos.html'}:
                    if b'@@WALL_USERS@@' in body:
                        with _open_report_file(Path(__file__).resolve().parent, ('wall_users.js',)) as script:
                            body = body.replace(b'@@WALL_USERS@@', script.read())
                    if b"@@MANAGEMENT@@" in body:
                        with _open_report_file(Path(__file__).resolve().parent, ("management.js",)) as script:
                            body = body.replace(b"@@MANAGEMENT@@", script.read())
                    if b"@@MANAGEMENT_BROWSE@@" in body:
                        with _open_report_file(Path(__file__).resolve().parent, ('management_browse.js',)) as script:
                            body = body.replace(b"@@MANAGEMENT_BROWSE@@", script.read())
                    if b"@@DUPLICATE_REVIEW@@" in body:
                        with _open_report_file(Path(__file__).resolve().parent, ("duplicate_review.js",)) as script:
                            body = body.replace(b"@@DUPLICATE_REVIEW@@", script.read())
                    if b"@@STORAGE_CLEANUP@@" in body:
                        with _open_report_file(Path(__file__).resolve().parent, ("storage_cleanup.js",)) as script:
                            body = body.replace(b"@@STORAGE_CLEANUP@@", script.read())
                if route in {"report.html", "library.html", "center.html"}:
                    if body is None:
                        body = stream.read()
                    frontend_marker = b'<script data-media-frontend>'
                    if route == "report.html" and b'id="classification-data"' in body and frontend_marker not in body:
                        try:
                            from media_scan import render_report
                            body = render_report(document).encode("utf-8")
                        except (KeyError, TypeError, ValueError):
                            # Keep reports from older schemas readable.
                            pass
                    # Only loopback-served pages may use their own APIs.
                    body = body.replace(b"img-src 'self' file: data:\"", b"img-src 'self' file: data:; connect-src 'self'\"")
                    body = body.replace(b"connect-src 'self'\"", b"connect-src 'self'; frame-src 'self'\"")
                    if route != "center.html":
                        with _open_report_file(Path(__file__).resolve().parent, ("issue_list_bundle.js",)) as script:
                            frontend = frontend_marker + script.read() + b"</script>"
                        # Detached reports carry the frontend shipped when they
                        # were generated. On the service use the current build.
                        start = body.find(frontend_marker)
                        if start < 0:
                            body += frontend
                        else:
                            end = body.find(b"</script>", start + len(frontend_marker))
                            if end >= 0:
                                body = body[:start] + frontend + body[end + len(b"</script>"):]
                    with _open_report_file(Path(__file__).resolve().parent, ("report_actions.js",)) as script:
                        body += b"<script>" + script.read() + b"</script>"
                if dashboard_link and route in {"report.html", "library.html", "organize.html", "photos.html", "users.html", "center.html"}:
                    if body is None:
                        body = stream.read()
                    opening = re.search(br"<body(?:\s[^>]*)?>", body, re.IGNORECASE)
                    point = opening.end() if opening else 0
                    body = body[:point] + dashboard_link + body[point:]
                self.send_response(200)
                self.send_header("Content-Type", mimetypes.guess_type(parts[-1])[0] or "application/octet-stream")
                self.send_header("Content-Length", str(len(body) if body is not None else os.fstat(stream.fileno()).st_size))
                if Path(route).suffix.lower() == ".csv":
                    fallback = re.sub(r"[^A-Za-z0-9_.-]", "_", parts[-1])
                    self.send_header("Content-Disposition", f'attachment; filename="{fallback}"; filename*=UTF-8\'\'{quote(parts[-1], safe="")}')
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                if body is not None:
                    self.wfile.write(body)
                else:
                    shutil.copyfileobj(stream, self.wfile)

        def do_POST(self):
            route = self.route()
            if route not in {"api/center", "api/users", "api/organize-settings", "api/organized-results/action", "api/tags", "api/tags/toggle", "api/organization", "api/media/action", "api/media/cover", "api/media/availability/recheck", "api/notes", "api/basket", "api/grouping",
                             "api/operations/preview", "api/operations/quick-preview", "api/operations/start", "api/operations/stop", "api/operations/destination"}:
                self.send_error(404)
                return
            origin = self.headers.get("Origin")
            if ((origin and origin != f"http://127.0.0.1:{self.server.server_port}")
                    or (route in {"api/center", "api/users", "api/organize-settings", "api/organized-results/action", "api/media/action", "api/media/cover", "api/media/availability/recheck", "api/basket", "api/grouping"} or route.startswith("api/operations/")) and origin != f"http://127.0.0.1:{self.server.server_port}"):
                self.send_json(403, {"error": "页面来源不匹配"})
                return
            if self.headers.get("Content-Type", "").split(";", 1)[0] != "application/json":
                self.send_json(415, {"error": "需要 JSON 请求"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                limit = MAX_STATE_REQUEST if route == "api/organization" else MAX_REQUEST
                if not 0 < length <= limit:
                    raise ValueError("请求过大或为空")
                payload = json.loads(self.rfile.read(length))
                if not isinstance(payload, dict):
                    raise ValueError("请求内容必须是 JSON 对象")
                if length > MAX_REQUEST and (payload.get("action", "state") != "state"
                                             or payload.keys() - {"action", "ids", "state", "revision"}):
                    raise ValueError("请求过大或为空")
                if route == 'api/media/availability/recheck':
                    self.send_json(200, {'queued': missing_monitor.recheck_missing()})
                    return
                if route == 'api/center':
                    current = center_snapshot()
                    pairs = {pair['id'] for key in ('similar', 'dismissed_similar') for pair in current['review'][key]}
                    videos = {file['id'] for item in current['items'] if item['kind'] != 'photo' for file in item['files']}
                    classification_document = None
                    if payload.get('action') in {'media_kind', 'folder_kind'}:
                        visible_paths = {file['path'] for item in current['items'] for file in item['files']}
                        source = current_document()
                        classification_document = {**source, 'files': [file for file in source.get('files', [])
                                                                       if file.get('path') in visible_paths]}
                    result = operations.update_plan(lambda: center_state.update(payload, {item['id'] for item in current['items']}, current['directories'], pairs, videos, document=classification_document))
                    self.send_json(200, result)
                    return
                if route == 'api/users':
                    action = payload.get('action')
                    if action in {'plan-preview', 'plan-apply'}:
                        result = operations.update_plan(lambda: users.plan(get_organization(), payload, apply=action == 'plan-apply'))
                    else:
                        result = operations.update_plan(lambda: users.update(payload))
                    self.send_json(200, result)
                    return
                if route == "api/basket":
                    result = operations.update_plan(lambda: get_basket().update(payload['action'], payload['ids']))
                    self.send_json(200, result)
                    return
                if route == "api/media/cover":
                    self.send_json(200, preview_repair.generate(payload.get("id")))
                    return
                if route == "api/media/action":
                    self.send_json(200, media.perform(payload["id"], payload["action"]))
                    return
                if route == 'api/organize-settings':
                    self.send_json(200, operations.update_plan(lambda: organize_settings.update(payload)))
                    return
                if route == 'api/organized-results/action':
                    from organized_results import perform
                    self.send_json(200, perform(operations, payload.get('id'), payload.get('action')))
                    return
                if route == "api/operations/quick-preview":
                    self.send_json(200, operations.quick_preview(payload.get("destination"), payload.get("all_batches", False)))
                    return
                elif route == "api/operations/preview":
                    try:
                        result = operations.preview(payload["mode"], payload["ids"], payload.get("destination"), payload.get('bundle', False), payload.get('photo_bundle', False))
                    except ValueError as error:
                        # Recheck the attempted files and their retained exact
                        # duplicates. An offline root is deliberately not hidden.
                        ids = payload.get('ids')
                        if payload.get('mode') == 'trash' and isinstance(ids, list) and len(ids) <= 200:
                            from media_actions import media_id
                            selected = {media.records[key]['path'] for key in ids if isinstance(key, str) and key in media.records}
                            paths = set(selected)
                            for group in current_document().get('duplicates', []):
                                members = group.get('paths', []) if isinstance(group, dict) else []
                                if isinstance(members, list) and selected.intersection(members):
                                    paths.update(path for path in members if isinstance(path, str))
                            absent = {path for path in paths if media_id(path) in media.records and media.availability(media_id(path)) == 'missing'}
                            if absent:
                                missing_monitor.mark_missing(absent)
                                self.send_json(400, {'error': str(error) + f' 已确认 {len(absent)} 个文件不在原位置，返回列表后会暂时隐藏；如文件恢复会重新显示。', 'missing_count': len(absent)})
                                return
                        raise
                    self.send_json(200, result)
                    return
                if route == 'api/grouping':
                    from movie_grouping import update_assignments
                    revision = payload.get('revision')
                    if not isinstance(revision, str) or not re.fullmatch(r'[0-9a-f]{64}', revision):
                        raise ValueError('页面缺少有效分组版本，请刷新页面后重新修正')
                    operations.update_plan(lambda: update_assignments(output_dir, current_document(), payload['edits'], revision))
                    self.send_json(200, {'saved': True, 'message': '分组修正已保存，重新扫描后继续使用；原文件不变。'})
                    return
                if route == "api/operations/start":
                    self.send_json(200, operations.start(payload["token"]))
                    return
                if route == "api/operations/stop":
                    self.send_json(200, operations.request_stop(payload["id"]))
                    return
                if route == "api/operations/destination":
                    if sys.platform == "win32":
                        from system_integration import choose_directory
                        destination = choose_directory("选择独立分类目标目录（复制保留原件，不覆盖已有文件）")
                        self.send_json(200, {"destination": destination})
                        return
                    if sys.platform != "darwin":
                        raise ValueError("请选择目标文件夹的绝对路径")
                    script = 'POSIX path of (choose folder with prompt "选择独立分类目标目录。复制会保留原媒体，不会覆盖已有文件。")'
                    result = subprocess.run(["/usr/bin/osascript", "-e", script], capture_output=True, text=True, timeout=180)
                    if result.returncode:
                        if "-128" in result.stderr:
                            self.send_json(200, {"destination": None})
                            return
                        raise ValueError("无法选择分类目标文件夹")
                    self.send_json(200, {"destination": str(Path(result.stdout.strip()).resolve(strict=True))})
                    return
                if route == "api/notes":
                    key = payload["key"]
                    if key not in current_keys():
                        raise ValueError("影片标识无效")
                    value = clean_note(payload)
                    with self.server.tag_lock, data_lock(output_dir):
                        notes = load_notes(note_path)
                        notes[key] = value
                        save_notes(note_path, notes)
                    self.send_json(200, value)
                    return
                if route == "api/organization":
                    action = payload.get("action", "state")
                    if action in ("state", "target"):
                        revision = payload.get("revision")
                        if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{64}", revision):
                            raise ValueError("缺少有效的整理计划版本，请刷新页面后重新核对")
                    if action == "target":
                        result = operations.update_plan(lambda: get_organization().set_target(
                            payload["id"], payload["target"], revision=revision))
                    elif action == "state":
                        result = operations.update_plan(lambda: get_organization().set_states(
                            payload["ids"], payload["state"], revision=revision))
                    elif action == 'folder-preview':
                        result = operations.update_plan(lambda: get_organization().preview_folder(payload['ids'], payload['folder']))
                    elif action == 'folder-apply':
                        result = operations.update_plan(lambda: get_organization().apply_folder(payload['ids'], payload['folder'], payload['revision']))
                    else:
                        raise ValueError("整理操作无效")
                    self.send_json(200, result)
                    return
                key = payload["key"]
                if key not in current_keys():
                    raise ValueError("影片标识无效")
                with self.server.tag_lock, data_lock(output_dir):
                    groups = load_tags(tag_path)
                    if route == "api/tags/toggle":
                        tag, enabled = payload["tag"], payload["enabled"]
                        if tag not in {"已观看", "收藏"} or type(enabled) is not bool:
                            raise ValueError("观看标记或收藏状态无效")
                        values = [value for value in groups.get(key, []) if value != tag]
                        if enabled:
                            values.append(tag)
                        values = clean_tags(values)
                    else:
                        values = clean_tags(payload["tags"])
                    if values:
                        groups[key] = values
                    else:
                        groups.pop(key, None)
                    save_tags(tag_path, groups)
            except ReviewConflict as error:
                self.send_json(409, {"error": str(error), "plan": error.plan})
                return
            except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError, subprocess.TimeoutExpired) as error:
                self.send_json(400, {"error": str(error)})
                return
            self.send_json(200, {"tags": values})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    server.missing_monitor = missing_monitor
    weakref.finalize(server, missing_monitor.stop)
    if hasattr(server, 'server_close'):
        original_close = server.server_close
        def close_with_monitor():
            missing_monitor.stop()
            original_close()
        server.server_close = close_with_monitor
    with _TAG_LOCKS_LOCK:
        server.tag_lock = _TAG_LOCKS.setdefault(tag_path, threading.Lock())
    return server, f"http://127.0.0.1:{server.server_port}/{token}/library.html"


def serve_library(report_dir, output_dir):
    server, url = create_library_server(report_dir, output_dir)
    print("本地资料库已打开；可编辑标签。关闭此终端或按 Ctrl+C 停止访问，已保存的标签会保留。", flush=True)
    if sys.platform == "darwin":
        try:
            subprocess.run(["/usr/bin/open", url], check=True, timeout=15)
        except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            webbrowser.open(url)
    else:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
