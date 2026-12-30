// 2026-11-19 美食「AI 批量添加」& 2026-12-30「AI 一键补全已有美食的地区与必吃」
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import d from './Database.module.css';
import { FoodShell } from './FoodShell';
import { BackHeader } from '../../components/Layout';
import { Button, FilterChips, InfoBanner } from '../../components/Basics';
import { useFoodEntries, useFoodTrip } from '../../hooks/food';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/schema';
import { addFoodEntries, patchFoodEntries } from '../../db/food';
import { FOOD_CATEGORY_LABEL, fmtBudget } from '../../domain/food';
import {
  buildFoodEnrichPrompt,
  buildFoodPrompt,
  FOOD_WARNING_TEXT,
  parseFoodEnrich,
  parseFoodText,
} from '../../importer/foodImport';
import { copyText } from '../../lib/files';
import { toast } from '../../store/ui';
import { backToGallery } from './DatabasePage';

const norm = (s: string) => s.replace(/[\s()（）·\-]/g, '').toLowerCase();

type Mode = 'add' | 'enrich';

export default function FoodImportPage() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [mode, setMode] = useState<Mode>(() => (sp.get('mode') === 'enrich' ? 'enrich' : 'add'));
  const trip = useFoodTrip();
  const foods = useFoodEntries();
  const full = useLiveQuery(async () => (trip ? db.trips.get(trip.id) : undefined), [trip?.id]);

  // 批量新增模式
  const [extra, setExtra] = useState('');
  const [text, setText] = useState('');
  const [off, setOff] = useState<Set<number>>(new Set());
  const [touched, setTouched] = useState(false);

  // 补全已有美食模式
  const [enrichScope, setEnrichScope] = useState<'missing' | 'all'>('missing');
  const [enrichText, setEnrichText] = useState('');
  const [enrichOff, setEnrichOff] = useState<Set<string>>(new Set());

  const [busy, setBusy] = useState(false);

  const have = useMemo(() => new Set((foods ?? []).map((f) => norm(f.restaurantName) + '|' + norm(f.name))), [foods]);
  const parsed = useMemo(() => parseFoodText(text), [text]);
  const rows = parsed.foods.map((p, i) => {
    const dup = have.has(norm(p.draft.restaurantName) + '|' + norm(p.draft.name));
    return { ...p, i, dup };
  });
  const isOn = (r: (typeof rows)[number]) => (touched ? !off.has(r.i) : !r.dup);
  const picked = rows.filter(isOn);

  const missingFoods = useMemo(
    () => (foods ?? []).filter((f) => !f.area?.trim() || !(f.mustEat && f.mustEat.length)),
    [foods],
  );
  const enrichTargets = enrichScope === 'missing' && missingFoods.length > 0 ? missingFoods : (foods ?? []);
  const enrichParsed = useMemo(() => parseFoodEnrich(enrichText, foods ?? []), [enrichText, foods]);
  const enrichPicked = enrichParsed.matched.filter((m) => !enrichOff.has(m.id));

  const copyPrompt = async () => {
    const ok = await copyText(
      buildFoodPrompt({
        tripTitle: trip?.title ?? '',
        startDate: full?.startDate,
        endDate: full?.endDate,
        existing: (foods ?? []).map((f) => f.restaurantName),
        extra,
      }),
    );
    toast(ok ? '提示词已复制，去贴给 AI' : '复制失败，请再试一次');
  };

  const copyEnrichPrompt = async () => {
    if (!enrichTargets.length) return toast('没有可补全的美食');
    const ok = await copyText(buildFoodEnrichPrompt(trip?.title ?? '', enrichTargets));
    toast(ok ? `已复制 ${enrichTargets.length} 家美食的补全提示词` : '复制失败，请再试一次');
  };

  const toggle = (i: number) => {
    const base = touched ? off : new Set(rows.filter((r) => r.dup).map((r) => r.i));
    const n = new Set(base);
    if (n.has(i)) n.delete(i);
    else n.add(i);
    setOff(n);
    setTouched(true);
  };

  const toggleEnrich = (id: string) => {
    const n = new Set(enrichOff);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setEnrichOff(n);
  };

  const runAdd = async () => {
    if (!trip || !picked.length) return;
    setBusy(true);
    try {
      const n = await addFoodEntries(trip.id, picked.map((r) => r.draft));
      toast(`已导入 ${n} 道美食，可以逐个补照片、修改`);
      nav('/food/database', { replace: true });
    } catch (e) {
      toast(`导入失败：${(e as Error).message || '请再试一次'}`);
    } finally {
      setBusy(false);
    }
  };

  const runEnrich = async () => {
    if (!enrichPicked.length) return;
    setBusy(true);
    try {
      const n = await patchFoodEntries(enrichPicked);
      toast(`已更新 ${n} 道美食的地区与必吃清单`);
      nav('/food/database', { replace: true });
    } catch (e) {
      toast(`更新失败：${(e as Error).message || '请再试一次'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FoodShell>
      <div className={d.page}>
        <BackHeader title={mode === 'enrich' ? 'AI 补全地区与必吃' : 'AI 批量添加美食'} onBack={() => backToGallery(nav)} />
        <main className={d.main}>
          {trip === null ? (
            <InfoBanner variant="info">请先导入或选择一份旅程。</InfoBanner>
          ) : (
            <div className={d.form}>
              <FilterChips
                options={[
                  { value: 'add' as Mode, label: '批量新增美食' },
                  { value: 'enrich' as Mode, label: `补全已有地区/必吃${missingFoods.length ? ` (${missingFoods.length})` : ''}` },
                ]}
                value={mode}
                onChange={setMode}
              />

              {mode === 'add' ? (
                <>
                  <section className={d.section}>
                    <h2 className={d.sectionTitle}>① 复制提示词</h2>
                    <p className={d.emptyText}>
                      会带上「{trip?.title ?? ''}」和已有的店，并让 AI 自动加上「地区分区」和「推荐必吃清单」，贴给 ChatGPT / Claude（开联网搜索更准）。
                    </p>
                    <label className={d.field}>
                      <span className={d.label}>额外要求（可不填）</span>
                      <textarea className={d.textarea} rows={2} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="例如：15 家，口味清淡，要有早餐" />
                    </label>
                    <Button icon="Copy" block onClick={() => void copyPrompt()}>
                      复制提示词
                    </Button>
                  </section>
                  <section className={d.section}>
                    <h2 className={d.sectionTitle}>② 贴回 AI 的回答</h2>
                    <textarea
                      className={d.textarea}
                      rows={8}
                      value={text}
                      onChange={(e) => {
                        setText(e.target.value);
                        setTouched(false);
                        setOff(new Set());
                      }}
                      placeholder="把 AI 整段回答粘贴到这里"
                      aria-label="AI 的回答"
                    />
                    {text.trim() && rows.length === 0 && (
                      <InfoBanner variant="warning">没读到美食。请确认 AI 按「## 美食名称」加「- 字段: 内容」的格式回答。</InfoBanner>
                    )}
                  </section>
                  {rows.length > 0 && (
                    <section className={d.section}>
                      <h2 className={d.sectionTitle}>③ 确认（读到 {rows.length} 道）</h2>
                      <ul className={d.list}>
                        {rows.map((r) => (
                          <li key={r.i} className={d.row}>
                            <label className={d.importRow}>
                              <input type="checkbox" checked={isOn(r)} onChange={() => toggle(r.i)} />
                              <span className={d.rowText}>
                                <strong className={d.rowName}>{r.draft.name}</strong>
                                <span className={d.rowSub}>
                                  {r.draft.restaurantName}
                                  {r.draft.address ? ` · ${r.draft.address}` : ''}
                                </span>
                                {r.draft.mustEat && r.draft.mustEat.length > 0 && (
                                  <span className={d.rowSub}>必吃：{r.draft.mustEat.join('；')}</span>
                                )}
                                <span className={d.rowMeta}>
                                  <span className={d.tag}>{FOOD_CATEGORY_LABEL[r.draft.category]}</span>
                                  {r.draft.area && <span className={d.tag}>{r.draft.area}</span>}
                                  {r.draft.budget && <span className={d.budget}>{fmtBudget(r.draft.budget)}</span>}
                                  {r.dup && <span className={d.warn}>已有这家，默认不导入</span>}
                                  {r.warnings.map((w) => (
                                    <span key={w} className={d.warn}>
                                      {FOOD_WARNING_TEXT[w]}
                                    </span>
                                  ))}
                                </span>
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                      <Button block disabled={busy || !picked.length} onClick={() => void runAdd()}>
                        {busy ? '导入中…' : `导入 ${picked.length} 道`}
                      </Button>
                    </section>
                  )}
                </>
              ) : (
                <>
                  <section className={d.section}>
                    <h2 className={d.sectionTitle}>① 复制补全提示词</h2>
                    <p className={d.emptyText}>
                      自动把当前美食专区里还没分地区或还没填必吃清单的店整理成提示词，贴给 AI 后即可一键批量补全，不会动你原有的照片和资料。
                    </p>
                    {(foods ?? []).length === 0 ? (
                      <InfoBanner variant="info">还没有已有美食，先切到「批量新增美食」添加几家吧。</InfoBanner>
                    ) : (
                      <>
                        {missingFoods.length > 0 && missingFoods.length < (foods ?? []).length && (
                          <FilterChips
                            options={[
                              { value: 'missing' as const, label: `仅缺地区/必吃 (${missingFoods.length})` },
                              { value: 'all' as const, label: `全部已有美食 (${(foods ?? []).length})` },
                            ]}
                            value={enrichScope}
                            onChange={setEnrichScope}
                          />
                        )}
                        <Button icon="Copy" block onClick={() => void copyEnrichPrompt()}>
                          复制补全提示词（{enrichTargets.length} 家）
                        </Button>
                      </>
                    )}
                  </section>

                  <section className={d.section}>
                    <h2 className={d.sectionTitle}>② 贴回 AI 的回答</h2>
                    <textarea
                      className={d.textarea}
                      rows={8}
                      value={enrichText}
                      onChange={(e) => {
                        setEnrichText(e.target.value);
                        setEnrichOff(new Set());
                      }}
                      placeholder="把 AI 回复的地区与必吃结果粘贴到这里"
                      aria-label="AI 补全结果"
                    />
                    {enrichText.trim() && enrichParsed.matched.length === 0 && (
                      <InfoBanner variant="warning">没匹配到已有美食。请确认 AI 保留了「## 美食名称」并包含「- 地区:」或「- 必吃:」。</InfoBanner>
                    )}
                  </section>

                  {enrichParsed.matched.length > 0 && (
                    <section className={d.section}>
                      <h2 className={d.sectionTitle}>③ 确认补全（匹配 {enrichParsed.matched.length} 家）</h2>
                      <ul className={d.list}>
                        {enrichParsed.matched.map((m) => (
                          <li key={m.id} className={d.row}>
                            <label className={d.importRow}>
                              <input type="checkbox" checked={!enrichOff.has(m.id)} onChange={() => toggleEnrich(m.id)} />
                              <span className={d.rowText}>
                                <strong className={d.rowName}>{m.name}</strong>
                                {m.mustEat && m.mustEat.length > 0 && <span className={d.rowSub}>必吃：{m.mustEat.join('；')}</span>}
                                <span className={d.rowMeta}>
                                  {m.area && <span className={d.tag}>地区：{m.area}</span>}
                                  {m.mustEat && m.mustEat.length > 0 && <span className={d.tag}>必吃 {m.mustEat.length} 项</span>}
                                </span>
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                      <Button block disabled={busy || !enrichPicked.length} onClick={() => void runEnrich()}>
                        {busy ? '更新中…' : `一键补全 ${enrichPicked.length} 家`}
                      </Button>
                    </section>
                  )}
                </>
              )}
            </div>
          )}
        </main>
      </div>
    </FoodShell>
  );
}
