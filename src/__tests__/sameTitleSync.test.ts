import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/schema';
import {
  addItem,
  appendItemPhotos,
  removeItemPhoto,
  saveImport,
  setItemChecked,
  setItemStatus,
  updateItem,
} from '../db/repo';
import { parseMd } from '../importer/parseMd';

const TRIP_A_MD = `# 东京之旅 A
- 日期: 10-01-2027 ~ 12-01-2027
- 出发地时区: Asia/Singapore
- 目的地: 日本

## Day 1 | 10-01-2027 | 东京 | Asia/Tokyo

### [meal] 08:00-08:30 早餐 (Lawson)
- 餐别: 早餐
- 地点: Lawson 浅草店
- 地址: 东京都台东区浅草1-1
- 必吃: 炸鸡君；蛋沙拉三明治
- 备注: 顺路买咖啡

## Day 2 | 11-01-2027 | 东京 | Asia/Tokyo

### [meal] 07:30-08:00 早餐 (Lawson)
- 餐别: 早餐
- 地点: Lawson 新宿店
- 地址: 东京都新宿区3-3

## Day 3 | 12-01-2027 | 东京 | Asia/Tokyo

### [meal] 09:00-09:30 咖啡厅早餐
- 餐别: 早餐
- 地点: 银座咖啡店
`;

const TRIP_B_MD = `# 大阪之旅 B
- 日期: 20-01-2027 ~ 20-01-2027
- 出发地时区: Asia/Singapore
- 目的地: 日本

## Day 1 | 20-01-2027 | 大阪 | Asia/Tokyo

### [meal] 08:00-08:30 早餐 (Lawson)
- 餐别: 早餐
- 地点: Lawson 难波店
`;

describe('同旅程同名主题自动同步', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('修改共享字段（照片、必吃清单及勾选、备注、关联美食）同步到同旅程同名卡片，本地字段与跨旅程隔离', async () => {
    const tripA = await saveImport(parseMd(TRIP_A_MD), TRIP_A_MD);
    const tripB = await saveImport(parseMd(TRIP_B_MD), TRIP_B_MD);

    const itemsA = await db.items.where('tripId').equals(tripA).toArray();
    const lawson1 = itemsA.find((i) => i.place?.name === 'Lawson 浅草店')!;
    const lawson2 = itemsA.find((i) => i.place?.name === 'Lawson 新宿店')!;
    const lawsonB = (await db.items.where('tripId').equals(tripB).toArray())[0];

    // 1) 在卡片 1 上修改共享字段：增删照片、修改备注、关联美食、必吃清单与勾选
    await appendItemPhotos(lawson1.id, ['cloud:p1', 'cloud:p2']);
    await removeItemPhoto(lawson1.id, 'cloud:p1');
    await updateItem(lawson1.id, {
      note: '必买热拿铁和炸鸡君',
      mustDo: ['炸鸡君', '蛋沙拉三明治', '布丁'],
      foodEntryId: 'food-lawson-1',
    });
    await setItemChecked(tripA, lawson1.key, ['炸鸡君']);

    // 2) 在卡片 1 上修改本地字段：时间、门店地址、标记完成
    await updateItem(lawson1.id, {
      start: '08:15',
      place: { name: 'Lawson 浅草雷门店', address: '浅草新地址' },
    });
    await setItemStatus(tripA, lawson1.key, 'done');

    const l1 = (await db.items.get(lawson1.id))!;
    const l2 = (await db.items.get(lawson2.id))!;
    const lB = (await db.items.get(lawsonB.id))!;

    // 同旅程同名卡片 2 共享字段全部同步
    expect(l2.photos).toEqual(['cloud:p2']);
    expect(l2.note).toBe('必买热拿铁和炸鸡君');
    expect(l2.mustDo).toEqual(['炸鸡君', '蛋沙拉三明治', '布丁']);
    expect(l2.foodEntryId).toBe('food-lawson-1');

    // 勾选同步，但各自完成状态独立
    const st1 = await db.itemStates.get([tripA, l1.key]);
    const st2 = await db.itemStates.get([tripA, l2.key]);
    expect(st1?.checked).toEqual(['炸鸡君']);
    expect(st2?.checked).toEqual(['炸鸡君']);
    expect(st1?.status).toBe('done');
    expect(st2?.status).toBe('todo');

    // 卡片 2 的本地字段完全不受卡片 1 影响
    expect(l2.start).toBe('07:30');
    expect(l2.place?.name).toBe('Lawson 新宿店');
    expect(l2.place?.address).toBe('东京都新宿区3-3');

    // 不同旅程 B 的同名卡片完全不受影响
    expect(lB.photos).toBeUndefined();
    expect(lB.note).toBeUndefined();
    expect(lB.foodEntryId).toBeUndefined();
  });

  it('新建同名卡片（含首尾空格）自动带入共享字段和勾选，不覆盖新建卡片的时间与地址', async () => {
    const tripA = await saveImport(parseMd(TRIP_A_MD), TRIP_A_MD);
    const days = (await db.days.where('tripId').equals(tripA).toArray()).sort((a, b) => a.index - b.index);
    const lawson1 = (await db.items.where('tripId').equals(tripA).toArray()).find((i) => i.place?.name === 'Lawson 浅草店')!;

    await updateItem(lawson1.id, {
      photos: ['cloud:guide1'],
      note: '攻略备注',
      foodEntryId: 'food-lawson-1',
    });
    await setItemChecked(tripA, lawson1.key, ['蛋沙拉三明治']);

    // Day 3 新建同名（带前后空格）
    const newId = await addItem(tripA, days[2].id, {
      type: 'meal',
      title: '  早餐 (Lawson)  ',
      start: '07:00',
      place: { name: 'Lawson 银座店', address: '银座地址' },
    });

    const created = (await db.items.get(newId))!;
    expect(created.photos).toEqual(['cloud:guide1']);
    expect(created.mustDo).toEqual(['炸鸡君', '蛋沙拉三明治']);
    expect(created.note).toBe('攻略备注');
    expect(created.foodEntryId).toBe('food-lawson-1');
    // 本地字段保留新建时填的值
    expect(created.start).toBe('07:00');
    expect(created.place?.name).toBe('Lawson 银座店');
    expect(created.place?.address).toBe('银座地址');
    const st = await db.itemStates.get([tripA, created.key]);
    expect(st?.checked).toEqual(['蛋沙拉三明治']);
    expect(st?.status).toBe('todo');
  });

  it('改名并入已有同名组自动带入共享字段；改名为其他名称则解绑且不影响原组', async () => {
    const tripA = await saveImport(parseMd(TRIP_A_MD), TRIP_A_MD);
    const itemsA = await db.items.where('tripId').equals(tripA).toArray();
    const lawson1 = itemsA.find((i) => i.place?.name === 'Lawson 浅草店')!;
    const lawson2 = itemsA.find((i) => i.place?.name === 'Lawson 新宿店')!;
    const cafe3 = itemsA.find((i) => i.title === '咖啡厅早餐')!;

    await updateItem(lawson1.id, {
      photos: ['cloud:l-img'],
      note: 'Lawson 攻略',
      foodEntryId: 'food-lawson',
    });
    await setItemChecked(tripA, lawson1.key, ['炸鸡君']);

    // 把 Day 3「咖啡厅早餐」改名为「早餐 (Lawson)」→ 自动拉取共享字段，保留原时间/地址
    await updateItem(cafe3.id, { title: '早餐 (Lawson)' });
    const joined = (await db.items.get(cafe3.id))!;
    expect(joined.photos).toEqual(['cloud:l-img']);
    expect(joined.mustDo).toEqual(['炸鸡君', '蛋沙拉三明治']);
    expect(joined.note).toBe('Lawson 攻略');
    expect(joined.foodEntryId).toBe('food-lawson');
    expect(joined.start).toBe('09:00');
    expect(joined.place?.name).toBe('银座咖啡店');
    expect((await db.itemStates.get([tripA, joined.key]))?.checked).toEqual(['炸鸡君']);

    // 把 joined 改名为「7-11 早餐」并改备注 → 解绑，不影响原 Lawson 组
    await updateItem(joined.id, { title: '7-11 早餐', note: '7-11 专属备注' });
    const unlinked = (await db.items.get(joined.id))!;
    expect(unlinked.note).toBe('7-11 专属备注');
    expect((await db.items.get(lawson1.id))?.note).toBe('Lawson 攻略');
    expect((await db.items.get(lawson2.id))?.note).toBe('Lawson 攻略');
  });
});
