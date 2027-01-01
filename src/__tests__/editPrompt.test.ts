// 2026-11-18：「复制给 AI 修改」—— AI 原样输出（放在代码块里）时，贴回来能读成同一份行程
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import hokkaido from '../../qa/fixtures/hokkaido.md?raw';
import { parseMd } from '../importer/parseMd';
import { buildDayEditPrompt, buildEditPrompt, parseDayMd } from '../importer/editPrompt';
import { dayToMd } from '../importer/serialize';
import { db } from '../db/schema';
import { replaceDayItems, saveImport, updateItem } from '../db/repo';

describe('复制给 AI 修改', () => {
  it('提示词里带完整行程；AI 原样返回的代码块能直接导入', () => {
    const prompt = buildEditPrompt(hokkaido);
    expect(prompt).toContain(hokkaido.trim());
    expect(prompt).toContain('【我要的修改】');
    const block = prompt.slice(prompt.indexOf('```text'), prompt.indexOf('```', prompt.indexOf('```text') + 3) + 3);
    const a = parseMd(hokkaido);
    const b = parseMd(block);
    expect(b.trip.title).toBe(a.trip.title);
    expect(b.days.length).toBe(a.days.length);
    expect(b.days.flatMap((d) => d.items.map((i) => i.title))).toEqual(a.days.flatMap((d) => d.items.map((i) => i.title)));
  });

  it('单日拉出、AI 修改再放回：只替换这一天，保留同项照片与关联，其他天不受影响', async () => {
    await db.delete();
    await db.open();
    const md = `# 东京 2 天
- 日期: 10-01-2027 ~ 11-01-2027
- 出发地时区: Asia/Singapore
- 目的地: 日本

## Day 1 | 10-01-2027 | 东京 | Asia/Tokyo | 浅草与秋叶原

### [spot] 09:00-11:00 浅草寺
- 地点: 浅草寺

### [meal] 12:30-13:30 博多风龙
- 餐别: 午餐

## Day 2 | 11-01-2027 | 东京 | Asia/Tokyo | 银座

### [spot] 10:00 银座购物
`;
    const tripId = await saveImport(parseMd(md), md);
    const trip = (await db.trips.get(tripId))!;
    const days = (await db.days.where('tripId').equals(tripId).toArray()).sort((a, b) => a.index - b.index);
    const day1 = days[0];
    const day2 = days[1];
    const day1Items = await db.items.where('dayId').equals(day1.id).toArray();
    const spot1 = day1Items.find((i) => i.title === '浅草寺')!;
    await updateItem(spot1.id, { photos: ['cloud:abc123'], photoThemeId: 'theme-1' });

    const exported = dayToMd(trip, day1, await db.items.where('dayId').equals(day1.id).toArray());
    expect(exported).toContain('## Day 1 | 10-01-2027');
    expect(exported).not.toContain('Day 2');

    const dayPrompt = buildDayEditPrompt(exported, 1, '下午加晴空塔');
    expect(dayPrompt).toContain('下午加晴空塔');

    // 模拟 AI 只返回代码块里修改后的 Day 1（保留浅草寺、删掉博多风龙、新增晴空塔）
    const aiReply = `好的，已经帮你调整好 Day 1：
\`\`\`markdown
## Day 1 | 10-01-2027 | 东京 | Asia/Tokyo | 浅草与晴空塔

### [spot] 09:00-11:00 浅草寺
- 地点: 浅草寺
- 备注: 早点去避开人流

### [spot] 14:00-16:00 东京晴空塔
- 地点: 东京晴空塔
\`\`\`
`;
    const parsed = parseDayMd(aiReply, trip, day1);
    expect(parsed.error).toBeUndefined();
    expect(parsed.day?.items.map((i) => i.title)).toEqual(['浅草寺', '东京晴空塔']);

    await replaceDayItems(tripId, day1.id, parsed.day!);

    const afterDay1 = (await db.items.where('dayId').equals(day1.id).toArray()).sort((a, b) => a.order - b.order);
    expect(afterDay1.map((i) => i.title)).toEqual(['浅草寺', '东京晴空塔']);
    // 浅草寺原有的照片和机位主题关联完整保留
    expect(afterDay1[0].photos).toEqual(['cloud:abc123']);
    expect(afterDay1[0].photoThemeId).toBe('theme-1');
    // Day 2 完全不受影响
    const afterDay2 = await db.items.where('dayId').equals(day2.id).toArray();
    expect(afterDay2.map((i) => i.title)).toEqual(['银座购物']);
  });
});
