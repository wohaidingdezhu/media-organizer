"""Explicitly confirmed copies and recoverable macOS Trash operations.

Nothing happens at scan time. Each batch has a short-lived server-side preview,
is revalidated before execution and keeps a private journal. Never overwrites.
"""
import hashlib
import portable_lock as fcntl
import json
import portable_fs as os
from pathlib import Path
import secrets
import shutil
import stat
import subprocess
import sys
import threading
import time
import unicodedata

from media_actions import checked_stat, file_signature
from organization_plan import MAX_STATE_BYTES, STATE_FILE, _target_error
from contextlib import contextmanager

_BATCH_LOCK = threading.Lock()
_COMPILE_LOCK = threading.Lock()
_STATE_LOCK = threading.RLock()
_ACTIVE_JOBS = {}
FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


def shutdown_when_idle(callback):
    """Reserve the operation lock until the controller and its viewers close."""
    if not _BATCH_LOCK.acquire(blocking=False):
        raise ValueError("文件操作正在执行，请等待完成后再退出本机服务")
    def stop():
        try:
            callback()
        finally:
            _BATCH_LOCK.release()
    try:
        threading.Thread(target=stop, daemon=True).start()
    except BaseException:
        _BATCH_LOCK.release()
        raise


@contextmanager
def maintenance_when_idle(output):
    """Reserve both this process and existing report batch locks for backups."""
    if not _BATCH_LOCK.acquire(blocking=False):
        raise ValueError('文件操作正在执行，请等待完成再维护资料库')
    descriptors = []
    try:
        for report in sorted([*Path(output).glob('scan-*'), *Path(output).glob('library-*')]):
            if not report.is_dir():
                continue
            operations = report / 'operations'
            if not operations.exists():
                continue
            parent = open_directory(operations.absolute())
            try:
                descriptor = os.open_lock('.batch-lock', parent)
                descriptors.append(descriptor)
                try:
                    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except (BlockingIOError, OSError) as error:
                    raise ValueError('另一服务正在操作文件，请等待完成再维护资料库') from error
            finally:
                os.close(parent)
        yield
    finally:
        for descriptor in reversed(descriptors):
            os.close(descriptor)
        _BATCH_LOCK.release()


def open_directory(path):
    path = Path(path)
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError("请选择绝对路径的普通文件夹")
    descriptor = os.open(path.anchor, FLAGS | os.O_DIRECTORY)
    try:
        for part in path.parts[1:]:
            child = os.open(part, FLAGS | os.O_DIRECTORY, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        return descriptor
    except BaseException:
        os.close(descriptor)
        raise


def canonical(name):
    return unicodedata.normalize("NFC", name).casefold()


def child_directory(parent, name, create=False):
    key = canonical(name)
    matches = [entry for entry in os.listdir(parent) if canonical(entry) == key]
    if matches and matches != [name]:
        raise ValueError("目标目录存在大小写或 Unicode 等价重名：" + name)
    if not matches and create:
        os.mkdir(name, 0o700, dir_fd=parent)
    return os.open(name, FLAGS | os.O_DIRECTORY, dir_fd=parent)


def _existing_targets(destination, parents, names):
    descriptor = open_directory(destination)
    try:
        for part in parents:
            try:
                child = child_directory(descriptor, part)
            except FileNotFoundError:
                return set()
            os.close(descriptor)
            descriptor = child
        # 只保留本次要写入的重名项，避免为整个大目录再建一份名称索引。
        return {key for key in map(canonical, os.listdir(descriptor)) if key in names}
    finally:
        os.close(descriptor)


def _target_errors(destination, relatives):
    """每轮按原始目录路径分组，预览和确认之间不复用磁盘读取结果。"""
    folders = {}
    for relative in relatives:
        if _target_error(relative):
            raise ValueError("分类路径无效")
        *parents, name = relative.split("/")
        names = folders.setdefault(tuple(parents), {})
        key = canonical(name)
        if key in names:
            raise ValueError("同批分类目标重名：" + relative)
        names[key] = relative
    for parents, names in folders.items():
        try:
            occupied = _existing_targets(destination, parents, names)
        except (OSError, ValueError) as error:
            for relative in names.values():
                yield relative, error
            continue
        for key, relative in names.items():
            if key in occupied:
                yield relative, ValueError("目标已存在，不会覆盖：" + relative)


def check_targets(destination, relatives):
    for _, error in _target_errors(destination, relatives):
        raise error


def _quick_target_window(destination, units, start, capacity):
    """只检查本轮还放得下的完整组。跳过冲突组后再补足，不提前检查后续批次。"""
    targets = []
    end = start
    while end < len(units):
        entries = units[end]['items']
        if len(targets) + len(entries) > min(200, capacity):
            break
        targets.extend(entry['target'] for entry in entries)
        end += 1
    return end, {target: str(error) for target, error in _target_errors(destination, targets)}


class OperationCancelled(ValueError):
    """A cooperative stop before publishing the current copy."""


def copy_one(media, identifier, destination, relative, expected, dest_identity=None, progress=None, cancelled=None):
    def check_cancelled():
        if cancelled and cancelled():
            raise OperationCancelled("已安全停止当前复制，未完成的临时副本已清理；原件保留")
    check_cancelled()
    record, info = media.validate(identifier)
    if file_signature(info) != expected:
        raise ValueError("文件自预览后发生变化")
    if _target_error(relative):
        raise ValueError("分类路径无效")
    parent = open_directory(destination)
    source_parent = None
    source = None
    temporary = ".media-copy-" + secrets.token_hex(12)
    temporary_created = False
    try:
        if dest_identity is not None and [os.fstat(parent).st_dev, os.fstat(parent).st_ino] != dest_identity:
            raise ValueError("分类目标已被替换")
        source_parent = open_directory(Path(record["path"]).parent)
        source = os.open(Path(record["path"]).name, FLAGS, dir_fd=source_parent)
        if file_signature(os.fstat(source)) != expected:
            raise ValueError("原文件已被替换")
        parts = relative.split("/")
        for part in parts[:-1]:
            child = child_directory(parent, part, create=True)
            os.close(parent)
            parent = child
        target_key = canonical(parts[-1])
        if any(canonical(entry) == target_key for entry in os.listdir(parent)):
            raise ValueError("目标已存在，不会覆盖：" + relative)
        output = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        temporary_created = True
        digest, amount = hashlib.sha256(), 0
        next_update = 0
        with os.fdopen(output, "wb") as stream:
            if progress:
                progress(0, "copying")
            while True:
                check_cancelled()
                chunk = os.read(source, 4 * 1024 * 1024)
                if not chunk:
                    break
                stream.write(chunk)
                digest.update(chunk)
                amount += len(chunk)
                if progress and time.monotonic() >= next_update:
                    progress(amount, "copying")
                    next_update = time.monotonic() + 1
            check_cancelled()
            stream.flush()
            check_cancelled()
            os.fsync(stream.fileno())
            os.utime(stream.fileno(), ns=(info.st_atime_ns, info.st_mtime_ns))
        if amount != info.st_size or file_signature(os.fstat(source)) != expected:
            raise ValueError("复制期间原文件发生变化")
        _, latest = media.validate(identifier)
        if file_signature(latest) != expected:
            raise ValueError("复制期间原路径发生变化")
        expected_hash = digest.hexdigest()
        if record.get("sha256") and record["sha256"] != expected_hash:
            raise ValueError("复制内容与扫描时 SHA-256 不一致")
        verify = hashlib.sha256()
        verified, next_update = 0, 0
        if progress:
            progress(0, "verifying")
        check_cancelled()
        descriptor = os.open(temporary, FLAGS, dir_fd=parent)
        with os.fdopen(descriptor, "rb") as stream:
            while True:
                check_cancelled()
                chunk = stream.read(4 * 1024 * 1024)
                if not chunk:
                    break
                verify.update(chunk)
                verified += len(chunk)
                if progress and time.monotonic() >= next_update:
                    progress(verified, "verifying")
                    next_update = time.monotonic() + 1
        if verify.hexdigest() != expected_hash:
            raise ValueError("目标副本 SHA-256 校验失败")
        check_cancelled()
        # Exclusive publication: an existing file is never replaced.
        os.publish(temporary, parts[-1], parent)
        published = file_signature(os.stat(parts[-1], dir_fd=parent, follow_symlinks=False))
        # POSIX publication creates a hard link: removing the temporary name
        # changes ctime. Capture the final identity after that cleanup; Windows
        # has already renamed the temporary file exclusively.
        try:
            os.unlink(temporary, dir_fd=parent)
        except FileNotFoundError:
            pass
        temporary_created = False
        target_signature = file_signature(os.stat(parts[-1], dir_fd=parent, follow_symlinks=False))
        if published[:4] != target_signature[:4]:
            raise OutcomeUnknown('已发布副本的身份发生变化，请先核对目标')
        if progress:
            progress(verified, "verified")
        return {"target": str(Path(destination) / relative), "sha256": expected_hash,
                "target_signature": target_signature}
    finally:
        try:
            if temporary_created:
                try:
                    os.unlink(temporary, dir_fd=parent)
                except FileNotFoundError:
                    pass  # Windows publishes by an exclusive rename.
        finally:
            if source is not None:
                os.close(source)
            if source_parent is not None:
                os.close(source_parent)
            os.close(parent)


def trash_helper():
    if sys.platform == "win32":
        from system_integration import recycle_available
        recycle_available()
        return None
    if sys.platform != "darwin":
        raise ValueError("移到废纸篓 / 回收站需要 macOS")
    base = Path(__file__).resolve().parent / "native"
    source, helper = base / "trash_media.swift", base / "trash_media"
    with _COMPILE_LOCK:
        if helper.is_symlink() or source.is_symlink():
            raise ValueError("废纸篓 / 回收站组件不能是符号链接")
        if not helper.is_file() or helper.stat().st_mtime_ns < source.stat().st_mtime_ns:
            compiler = shutil.which("swiftc")
            if not compiler:
                raise ValueError("缺少 Swift 编译器，无法准备废纸篓 / 回收站组件；可在 文件管理器 自行处理")
            try:
                result = subprocess.run([compiler, str(source), "-o", str(helper)], capture_output=True, timeout=180)
            except (OSError, subprocess.TimeoutExpired) as error:
                raise ValueError("废纸篓 / 回收站组件准备失败") from error
            if result.returncode:
                raise ValueError("废纸篓 / 回收站组件编译失败；可在 文件管理器 自行处理")
    return helper


class OutcomeUnknown(ValueError):
    pass


def trash_one(media, identifier, expected):
    record, info = media.validate(identifier)
    if file_signature(info) != expected:
        raise ValueError("文件自预览后发生变化")
    if sys.platform == "win32":
        from system_integration import recycle_file
        return recycle_file(record["path"], expected)
    try:
        result = subprocess.run([str(trash_helper())], input=json.dumps({"path": record["path"], "signature": expected}),
                                capture_output=True, text=True, timeout=60)
        answer = json.loads(result.stdout)
    except (subprocess.TimeoutExpired, json.JSONDecodeError) as error:
        raise OutcomeUnknown("系统操作结果未确认；请先在 文件管理器 和废纸篓 / 回收站核对，不要直接重试") from error
    if not isinstance(answer, dict):
        raise OutcomeUnknown("系统返回的清理结果无效，请先在 文件管理器 核对")
    if result.returncode or not answer.get("ok"):
        try:
            if file_signature(checked_stat(record["path"])) != expected:
                raise OutcomeUnknown("原路径已变化，清理结果未确认，请先在 文件管理器 核对")
        except OSError as error:
            raise OutcomeUnknown("原文件已不在原位置，清理结果未确认，请先在 文件管理器 核对") from error
        raise ValueError(answer.get("error", "系统未能移到废纸篓 / 回收站"))
    return {"trashed_path": answer.get("trashed_path", "")}


class FileOperations:
    def __init__(self, report_dir, media, plan, document=None, options=None, operation_root=None):
        self.options = options
        self.report_dir, self.media, self.plan = Path(report_dir), media, plan
        self.lock = _STATE_LOCK
        self.operation_root = Path(operation_root) if operation_root is not None else self.report_dir
        self.report_key = os.path.abspath(self.operation_root)
        self.previews, self.jobs = {}, {}
        self.document = document

    def _stop_requested(self, identifier):
        parent = open_directory(self.operation_root / "operations")
        try:
            try:
                fd = os.open(".stop-" + identifier, FLAGS, dir_fd=parent)
            except FileNotFoundError:
                return False
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size != 0:
                    raise ValueError("停止请求记录无效，请先核对操作记录")
                return True
            finally:
                os.close(fd)
        finally:
            os.close(parent)

    def request_stop(self, identifier):
        with self.lock:
            job = self.snapshot(identifier)  # Validates the identifier and report scope.
            if job["status"] not in {"running", "external_running"}:
                return job  # A late or repeated request never changes finished work.
            parent = open_directory(self.operation_root / "operations")
            try:
                try:
                    fd = os.open(".stop-" + identifier, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
                except FileExistsError:
                    self._stop_requested(identifier)
                else:
                    try:
                        os.fsync(fd)
                    finally:
                        os.close(fd)
            finally:
                os.close(parent)
            return self.snapshot(identifier)

    def _job_lock(self):
        directory = self.operation_root / "operations"
        if directory.is_symlink():
            raise ValueError("操作记录目录不能是符号链接")
        directory.mkdir(mode=0o700, exist_ok=True)
        parent = open_directory(directory)
        try:
            fd = os.open_lock(".batch-lock", parent)
        finally:
            os.close(parent)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ValueError("操作锁文件无效")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BaseException:
            os.close(fd)
            raise

    def _record_is_active(self, identifier):
        parent = open_directory(self.operation_root / "operations")
        try:
            try:
                fd = os.open(".batch-lock", FLAGS, dir_fd=parent)
            except FileNotFoundError:
                return False  # Legacy journals have no process lock.
        finally:
            os.close(parent)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ValueError("操作锁文件无效")
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return os.pread(fd, 25, 0).decode("ascii", errors="replace") == identifier
            return False
        finally:
            os.close(fd)

    def update_plan(self, callback):
        """Keep confirmed targets fixed while any batch owns the report lock."""
        if not _BATCH_LOCK.acquire(blocking=False):
            raise ValueError("文件操作正在执行，请等待完成后再修改整理计划")
        descriptor = None
        try:
            try:
                descriptor = self._job_lock()
            except BlockingIOError as error:
                raise ValueError("另一服务正在执行文件操作，请等待完成后再修改整理计划") from error
            return callback()
        finally:
            if descriptor is not None:
                os.close(descriptor)
            _BATCH_LOCK.release()

    def _duplicate_index(self, ids, current):
        selected = set(ids)
        actionable = set()
        duplicate_sets = {}
        for identifier, item in current.items():
            # 仅可操作且路径匹配的成员能作为保留副本，仅供浏览的记录不能算在内。
            record = self.media.records.get(identifier)
            if record is not None and record["path"] == item["path"]:
                actionable.add(identifier)
            if item.get("duplicate_group"):
                duplicate_sets.setdefault(item["duplicate_group"], set()).add(identifier)
        if not selected <= actionable:
            raise ValueError("文件不属于当前扫描的媒体清单，请重新扫描")
        by_selected = {}
        groups = []
        for members in duplicate_sets.values():
            picked = members & selected
            if not picked:
                continue
            if len(members) > 1 and members == picked:
                raise ValueError("同一精确重复组请至少保留一个文件；不能整组一起清理")
            kept = sorted((members - picked) & actionable, key=lambda key: current[key]["path"])
            groups.append(kept)
            for identifier in picked:
                by_selected[identifier] = kept
        return groups, by_selected

    def _check_kept_duplicates(self, ids, current=None, *, index=None, focus_id=None):
        groups, by_selected = index if index is not None else self._duplicate_index(ids, current)
        for kept in groups if focus_id is None else ([by_selected[focus_id]] if focus_id in by_selected else []):
            available = False
            failures = []
            for identifier in kept:
                try:
                    self.media.validate(identifier)
                    available = True
                    break
                except (OSError, ValueError) as error:
                    failures.append((self.media.records[identifier]['path'], str(error)))
            if not available:
                path, reason = failures[0] if failures else ('未知', '记录不在当前资料库')
                raise ValueError(f"为避免误删，清理已暂停：这一组准备保留的文件无法确认仍是扫描时的原件。保留文件：{path}。{reason}。请检查文件或重新扫描后再选择；当前文件未删除，如处理已开始请查看完成记录。")

    def _plan_marker(self):
        """Detect external plan edits without rebuilding the full media index."""
        directory = open_directory(self.report_dir)
        try:
            info = os.fstat(directory)
            identity = (info.st_dev, info.st_ino)
            try:
                descriptor = os.open(STATE_FILE, FLAGS, dir_fd=directory)
            except FileNotFoundError:
                return identity, None
            with os.fdopen(descriptor, 'rb') as stream:
                before = os.fstat(stream.fileno())
                if not stat.S_ISREG(before.st_mode) or before.st_size > MAX_STATE_BYTES:
                    raise ValueError('整理计划文件无效')
                digest = hashlib.sha256()
                remaining = MAX_STATE_BYTES + 1
                while remaining:
                    chunk = stream.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    digest.update(chunk)
                    remaining -= len(chunk)
                if not remaining:
                    raise ValueError('整理计划文件过大')
                after = os.fstat(stream.fileno())
            linked = os.stat(STATE_FILE, dir_fd=directory, follow_symlinks=False)
            if (not stat.S_ISREG(linked.st_mode) or file_signature(before) != file_signature(after)
                    or file_signature(after) != file_signature(linked)):
                raise ValueError('整理计划正在变化，请重新预览后再操作')
            return identity, (after.st_mode, *file_signature(after), digest.digest())
        finally:
            os.close(directory)

    def _duplicate_plan_index(self, ids):
        # Plan edits through the application are blocked by the batch lock.
        # Detect external replacements and never cache an inconsistent read.
        before = self._plan_marker()
        current = self.plan().trash_items(ids)
        after = self._plan_marker()
        if before != after:
            raise ValueError('整理计划正在变化，请重新预览后再操作')
        return after, self._duplicate_index(ids, current)

    def _copy_destination(self, destination):
        if not isinstance(destination, str) or not destination or "\x00" in destination:
            raise ValueError("请先选择分类目标文件夹")
        path = Path(destination)
        descriptor = open_directory(path)
        try:
            dest_identity = [os.fstat(descriptor).st_dev, os.fstat(descriptor).st_ino]
            available = os.free_bytes(descriptor)
        finally:
            os.close(descriptor)
        roots = getattr(self.media, "roots", [])
        for root in roots:
            if path == root or root in path.parents:
                raise ValueError("目标文件夹不能位于扫描来源中")
        # MediaActions 只收录来源树内的原件。独立目录无需逐条解析媒体路径。
        # 若目标是来源的上级，仍须区分空来源与含原件的来源。
        if not roots or any(path in root.parents for root in roots):
            for record in self.media.records.values():
                if path in Path(record["path"]).parents:
                    raise ValueError("目标文件夹不能包含原媒体；请选择独立分类目录")
        return dest_identity, available

    def _copy_items(self, ids, bundle):
        # 影片版本、照片配对和附件可能引用本次勾选之外的清单项。
        snapshot = self.plan().copy_snapshot(None if bundle else ids)
        return {item["id"]: item for item in snapshot["items"]}

    def preview(self, mode, ids, destination=None, bundle=False, photo_bundle=False):
        if type(bundle) is not bool or type(photo_bundle) is not bool or bundle and photo_bundle or (bundle or photo_bundle) and mode != 'copy':
            raise ValueError('整组只支持复制，且须分别选择照片或影片；不支持整组清理')
        bundle_kind = 'photo' if photo_bundle else 'movie' if bundle else None
        bundle = bundle or photo_bundle
        if mode not in {"copy", "trash"} or not isinstance(ids, list) or not 1 <= len(ids) <= 200:
            raise ValueError("请选择 1–200 个文件并指定复制或废纸篓 / 回收站操作")
        if any(not isinstance(item, str) for item in ids) or len(set(ids)) != len(ids):
            raise ValueError("文件选择无效")
        if mode == "trash":
            current = self.plan().trash_items(ids)
        else:
            current = self._copy_items(ids, bundle)
        selected_ids = list(ids)
        operation_media, targets, companion_ids, skipped = self.media, {}, set(), []
        bundles, roles = [], {}
        if bundle:
            from movie_bundle import bundle_selection
            document = self.document() if callable(self.document) else self.document
            if not isinstance(document, dict):
                raise ValueError('整组复制需要完整扫描报告')
            if photo_bundle:
                from photo_bundle import photo_bundle_selection
                operation_media, targets, companion_ids, skipped, bundles = photo_bundle_selection(document, ids, current, self.media)
                roles.update({item['path']: item['label'] for group in bundles for item in group['items']})
            else:
                operation_media, targets, companion_ids, skipped = bundle_selection(document, ids, current, self.media)
                from movie_attachments import attachment_manifests
                selected_paths = {self.media.records[key]['path'] for key in selected_ids}
                for group, summary in zip(document['video_library']['groups'], attachment_manifests(document)):
                    if selected_paths & {file['path'] for file in group['files']}:
                        bundles.append(summary)
                        roles.update({item['path']: item['label'] for item in summary['items']})
            ids = list(targets)
        if mode == "copy":
            dest_identity, available = self._copy_destination(destination)
        else:
            trash_helper()  # Capability errors happen before the confirmation page.
            destination, dest_identity, available = None, None, None
            self._check_kept_duplicates(ids, current)
        items = []
        for identifier in ids:
            record, info = operation_media.validate(identifier)
            if mode == "trash" and record.get("source_signature") is None:
                raise ValueError("这份旧报告缺少文件身份记录，请重新扫描后再使用废纸篓 / 回收站清理")
            item = current.get(identifier)
            if item is None and identifier not in companion_ids:
                raise ValueError("文件不属于整理清单")
            target = targets[identifier] if bundle else item["suggested_path"]
            if mode == "copy":
                if identifier not in companion_ids and (item["state"] != "include" or not item["selectable"]):
                    raise ValueError("复制前请先核对并纳入分类计划")
            items.append({"id": identifier, "path": record["path"], "bytes": info.st_size,
                          "target": str(Path(destination) / target) if mode == "copy" else "系统废纸篓 / 回收站",
                          "relative": target, "signature": file_signature(info),
                          "role": roles.get(record["path"], '影片' if bundle else '媒体')})
        total = sum(item["bytes"] for item in items)
        if mode == "copy":
            check_targets(destination, (item["relative"] for item in items))
            if available < total:
                raise ValueError("目标磁盘可用空间不足")
        preview = {"token": secrets.token_urlsafe(24), "mode": mode, "items": items,
                   "bytes": total, "destination": destination, "dest_identity": dest_identity,
                   "available_bytes": available, "expires": time.monotonic() + 600}
        preview.update(bundle=bundle, bundle_kind=bundle_kind, bundles=bundles, skipped=skipped, selected_ids=selected_ids, _media=operation_media)
        with self.lock:
            self.previews = {key: value for key, value in self.previews.items() if value["expires"] > time.monotonic()}
            self.previews[preview["token"]] = preview
        return {key: value for key, value in preview.items() if key not in {"expires", "dest_identity", "_media", "selected_ids"}}

    def _simple_proposal(self, document, snapshot):
        from simple_organize import propose_simple_copy
        options = self.options() if callable(self.options) else {}
        return propose_simple_copy(document, snapshot, self._history(), options.get('corrections', {}))

    def quick_preview(self, destination, all_batches=False):
        """Prepare whole groups without changing manual review decisions."""
        from movie_bundle import BundleActions, SIDECARS
        document = self.document() if callable(self.document) else self.document
        if not isinstance(document, dict):
            raise ValueError('省心整理需要完整扫描报告')
        if type(all_batches) is not bool:
            raise ValueError('自动分批选项无效')
        from copy_queue import MAX_QUEUE
        proposal = self._simple_proposal(document, self.plan().copy_snapshot())
        identity, available = self._copy_destination(destination)
        media = BundleActions(self.media, document, SIDECARS | {'xmp', 'aae'}, '媒体附件')
        items, groups, skipped, remaining = [], [], list(proposal['skipped']), 0
        batches, batch = [], []
        limit = MAX_QUEUE if all_batches else 200
        checked_until = 0
        for index, unit in enumerate(proposal['units']):
            if remaining or len(items) + len(unit['items']) > limit:
                remaining += len(unit['items'])
                continue
            if index >= checked_until:
                checked_until, errors = _quick_target_window(destination, proposal['units'], index, limit - len(items))
            prepared = []
            try:
                for entry in unit['items']:
                    record, info = media.validate(entry['id'])
                    if entry['target'] in errors:
                        raise ValueError(errors[entry['target']])
                    prepared.append({'id': entry['id'], 'path': record['path'], 'bytes': info.st_size,
                                     'target': str(Path(destination) / entry['target']),
                                     'relative': entry['target'], 'signature': file_signature(info), 'role': entry['role']})
            except (OSError, ValueError) as error:
                skipped.extend({'path': entry['path'], 'reason': '本组未加入：' + str(error), 'category': 'review'} for entry in unit['items'])
                continue
            groups.append({'title': unit['title'], 'notes': unit['notes'], 'count': len(prepared)})
            if len(batch) + len(prepared) > 200:
                batches.append(batch)
                batch = []
            batch.extend(prepared)
            items.extend(prepared)
        if batch:
            batches.append(batch)
        total = sum(item['bytes'] for item in items)
        if available < total:
            raise ValueError('目标磁盘可用空间不足，请更换目标或通过手动流程选择较少文件')
        preview = {'mode': 'copy', 'quick': True, 'bundle': False, 'bundle_kind': None,
                   'items': items, 'groups': groups, 'skipped': skipped, 'remaining_count': remaining,
                   'bytes': total, 'destination': destination, 'available_bytes': available,
                   'queue': len(batches) > 1, 'batch_count': len(batches)}
        if not items:
            return {**preview, 'token': None}
        preview.update(token=secrets.token_urlsafe(24), dest_identity=identity,
                       expires=time.monotonic() + 600, _media=media, _quick_digest=proposal['digest'], _batches=batches)
        with self.lock:
            self.previews = {key: value for key, value in self.previews.items() if value['expires'] > time.monotonic()}
            self.previews[preview['token']] = preview
        return {key: value for key, value in preview.items() if not key.startswith('_') and key not in {'expires', 'dest_identity'}}

    def _validate_copy_plan(self, preview):
        if preview.get('quick'):
            snapshot = self.plan().copy_snapshot()
            document = self.document() if callable(self.document) else self.document
            if self._simple_proposal(document, snapshot)['digest'] != preview['_quick_digest']:
                raise ValueError('分类依据、核对状态或操作记录已变化，请重新预览')
        elif preview.get('bundle'):
            from movie_bundle import bundle_selection
            current = self._copy_items(preview['selected_ids'], bundle=True)
            document = self.document() if callable(self.document) else self.document
            if preview.get('bundle_kind') == 'photo':
                from photo_bundle import photo_bundle_selection
                _, targets, _, skipped, _ = photo_bundle_selection(document, preview['selected_ids'], current, self.media)
            else:
                _, targets, _, skipped = bundle_selection(document, preview['selected_ids'], current, self.media)
            if targets != {item['id']: item['relative'] for item in preview['items']} or skipped != preview['skipped']:
                raise ValueError('媒体配对、分组、附件或分类计划已变化，请重新预览')
        else:
            current = self._copy_items(preview['selected_ids'], bundle=False)
            for item in preview['items']:
                now = current.get(item['id'])
                if not now or now['state'] != 'include' or not now['selectable'] or now['suggested_path'] != item['relative']:
                    raise ValueError('分类计划已变化，请重新预览')
        check_targets(preview['destination'], (item['relative'] for item in preview['items']))

    def _save_job(self, job):
        body = json.dumps(job, ensure_ascii=False, allow_nan=False, indent=2).encode('utf-8')
        if len(body) > 4 * 1024 * 1024:
            raise ValueError('操作记录超过大小上限，已停止，请缩小整理范围')
        directory = self.operation_root / "operations"
        if directory.is_symlink():
            raise ValueError("操作记录目录不能是符号链接")
        directory.mkdir(mode=0o700, exist_ok=True)
        descriptor = open_directory(directory)
        name = job["id"] + ".json"
        temporary = ".job-" + secrets.token_hex(12)
        try:
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=descriptor)
            with os.fdopen(fd, "wb") as stream:
                stream.write(body)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, name, src_dir_fd=descriptor, dst_dir_fd=descriptor)
        finally:
            try:
                os.unlink(temporary, dir_fd=descriptor)
            except FileNotFoundError:
                pass
            os.close(descriptor)

    def start(self, token):
        with self.lock:
            if not isinstance(token, str):
                raise ValueError("确认标识无效")
            preview = self.previews.get(token)
            if not preview or preview["expires"] < time.monotonic():
                raise ValueError("预览已过期，请重新预览")
            for item in preview["items"]:
                _, info = preview['_media'].validate(item["id"])
                if file_signature(info) != item["signature"]:
                    raise ValueError("预览后文件发生变化")
            if preview["mode"] == "copy":
                descriptor = open_directory(preview["destination"])
                try:
                    if [os.fstat(descriptor).st_dev, os.fstat(descriptor).st_ino] != preview["dest_identity"]:
                        raise ValueError("目标文件夹自预览后发生变化")
                finally:
                    os.close(descriptor)
                self._validate_copy_plan(preview)
            if not _BATCH_LOCK.acquire(blocking=False):
                raise ValueError("有文件操作正在执行，请等待完成")
            job = {"id": secrets.token_hex(12), "mode": preview["mode"], "status": "running",
                   "created_at": time.strftime("%Y-%m-%d %H:%M:%S"), "items": [], "total": len(preview["items"]),
                   "destination": preview.get('destination'),
                   "source_report": self.report_dir.name,
                   "bundle": preview.get("bundle", False), "quick": preview.get("quick", False),
                   "bundle_kind": preview.get('bundle_kind'),
                   "planned_items": [{key: item[key] for key in ("path", "target", "bytes", "role")} for item in preview["items"]]}
            descriptor = None
            try:
                try:
                    descriptor = self._job_lock()
                except BlockingIOError as error:
                    raise ValueError("另一服务正在执行本次报告的文件操作，请等待完成") from error
                # A second service could edit the plan before we acquired its lock.
                if preview["mode"] == "copy":
                    self._validate_copy_plan(preview)
                os.ftruncate(descriptor, 0)
                os.write(descriptor, job["id"].encode("ascii"))
                os.fsync(descriptor)
                batches = None
                if preview.get('queue'):
                    from copy_queue import prepare
                    batches = prepare(self, job, preview)
                self._save_job(job)  # Refuse action if a journal cannot be written.
                self.previews.pop(token)
                self.jobs[job["id"]] = job
                _ACTIVE_JOBS[(self.report_key, job["id"])] = job
                if batches is not None:
                    from copy_queue import run
                    threading.Thread(target=run, args=(self, job, batches, descriptor), daemon=True).start()
                else:
                    threading.Thread(target=self._run, args=(job, preview, descriptor), daemon=True).start()
            except BaseException:
                _ACTIVE_JOBS.pop((self.report_key, job["id"]), None)
                self.jobs.pop(job["id"], None)
                if descriptor is not None:
                    os.close(descriptor)
                _BATCH_LOCK.release()
                raise
            return json.loads(json.dumps(job))

    def _run(self, job, preview, batch_descriptor, release_batch=True, stop_id=None):
        final_status = "stopped"
        duplicate_marker = duplicate_index = None
        selected_ids = [entry['id'] for entry in preview['items']] if preview['mode'] == 'trash' else []
        def cancelled():
            requested = self._stop_requested(stop_id or job["id"])
            if requested:
                with self.lock:
                    job["stop_requested"] = True
            return requested
        try:
            for item in preview["items"]:
                if cancelled():
                    break
                result = {"path": item["path"], "target": item["target"], "status": "processing", "bytes": item["bytes"], "role": item["role"]}
                with self.lock:
                    job["items"].append(result)
                    self._save_job(job)
                try:
                    if preview["mode"] == "copy":
                        descriptor = open_directory(preview["destination"])
                        try:
                            if [os.fstat(descriptor).st_dev, os.fstat(descriptor).st_ino] != preview["dest_identity"]:
                                raise ValueError("分类目标已被替换")
                        finally:
                            os.close(descriptor)
                        def progress(amount, phase):
                            with self.lock:
                                result.update(processed_bytes=amount, phase=phase)
                                self._save_job(job)
                        answer = copy_one(preview['_media'], item["id"], preview["destination"], item["relative"], item["signature"], preview["dest_identity"], progress, cancelled)
                    else:
                        if duplicate_index is None or self._plan_marker() != duplicate_marker:
                            duplicate_marker, duplicate_index = self._duplicate_plan_index(selected_ids)
                        self._check_kept_duplicates(selected_ids, index=duplicate_index, focus_id=item['id'])
                        if cancelled():
                            raise OperationCancelled("已停止，当前文件未移到废纸篓 / 回收站")
                        answer = trash_one(self.media, item["id"], item["signature"])
                    with self.lock:
                        result.update(answer, status="success")
                except OperationCancelled as error:
                    with self.lock:
                        result.update(status="cancelled", error=str(error))
                    break
                except OutcomeUnknown as error:
                    with self.lock:
                        result.update(status="unknown", error=str(error))
                    break
                except (OSError, ValueError) as error:
                    with self.lock:
                        result.update(status="failed", error=str(error))
                    break  # Keep successful items; do not automatically retry or remove copies.
                finally:
                    with self.lock:
                        self._save_job(job)
            with self.lock:
                success = all(item["status"] == "success" for item in job["items"])
                if len(job["items"]) == job["total"] and success:
                    final_status = "complete"
                elif (job.get("stop_requested") or any(item["status"] == "cancelled" for item in job["items"])) and not any(item["status"] in {"failed", "unknown"} for item in job["items"]):
                    final_status = "cancelled"
                else:
                    final_status = "stopped"
        except (OSError, ValueError) as error:
            with self.lock:
                final_status = "stopped"
                job.update(error="操作记录写入失败，先核对原文件和目标位置：" + str(error))
        finally:
            with self.lock:
                try:
                    job["status"] = final_status
                    self._save_job(job)
                except (OSError, ValueError) as error:
                    job.update(status="stopped", error="操作记录写入失败，请先核对原文件和目标位置：" + str(error))
                finally:
                    _ACTIVE_JOBS.pop((self.report_key, job["id"]), None)
                    if release_batch:
                        os.close(batch_descriptor)
                        _BATCH_LOCK.release()

    def _read_job(self, identifier, allow_queue=True):
        descriptor = open_directory(self.operation_root / "operations")
        try:
            fd = os.open(identifier + ".json", FLAGS, dir_fd=descriptor)
            with os.fdopen(fd, "rb") as stream:
                if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode) or os.fstat(stream.fileno()).st_size > 4 * 1024 * 1024:
                    raise ValueError("操作记录无效")
                job = json.load(stream)
        finally:
            os.close(descriptor)
        if not isinstance(job, dict) or job.get('id') != identifier:
            raise ValueError('操作记录无效')
        if job.get('queue'):
            if not allow_queue or job.get('queue_parent'):
                raise ValueError('分批任务不能相互嵌套')
            from copy_queue import expand
            return expand(self, job)
        if (not isinstance(job, dict) or job.get("id") != identifier
                or job.get('queue_parent') is not None and (not isinstance(job['queue_parent'], str) or len(job['queue_parent']) != 24 or any(char not in '0123456789abcdef' for char in job['queue_parent']))
                or 'quick' in job and (type(job['quick']) is not bool or job['quick'] and (job.get('mode') != 'copy' or job.get('bundle')))
                or 'bundle' in job and (type(job['bundle']) is not bool or job['bundle'] and job.get('mode') != 'copy')
                or 'bundle_kind' in job and (job['bundle_kind'] not in (None, 'movie', 'photo')
                    or bool(job['bundle_kind']) != bool(job.get('bundle')))
                or job.get("mode") not in {"copy", "trash"}
                or job.get("status") not in {"running", "complete", "stopped", "cancelled"} and not (job.get("queue_parent") and job.get("status") == "queued")
                or type(job.get("total")) is not int or not 1 <= job["total"] <= 200
                or not isinstance(job.get("items"), list) or len(job["items"]) > job["total"]
                or any(not isinstance(item, dict) or item.get("status") not in {"processing", "success", "failed", "unknown", "cancelled"}
                       or not isinstance(item.get("path"), str) or not isinstance(item.get("target"), str)
                       for item in job["items"])):
            raise ValueError("操作记录无效")
        planned = job.get("planned_items")
        if planned is not None and (not isinstance(planned, list) or len(planned) != job["total"]
                or any(not isinstance(item, dict) or not isinstance(item.get("path"), str)
                       or not isinstance(item.get("target"), str) for item in planned)):
            raise ValueError("批次文件清单无效")
        if any('role' in item and (not isinstance(item['role'], str) or item['role'] not in {'媒体', '影片', '家庭视频', '字幕', 'NFO', '封面', '剧照', '照片', 'RAW', '配对视频候选', 'XMP', 'AAE'})
               for item in job['items'] + (planned or [])):
            raise ValueError('操作记录文件类型无效')
        started = {item["path"]: item["target"] for item in job["items"]}
        if len(started) != len(job["items"]):
            raise ValueError("操作记录包含重复文件")
        if planned is not None:
            targets = {item["path"]: item["target"] for item in planned}
            if len(targets) != len(planned) or any(targets.get(path) != target for path, target in started.items()):
                raise ValueError("批次文件清单与处理结果不一致")
        return job

    def snapshot(self, identifier):
        with self.lock:
            return self._snapshot(identifier)

    def _snapshot(self, identifier, record=None):
        """Caller holds self.lock; record is an already validated disk journal."""
        if not isinstance(identifier, str) or len(identifier) != 24 or any(char not in "0123456789abcdef" for char in identifier):
            raise ValueError("操作记录不存在")
        active = self.jobs.get(identifier) or _ACTIVE_JOBS.get((self.report_key, identifier))
        if active is not None:
            job = json.loads(json.dumps(active))
            if job.get("queue"):
                # 同一把锁内读取的历史记录已核对子批次。只复用与内存主任务一致的结果。
                if (record is not None and record.get("queue") is True
                        and all(record.get(key) == value for key, value in job.items() if key != "items")):
                    for key in ('items', 'planned_items', 'batch_count', 'completed_batches', 'error'):
                        if key in record:
                            job[key] = record[key]
                else:
                    from copy_queue import expand
                    job = expand(self, job)
            if job["status"] == "running":
                job["stop_requested"] = self._stop_requested(identifier)
            return job
        job = record if record is not None else self._read_job(identifier)
        if job.get("status") == "running":
            if self._record_is_active(identifier):
                job["status"] = "external_running"
                job["stop_requested"] = self._stop_requested(identifier)
                job["error"] = "另一服务正在执行此操作，进度会自动更新。请保持执行服务运行。"
            else:
                # The owning process may have finished just before the lock probe.
                job = self._read_job(identifier)
                if job["status"] != "running":
                    return job
                job["status"] = "interrupted"
                job["error"] = "服务已停止，部分结果可能未确认。请核对原文件、目标位置或废纸篓 / 回收站后再处理。"
        return job

    def _history(self):
        directory = self.operation_root / "operations"
        with self.lock:
            try:
                descriptor = open_directory(directory)
            except FileNotFoundError:
                return {"jobs": [], "warnings": []}
            try:
                names = sorted((name[:-5] for name in os.listdir(descriptor) if name.endswith('.json')))
            finally:
                os.close(descriptor)
        by_id, warnings = {}, []
        known_ids = set(names)
        checked = set()
        for identifier in names:
            if identifier in checked:
                continue
            checked.add(identifier)
            reading = identifier
            try:
                # 日志名是随机 ID。先遇到子批次时，立即在同一把锁内读取主任务，
                # 只跳过已经由 expand 核对过归属和清单的子批次。
                with self.lock:
                    entry = self._read_job(identifier)
                    parent = entry.get('queue_parent')
                    if parent:
                        if parent not in known_ids:
                            raise ValueError('子批次缺少主任务记录，请核对')
                        if parent in checked:
                            if parent not in by_id:
                                # 主任务读取失败已报告，不能据此断定其余子批次归属异常。
                                continue
                            raise ValueError('子批次未列入主任务，请核对')
                        checked.add(parent)
                        reading = parent
                        entry = self._read_job(parent)
                        if entry.get('queue_parent'):
                            raise ValueError('分批任务不能相互嵌套')
                    by_id[reading] = self._snapshot(reading, entry)
                    children = entry['batch_ids'] if entry.get('queue') else ()
                    checked.update(children)
                    if parent and identifier not in children:
                        reading = identifier
                        raise ValueError('子批次未列入主任务，请核对')
            except (OSError, ValueError, TypeError) as error:
                warnings.append("记录 " + reading + " 读取失败：" + str(error))
        # 同一秒创建的任务维持原来的主任务 ID 顺序，不受子批次文件名影响。
        jobs = [by_id[key] for key in names if key in by_id]
        jobs.sort(key=lambda job: (job["status"] in {"running", "external_running"}, str(job.get("created_at", ""))), reverse=True)
        return {"jobs": jobs, "warnings": warnings}

    def history(self):
        history = self._history()
        handled = {"copy": set(), "trash": set()}
        for job in history["jobs"]:
            for item in job["items"]:
                if item["status"] == "success" and (self.operation_root == self.report_dir or job.get("source_report") == self.report_dir.name):
                    handled[job["mode"]].add(item["path"])
        return {"jobs": history["jobs"][:20], "warnings": history["warnings"],
                "record_count": len(history["jobs"]),
                "handled": {mode: sorted(paths) for mode, paths in handled.items()}}

    def remaining(self, identifier):
        """Report-only selection advice; never retry or read original media here."""
        job = self.snapshot(identifier)
        if job["status"] not in {"cancelled", "stopped"} or job.get("error") or not job.get("planned_items"):
            raise ValueError("此批次不能直接继续核对；请先检查逐项记录、原文件与目标位置")
        if job.get("bundle") or job.get("quick"):
            raise ValueError("整组复制或省心整理须按逐项记录核对媒体和配套文件，再重新选择整组预览；不会自动勾选或重试")
        history = self._history()
        if history["warnings"] or any(entry["status"] in {"running", "external_running"} for entry in history["jobs"]):
            raise ValueError("请等待正在执行的批次完成，或先核对无法读取的操作记录")
        completed, uncertain = set(), set()
        for entry in history["jobs"]:
            completed.update(item["path"] for item in entry["items"] if item["status"] == "success")
            uncertain.update(item["path"] for item in entry["items"] if item["status"] in {"processing", "unknown", "failed"})
            if entry.get("error") or entry["status"] == "interrupted":
                uncertain.update(item["path"] for item in entry.get("planned_items", []))
        current = self.plan().review_ids_for_paths(item["path"] for item in job["planned_items"])
        results = {item["path"]: item["status"] for item in job["items"]}
        identifiers, skipped = [], []
        for item in job["planned_items"]:
            path, reason = item["path"], None
            media_key = current.get(path)
            if path in uncertain:
                reason = "曾失败或结果未确认，请先人工核对"
            elif path in completed:
                reason = "已有成功处理记录，跳过以避免重复操作"
            elif results.get(path) not in {None, "cancelled"}:
                reason = "此项不能作为未处理文件继续核对"
            elif media_key is None or media_key not in self.media.records:
                reason = "不在当前可操作媒体清单，请重新扫描"
            if reason:
                skipped.append({"path": path, "reason": reason})
            else:
                identifiers.append(media_key)
        return {"ids": identifiers, "skipped": skipped, "mode": job["mode"],
                "message": "只勾选未开始或已安全取消的文件；请核对当前分类计划并重新预览，文件状态会在预览时检查。"}
