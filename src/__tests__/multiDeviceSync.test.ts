import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import md from '../../qa/sample-v2.md?raw';
import { parseMd } from '../importer/parseMd';
import { db } from '../db/schema';
import { addExpense, saveImport, setItemStatus, setTripTheme, updateItem } from '../db/repo';
import { setBackend } from '../cloud/backend';
import { applyUpdate, joinWithCode, previewUpdate } from '../cloud/sync';
import { autoPushOwnerTrips, autoSyncLocalTrips, restoreFromCloud, signInWithGoogle, signUpWithEmail, syncAccountNow } from '../cloud/session';
import { fakeCloud, type FakeCloud } from './cloudFake';

let cloud: FakeCloud;

type Dump = Record<string, unknown[]>;
const devices = new Map<string, Dump>();
let curDevice = '';

async function saveDevice(name: string) {
  const dump: Dump = {};
  for (const t of db.tables) dump[t.name] = await t.toArray();
  devices.set(name, dump);
}

async function useDevice(name: string) {
  if (curDevice) await saveDevice(curDevice);
  for (const t of db.tables) await t.clear();
  const dump = devices.get(name);
  if (dump) {
    for (const t of db.tables) {
      const rows = dump[t.name];
      if (rows?.length) await t.bulkPut(rows);
    }
  }
  curDevice = name;
}

beforeEach(async () => {
  devices.clear();
  curDevice = '';
  for (const t of db.tables) await t.clear();
  cloud = fakeCloud();
  cloud.googleIs('nelson@gmail.com');
  setBackend(cloud);
});

describe('同账号多设备自动双向同步（手机 ↔ MacBook）', () => {
  it('手机修改行程、勾选完成、记账和主题后，MacBook 自动拉取最新内容并保持主用户身份', async () => {
    // 1. 手机 Google 登录并导入旅程 → 自动上云
    await useDevice('phone');
    cloud.as('phone');
    await signInWithGoogle();
    const tripId = await saveImport(parseMd(md), md);
    await autoSyncLocalTrips();

    // 2. MacBook 同一个 Google 账号登录 → 拉取旅程
    await useDevice('macbook');
    cloud.as('macbook');
    await signInWithGoogle();
    const first = await restoreFromCloud();
    expect(first.restored).toHaveLength(1);
    expect((await db.trips.get(tripId))?.cloud?.role).toBe('owner');

    // 3. 手机上修改行程标题、打勾完成、记一笔花费、切换春季主题 → 自动推送
    await useDevice('phone');
    cloud.as('phone');
    const items = await db.items.where('tripId').equals(tripId).toArray();
    await updateItem(items[0].id, { title: '手机改后的标题' });
    const updated0 = (await db.items.get(items[0].id))!;
    await setItemStatus(tripId, updated0.key, 'done');
    await addExpense({ tripId, date: '2027-01-13', amount: 3800, title: '拉面', category: 'meal' });
    await setTripTheme(tripId, 'spring');
    const pushRes = await autoPushOwnerTrips();
    expect(pushRes.pushed).toHaveLength(1);

    // 4. MacBook 已有该旅程，再次同步时应自动拉取更新（含个人进度与主题），且仍为 owner
    await useDevice('macbook');
    cloud.as('macbook');
    const syncRes = await syncAccountNow();
    expect(syncRes.updated).toHaveLength(1);
    const macTrip = (await db.trips.get(tripId))!;
    expect(macTrip.cloud?.role).toBe('owner');
    expect(macTrip.theme).toBe('spring');
    const macItem = (await db.items.get(items[0].id))!;
    expect(macItem.title).toBe('手机改后的标题');
    expect((await db.itemStates.get([tripId, macItem.key]))?.status).toBe('done');
    const macExp = await db.expenses.where('tripId').equals(tripId).toArray();
    expect(macExp.map((e) => e.title)).toContain('拉面');
  });

  it('双端同时离线修改不同项时，先拉取三方合并再推送，双方最终完全一致', async () => {
    await useDevice('phone');
    cloud.as('phone');
    await signInWithGoogle();
    const tripId = await saveImport(parseMd(md), md);
    await autoSyncLocalTrips();
    const items = await db.items.where('tripId').equals(tripId).toArray();

    await useDevice('macbook');
    cloud.as('macbook');
    await signInWithGoogle();
    await restoreFromCloud();

    // 手机改第 0 项并推送
    await useDevice('phone');
    cloud.as('phone');
    await updateItem(items[0].id, { note: '手机备注' });
    await autoPushOwnerTrips();

    // MacBook 在未拉取新版前改第 1 项并记账，然后触发自动同步（先拉后合再推）
    await useDevice('macbook');
    cloud.as('macbook');
    await updateItem(items[1].id, { note: 'MacBook 备注' });
    await addExpense({ tripId, date: '2027-01-14', amount: 1500, title: '咖啡', category: 'meal' });
    const macSync = await autoPushOwnerTrips();
    expect(macSync.pulled).toHaveLength(1);
    expect(macSync.pushed).toHaveLength(1);
    expect((await db.items.get(items[0].id))?.note).toBe('手机备注');
    expect((await db.items.get(items[1].id))?.note).toBe('MacBook 备注');

    // 手机再拉取，双方完全一致
    await useDevice('phone');
    cloud.as('phone');
    await restoreFromCloud();
    expect((await db.items.get(items[0].id))?.note).toBe('手机备注');
    expect((await db.items.get(items[1].id))?.note).toBe('MacBook 备注');
    expect((await db.expenses.where('tripId').equals(tripId).toArray()).map((e) => e.title)).toContain('咖啡');
  });

  it('同伴套用主用户新版本时，主用户的 ownerPersonal 不会覆盖同伴自己的勾选与记账', async () => {
    await useDevice('phone');
    cloud.as('phone');
    await signInWithGoogle();
    const tripId = await saveImport(parseMd(md), md);
    await autoSyncLocalTrips();
    const code = await cloud.createInvite(tripId, '同伴');

    // 同伴加入并勾选自己的状态
    await useDevice('mate');
    cloud.as('mate');
    await signUpWithEmail('mate@example.com', 'secret1');
    await joinWithCode(code, '同伴');
    const mateItem = (await db.items.where('tripId').equals(tripId).toArray())[0];
    await setItemStatus(tripId, mateItem.key, 'skipped');

    // 主用户在手机上把同一项标成 done 并记账、自动推送
    await useDevice('phone');
    cloud.as('phone');
    await setItemStatus(tripId, mateItem.key, 'done');
    await addExpense({ tripId, date: '2027-01-13', amount: 9900, title: '主用户私账', category: 'other' });
    await autoPushOwnerTrips();

    // 同伴套用更新：同伴自己的 skipped 不被覆盖，也不会出现主用户的账本
    await useDevice('mate');
    cloud.as('mate');
    const pv = (await previewUpdate(tripId))!;
    await applyUpdate(tripId, pv);
    expect((await db.itemStates.get([tripId, mateItem.key]))?.status).toBe('skipped');
    expect(await db.expenses.where('tripId').equals(tripId).count()).toBe(0);
  });
});
