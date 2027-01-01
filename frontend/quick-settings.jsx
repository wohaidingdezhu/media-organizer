import {errorMessage} from './error-message';
import React, {useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

function Corrections({disabled, pending, correct}) {
  const [field, setField] = useState('region');
  const [region, setRegion] = useState('国产');
  const [month, setMonth] = useState('');
  const [category, setCategory] = useState('home_video');
  const values = {region, month: month.trim().replace('-', '/'), category, reset: ''};
  return <details>
    <summary>批量修正分类（不改原文件）</summary>
    <p>勾选下方媒体或问题项后修正。地区与视频类型同步到同一作品的全部版本，照片年月同步到明确配对成员。修正后须重新生成预览。</p>
    <div className="manage-controls">
      <select id="quick-correction-field" aria-label="分类修正类型" disabled={disabled}
        value={field} onChange={event => setField(event.target.value)}>
        <option value="region">电影地区</option><option value="month">照片或家庭视频年月</option>
        <option value="category">视频类型</option><option value="reset">恢复自动分类</option>
      </select>
      <select id="quick-region" aria-label="修正电影地区" disabled={disabled} hidden={field !== 'region'}
        value={region} onChange={event => setRegion(event.target.value)}>
        {['国产','日韩','欧美','其他','待确认地区'].map(name => <option key={name}>{name}</option>)}
      </select>
      <input id="quick-month" aria-label="修正年月" placeholder="年月，例如 2026/10" disabled={disabled}
        hidden={field !== 'month'} value={month} onChange={event => setMonth(event.target.value)} />
      <select id="quick-category" aria-label="修正视频类型" disabled={disabled} hidden={field !== 'category'}
        value={category} onChange={event => setCategory(event.target.value)}>
        <option value="home_video">家庭视频</option><option value="movie">电影</option>
      </select>
      <button id="quick-correct" disabled={disabled} onClick={() => correct(field, values[field])}>
        {pending === 'correct' ? '正在保存分类…' : '保存勾选项分类修正'}
      </button>
    </div>
  </details>;
}

function QuickSettings({draft, busy, loading, pending, status, failed, actions}) {
  return <>
    <div className="manage-controls">
      <input id="quick-destination" type="text" aria-label="省心整理目标文件夹" placeholder="选择独立的整理目标文件夹…"
        disabled={busy} value={draft.destination} onChange={event => actions.edit({destination:event.target.value})} />
      <button id="quick-choose" disabled={busy} onClick={actions.choose}>
        {pending === 'choose' ? '正在选择目标…' : '选择整理目标…'}
      </button>
      <button id="quick-preview" className="primary" disabled={busy || loading} onClick={() => actions.preview(draft)}>生成整理预览</button>
    </div>
    <label><input id="quick-all-batches" type="checkbox" disabled={busy} checked={draft.all_batches}
      onChange={event => actions.edit({all_batches:event.target.checked})} />一次确认后自动分批复制</label>{' '}
    <button id="quick-save-settings" disabled={busy || loading} onClick={() => actions.save(draft)}>
      {pending === 'preferences' ? '正在保存设置…' : '记住当前整理设置'}
    </button>
    <p id="quick-settings-status" role="status" className={failed ? 'error' : ''}>{status}</p>
    {failed && <button id="quick-reload" disabled={busy || loading} onClick={actions.load}>重新读取设置</button>}
    <Corrections disabled={busy || loading} pending={pending} correct={actions.correct} />
  </>;
}

export function mountQuickSettings(host, workspace) {
  const root = createRoot(host);
  let draft = {destination:'', all_batches:false};
  let revision, dirty = false, loading = false, failed = false, pending = '', status = '';
  function refresh() {
    flushSync(() => root.render(<QuickSettings {...{draft, loading, pending, status, failed, actions}}
      busy={!!pending || workspace.busy()} />));
  }
  function edit(changes) {
    dirty = true;
    draft = {...draft, ...changes};
    if (!loading && !failed) status = '当前设置尚未保存。';
    refresh();
  }
  async function load() {
    if (loading || pending) return;
    loading = true;
    status = '正在读取整理设置…';
    refresh();
    try {
      const result = await workspace.read();
      revision = result.revision;
      // 目录和分批范围是一组选择。用户已开始修改时，迟到的读取只能补版本号。
      if (!dirty) draft = {destination:result.destination, all_batches:result.all_batches};
      status = dirty ? '已保留当前输入，请核对目标和分批范围后保存。'
        : draft.destination ? '已读取当前扫描来源的常用设置。' : '设置按扫描来源保存，换来源时分别记住。';
      failed = false;
    } catch (err) {
      failed = true;
      status = '设置未读取：' + errorMessage(err);
    } finally {
      loading = false;
      refresh();
    }
  }
  async function run(action, changes) {
    if (pending || workspace.busy() || (loading && action !== 'choose')) return;
    pending = action;
    workspace.lock(true);
    try {
      if (action === 'choose') {
        const result = await workspace.choose();
        if (result.destination) edit({destination:result.destination});
        return;
      }
      if (!revision) throw Error('请先重新读取设置，再保存。');
      const result = await workspace.write({...changes, action, revision});
      revision = result.revision;
      failed = false;
      if (action === 'preferences') {
        dirty = false;
        draft = {destination:result.destination, all_batches:result.all_batches};
        status = '已记住当前来源的整理设置，每次执行仍会重新校验目标。';
      } else {
        workspace.corrected();
        status = '分类修正已保存，原件未修改。请重新生成整理预览。';
      }
    } catch (err) {
      failed = true;
      status = errorMessage(err);
    } finally {
      pending = '';
      workspace.lock(false);
      refresh();
    }
  }
  const actions = {
    edit, load, preview:workspace.preview,
    choose:() => run('choose'),
    save:values => run('preferences', {...values, destination:values.destination.trim()}),
    correct(field, value) {
      const ids = workspace.correctionIds();
      if (ids) return run('correct', {ids, field, value});
    },
  };
  return {load, refresh};
}
