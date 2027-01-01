import {errorMessage} from './error-message';
import React, {memo} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

// 保存期间只更新提示和按钮，避免重新生成最多 200 行路径。
function FolderChangesView({preview}) {
  return <ul id="batch-folder-items" className="execution-items">
    {preview?.items.map(item => <li key={item.id}>
      <div className="path">{item.path}</div>
      <div className="path">{item.before} → {item.after}</div>
      <p className="minor">{item.changed ? '位置变化，保存后为待核对' : '位置未变，保留当前状态'}</p>
    </li>)}
  </ul>;
}
const FolderChanges = memo(FolderChangesView);

function BatchFolder({state, actions}) {
  const {folder, count, preview, pending, locked, error, message} = state;
  const checking = pending === 'preview';
  const saving = pending === 'save';
  const summary = checking ? `正在核对 ${count} 项分类调整，请稍候…`
    : saving ? `正在保存 ${count} 项分类计划，请稍候…`
    : preview ? `${count} 项 · ${preview.changed_count} 项位置变化 · ${preview.reset_count} 项需重新核对，尚未保存`
    : message || `已勾选 ${count} 项，请预览分类调整。`;
  return <>
    <h2 id="batch-folder-title">批量调整分类目录</h2>
    <p>只修改分类建议，保留当前建议文件名。位置变化的项回到待核对，其他项保持原状态。不会复制或移动原件。</p>
    <label htmlFor="batch-folder-input">分类相对目录（例如 照片/旅行 或 视频/待观看）</label>
    <input id="batch-folder-input" maxLength={4096} autoComplete="off" spellCheck={false}
      value={folder} disabled={locked} onChange={event => actions.edit(event.currentTarget.value)} />
    <p>用 / 分隔层级，不能填写磁盘绝对路径。重名或文件与目录冲突会拒绝整批保存。整组复制影片时，请将同组所有分段调整到同一目录。</p>
    <button id="batch-folder-preview" disabled={locked || !folder.trim()} onClick={actions.check}>
      {checking ? '正在核对…' : '预览分类调整'}
    </button>
    <p id="batch-folder-summary" role="status">{summary}</p>
    <FolderChanges preview={preview} />
    <p id="batch-folder-error" className="error" role="alert" hidden={!error}>{error}</p>
    <div className="actions">
      <button id="batch-folder-cancel" disabled={saving} onClick={actions.cancel}>{checking ? '停止等待' : '取消'}</button>
      <button id="batch-folder-save" disabled={locked || !preview?.changed_count} onClick={actions.save}>
        {saving ? '正在保存…' : '确认保存计划'}
      </button>
    </div>
  </>;
}

// 预览结果必须对应同一批文件。服务端保存时还会在锁内重新检查计划版本和目标冲突。
function matchesPreview(result, batch) {
  return result?.folder === batch.folder && typeof result.revision === 'string' && result.revision &&
    Array.isArray(result.items) && result.items.length === batch.items.length &&
    result.items.every((row, i) => row?.id === batch.items[i].id && row.path === batch.items[i].path &&
      typeof row.before === 'string' && !!row.before && typeof row.after === 'string' && !!row.after &&
      row.changed === (row.before !== row.after)) &&
    result.changed_count === result.items.filter(row => row.changed).length;
}

export function createBatchFolder(dialog, workspace, draw) {
  let batch = null;
  function refresh() {
    if (!batch) return;
    // 其他窗口的操作记录可能在预览期间返回。失效后不能继续提交旧清单。
    if (batch.pending !== 'save' && (batch.stale || !workspace.matches(batch.items))) {
      batch.reader?.abort();
      batch.reader = null;
      batch.pending = '';
      batch.stale = true;
      batch.preview = null;
      batch.error = '勾选的文件已变化，请关闭弹窗，重新核对当前勾选。';
      batch.message = '当前预览已失效，未保存。';
    }
    draw({...batch, count: batch.ids.length, locked: !!batch.pending || batch.stale || workspace.busy()}, actions);
  }
  function open(items, folder) {
    if (batch?.pending || workspace.busy()) return;
    batch = {items, ids: items.map(item => item.id), folder, pending: '', error: '', preview: null, stale: false};
    refresh();
    dialog.showModal();
    dialog.querySelector('#batch-folder-input').focus();
  }
  function edit(folder) {
    if (!batch || batch.pending || batch.stale) return;
    Object.assign(batch, {folder, preview: null, error: '', message: ''});
    refresh();
  }
  function finishCheck() {
    batch.pending = '';
    batch.reader = null;
    refresh();
  }
  function cancel() {
    if (!batch || batch.pending === 'save') return;
    if (batch.reader) {
      // 只停止只读核对。保留输入和跨页勾选，允许立即重试。
      batch.reader.abort();
      batch.message = '已停止等待，未保存。可修改目录或重新预览。';
      finishCheck();
      return;
    }
    close();
  }
  function close() {
    batch = null;
    dialog.close();
    draw(null, actions);
  }
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    cancel();
  });

  async function check() {
    if (!batch || batch.pending || batch.stale || workspace.busy() || !batch.folder.trim()) return;
    if (!workspace.matches(batch.items)) return refresh();
    const reader = new AbortController();
    Object.assign(batch, {reader, pending: 'preview', error: '', preview: null, message: ''});
    // 模态框已阻止背后页面的点击。只读请求只刷新弹窗，不重新筛选和排序整份报告。
    refresh();
    try {
      const result = await workspace.request({action: 'folder-preview', ids: batch.ids, folder: batch.folder}, reader.signal);
      // abort 时响应可能已经抵达。旧请求连 finally 也不能解除新请求的等待状态。
      if (reader !== batch?.reader) return;
      if (!matchesPreview(result, batch)) throw new Error('返回的清单与本批文件不一致，请重新预览。');
      batch.preview = result;
    } catch (err) {
      if (reader !== batch?.reader) return;
      batch.error = errorMessage(err);
      batch.message = '核对未完成，勾选和目录输入已保留，可重试。';
    } finally {
      if (reader === batch?.reader) finishCheck();
    }
  }

  async function save() {
    if (!batch?.preview?.changed_count || batch.pending || batch.stale || workspace.busy()) return;
    if (!workspace.matches(batch.items)) return refresh();
    const {preview, ids} = batch;
    batch.pending = 'save';
    batch.error = '';
    workspace.setBusy(true);
    try {
      const report = await workspace.request({action: 'folder-apply', ids, folder: preview.folder, revision: preview.revision});
      workspace.apply(report, ids, preview.changed_count);
      close();
    } catch (err) {
      batch.preview = null;
      batch.error = errorMessage(err);
      batch.message = '保存结果未确认，已保留勾选和目录。请重新预览最新计划后核对。';
    } finally {
      if (batch) batch.pending = '';
      workspace.setBusy(false);
    }
  }

  const actions = {edit, check, cancel, save};
  return {open, refresh};
}

export function mountBatchFolder(dialog, workspace) {
  const root = createRoot(dialog);
  return createBatchFolder(dialog, workspace, (state, actions) => {
    flushSync(() => root.render(state && <BatchFolder state={state} actions={actions} />));
  });
}
