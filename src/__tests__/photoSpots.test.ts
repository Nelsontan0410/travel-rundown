import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import {
  exportTripPackage,
  restoreBackupDetailed,
  saveImport,
  saveItemPhoto,
  updateItem,
} from '../db/repo';
import {
  addPhotoSpot,
  addPhotoSpotsBatch,
  addPhotoTheme,
  deletePhotoTheme,
  savePhotoCategories,
  setPhotoSpotShotPhoto,
  togglePhotoSpotShot,
} from '../db/photoSpots';
import { addFoodEntry, deleteFoodEntry } from '../db/food';
import {
  categoriesOfTrip,
  DEFAULT_PHOTO_CATEGORIES,
  linkSourceLabel,
  navUrlForSpot,
  parsePhotoSpotImport,
} from '../domain/photoSpots';
import { parseMd } from '../importer/parseMd';
import { buildSnapshot, diffSnapshots } from '../cloud/snapshot';

const SAMPLE_MD = `# 东京拍照之旅
- 出发：2026-10-10
- 时区：Asia/Tokyo

## Day 1 · 2026-10-10 · 东京

### 08:00 浅草寺
- 类型：景点
- 地点：浅草寺
`;

async function resetDb() {
  await db.delete();
  await db.open();
}

describe('拍照打卡机位专区 & 日程参考链接', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('分类默认 5 类，支持增改与持久化', async () => {
    const tripId = await saveImport(parseMd(SAMPLE_MD), SAMPLE_MD);
    const t0 = (await db.trips.get(tripId))!;
    expect(categoriesOfTrip(t0.photoCategories)).toHaveLength(DEFAULT_PHOTO_CATEGORIES.length);

    const custom = [
      { key: 'landmark', label: '经典地标' },
      { key: 'sakura', label: '樱花季限定' },
    ];
    await savePhotoCategories(tripId, custom);
    const t1 = (await db.trips.get(tripId))!;
    expect(categoriesOfTrip(t1.photoCategories)).toEqual(custom);
  });

  it('主题 -> 多机位层级、已拍打卡与成品照对比持久化、删除主题级联清理', async () => {
    const tripId = await saveImport(parseMd(SAMPLE_MD), SAMPLE_MD);
    const item = (await db.items.where('tripId').equals(tripId).toArray())[0];
    expect(item).toBeDefined();

    const themeId = await addPhotoTheme(tripId, { name: '浅草寺', category: 'landmark', address: '东京都台东区浅草' });
    await updateItem(item.id, { photoThemeId: themeId });

    const refKey = await saveItemPhoto(new Blob(['ref-img'], { type: 'image/jpeg' }));
    const shotKey = await saveItemPhoto(new Blob(['shot-img'], { type: 'image/jpeg' }));

    const spot1 = await addPhotoSpot(tripId, themeId, {
      name: '雷门大灯笼',
      refPhotoKey: refKey,
      bestTime: 'dawn',
      focal: '0.5x 广角',
      standingTip: '马路对面仰拍',
    });
    const spot2 = await addPhotoSpot(tripId, themeId, { name: '五重塔侧拍', bestTime: 'sunset' });

    await togglePhotoSpotShot(spot1, true);
    expect((await db.photoSpots.get(spot1))?.shot).toBe(true);

    await setPhotoSpotShotPhoto(spot2, shotKey);
    const saved2 = (await db.photoSpots.get(spot2))!;
    expect(saved2.shot).toBe(true);
    expect(saved2.shotPhotoKey).toBe(shotKey);

    await deletePhotoTheme(themeId);
    expect(await db.photoThemes.get(themeId)).toBeUndefined();
    expect(await db.photoSpots.where('themeId').equals(themeId).count()).toBe(0);
    expect((await db.items.get(item.id))?.photoThemeId).toBeUndefined();
  });

  it('AI 批量解析与导入机位', async () => {
    const tripId = await saveImport(parseMd(SAMPLE_MD), SAMPLE_MD);
    const themeId = await addPhotoTheme(tripId, { name: '浅草寺', category: 'landmark' });
    const aiOut = `好的，以下是机位：
\`\`\`json
[
  { "name": "雷门正面", "bestTime": "dawn", "focal": "1x 标准", "standingTip": "早7点前到" },
  { "name": "文化观光中心8楼", "bestTime": "sunset", "focal": "2x 人像", "ticketNote": "免费" }
]
\`\`\``;
    const parsed = parsePhotoSpotImport(aiOut);
    expect(parsed.error).toBeUndefined();
    expect(parsed.spots).toHaveLength(2);
    const n = await addPhotoSpotsBatch(tripId, themeId, parsed.spots);
    expect(n).toBe(2);
    expect(await db.photoSpots.where('themeId').equals(themeId).count()).toBe(2);
  });

  it('链接来源识别与导航地图自动切换', () => {
    expect(linkSourceLabel('https://www.xiaohongshu.com/explore/123')).toBe('小红书');
    expect(linkSourceLabel('https://xhslink.com/a/abc')).toBe('小红书');
    expect(linkSourceLabel('https://www.instagram.com/p/xyz')).toBe('Instagram');
    expect(linkSourceLabel('https://youtu.be/abc')).toBe('YouTube');
    expect(linkSourceLabel('https://example.com/guide')).toBe('example');

    const cn = navUrlForSpot({ name: '外滩', address: '上海市黄浦区中山东一路' });
    expect(cn?.url).toContain('amap.com');

    const jp = navUrlForSpot({ name: '雷门', address: 'Tokyo Asakusa' });
    expect(jp?.url).toContain('google.com/maps');
  });

  it('日程参考链接与拍照主题在重新导入 MD、备份还原和云端快照中完整保留', async () => {
    const tripId = await saveImport(parseMd(SAMPLE_MD), SAMPLE_MD);
    const item = (await db.items.where('tripId').equals(tripId).toArray())[0];
    const linkPhotoKey = await saveItemPhoto(new Blob(['xhs-cover'], { type: 'image/jpeg' }));
    const themeId = await addPhotoTheme(tripId, { name: '浅草寺', category: 'landmark' });
    const spotId = await addPhotoSpot(tripId, themeId, { name: '雷门', bestTime: 'dawn' });

    await updateItem(item.id, {
      photoThemeId: themeId,
      links: [{ id: 'l1', title: '浅草寺隐藏机位合集', url: 'https://www.xiaohongshu.com/explore/abc', photoKey: linkPhotoKey }],
    });

    // 重新导入同一份 MD，不应冲掉参考链接和关联主题
    await saveImport(parseMd(SAMPLE_MD), SAMPLE_MD, tripId);
    const afterReimport = (await db.items.where('tripId').equals(tripId).toArray())[0];
    expect(afterReimport.photoThemeId).toBe(themeId);
    expect(afterReimport.links).toHaveLength(1);
    expect(afterReimport.links?.[0].photoKey).toBe(linkPhotoKey);

    // 快照差异能识别新增的机位主题与机位
    const trip = (await db.trips.get(tripId))!;
    const days = await db.days.where('tripId').equals(tripId).toArray();
    const items = await db.items.where('tripId').equals(tripId).toArray();
    const themes = await db.photoThemes.where('tripId').equals(tripId).toArray();
    const spots = await db.photoSpots.where('tripId').equals(tripId).toArray();
    const snap0 = buildSnapshot(trip, days, items, [], () => undefined);
    const snap1 = buildSnapshot(trip, days, items, [], () => undefined, undefined, undefined, { themes, spots });
    const diff = diffSnapshots(snap0, snap1);
    expect(diff.photos?.some((x) => x.includes('浅草寺'))).toBe(true);
    expect(diff.photos?.some((x) => x.includes('雷门'))).toBe(true);

    // 单旅程备份并还原到空库
    const pkg = await exportTripPackage(tripId, { attachments: true });
    await resetDb();
    await restoreBackupDetailed(pkg);
    const restoredItem = (await db.items.toArray())[0];
    expect(restoredItem.links?.[0].title).toBe('浅草寺隐藏机位合集');
    expect(await db.blobs.get(linkPhotoKey)).toBeDefined();
    expect(await db.photoThemes.get(themeId)).toBeDefined();
    expect(await db.photoSpots.get(spotId)).toBeDefined();
  });

  it('餐饮关联美食专区：保存、重新导入 MD 保留、删除美食级联清理', async () => {
    const md = `# 东京之旅
- 日期: 2026-10-10 ~ 2026-10-11
- 出发地时区: Asia/Singapore
- 目的地: 日本

## Day 1 | 2026-10-10 | 东京 | Asia/Tokyo

### [spot] 09:00 浅草寺

### [meal] 12:30 博多风龙拉面
`;
    const tripId = await saveImport(parseMd(md), md);
    const items = await db.items.where('tripId').equals(tripId).toArray();
    const meal = items.find((x) => x.type === 'meal')!;
    expect(meal).toBeDefined();

    const foodId = await addFoodEntry(tripId, {
      name: '豚骨拉面',
      category: 'main',
      restaurantName: '博多风龙',
      address: '东京都千代田区外神田',
    });

    await updateItem(meal.id, { foodEntryId: foodId });
    expect((await db.items.get(meal.id))?.foodEntryId).toBe(foodId);

    // 重新导入 MD 保留餐饮的 foodEntryId
    await saveImport(parseMd(md), md, tripId);
    const mAfter = (await db.items.where('tripId').equals(tripId).toArray()).find((x) => x.type === 'meal')!;
    expect(mAfter.foodEntryId).toBe(foodId);

    // 删除美食后，关联的 foodEntryId 自动清理
    await deleteFoodEntry(foodId);
    expect((await db.items.get(mAfter.id))?.foodEntryId).toBeUndefined();
  });
});
