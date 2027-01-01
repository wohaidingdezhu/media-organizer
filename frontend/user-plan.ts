import type {PlanPreview, UserSnapshot} from './ui-types';

export type Selection = Map<string, UserSnapshot['items'][number]>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

type Unit = UserSnapshot['items'][number];

export function sameUserFiles(previous: Unit, current: Unit): boolean {
  return previous.id === current.id && previous.files.length === current.files.length &&
    previous.files.every((file, index) => text(file.id) &&
      file.id === current.files[index]?.id && file.path === current.files[index].path);
}

// 保留勾选顺序，按本次回执更新归属。只为勾选项建立索引，不为整库复制一份映射。
export function reconcileSelection(snapshot: UserSnapshot, selection: Selection, expectedOwner?: string): Selection {
  if (!snapshot || !text(snapshot.revision) || !Array.isArray(snapshot.items) || !Array.isArray(snapshot.users))
    throw Error('分类清单不完整。');
  const users = new Map(snapshot.users.map(user => [user.id, user.name]));
  if (users.size !== snapshot.users.length || snapshot.users.some(user => !text(user.id) || !text(user.name)))
    throw Error('用户名清单不完整。');
  const next = new Map(selection);
  const seen = new Set<string>();
  for (const item of snapshot.items) {
    if (!text(item.id) || typeof item.title !== 'string' || !text(item.username) ||
        !Array.isArray(item.files) || !item.files.length || item.files.some(file => !file || !text(file.path)) ||
        (item.user_id !== '' && item.user_id !== 'mixed' && (!users.has(item.user_id) || users.get(item.user_id) !== item.username)))
      throw Error('分类清单不完整。');
    const previous = selection.get(item.id);
    if (!previous) continue;
    if (seen.has(item.id) || (expectedOwner !== undefined && item.user_id !== expectedOwner) ||
        !sameUserFiles(previous, item))
      throw Error('归属或电影分段与勾选清单不一致。');
    seen.add(item.id);
    next.set(item.id, item);
  }
  if (seen.size !== selection.size) throw Error('分类清单缺少勾选项。');
  return next;
}

// 服务端按勾选顺序展开电影版本和分段。预览和保存都要逐项对应，不接受同数量的其他文件。
export function matchesPlan(value: unknown, selection: Selection,
                            preview?: PlanPreview['result']): value is PlanPreview['result'] {
  if (!record(value) || value.saved !== Boolean(preview) || !text(value.revision) || !text(value.targets_digest) ||
      !Array.isArray(value.items) || !Array.isArray(value.ids) || !selection.size) return false;
  if (preview && (value.revision !== preview.revision || value.targets_digest !== preview.targets_digest)) return false;

  let index = 0;
  let changed = 0;
  let conflicts = 0;
  const seen = new Set<string>();
  for (const {files} of selection.values()) {
    if (!files.length) return false;
    for (const file of files) {
      const row: unknown = value.items[index];
      if (!text(file.id) || seen.has(file.id) || value.ids[index] !== file.id ||
          !record(row) || row.id !== file.id || row.path !== file.path ||
          !text(row.before) || !text(row.after) || row.changed !== (row.before !== row.after) ||
          (row.date_source !== undefined && typeof row.date_source !== 'string') ||
          (row.name_conflict !== undefined && typeof row.name_conflict !== 'boolean') ||
          (row.name_conflict && !text(row.proposed_before_suffix))) return false;
      if (preview && (preview.items[index]?.before !== row.before || preview.items[index]?.after !== row.after)) return false;
      seen.add(file.id);
      if (row.changed) changed++;
      if (row.name_conflict) conflicts++;
      index++;
    }
  }
  return value.ids.length === index && value.items.length === index &&
    value.changed_count === changed && value.name_conflict_count === conflicts;
}
