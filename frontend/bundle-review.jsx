import React, {memo} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {createBundleReview} from './bundle-review-controller.js';

// 进度更新时只刷新按钮和提示，保留长清单的滚动位置。
function BundleFilesView({audit, video, names, formatSize}) {
  return <ul id="bundle-review-items" className="execution-items">
    {video && <li className="muted">整组复制时，字幕、封面和剧照沿用本组视频的分类目录，保留原名与 extrafanart 子目录。下列附件分类计划仅用于独立处理，不会因整组复制而修改。</li>}
    {!!audit.identity_missing && <li className="warning">{audit.identity_missing} 项缺少扫描身份记录，整组复制前需要重新扫描。</li>}
    {!!audit.missing?.length && <li className="muted">未发现{audit.missing.join('、')}。这些附件为可选资料，缺少不表示影片损坏。</li>}
    {!video && audit.items.length === 1 && !audit.skipped.length &&
      <li className="muted">本次扫描未发现配套文件。清单中没有记录，不代表照片损坏。</li>}
    {audit.items.map((file, index) => <li key={index}>
      <strong>{file.label} · {formatSize(file.bytes)}</strong>
      <div className="path">{file.path}</div>
      {file.plan ? <>
        <p className="minor">分类计划为{names[file.plan.state] || file.plan.state}</p>
        <div className="path">{file.plan.target || '暂无分类建议'}</div>
        {file.plan.blocked_reason && <p className="warning">{file.plan.blocked_reason}</p>}
      </> : <p className="minor">整组复制时，附属文件沿用本组媒体的目录，保留原名。</p>}
    </li>)}
    {audit.skipped.map((file, index) => <li key={index} className="warning">
      <strong>未自动关联 · {file.reason}</strong><div className="path">{file.path}</div>
    </li>)}
  </ul>;
}
const BundleFiles = memo(BundleFilesView);

export function BundleReview({state, actions, names, formatSize}) {
  const {anchor, audit, checking, error, reason, disabled, canRetry} = state;
  const video = anchor.kind === '视频';
  const title = video ? ['影片整组核对', audit?.title || anchor.name, audit?.edition] : ['照片配套文件核对', anchor.name];
  const count = (video ? audit?.media_ids : audit?.photo_ids)?.length || 0;
  const summary = audit
    ? [...Object.entries(audit.counts).map(([label, n]) => label + ' ' + n), '未明确关联 ' + audit.skipped.length + ' 项'].join(' · ')
    : error ? '配套清单未读取，请重试。' : '正在读取扫描记录和分类计划…';
  return <>
    <h2 id="bundle-review-title">{title.filter(Boolean).join(' · ')}</h2>
    <p id="bundle-review-summary" role="status">{checking ? '正在核对最新分组和分类计划，可关闭弹窗取消等待。' : summary}</p>
    <p id="bundle-review-message">{audit?.message}</p>
    {audit && <BundleFiles audit={audit} video={video} names={names} formatSize={formatSize} />}
    {reason && <p className="warning" id="bundle-review-reason">{reason}</p>}
    <p id="bundle-review-error" className="error" role="alert" hidden={!error}>{error}</p>
    <p>勾选本组会替换当前勾选，仅选择明确配对的照片或当前影片版本的视频。此操作不会纳入计划、复制、移动或清理文件。</p>
    <div className="actions">
      <button type="button" id="bundle-review-close" onClick={actions.close}>关闭</button>
      <button type="button" id="bundle-review-retry" hidden={!canRetry} onClick={actions.retry}>重新读取配套清单</button>
      <button type="button" id="bundle-review-select" disabled={disabled} onClick={actions.select}>
        {checking ? '核对中…' : !audit ? '勾选本组媒体' : video ? `勾选本组视频（${count} 项）` : `勾选本组照片（${count} 张）`}
      </button>
    </div>
  </>;
}

export function mountBundleReview(dialog, workspace) {
  const root = createRoot(dialog);
  return createBundleReview(dialog, workspace, (state, actions) => {
    // showModal 需要先拿到标题和可聚焦的关闭按钮。
    flushSync(() => root.render(state && <BundleReview state={state} actions={actions}
      names={workspace.names} formatSize={workspace.formatSize} />));
  });
}
