import React, {useMemo} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

/**
 * 回收站预览不会像整组复制那样展开文件。只有请求和回执逐项一致，才可显示确认按钮。
 * @param {{mode: string, token: string, bytes: number, items: {id: string, path: string, bytes: number}[]}} preview
 * @param {string[]} ids
 * @param {Record<string, string>} idsByPath
 */
export function verifyTrashPreview(preview, ids, idsByPath) {
  const mismatch = '回收站预览与勾选清单不一致，未执行清理。请重新核对。';
  if (preview?.mode !== 'trash' || typeof preview.token !== 'string' || !preview.token.trim() ||
      !Array.isArray(preview.items) || preview.items.length !== ids.length ||
      !ids.length || ids.length > 200 || new Set(ids).size !== ids.length) throw Error(mismatch);
  const paths = new Set();
  let bytes = 0;
  for (const [index, item] of preview.items.entries()) {
    if (!item || item.id !== ids[index] || !/^[0-9a-f]{64}$/.test(item.id) ||
        typeof item.path !== 'string' || !item.path || paths.has(item.path) ||
        idsByPath?.[item.path] !== item.id ||
        !Number.isSafeInteger(item.bytes) || item.bytes < 0) throw Error(mismatch);
    paths.add(item.path);
    bytes += item.bytes;
  }
  if (!Number.isSafeInteger(bytes) || bytes !== preview.bytes) throw Error(mismatch);
}

// 仅规范化一次用户输入的目录。回执中的完整路径已经由后台 Path 拼好。
function destinationPrefix(path, windows) {
  const value = windows ? path.replaceAll('\\', '/') : path;
  // 保留网络共享开头的双斜线，不能把它与本地根目录混为一谈。
  const prefix = value.startsWith('//') ? '//' : value.startsWith('/') ? '/' : '';
  const parts = value.split('/').filter(part => part && part !== '.');
  return prefix + (parts.length ? parts.join('/') + '/' : '');
}

/**
 * 手动复制逐项核对，整组允许增加附件和调整顺序，省心整理独立于手动勾选。
 * @param {{mode:string, quick?:boolean, bundle:boolean, bundle_kind:string|null,
 *   token:string|null, destination:string, bytes:number, queue?:boolean, batch_count?:number,
 *   items:{id:string, path:string, bytes:number, relative:string, target:string}[]}} preview
 * @param {{ids?:string[], destination:string, all_batches?:boolean, photo_bundle?:boolean, bundle?:boolean}} request
 * @param {{id:string, path:string, bytes:number, suggested_path:string}[]} rows
 */
export function verifyCopyPreview(preview, request, rows) {
  const mismatch = '复制预览与所选文件、整理范围或目标位置不一致，未启动复制。请重新核对。';
  const quick = !request.ids;
  const requested = request.ids ?? [];
  const kind = request.photo_bundle ? 'photo' : request.bundle ? 'movie' : null;
  const limit = quick && request.all_batches ? 10000 : 200;
  if (preview?.mode !== 'copy' || (preview.quick ?? false) !== quick ||
      preview.bundle !== !!kind || preview.bundle_kind !== kind ||
      !request.destination || preview.destination !== request.destination ||
      !Array.isArray(preview.items) || preview.items.length > limit) throw Error(mismatch);
  const count = preview.items.length, batches = preview.batch_count ?? -1;
  if (quick && (!Number.isInteger(batches) || batches < Math.ceil(count / 200) ||
      batches > count || preview.queue !== (batches > 1) ||
      (!request.all_batches && preview.queue))) throw Error(mismatch);
  if (!count) {
    if (quick && preview.token === null && preview.bytes === 0) return;
    throw Error(mismatch);
  }
  const required = new Map(rows.map(row => [row.id, row]));
  if (typeof preview.token !== 'string' || !preview.token.trim() ||
      (!quick && (!required.size || required.size !== requested.length))) throw Error(mismatch);
  const windows = /^(?:[a-z]:|[\\/]{2})/i.test(request.destination);
  const prefix = destinationPrefix(request.destination, windows);
  const ids = new Set(), paths = new Set(), targets = new Set();
  let bytes = 0;
  // 分类路径使用 / 分隔，拒绝空段、单点和双点，避免为每个文件分配分段数组。
  const invalidSegment = /(^|\/)\.{0,2}(\/|$)/;
  for (const [index, item] of preview.items.entries()) {
    if (!item || typeof item.id !== 'string' || !/^[0-9a-f]{64}$/.test(item.id) || ids.has(item.id) ||
        typeof item.path !== 'string' || !item.path || paths.has(item.path) ||
        !Number.isSafeInteger(item.bytes) || item.bytes < 0 ||
        typeof item.relative !== 'string' || targets.has(item.relative) || item.relative.includes('\\') ||
        invalidSegment.test(item.relative) || typeof item.target !== 'string') throw Error(mismatch);
    const target = windows ? item.target.replaceAll('\\', '/') : item.target;
    if (target !== prefix + item.relative) throw Error(mismatch);
    const row = required.get(item.id);
    if (row && (row.path !== item.path || row.bytes !== item.bytes)) throw Error(mismatch);
    if (!quick && !kind && (item.id !== requested[index] || row?.suggested_path !== item.relative)) throw Error(mismatch);
    required.delete(item.id);
    ids.add(item.id);
    paths.add(item.path);
    targets.add(item.relative);
    bytes += item.bytes;
  }
  if ((!quick && required.size) || !Number.isSafeInteger(bytes) || bytes !== preview.bytes) throw Error(mismatch);
}

export function executionSummary(preview) {
  const totals = new Map();
  if (preview.quick) for (const item of preview.items) {
    const folder = item.relative
      ? item.relative.split('/').slice(0, item.relative.startsWith('电影/') ? 2 : 3).join('/')
      : '分类目录';
    totals.set(folder, (totals.get(folder) || 0) + 1);
  }
  return {
    folders: [...totals].slice(0, 30),
    notes: [...new Set((preview.groups || []).flatMap(group => group.notes || []))],
  };
}

export function ExecutionItems({preview, keeper, page, summary}) {
  const photoBundle = preview.bundle_kind === 'photo';
  const start = page * 100, end = start + 100;
  const copies = preview.items.slice(start, end);
  const skipped = (preview.skipped || []).slice(Math.max(0, start - preview.items.length),
    Math.max(0, end - preview.items.length));
  return <>
    {keeper && <li><strong>本组保留项</strong><div className="path">{keeper}</div></li>}
    {preview.quick && <>
      {!preview.items.length && <li>{(preview.skipped || []).some(item => !['handled', 'held'].includes(item.category))
        ? '没有可执行文件，请查看需要处理的问题。' : '本次无需复制；已有成功记录和暂缓项可在整理检查清单查看。'}</li>}
      <li>{preview.queue ? '一次确认后自动执行' : '本次执行'} {preview.batch_count ?? 1} 批 · 未加入 {(preview.skipped || []).length} 项。每组配套文件不拆开。</li>
      {preview.remaining_count > 0 && <li className="warning">还有 {preview.remaining_count} 个文件留待下一批检查；超过单次确认范围的文件须再次预览。</li>}
      {summary.folders.map(([folder, count]) => <li key={folder}>{folder} · {count} 项</li>)}
      {summary.notes.map(note => <li key={note} className="warning">{note}</li>)}
    </>}
    {photoBundle && <li className="warning">同名视频仅为配对候选，请人工核对。配套文件使用照片目录和原文件名；展开项也须确认。</li>}
    {(preview.bundles || []).slice(0, 30).map((group, index) => <li key={'group-' + index}>
      <strong>{group.title}{group.edition ? ' · ' + group.edition : ''}</strong>
      <p>{photoBundle
        ? Object.entries(group.counts).map(([label, count]) => label + ' ' + count).join(' · ')
        : `${group.videos} 视频 · 字幕 ${group.counts.subtitle} · NFO ${group.counts.nfo} · 封面 ${group.counts.cover} · 剧照 ${group.counts.still}`}</p>
    </li>)}
    {copies.map(item => <li key={'copy-' + item.path}>
      <strong>{item.role || '媒体'}</strong><div className="path">{item.path}</div><div className="path">→ {item.target}</div>
    </li>)}
    {skipped.map((item, index) => <li key={'skip-' + (start + index)} className="warning">
      <strong>未加入复制：{item.reason}</strong><div className="path">{item.path}</div>
    </li>)}
  </>;
}

function ExecutionPreview(props) {
  const summary = useMemo(() => executionSummary(props.preview), [props.preview]);
  return <ExecutionItems {...props} summary={summary} />;
}

export function mountExecutionPreview(host) {
  const root = createRoot(host);
  return props => flushSync(() => root.render(<ExecutionPreview {...props} />));
}
