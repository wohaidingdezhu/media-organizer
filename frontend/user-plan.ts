import type {PlanPreview, UserSnapshot} from './ui-types';

export type Selection = Map<string, UserSnapshot['items'][number]['files']>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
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
  for (const files of selection.values()) {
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
