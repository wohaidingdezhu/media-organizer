// 用于 React 状态和接口字段的静态检查。网络响应仍需由调用方校验。
export type BackupPreview = {
  name: string;
  token: string;
  reports: number;
  files: number;
  message: string;
};

export type DuplicateReport = {
  groups: Array<{
    number: number;
    sha256: string;
    items: Array<{kind: string; path: string; id: string}>;
  }>;
  counts: {groups: number; files: number; redundant_logical_bytes: number};
  warnings: string[];
};

export type StorageView = 'folders' | 'roots' | 'kinds' | 'photo_months' | 'largest';
type StorageRow = {name: string; bytes: number; id?: string; path?: string; count?: number; hardlink?: boolean};
export type StorageReport = Record<StorageView, StorageRow[]> & {
  logical_bytes: number;
  duplicate_logical_bytes: number;
  hardlink_references: number;
  largest_limit: number;
  warnings: string[];
};

type User = {id: string; name: string; media_count: number; file_count: number};
export type UserDialog = {type: 'edit' | 'delete' | 'plan'; user?: User};
export type MediaAccess = {available: boolean; ids_by_path?: Record<string, string>};
export type UserSnapshot = {
  revision: string;
  users: User[];
  items: Array<{
    id: string;
    title: string;
    kind: string;
    user_id: string;
    username: string;
    files: Array<{path: string; id?: string}>;
  }>;
};

export type PlanPreview = {
  params: {ids: string[]; revision: string; photo_layout: string; resolve_names: boolean};
  result: {
    revision: string;
    saved: boolean;
    ids: string[];
    targets_digest: string;
    changed_count: number;
    name_conflict_count: number;
    items: Array<{
      path: string;
      id: string;
      changed: boolean;
      before: string;
      after: string;
      name_conflict?: boolean;
      proposed_before_suffix?: string;
      date_source?: string;
    }>;
  };
  invalid?: boolean;
};
