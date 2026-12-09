import { useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import s from './Photos.module.css';
import p from '../Page.module.css';
import { Screen, BackHeader } from '../../components/Layout';
import { Button, SectionTitle } from '../../components/Basics';
import { Field } from '../../components/Form';
import { TripThemeScope } from '../../components/TripTheme';
import { usePhotoTheme } from '../../hooks/photoSpots';
import { addPhotoSpotsBatch } from '../../db/photoSpots';
import { parsePhotoSpotImport, PHOTO_TIME_LABEL, photoSpotImportPrompt } from '../../domain/photoSpots';
import { copyWithToast } from '../../links/openLink';
import { toast } from '../../store/ui';

export default function PhotoImportPage() {
  const nav = useNavigate();
  const { themeId } = useParams();
  const [sp] = useSearchParams();
  const fromPath = sp.get('from');
  const data = usePhotoTheme(themeId);

  const [raw, setRaw] = useState('');
  const [deselected, setDeselected] = useState<Set<number>>(new Set());

  const parsed = useMemo(() => (raw.trim() ? parsePhotoSpotImport(raw) : { spots: [] }), [raw]);

  if (data === null) return <Navigate to="/photos" replace />;
  if (!data) return <Screen tab="photos" header={<BackHeader title="AI 批量导入机位" />}>{null}</Screen>;

  const { trip, theme } = data;
  const prompt = photoSpotImportPrompt(theme.name, trip.title);
  const picked = parsed.spots.filter((_, i) => !deselected.has(i));

  const toggleIdx = (i: number) => {
    const next = new Set(deselected);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setDeselected(next);
  };

  const handleImport = async () => {
    if (!picked.length) return toast('请至少勾选一个机位');
    const n = await addPhotoSpotsBatch(trip.id, theme.id, picked);
    toast(`已导入 ${n} 个机位`);
    nav(`/photos/theme/${theme.id}${fromPath ? `?from=${encodeURIComponent(fromPath)}` : ''}`, { replace: true });
  };

  return (
    <>
      <TripThemeScope theme={trip.theme} />
      <Screen
        tab="photos"
        header={
          <BackHeader
            title={`AI 导入 · ${theme.name}`}
            onBack={() => nav(`/photos/theme/${theme.id}${fromPath ? `?from=${encodeURIComponent(fromPath)}` : ''}`)}
          />
        }
        bottom={
          <Button icon="CheckCircle2" disabled={!picked.length} onClick={() => void handleImport()}>
            {picked.length ? `导入已选 ${picked.length} 个机位` : '先粘贴 AI 返回结果'}
          </Button>
        }
      >
        <SectionTitle first>第 1 步：复制提示词发给 AI</SectionTitle>
        <p className={s.summarySub} style={{ marginBottom: 'var(--space-2)' }}>
          把下面提示词发给 ChatGPT / Claude / DeepSeek 或小红书整理助手，它会自动输出「{theme.name}」的机位 JSON 清单。
        </p>
        <Button variant="outline" icon="Copy" onClick={() => void copyWithToast(prompt, '已复制机位提示词')}>
          复制 AI 提示词
        </Button>

        <SectionTitle>第 2 步：粘贴 AI 返回的内容</SectionTitle>
        <Field label="AI 输出（支持直接粘贴整段含 JSON 的回复）" error={parsed.error}>
          <textarea
            className={p.textarea}
            rows={7}
            placeholder="把 AI 回复的 JSON 粘贴到这里…"
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              setDeselected(new Set());
            }}
          />
        </Field>

        {parsed.spots.length > 0 && (
          <>
            <SectionTitle>第 3 步：确认要导入的机位（{picked.length}/{parsed.spots.length}）</SectionTitle>
            <div className={s.importList}>
              {parsed.spots.map((item, i) => {
                const checked = !deselected.has(i);
                return (
                  <label key={`${item.name}-${i}`} className={s.importItem}>
                    <input type="checkbox" checked={checked} onChange={() => toggleIdx(i)} />
                    <div className={s.importBody}>
                      <span className={s.importName}>{item.name}</span>
                      <span className={s.importMeta}>
                        {[
                          item.bestTime ? PHOTO_TIME_LABEL[item.bestTime] : '',
                          item.focal,
                          item.timeNote,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      {item.standingTip && <span className={s.importMeta}>{item.standingTip}</span>}
                    </div>
                  </label>
                );
              })}
            </div>
          </>
        )}
      </Screen>
    </>
  );
}
