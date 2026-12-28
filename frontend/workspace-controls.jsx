import React, {memo, useState} from 'react';
import {createPortal, flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

const kinds = [['', '全部类型'], ['照片', '照片'], ['视频', '视频']];
const states = [['', '全部状态'], ['pending', '待核对'], ['include', '已纳入计划'], ['hold', '暂缓']];
const risks = [
  ['', '全部文件'], ['remaining', '未有成功处理记录'], ['copied', '已复制（原件保留）'],
  ['trashed', '已移到废纸篓 / 回收站'], ['basket', '清理候选篮'], ['selected', '只看当前勾选'],
  ['blocked', '分类位置有问题'], ['duplicates', '精确重复涉及文件'], ['hardlinks', '硬链接'],
  ['edited', '已调整分类位置'],
];
const orders = [
  ['', '扫描清单顺序'], ['size', '文件大小从大到小'], ['name', '文件名称顺序'],
  ['newest', '修改时间从新到旧'], ['oldest', '修改时间从旧到新'],
];
const modes = [['list', '文件列表'], ['wall', '照片缩略图墙']];

// 长目录列表只在选项、选中值或可用状态变化时更新。空间统计可能跳转到截断范围以外的目录。
/** @param {{id: string, label: string, value: string, options: string[][], disabled: boolean, change: (id: string, value: string) => void}} props */
function ChoiceView({id, label, value, options, disabled, change}) {
  return <select id={id} aria-label={label} value={value} disabled={disabled}
    onChange={event => change(id, event.target.value)}>
    {options.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
    {value && !options.some(([key]) => key === value) && <option value={value}>{value}</option>}
  </select>;
}
const Choice = memo(ChoiceView);

function Search({value, disabled, change}) {
  // 拼音输入期间只显示草稿。取消选词不能清空已跨页勾选的文件。
  const [draft, setDraft] = useState(/** @type {string | null} */ (null));
  function commit(text) {
    setDraft(null);
    if (text !== value) change('search', text);
  }
  return <input id="search" type="search" aria-label="搜索整理文件" disabled={disabled}
    placeholder="搜索文件名、原路径、分类位置或依据…" value={draft ?? value}
    onCompositionStart={event => setDraft(event.currentTarget.value)}
    onCompositionEnd={event => commit(event.currentTarget.value)}
    onChange={event => {
      if (('isComposing' in event.nativeEvent && event.nativeEvent.isComposing) || draft !== null) setDraft(event.target.value);
      else commit(event.target.value);
    }} />;
}

export function filterSummary(values) {
  const count = ['sort', 'photo-month', 'source-folder'].filter(id => values[id]).length;
  return count ? `筛选与排序（${count} 项生效）` : '筛选与排序';
}

function Filters({values, choices, saving, actions}) {
  const choice = (id, label, options, unavailable = false) =>
    <Choice id={id} label={label} options={options} value={values[id]}
      disabled={saving || unavailable} change={actions.change} />;
  return <>
    <div className="filters">
      <Search value={values.search} disabled={saving} change={actions.change} />
      {choice('kind', '筛选媒体类型', kinds)}
      {choice('state', '筛选核对状态', states)}
      {choice('risk', '筛选核对重点', risks)}
      {choice('folder', '筛选分类目录', choices.folder)}
    </div>
    <div id="browse-controls" className="manage-controls">
      {choice('view-mode', '浏览方式', modes)}
      <button id="reset-filters" disabled={saving} onClick={actions.reset}>重置筛选</button>
      <details id="browse-options" className="browse-options">
        <summary id="browse-options-summary">{filterSummary(values)}</summary>
        <div className="manage-controls">
          {choice('sort', '文件排序', orders)}
          {choice('photo-month', '按照片年月筛选', choices.month, values.kind === '视频')}
          {choice('source-folder', '按原文件夹筛选', choices.source)}
        </div>
      </details>
    </div>
  </>;
}

// 批量操作针对全部跨页勾选；全选和取消本页全选只计算仍在清单中的可勾选项。
export function selectionState({selected, chosen, pageItems, handledTrash, mediaIds, mediaAvailable, busy, fileSize, reviewMessage}) {
  const count = selected.size;
  const eligible = pageItems.filter(item => !handledTrash.has(item.path));
  const onPage = eligible.filter(item => selected.has(item.id)).length;
  const all = !!eligible.length && onPage === eligible.length;
  const locked = busy || !count || chosen.length !== count || chosen.some(item => handledTrash.has(item.path));
  const noPreview = locked || count > 200 || !mediaAvailable || chosen.some(item => mediaIds[item.path] !== item.id);
  const noCopy = noPreview || chosen.some(item => item.state !== 'include' || !item.selectable);
  const noState = locked || count > 1000;
  const summary = count ? `已勾选 ${count} 项 · ${fileSize(chosen.reduce((n, item) => n + item.bytes, 0))} · 本页 ${onPage} 项（可跨页选择）`
    : '可直接查看或删除文件，也可勾选后批量处理。';
  return {
    count, all, busy, noState, noPreview, noCopy, reviewMessage,
    partial: !all && onPage > 0, noPage: busy || !eligible.length,
    noCompare: locked || count !== 2 || chosen.some(item => item.kind !== '照片'),
    noFolder: locked || count > 200,
    noInclude: noState || chosen.some(item => !item.selectable),
    noPhotoCopy: noCopy || chosen.some(item => item.kind !== '照片'),
    noVideoCopy: noPreview || chosen.some(item => item.kind !== '视频'),
    summary: summary +
      (count > 200 ? `。复制、清理和调整目录每批最多 200 项，请减少 ${count - 200} 项。` : '') +
      (count > 1000 ? `调整核对状态每批最多 1000 项，请减少 ${count - 1000} 项。` : ''),
  };
}

function Toolbar({state, selectedOnly, actions, header}) {
  const {count, busy, all, noPage} = state;
  return <>
    {createPortal(<input id="select-page" type="checkbox" aria-label="勾选当前页"
      disabled={noPage} checked={all} ref={node => { if (node) node.indeterminate = state.partial; }}
      onChange={event => actions.page(event.target.checked)} />, header)}
    <span id="selection" className="muted" role="status">
      {selectedOnly && !count ? '已清空勾选。退出后可继续浏览原筛选结果。' : state.summary}
    </span>
    <button id="exit-selected" hidden={!selectedOnly || !!count} disabled={busy}
      onClick={() => actions.change('risk', '')}>退出只看勾选</button>
    {state.reviewMessage && <span id="review-message" role="status">{state.reviewMessage}</span>}
    <button id="select-all-current" disabled={noPage} onClick={() => actions.page(!all)}>
      {all ? '取消本页全选' : '全选当前页'}
    </button>
    <button id="include" className="primary" disabled={state.noInclude} onClick={() => actions.save('include')}>纳入计划</button>
    <button id="batch-folder" disabled={state.noFolder} onClick={actions.folder}>批量调整分类目录</button>
    <button id="hold" disabled={state.noState} onClick={() => actions.save('hold')}>暂缓</button>
    <button id="pending-action" disabled={state.noState} onClick={() => actions.save('pending')}>恢复待核对</button>
    <span className="spacer" />
    <button id="clear" hidden={!count} disabled={busy || !count} onClick={actions.clear}>清空勾选</button>
    <button id="trash-files" className="danger" hidden={!count} disabled={state.noPreview}
      onClick={actions.trash}>删除所选 {count} 项…</button>
    <button id="compare" hidden={!count} disabled={state.noCompare} onClick={actions.compare}>并排比较两张照片</button>
  </>;
}

export function mountWorkspaceControls({filters, toolbar, header}, actions) {
  const filterRoot = createRoot(filters);
  const toolbarRoot = createRoot(toolbar);
  return {
    filters(values, choices, saving) {
      flushSync(() => filterRoot.render(<Filters values={{...values}} choices={choices} saving={saving} actions={actions} />));
    },
    selection(input, selectedOnly) {
      const state = selectionState(input);
      flushSync(() => toolbarRoot.render(<Toolbar state={state} selectedOnly={selectedOnly} actions={actions} header={header} />));
      return state;
    },
  };
}
