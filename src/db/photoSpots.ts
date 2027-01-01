// 2026-12-09 拍照打卡机位专区的数据存取（主题、机位、自定义分类、已拍打卡与成品照）
import { db } from './schema';
import { uuid } from './uuid';
import { requestPersist } from './repo';
import {
  categoriesOfTrip,
  type PhotoSpot,
  type PhotoSpotCategory,
  type PhotoSpotDraft,
  type PhotoTheme,
  type PhotoThemeDraft,
} from '../domain/photoSpots';
import { recordDeletion, recordDeletions } from '../cloud/tombstones';

const now = () => new Date().toISOString();
const trim = (s: string | undefined) => {
  const v = s?.trim();
  return v || undefined;
};

/** 保存自定义分类（增、改名、删） */
export async function savePhotoCategories(tripId: string, categories: PhotoSpotCategory[]): Promise<void> {
  const cleaned: PhotoSpotCategory[] = [];
  const seen = new Set<string>();
  for (const c of categories) {
    const key = c.key.trim() || `cat_${uuid().slice(0, 6)}`;
    const label = c.label.trim();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    cleaned.push({ key, label });
  }
  if (!cleaned.length) throw new Error('至少保留一个分类');
  await db.trips.update(tripId, { photoCategories: cleaned, updatedAt: now() });
}

export async function addPhotoTheme(tripId: string, draft: PhotoThemeDraft): Promise<string> {
  const name = draft.name.trim();
  if (!name) throw new Error('请填写主题名称');
  const trip = await db.trips.get(tripId);
  const cats = categoriesOfTrip(trip?.photoCategories);
  const category = draft.category.trim() || cats[0].key;
  const id = uuid();
  await db.transaction('rw', db.photoThemes, async () => {
    const all = await db.photoThemes.where('tripId').equals(tripId).toArray();
    const order = all.reduce((m, t) => Math.max(m, t.order), -1) + 1;
    const ts = now();
    const theme: PhotoTheme = {
      id,
      tripId,
      name,
      category,
      ...(trim(draft.area) ? { area: trim(draft.area) } : {}),
      ...(trim(draft.coverKey) ? { coverKey: trim(draft.coverKey) } : {}),
      ...(trim(draft.address) ? { address: trim(draft.address) } : {}),
      ...(trim(draft.note) ? { note: trim(draft.note) } : {}),
      order,
      createdAt: ts,
      updatedAt: ts,
    };
    await db.photoThemes.put(theme);
  });
  requestPersist();
  return id;
}

export async function updatePhotoTheme(id: string, patch: Partial<PhotoThemeDraft>): Promise<void> {
  const cur = await db.photoThemes.get(id);
  if (!cur) throw new Error('这个主题已经被删除');
  const next: PhotoTheme = {
    ...cur,
    name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
    category: patch.category !== undefined ? patch.category.trim() || cur.category : cur.category,
    updatedAt: now(),
  };
  if (patch.area !== undefined) {
    if (patch.area.trim()) next.area = patch.area.trim();
    else delete next.area;
  }
  if (patch.coverKey !== undefined) {
    if (patch.coverKey) next.coverKey = patch.coverKey;
    else delete next.coverKey;
  }
  if (patch.address !== undefined) {
    if (patch.address.trim()) next.address = patch.address.trim();
    else delete next.address;
  }
  if (patch.note !== undefined) {
    if (patch.note.trim()) next.note = patch.note.trim();
    else delete next.note;
  }
  await db.photoThemes.put(next);
}

/** 删除主题（同时删除其下的全部机位，并解除日程项对该主题的关联） */
export async function deletePhotoTheme(id: string): Promise<void> {
  let deletedTripId: string | undefined;
  let deletedSpotIds: string[] = [];
  await db.transaction('rw', [db.photoThemes, db.photoSpots, db.items], async () => {
    const cur = await db.photoThemes.get(id);
    if (!cur) return;
    deletedTripId = cur.tripId;
    const spots = await db.photoSpots.where('themeId').equals(id).toArray();
    deletedSpotIds = spots.map((s) => s.id);
    await db.photoSpots.where('themeId').equals(id).delete();
    await db.photoThemes.delete(id);
    const linked = await db.items.where('tripId').equals(cur.tripId).toArray();
    for (const it of linked) {
      if (it.photoThemeId === id) {
        const { photoThemeId: _p, ...rest } = it;
        void _p;
        await db.items.put(rest);
      }
    }
  });
  if (deletedTripId) {
    recordDeletion(deletedTripId, 'photoTheme', id);
    if (deletedSpotIds.length) recordDeletions(deletedTripId, 'photoSpot', deletedSpotIds);
  }
}

function cleanSpotDraft(d: Partial<PhotoSpotDraft>): Partial<PhotoSpotDraft> {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return {
    name: trim(d.name),
    refPhotoKey: trim(d.refPhotoKey),
    shotPhotoKey: trim(d.shotPhotoKey),
    shot: d.shot ? true : undefined,
    address: trim(d.address),
    lat: num(d.lat),
    lng: num(d.lng),
    bestTime: d.bestTime,
    timeNote: trim(d.timeNote),
    standingTip: trim(d.standingTip),
    focal: trim(d.focal),
    poseTip: trim(d.poseTip),
    ticketNote: trim(d.ticketNote),
  };
}

export async function addPhotoSpot(tripId: string, themeId: string, draft: Partial<PhotoSpotDraft>): Promise<string> {
  const d = cleanSpotDraft(draft);
  if (!d.name) throw new Error('请填写机位名称');
  const id = uuid();
  await db.transaction('rw', db.photoSpots, async () => {
    const all = await db.photoSpots.where('themeId').equals(themeId).toArray();
    const order = all.reduce((m, s) => Math.max(m, s.order), -1) + 1;
    const ts = now();
    const spot: PhotoSpot = {
      id,
      tripId,
      themeId,
      name: d.name!,
      ...(d.refPhotoKey ? { refPhotoKey: d.refPhotoKey } : {}),
      ...(d.shotPhotoKey ? { shotPhotoKey: d.shotPhotoKey } : {}),
      ...(d.shot ? { shot: true } : {}),
      ...(d.address ? { address: d.address } : {}),
      ...(d.lat !== undefined && d.lng !== undefined ? { lat: d.lat, lng: d.lng } : {}),
      ...(d.bestTime ? { bestTime: d.bestTime } : {}),
      ...(d.timeNote ? { timeNote: d.timeNote } : {}),
      ...(d.standingTip ? { standingTip: d.standingTip } : {}),
      ...(d.focal ? { focal: d.focal } : {}),
      ...(d.poseTip ? { poseTip: d.poseTip } : {}),
      ...(d.ticketNote ? { ticketNote: d.ticketNote } : {}),
      order,
      createdAt: ts,
      updatedAt: ts,
    };
    await db.photoSpots.put(spot);
  });
  requestPersist();
  return id;
}

export async function addPhotoSpotsBatch(tripId: string, themeId: string, drafts: PhotoSpotDraft[]): Promise<number> {
  const cleaned = drafts.map(cleanSpotDraft).filter((d) => !!d.name);
  if (!cleaned.length) return 0;
  await db.transaction('rw', db.photoSpots, async () => {
    const all = await db.photoSpots.where('themeId').equals(themeId).toArray();
    let order = all.reduce((m, s) => Math.max(m, s.order), -1) + 1;
    const ts = now();
    for (const d of cleaned) {
      await db.photoSpots.put({
        id: uuid(),
        tripId,
        themeId,
        name: d.name!,
        ...(d.address ? { address: d.address } : {}),
        ...(d.bestTime ? { bestTime: d.bestTime } : {}),
        ...(d.timeNote ? { timeNote: d.timeNote } : {}),
        ...(d.standingTip ? { standingTip: d.standingTip } : {}),
        ...(d.focal ? { focal: d.focal } : {}),
        ...(d.poseTip ? { poseTip: d.poseTip } : {}),
        ...(d.ticketNote ? { ticketNote: d.ticketNote } : {}),
        order: order++,
        createdAt: ts,
        updatedAt: ts,
      });
    }
  });
  requestPersist();
  return cleaned.length;
}

export async function updatePhotoSpot(id: string, patch: Partial<PhotoSpotDraft>): Promise<void> {
  const cur = await db.photoSpots.get(id);
  if (!cur) throw new Error('这个机位已经被删除');
  const merged = cleanSpotDraft({ ...cur, ...patch });
  if (!merged.name) throw new Error('请填写机位名称');
  const next: PhotoSpot = {
    id: cur.id,
    tripId: cur.tripId,
    themeId: cur.themeId,
    name: merged.name,
    ...(merged.refPhotoKey ? { refPhotoKey: merged.refPhotoKey } : {}),
    ...(merged.shotPhotoKey ? { shotPhotoKey: merged.shotPhotoKey } : {}),
    ...(merged.shot ? { shot: true } : {}),
    ...(merged.address ? { address: merged.address } : {}),
    ...(merged.lat !== undefined && merged.lng !== undefined ? { lat: merged.lat, lng: merged.lng } : {}),
    ...(merged.bestTime ? { bestTime: merged.bestTime } : {}),
    ...(merged.timeNote ? { timeNote: merged.timeNote } : {}),
    ...(merged.standingTip ? { standingTip: merged.standingTip } : {}),
    ...(merged.focal ? { focal: merged.focal } : {}),
    ...(merged.poseTip ? { poseTip: merged.poseTip } : {}),
    ...(merged.ticketNote ? { ticketNote: merged.ticketNote } : {}),
    order: cur.order,
    createdAt: cur.createdAt,
    updatedAt: now(),
  };
  await db.photoSpots.put(next);
}

export async function togglePhotoSpotShot(id: string, shot: boolean): Promise<void> {
  const cur = await db.photoSpots.get(id);
  if (!cur) return;
  const next = { ...cur, updatedAt: now() };
  if (shot) next.shot = true;
  else delete next.shot;
  await db.photoSpots.put(next);
}

/** 上传或移除「自己拍的成品照」；上传成品照时自动勾选已拍打卡 */
export async function setPhotoSpotShotPhoto(id: string, shotPhotoKey: string | undefined): Promise<void> {
  const cur = await db.photoSpots.get(id);
  if (!cur) return;
  const next: PhotoSpot = { ...cur, updatedAt: now() };
  if (shotPhotoKey) {
    next.shotPhotoKey = shotPhotoKey;
    next.shot = true;
  } else {
    delete next.shotPhotoKey;
  }
  await db.photoSpots.put(next);
}

export async function deletePhotoSpot(id: string): Promise<void> {
  const cur = await db.photoSpots.get(id);
  await db.photoSpots.delete(id);
  if (cur?.tripId) recordDeletion(cur.tripId, 'photoSpot', id);
}
