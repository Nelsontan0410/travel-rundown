import { useMemo, useState } from 'react';
import p from './Page.module.css';
import { Sheet } from '../components/Layout';
import { Button, InfoBanner } from '../components/Basics';
import { Field } from '../components/Form';
import { dayToMd } from '../importer/serialize';
import { buildDayEditPrompt, parseDayMd } from '../importer/editPrompt';
import { replaceDayItems } from '../db/repo';
import { copyText, downloadBlob, pickFile } from '../lib/files';
import { fmtTimeRange, SEP } from '../domain/format';
import { TYPE_LABEL } from '../domain/rules';
import { toast } from '../store/ui';
import type { Day, Item, Trip } from '../domain/types';

export function DayAiEditSheet({
  open,
  onClose,
  trip,
  day,
  items,
}: {
  open: boolean;
  onClose: () => void;
  trip: Trip;
  day: Day;
  items: Item[];
}) {
  const [extra, setExtra] = useState('');
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState(false);

  const dayMd = useMemo(() => dayToMd(trip, day, items), [trip, day, items]);
  const parsed = useMemo(() => parseDayMd(raw, trip, day), [raw, trip, day]);

  const diffSummary = useMemo(() => {
    if (!parsed.day) return null;
    const oldKeys = new Set(items.map((i) => i.key));
    const newKeys = new Set(parsed.day.items.map((i) => i.key));
    let kept = 0;
    let added = 0;
    for (const k of newKeys) {
      if (oldKeys.has(k)) kept += 1;
      else added += 1;
    }
    let removed = 0;
    for (const k of oldKeys) if (!newKeys.has(k)) removed += 1;
    return { total: parsed.day.items.length, kept, added, removed };
  }, [parsed.day, items]);

  const handleCopyPrompt = async () => {
    const ok = await copyText(buildDayEditPrompt(dayMd, day.index, extra));
    toast(ok ? `已复制 Day ${day.index} 修改提示词，去贴给 AI` : '复制失败，请再试一次');
  };

  const handleDownloadMd = () => {
    const safeCity = day.city.replace(/[\\/:*?"<>|\s]+/g, '_');
    const filename = `Day${day.index}-${day.date}-${safeCity}.md`;
    downloadBlob(new Blob([dayMd], { type: 'text/markdown;charset=utf-8' }), filename);
    toast(`已下载 ${filename}`);
  };

  const handlePickFile = async () => {
    const file = await pickFile('.md,.markdown,.txt,text/markdown,text/plain');
    if (!file) return;
    try {
      const text = await file.text();
      setRaw(text);
      toast(`已读取 ${file.name}`);
    } catch {
      toast('读取文件失败，请直接复制粘贴内容');
    }
  };

  const handleApply = async () => {
    if (!parsed.day) return;
    setBusy(true);
    try {
      await replaceDayItems(trip.id, day.id, parsed.day);
      toast(`已更新 Day ${day.index}（共 ${parsed.day.items.length} 项）`);
      setRaw('');
      setExtra('');
      onClose();
    } catch (e) {
      toast(`更新失败：${(e as Error).message || '请再试一次'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title={`AI 改 Day ${day.index}`}>
      <div className={p.pickerBody}>
        <div className={p.filterGroup}>
          <span className={p.filterGroupTitle}>① 拉出当天行程给 AI 修改</span>
          <Field label="想怎么改（可选，会自动拼进提示词）">
            <textarea
              className={p.textarea}
              rows={2}
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              placeholder="例如：下午换一个室内景点；晚餐换成拉面；顺一下路线时间"
            />
          </Field>
          <div className={p.twoButtons}>
            <Button type="button" icon="Copy" onClick={() => void handleCopyPrompt()}>
              复制 AI 提示词
            </Button>
            <Button type="button" variant="outline" icon="Download" onClick={handleDownloadMd}>
              下载当天 .md
            </Button>
          </div>
        </div>

        <div className={p.filterGroup}>
          <div className={p.filterGroupHead}>
            <span className={p.filterGroupTitle}>② 放回 AI 改好的内容</span>
            <button type="button" className={p.filterClearLink} onClick={() => void handlePickFile()}>
              上传 .md / .txt 文件
            </button>
          </div>
          <textarea
            className={p.textarea}
            rows={7}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            placeholder="把 AI 回复的 Day Markdown 粘贴到这里，或点右上角上传 .md 文件"
            aria-label="粘贴修改后的单日 Markdown"
          />
          {parsed.error && <InfoBanner variant="warning">{parsed.error}</InfoBanner>}
        </div>

        {parsed.day && diffSummary && (
          <div className={p.linkedCard}>
            <span className={p.photoLinkTitle}>
              预览 Day {day.index}
              {parsed.day.title ? `${SEP}${parsed.day.title}` : ''}（共 {diffSummary.total} 项）
            </span>
            <span className={p.linkedCardHint}>
              保留/更新 {diffSummary.kept} · 新增 {diffSummary.added} · 移除 {diffSummary.removed}（同名同类型会自动保留原有照片、打卡和关联）
            </span>
            <div className={p.sheetList}>
              {parsed.day.items.map((it, i) => {
                const time = fmtTimeRange(it.start, it.end, it.endDayOffset) || it.timeNote || '全天';
                return (
                  <div key={`${it.key}-${i}`} className={p.pickItem}>
                    <span className={p.pickText}>
                      <span className={p.pickerItemTitle}>{it.title}</span>
                      <span className={p.pickSub}>
                        {time}
                        {SEP}
                        {TYPE_LABEL[it.type]}
                        {it.place?.name && it.place.name !== it.title ? `${SEP}${it.place.name}` : ''}
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
            <Button type="button" block icon="CheckCircle2" disabled={busy} onClick={() => void handleApply()}>
              {busy ? '正在更新…' : `确认替换 Day ${day.index}`}
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}
