import {errorMessage} from './error-message';
// 按清单中的标识核对展示路径。重复标识有歧义，不能让 Map 的最后一条记录覆盖前面的冲突。
function auditPaths(audit) {
  if (!Array.isArray(audit?.items) || !Array.isArray(audit.skipped) || !audit.counts) {
    throw new Error('配套清单不完整，请重新读取。');
  }
  const paths = new Map();
  for (const file of audit.items) {
    paths.set(file.id, paths.has(file.id) ? null : file.path);
  }
  return paths;
}

// 复用页面的索引，只核对本组媒体。清单里另列的字幕、封面等附件不进入勾选。
function checkMembers({anchor, audit, paths}, {report, mediaIds, handledTrash}, lookup) {
  const video = anchor.kind === '视频';
  const members = video ? audit.media_ids : audit.photo_ids;
  if (audit.restored_snapshot) return {reason: '历史快照仅供核对，请重新扫描后再勾选。'};
  if (!Array.isArray(members) || !members.length) return {reason: '本组缺少有效清单，请重新核对。'};
  if (members.length > 200) return {reason: '本组超过 200 项，无法整组勾选。'};
  const ids = new Set(members);
  if (!ids.has(anchor.id) || ids.size !== members.length || paths.get(anchor.id) !== anchor.path ||
      (!video && audit.selected_id != null && audit.selected_id !== anchor.id) ||
      (audit.media_kind || '照片') !== anchor.kind) {
    return {reason: '清单与当前文件不一致，请重新读取后核对。'};
  }
  const items = Array.isArray(report?.items) ? lookup(report.items, ids, {reportOrder: true}) : [];
  if (items.length !== members.length || items.some(item =>
    item.kind !== anchor.kind || paths.get(item.id) !== item.path ||
    mediaIds[item.path] !== item.id || handledTrash.has(item.path))) {
    return {reason: '部分媒体已清理或无法核对，请刷新清单或重新扫描。'};
  }
  return {items};
}

// 影片的版本、分段允许在另一窗口调整。即使文件数相同，也要检查分组、顺序和每个成员的路径。
function sameEdition({audit: before, paths}, after) {
  const latestPaths = auditPaths(after);
  return !after.restored_snapshot && after.media_kind === '视频' &&
    before.grouping_revision === after.grouping_revision && before.group_key === after.group_key &&
    Array.isArray(after.media_ids) && after.media_ids.length === before.media_ids.length &&
    before.media_ids.every((id, index) => id === after.media_ids[index] && paths.get(id) === latestPaths.get(id));
}

export function createBundleReview(dialog, workspace, draw) {
  // 每次打开都生成独立对象。关闭后旧请求仍可能返回，只有当前对象能提交勾选或解锁。
  let current = null;
  const isCurrent = review => current === review && dialog.open;

  function refresh() {
    if (!current) return;
    const state = workspace.snapshot();
    const {anchor, audit, error, checking, stale} = current;
    const reason = audit && !stale ? checkMembers(current, state, workspace.lookup).reason : '';
    const canRetry = !checking && !audit?.restored_snapshot && !!(error || reason);
    draw({anchor, audit, error, checking, reason, canRetry,
      disabled: !audit || stale || !!reason || checking || state.saving || state.operating}, actions);
  }

  function finish(review) {
    if (!review.checking) return;
    review.checking = false;
    workspace.setBusy(false);
  }

  function dismiss() {
    if (!current || dialog.open) return;
    const review = current;
    current = null;
    finish(review);
    draw(null, actions);
  }
  dialog.addEventListener('close', dismiss);

  function close() {
    dialog.close();
    // 浏览器可能稍后才派发 close 事件。先解除本次等待，避免旧事件影响新弹窗。
    dismiss();
  }

  function readAudit(anchor) {
    const path = anchor.kind === '视频' ? 'api/movie-bundles/' : 'api/photo-bundles/';
    return workspace.readAudit(path + anchor.id);
  }

  async function open(anchor) {
    if (!dialog.open) dismiss();
    if (current?.checking) return;
    const review = {anchor, audit: null, error: '', checking: false, stale: false};
    current = review;
    refresh();
    if (!dialog.open) dialog.showModal();
    try {
      const audit = await readAudit(anchor);
      if (!isCurrent(review)) return;
      review.paths = auditPaths(audit);
      review.audit = audit;
    } catch (error) {
      if (!isCurrent(review)) return;
      review.error = errorMessage(error);
    }
    refresh();
  }

  async function select() {
    const review = current;
    if (!review?.audit || !isCurrent(review) || review.checking || review.stale) return;
    const state = workspace.snapshot();
    if (state.saving || state.operating || checkMembers(review, state, workspace.lookup).reason) return;
    review.checking = true;
    review.error = '';
    workspace.setBusy(true);
    refresh();
    try {
      if (review.anchor.kind === '视频') {
        const edition = await readAudit(review.anchor);
        if (!isCurrent(review)) return;
        if (!sameEdition(review, edition)) {
          // 已展示的分组失效。重新读取仅更新弹窗，仍需用户再次点击勾选。
          review.stale = true;
          throw new Error('影片分组已变化，已保留原勾选。请重新读取后核对本组。');
        }
      }
      const report = await workspace.readPlan();
      if (!isCurrent(review)) return;
      const latest = workspace.snapshot();
      if (latest.operating) throw new Error('有文件操作正在执行，请完成后再勾选。');
      // 等待期间清单或清理记录可能变化。先复核最新数据，再一起替换清单和跨页勾选。
      const {items, reason} = checkMembers(review, {...latest, report}, workspace.lookup);
      if (reason) throw new Error(reason + '已保留原清单和勾选。');
      workspace.apply(report, items, review.anchor.kind);
      close();
    } catch (error) {
      if (isCurrent(review)) review.error = errorMessage(error);
    } finally {
      if (current === review) {
        finish(review);
        refresh();
      }
    }
  }

  const actions = {close, select, retry: () => current && open(current.anchor)};
  return {open, refresh};
}
