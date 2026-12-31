import {matchesPlan, reconcileSelection} from './user-plan';
import {errorMessage} from './error-message';
import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';

const pageSize = 50;
const actionLimit = 200;

async function request(route = 'api/users', payload, signal = undefined) {
  const options = payload ? {signal, method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)} : {};
  const response = await fetch(route, options);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || '请求失败');
  return result;
}

function StatusError({id, message}) {
  return <p className="error" id={id} role="alert" hidden={!message}>{message}</p>;
}

function Dialog({id, title, error, active, locked, onClose, children}) {
  const dialog = useRef(/** @type {HTMLDialogElement | null} */ (null));
  useLayoutEffect(() => {
    if (!dialog.current) return;
    if (active && !dialog.current.open) dialog.current.showModal();
    else if (!active && dialog.current.open) dialog.current.close();
  }, [active]);
  return <dialog ref={dialog} id={id} aria-labelledby={id + '-title'}
    onCancel={event => { event.preventDefault(); if (!locked) onClose(); }}>
    <h2 id={id + '-title'}>{title}</h2>
    <StatusError id={id.replace(/-dialog$/, '') + '-error'} message={error} />
    {children}
  </dialog>;
}

function UserOptions({users, filter = false}) {
  return <>
    <option value="" disabled={!filter}>{filter ? '全部用户名' : '请选择归属用户名'}</option>
    <option value="unassigned">{filter ? '未分配' : '未分配（解除归属）'}</option>
    {filter && <option value="mixed">归属不一致</option>}
    {users.map(user => <option value={user.id} key={user.id}>{user.name}</option>)}
  </>;
}

function MediaCard({item, checked, busy, locked, access, select, notify, reportError}) {
  const [opening, setOpening] = useState(/** @type {string | null} */ (null));
  const [failedArt, setFailedArt] = useState('');
  const art = /^(previews|covers)\/[A-Za-z0-9_-]+\.png$/.test(item.preview) && failedArt !== item.preview ? item.preview : '';
  async function open(file, action) {
    if (locked || opening) return;
    setOpening(file.id);
    try {
      const result = await request('api/media/action', {id: file.id, action});
      notify(result.message);
    } catch (error) {
      reportError(errorMessage(error));
    } finally {
      setOpening(null);
    }
  }
  return <article className="card">
    {art ? <img src={art} alt={item.title} loading="lazy" onError={() => setFailedArt(art)} /> :
      <div className="placeholder">预览未提供</div>}
    <label><input type="checkbox" aria-label={'选择 ' + item.title} checked={checked} disabled={busy}
      onChange={event => select(item.id, event.target.checked)} /><span>{item.title}</span></label>
    <span className="badge">{item.username}</span>
    <p className="muted">{item.kind} · {item.files.length} 个媒体文件</p>
    <details>
      <summary>查看原位置与打开文件</summary>
      {item.files.map(file => <React.Fragment key={file.path}>
        <p className="path">{file.path}</p>
        {file.id && access?.available && access.ids_by_path?.[file.path] === file.id &&
          <div className="controls">
            <button type="button" disabled={locked || opening !== null} onClick={() => open(file, 'open')}>
              {item.kind === '照片' ? '打开原图' : '播放影片'}
            </button>
            <button type="button" disabled={locked || opening !== null} onClick={() => open(file, 'reveal')}>定位文件</button>
          </div>}
      </React.Fragment>)}
    </details>
  </article>;
}

function UserWorkspace() {
  const [data, setData] = useState(/** @type {import('./ui-types').UserSnapshot | null} */ (null));
  const [busy, setBusy] = useState(false);
  const [operating, setOperating] = useState(true);
  const [access, setAccess] = useState(/** @type {import('./ui-types').MediaAccess | null} */ (null));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('正在读取用户分类…');
  const [planLink, setPlanLink] = useState('');
  const [dialog, setDialog] = useState(/** @type {import('./ui-types').UserDialog | null} */ (null));
  const [dialogError, setDialogError] = useState('');
  const [name, setName] = useState('');
  const [preview, setPreview] = useState(/** @type {import('./ui-types').PlanPreview | null} */ (null));
  // 只保留勾选项引用，翻页或筛选后无需重新遍历整个资料库。
  const [selected, setSelected] = useState(/** @type {import('./user-plan').Selection} */ (new Map()));
  const [assigning, setAssigning] = useState(false);
  const [owner, setOwner] = useState('');
  const [assign, setAssign] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(0);
  const [photoLayout, setPhotoLayout] = useState('month');
  const [namePolicy, setNamePolicy] = useState('suggest');
  const inFlight = useRef(false);
  const [reader, setReader] = useState(/** @type {AbortController | null} */ (null));

  const users = data?.users || [];
  const foundUsers = useMemo(() => {
    const search = userQuery.trim().toLocaleLowerCase();
    return search ? users.filter(user => user.name.toLocaleLowerCase().includes(search)) : users;
  }, [users, userQuery]);
  const items = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    if (!data || (!kind && !owner && !search)) return data?.items || [];
    const matches = value => value.toLocaleLowerCase().includes(search);
    return data.items.filter(item =>
      (!kind || item.kind === kind) && (!owner || item.user_id === (owner === 'unassigned' ? '' : owner)) &&
      (!search || matches(item.title) || matches(item.username) || item.files.some(file => matches(file.path))));
  }, [data, kind, owner, query]);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, pages - 1);
  const visible = items.slice(current * pageSize, (current + 1) * pageSize);
  const locked = busy || operating || !data;
  const {selectedFiles, needsOwner} = useMemo(() => {
    let selectedFiles = 0, needsOwner = 0;
    for (const item of selected.values()) {
      selectedFiles += item.files.length;
      if (!item.user_id || item.user_id === 'mixed') needsOwner++;
    }
    return {selectedFiles, needsOwner};
  }, [selected]);
  const canUseSelection = !locked && selected.size > 0 && selected.size <= actionLimit;
  const canPreview = canUseSelection && selectedFiles <= actionLimit && !needsOwner;

  /**
   * @param {import('./ui-types').UserSnapshot} result
   * @param {import('./user-plan').Selection} [selection]
   * @param {string} [expectedOwner]
   */
  function accept(result, selection = selected, expectedOwner = undefined) {
    const next = reconcileSelection(result, selection, expectedOwner);
    const ids = new Set(result.users.map(user => user.id));
    setData(result);
    setSelected(next);
    if (owner && !['unassigned', 'mixed'].includes(owner) && !ids.has(owner)) setOwner('');
    if (assign && assign !== 'unassigned' && !ids.has(assign)) setAssign('');
  }

  function notify(message) {
    setNotice(message);
    setPlanLink('');
  }

  async function run(task, onError = setError, readingPlan = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    const controller = readingPlan ? new AbortController() : null;
    setReader(controller);
    setBusy(true);
    onError('');
    try {
      await task(controller?.signal);
    } catch (failure) {
      if (!controller?.signal.aborted) onError(errorMessage(failure));
    } finally {
      // 停止等待后可能已开始下一次请求，旧请求不能解锁新的操作。
      if (!controller?.signal.aborted) {
        inFlight.current = false;
        setReader(null);
        setBusy(false);
      }
    }
  }

  function stopPreview() {
    if (!reader || reader.signal.aborted) return;
    reader.abort();
    inFlight.current = false;
    setReader(null);
    setBusy(false);
    notify('已停止等待，未保存分类计划。勾选已保留。');
  }

  function refresh() {
    setPreview(null);
    return run(async () => {
      const [result, operations, media] = await Promise.all([request(), request('api/operations'), request('api/media')]);
      const active = operations.jobs.some(job => ['running', 'external_running'].includes(job.status)) || Boolean(operations.warnings.length);
      // 版本覆盖用户名、归属和分段清单。分组可能变化，不能将旧勾选套用到新的整部电影。
      const changed = selected.size > 0 && (!result.revision || data?.revision !== result.revision);
      accept(result, changed ? new Map() : selected);
      if (changed && assign === 'unassigned') setAssign('');
      setOperating(active);
      setAccess(media);
      const message = active ? '当前文件操作未完成或记录需核对，暂缓修改用户分类。' : '已读取最新用户名与归属。';
      notify(message + (changed ? '分类或媒体清单已变化，请重新勾选。' : ''));
    }, message => {
      if (message) {
        setOperating(true);
        notify('');
      }
      setError(message);
    });
  }
  useEffect(() => { refresh(); }, []);

  /**
   * @param {import('./ui-types').UserDialog['type']} type
   * @param {import('./ui-types').UserDialog['user']} [user]
   */
  function startDialog(type, user) {
    setDialogError('');
    setName(user?.name || '');
    setDialog({type, user});
  }

  function closeDialog() {
    setDialog(null);
    setDialogError('');
    setPreview(null);
  }

  function change(payload, close = false) {
    if (locked) return;
    const batch = payload.action === 'assign';
    return run(async () => {
      setAssigning(batch);
      notify(batch ? '正在保存 ' + selected.size + ' 项归属…' : '');
      try {
        const result = await request('api/users', {...payload, revision: data.revision});
        accept(result, selected, batch ? payload.user_id : undefined);
        if (batch && !payload.user_id) setAssign('');
        notify(batch ? '已' + (payload.user_id ? '保存' : '解除') + ' ' + selected.size + ' 项归属。' : '用户分类已保存。');
        if (close) closeDialog();
      } finally {
        setAssigning(false);
      }
    }, message => {
      if (close) return setDialogError(message && message + ' 请取消后刷新分类。');
      if (message) {
        setOperating(true);
        notify('');
      }
      setError(message && '归属保存未确认，请刷新分类后核对。' + message);
    });
  }

  function previewPlan() {
    if (!canPreview) return;
    return run(async signal => {
      notify('正在核对 ' + selectedFiles + ' 个文件的分类位置…');
      const params = {ids: [...selected.keys()], revision: data.revision, photo_layout: photoLayout, resolve_names: namePolicy !== 'reject'};
      const result = await request('api/users', {action: 'plan-preview', ...params}, signal);
      if (signal.aborted) return;
      if (!matchesPlan(result, selected)) throw Error('分类预览与勾选清单不一致，未保存。请重新预览。');
      setPreview({result, params});
      notify('');
      startDialog('plan');
    }, message => {
      if (message) notify('');
      setError(message);
    }, true);
  }

  function applyPlan() {
    if (locked || !preview || preview.invalid) return;
    return run(async () => {
      const {result, params} = preview;
      try {
        const saved = await request('api/users', {...params, action: 'plan-apply', plan_revision: result.revision, targets_digest: result.targets_digest});
        if (!matchesPlan(saved, selected, result)) throw Error('保存结果未确认，请先核对整理计划。');
        closeDialog();
        setNotice('分类计划已保存。请在整理页核对、纳入计划，再预览确认复制。');
        setPlanLink('organize.html#user-plan=' + saved.ids.join(','));
      } catch (failure) {
        setPreview({...preview, invalid: true});
        throw failure;
      }
    }, message => setDialogError(message && message + '；请取消后刷新分类并重新预览。'));
  }

  return <>
    <main>
      <header>
        <nav><a href="photos.html">照片墙</a><a href="library.html">影片海报墙</a><a href="organize.html">文件管理与整理</a></nav>
        <h1>按用户名整理照片和电影</h1><p>先创建用户名，再分配照片或整部电影，最后预览按用户生成的分类目录。</p>
      </header>
      <StatusError id="user-error" message={error} />
      <p id="user-notice" role="status">{notice} {planLink && <a className="button" href={planLink}>打开本批整理计划</a>}</p>
      <section>
        <h2>用户名管理</h2>
        <p className="muted">每张照片或整部电影有一个归属。电影的版本和分段一起分配。改名保留归属，删除用户名会解除关联。</p>
        <div className="controls">
          <input id="user-search" type="search" aria-label="搜索用户名" placeholder="搜索用户名…"
            value={userQuery} onChange={event => setUserQuery(event.target.value)} />
          <button id="user-create" type="button" disabled={locked} onClick={() => startDialog('edit')}>新增用户名</button>
          <button id="user-refresh" type="button" disabled={busy} onClick={refresh}>刷新分类</button>
        </div>
        <div id="user-list" className="users">
          {foundUsers.map(user => <div key={user.id} className="user">
            <strong>{user.name}</strong><p className="muted">本次 {user.media_count} 项 · 历次归属 {user.file_count} 个媒体文件</p>
            <button type="button" onClick={() => {setOwner(user.id); setPage(0);}}>查看媒体</button>
            <button type="button" disabled={locked} onClick={() => startDialog('edit', user)}>改名</button>
            <button type="button" className="danger" disabled={locked} onClick={() => startDialog('delete', user)}>删除</button>
          </div>)}
          {data && !foundUsers.length && <p className="muted">没有匹配的用户名，可以新增。</p>}
        </div>
      </section>
      <section>
        <h2>照片与电影</h2>
        <div className="controls">
          <input id="media-search" type="search" aria-label="搜索照片和电影" placeholder="搜索名称、用户名或原路径…"
            value={query} onChange={event => {setQuery(event.target.value); setPage(0);}} />
          <select id="user-filter" aria-label="按用户名筛选" value={owner} onChange={event => {setOwner(event.target.value); setPage(0);}}>
            <UserOptions users={users} filter />
          </select>
          <select id="media-kind" aria-label="按媒体类型筛选" value={kind} onChange={event => {setKind(event.target.value); setPage(0);}}>
            <option value="">照片和电影</option><option>照片</option><option>电影</option>
          </select>
          <button id="user-reset" type="button" onClick={() => {setQuery(''); setOwner(''); setKind(''); setPage(0);}}>重置筛选</button>
        </div>
        <div className="controls">
          <button id="user-select-page" type="button" disabled={busy || !visible.length}
            onClick={() => setSelected(previous => {
              const next = new Map(previous);
              for (const item of visible) next.set(item.id, item);
              return next;
            })}>全选当前页</button>
          <button id="user-clear" type="button" disabled={busy || !selected.size} onClick={() => setSelected(new Map())}>清空勾选</button>
          <span id="user-selected" role="status">已勾选 {selected.size} 项 · {selectedFiles} 个文件（跨页保留）
            {selected.size > actionLimit ? ' · 每次最多处理 200 项' : selectedFiles > actionLimit &&
              ' · 可保存归属。电影分段单独计数，预览分类计划前请减少到 200 个文件以内。'}
            {needsOwner > 0 && ' · ' + needsOwner + ' 项未分配或归属不一致，请先保存归属再预览。'}
          </span>
        </div>
        <div className="controls">
          <select id="assign-user" aria-label="选择归属用户名" disabled={busy} value={assign} onChange={event => setAssign(event.target.value)}>
            <UserOptions users={users} />
          </select>
          <button id="user-assign" type="button" className="primary" disabled={!canUseSelection || !assign}
            onClick={() => assign && change({action: 'assign', user_id: assign === 'unassigned' ? '' : assign, ids: [...selected.keys()]})}>
            {assigning ? '正在保存 ' + selected.size + ' 项…' : assign === 'unassigned' ? '解除勾选项归属' : '保存勾选项归属'}
          </button>
          {operating && data && <>
            <span className="muted">{busy ? '正在刷新分类…' : error || notice}</span>
            <button type="button" id="user-assign-refresh" disabled={busy} onClick={refresh}>刷新分类并核对</button>
          </>}
        </div>
        <div className="controls">
          <label htmlFor="photo-layout">照片目录</label>
          <select id="photo-layout" disabled={busy} value={photoLayout} onChange={event => setPhotoLayout(event.target.value)}>
            <option value="month">按年 / 月</option><option value="year">按年份</option><option value="flat">同一照片目录</option>
          </select>
          <label htmlFor="photo-names">同名照片</label>
          <select id="photo-names" disabled={busy} value={namePolicy} onChange={event => setNamePolicy(event.target.value)}>
            <option value="suggest">预览区分后缀建议</option><option value="reject">遇到重名停止</option>
          </select>
          <button id="user-plan" type="button" disabled={!canPreview} onClick={previewPlan}>
            {reader ? '正在核对 ' + selectedFiles + ' 个文件…' : '预览按用户名分类'}
          </button>
          {reader && <button type="button" id="user-plan-stop" onClick={stopPreview}>停止等待</button>}
        </div>
        <p className="muted">照片缺少日期时归入“日期未知”。同名后缀用于复制计划，电影保留原文件名。归属跨扫描保留，分类计划仅属于本次扫描。</p>
        <div id="user-media" className="wall">
          {visible.map(item => <MediaCard key={item.id} item={item} checked={selected.has(item.id)} busy={busy} locked={locked}
            access={access} notify={notify} reportError={setError} select={(id, checked) => setSelected(previous => {
              const next = new Map(previous);
              if (checked) next.set(id, item);
              else next.delete(id);
              return next;
            })} />)}
          {data && !items.length && <p>没有符合条件的照片或电影。</p>}
        </div>
        <div className="pager">
          <button id="user-previous" type="button" disabled={busy || !current} onClick={() => setPage(current - 1)}>上一页</button>
          <span id="user-page">{items.length} 项 · 第 {current + 1}/{pages} 页</span>
          <button id="user-next" type="button" disabled={busy || current >= pages - 1} onClick={() => setPage(current + 1)}>下一页</button>
        </div>
      </section>
    </main>
    <Dialog id="user-editor" title={dialog?.user ? '修改用户名' : '新增用户名'} error={dialog?.type === 'edit' ? dialogError : ''}
      active={dialog?.type === 'edit'} locked={busy} onClose={closeDialog}>
      <form id="user-form" onSubmit={event => {
        event.preventDefault();
        change({action: dialog?.user ? 'rename' : 'create', user_id: dialog?.user?.id, name}, true);
      }}>
        <label htmlFor="user-name">用户名</label>
        <input id="user-name" maxLength={60} required autoComplete="off" value={name}
          disabled={busy} onChange={event => setName(event.target.value)} />
        <p className="muted">1–60 字。名称须能用作 Mac 和 Windows 文件夹名称。大小写和 Unicode 等价名称视为重名。</p>
        <div className="actions">
          <button type="button" id="user-editor-cancel" disabled={busy} onClick={closeDialog}>取消</button>
          <button type="submit" id="user-editor-save" className="primary" disabled={locked}>保存用户名</button>
        </div>
      </form>
    </Dialog>
    <Dialog id="user-delete-dialog" title="删除用户名" error={dialog?.type === 'delete' ? dialogError : ''}
      active={dialog?.type === 'delete'} locked={busy} onClose={closeDialog}>
      <p>删除“{dialog?.user?.name}”？将解除历次记录中 {dialog?.user?.file_count} 个媒体文件的归属，原媒体和旧分类计划保持原样。</p>
      <div className="actions">
        <button type="button" id="user-delete-cancel" disabled={busy} onClick={closeDialog}>取消</button>
        <button type="button" id="user-delete-confirm" className="danger" disabled={locked || !dialog?.user}
          onClick={() => dialog?.type === 'delete' && dialog.user && change({action: 'delete', user_id: dialog.user.id}, true)}>确认删除用户名</button>
      </div>
    </Dialog>
    <Dialog id="user-plan-dialog" title="核对用户名分类计划" error={dialog?.type === 'plan' ? dialogError : ''}
      active={dialog?.type === 'plan'} locked={busy} onClose={closeDialog}>
      <p>这里保存分类计划，复制仍需在整理页确认。</p>
      {preview && <>
        <p id="user-plan-summary">{preview.result.items.length} 个媒体文件 · {preview.result.changed_count} 项位置变化 · {preview.result.name_conflict_count || 0} 项同名后缀建议</p>
        <ul id="user-plan-items" className="preview-list">{preview.result.items.map(item => <li key={item.path}>
          <div className="path">{item.path}</div><div className="path">{item.before} → {item.after}</div>
          {item.name_conflict && <p className="muted">同名目标：{item.proposed_before_suffix}。建议添加路径标识后缀。</p>}
          {item.date_source && <p className="muted">日期来源：{item.date_source}</p>}
        </li>)}</ul>
      </>}
      <div className="actions">
        <button type="button" id="user-plan-cancel" disabled={busy} onClick={closeDialog}>取消</button>
        <button type="button" id="user-plan-save" className="primary" disabled={locked || !preview || preview.invalid}
          onClick={applyPlan}>{busy && preview ? '正在保存…' : '确认保存分类计划'}</button>
      </div>
    </Dialog>
  </>;
}

export function mountUserWorkspace(container) {
  createRoot(container).render(<UserWorkspace />);
}
