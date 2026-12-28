import type { PhotoSpotCategory } from './photoSpots';

// 数据结构以 PRD「数据结构」为准；带「设计新增」的是设计参考「数据绑定」要求的字段。
export type ItemType = 'flight' | 'lodging' | 'spot' | 'transit' | 'meal' | 'note';
export type MealKind = 'breakfast' | 'lunch' | 'dinner' | 'snack';
export type ItemStatus = 'todo' | 'done' | 'skipped';
export type BookingStatus = 'confirmed' | 'pending';
export type TranslateLang = 'zh-CN' | 'en' | 'ja' | 'ko';
export type NavApp = 'amap' | 'google-maps' | 'apple-maps';
export type TripTheme = 'classic' | 'spring' | 'summer' | 'autumn' | 'winter';

export interface TripTranslate {
  app: 'google-translate';
  from: 'auto';
  to: TranslateLang;
}

export interface Trip {
  id: string;
  title: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;
  homeTz: string;
  destination?: string; // 设计新增
  coverBlobKey?: string; // 设计新增
  /** v2：旅行预算，单位「分」（MYR × 100）。导入只带预算，实际花费由用户在账本里记 */
  budget?: number;
  translate: TripTranslate; // 设计新增
  /** 修订 2026-10：参与人数（导入里写了「人数」或在旅程设置里填） */
  participants?: number;
  /** 修订 2026-10：这份旅程的外观主题，缺省为 classic */
  theme?: TripTheme;
  /** 修订 2026-10：出发时刻 HH:mm（出发地时区 homeTz），缺省按出发日 00:00 倒数 */
  departTime?: string;
  /** Landing 航班卡的独立设置；不改变导入行程日期和航班项目。 */
  flightCountdown?: FlightCountdownSettings;
  /** 2026-12-09：拍照打卡机位专区的自定义分类（缺省用默认 5 类） */
  photoCategories?: PhotoSpotCategory[];
  /** 2026-10-18：已开启同步时的云端信息（主用户或被邀请的同伴） */
  cloud?: TripCloud;
  sourceMd: string;
  importedAt: string;
  updatedAt: string;
}

/** 2026-10-18：同步信息。id 就是云端旅程 id（和本地 Trip.id 相同） */
export interface TripCloud {
  role: 'owner' | 'member';
  /** 本机已发布（主用户）/ 已套用（同伴）的版本号 */
  version: number;
  /** 旧版（邮箱登录）留下的，不再写入 */
  ownerEmail?: string;
  /** 主用户的名字（同伴这边显示「由谁管理」） */
  ownerName?: string;
  syncedAt?: string;
}

export interface Day {
  id: string;
  tripId: string;
  index: number;
  date: string;
  tz: string;
  city: string;
  title?: string; // 设计新增：Day 主题
  note?: string;
}

export interface Place {
  name: string;
  localName?: string;
  address?: string;
  localAddress?: string;
}

export interface Item {
  id: string;
  key: string;
  tripId: string;
  dayId: string;
  order: number;
  type: ItemType;
  title: string;
  start?: string;
  end?: string;
  endDayOffset?: number;
  place?: Place;
  toPlace?: Place;
  navUrl?: string;
  bookingRef?: string;
  bookingStatus?: BookingStatus; // 设计新增
  note?: string;
  meta?: Record<string, string>;
  src?: SourceRange; // 在导入 md 里的起止行号（含）
  alt?: string; // 备选方案（如天气不好时）
  fixed?: boolean; // 固定时间（航班、预约等）
  timeNote?: string; // 没有精确时间时的说明，例如「早上」
  // ---- v2：按类型的专属字段（只有对应类型才会有） ----
  flight?: FlightInfo;
  lodging?: LodgingInfo;
  transit?: TransitInfo;
  meal?: MealKind;
  /** 景点「必逛 / 必体验」、餐饮「必吃」清单；用户勾选状态存在 ItemState.checked */
  mustDo?: string[];
  /** 2026-10-22：这一项的预估花费，单位「分」（MYR × 100），全部同行人合计；0 = 免费。实际花费仍在账本里记，用 Expense.itemKey 对应 */
  budget?: number;
  /** 2026-12-09：行程项参考/实拍照片，存本机 blobs 的键（cloud:<sha256>），随版本和同伴建议同步 */
  photos?: string[];
  /** 2026-12-09：详情页照片的摆放位置与尺寸（默认顶部、适中、100% 宽） */
  photoLayout?: ItemPhotoLayout;
  /** 2026-12-09：参考资料 / 灵感链接（小红书、攻略等），以 Gallery 图文卡片呈现 */
  links?: ItemLink[];
  /** 2026-12-09：关联的拍照机位主题 id（从日程详情一键进入，仅景点） */
  photoThemeId?: string;
  /** 2026-12-28：关联的美食专区条目 id（从日程详情一键进入，仅餐饮） */
  foodEntryId?: string;
}

export interface ItemLink {
  id: string;
  title: string;
  url: string;
  /** 封面图在 blobs 表里的键（cloud:<sha256>），可选 */
  photoKey?: string;
}

export type ItemPhotoPos = 'top' | 'afterMustDo' | 'bottom';
export type ItemPhotoSize = 'sm' | 'md' | 'full';
export type ItemPhotoAlign = 'left' | 'center' | 'right';
export type ItemSectionId = 'place' | 'info' | 'budget' | 'mustDo' | 'links' | 'booking' | 'alt' | 'note' | 'meta';
export interface ItemPhotoLayout {
  pos?: ItemPhotoPos;
  size?: ItemPhotoSize;
  /** 显示宽度百分比 25–100，默认 100 */
  scale?: number;
  /** 独占一行时的水平对齐（默认居中） */
  align?: ItemPhotoAlign;
  /** 独占一行时插在哪个位置：'top'（最顶）、'bottom'（最底）或某区块之后 */
  after?: 'top' | 'bottom' | ItemSectionId;
  /** 缩小（≤ 60%）时与某区块左右并排，文字自动避让不遮挡 */
  beside?: ItemSectionId;
  /** 并排时照片在左还是在右 */
  side?: 'left' | 'right';
}

export interface FlightInfo {
  number?: string; // 航班号
  airline?: string;
  terminal?: string;
  seat?: string;
}

export interface LodgingInfo {
  checkIn?: string; // YYYY-MM-DD，默认就是所在那天
  checkOut?: string; // YYYY-MM-DD
  roomType?: string;
}

export interface TransitInfo {
  mode?: string; // 地铁、巴士、JR、出租车、租车、步行……
  line?: string;
}

export interface SourceRange {
  from: number;
  to: number;
}

export type DocKind = 'flight' | 'lodging' | 'ticket' | 'insurance' | 'other';

export interface Doc {
  id: string;
  tripId: string;
  title: string;
  kind: DocKind;
  mime: string; // 原文件类型；加密后 blob 本体是密文，但这里仍记原类型
  blobKey: string;
  itemKeys: string[];
  /** v2：有值表示文件已用密码加密（AES-GCM，密钥由 PBKDF2 从密码导出），密码不保存 */
  lock?: DocLock;
  /** 2026-10：static = 自己保存的二维码 / 票码图片（可离线出示）；dynamic = 动态票码，要现场在官方 App 打开 */
  codeKind?: 'static' | 'dynamic';
  /** 2026-10：外部链接（订单网页、App 链接）。只有链接时 mime 为 text/uri-list，本机没有文件 */
  url?: string;
  /** 2026-10：动态票码在哪个 App 里打开（例如「Klook」「JR East」） */
  app?: string;
  /** 2026-10-18：同伴这边从主用户版本收到的共享资料（同步时会跟着主用户更新或删除） */
  fromCloud?: boolean;
  /** 2026-11-15：私人资料，只保存在这台设备。不进发布版本、不进同伴建议、不上传云端，换手机登录也看不到（旅行包备份仍会带上） */
  localOnly?: boolean;
  addedAt: string;
  updatedAt: string;
}

export interface DocLock {
  salt: string; // base64
  iv: string; // base64
  iter: number;
  hint?: string;
}

export interface ItemState {
  tripId: string;
  itemKey: string;
  status: ItemStatus;
  /** v2：已勾选的必逛 / 必吃项（存文字，重新导入后文字不变就还在） */
  checked?: string[];
  updatedAt: string;
}

export type ExpenseCategory = 'flight' | 'lodging' | 'transit' | 'meal' | 'ticket' | 'shopping' | 'other';

/** v2：账本明细。金额单位「分」，目前只支持 MYR */
export interface Expense {
  id: string;
  tripId: string;
  date: string; // YYYY-MM-DD
  amount: number; // 分
  title: string;
  category: ExpenseCategory;
  itemKey?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export const CURRENCY = 'MYR';

// ---- 2026-10 第一批 ④：衣橱、每日穿搭、打包清单 ----

export type GarmentCategory = 'outer' | 'top' | 'bottom' | 'dress' | 'shoes' | 'accessory' | 'other';

/** 衣橱单品：所有旅程共用一个衣橱 */
export interface Garment {
  id: string;
  name: string;
  category: GarmentCategory;
  /** 照片（可选），存在 blobs 表，键为 garment:<id> */
  photoBlobKey?: string;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

/** 某份旅程某一天的穿搭；按 Day.index 绑定，改出发日期时不用迁移 */
export interface Outfit {
  tripId: string;
  dayIndex: number;
  garmentIds: string[];
  note?: string;
  updatedAt: string;
}

export type PackGroup = 'docs' | 'electronics' | 'toiletries' | 'health' | 'weather' | 'other';

/** 打包清单里衣物以外的物品（衣物从每日穿搭自动汇总） */
export interface PackItem {
  id: string;
  tripId: string;
  name: string;
  group: PackGroup;
  qty?: number;
  createdAt: string;
}

/** 已装进行李的东西；ref = garment:<id> 或 item:<PackItem.id> */
export interface PackCheck {
  tripId: string;
  ref: string;
  updatedAt: string;
}

export interface BlobRecord {
  key: string;
  blob: Blob;
}

export interface Settings {
  id: 'app';
  navInChina: NavApp;
  navElsewhere: NavApp;
  lastTripId?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  id: 'app',
  navInChina: 'amap',
  navElsewhere: 'google-maps',
};

export const DEFAULT_TRANSLATE: TripTranslate = { app: 'google-translate', from: 'auto', to: 'zh-CN' };

/** UTC 瞬间与显示时区分开保存，切换国家不会悄悄改动真实起飞瞬间。 */
export interface FlightCountdownSettings {
  origin: string;
  destination: string;
  departureAt: number;
  returnAt: number;
  departureTz: string;
  returnTz: string;
}
