// 2026-12-09 拍照打卡机位专区：按旅程分册，两级结构（主题 → 多个机位），支持自定义分类、已拍打卡与成品对比。
import { DEFAULT_SETTINGS, type Settings } from './types';
import { amapText, cityOfAddress, directionsUrl, searchUrl } from '../links/maps';

export interface PhotoSpotCategory {
  key: string;
  label: string;
}

export const DEFAULT_PHOTO_CATEGORIES: PhotoSpotCategory[] = [
  { key: 'landmark', label: '地标 / 建筑' },
  { key: 'street', label: '街景 / 氛围' },
  { key: 'nature', label: '自然 / 风景' },
  { key: 'night', label: '夜景 / 蓝调' },
  { key: 'portrait', label: '人像 / 咖啡店' },
];

export type PhotoSpotTime = 'dawn' | 'day' | 'sunset' | 'night';

export const PHOTO_TIMES: { key: PhotoSpotTime; label: string }[] = [
  { key: 'dawn', label: '清晨' },
  { key: 'day', label: '白天' },
  { key: 'sunset', label: '日落黄金' },
  { key: 'night', label: '蓝调夜景' },
];
export const PHOTO_TIME_LABEL: Record<PhotoSpotTime, string> = {
  dawn: '清晨',
  day: '白天',
  sunset: '日落黄金',
  night: '蓝调夜景',
};

export const PHOTO_FOCALS = ['0.5x 广角', '1x 标准', '2x 人像', '3x+ 长焦'] as const;

/** 拍照主题（例如「浅草寺」「富士山」「小樽运河」），点进去包含多个具体机位 */
export interface PhotoTheme {
  id: string;
  tripId: string;
  name: string;
  category: string;
  /** 2026-12-30：地点分区 / 商圈（例如：浅草、涩谷、小樽），用于分区筛选 */
  area?: string;
  coverKey?: string;
  address?: string;
  note?: string;
  order: number;
  createdAt: string;
  updatedAt: string;
}

/** 具体机位（例如浅草寺下的「雷门」「五重塔侧拍」） */
export interface PhotoSpot {
  id: string;
  tripId: string;
  themeId: string;
  name: string;
  /** 参考样片（cloud:<sha256>） */
  refPhotoKey?: string;
  /** 自己现场拍的成品照（cloud:<sha256>） */
  shotPhotoKey?: string;
  /** 是否已拍打卡 */
  shot?: boolean;
  address?: string;
  lat?: number;
  lng?: number;
  bestTime?: PhotoSpotTime;
  timeNote?: string;
  /** 站位 & 构图指南 */
  standingTip?: string;
  /** 建议焦段，例如 0.5x / 1x / 2x / 3x */
  focal?: string;
  /** 穿搭 / 姿势 / 道具建议 */
  poseTip?: string;
  /** 门票 / 预约 / 限制 */
  ticketNote?: string;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export type PhotoThemeDraft = Pick<PhotoTheme, 'name' | 'category' | 'area' | 'address' | 'note' | 'coverKey'>;
export type PhotoSpotDraft = Pick<
  PhotoSpot,
  'name' | 'refPhotoKey' | 'shotPhotoKey' | 'shot' | 'address' | 'lat' | 'lng' | 'bestTime' | 'timeNote' | 'standingTip' | 'focal' | 'poseTip' | 'ticketNote'
>;

export function categoriesOfTrip(custom?: PhotoSpotCategory[]): PhotoSpotCategory[] {
  if (!custom?.length) return DEFAULT_PHOTO_CATEGORIES;
  const cleaned = custom.filter((c) => c.key.trim() && c.label.trim());
  return cleaned.length ? cleaned : DEFAULT_PHOTO_CATEGORIES;
}

export function photoThemeAreasOf(list: Pick<PhotoTheme, 'area'>[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of list) {
    const a = t.area?.trim();
    if (a && !seen.has(a)) {
      seen.add(a);
      out.push(a);
    }
  }
  return out;
}

export function sortThemes(list: PhotoTheme[]): PhotoTheme[] {
  return [...list].sort((a, b) => b.order - a.order || b.createdAt.localeCompare(a.createdAt));
}

export function sortSpots(list: PhotoSpot[]): PhotoSpot[] {
  return [...list].sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
}

/** 机位导航链接：有坐标用坐标，中国大陆用高德，其他用设置里的地图 */
export function navUrlForSpot(
  spot: Pick<PhotoSpot, 'name' | 'address' | 'lat' | 'lng'>,
  theme?: Pick<PhotoTheme, 'name' | 'address'>,
  settings: Settings = DEFAULT_SETTINGS,
): { url: string; copy: string } | undefined {
  const addr = spot.address?.trim() || theme?.address?.trim() || '';
  const name = spot.name.trim() || theme?.name.trim() || '';
  const hasCoords = typeof spot.lat === 'number' && typeof spot.lng === 'number' && Number.isFinite(spot.lat) && Number.isFinite(spot.lng);
  if (!addr && !hasCoords && !name) return undefined;
  const inCn = isMainlandChina(addr || name, spot.lat, spot.lng);
  const app = inCn ? settings.navInChina : settings.navElsewhere;
  const copy = [name, addr].filter(Boolean).join(' ') || (hasCoords ? `${spot.lat},${spot.lng}` : '');
  if (app === 'amap') {
    const city = cityOfAddress(addr);
    const base = name || addr;
    const q = base ? amapText(city && !base.includes(city) ? `${city} ${base}` : base) : '';
    if (q) return { url: searchUrl('amap', q), copy: q };
    if (hasCoords) return { url: directionsUrl('amap', `${spot.lat},${spot.lng}`), copy };
  }
  if (hasCoords) return { url: searchUrl(app, `${spot.lat},${spot.lng}`), copy };
  const q = [name, addr].filter(Boolean).join(' ');
  return q ? { url: searchUrl(app, q), copy: q } : undefined;
}

const CN_HINT = /(中国|北京|上海|天津|重庆|广州|深圳|成都|杭州|南京|武汉|西安|苏州|厦门|青岛|长沙|南宁|桂林|昆明|丽江|大理|三亚|海口|拉萨|乌鲁木齐|哈尔滨|沈阳|大连|长春|济南|郑州|合肥|福州|南昌|贵阳|太原|兰州|银川|西宁|呼和浩特|广西|广东|四川|云南|浙江|江苏|福建|湖南|湖北|陕西|山西|山东|河南|河北|安徽|江西|贵州|青海|甘肃|宁夏|新疆|西藏|内蒙古|辽宁|吉林|黑龙江|海南)/;
const NON_CN = /(香港|澳門|澳门|台灣|台湾|日本|東京|东京|大阪|京都|北海道|札幌|小樽|函館|函馆|富士山|韩国|首尔|新加坡|马来西亚|泰国|曼谷|清迈)/;

function isMainlandChina(text: string, lat?: number, lng?: number): boolean {
  if (NON_CN.test(text)) return false;
  if (CN_HINT.test(text)) return true;
  if (typeof lat === 'number' && typeof lng === 'number') {
    return lat >= 18 && lat <= 53.5 && lng >= 73.5 && lng <= 135 && !(lat < 25.5 && lng > 119.5 && lng < 122.5);
  }
  return false;
}

/** 根据参考链接网址识别简短来源名（用于日程参考链接卡片角标，绝不显示丑陋原网址） */
export function linkSourceLabel(url: string): string {
  try {
    const host = new URL(url.trim()).hostname.replace(/^www\./, '').toLowerCase();
    if (host.includes('xiaohongshu.com') || host.includes('xhslink.com')) return '小红书';
    if (host.includes('instagram.com') || host.includes('instagr.am')) return 'Instagram';
    if (host.includes('youtube.com') || host.includes('youtu.be')) return 'YouTube';
    if (host.includes('tiktok.com')) return 'TikTok';
    if (host.includes('douyin.com')) return '抖音';
    if (host.includes('bilibili.com') || host.includes('b23.tv')) return 'B站';
    if (host.includes('dianping.com')) return '大众点评';
    if (host.includes('tabelog.com')) return 'Tabelog';
    if (host.includes('google.') && url.includes('maps')) return 'Google Maps';
    if (host.includes('amap.com')) return '高德地图';
    if (host.includes('mafengwo.cn')) return '马蜂窝';
    if (host.includes('zhihu.com')) return '知乎';
    return host.split('.')[0] || '链接';
  } catch {
    return '链接';
  }
}

/** AI 批量导入机位提示词（针对某个主题生成多个具体机位） */
export function photoSpotImportPrompt(themeName: string, tripTitle?: string): string {
  return [
    `请帮我整理「${themeName}」${tripTitle ? `（${tripTitle}）` : ''} 的高出片率拍照打卡机位清单。`,
    '请直接输出 JSON 数组（不要多余解释），每个机位包含以下字段：',
    '```json',
    '[',
    '  {',
    '    "name": "机位名称（如：雷门侧拍五重塔）",',
    '    "address": "准确站位地址或地标参考",',
    '    "bestTime": "dawn | day | sunset | night 之一",',
    '    "timeNote": "最佳光线/避人时间说明（选填）",',
    '    "focal": "建议焦段，如 0.5x 广角 / 1x 标准 / 2x 人像 / 3x+ 长焦（选填）",',
    '    "standingTip": "具体站在哪里、怎么构图（选填）",',
    '    "poseTip": "穿搭、姿势或道具建议（选填）",',
    '    "ticketNote": "门票、预约或三脚架限制（选填）"',
    '  }',
    ']',
    '```',
  ].join('\n');
}

/** 解析 AI 回复的机位 JSON（兼容代码块包裹与常见中文时段词） */
export function parsePhotoSpotImport(raw: string): { spots: PhotoSpotDraft[]; error?: string } {
  const m = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (m ? m[1] : raw).trim();
  if (!body) return { spots: [], error: '请先粘贴 AI 回复的内容' };
  let arr: unknown;
  try {
    const start = body.indexOf('[');
    const end = body.lastIndexOf(']');
    arr = JSON.parse(start >= 0 && end > start ? body.slice(start, end + 1) : body);
  } catch {
    return { spots: [], error: '没能识别出 JSON 格式，请把 AI 回复的整段重新粘贴进来' };
  }
  if (!Array.isArray(arr)) return { spots: [], error: '格式不对：需要机位数组' };
  const normTime = (v: unknown): PhotoSpotTime | undefined => {
    if (typeof v !== 'string') return undefined;
    const s = v.trim().toLowerCase();
    if (s === 'dawn' || s.includes('清') || s.includes('早')) return 'dawn';
    if (s === 'day' || s.includes('白') || s.includes('午')) return 'day';
    if (s === 'sunset' || s.includes('落') || s.includes('黄昏') || s.includes('傍晚')) return 'sunset';
    if (s === 'night' || s.includes('夜') || s.includes('蓝调')) return 'night';
    return undefined;
  };
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const spots: PhotoSpotDraft[] = [];
  for (const row of arr) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const name = str(r.name);
    if (!name) continue;
    spots.push({
      name,
      address: str(r.address),
      bestTime: normTime(r.bestTime),
      timeNote: str(r.timeNote),
      focal: str(r.focal),
      standingTip: str(r.standingTip),
      poseTip: str(r.poseTip),
      ticketNote: str(r.ticketNote),
    });
  }
  if (!spots.length) return { spots: [], error: '没有识别到任何机位名称' };
  return { spots };
}
