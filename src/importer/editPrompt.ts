// 2026-11-18：「复制给 AI 修改」—— 把 App 当前的行程（标准格式）连同修改规则一起复制，
// 用户贴到自己的 ChatGPT / Claude，说要怎么改，再把 AI 输出的完整行程贴回「重新导入」。
// 重新导入时按 日期|类型|标题 对上原来的项目，完成状态和证明文件会保留，所以要求 AI 不改没动的项目的标题。

import type { Day, Trip } from '../domain/types';
import { parseMd, type DayDraft, type ParseWarning } from './parseMd';

export function buildEditPrompt(md: string): string {
  return `你是旅行行程修改助手。下面【当前行程】是「旅程 Rundown」App 导出的行程，格式是 App 规定的，请严格保持。
我会在最后告诉你要怎么改。请按我的要求修改，然后输出修改后的完整行程。

规则：
1. 把整份结果放进一个代码块（三个反引号加 text 开头）里输出，代码块之外不要写任何解释，里面不要加 Markdown 加粗。
2. 输出完整行程，不能只输出改动的部分；没要求改的内容原样保留，一个字都不要动。
3. 格式完全照抄：# 旅程标题、## 每一天、### [类型] 时间 标题、- 字段: 值。类型只能是 flight / lodging / spot / transit / meal / note。日期一律写「日-月-年」。
4. 没要求改的行程项，标题和类型不要改（App 靠「日期 + 类型 + 标题」认出原来的项目，改了标题会丢掉它的完成状态和证明文件）。
5. 新增的行程项按同样格式写；不要编造订单号、航班号、预订状态；不确定的字段省略。
6. 每一天都要保留，日期要连续。改了出发日期或天数时，所有日期一起顺延。

【当前行程】
\`\`\`text
${md.trim()}
\`\`\`

【我要的修改】
（在这里写你要怎么改，例如：第 3 天下午加一个景点；把第 5 天的住宿换成札幌站附近）`;
}

/** 单日修改提示词：只把这一天发给 AI 修改，改完贴回即可只替换这一天 */
export function buildDayEditPrompt(dayMd: string, dayIndex: number, extra?: string): string {
  return `你是旅行行程修改助手。下面【Day ${dayIndex} 当前行程】是「旅程 Rundown」App 导出的单日行程，请按我的要求只修改这一天，并严格保持原格式输出。

规则：
1. 把修改后的整份 Day ${dayIndex} 放进一个代码块（三个反引号加 markdown 开头）里输出，代码块之外不要写解释，里面不要加 Markdown 加粗。
2. 保留「## Day ${dayIndex} | 日-月-年 | 城市 | 时区 | 当天主题」这一行和所有行程项（没要求改的项目原样保留）。
3. 每一项严格用「### [类型] 开始-结束 标题」和「- 字段: 值」。类型只能是 flight / lodging / spot / transit / meal / note。
4. 没要求改的行程项，标题和类型不要改（App 会靠它们保留原有的照片、完成勾选、关联美食/机位和证明文件）。
5. 景点可写「- 必逛: 项1；项2」，餐饮可写「- 餐别: 早餐/午餐/晚餐/小吃」和「- 必吃: 菜1；菜2」；不要编造订单号或航班号。

【Day ${dayIndex} 当前行程】
\`\`\`markdown
${dayMd.trim()}
\`\`\`

【我要的修改】
${extra?.trim() || '（在这里写你要怎么改这一天，例如：下午换一个室内备选；晚上加一家拉面店；调整时间顺序）'}`;
}

export interface ParsedDayResult {
  day?: DayDraft;
  error?: string;
  warnings: ParseWarning[];
}

const dmy = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
};

/**
 * 解析 AI 改好的单日 Markdown：
 * - 容忍外层 ```markdown / ```text 代码块围栏与前后闲聊文字；
 * - 容忍 AI 省略顶部 `# 旅程标题` 甚至省略 `## Day X` 头（自动按当前 trip + day 补齐）。
 */
export function parseDayMd(raw: string, trip: Pick<Trip, 'title' | 'homeTz' | 'destination'>, day: Pick<Day, 'index' | 'date' | 'city' | 'tz' | 'title'>): ParsedDayResult {
  const trimmed = raw.trim();
  if (!trimmed) return { warnings: [] };
  const fence = trimmed.match(/```(?:markdown|md|text|txt)?\s*\n([\s\S]*?)```/i);
  const body = (fence ? fence[1] : trimmed).trim();
  if (!body) return { error: '没有读到内容，请检查粘贴的文本', warnings: [] };

  const hasTripHead = /^\s*#\s+/m.test(body);
  const hasDayHead = /^\s*##\s+/m.test(body);

  let full = body;
  if (!hasDayHead) {
    const dayHead = `## Day ${day.index} | ${dmy(day.date)} | ${day.city} | ${day.tz}${day.title ? ` | ${day.title}` : ''}`;
    full = `${dayHead}\n\n${full}`;
  }
  if (!hasTripHead) {
    const tripHead = [
      `# ${trip.title}`,
      `- 日期: ${dmy(day.date)} ~ ${dmy(day.date)}`,
      `- 出发地时区: ${trip.homeTz}`,
      ...(trip.destination ? [`- 目的地: ${trip.destination}`] : []),
    ].join('\n');
    full = `${tripHead}\n\n${full}`;
  }

  const res = parseMd(full);
  if (!res.days.length) {
    return { error: res.errors[0] || '没有识别到有效的单日行程，请确认包含「### [类型] 标题」', warnings: res.warnings };
  }
  const picked = res.days.find((d) => d.index === day.index) ?? res.days[0];
  if (!picked.items.length) {
    return { error: '这一天里没有识别到任何行程项（需要「### [spot] 09:00 标题」这样的格式）', warnings: res.warnings };
  }
  // 强制保持原本这一天的日期和序号，避免 AI 改错日期导致 key 全部错位
  const normalized: DayDraft = {
    ...picked,
    index: day.index,
    date: day.date,
    tz: picked.tz || day.tz,
    city: picked.city || day.city,
  };
  return { day: normalized, warnings: res.warnings };
}
