import {errorMessage} from './error-message';
import React, {useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

function TargetForm({item, busy, pending, error, save, cancel}) {
  const [target, setTarget] = useState(item.suggested_path || '');
  return <form id="target-form" aria-busy={pending} onSubmit={event => {
    event.preventDefault();
    if (!busy && target.trim()) save(target);
  }}>
    <h2 id="editor-title">调整分类位置</h2>
    <p>只修改这次整理计划，原文件保持不变。位置有变化时，该项回到待核对。</p>
    <div id="editor-source" className="path">原文件：{item.path}</div>
    <label htmlFor="editor-target">建议相对路径（包含文件名）</label>
    <input id="editor-target" required maxLength={4096} autoComplete="off" spellCheck={false}
      disabled={busy} value={target} onChange={event => setTarget(event.target.value)} />
    <p id="editor-original" className="path">扫描原建议：{item.original_suggested_path || '无'}</p>
    <div id="editor-error" className="error" role="alert" hidden={!error}>{error}</div>
    <div className="actions">
      <button id="editor-cancel" type="button" disabled={pending} onClick={cancel}>取消</button>
      <button id="editor-save" className="primary" type="submit" disabled={busy || !target.trim()}>
        {pending ? '正在保存…' : '保存分类位置'}
      </button>
    </div>
  </form>;
}

export function mountTargetEditor(dialog, workspace) {
  const root = createRoot(dialog);
  let session = null;
  function close() {
    if (session?.pending) return;
    session = null;
    dialog.close();
    flushSync(() => root.render(null));
  }
  function refresh() {
    if (!session) return;
    flushSync(() => root.render(<TargetForm {...session} busy={session.pending || workspace.busy()}
      save={save} cancel={close} />));
  }
  async function save(target) {
    if (!session || session.pending || workspace.busy()) return;
    session.pending = true;
    session.error = '';
    refresh();
    try {
      // 绑定打开时看到的版本。失败时保留同一表单及草稿，下一次打开才重新初始化。
      await workspace.save(session.item.id, target, session.revision);
      session.pending = false;
      close();
    } catch (err) {
      session.pending = false;
      session.error = errorMessage(err);
      refresh();
      dialog.querySelector('#editor-target').focus();
    }
  }
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  return {
    refresh,
    open(item, revision) {
      if (session || workspace.busy()) return;
      session = {item, revision, pending: false, error: ''};
      refresh();
      dialog.showModal();
      dialog.querySelector('#editor-target').focus();
    },
  };
}
