// 2026-10-18 同步：启动时恢复身份、定期检查新版本。
// 2026-10-26 账号：主用户用 Google 或邮箱登录，旅程存在云端，换手机 / 清缓存后重新登录就能找回。
// 同伴仍可以先用匿名身份加入（每台手机自动建一个），之后在「账号」里绑定 Google / 邮箱。
// 没用过同步的人不会加载 Supabase，也不会联网。
import { db } from '../db/schema';
import { deleteTrip } from '../db/repo';
import { useCloud } from '../store/cloud';
import { backend, cloudErrorText, type CloudSession } from './backend';
import { applyUpdate, checkUpdates, currentSnapshot, enableSync, publishUpdate } from './sync';
import { diffSnapshots, sameOwnerPersonal, type TripSnapshot } from './snapshot';
import { getDeletedSet } from './tombstones';
import { loadEvents, watchEvents } from './notify';
import { toast } from '../store/ui';

const USED_KEY = 'trip-sync-used';
const NAME_KEY = 'trip-sync-name';

export function markCloudUsed(): void {
  markUsed();
}

function markUsed() {
  try {
    localStorage.setItem(USED_KEY, '1');
  } catch {
    /* 隐私模式等存不了也没关系 */
  }
}

async function everUsed(): Promise<boolean> {
  try {
    if (localStorage.getItem(USED_KEY)) return true;
  } catch {
    /* ignore */
  }
  return (await db.trips.toArray()).some((t) => !!t.cloud);
}

/** 自己在同步里显示的名字（存在这台手机上） */
export function myName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}
export function setMyName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name.trim());
  } catch {
    /* ignore */
  }
}

let started = false;
let timer: ReturnType<typeof setInterval> | undefined;

/** 检查新版本；离线或出错时安静地记下原因 */
export async function refreshCloud(): Promise<void> {
  const be = await backend();
  const session = await be.getSession();
  useCloud.setState({ session });
  if (!session) return useCloud.setState({ updates: {} });
  try {
    const [updates] = await Promise.all([checkUpdates(), loadEvents()]);
    useCloud.setState({ updates, lastError: undefined });
    void watchEvents(() => void refreshCloud().then(() => autoRestore()));
  } catch (e) {
    useCloud.setState({ lastError: cloudErrorText(e) });
  }
}

/** App 启动时调用一次 */
export async function initCloud(force = false): Promise<void> {
  if (started) return;
  if (!force && !(await everUsed())) {
    useCloud.setState({ session: null });
    return;
  }
  started = true;
  markUsed();
  const be = await backend();
  be.onSessionChange((s) => {
    useCloud.setState({ session: s });
    if (s && hasAccount(s)) rememberAccount(s);
    if (s) void refreshCloud().then(() => autoRestore());
  });
  await refreshCloud();
  void autoRestore();
  if (typeof document === 'undefined') return; // 没有页面（自动测试）就不挂定时检查
  const tick = () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) void refreshCloud().then(() => autoRestore());
  };
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('online', tick);
  timer = setInterval(tick, 5 * 60_000);
}

export function stopCloudForTests() {
  if (timer) clearInterval(timer);
  started = false;
}

/** 开启同步 / 加入旅程前调用：没有身份就自动建一个 */
export async function ensureCloudSession(): Promise<CloudSession> {
  const be = await backend();
  const s = await be.ensureSession();
  useCloud.setState({ session: s });
  await initCloud(true);
  return s;
}


// ———————— 账号（2026-10-26） ————————

/** 有账号（不是匿名）才算「找得回来」 */
export const hasAccount = (s: CloudSession | null | undefined): boolean => !!s && !s.anonymous;

/** 请浏览器尽量别清掉这个网站的资料（iOS / 安卓空间紧张时会自动清）。不保证，但没有坏处 */
export function requestPersistentStorage(): void {
  try {
    void navigator.storage?.persist?.();
  } catch {
    /* ignore */
  }
}

async function afterAuth(): Promise<void> {
  const be = await backend();
  const session = await be.getSession();
  useCloud.setState({ session });
  if (session && hasAccount(session)) rememberAccount(session);
  await initCloud(true);
  await refreshCloud();
}

/** Google 登录：会跳到 Google 再回到这个网站（回来后自动恢复登录并找回旅程） */
export async function signInWithGoogle(): Promise<void> {
  markUsed();
  const be = await backend();
  await be.signInGoogle();
}

/** 邮箱注册；返回 needsConfirm = 要先去邮箱点确认链接 */
export async function signUpWithEmail(email: string, password: string): Promise<{ needsConfirm: boolean }> {
  markUsed();
  const be = await backend();
  const r = await be.signUpEmail(email, password);
  if (!r.needsConfirm) await afterAuth();
  return r;
}

export async function signInWithEmail(email: string, password: string): Promise<void> {
  markUsed();
  const be = await backend();
  await be.signInEmail(email, password);
  await afterAuth();
}

export async function signOutAccount(): Promise<void> {
  forgetAccount(); // 退出后马上回到登录页；本机数据隐藏但保留，同一个账号再登录就恢复
  const be = await backend();
  try {
    await be.signOut();
  } finally {
    useCloud.setState({ session: null, updates: {} });
  }
}

export interface RestoreResult {
  restored: string[];
  updated?: string[];
  failed: string[];
}

/**
 * 把这个账号在云端的旅程同步到这台设备：
 * 1) 本机还没有的旅程：下载最新版本建成本机旅程。
 * 2) 本机已有、且自己是主用户（owner）的旅程：若云端版本更新（例如在另一台设备改过），自动拉取并三方合并（保留本机未推送修改与 owner 身份）。
 * 同伴（member）已有的旅程走原有的「有新版本」预览套用流程，这里不强行覆盖。
 */
export async function restoreFromCloud(onProgress?: (title: string) => void): Promise<RestoreResult> {
  const be = await backend();
  const session = await be.getSession();
  const out: RestoreResult = { restored: [], updated: [], failed: [] };
  if (!session) return out;
  // 2026-11-18：先领取发给我邮箱的邀请，新加入的旅程下面一起下载
  if (hasAccount(session)) {
    try {
      await be.claimInvites(myName() || session.email?.split('@')[0] || '');
    } catch {
      /* 数据库还没更新等：不影响找回自己的旅程 */
    }
  }
  const mine = await be.myTrips();
  const local = new Map((await db.trips.toArray()).map((t) => [t.id, t]));
  for (const t of mine) {
    if (t.version <= 0) continue;
    const existing = local.get(t.id);
    const isNew = !existing;
    const isNewerOwner = !!existing && t.role === 'owner' && t.version > (existing.cloud?.version ?? 0);
    if (!isNew && !isNewerOwner) continue;
    try {
      onProgress?.(t.title);
      const v = await be.fetchVersion(t.id);
      if (!v) continue;
      await applyUpdate(t.id, v, {}, { ownerName: t.ownerName, role: t.role });
      if (isNew) out.restored.push(t.title || '未命名旅程');
      else out.updated!.push(t.title || '未命名旅程');
    } catch (e) {
      console.warn('[cloud] 同步旅程失败', t.id, e);
      out.failed.push(t.title || '未命名旅程');
    }
  }
  if (out.restored.length || out.updated!.length) await refreshCloud();
  return out;
}

let restoring: Promise<void> | null = null;
let restoreQueued = false;
/** 登录后、切回页面或收到另一台设备的实时推送时自动拉取；并发调用会合并成一次紧随其后的拉取 */
function autoRestore(): Promise<void> {
  if (restoring) {
    restoreQueued = true;
    return restoring;
  }
  restoring = (async () => {
    try {
      const be = await backend();
      const s = await be.getSession();
      if (!hasAccount(s)) return;
      const r = await restoreFromCloud();
      if (r.restored.length) toast(`已从云端找回 ${r.restored.length} 份旅程`);
      else if (r.updated?.length) toast(`已同步最新进度：${r.updated.join('、')}`);
    } catch (e) {
      console.warn('[cloud] 自动同步跳过', e); /* 离线等：安静跳过 */
    } finally {
      restoring = null;
      if (restoreQueued) {
        restoreQueued = false;
        void autoRestore();
      }
    }
  })();
  return restoring;
}


// ———————— 登录门禁（2026-11-15） ————————
// 登录了才能看到行程。云端只有一份：主用户和同伴登录后看到的都是云端那一份。
// 本机另存一个「已登录」记号，出国没网时也能打开（离线时 Supabase 没法刷新登录状态）。

const ACCOUNT_KEY = 'trip-account';
const OWNER_KEY = 'trip-local-owner';
const AFTER_LOGIN_KEY = 'trip-after-login';

export interface AccountMarker {
  userId: string;
  email?: string;
}

function readMarker(key: string): AccountMarker | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as AccountMarker;
    return v && typeof v.userId === 'string' ? v : null;
  } catch {
    return null;
  }
}
function writeMarker(key: string, v: AccountMarker | null): void {
  try {
    if (v) localStorage.setItem(key, JSON.stringify(v));
    else localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** 这台设备上最近登录的账号（退出登录后为空） */
export const accountMarker = (): AccountMarker | null => readMarker(ACCOUNT_KEY);
export function rememberAccount(s: CloudSession): void {
  writeMarker(ACCOUNT_KEY, { userId: s.userId, email: s.email });
}
export function forgetAccount(): void {
  writeMarker(ACCOUNT_KEY, null);
}

/** 这台设备上的本机数据属于哪个账号（第一次登录时认领） */
export const localOwner = (): AccountMarker | null => readMarker(OWNER_KEY);

/**
 * 登录后检查本机数据：还没有主人 → 认领给当前账号；是当前账号的 → 正常；是别的账号的 → 'other'（不显示，让用户选）。
 */
export function checkLocalOwner(s: CloudSession): 'ok' | 'other' {
  const owner = localOwner();
  if (!owner) {
    writeMarker(OWNER_KEY, { userId: s.userId, email: s.email });
    return 'ok';
  }
  return owner.userId === s.userId ? 'ok' : 'other';
}

/** 把这台设备上的本机数据清空，并交给当前账号（私人资料「仅本机」也会一起清掉） */
export async function clearLocalDataFor(s: CloudSession): Promise<void> {
  for (const t of db.tables) await t.clear();
  for (const k of [NAME_KEY]) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  }
  writeMarker(OWNER_KEY, { userId: s.userId, email: s.email });
  useCloud.setState({ updates: {}, events: [] });
}

/** 邀请链接：先登录，登录后回到这个链接 */
export function rememberAfterLogin(path: string): void {
  try {
    sessionStorage.setItem(AFTER_LOGIN_KEY, path);
    localStorage.setItem(AFTER_LOGIN_KEY, path); // Google 登录会离开本页再回来，sessionStorage 不一定还在
  } catch {
    /* ignore */
  }
}
export function takeAfterLogin(): string | null {
  try {
    const v = localStorage.getItem(AFTER_LOGIN_KEY) || sessionStorage.getItem(AFTER_LOGIN_KEY);
    localStorage.removeItem(AFTER_LOGIN_KEY);
    sessionStorage.removeItem(AFTER_LOGIN_KEY);
    return v && v.startsWith('/join/') ? v : null;
  } catch {
    return null;
  }
}

let autoSyncing = false;
/**
 * 云端只有一份：登录后，本机还没有上云的行程（旧行程、新导入的）自动发布成云端那一份，当前账号是主用户。
 * 私人资料（仅本机）不会上传。失败的下次再试（没网、文件太大等）。
 */
export async function autoSyncLocalTrips(onStart?: (n: number) => void): Promise<{ done: number; failed: number }> {
  const out = { done: 0, failed: 0 };
  if (autoSyncing) return out;
  autoSyncing = true;
  try {
    const be = await backend();
    const s = await be.getSession();
    if (!hasAccount(s)) return out;
    const trips = (await db.trips.toArray()).filter((t) => !t.cloud);
    if (!trips.length) return out;
    onStart?.(trips.length);
    const name = myName() || s!.email?.split('@')[0] || '我';
    for (const t of trips) {
      try {
        await enableSync(t.id, name);
        out.done++;
      } catch (e) {
        console.warn('[cloud] 自动发布失败', t.id, e);
        out.failed++;
      }
    }
    if (out.done) {
      markUsed();
      await refreshCloud();
    }
    return out;
  } finally {
    autoSyncing = false;
  }
}

/**
 * 2026-11-18 删除旅程：本机删除前，先处理云端，不然登录后会被「自动找回」重新下载。
 * 主用户 → 删除云端旅程（所有设备和同伴都看不到了）；同伴 → 退出这份旅程。
 * 云端失败（没网等）就抛错、本机不删，免得删了又跑回来。没开同步的旅程只删本机。
 */
export async function deleteTripEverywhere(tripId: string): Promise<void> {
  const trip = await db.trips.get(tripId);
  if (trip?.cloud) {
    const be = await backend();
    if (await be.getSession()) {
      if (trip.cloud.role === 'owner') await be.deleteCloudTrip(tripId);
      else await be.leaveTrip(tripId);
    }
  }
  await deleteTrip(tripId);
  if (trip?.cloud) await refreshCloud().catch(() => undefined);
}

/** 2026-11-18「检查邀请」按钮：领取发给我邮箱的邀请并下载 */
export async function checkInvites(): Promise<RestoreResult> {
  const r = await restoreFromCloud();
  if (r.restored.length || r.updated?.length) markUsed();
  return r;
}

let autoPushing = false;
let pushQueued = false;

export interface AutoPushResult {
  pushed: string[];
  pulled: string[];
  failed: string[];
}

/**
 * 自动同步安全阀：防止本机异常清空或大面积丢失数据时，静默把云端也覆盖清空。
 * 只要消失的条目里有明确删除记录（Tombstone），就放行；否则拦截。
 */
export function detectSuspiciousWipe(
  tripId: string,
  base: TripSnapshot | undefined,
  next: TripSnapshot,
): string | null {
  if (!base) return null;
  const check = (
    label: string,
    baseIds: string[],
    nextIds: Set<string>,
    deleted: Set<string>,
    minBase: number,
  ): string | null => {
    if (baseIds.length < minBase) return null;
    const unexplainedMissing = baseIds.filter((id) => !nextIds.has(id) && !deleted.has(id));
    if (!unexplainedMissing.length) return null;
    if (nextIds.size === 0) return label;
    if (unexplainedMissing.length >= 3 && unexplainedMissing.length / baseIds.length >= 0.6) return label;
    return null;
  };
  const foodWarn = check(
    '美食专区',
    (base.food ?? []).map((f) => f.id),
    new Set((next.food ?? []).map((f) => f.id)),
    getDeletedSet(tripId, 'food'),
    2,
  );
  if (foodWarn) return foodWarn;

  const photoWarn = check(
    '拍照机位',
    (base.photoSpots ?? []).map((s) => s.id),
    new Set((next.photoSpots ?? []).map((s) => s.id)),
    getDeletedSet(tripId, 'photoSpot'),
    2,
  );
  if (photoWarn) return photoWarn;

  const itemWarn = check(
    '每日行程',
    base.items.map((i) => i.id),
    new Set(next.items.map((i) => i.id)),
    getDeletedSet(tripId, 'item'),
    3,
  );
  if (itemWarn) return itemWarn;

  return null;
}

/**
 * 2026-12-26 同账号多设备自动双向同步：
 * 对本机每份主用户（owner）旅程：先检查云端是否有另一台设备发的新版本（有则先拉取三方合并），
 * 若本机相对基准版本仍有共享内容或个人进度改动，则自动发布到云端。
 */
export async function autoPushOwnerTrips(): Promise<AutoPushResult> {
  const out: AutoPushResult = { pushed: [], pulled: [], failed: [] };
  if (autoPushing) {
    pushQueued = true;
    return out;
  }
  autoPushing = true;
  try {
    const be = await backend();
    const s = await be.getSession();
    if (!hasAccount(s)) return out;
    const owners = (await db.trips.toArray()).filter((t) => t.cloud?.role === 'owner');
    if (!owners.length) return out;
    const latestList = await be.latest(owners.map((t) => t.id));
    const latestMap = new Map(latestList.map((x) => [x.id, x]));
    for (const t of owners) {
      try {
        const cloudInfo = latestMap.get(t.id);
        if (!cloudInfo) continue; // 云端不存在或无权访问，安全跳过
        // 1) 云端版本更新 → 先拉取并三方合并，避免覆盖另一台设备的改动
        if (cloudInfo.version > (t.cloud?.version ?? 0)) {
          const v = await be.fetchVersion(t.id);
          if (v) {
            await applyUpdate(t.id, v, {}, { ownerName: t.cloud?.ownerName, role: 'owner' });
            out.pulled.push(t.title || '未命名旅程');
          }
        }
        // 2) 检查本机相对基准版本是否有改动（含共享内容与主用户个人进度）
        const base = await db.cloudBases.get(t.id);
        const { snapshot } = await currentSnapshot(t.id, 'fast');
        const diff = diffSnapshots(base?.snapshot, snapshot);
        const personalChanged = !sameOwnerPersonal(base?.snapshot.ownerPersonal, snapshot.ownerPersonal);
        const wipeReason = detectSuspiciousWipe(t.id, base?.snapshot, snapshot);
        if (wipeReason) {
          console.warn('[cloud] 拦截异常自动同步（防止清空云端）', t.id, wipeReason);
          toast(`已暂停自动同步：检测到「${wipeReason}」本机大幅减少，为保护云端资料未自动覆盖。可在旅程设置查看或恢复。`);
        } else if (diff.count > 0 || personalChanged) {
          await publishUpdate(t.id, '自动同步', false);
          out.pushed.push(t.title || '未命名旅程');
        }
      } catch (e) {
        console.warn('[cloud] 自动同步失败', t.id, e);
        out.failed.push(t.title || '未命名旅程');
      }
    }
    if (out.pushed.length || out.pulled.length) {
      markUsed();
      await refreshCloud();
    }
    return out;
  } finally {
    autoPushing = false;
    if (pushQueued) {
      pushQueued = false;
      void autoPushOwnerTrips();
    }
  }
}

/** 账号弹窗「立即同步云端」：上传新旅程 + 拉取云端新版 + 推送本机改动 */
export async function syncAccountNow(): Promise<{ restored: string[]; updated: string[]; pushed: string[]; failed: string[] }> {
  await autoSyncLocalTrips();
  const pull = await restoreFromCloud();
  const push = await autoPushOwnerTrips();
  const updated = [...new Set([...(pull.updated ?? []), ...push.pulled])];
  const failed = [...new Set([...pull.failed, ...push.failed])];
  return { restored: pull.restored, updated, pushed: push.pushed, failed };
}
