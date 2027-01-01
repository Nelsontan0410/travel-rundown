import { validFlightSettings } from '../domain/flightCountdown';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { db, type CloudBase } from './schema';
import { uuid } from './uuid';
import { adoptOrphanFood } from './food';
import type { TripTheme } from '../domain/types';
import type { ParseResult } from '../importer/parseMd';
import { importContent, type DiffOldItem } from '../importer/diff';
import { encryptBlob, decryptBlob } from '../lib/crypto';
import { addDays, daysBetween } from '../domain/format';
import { makeItemKey } from '../domain/itemKey';
import { plannedTotal } from '../domain/rules';
import { migrateItemV2 } from '../domain/migrate';
import type { Guide, Highlight } from '../domain/guide';
import type { FoodEntry } from '../domain/food';
import type { PhotoSpot, PhotoTheme } from '../domain/photoSpots';
import { isLinkDoc, LINK_MIME } from '../domain/bookings';
import { tripToMd } from '../importer/serialize';
import { photoBlobKey, sha256Hex, thumbKeyOf } from '../lib/photo';
import { recordDeletion } from '../cloud/tombstones';
import {
  DEFAULT_SETTINGS,
  DEFAULT_TRANSLATE,
  type BlobRecord,
  type Day,
  type Doc,
  type DocKind,
  type Expense,
  type ExpenseCategory,
  type Garment,
  type GarmentCategory,
  type Outfit,
  type PackCheck,
  type PackGroup,
  type PackItem,
  type Place,
  type Item,
  type ItemState,
  type ItemStatus,
  type Settings,
  type Trip,
  type TranslateLang,
} from '../domain/types';

const now = () => new Date().toISOString();

export async function getSettings(): Promise<Settings> {
  return (await db.settings.get('app')) ?? DEFAULT_SETTINGS;
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const cur = await getSettings();
  await db.settings.put({ ...cur, ...patch, id: 'app' });
}

export async function setLastTrip(tripId: string): Promise<void> {
  await updateSettings({ lastTripId: tripId });
}

/** 保存导入结果。targetTripId 有值时为重新导入：覆盖 Day 和 Item，按 Item.key 保留状态和证明绑定。 */
export async function saveImport(
  result: ParseResult,
  sourceMd: string,
  targetTripId?: string,
  /** 用户确认的「疑似改名」：旧 key → 新 key，状态和证明绑定随之迁移 */
  renames: Record<string, string> = {},
): Promise<string> {
  const ts = now();
  return db.transaction('rw', [db.trips, db.days, db.items, db.docs, db.itemStates, db.settings, db.expenses], async () => {
    const existing = targetTripId ? await db.trips.get(targetTripId) : undefined;
    const tripId = existing?.id ?? uuid();
    const trip: Trip = {
      id: tripId,
      title: result.trip.title,
      startDate: result.trip.startDate,
      endDate: result.trip.endDate,
      homeTz: result.trip.homeTz,
      destination: result.trip.destination,
      coverBlobKey: existing?.coverBlobKey,
      // 2026-10-22：没写总预算、本机也没有时，用各项预算合计（导入的行程每项都带预算时，账本直接有总预算）
      budget: result.trip.budget ?? existing?.budget ?? plannedTotal(result.days.flatMap((d) => d.items)),
      translate: existing?.translate ?? DEFAULT_TRANSLATE,
      // 修订 2026-10：人数以导入为准，没写就保留；主题和出发时刻是用户设置，重新导入不覆盖
      participants: result.trip.participants ?? existing?.participants,
      theme: existing?.theme,
      departTime: existing?.departTime,
      flightCountdown: existing?.flightCountdown,
      ...(existing?.photoCategories ? { photoCategories: existing.photoCategories } : {}),
      ...(existing?.cloud ? { cloud: existing.cloud } : {}),
      sourceMd,
      importedAt: ts,
      updatedAt: ts,
    };

    // 2026-10-18：重新导入时，同一项（key 相同或确认改名）沿用原来的 id、同一天沿用原来的 day id，
    // 这样同步时能认出「是同一项改了」而不是「删了一项又加了一项」
    const oldIdByKey = new Map<string, string>();
    const oldBudgetByKey = new Map<string, number>();
    const oldPhotosByKey = new Map<string, string[]>();
    const oldPhotoLayoutByKey = new Map<string, Item['photoLayout']>();
    const oldLinksByKey = new Map<string, Item['links']>();
    const oldPhotoThemeByKey = new Map<string, string>();
    const oldFoodEntryByKey = new Map<string, string>();
    const oldDayIdByIndex = new Map<number, string>();
    if (existing) {
      const oldDays = await db.days.where('tripId').equals(tripId).toArray();
      for (const d of oldDays) oldDayIdByIndex.set(d.index, d.id);
      await db.days.bulkDelete(oldDays.map((d) => d.id));
      const oldItems = await db.items.where('tripId').equals(tripId).toArray();
      for (const it of oldItems) {
        oldIdByKey.set(it.key, it.id);
        if (it.budget !== undefined) oldBudgetByKey.set(it.key, it.budget);
        if (it.photos?.length) oldPhotosByKey.set(it.key, it.photos);
        if (it.photoLayout) oldPhotoLayoutByKey.set(it.key, it.photoLayout);
        if (it.links?.length) oldLinksByKey.set(it.key, it.links);
        if (it.photoThemeId) oldPhotoThemeByKey.set(it.key, it.photoThemeId);
        if (it.foodEntryId) oldFoodEntryByKey.set(it.key, it.foodEntryId);
      }
      await db.items.bulkDelete(oldItems.map((i) => i.id));
    }
    const renamedFrom = new Map(Object.entries(renames).map(([o, n]) => [n, o]));
    const usedIds = new Set<string>();
    const idFor = (key: string) => {
      const old = oldIdByKey.get(key) ?? oldIdByKey.get(renamedFrom.get(key) ?? '');
      if (old && !usedIds.has(old)) {
        usedIds.add(old);
        return old;
      }
      return uuid();
    };

    const days: Day[] = [];
    const items: Item[] = [];
    for (const d of result.days) {
      const dayId = oldDayIdByIndex.get(d.index) ?? uuid();
      days.push({ id: dayId, tripId, index: d.index, date: d.date, tz: d.tz, city: d.city, title: d.title, note: d.note });
      for (const it of d.items) {
        // 2026-10-22：导入的行程没写这一项的预算时，沿用本机原来的（例如之前用 AI 补的分项预算），不会因重新导入而丢
        const keptBudget = it.budget ?? oldBudgetByKey.get(it.key) ?? oldBudgetByKey.get(renamedFrom.get(it.key) ?? '');
        const keptPhotos = oldPhotosByKey.get(it.key) ?? oldPhotosByKey.get(renamedFrom.get(it.key) ?? '');
        const keptLayout = oldPhotoLayoutByKey.get(it.key) ?? oldPhotoLayoutByKey.get(renamedFrom.get(it.key) ?? '');
        const keptLinks = oldLinksByKey.get(it.key) ?? oldLinksByKey.get(renamedFrom.get(it.key) ?? '');
        const keptTheme = oldPhotoThemeByKey.get(it.key) ?? oldPhotoThemeByKey.get(renamedFrom.get(it.key) ?? '');
        const keptFood = oldFoodEntryByKey.get(it.key) ?? oldFoodEntryByKey.get(renamedFrom.get(it.key) ?? '');
        items.push({
          ...it,
          ...(keptBudget !== undefined ? { budget: keptBudget } : {}),
          ...(keptPhotos?.length ? { photos: keptPhotos } : {}),
          ...(keptPhotos?.length && keptLayout ? { photoLayout: keptLayout } : {}),
          ...(keptLinks?.length ? { links: keptLinks } : {}),
          ...(keptTheme ? { photoThemeId: keptTheme } : {}),
          ...(keptFood ? { foodEntryId: keptFood } : {}),
          id: idFor(it.key),
          tripId,
          dayId,
        });
      }
    }
    await db.trips.put(trip);
    await db.days.bulkPut(days);
    await db.items.bulkPut(items);

    if (existing) {
      const keys = new Set(items.map((i) => i.key));
      for (const [oldKey, newKey] of Object.entries(renames)) {
        if (!keys.has(newKey) || oldKey === newKey) continue;
        const st = await db.itemStates.get([tripId, oldKey]);
        if (st) {
          await db.itemStates.delete([tripId, oldKey]);
          await db.itemStates.put({ ...st, itemKey: newKey, updatedAt: ts });
        }
      }
      // 账本明细跟着改名；匹配不上的只解除关联，金额保留
      const exps = await db.expenses.where('tripId').equals(tripId).toArray();
      for (const e of exps) {
        if (!e.itemKey) continue;
        const k = renames[e.itemKey] ?? e.itemKey;
        if (k !== e.itemKey || !keys.has(k)) await db.expenses.update(e.id, { itemKey: keys.has(k) ? k : undefined, updatedAt: ts });
      }
      // 匹配不上的证明回到「未关联」，不会被删除
      const docs = await db.docs.where('tripId').equals(tripId).toArray();
      for (const doc of docs) {
        const mapped = doc.itemKeys.map((k) => renames[k] ?? k);
        const kept = Array.from(new Set(mapped.filter((k) => keys.has(k))));
        // 审查修复 #2：比较实际的 key，不是只比数量（改名后数量不变，旧 key 会留下）
        if (JSON.stringify(kept) !== JSON.stringify(doc.itemKeys)) await db.docs.update(doc.id, { itemKeys: kept, updatedAt: ts });
      }
    }
    await updateSettings({ lastTripId: tripId });
    return tripId;
  });
}

/** 重新导入预览用：读出旧行程每一项，并标记是否带有用户数据 */
export async function loadDiffOld(tripId: string): Promise<DiffOldItem[]> {
  const [days, items, states, docs] = await Promise.all([
    db.days.where('tripId').equals(tripId).toArray(),
    db.items.where('tripId').equals(tripId).toArray(),
    db.itemStates.where('tripId').equals(tripId).toArray(),
    db.docs.where('tripId').equals(tripId).toArray(),
  ]);
  const dateOf = new Map(days.map((d) => [d.id, d.date]));
  const withState = new Set(states.filter((s) => s.status !== 'todo').map((s) => s.itemKey));
  const withDoc = new Set(docs.flatMap((d) => d.itemKeys));
  // 审查修复 #6：带上导入会覆盖的全部内容字段（和 flattenParsed 同一份），预览才不会漏报
  return items.map((i) => ({
    ...importContent(i),
    placeName: i.place?.name,
    date: dateOf.get(i.dayId) ?? '',
    hasUserData: withState.has(i.key) || withDoc.has(i.key) || !!i.photos?.length,
  }));
}

export async function setItemStatus(tripId: string, itemKey: string, status: ItemStatus): Promise<void> {
  const cur = await db.itemStates.get([tripId, itemKey]);
  await db.itemStates.put({ ...cur, tripId, itemKey, status, updatedAt: now() });
}

/** 必逛 / 必吃清单的勾选（存文字）；同旅程同名主题自动同步勾选，各自完成状态保持独立 */
export async function setItemChecked(tripId: string, itemKey: string, checked: string[]): Promise<void> {
  await db.transaction('rw', [db.items, db.itemStates], async () => {
    const ts = now();
    const cur = await db.itemStates.get([tripId, itemKey]);
    await db.itemStates.put({ status: 'todo', ...cur, tripId, itemKey, checked, updatedAt: ts });
    const all = await db.items.where('tripId').equals(tripId).toArray();
    const self = all.find((i) => i.key === itemKey);
    const normTitle = self?.title.trim();
    if (!normTitle) return;
    for (const other of all) {
      if (other.key === itemKey || other.title.trim() !== normTitle) continue;
      const prev = await db.itemStates.get([tripId, other.key]);
      await db.itemStates.put({ status: 'todo', ...prev, tripId, itemKey: other.key, checked, updatedAt: ts });
    }
  });
}

export async function addDoc(input: {
  tripId: string;
  blob: Blob;
  title: string;
  kind: DocKind;
  itemKeys: string[];
  /** 有值时用这个密码加密后再保存 */
  password?: string;
  hint?: string;
  /** 2026-10：这是自己保存的二维码 / 票码图片 */
  codeKind?: 'static';
  /** 2026-11-15：私人资料，只存在这台设备 */
  localOnly?: boolean;
}): Promise<string> {
  const id = uuid();
  const blobKey = `doc:${id}`;
  const ts = now();
  const sealed = input.password ? await encryptBlob(input.blob, input.password, input.hint) : null;
  const doc: Doc = {
    id,
    tripId: input.tripId,
    title: input.title,
    kind: input.kind,
    mime: input.blob.type || 'application/octet-stream',
    blobKey,
    itemKeys: input.itemKeys,
    ...(sealed ? { lock: sealed.lock } : {}),
    ...(input.codeKind ? { codeKind: input.codeKind } : {}),
    ...(input.localOnly ? { localOnly: true } : {}),
    addedAt: ts,
    updatedAt: ts,
  };
  await db.transaction('rw', db.docs, db.blobs, async () => {
    await db.blobs.put({ key: blobKey, blob: sealed ? sealed.blob : input.blob });
    await db.docs.put(doc);
  });
  requestPersist();
  return id;
}

/** 2026-10：只保存链接的资料（订单网页、动态票码）。本机没有文件，离线检查会标出来 */
export async function addLinkDoc(input: {
  tripId: string;
  title: string;
  kind: DocKind;
  url: string;
  itemKeys: string[];
  dynamic: boolean;
  app?: string;
  localOnly?: boolean;
}): Promise<string> {
  const id = uuid();
  const ts = now();
  const doc: Doc = {
    id,
    tripId: input.tripId,
    title: input.title,
    kind: input.kind,
    mime: LINK_MIME,
    blobKey: `link:${id}`,
    itemKeys: input.itemKeys,
    url: input.url.trim(),
    ...(input.dynamic ? { codeKind: 'dynamic' as const } : {}),
    ...(input.app?.trim() ? { app: input.app.trim() } : {}),
    ...(input.localOnly ? { localOnly: true } : {}),
    addedAt: ts,
    updatedAt: ts,
  };
  await db.docs.put(doc);
  return id;
}

/** 2026-11-15：标记 / 取消「仅保存在这台设备」。标成仅本机后，下次发布时它会从共享版本里拿掉 */
export async function setDocLocalOnly(docId: string, localOnly: boolean): Promise<void> {
  const doc = await db.docs.get(docId);
  if (!doc) return;
  const { localOnly: _old, ...rest } = doc;
  void _old;
  await db.docs.put({ ...rest, ...(localOnly ? { localOnly: true } : {}), updatedAt: now() });
}

/** 2026-10：标记 / 取消「这是二维码 / 票码图片」 */
export async function setDocCodeKind(docId: string, codeKind: 'static' | undefined): Promise<void> {
  const doc = await db.docs.get(docId);
  if (!doc || isLinkDoc(doc)) return;
  const { codeKind: _old, ...rest } = doc;
  void _old;
  await db.docs.put({ ...rest, ...(codeKind ? { codeKind } : {}), updatedAt: now() });
}

/** 2026-10：删除一份资料（链接或文件） */
export async function deleteDoc(docId: string): Promise<void> {
  await db.transaction('rw', db.docs, db.blobs, async () => {
    const doc = await db.docs.get(docId);
    if (!doc) return;
    await db.blobs.delete(doc.blobKey);
    await db.docs.delete(docId);
  });
}

/** 文件缺失时重新上传：沿用原来的 Doc 和绑定，只换文件本体。传密码则重新加密 */
export async function replaceDocBlob(docId: string, blob: Blob, password?: string): Promise<void> {
  const doc = await db.docs.get(docId);
  if (!doc) return;
  const sealed = password ? await encryptBlob(blob, password, doc.lock?.hint) : null;
  await db.blobs.put({ key: doc.blobKey, blob: sealed ? sealed.blob : blob });
  await db.docs.update(docId, { mime: blob.type || doc.mime, lock: sealed?.lock, updatedAt: now() });
}

/** 给已有证明加密码 */
export async function lockDoc(docId: string, password: string, hint?: string): Promise<void> {
  const doc = await db.docs.get(docId);
  const rec = doc && (await db.blobs.get(doc.blobKey));
  if (!doc || !rec || doc.lock) return;
  const sealed = await encryptBlob(rec.blob, password, hint);
  await db.transaction('rw', db.docs, db.blobs, async () => {
    await db.blobs.put({ key: doc.blobKey, blob: sealed.blob });
    await db.docs.update(docId, { lock: sealed.lock, updatedAt: now() });
  });
}

/** 解开证明（密码错会抛 WrongPasswordError），不改数据库 */
export async function openLockedDoc(docId: string, password: string): Promise<Blob> {
  const doc = await db.docs.get(docId);
  const rec = doc && (await db.blobs.get(doc.blobKey));
  if (!doc || !rec) throw new Error('文件不存在');
  if (!doc.lock) return rec.blob;
  return decryptBlob(rec.blob, doc.lock, password, doc.mime);
}

/** 移除密码：验证密码后存回明文 */
export async function unlockDoc(docId: string, password: string): Promise<void> {
  const plain = await openLockedDoc(docId, password);
  const doc = (await db.docs.get(docId))!;
  await db.transaction('rw', db.docs, db.blobs, async () => {
    await db.blobs.put({ key: doc.blobKey, blob: plain });
    await db.docs.update(docId, { lock: undefined, updatedAt: now() });
  });
}

// ---------- 账本（目前只支持 MYR，金额单位「分」） ----------

export async function setBudget(tripId: string, sen: number | undefined): Promise<void> {
  await db.trips.update(tripId, { budget: sen, updatedAt: now() });
}

/**
 * 2026-10-22 分项预算：把 AI 估好的预算按项写进去（按 Item.key 对应）。
 * - 只改 budget，不动行程其他内容；写回 sourceMd，重新导入、同步都带着
 * - setTotal = true：同时把旅程总预算设成「所有项预算合计」（包括这次没动的项）
 */
export async function applyItemBudgets(
  tripId: string,
  rows: { key: string; amount: number }[],
  opts: { setTotal?: boolean } = {},
): Promise<{ updated: number; unchanged: number; total: number }> {
  let updated = 0;
  let unchanged = 0;
  let total = 0;
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const items = await db.items.where('tripId').equals(tripId).toArray();
    const byKey = new Map(items.map((i) => [i.key, i]));
    for (const r of rows) {
      const it = byKey.get(r.key);
      if (!it || !Number.isFinite(r.amount) || r.amount < 0) continue;
      const amount = Math.round(r.amount);
      if (it.budget === amount) {
        unchanged++;
        continue;
      }
      it.budget = amount;
      await db.items.put(it);
      updated++;
    }
    total = items.reduce((a, i) => a + (i.budget ?? 0), 0);
    if (updated) await afterEdit(tripId);
    if (opts.setTotal) await db.trips.update(tripId, { budget: total, updatedAt: now() });
  });
  return { updated, unchanged, total };
}

export async function addExpense(input: {
  tripId: string;
  date: string;
  amount: number;
  title: string;
  category: ExpenseCategory;
  itemKey?: string;
  note?: string;
}): Promise<string> {
  const ts = now();
  const id = uuid();
  await db.expenses.put({ ...input, id, createdAt: ts, updatedAt: ts });
  return id;
}

export async function updateExpense(id: string, patch: Partial<Omit<Expense, 'id' | 'tripId' | 'createdAt'>>): Promise<void> {
  await db.expenses.update(id, { ...patch, updatedAt: now() });
}

export async function deleteExpense(id: string): Promise<void> {
  await db.expenses.delete(id);
}

/**
 * 修改出发日期：整份行程平移。Day 日期、住宿入住/退房日期跟着移动；
 * Item.key 含日期，所以完成状态、证明绑定、账本关联一起迁移到新 key。账本日期不动。
 */
export async function shiftTripStart(tripId: string, newStart: string): Promise<void> {
  await db.transaction('rw', [db.trips, db.days, db.items, db.docs, db.itemStates, db.expenses], async () => {
    const trip = await db.trips.get(tripId);
    if (!trip) return;
    const delta = daysBetween(trip.startDate, newStart);
    if (!delta) return;
    const ts = now();
    const days = (await db.days.where('tripId').equals(tripId).toArray()).sort((a, b) => a.index - b.index);
    const items = await db.items.where('tripId').equals(tripId).toArray();
    const dayOrder = new Map(days.map((d, i) => [d.id, i]));
    items.sort((a, b) => (dayOrder.get(a.dayId) ?? 0) - (dayOrder.get(b.dayId) ?? 0) || a.order - b.order);
    const newDate = new Map(days.map((d) => [d.id, addDays(d.date, delta)]));
    const used = new Set<string>();
    const map: Record<string, string> = {};
    const nextItems: Item[] = items.map((it) => {
      const key = makeItemKey(newDate.get(it.dayId)!, it.type, it.title, used);
      map[it.key] = key;
      const lodging = it.lodging && {
        ...it.lodging,
        checkIn: it.lodging.checkIn && addDays(it.lodging.checkIn, delta),
        checkOut: it.lodging.checkOut && addDays(it.lodging.checkOut, delta),
      };
      return { ...it, key, ...(lodging ? { lodging } : {}) };
    });
    const nextDays = days.map((d) => ({ ...d, date: newDate.get(d.id)! }));
    const nextTrip: Trip = { ...trip, startDate: addDays(trip.startDate, delta), endDate: addDays(trip.endDate, delta), updatedAt: ts };
    // 审查修复 #5：原文跟着改期重写（和编辑后一样），否则「重新导入」读到旧日期，确认后会把改期撤回
    const { md, src } = tripToMd(nextTrip, nextDays, nextItems);
    await db.days.bulkPut(nextDays);
    await db.items.bulkPut(nextItems.map((it) => ({ ...it, src: src.get(it.id) ?? it.src })));
    const states = await db.itemStates.where('tripId').equals(tripId).toArray();
    await db.itemStates.bulkDelete(states.map((s) => [tripId, s.itemKey] as [string, string]));
    await db.itemStates.bulkPut(states.filter((s) => map[s.itemKey]).map((s) => ({ ...s, itemKey: map[s.itemKey], updatedAt: ts })));
    for (const d of await db.docs.where('tripId').equals(tripId).toArray()) {
      await db.docs.update(d.id, { itemKeys: d.itemKeys.map((k) => map[k]).filter(Boolean), updatedAt: ts });
    }
    for (const e of await db.expenses.where('tripId').equals(tripId).toArray()) {
      if (e.itemKey) await db.expenses.update(e.id, { itemKey: map[e.itemKey], updatedAt: ts });
    }
    await db.trips.update(tripId, { startDate: nextTrip.startDate, endDate: nextTrip.endDate, sourceMd: md, updatedAt: ts });
  });
}

export async function setDocItemKeys(docId: string, itemKeys: string[]): Promise<void> {
  await db.docs.update(docId, { itemKeys, updatedAt: now() });
}

export async function setCover(tripId: string, blob: Blob): Promise<void> {
  const key = `cover:${tripId}`;
  await db.blobs.put({ key, blob });
  await db.trips.update(tripId, { coverBlobKey: key, updatedAt: now() });
}

export async function setTranslateTo(tripId: string, to: TranslateLang): Promise<void> {
  const trip = await db.trips.get(tripId);
  if (!trip) return;
  await db.trips.update(tripId, { translate: { ...(trip.translate ?? DEFAULT_TRANSLATE), to }, updatedAt: now() });
}

/** 修订 2026-10：人数（正整数；undefined = 未设置） */
export async function setParticipants(tripId: string, n: number | undefined): Promise<void> {
  await db.trips.update(tripId, { participants: n && Number.isInteger(n) && n > 0 ? n : undefined, updatedAt: now() });
}

/** 修订 2026-10：出发时刻 HH:mm（出发地时区）；undefined = 按 00:00 */
export async function setDepartTime(tripId: string, time: string | undefined): Promise<void> {
  await db.trips.update(tripId, { departTime: time && /^\d{2}:\d{2}$/.test(time) ? time : undefined, updatedAt: now() });
}

/** 修订 2026-10：这份旅程的外观主题 */
export async function setTripTheme(tripId: string, theme: TripTheme): Promise<void> {
  await db.trips.update(tripId, { theme, updatedAt: now() });
}

/**
 * 审查修复 #1（2026-10-21）：别的旅程还在用的文件 key（证明、封面、亮点照片、每日照片，含缩略图）。
 * 同步来的文件按内容存成 cloud:<sha256>，两份旅程可能共用同一个；删旅程时只删没人再用的。
 */
async function blobKeysUsedByOthers(tripId: string): Promise<Set<string>> {
  const used = new Set<string>();
  const add = (k?: string) => {
    if (!k) return;
    used.add(k);
    used.add(`${k}#thumb`);
  };
  for (const t of await db.trips.toArray()) if (t.id !== tripId) add(t.coverBlobKey);
  for (const d of await db.docs.toArray()) if (d.tripId !== tripId) add(d.blobKey);
  for (const h of await db.highlights.toArray()) if (h.tripId !== tripId) add(h.photoKey);
  for (const g of await db.guides.toArray()) if (g.tripId !== tripId) for (const d of Object.values(g.days ?? {})) add(d.photoKey);
  for (const f of await db.foodEntries.toArray()) if (f.tripId !== tripId) add(f.photoKey);
  for (const pt of await db.photoThemes.toArray()) if (pt.tripId !== tripId) add(pt.coverKey);
  for (const ps of await db.photoSpots.toArray()) if (ps.tripId !== tripId) { add(ps.refPhotoKey); add(ps.shotPhotoKey); }
  for (const it of await db.items.toArray()) {
    if (it.tripId === tripId) continue;
    for (const k of it.photos ?? []) add(k);
    for (const l of it.links ?? []) add(l.photoKey);
  }
  return used;
}

export async function deleteTrip(tripId: string): Promise<void> {
  await db.transaction('rw', [db.trips, db.days, db.items, db.docs, db.blobs, db.itemStates, db.settings, db.expenses, db.outfits, db.packItems, db.packChecks, db.cloudBases, db.guides, db.highlights, db.foodEntries, db.photoThemes, db.photoSpots], async () => {
    const trip = await db.trips.get(tripId);
    const inUse = await blobKeysUsedByOthers(tripId);
    const dropBlobs = (keys: string[]) => db.blobs.bulkDelete(keys.filter((k) => !inUse.has(k)));
    await db.cloudBases.delete(tripId);
    await db.expenses.where('tripId').equals(tripId).delete();
    // 穿搭、打包清单跟着旅程删；衣橱是所有旅程共用的，保留
    await db.outfits.where('tripId').equals(tripId).delete();
    await db.packItems.where('tripId').equals(tripId).delete();
    await db.packChecks.where('tripId').equals(tripId).delete();
    {
      const hs = await db.highlights.where('tripId').equals(tripId).toArray();
      const gd = await db.guides.get(tripId);
      const gk = [...hs.flatMap((h) => (h.photoKey ? [h.photoKey] : [])), ...Object.values(gd?.days ?? {}).flatMap((d) => (d.photoKey ? [d.photoKey] : []))];
      await dropBlobs([...gk, ...gk.map((k) => `${k}#thumb`)]);
      await db.highlights.where('tripId').equals(tripId).delete();
      await db.guides.delete(tripId);
    }
    // 2026-10-23 美食册跟着旅程删
    {
      const fs = await db.foodEntries.where('tripId').equals(tripId).toArray();
      const fk = fs.flatMap((f) => (f.photoKey ? [f.photoKey, `${f.photoKey}#thumb`] : []));
      await dropBlobs(fk);
      await db.foodEntries.bulkDelete(fs.map((f) => f.id));
    }
    // 2026-12-09 拍照机位专区跟着旅程删
    {
      const pts = await db.photoThemes.where('tripId').equals(tripId).toArray();
      const pss = await db.photoSpots.where('tripId').equals(tripId).toArray();
      const pk = [
        ...pts.flatMap((t) => (t.coverKey ? [t.coverKey, `${t.coverKey}#thumb`] : [])),
        ...pss.flatMap((s) => [...(s.refPhotoKey ? [s.refPhotoKey, `${s.refPhotoKey}#thumb`] : []), ...(s.shotPhotoKey ? [s.shotPhotoKey, `${s.shotPhotoKey}#thumb`] : [])]),
      ];
      await dropBlobs(pk);
      await db.photoThemes.where('tripId').equals(tripId).delete();
      await db.photoSpots.where('tripId').equals(tripId).delete();
    }
    const items = await db.items.where('tripId').equals(tripId).toArray();
    const itemPhotos = items.flatMap((it) => [
      ...(it.photos ?? []).flatMap((k) => [k, `${k}#thumb`]),
      ...(it.links ?? []).flatMap((l) => (l.photoKey ? [l.photoKey, `${l.photoKey}#thumb`] : [])),
    ]);
    const docs = await db.docs.where('tripId').equals(tripId).toArray();
    await dropBlobs([...docs.map((d) => d.blobKey), ...itemPhotos, ...(trip?.coverBlobKey ? [trip.coverBlobKey] : []), flightBackgroundKey(tripId, 'origin'), flightBackgroundKey(tripId, 'destination')]);
    await db.docs.bulkDelete(docs.map((d) => d.id));
    await db.days.where('tripId').equals(tripId).delete();
    await db.items.where('tripId').equals(tripId).delete();
    await db.itemStates.where('tripId').equals(tripId).delete();
    await db.trips.delete(tripId);
    const s = await getSettings();
    if (s.lastTripId === tripId) await db.settings.put({ ...s, lastTripId: undefined });
  });
}

export function requestPersist(): void {
  try {
    void navigator.storage?.persist?.();
  } catch {
    /* 不支持时忽略 */
  }
}

// ---------- 备份：一个 zip，含行程、完成状态、账本，可选附件（证明文件、封面） ----------

interface BackupJson {
  app: 'travel-rundown';
  version: 1 | 2;
  exportedAt: string;
  /** 2026-10：all = 本机全部旅程；trip = 单个旅行包。旧备份没有这个字段，按 all 处理 */
  scope?: 'all' | 'trip';
  /** 2026-10：是否包含附件文件；false 时 blobs 为空，docs 只有资料没有文件 */
  attachments?: boolean;
  /** 2026-10：没打包进来的附件数量（attachments=false 时） */
  omittedFiles?: number;
  expenses?: Expense[];
  /** 2026-10 v3：衣橱、穿搭、打包清单（旧备份没有） */
  garments?: Garment[];
  outfits?: Outfit[];
  packItems?: PackItem[];
  packChecks?: PackCheck[];
  /** 2026-10-18 v4：同步基准版本 */
  cloudBases?: CloudBase[];
  /** 2026-10-20 v5：旅行亮点（展示资料；照片在 blobs 里） */
  guides?: Guide[];
  highlights?: Highlight[];
  /** 2026-10-23 v7：全站美食册（照片在 blobs 里）。旧备份里的 foods / foodMarks（旧版美食专区）恢复时忽略 */
  foodEntries?: FoodEntry[];
  /** 2026-12-09 v9：拍照打卡机位专区（主题与机位，照片在 blobs 里） */
  photoThemes?: PhotoTheme[];
  photoSpots?: PhotoSpot[];
  trips: Trip[];
  days: Day[];
  items: Item[];
  docs: Doc[];
  itemStates: ItemState[];
  settings: Settings[];
  blobs: { key: string; type: string; file: string }[];
}

type BackupData = Omit<BackupJson, 'app' | 'version' | 'exportedAt' | 'blobs'>;

async function zipBackup(data: BackupData, blobs: BlobRecord[]): Promise<Blob> {
  const files: Record<string, Uint8Array> = {};
  const blobMeta: BackupJson['blobs'] = [];
  for (let i = 0; i < blobs.length; i++) {
    const name = `files/${i}`;
    files[name] = new Uint8Array(await blobs[i].blob.arrayBuffer());
    blobMeta.push({ key: blobs[i].key, type: blobs[i].blob.type, file: name });
  }
  const json: BackupJson = { app: 'travel-rundown', version: 2, exportedAt: now(), ...data, blobs: blobMeta };
  files['backup.json'] = strToU8(JSON.stringify(json));
  const zipped = zipSync(files, { level: 0 });
  return new Blob([zipped], { type: 'application/zip' });
}

/** 本机全部旅程，含全部附件 */
export async function exportBackup(): Promise<Blob> {
  const [trips, days, items, docs, itemStates, settings, blobs, expenses, garments, outfits, packItems, packChecks] = await Promise.all([
    db.trips.toArray(),
    db.days.toArray(),
    db.items.toArray(),
    db.docs.toArray(),
    db.itemStates.toArray(),
    db.settings.toArray(),
    db.blobs.toArray(),
    db.expenses.toArray(),
    db.garments.toArray(),
    db.outfits.toArray(),
    db.packItems.toArray(),
    db.packChecks.toArray(),
  ]);
  const cloudBases = await db.cloudBases.toArray();
  const [guides, highlights, foodEntries, photoThemes, photoSpots] = await Promise.all([
    db.guides.toArray(),
    db.highlights.toArray(),
    db.foodEntries.toArray(),
    db.photoThemes.toArray(),
    db.photoSpots.toArray(),
  ]);
  return zipBackup(
    { scope: 'all', attachments: true, trips, days, items, docs, itemStates, settings, expenses, garments, outfits, packItems, packChecks, cloudBases, guides, highlights, foodEntries, photoThemes, photoSpots },
    blobs,
  );
}

/** 这份旅程穿搭里用到的衣橱单品 */
async function tripGarments(tripId: string): Promise<Garment[]> {
  const outfits = await db.outfits.where('tripId').equals(tripId).toArray();
  const ids = [...new Set(outfits.flatMap((o) => o.garmentIds))];
  return ids.length ? ((await db.garments.bulkGet(ids)).filter(Boolean) as Garment[]) : [];
}

/** 一份旅程的附件：证明文件 + 封面 + 穿搭用到的衣物照片。返回 blob 键（本机已保存的才算） */
async function tripBlobKeys(tripId: string): Promise<{ keys: string[]; missing: number }> {
  const trip = await db.trips.get(tripId);
  const docs = await db.docs.where('tripId').equals(tripId).toArray();
  const garments = await tripGarments(tripId);
  const flightPhotos = (await db.blobs.bulkGet([flightBackgroundKey(tripId, 'origin'), flightBackgroundKey(tripId, 'destination')])).filter((b): b is BlobRecord => !!b);
  const wanted = [
    ...new Set([
      ...flightPhotos.map(b => b.key),
      ...docs.filter((d) => !isLinkDoc(d)).map((d) => d.blobKey),
      ...(trip?.coverBlobKey ? [trip.coverBlobKey] : []),
      ...garments.flatMap((g) => (g.photoBlobKey ? [g.photoBlobKey] : [])),
      ...(await db.highlights.where('tripId').equals(tripId).toArray()).flatMap((h) => (h.photoKey ? [h.photoKey] : [])),
      ...Object.values((await db.guides.get(tripId))?.days ?? {}).flatMap((d) => (d.photoKey ? [d.photoKey] : [])),
      ...(await db.foodEntries.where('tripId').equals(tripId).toArray()).flatMap((f) => (f.photoKey ? [f.photoKey, `${f.photoKey}#thumb`] : [])),
      ...(await db.photoThemes.where('tripId').equals(tripId).toArray()).flatMap((t) => (t.coverKey ? [t.coverKey, `${t.coverKey}#thumb`] : [])),
      ...(await db.photoSpots.where('tripId').equals(tripId).toArray()).flatMap((s) => [
        ...(s.refPhotoKey ? [s.refPhotoKey, `${s.refPhotoKey}#thumb`] : []),
        ...(s.shotPhotoKey ? [s.shotPhotoKey, `${s.shotPhotoKey}#thumb`] : []),
      ]),
      ...(await db.items.where('tripId').equals(tripId).toArray()).flatMap((it) => [
        ...(it.photos ?? []).flatMap((k) => [k, `${k}#thumb`]),
        ...(it.links ?? []).flatMap((l) => (l.photoKey ? [l.photoKey, `${l.photoKey}#thumb`] : [])),
      ]),
    ]),
  ];
  const present = wanted.length ? ((await db.blobs.where('key').anyOf(wanted).primaryKeys()) as string[]) : [];
  return { keys: present, missing: wanted.length - present.length };
}

export interface PackageInfo {
  /** 附件文件数（本机已保存的） */
  files: number;
  bytes: number;
}

/** 旅行包里附件的数量和大小，用来在导出前告诉用户 */
export async function tripPackageInfo(tripId: string): Promise<PackageInfo> {
  const { keys } = await tripBlobKeys(tripId);
  const blobs = keys.length ? await db.blobs.bulkGet(keys) : [];
  return { files: keys.length, bytes: blobs.reduce((n, b) => n + (b?.blob.size ?? 0), 0) };
}

/** 单个旅行包：这份旅程的行程、完成状态、证明资料、账本；attachments=true 时连附件文件一起 */
export async function exportTripPackage(tripId: string, opts: { attachments: boolean }): Promise<Blob> {
  const trip = await db.trips.get(tripId);
  if (!trip) throw new Error('旅程不存在');
  const [days, items, docs, itemStates, expenses, outfits, packItems, packChecks, garments] = await Promise.all([
    db.days.where('tripId').equals(tripId).toArray(),
    db.items.where('tripId').equals(tripId).toArray(),
    db.docs.where('tripId').equals(tripId).toArray(),
    db.itemStates.where('tripId').equals(tripId).toArray(),
    db.expenses.where('tripId').equals(tripId).toArray(),
    db.outfits.where('tripId').equals(tripId).toArray(),
    db.packItems.where('tripId').equals(tripId).toArray(),
    db.packChecks.where('tripId').equals(tripId).toArray(),
    tripGarments(tripId),
  ]);
  const { keys } = await tripBlobKeys(tripId);
  const blobs = opts.attachments && keys.length ? ((await db.blobs.bulkGet(keys)).filter(Boolean) as BlobRecord[]) : [];
  return zipBackup(
    {
      scope: 'trip',
      attachments: opts.attachments,
      omittedFiles: opts.attachments ? 0 : keys.length,
      trips: [trip],
      days,
      items,
      docs,
      itemStates,
      settings: [],
      expenses,
      garments,
      outfits,
      packItems,
      packChecks,
      cloudBases: (await db.cloudBases.where('tripId').equals(tripId).toArray()),
      guides: await db.guides.where('tripId').equals(tripId).toArray(),
      highlights: await db.highlights.where('tripId').equals(tripId).toArray(),
      foodEntries: await db.foodEntries.where('tripId').equals(tripId).toArray(),
      photoThemes: await db.photoThemes.where('tripId').equals(tripId).toArray(),
      photoSpots: await db.photoSpots.where('tripId').equals(tripId).toArray(),
    },
    blobs,
  );
}

export interface RestoreResult {
  trips: number;
  scope: 'all' | 'trip';
  attachments: boolean;
  /** 恢复后本机仍缺文件的证明资料数（不含附件的旅行包恢复到新设备时会有） */
  missingFiles: number;
}

export async function restoreBackupDetailed(file: Blob): Promise<RestoreResult> {
  const data = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const raw = data['backup.json'];
  if (!raw) throw new Error('不是有效的备份文件');
  const json = JSON.parse(strFromU8(raw)) as BackupJson;
  if (json.app !== 'travel-rundown') throw new Error('不是有效的备份文件');
  await db.transaction('rw', [db.trips, db.days, db.items, db.docs, db.blobs, db.itemStates, db.settings, db.expenses, db.garments, db.outfits, db.packItems, db.packChecks, db.cloudBases, db.guides, db.highlights, db.foodEntries, db.photoThemes, db.photoSpots], async () => {
    await db.trips.bulkPut(json.trips);
    if (json.foodEntries?.length) await db.foodEntries.bulkPut(json.foodEntries);
    if (json.photoThemes?.length) await db.photoThemes.bulkPut(json.photoThemes);
    if (json.photoSpots?.length) await db.photoSpots.bulkPut(json.photoSpots);
    if (json.guides?.length) await db.guides.bulkPut(json.guides);
    if (json.highlights?.length) await db.highlights.bulkPut(json.highlights);
    if (json.cloudBases?.length) await db.cloudBases.bulkPut(json.cloudBases);
    if (json.expenses?.length) await db.expenses.bulkPut(json.expenses);
    if (json.garments?.length) await db.garments.bulkPut(json.garments);
    if (json.outfits?.length) await db.outfits.bulkPut(json.outfits);
    if (json.packItems?.length) await db.packItems.bulkPut(json.packItems);
    if (json.packChecks?.length) await db.packChecks.bulkPut(json.packChecks);
    await db.days.bulkPut(json.days);
    await db.items.bulkPut(json.version === 1 ? json.items.map(migrateItemV2) : json.items);
    await db.docs.bulkPut(json.docs);
    await db.itemStates.bulkPut(json.itemStates);
    for (const b of json.blobs) {
      const bytes = data[b.file];
      if (bytes) await db.blobs.put({ key: b.key, blob: new Blob([bytes], { type: b.type }) });
    }
    const cur = await db.settings.get('app');
    const incoming = json.settings.find((s) => s.id === 'app');
    if (!cur && incoming) await db.settings.put(incoming);
  });
  requestPersist();
  // 旧备份里的全站美食没有 tripId：归到对应旅程
  if (json.foodEntries?.some((f) => !f.tripId)) await adoptOrphanFood();
  const keys = json.docs.filter((d) => !isLinkDoc(d)).map((d) => d.blobKey);
  const present = keys.length ? ((await db.blobs.where('key').anyOf(keys).primaryKeys()) as string[]) : [];
  return {
    trips: json.trips.length,
    scope: json.scope ?? 'all',
    attachments: json.attachments ?? true,
    missingFiles: keys.length - new Set(present).size,
  };
}

/** 旧接口：只返回恢复的旅程数 */
export async function restoreBackup(file: Blob): Promise<number> {
  return (await restoreBackupDetailed(file)).trips;
}

// ---------- 2026-10 第一批 ④：衣橱、每日穿搭、打包清单 ----------

async function putGarmentPhoto(id: string, photo: Blob): Promise<string> {
  const key = `garment:${id}`;
  await db.blobs.put({ key, blob: photo });
  return key;
}

export async function addGarment(input: { name: string; category: GarmentCategory; note?: string; photo?: Blob }): Promise<string> {
  const id = uuid();
  const ts = now();
  const photoBlobKey = input.photo ? await putGarmentPhoto(id, input.photo) : undefined;
  await db.garments.put({
    id,
    name: input.name.trim(),
    category: input.category,
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(photoBlobKey ? { photoBlobKey } : {}),
    createdAt: ts,
    updatedAt: ts,
  });
  requestPersist();
  return id;
}

/** photo：传 Blob 换照片，传 null 删除照片，不传保持不变 */
export async function updateGarment(id: string, patch: { name?: string; category?: GarmentCategory; note?: string }, photo?: Blob | null): Promise<void> {
  const g = await db.garments.get(id);
  if (!g) return;
  let photoBlobKey = g.photoBlobKey;
  if (photo) photoBlobKey = await putGarmentPhoto(id, photo);
  if (photo === null && g.photoBlobKey) {
    await db.blobs.delete(g.photoBlobKey);
    photoBlobKey = undefined;
  }
  const next: Garment = {
    ...g,
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.category ? { category: patch.category } : {}),
    updatedAt: now(),
  };
  if (patch.note !== undefined) {
    if (patch.note.trim()) next.note = patch.note.trim();
    else delete next.note;
  }
  if (photoBlobKey) next.photoBlobKey = photoBlobKey;
  else delete next.photoBlobKey;
  await db.garments.put(next);
}

/** 删除单品：同时从所有旅程的穿搭里拿掉，打包勾选也一起清掉 */
export async function deleteGarment(id: string): Promise<void> {
  await db.transaction('rw', [db.garments, db.outfits, db.packChecks, db.blobs], async () => {
    const g = await db.garments.get(id);
    if (g?.photoBlobKey) await db.blobs.delete(g.photoBlobKey);
    await db.garments.delete(id);
    const ts = now();
    await db.outfits
      .filter((o) => o.garmentIds.includes(id))
      .modify((o) => {
        o.garmentIds = o.garmentIds.filter((x) => x !== id);
        o.updatedAt = ts;
      });
    await db.packChecks.filter((c) => c.ref === `garment:${id}`).delete();
  });
}

export async function setOutfit(tripId: string, dayIndex: number, garmentIds: string[], note?: string): Promise<void> {
  const ids = [...new Set(garmentIds)];
  if (!ids.length && !note?.trim()) {
    await db.outfits.delete([tripId, dayIndex]);
    return;
  }
  await db.outfits.put({ tripId, dayIndex, garmentIds: ids, ...(note?.trim() ? { note: note.trim() } : {}), updatedAt: now() });
}

export async function addPackItems(tripId: string, rows: { name: string; group: PackGroup; qty?: number }[]): Promise<number> {
  const have = new Set((await db.packItems.where('tripId').equals(tripId).toArray()).map((p) => p.name.trim()));
  const ts = now();
  const fresh = rows
    .map((r) => ({ ...r, name: r.name.trim() }))
    .filter((r) => r.name && !have.has(r.name) && (have.add(r.name), true))
    .map((r) => ({ id: uuid(), tripId, name: r.name, group: r.group, ...(r.qty && r.qty > 1 ? { qty: r.qty } : {}), createdAt: ts }));
  await db.packItems.bulkPut(fresh);
  return fresh.length;
}

export async function deletePackItem(id: string): Promise<void> {
  await db.transaction('rw', db.packItems, db.packChecks, async () => {
    const it = await db.packItems.get(id);
    if (!it) return;
    await db.packItems.delete(id);
    await db.packChecks.delete([it.tripId, `item:${id}`]);
  });
}

export async function setPacked(tripId: string, ref: string, packed: boolean): Promise<void> {
  if (packed) await db.packChecks.put({ tripId, ref, updatedAt: now() });
  else await db.packChecks.delete([tripId, ref]);
}

// ---------- 2026-10-15：导入后在 App 里编辑行程 ----------
// 每次编辑后：① 按导入时同样的规则（日期|类型|标题，同日重名 #n）重算整份旅程的 key，
// 有变化的把完成状态、证明、账本绑定一起迁移（和改出发日期同一做法）；
// ② 把整份旅程写回标准 MD 存进 sourceMd，这样「重新导入」「查看原文」看到的都是改过的内容。

export type ItemPatch = Partial<
  Pick<
    Item,
    | 'type' | 'title' | 'start' | 'end' | 'endDayOffset' | 'timeNote' | 'place' | 'toPlace' | 'bookingRef' | 'bookingStatus'
    | 'note' | 'alt' | 'fixed' | 'flight' | 'lodging' | 'transit' | 'meal' | 'mustDo' | 'navUrl' | 'meta' | 'budget' | 'photos' | 'photoLayout'
    | 'links' | 'photoThemeId' | 'foodEntryId'
  >
> & { dayId?: string };

const EDIT_TABLES = () => [db.trips, db.days, db.items, db.docs, db.itemStates, db.expenses];

/** 去掉空值、不属于这个类型的专属字段 */
function cleanItem(it: Item): Item {
  const out = { ...it } as Record<string, unknown>;
  for (const [k, v] of Object.entries(out)) {
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) delete out[k];
  }
  const x = out as unknown as Item;
  const tidyPlace = (p?: Place) => {
    if (!p) return undefined;
    const q: Place = { name: p.name?.trim() ?? '' };
    if (p.localName?.trim()) q.localName = p.localName.trim();
    if (p.address?.trim()) q.address = p.address.trim();
    if (p.localAddress?.trim()) q.localAddress = p.localAddress.trim();
    return q.name || q.localName || q.address || q.localAddress ? q : undefined;
  };
  x.place = tidyPlace(x.place);
  if (x.place && !x.place.name) x.place.name = x.title;
  x.toPlace = x.type === 'flight' || x.type === 'transit' ? tidyPlace(x.toPlace) : undefined;
  const tidy = <T extends object>(o: T | undefined): T | undefined => {
    if (!o) return undefined;
    const e = Object.entries(o).filter(([, v]) => v !== undefined && String(v).trim() !== '');
    return e.length ? (Object.fromEntries(e.map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])) as T) : undefined;
  };
  x.flight = x.type === 'flight' ? tidy(x.flight) : undefined;
  x.lodging = x.type === 'lodging' ? tidy(x.lodging) : undefined;
  x.transit = x.type === 'transit' ? tidy(x.transit) : undefined;
  if (x.type !== 'meal') delete x.meal;
  if (x.type !== 'spot' && x.type !== 'meal') delete x.mustDo;
  if (x.mustDo) x.mustDo = x.mustDo.map((s) => s.trim()).filter(Boolean);
  if (x.photos) {
    x.photos = [...new Set(x.photos.map((s) => s.trim()).filter(Boolean))];
    if (!x.photos.length) delete x.photos;
  }
  if (!x.photos?.length) {
    delete x.photoLayout;
  } else if (x.photoLayout) {
    const l: NonNullable<Item['photoLayout']> = {};
    if (x.photoLayout.pos && x.photoLayout.pos !== 'top') l.pos = x.photoLayout.pos;
    if (x.photoLayout.size && x.photoLayout.size !== 'md') l.size = x.photoLayout.size;
    if (typeof x.photoLayout.scale === 'number' && Number.isFinite(x.photoLayout.scale)) {
      const clamped = Math.max(25, Math.min(100, Math.round(x.photoLayout.scale)));
      if (clamped !== 100) l.scale = clamped;
    }
    const w = l.scale ?? 100;
    if (x.photoLayout.beside && w <= 60) {
      l.beside = x.photoLayout.beside;
      l.side = x.photoLayout.side === 'right' ? 'right' : 'left';
    } else {
      if (x.photoLayout.after && x.photoLayout.after !== 'top') l.after = x.photoLayout.after;
      if (x.photoLayout.align && x.photoLayout.align !== 'center' && w < 100) l.align = x.photoLayout.align;
    }
    if (Object.keys(l).length) x.photoLayout = l;
    else delete x.photoLayout;
  }
  if (x.links) {
    x.links = x.links
      .map((l) => ({
        id: l.id || uuid(),
        title: l.title.trim(),
        url: l.url.trim(),
        ...(l.photoKey?.trim() ? { photoKey: l.photoKey.trim() } : {}),
      }))
      .filter((l) => l.title && l.url);
    if (!x.links.length) delete x.links;
  }
  if (x.photoThemeId) {
    x.photoThemeId = x.photoThemeId.trim();
    if (!x.photoThemeId) delete x.photoThemeId;
  }
  if (x.foodEntryId) {
    x.foodEntryId = x.foodEntryId.trim();
    if (!x.foodEntryId) delete x.foodEntryId;
  }
  if (!x.end) delete x.endDayOffset;
  if (x.start) delete x.timeNote;
  if (!x.fixed) delete x.fixed;
  if (x.meta && !Object.keys(x.meta).length) delete x.meta;
  for (const k of Object.keys(x) as (keyof Item)[]) if (x[k] === undefined) delete x[k];
  return x;
}

/** 把处理好的行程项照片按内容指纹存进本机 blobs（含缩略图），返回 cloud:<sha256> 键 */
export async function saveItemPhoto(blob: Blob, thumb?: Blob): Promise<string> {
  const hash = await sha256Hex(blob);
  const key = photoBlobKey(hash);
  await db.transaction('rw', db.blobs, async () => {
    await db.blobs.put({ key, blob });
    if (thumb) await db.blobs.put({ key: thumbKeyOf(key), blob: thumb });
  });
  requestPersist();
  return key;
}

export async function appendItemPhotos(itemId: string, keys: string[]): Promise<void> {
  if (!keys.length) return;
  const it = await db.items.get(itemId);
  if (!it) return;
  await updateItem(itemId, { photos: [...(it.photos ?? []), ...keys] });
}

export async function removeItemPhoto(itemId: string, key: string): Promise<void> {
  const it = await db.items.get(itemId);
  if (!it) return;
  await updateItem(itemId, { photos: (it.photos ?? []).filter((k) => k !== key) });
}

/** 重排某天的 order（0..n），按当前 order 排 */
async function renumberDay(dayId: string): Promise<void> {
  const its = (await db.items.where('dayId').equals(dayId).toArray()).sort((a, b) => a.order - b.order);
  await db.items.bulkPut(its.map((it, i) => ({ ...it, order: i })));
}

/** 重算整份旅程的 key 并迁移绑定；然后写回 sourceMd 和每项的原文行号 */
async function afterEdit(tripId: string): Promise<void> {
  const ts = now();
  const trip = await db.trips.get(tripId);
  if (!trip) return;
  const days = (await db.days.where('tripId').equals(tripId).toArray()).sort((a, b) => a.index - b.index);
  const items = await db.items.where('tripId').equals(tripId).toArray();
  const dayOrder = new Map(days.map((d, i) => [d.id, i]));
  items.sort((a, b) => (dayOrder.get(a.dayId) ?? 0) - (dayOrder.get(b.dayId) ?? 0) || a.order - b.order);
  const dateOf = new Map(days.map((d) => [d.id, d.date]));
  const used = new Set<string>();
  const map: Record<string, string> = {};
  const next = items.map((it) => {
    const key = makeItemKey(dateOf.get(it.dayId) ?? '', it.type, it.title, used);
    if (key !== it.key) map[it.key] = key;
    return { ...it, key };
  });
  if (Object.keys(map).length) {
    const states = await db.itemStates.where('tripId').equals(tripId).toArray();
    const moved = states.filter((s) => map[s.itemKey]);
    await db.itemStates.bulkDelete(moved.map((s) => [tripId, s.itemKey] as [string, string]));
    await db.itemStates.bulkPut(moved.map((s) => ({ ...s, itemKey: map[s.itemKey], updatedAt: ts })));
    for (const d of await db.docs.where('tripId').equals(tripId).toArray()) {
      if (d.itemKeys.some((k) => map[k])) await db.docs.update(d.id, { itemKeys: d.itemKeys.map((k) => map[k] ?? k), updatedAt: ts });
    }
    for (const e of await db.expenses.where('tripId').equals(tripId).toArray()) {
      if (e.itemKey && map[e.itemKey]) await db.expenses.update(e.id, { itemKey: map[e.itemKey], updatedAt: ts });
    }
  }
  const { md, src } = tripToMd(trip, days, next);
  await db.items.bulkPut(next.map((it) => ({ ...it, src: src.get(it.id) ?? it.src })));
  await db.trips.update(tripId, { sourceMd: md, updatedAt: ts });
}

/** 按开始时间找插入位置：排在最后一个开始时间不晚于它的项后面；没有时间就放最后 */
function orderFor(dayItems: Item[], start?: string): number {
  const sorted = [...dayItems].sort((a, b) => a.order - b.order);
  if (!start || !sorted.length) return (sorted[sorted.length - 1]?.order ?? -1) + 1;
  const after = sorted.findIndex((i) => i.start && i.start > start);
  if (after === -1) return sorted[sorted.length - 1].order + 1;
  const prev = sorted[after - 1]?.order ?? sorted[after].order - 1;
  return (prev + sorted[after].order) / 2;
}

/** 同旅程同名主题共享字段：图片/相册（含排版）、必吃/待办清单、备注、关联美食 */
const SHARED_FIELDS = ['photos', 'photoLayout', 'mustDo', 'note', 'foodEntryId'] as const;
type SharedField = (typeof SHARED_FIELDS)[number];

const normTitle = (s: string | undefined) => (s ?? '').trim();

function pickSharedPatch(src: Item, fields: readonly SharedField[]): Partial<Item> {
  const out: Partial<Item> = {};
  for (const k of fields) {
    if (k === 'photos') out.photos = src.photos ? [...src.photos] : undefined;
    else if (k === 'photoLayout') out.photoLayout = src.photoLayout ? { ...src.photoLayout } : undefined;
    else if (k === 'mustDo') out.mustDo = src.mustDo ? [...src.mustDo] : undefined;
    else if (k === 'note') out.note = src.note;
    else if (k === 'foodEntryId') out.foodEntryId = src.foodEntryId;
  }
  return out;
}

/** 从已有同名卡片里挑一张作为共享内容来源（优先挑资料最丰富的一张） */
function pickDonor(siblings: Item[]): Item | undefined {
  if (!siblings.length) return undefined;
  const score = (it: Item) =>
    (it.photos?.length ? 4 : 0) + (it.mustDo?.length ? 3 : 0) + (it.note ? 2 : 0) + (it.foodEntryId ? 2 : 0);
  return [...siblings].sort((a, b) => score(b) - score(a))[0];
}

export async function updateItem(itemId: string, patch: ItemPatch): Promise<void> {
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const old = await db.items.get(itemId);
    if (!old) return;
    let merged = cleanItem({ ...old, ...patch, id: old.id, key: old.key, tripId: old.tripId } as Item);
    const oldName = normTitle(old.title);
    const newName = normTitle(merged.title);
    const renamed = oldName !== newName;

    const tripItems = await db.items.where('tripId').equals(old.tripId).toArray();
    const sameNameSiblings = newName ? tripItems.filter((i) => i.id !== old.id && normTitle(i.title) === newName) : [];

    // 改名且目标名称已存在：拉取已有同名组的共享字段（仅补齐本次未主动改动的共享字段），并同步勾选状态
    let donorForChecked: Item | undefined;
    if (renamed && sameNameSiblings.length > 0) {
      const donor = pickDonor(sameNameSiblings);
      if (donor) {
        donorForChecked = donor;
        const pulled: Partial<Item> = {};
        if (JSON.stringify(merged.photos ?? []) === JSON.stringify(old.photos ?? []) && donor.photos?.length) {
          pulled.photos = [...donor.photos];
          if (donor.photoLayout) pulled.photoLayout = { ...donor.photoLayout };
        }
        if (JSON.stringify(merged.mustDo ?? []) === JSON.stringify(old.mustDo ?? []) && donor.mustDo?.length) {
          pulled.mustDo = [...donor.mustDo];
        }
        if ((merged.note ?? '') === (old.note ?? '') && donor.note) {
          pulled.note = donor.note;
        }
        if ((merged.foodEntryId ?? '') === (old.foodEntryId ?? '') && donor.foodEntryId) {
          pulled.foodEntryId = donor.foodEntryId;
        }
        if (Object.keys(pulled).length) {
          merged = cleanItem({ ...merged, ...pulled } as Item);
        }
      }
    }

    if (patch.dayId && patch.dayId !== old.dayId) {
      const others = await db.items.where('dayId').equals(patch.dayId).toArray();
      merged.order = orderFor(others, merged.start);
      if (merged.type === 'lodging' && merged.lodging?.checkIn) {
        const d = await db.days.get(patch.dayId);
        if (d && !patch.lodging) merged.lodging = { ...merged.lodging, checkIn: d.date };
      }
    } else if (patch.start !== undefined && patch.start !== old.start) {
      const others = (await db.items.where('dayId').equals(old.dayId).toArray()).filter((i) => i.id !== old.id);
      merged.order = orderFor(others, merged.start);
    }
    await db.items.put(merged);

    // 修改共享字段时，同步到同旅程下所有同名卡片（仅同步共享字段，不碰日期/时间/地点/导航/状态）
    const touchedShared = SHARED_FIELDS.filter((k) => k in patch);
    if (!renamed && touchedShared.length > 0 && sameNameSiblings.length > 0) {
      const syncFields: SharedField[] =
        touchedShared.includes('photos') && !touchedShared.includes('photoLayout')
          ? [...touchedShared, 'photoLayout']
          : touchedShared;
      const sharedPatch = pickSharedPatch(merged, syncFields);
      const updatedSiblings = sameNameSiblings.map((sib) => cleanItem({ ...sib, ...sharedPatch } as Item));
      await db.items.bulkPut(updatedSiblings);
    }

    await renumberDay(merged.dayId);
    if (merged.dayId !== old.dayId) await renumberDay(old.dayId);
    await afterEdit(old.tripId);

    // 改名并入已有同名组时，复制该组已勾选的必吃/待办清单（保持当前卡片自己的完成状态不变）
    if (donorForChecked) {
      const savedSelf = await db.items.get(merged.id);
      const donorState = await db.itemStates.get([old.tripId, donorForChecked.key]);
      if (savedSelf && donorState?.checked?.length) {
        const curState = await db.itemStates.get([old.tripId, savedSelf.key]);
        await db.itemStates.put({
          status: 'todo',
          ...curState,
          tripId: old.tripId,
          itemKey: savedSelf.key,
          checked: [...donorState.checked],
          updatedAt: now(),
        });
      }
    }
  });
}

export async function addItem(
  tripId: string,
  dayId: string,
  draft: ItemPatch & { type: Item['type']; title: string },
  /** 2026-10-19：采纳同伴建议时沿用同伴那边的 id，同伴套用新版本时才不会变成两项 */
  opts: { id?: string } = {},
): Promise<string> {
  const id = opts.id ?? uuid();
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const day = await db.days.get(dayId);
    if (!day) return;
    const others = await db.items.where('dayId').equals(dayId).toArray();
    const targetName = normTitle(draft.title);
    const sameNameSiblings = targetName
      ? (await db.items.where('tripId').equals(tripId).toArray()).filter((i) => normTitle(i.title) === targetName)
      : [];
    const donor = pickDonor(sameNameSiblings);

    const pulled: Partial<Item> = {};
    if (donor) {
      if (!draft.photos?.length && donor.photos?.length) {
        pulled.photos = [...donor.photos];
        if (!draft.photoLayout && donor.photoLayout) pulled.photoLayout = { ...donor.photoLayout };
      }
      if (!draft.mustDo?.length && donor.mustDo?.length) pulled.mustDo = [...donor.mustDo];
      if (!draft.note?.trim() && donor.note) pulled.note = donor.note;
      if (!draft.foodEntryId && donor.foodEntryId) pulled.foodEntryId = donor.foodEntryId;
    }

    const it = cleanItem({
      ...pulled,
      ...draft,
      ...(pulled.photos && !draft.photos?.length ? { photos: pulled.photos, ...(pulled.photoLayout ? { photoLayout: pulled.photoLayout } : {}) } : {}),
      ...(pulled.mustDo && !draft.mustDo?.length ? { mustDo: pulled.mustDo } : {}),
      ...(pulled.note && !draft.note?.trim() ? { note: pulled.note } : {}),
      ...(pulled.foodEntryId && !draft.foodEntryId ? { foodEntryId: pulled.foodEntryId } : {}),
      id,
      key: '',
      tripId,
      dayId,
      order: orderFor(others, draft.start),
      ...(draft.type === 'lodging' ? { lodging: { checkIn: day.date, ...draft.lodging } } : {}),
    } as Item);
    if (!it.place && (it.type === 'spot' || it.type === 'lodging')) it.place = { name: it.title };
    await db.items.put(it);
    await renumberDay(dayId);
    await afterEdit(tripId);

    if (donor) {
      const saved = await db.items.get(id);
      const donorState = await db.itemStates.get([tripId, donor.key]);
      if (saved && donorState?.checked?.length) {
        await db.itemStates.put({
          tripId,
          itemKey: saved.key,
          status: 'todo',
          checked: [...donorState.checked],
          updatedAt: now(),
        });
      }
    }
  });
  return id;
}

/** 删除一项：完成状态一起删；证明和账本只解除关联，不删除 */
export async function deleteItem(itemId: string): Promise<void> {
  let deletedTripId: string | undefined;
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const it = await db.items.get(itemId);
    if (!it) return;
    deletedTripId = it.tripId;
    const ts = now();
    await db.items.delete(itemId);
    await db.itemStates.delete([it.tripId, it.key]);
    for (const d of await db.docs.where('tripId').equals(it.tripId).toArray()) {
      if (d.itemKeys.includes(it.key)) await db.docs.update(d.id, { itemKeys: d.itemKeys.filter((k) => k !== it.key), updatedAt: ts });
    }
    for (const e of await db.expenses.where('tripId').equals(it.tripId).toArray()) {
      if (e.itemKey === it.key) await db.expenses.update(e.id, { itemKey: undefined, updatedAt: ts });
    }
    await renumberDay(it.dayId);
    await afterEdit(it.tripId);
  });
  if (deletedTripId) recordDeletion(deletedTripId, 'item', itemId);
}

/** 在同一天里上移 / 下移 */
export async function moveItem(itemId: string, dir: -1 | 1): Promise<void> {
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const it = await db.items.get(itemId);
    if (!it) return;
    const its = (await db.items.where('dayId').equals(it.dayId).toArray()).sort((a, b) => a.order - b.order);
    const i = its.findIndex((x) => x.id === itemId);
    const j = i + dir;
    if (j < 0 || j >= its.length) return;
    [its[i], its[j]] = [its[j], its[i]];
    await db.items.bulkPut(its.map((x, n) => ({ ...x, order: n })));
    await afterEdit(it.tripId);
  });
}

export async function updateDay(dayId: string, patch: { title?: string; city?: string; note?: string }): Promise<void> {
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const d = await db.days.get(dayId);
    if (!d) return;
    const next = { ...d };
    if (patch.city !== undefined && patch.city.trim()) next.city = patch.city.trim();
    for (const k of ['title', 'note'] as const) {
      if (patch[k] === undefined) continue;
      const v = patch[k]!.trim();
      if (v) next[k] = v;
      else delete next[k];
    }
    await db.days.put(next);
    await afterEdit(d.tripId);
  });
}

/** 用 AI 修改后的单日草稿替换这一天（不动其他天；同 key 的项目自动保留照片、排版、参考链接、关联机位/美食和预算） */
export async function replaceDayItems(
  tripId: string,
  dayId: string,
  draft: { title?: string; city?: string; note?: string; items: Omit<Item, 'id' | 'tripId' | 'dayId'>[] },
): Promise<void> {
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const day = await db.days.get(dayId);
    if (!day || day.tripId !== tripId) return;

    const nextDay: Day = {
      ...day,
      city: draft.city?.trim() || day.city,
    };
    if (draft.title?.trim()) nextDay.title = draft.title.trim();
    else delete nextDay.title;
    if (draft.note?.trim()) nextDay.note = draft.note.trim();
    else delete nextDay.note;
    await db.days.put(nextDay);

    const oldItems = await db.items.where('dayId').equals(dayId).toArray();
    const oldByKey = new Map(oldItems.map((it) => [it.key, it]));
    await db.items.bulkDelete(oldItems.map((it) => it.id));

    const usedIds = new Set<string>();
    const usedKeys = new Set<string>();
    const nextItems: Item[] = draft.items.map((raw, idx) => {
      const key = makeItemKey(nextDay.date, raw.type, raw.title, usedKeys);
      const prev = oldByKey.get(key);
      const id = prev && !usedIds.has(prev.id) ? prev.id : uuid();
      usedIds.add(id);
      const merged: Item = {
        ...raw,
        id,
        tripId,
        dayId,
        key,
        order: idx,
        ...(raw.budget === undefined && prev?.budget !== undefined ? { budget: prev.budget } : {}),
        ...(prev?.photos?.length ? { photos: prev.photos } : {}),
        ...(prev?.photos?.length && prev.photoLayout ? { photoLayout: prev.photoLayout } : {}),
        ...(prev?.links?.length ? { links: prev.links } : {}),
        ...(prev?.photoThemeId ? { photoThemeId: prev.photoThemeId } : {}),
        ...(prev?.foodEntryId ? { foodEntryId: prev.foodEntryId } : {}),
      };
      return cleanItem(merged);
    });
    if (nextItems.length) await db.items.bulkPut(nextItems);
    await afterEdit(tripId);
  });
}

export async function updateTripInfo(tripId: string, patch: { title?: string; destination?: string }): Promise<void> {
  await db.transaction('rw', EDIT_TABLES(), async () => {
    const t = await db.trips.get(tripId);
    if (!t) return;
    const next = { ...t };
    if (patch.title?.trim()) next.title = patch.title.trim();
    if (patch.destination !== undefined) {
      if (patch.destination.trim()) next.destination = patch.destination.trim();
      else delete next.destination;
    }
    await db.trips.put(next);
    await afterEdit(tripId);
  });
}

/** 仅保存 Landing 航班卡配置，不修改行程项目、出发日期或其他设置。 */
export async function setFlightCountdown(tripId: string, value: import('../domain/types').FlightCountdownSettings): Promise<void> {
  if (!validFlightSettings(value)) throw new Error('请检查国家、时区及起飞时间，回程必须晚于去程。');
  const updated = await db.trips.update(tripId, { flightCountdown: value, updatedAt: now() });
  if (!updated) throw new Error('旅程已不存在，无法保存。');
}

/** Flight-card photos use the existing blob table; deterministic keys survive reimport. */
export function flightBackgroundKey(tripId: string, side: 'origin' | 'destination'): string {
  return `flight-background:${tripId}:${side}`;
}
export async function setFlightBackground(tripId: string, side: 'origin' | 'destination', blob: Blob | null): Promise<void> {
  if (blob && (!blob.type.startsWith('image/') || blob.type === 'image/svg+xml' || !blob.size || blob.size > 20 * 1024 * 1024)) throw new Error('请选择 20 MB 以内的有效照片。');
  // Materialize file-backed data before the transaction (Safari cannot always persist picked File handles).
  const photo = blob ? new Blob([await blob.arrayBuffer()], { type: blob.type }) : null;
  await db.transaction('rw', db.trips, db.blobs, async () => {
    if (!await db.trips.get(tripId)) throw new Error('旅程已不存在，无法保存。');
    const key = flightBackgroundKey(tripId, side);
    if (photo) await db.blobs.put({ key, blob: photo });
    else await db.blobs.delete(key);
  });
}
