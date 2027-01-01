// 2027-01-01 明确删除记录（Tombstones）：
// 只有用户主动点击「删除」时才记录一条删除标记；多设备同步合并时，本机缺失某条记录但没有删除标记，
// 一律按「本机尚未拉取 / 旧缓存」处理，绝不误判为「用户删除了」而抹掉云端数据。

export type TombstoneKind = 'food' | 'photoTheme' | 'photoSpot' | 'item';

const STORAGE_KEY = 'tr.tombstones.v1';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 天自动过期

type StoreShape = Record<string, Partial<Record<TombstoneKind, Record<string, number>>>>;

let memStore: StoreShape = {};

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

function load(): StoreShape {
  if (!hasLocalStorage()) return memStore;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoreShape) : {};
  } catch {
    return {};
  }
}

function save(data: StoreShape): void {
  const cutoff = Date.now() - MAX_AGE_MS;
  const cleaned: StoreShape = {};
  for (const [tripId, kinds] of Object.entries(data)) {
    if (!kinds || typeof kinds !== 'object') continue;
    const nextKinds: Partial<Record<TombstoneKind, Record<string, number>>> = {};
    for (const [kind, map] of Object.entries(kinds) as [TombstoneKind, Record<string, number> | undefined][]) {
      if (!map || typeof map !== 'object') continue;
      const nextMap: Record<string, number> = {};
      for (const [id, ts] of Object.entries(map)) {
        if (typeof ts === 'number' && ts >= cutoff) nextMap[id] = ts;
      }
      if (Object.keys(nextMap).length > 0) nextKinds[kind] = nextMap;
    }
    if (Object.keys(nextKinds).length > 0) cleaned[tripId] = nextKinds;
  }
  memStore = cleaned;
  if (!hasLocalStorage()) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    /* 隐私模式或空间不足时退回内存 */
  }
}

/** 记录用户主动删除的实体 ID */
export function recordDeletion(tripId: string | undefined, kind: TombstoneKind, id: string): void {
  if (!tripId || !id) return;
  const data = load();
  if (!data[tripId]) data[tripId] = {};
  if (!data[tripId]![kind]) data[tripId]![kind] = {};
  data[tripId]![kind]![id] = Date.now();
  save(data);
}

/** 批量记录用户主动删除的实体 ID */
export function recordDeletions(tripId: string | undefined, kind: TombstoneKind, ids: string[]): void {
  if (!tripId || !ids.length) return;
  const data = load();
  if (!data[tripId]) data[tripId] = {};
  if (!data[tripId]![kind]) data[tripId]![kind] = {};
  const ts = Date.now();
  for (const id of ids) {
    if (id) data[tripId]![kind]![id] = ts;
  }
  save(data);
}

/** 恢复或重新添加时清除删除标记 */
export function clearDeletion(tripId: string | undefined, kind: TombstoneKind, id: string): void {
  if (!tripId || !id) return;
  const data = load();
  const map = data[tripId]?.[kind];
  if (!map || !(id in map)) return;
  delete map[id];
  save(data);
}

/** 获取某旅程某类型在本机明确删除过的 ID 集合 */
export function getDeletedSet(tripId: string, kind: TombstoneKind): Set<string> {
  const data = load();
  const map = data[tripId]?.[kind];
  if (!map) return new Set();
  const cutoff = Date.now() - MAX_AGE_MS;
  const out = new Set<string>();
  for (const [id, ts] of Object.entries(map)) {
    if (typeof ts === 'number' && ts >= cutoff) out.add(id);
  }
  return out;
}

/** 测试或清理用 */
export function resetTombstones(): void {
  memStore = {};
  if (hasLocalStorage()) {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}
