// 2026-12-09：行程详情精简（去掉冗余「餐饮信息」）+ 行程项多张照片（重新导入保留、旅行包备份、主用户发布与同伴建议同步）
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import md from '../../qa/sample-v2.md?raw';
import { parseMd } from '../importer/parseMd';
import { diffImport, flattenParsed } from '../importer/diff';
import { db } from '../db/schema';
import {
  appendItemPhotos,
  deleteTrip,
  exportTripPackage,
  loadDiffOld,
  removeItemPhoto,
  restoreBackupDetailed,
  saveImport,
  saveItemPhoto,
  tripPackageInfo,
} from '../db/repo';
import { typeInfo } from '../domain/rules';
import { setBackend } from '../cloud/backend';
import { applyUpdate, enableSync, joinWithCode, pendingChanges, publishUpdate } from '../cloud/sync';
import { decide, myLocalChanges, revertLocal, submitSuggestion } from '../cloud/suggest';
import { fakeCloud, type FakeCloud } from './cloudFake';
import type { Item } from '../domain/types';

const devices = new Map<string, Record<string, unknown[]>>();
async function useDevice(name: string) {
  const cur = (globalThis as { __devPhoto?: string }).__devPhoto;
  if (cur) {
    const dump: Record<string, unknown[]> = {};
    for (const t of db.tables) dump[t.name] = await t.toArray();
    devices.set(cur, dump);
  }
  for (const t of db.tables) await t.clear();
  const next = devices.get(name);
  if (next) for (const t of db.tables) await t.bulkPut(next[t.name] as never[]);
  (globalThis as { __devPhoto?: string }).__devPhoto = name;
}

let cloud: FakeCloud;

beforeEach(async () => {
  devices.clear();
  (globalThis as { __devPhoto?: string }).__devPhoto = undefined;
  for (const t of db.tables) await t.clear();
  cloud = fakeCloud();
  setBackend(cloud);
});

const baseItem: Item = { id: '1', key: 'k', tripId: 't', dayId: 'd', order: 0, type: 'meal', title: '早餐 (Lawson)', meal: 'breakfast' };

describe('详情页餐饮信息精简', () => {
  it('餐饮项不再返回冗余的「餐饮信息」栏，航班 / 住宿 / 交通仍保留各自信息表', () => {
    expect(typeInfo(baseItem)).toBeNull();
    expect(typeInfo({ ...baseItem, type: 'flight', flight: { number: 'NH844' } })?.title).toBe('航班信息');
    expect(typeInfo({ ...baseItem, type: 'lodging', lodging: { roomType: '双人房' } })?.title).toBe('住宿信息');
    expect(typeInfo({ ...baseItem, type: 'transit', transit: { mode: 'JR' } })?.title).toBe('交通信息');
  });
});

describe('行程项多张照片：本机、重导、旅行包与清理', () => {
  it('添加、去重、移除照片；重新导入 MD 不丢照片且不误报改动', async () => {
    const tripId = await saveImport(parseMd(md), md);
    const meal = (await db.items.where('tripId').equals(tripId).toArray()).find((i) => i.type === 'meal')!;
    const p1 = await saveItemPhoto(new Blob(['LAWSON-EGG'], { type: 'image/jpeg' }), new Blob(['LAWSON-THUMB'], { type: 'image/jpeg' }));
    const p2 = await saveItemPhoto(new Blob(['LAWSON-MILK'], { type: 'image/jpeg' }));
    expect(p1).toMatch(/^cloud:[0-9a-f]{64}$/);

    await appendItemPhotos(meal.id, [p1, p2, p1]);
    expect((await db.items.get(meal.id))?.photos).toEqual([p1, p2]);
    const { updateItem } = await import('../db/repo');
    await updateItem(meal.id, { photoLayout: { beside: 'note', side: 'left', size: 'full', scale: 45 } });
    expect((await db.items.get(meal.id))?.photoLayout).toEqual({ beside: 'note', side: 'left', size: 'full', scale: 45 });

    // 重新导入同一份 MD：不把照片和并排排版当成被删除的改动，且确认导入后照片和排版仍在
    const r2 = parseMd(md);
    const diff = diffImport(await loadDiffOld(tripId), flattenParsed(r2.days));
    expect(diff.changed).toEqual([]);
    await saveImport(r2, md, tripId);
    const after = (await db.items.where('tripId').equals(tripId).toArray()).find((i) => i.key === meal.key)!;
    expect(after.photos).toEqual([p1, p2]);
    expect(after.photoLayout).toEqual({ beside: 'note', side: 'left', size: 'full', scale: 45 });

    await removeItemPhoto(after.id, p1);
    expect((await db.items.get(after.id))?.photos).toEqual([p2]);
    await removeItemPhoto(after.id, p2);
    expect((await db.items.get(after.id))?.photos).toBeUndefined();
    expect((await db.items.get(after.id))?.photoLayout).toBeUndefined();
  });

  it('旅行包导出和恢复带上行程项照片；删除旅程时保留其他旅程共用的照片', async () => {
    const tripA = await saveImport(parseMd(md), md);
    const tripB = await saveImport(parseMd(md.replace('北海道，日本', '北海道二刷，日本')), md);
    const itemA = (await db.items.where('tripId').equals(tripA).toArray())[0];
    const itemB = (await db.items.where('tripId').equals(tripB).toArray())[0];

    const sharedKey = await saveItemPhoto(new Blob(['SHARED-IMG'], { type: 'image/jpeg' }));
    const onlyAKey = await saveItemPhoto(new Blob(['ONLY-A-IMG'], { type: 'image/jpeg' }));
    await appendItemPhotos(itemA.id, [sharedKey, onlyAKey]);
    await appendItemPhotos(itemB.id, [sharedKey]);

    const infoA = await tripPackageInfo(tripA);
    expect(infoA.files).toBe(2);

    const zip = await exportTripPackage(tripA, { attachments: true });
    // 删掉 tripA：onlyAKey 被清掉，但 tripB 还在用的 sharedKey 保留
    await deleteTrip(tripA);
    expect(await db.blobs.get(onlyAKey)).toBeUndefined();
    expect(await db.blobs.get(sharedKey)).toBeDefined();

    // 清空后从旅行包恢复 tripA，两张照片都能读回
    for (const t of db.tables) await t.clear();
    await restoreBackupDetailed(zip);
    const restored = (await db.items.where('tripId').equals(tripA).toArray()).find((i) => i.id === itemA.id)!;
    expect(restored.photos).toEqual([sharedKey, onlyAKey]);
    expect(await (await db.blobs.get(onlyAKey))!.blob.text()).toBe('ONLY-A-IMG');
  });
});

describe('行程项照片同步：主用户发布与同伴共同制作', () => {
  it('主用户加照片发布 → 同伴套用拿到照片；同伴加照片提交建议 → 主用户采纳并发布', async () => {
    await useDevice('owner');
    cloud.as('owner-phone');
    const tripId = await saveImport(parseMd(md), md);
    expect(await enableSync(tripId, '阿权')).toBe(1);
    const code = await cloud.createInvite(tripId, '小明');

    await useDevice('mate');
    cloud.as('mate-phone');
    await joinWithCode(code, '小明');

    // 1) 主用户给餐饮项加照片并发布 v2
    await useDevice('owner');
    cloud.as('owner-phone');
    const ownerMeal = (await db.items.where('tripId').equals(tripId).toArray()).find((i) => i.type === 'meal')!;
    const ownerPhoto = await saveItemPhoto(new Blob(['OWNER-FOOD-1'], { type: 'image/jpeg' }));
    await appendItemPhotos(ownerMeal.id, [ownerPhoto]);
    const pending = await pendingChanges(tripId);
    expect(pending.items).toEqual([expect.objectContaining({ id: ownerMeal.id, fields: ['照片'] })]);
    expect(await publishUpdate(tripId, '加了必吃参考图', false)).toBe(2);

    // 2) 同伴套用 v2，照片字段和图片本体都到位
    await useDevice('mate');
    cloud.as('mate-phone');
    await applyUpdate(tripId, (await cloud.fetchVersion(tripId))!);
    const mateMeal = (await db.items.get(ownerMeal.id))!;
    expect(mateMeal.photos).toEqual([ownerPhoto]);
    expect(await (await db.blobs.get(ownerPhoto))!.blob.text()).toBe('OWNER-FOOD-1');

    // 3) 同伴再加第 2 张照片 → 测试放弃修改恢复（revertLocal），再重新加并提交建议给主用户
    const matePhoto = await saveItemPhoto(new Blob(['MATE-FOOD-2'], { type: 'image/jpeg' }));
    await appendItemPhotos(mateMeal.id, [matePhoto]);
    await revertLocal(tripId, mateMeal.id);
    expect((await db.items.get(mateMeal.id))?.photos).toEqual([ownerPhoto]);

    // 重新加上并提交给主用户
    const matePhoto2 = await saveItemPhoto(new Blob(['MATE-FOOD-2'], { type: 'image/jpeg' }));
    await appendItemPhotos(mateMeal.id, [matePhoto2]);
    const localChanges = await myLocalChanges(tripId);
    expect(localChanges).toEqual([expect.objectContaining({ itemId: mateMeal.id, fields: ['照片'] })]);
    const sgId = await submitSuggestion(tripId, '补充炸鸡图', [mateMeal.id]);

    // 4) 主用户审核采纳，连照片文件一起写进主用户本机
    await useDevice('owner');
    cloud.as('owner-phone');
    const sgs = await cloud.suggestions(tripId);
    const sg = sgs.find((s) => s.id === sgId)!;
    await decide(tripId, sg, { [mateMeal.id]: 'accept' });
    expect((await db.items.get(ownerMeal.id))?.photos).toEqual([ownerPhoto, matePhoto2]);
    expect(await (await db.blobs.get(matePhoto2))!.blob.text()).toBe('MATE-FOOD-2');
  });
});
