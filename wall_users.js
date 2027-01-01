// 照片墙、文件列表和影片海报墙共用归属逻辑。React 负责工具栏，页面提供勾选来源。
/** @typedef {import('./frontend/ui-types').UserSnapshot} UserSnapshot */
/** @typedef {import('./frontend/user-plan').Selection} WallSelection */
/**
 * @param {{host: HTMLElement, selectedPaths?: () => string[], selectedCount?: () => number,
 *          changed: (reset?: boolean) => void, locked?: () => boolean}} options
 */
function createWallUsers({host, selectedPaths, selectedCount, changed, locked = () => false}) {
  /** @type {Pick<typeof import('./frontend/user-plan'), 'reconcileSelection' | 'sameUserFiles'>} */
  const {reconcileSelection, sameUserFiles} = globalThis.wallUserPlan;
  let data = /** @type {UserSnapshot | null} */ (null);
  let byPath = /** @type {WallSelection} */ (new Map());
  const chosen = /** @type {WallSelection} */ (new Map());
  let phase = '', message = '', filter = '', assign = '', needsRefresh = false;

  function selection() {
    // 海报墙勾选的是整部电影，无需在每次渲染时展开全部版本、分段再去重。
    if (!selectedPaths) return {units: chosen, missing: false};
    const paths = selectedPaths();
    const units = /** @type {WallSelection} */ (new Map());
    let missing = selectedCount ? paths.length !== selectedCount() : false;
    for (const path of paths) {
      const unit = byPath.get(path);
      if (unit) units.set(unit.id, unit);
      else missing = true;
    }
    return {units, missing};
  }

  /** @param {ReturnType<typeof selection>} current */
  function canSave({units, missing}) {
    return !!data && !phase && !needsRefresh && !locked() &&
      (assign === 'unassigned' || data.users.some(user => user.id === assign)) &&
      !missing && units.size > 0 && units.size <= 200;
  }

  const render = globalThis.mountWallUserControls(host, {
    filter(value) {
      if (phase) return;
      filter = value;
      update();
      changed(true);
    },
    assign(value) {
      if (phase || locked()) return;
      assign = value;
      update();
    },
    save, refresh: load,
    clear() {
      if (phase || locked()) return;
      chosen.clear();
      update();
      changed();
    },
  });

  function update() {
    const current = selection();
    const count = current.units.size;
    let fileCount = 0;
    for (const unit of current.units.values()) fileCount += unit.files.length;
    let feedback = message;
    if (data && !phase && !needsRefresh) {
      if (current.missing) feedback = '部分勾选项已失效，请刷新并重新核对，未提交任何归属。';
      else if (count > 200) feedback = '每次最多 200 项，请减少勾选。';
    }
    render({ready: !!data, busy: !!phase, phase, message: feedback, filter, assign,
      locked: locked(), canSave: canSave(current), count, fileCount, users: data?.users || [], films: !selectedPaths});
  }

  /** @param {{action: string, ids: string[], user_id: string, revision: string}} [payload] */
  async function api(payload) {
    const response = await fetch('api/users', payload ? {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload),
    } : {});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '用户分类读取失败');
    return result;
  }

  /**
   * @param {UserSnapshot} result
   * @param {WallSelection} [submitted]
   * @param {string} [expectedOwner]
   */
  function accept(result, submitted = new Map(), expectedOwner) {
    // 先核对整批回执，再替换索引。网络中断或回执不完整时，保留上一次可核对的清单。
    reconcileSelection(result, submitted, expectedOwner);
    const paths = /** @type {WallSelection} */ (new Map());
    const retained = /** @type {WallSelection} */ (new Map());
    for (const unit of result.items) {
      for (const file of unit.files) {
        if (paths.has(file.path)) throw Error('分类清单含重复路径。');
        paths.set(file.path, unit);
      }
      const previous = chosen.get(unit.id);
      if (previous && sameUserFiles(previous, unit)) retained.set(unit.id, unit);
    }
    const removed = chosen.size - retained.size;
    // 文件列表的勾选还供复制等操作使用。分组变化时只重置归属目标，不清空文件勾选。
    let changedGroup = false;
    if (data && selectedPaths && expectedOwner === undefined) {
      const current = selection();
      changedGroup = current.missing;
      for (const before of current.units.values()) {
        const after = paths.get(before.files[0].path);
        if (!after || !sameUserFiles(before, after)) {
          changedGroup = true;
          break;
        }
      }
    }
    for (const id of chosen.keys()) {
      const unit = retained.get(id);
      if (unit) chosen.set(id, unit);
      else chosen.delete(id);
    }
    data = result;
    byPath = paths;
    needsRefresh = false;
    const exists = id => result.users.some(user => user.id === id);
    if (!['', 'unassigned', 'mixed'].includes(filter) && !exists(filter)) filter = '';
    if (removed || changedGroup || !exists(assign)) assign = '';
    return {removed, changedGroup};
  }

  async function save() {
    const current = selection();
    if (!data || !canSave(current)) return;
    const owner = assign === 'unassigned' ? '' : assign;
    const payload = {action: 'assign', ids: [...current.units.keys()], user_id: owner, revision: data.revision};
    phase = 'save';
    message = '正在保存勾选项归属，请稍候…';
    update();
    changed();
    try {
      const result = await api(payload);
      accept(result, current.units, owner);
      message = (owner ? '已保存 ' : '已解除 ') + payload.ids.length + ' 项归属。旧整理计划需要重新预览。';
    } catch (error) {
      needsRefresh = true;
      message = '归属保存未确认，请刷新用户名后核对。' + (error instanceof Error ? error.message : String(error));
    } finally {
      phase = '';
      update();
      changed();
    }
  }

  async function load() {
    if (phase) return;
    phase = 'load';
    message = '正在读取用户名，请稍候…';
    update();
    try {
      const {removed, changedGroup} = accept(await api());
      message = changedGroup ? '勾选项的分组已变化，请核对文件并重新选择归属用户名。' :
        removed ? removed + ' 部影片的分组已变化，已取消对应勾选，请重新核对。' :
        '用户名已刷新。电影全部版本和分段一起归类。';
    } catch (error) {
      needsRefresh = true;
      message = '用户名刷新失败，请重试。' + (error instanceof Error ? error.message : String(error));
    } finally {
      phase = '';
      update();
      changed();
    }
  }

  function selectable(paths) {
    const unit = byPath.get(paths[0]);
    return !!unit && !phase && !locked() && paths.every(path => byPath.get(path) === unit);
  }

  update();
  return {
    load, update, busy: () => !!phase,
    reset() { filter = ''; update(); },
    label: paths => data ? (byPath.get(paths[0])?.username || '归属未提供') : '用户名未加载',
    matches: paths => !filter || byPath.get(paths[0])?.user_id === (filter === 'unassigned' ? '' : filter),
    checked: paths => chosen.has(byPath.get(paths[0])?.id || ''),
    toggle(paths, value) {
      const unit = byPath.get(paths[0]);
      if (!unit || !selectable(paths)) return;
      if (value) chosen.set(unit.id, unit);
      else chosen.delete(unit.id);
      update();
      changed();
    },
    selectable,
  };
}
if (typeof module !== 'undefined' && module.exports) module.exports = {createWallUsers};
