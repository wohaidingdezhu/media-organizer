import React from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

export function UserOptions({users, filter = false}) {
  return <>
    <option value="" disabled={!filter}>{filter ? '全部用户名' : '请选择归属用户名'}</option>
    <option value="unassigned">{filter ? '未分配' : '未分配（解除归属）'}</option>
    {filter && <option value="mixed">归属不一致</option>}
    {users.map(user => <option value={user.id} key={user.id}>{user.name}</option>)}
  </>;
}

export function WallUserControls({state, actions}) {
  const action = state.assign === 'unassigned' ? '解除勾选项归属' : '保存勾选项归属';
  const scope = state.fileCount > state.count ? `${state.count} 项，含 ${state.fileCount} 个文件` : `${state.count} 项`;
  return <>
    <select aria-label="按用户名筛选" value={state.filter} disabled={!state.ready || state.busy}
      onChange={event=>actions.filter(event.target.value)}>
      <UserOptions users={state.users} filter />
    </select>
    <select aria-label="选择归属用户名" value={state.assign} disabled={!state.ready || state.busy || state.locked}
      onChange={event=>actions.assign(event.target.value)}>
      <UserOptions users={state.users} />
    </select>
    <button type="button" disabled={!state.canSave || !state.assign} onClick={actions.save}>
      {state.phase==='save'?'正在保存归属…':`${action}（${scope}）`}
    </button>
    <button type="button" disabled={state.busy} onClick={actions.refresh}>{state.phase==='load'?'正在读取用户名…':'刷新用户名'}</button>
    <span role="status" aria-live="polite">{state.message}</span>
    {state.films && <button type="button" disabled={state.busy || state.locked} onClick={actions.clear}>清空影片勾选</button>}
  </>;
}

export function mountWallUserControls(host, actions) {
  const root=createRoot(host);
  return state=>flushSync(()=>root.render(<WallUserControls state={state} actions={actions}/>));
}
