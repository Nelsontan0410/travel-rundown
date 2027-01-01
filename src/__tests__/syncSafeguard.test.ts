import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import { saveImport } from '../db/repo';
import { addFoodEntry, deleteFoodEntry } from '../db/food';
import { parseMd } from '../importer/parseMd';
import { setBackend } from '../cloud/backend';
import { fakeCloud, type FakeCloud } from './cloudFake';
import { applyUpdate, enableSync, listCloudVersions, publishUpdate, restoreCloudVersion } from '../cloud/sync';
import { detectSuspiciousWipe } from '../cloud/session';
import { recordDeletion, resetTombstones } from '../cloud/tombstones';
import type { TripSnapshot } from '../cloud/snapshot';

const MD = `# 关西测试
- 出发：2026-10-01
- 目的地：大阪

## Day 1 · 10/1 · 大阪
### [spot] 09:00 大阪城
- 地址：大阪城
`;

const food = (name: string) => ({
  name,
  category: 'main' as const,
  restaurantName: `${name}本店`,
  address: '大阪市中央区',
});

describe('sync safeguard: tombstones, union merge, wipe guard, and version restore', () => {
  let cloud: FakeCloud;

  beforeEach(async () => {
    await db.delete();
    await db.open();
    resetTombstones();
    cloud = fakeCloud();
    cloud.as('phone');
    setBackend(cloud);
    await cloud.signUpEmail('owner@test.com', '123456');
  });

  it('空表或未明确删除的缺失记录，合并时不会误删云端美食', async () => {
    const tripId = await saveImport(parseMd(MD), MD, 'new');
    await addFoodEntry(tripId, food('一兰拉面'));
    await addFoodEntry(tripId, food('蟹道乐'));
    await enableSync(tripId, '主用户');

    // 模拟设备 B：本机有旧基准但 foodEntries 被异常清空（没有点过删除）
    await db.foodEntries.clear();
    // 云端发布了一个新版本（仍包含 2 道美食）
    const v1 = (await cloud.fetchVersion(tripId, 1))!;
    await applyUpdate(tripId, { ...v1, version: 2 }, {}, { role: 'owner' });

    const after = await db.foodEntries.where('tripId').equals(tripId).toArray();
    expect(after.map((f) => f.name).sort()).toEqual(['一兰拉面', '蟹道乐']);
  });

  it('用户明确点击 deleteFoodEntry 后，合并会尊重该删除', async () => {
    const tripId = await saveImport(parseMd(MD), MD, 'new');
    const id1 = await addFoodEntry(tripId, food('一兰拉面'));
    await addFoodEntry(tripId, food('蟹道乐'));
    await enableSync(tripId, '主用户');

    // 明确删除「一兰拉面」
    await deleteFoodEntry(id1);

    // 云端来了一个未修改「一兰拉面」的新版本
    const v1 = (await cloud.fetchVersion(tripId, 1))!;
    await applyUpdate(tripId, { ...v1, version: 2 }, {}, { role: 'owner' });

    const after = await db.foodEntries.where('tripId').equals(tripId).toArray();
    expect(after.map((f) => f.name)).toEqual(['蟹道乐']);
  });

  it('detectSuspiciousWipe：无明确删除记录的大面积清空会被拦截，明确删除则放行', () => {
    const base: TripSnapshot = {
      schema: 1,
      trip: { title: '测试', startDate: '2026-10-01', endDate: '2026-10-01', homeTz: 'Asia/Shanghai', destination: '大阪', translate: { app: 'google-translate', from: 'auto', to: 'ja' } },
      days: [],
      items: [],
      docs: [],
      food: [
        { id: 'f1', name: '拉面', category: 'main', restaurantName: 'A', address: 'X', order: 0, createdAt: '' },
        { id: 'f2', name: '寿司', category: 'main', restaurantName: 'B', address: 'Y', order: 1, createdAt: '' },
      ],
    };
    const emptyNext: TripSnapshot = { ...base, food: undefined };

    // 没有 tombstone → 拦截
    expect(detectSuspiciousWipe('t1', base, emptyNext)).toBe('美食专区');

    // 记录明确删除 → 放行
    recordDeletion('t1', 'food', 'f1');
    recordDeletion('t1', 'food', 'f2');
    expect(detectSuspiciousWipe('t1', base, emptyNext)).toBeNull();
  });

  it('listCloudVersions 与 restoreCloudVersion 可以从历史版本单独恢复美食', async () => {
    const tripId = await saveImport(parseMd(MD), MD, 'new');
    await addFoodEntry(tripId, food('章鱼烧'));
    await addFoodEntry(tripId, food('大阪烧'));
    await enableSync(tripId, '主用户'); // v1: 2 foods

    // 模拟 v2 美食被清空
    await db.foodEntries.clear();
    await publishUpdate(tripId, '清空测试', false); // v2: 0 foods

    const { items } = await listCloudVersions(tripId);
    expect(items.length).toBe(2);
    expect(items[0].version).toBe(2);
    expect(items[0].foodCount).toBe(0);
    expect(items[1].version).toBe(1);
    expect(items[1].foodCount).toBe(2);

    const res = await restoreCloudVersion(tripId, 1, 'food');
    expect(res.message).toContain('2 道美食');
    const restored = await db.foodEntries.where('tripId').equals(tripId).toArray();
    expect(restored.map((f) => f.name).sort()).toEqual(['大阪烧', '章鱼烧']);
  });
});
