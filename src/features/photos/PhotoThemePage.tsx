import { useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import s from './Photos.module.css';
import p from '../Page.module.css';
import { Screen, BackHeader, Sheet, Dialog } from '../../components/Layout';
import { Button } from '../../components/Basics';
import { Field, TextInput } from '../../components/Form';
import { Icon } from '../../components/Icon';
import { TripThemeScope } from '../../components/TripTheme';
import { ingestItemPhotos } from '../../components/ItemPhotos';
import { useBlobUrl } from '../../hooks/data';
import { usePhotoTheme } from '../../hooks/photoSpots';
import {
  addPhotoSpot,
  deletePhotoSpot,
  deletePhotoTheme,
  setPhotoSpotShotPhoto,
  togglePhotoSpotShot,
  updatePhotoSpot,
  updatePhotoTheme,
} from '../../db/photoSpots';
import {
  navUrlForSpot,
  PHOTO_FOCALS,
  PHOTO_TIME_LABEL,
  PHOTO_TIMES,
  type PhotoSpot,
  type PhotoSpotTime,
} from '../../domain/photoSpots';
import { openExternal } from '../../links/openLink';
import { PHOTO_ACCEPT } from '../../lib/photo';
import { toast } from '../../store/ui';

function SpotImg({ photoKey, alt, cls }: { photoKey?: string; alt: string; cls: string }) {
  const url = useBlobUrl(photoKey, cls === s.coverImg || cls === s.photoPreviewImg);
  if (photoKey && url) return <img className={cls} src={url} alt={alt} loading="lazy" />;
  return (
    <div className={s.coverEmpty}>
      <Icon name="Camera" size="lg" />
      <span>暂无照片</span>
    </div>
  );
}

interface SpotForm {
  name: string;
  refPhotoKey?: string;
  address: string;
  bestTime: PhotoSpotTime | '';
  timeNote: string;
  focal: string;
  standingTip: string;
  poseTip: string;
  ticketNote: string;
}

const emptySpotForm = (): SpotForm => ({
  name: '',
  refPhotoKey: undefined,
  address: '',
  bestTime: '',
  timeNote: '',
  focal: '',
  standingTip: '',
  poseTip: '',
  ticketNote: '',
});

const spotToForm = (sp: PhotoSpot): SpotForm => ({
  name: sp.name,
  refPhotoKey: sp.refPhotoKey,
  address: sp.address ?? '',
  bestTime: sp.bestTime ?? '',
  timeNote: sp.timeNote ?? '',
  focal: sp.focal ?? '',
  standingTip: sp.standingTip ?? '',
  poseTip: sp.poseTip ?? '',
  ticketNote: sp.ticketNote ?? '',
});

export default function PhotoThemePage() {
  const nav = useNavigate();
  const { themeId } = useParams();
  const [sp] = useSearchParams();
  const fromPath = sp.get('from');
  const data = usePhotoTheme(themeId);

  const [statusFilter, setStatusFilter] = useState<'all' | 'todo' | 'done'>('all');
  const [timeFilter, setTimeFilter] = useState<'all' | PhotoSpotTime>('all');

  // 机位详情弹层（含 参考样片 / 我的成品 / 并排对比）
  const [activeId, setActiveId] = useState<string | null>(null);
  const [compareMode, setCompareMode] = useState<'ref' | 'shot' | 'both'>('ref');
  const [busyShotPhoto, setBusyShotPhoto] = useState(false);
  const shotFileRef = useRef<HTMLInputElement>(null);
  const [busyDetailRefPhoto, setBusyDetailRefPhoto] = useState(false);
  const detailRefFileRef = useRef<HTMLInputElement>(null);

  // 新增/编辑机位弹层
  const [spotEditOpen, setSpotEditOpen] = useState(false);
  const [editingSpotId, setEditingSpotId] = useState<string | null>(null);
  const [sf, setSf] = useState<SpotForm>(emptySpotForm);
  const [busyRefPhoto, setBusyRefPhoto] = useState(false);
  const refFileRef = useRef<HTMLInputElement>(null);

  // 编辑主题弹层
  const [themeEditOpen, setThemeEditOpen] = useState(false);
  const [tName, setTName] = useState('');
  const [tCat, setTCat] = useState('');
  const [tArea, setTArea] = useState('');
  const [tCover, setTCover] = useState<string | undefined>(undefined);
  const [tAddr, setTAddr] = useState('');
  const [tNote, setTNote] = useState('');
  const [busyThemePhoto, setBusyThemePhoto] = useState(false);
  const themeFileRef = useRef<HTMLInputElement>(null);
  const [confirmDelTheme, setConfirmDelTheme] = useState(false);
  const [confirmDelSpotId, setConfirmDelSpotId] = useState<string | null>(null);

  const activeSpot = useMemo(
    () => (activeId && data ? data.spots.find((x) => x.id === activeId) ?? null : null),
    [activeId, data],
  );

  const filteredSpots = useMemo(() => {
    if (!data) return [];
    return data.spots.filter((x) => {
      if (statusFilter === 'done' && !x.shot) return false;
      if (statusFilter === 'todo' && x.shot) return false;
      if (timeFilter !== 'all' && x.bestTime !== timeFilter) return false;
      return true;
    });
  }, [data, statusFilter, timeFilter]);

  if (data === null) return <Navigate to="/photos" replace />;
  if (!data) return <Screen tab="photos" header={<BackHeader title="拍照机位" />}>{null}</Screen>;

  const { trip, theme, spots, categories } = data;
  const shotCount = spots.filter((x) => x.shot).length;
  const pct = spots.length ? Math.round((shotCount / spots.length) * 100) : 0;
  const catLabel = categories.find((c) => c.key === theme.category)?.label ?? '拍照机位';

  const openSpotDetail = (spot: PhotoSpot) => {
    setActiveId(spot.id);
    if (spot.refPhotoKey && spot.shotPhotoKey) setCompareMode('both');
    else if (spot.shotPhotoKey && !spot.refPhotoKey) setCompareMode('shot');
    else setCompareMode('ref');
  };

  const openAddSpot = () => {
    setEditingSpotId(null);
    setSf({ ...emptySpotForm(), address: theme.address ?? '' });
    setSpotEditOpen(true);
  };

  const openEditSpot = (spot: PhotoSpot) => {
    setEditingSpotId(spot.id);
    setSf(spotToForm(spot));
    setSpotEditOpen(true);
  };

  const handlePickRefPhoto = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusyRefPhoto(true);
    try {
      const keys = await ingestItemPhotos([files[0]]);
      if (keys[0]) setSf((cur) => ({ ...cur, refPhotoKey: keys[0] }));
    } finally {
      setBusyRefPhoto(false);
      if (refFileRef.current) refFileRef.current.value = '';
    }
  };

  const saveSpot = async () => {
    if (!sf.name.trim()) return toast('请填写机位名称（例如：雷门大灯笼）');
    const draft = {
      name: sf.name.trim(),
      refPhotoKey: sf.refPhotoKey,
      address: sf.address.trim() || undefined,
      bestTime: sf.bestTime || undefined,
      timeNote: sf.timeNote.trim() || undefined,
      focal: sf.focal.trim() || undefined,
      standingTip: sf.standingTip.trim() || undefined,
      poseTip: sf.poseTip.trim() || undefined,
      ticketNote: sf.ticketNote.trim() || undefined,
    };
    if (editingSpotId) {
      await updatePhotoSpot(editingSpotId, draft);
      toast('已更新机位');
    } else {
      await addPhotoSpot(trip.id, theme.id, draft);
      toast('已添加机位');
    }
    setSpotEditOpen(false);
  };

  const handlePickShotPhoto = async (files: FileList | null) => {
    if (!activeSpot || !files?.length) return;
    setBusyShotPhoto(true);
    try {
      const keys = await ingestItemPhotos([files[0]]);
      if (keys[0]) {
        await setPhotoSpotShotPhoto(activeSpot.id, keys[0]);
        setCompareMode(activeSpot.refPhotoKey ? 'both' : 'shot');
        toast('已上传成品照并标记已拍打卡');
      }
    } finally {
      setBusyShotPhoto(false);
      if (shotFileRef.current) shotFileRef.current.value = '';
    }
  };

  const handlePickDetailRefPhoto = async (files: FileList | null) => {
    if (!activeSpot || !files?.length) return;
    setBusyDetailRefPhoto(true);
    try {
      const keys = await ingestItemPhotos([files[0]]);
      if (keys[0]) {
        await updatePhotoSpot(activeSpot.id, { refPhotoKey: keys[0] });
        toast(activeSpot.refPhotoKey ? '已更换参考样片' : '已上传参考样片');
      }
    } finally {
      setBusyDetailRefPhoto(false);
      if (detailRefFileRef.current) detailRefFileRef.current.value = '';
    }
  };

  const handleToggleShot = async (spot: PhotoSpot) => {
    await togglePhotoSpotShot(spot.id, !spot.shot);
    toast(!spot.shot ? `已拍打卡「${spot.name}」` : `已取消「${spot.name}」打卡`);
  };

  const openThemeEdit = () => {
    setTName(theme.name);
    setTCat(theme.category);
    setTArea(theme.area ?? '');
    setTCover(theme.coverKey);
    setTAddr(theme.address ?? '');
    setTNote(theme.note ?? '');
    setThemeEditOpen(true);
  };

  const handlePickThemeCover = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusyThemePhoto(true);
    try {
      const keys = await ingestItemPhotos([files[0]]);
      if (keys[0]) setTCover(keys[0]);
    } finally {
      setBusyThemePhoto(false);
      if (themeFileRef.current) themeFileRef.current.value = '';
    }
  };

  const saveTheme = async () => {
    if (!tName.trim()) return toast('主题名称不能空着');
    await updatePhotoTheme(theme.id, {
      name: tName.trim(),
      category: tCat || theme.category,
      area: tArea.trim(),
      coverKey: tCover,
      address: tAddr.trim() || undefined,
      note: tNote.trim() || undefined,
    });
    setThemeEditOpen(false);
    toast('主题已更新');
  };

  return (
    <>
      <TripThemeScope theme={trip.theme} />
      <Screen
        tab="photos"
        header={
          <BackHeader
            title={theme.name}
            onBack={() => (fromPath ? nav(fromPath) : nav('/photos'))}
            right={{ icon: 'Plus', label: '加机位', onClick: openAddSpot }}
          />
        }
      >
        {fromPath && (
          <div className={s.topBar}>
            <button type="button" className={s.returnPill} onClick={() => nav(fromPath)}>
              <Icon name="ChevronLeft" size="xs" />
              一键返回原日程
            </button>
            <button
              type="button"
              className={s.catChip}
              onClick={() => nav(`/photos?from=${encodeURIComponent(fromPath)}`)}
            >
              全部拍照主题
            </button>
          </div>
        )}

        <div className={s.summaryBar}>
          <div className={s.summaryStats} style={{ flex: '1 1 220px' }}>
            <div className={s.summaryTitle}>{theme.name}</div>
            <div className={s.summarySub}>
              {catLabel} · {spots.length ? `已拍打卡 ${shotCount} / ${spots.length}（${pct}%）` : '暂无具体机位'}
              {theme.address ? ` · ${theme.address}` : ''}
            </div>
            {theme.note && <div className={s.summarySub}>{theme.note}</div>}
            {spots.length > 0 && (
              <div className={s.progressTrack} aria-label="打卡进度">
                <div className={s.progressFill} style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
          <div className={s.summaryActions}>
            <Button size="sm" variant="outline" icon="Pencil" onClick={openThemeEdit}>
              编辑主题
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon="Lightbulb"
              onClick={() => nav(`/photos/theme/${theme.id}/ai-import${fromPath ? `?from=${encodeURIComponent(fromPath)}` : ''}`)}
            >
              AI 批量添加
            </Button>
            <Button size="sm" icon="Plus" onClick={openAddSpot}>
              加机位
            </Button>
          </div>
        </div>

        <div className={s.filterBar}>
          <div className={s.seg} role="group" aria-label="拍摄状态">
            {([['all', '全部'], ['todo', '待拍'], ['done', '已拍']] as const).map(([v, label]) => (
              <button
                key={v}
                type="button"
                className={`${s.segBtn} ${statusFilter === v ? s.segBtnOn : ''}`}
                onClick={() => setStatusFilter(v)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className={s.catRow} style={{ marginBottom: 0, paddingBottom: 0 }}>
            <button
              type="button"
              className={`${s.catChip} ${timeFilter === 'all' ? s.catChipActive : ''}`}
              onClick={() => setTimeFilter('all')}
            >
              全部时段
            </button>
            {PHOTO_TIMES.map((tm) => (
              <button
                key={tm.key}
                type="button"
                className={`${s.catChip} ${timeFilter === tm.key ? s.catChipActive : ''}`}
                onClick={() => setTimeFilter(tm.key)}
              >
                {tm.label}
              </button>
            ))}
          </div>
        </div>

        {filteredSpots.length === 0 ? (
          <div className={s.emptyBox}>
            <Icon name="Camera" size="xl" color="var(--color-text-3)" />
            <div className={s.emptyTitle}>
              {spots.length === 0 ? `「${theme.name}」还没有具体机位` : '当前筛选下没有机位'}
            </div>
            <div className={s.emptySub}>
              {spots.length === 0
                ? '比如浅草寺下面可以拆分「雷门大灯笼」「五重塔侧拍」「仲见世街景」等具体机位，或用 AI 一键批量导入。'
                : '换个时段或状态筛选看看。'}
            </div>
            <div className={s.summaryActions}>
              <Button icon="Plus" onClick={openAddSpot}>
                添加一个机位
              </Button>
              <Button
                variant="outline"
                icon="Lightbulb"
                onClick={() => nav(`/photos/theme/${theme.id}/ai-import${fromPath ? `?from=${encodeURIComponent(fromPath)}` : ''}`)}
              >
                AI 批量导入
              </Button>
            </div>
          </div>
        ) : (
          <div className={s.grid}>
            {filteredSpots.map((spot) => (
              <div
                key={spot.id}
                role="button"
                tabIndex={0}
                className={`${s.card} ${spot.shot ? s.cardShot : ''}`}
                onClick={() => openSpotDetail(spot)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openSpotDetail(spot);
                  }
                }}
              >
                <div className={s.cover}>
                  <SpotImg photoKey={spot.refPhotoKey ?? spot.shotPhotoKey} alt={spot.name} cls={s.coverImg} />
                  {spot.bestTime && <span className={s.pillTL}>{PHOTO_TIME_LABEL[spot.bestTime]}</span>}
                  <button
                    type="button"
                    className={`${s.shotBtn} ${spot.shot ? s.shotBtnOn : ''}`}
                    aria-label={spot.shot ? `取消已拍打卡 ${spot.name}` : `标记已拍打卡 ${spot.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleToggleShot(spot);
                    }}
                  >
                    <Icon name="Check" size="xs" />
                  </button>
                  {spot.focal && <span className={s.pillBR}>{spot.focal}</span>}
                </div>
                <div className={s.cardBody}>
                  <span className={s.cardTitle}>{spot.name}</span>
                  <span className={s.cardMeta}>
                    {spot.shot ? (
                      <span className={s.shotCompareBadge}>
                        <Icon name="CheckCircle2" size="xs" />
                        {spot.shotPhotoKey ? '已拍 · 可对比成品' : '已拍打卡'}
                      </span>
                    ) : (
                      <span>{spot.standingTip ? spot.standingTip.slice(0, 22) : '点击查看机位攻略'}</span>
                    )}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 机位详情 + 参考样片 / 我的成品 对比弹层 */}
        <Sheet open={!!activeSpot} onClose={() => setActiveId(null)} title={activeSpot?.name ?? ''}>
          {activeSpot && (
            <div className={s.detailWrap}>
              <div className={s.compareTabs} role="tablist" aria-label="样片与成品切换">
                <button
                  type="button"
                  className={`${s.compareTab} ${compareMode === 'ref' ? s.compareTabOn : ''}`}
                  onClick={() => setCompareMode('ref')}
                >
                  参考样片
                </button>
                <button
                  type="button"
                  className={`${s.compareTab} ${compareMode === 'shot' ? s.compareTabOn : ''}`}
                  onClick={() => setCompareMode('shot')}
                >
                  我的成品
                </button>
                <button
                  type="button"
                  className={`${s.compareTab} ${compareMode === 'both' ? s.compareTabOn : ''}`}
                  onClick={() => setCompareMode('both')}
                >
                  左右对比
                </button>
              </div>

              {compareMode === 'both' ? (
                <div className={s.sideBySide}>
                  <div className={s.sideCard}>
                    <span className={s.sideLabel}>参考样片</span>
                    <button
                      type="button"
                      className={s.sideBox}
                      disabled={busyDetailRefPhoto}
                      aria-label={activeSpot.refPhotoKey ? '更换参考样片' : '上传参考样片'}
                      onClick={() => detailRefFileRef.current?.click()}
                    >
                      <SpotImg photoKey={activeSpot.refPhotoKey} alt={`${activeSpot.name} 参考样片`} cls={s.sideImg} />
                      <span className={s.stageActionBadge}>
                        <Icon name="Camera" size="xs" />
                        <span>{busyDetailRefPhoto ? '上传中…' : activeSpot.refPhotoKey ? '点此更换' : '点此上传'}</span>
                      </span>
                    </button>
                  </div>
                  <div className={s.sideCard}>
                    <span className={s.sideLabel}>我的成品</span>
                    <button
                      type="button"
                      className={s.sideBox}
                      disabled={busyShotPhoto}
                      aria-label={activeSpot.shotPhotoKey ? '更换我的成品照' : '上传我的成品照'}
                      onClick={() => shotFileRef.current?.click()}
                    >
                      <SpotImg photoKey={activeSpot.shotPhotoKey} alt={`${activeSpot.name} 我的成品`} cls={s.sideImg} />
                      <span className={s.stageActionBadge}>
                        <Icon name="Camera" size="xs" />
                        <span>{busyShotPhoto ? '上传中…' : activeSpot.shotPhotoKey ? '点此更换' : '点此上传'}</span>
                      </span>
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className={s.photoStage}
                  disabled={compareMode === 'ref' ? busyDetailRefPhoto : busyShotPhoto}
                  aria-label={
                    compareMode === 'ref'
                      ? activeSpot.refPhotoKey ? '更换参考样片' : '上传参考样片'
                      : activeSpot.shotPhotoKey ? '更换我的成品照' : '上传我的成品照'
                  }
                  onClick={() => (compareMode === 'ref' ? detailRefFileRef.current?.click() : shotFileRef.current?.click())}
                >
                  <SpotImg
                    photoKey={compareMode === 'ref' ? activeSpot.refPhotoKey : activeSpot.shotPhotoKey}
                    alt={activeSpot.name}
                    cls={s.photoStageImg}
                  />
                  <span className={s.stageActionBadge}>
                    <Icon name="Camera" size="xs" />
                    <span>
                      {compareMode === 'ref'
                        ? busyDetailRefPhoto
                          ? '上传中…'
                          : activeSpot.refPhotoKey
                            ? '点图更换样片'
                            : '点图上传样片'
                        : busyShotPhoto
                          ? '上传中…'
                          : activeSpot.shotPhotoKey
                            ? '点图更换成品'
                            : '点图上传成品'}
                    </span>
                  </span>
                </button>
              )}

              <div className={s.checkBar}>
                <Button
                  variant={activeSpot.shot ? 'outline' : 'primary'}
                  icon="CheckCircle2"
                  onClick={() => void handleToggleShot(activeSpot)}
                >
                  {activeSpot.shot ? '已拍打卡（点此取消）' : '一键标记已拍'}
                </Button>
                <Button
                  variant="outline"
                  icon="Camera"
                  disabled={busyShotPhoto}
                  onClick={() => shotFileRef.current?.click()}
                >
                  {busyShotPhoto ? '上传中…' : activeSpot.shotPhotoKey ? '更换我的成品照' : '上传我的成品照'}
                </Button>
              </div>
              <input
                ref={shotFileRef}
                type="file"
                accept={PHOTO_ACCEPT}
                hidden
                onChange={(e) => void handlePickShotPhoto(e.target.files)}
              />
              <input
                ref={detailRefFileRef}
                type="file"
                accept={PHOTO_ACCEPT}
                hidden
                onChange={(e) => void handlePickDetailRefPhoto(e.target.files)}
              />

              <div className={s.infoList}>
                {(activeSpot.bestTime || activeSpot.timeNote) && (
                  <div className={s.infoRow}>
                    <span className={s.infoLabel}>最佳拍摄时段</span>
                    <span className={s.infoValue}>
                      {[activeSpot.bestTime ? PHOTO_TIME_LABEL[activeSpot.bestTime] : '', activeSpot.timeNote].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                )}
                {activeSpot.focal && (
                  <div className={s.infoRow}>
                    <span className={s.infoLabel}>推荐焦段 / 镜头</span>
                    <span className={s.infoValue}>{activeSpot.focal}</span>
                  </div>
                )}
                {activeSpot.standingTip && (
                  <div className={s.infoRow}>
                    <span className={s.infoLabel}>站位与构图指南</span>
                    <span className={s.infoValue}>{activeSpot.standingTip}</span>
                  </div>
                )}
                {activeSpot.poseTip && (
                  <div className={s.infoRow}>
                    <span className={s.infoLabel}>穿搭 / 姿势建议</span>
                    <span className={s.infoValue}>{activeSpot.poseTip}</span>
                  </div>
                )}
                {activeSpot.ticketNote && (
                  <div className={s.infoRow}>
                    <span className={s.infoLabel}>门票 / 限制说明</span>
                    <span className={s.infoValue}>{activeSpot.ticketNote}</span>
                  </div>
                )}
                {(activeSpot.address || theme.address) && (
                  <div className={s.infoRow}>
                    <span className={s.infoLabel}>机位地址</span>
                    <span className={s.infoValue}>{activeSpot.address || theme.address}</span>
                  </div>
                )}
              </div>

              <div className={s.detailActions}>
                <Button
                  icon="Navigation"
                  onClick={() => {
                    const link = navUrlForSpot(activeSpot, theme);
                    if (link) openExternal(link.url, link.copy);
                  }}
                >
                  导航到机位
                </Button>
                <Button
                  variant="outline"
                  icon="Pencil"
                  onClick={() => {
                    const target = activeSpot;
                    setActiveId(null);
                    openEditSpot(target);
                  }}
                >
                  编辑
                </Button>
                <Button
                  variant="danger"
                  icon="Trash2"
                  onClick={() => setConfirmDelSpotId(activeSpot.id)}
                >
                  删除
                </Button>
              </div>
            </div>
          )}
        </Sheet>

        {/* 新增 / 编辑机位弹层 */}
        <Sheet open={spotEditOpen} onClose={() => setSpotEditOpen(false)} title={editingSpotId ? '编辑机位' : '添加机位'}>
          <div className={s.form}>
            <Field label="机位名称" hint="例如：雷门大灯笼仰拍、五重塔侧拍">
              <TextInput value={sf.name} placeholder="例如：雷门大灯笼" onChange={(e) => setSf({ ...sf, name: e.target.value })} />
            </Field>
            <Field label="参考样片（可选）" hint="点击图框即可直接上传或更换样片">
              <div className={s.photoPick}>
                <button
                  type="button"
                  className={s.photoPreview}
                  disabled={busyRefPhoto}
                  aria-label={sf.refPhotoKey ? '更换参考样片' : '上传参考样片'}
                  onClick={() => refFileRef.current?.click()}
                >
                  <SpotImg photoKey={sf.refPhotoKey} alt="参考样片" cls={s.photoPreviewImg} />
                </button>
                <div className={s.summaryActions}>
                  <Button type="button" size="sm" variant="outline" disabled={busyRefPhoto} onClick={() => refFileRef.current?.click()}>
                    {busyRefPhoto ? '处理中…' : sf.refPhotoKey ? '更换样片' : '上传参考样片'}
                  </Button>
                  {sf.refPhotoKey && (
                    <Button type="button" size="sm" variant="link" chevron={false} onClick={() => setSf({ ...sf, refPhotoKey: undefined })}>
                      移除
                    </Button>
                  )}
                </div>
              </div>
              <input ref={refFileRef} type="file" accept={PHOTO_ACCEPT} hidden onChange={(e) => void handlePickRefPhoto(e.target.files)} />
            </Field>
            <div className={s.twoCol}>
              <Field label="最佳时段">
                <select className={p.select} value={sf.bestTime} onChange={(e) => setSf({ ...sf, bestTime: e.target.value as PhotoSpotTime | '' })}>
                  <option value="">不限</option>
                  {PHOTO_TIMES.map((tm) => (
                    <option key={tm.key} value={tm.key}>
                      {tm.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="推荐焦段">
                <select className={p.select} value={sf.focal} onChange={(e) => setSf({ ...sf, focal: e.target.value })}>
                  <option value="">不限</option>
                  {PHOTO_FOCALS.map((fl) => (
                    <option key={fl} value={fl}>
                      {fl}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label="时间补充（可选）">
              <TextInput value={sf.timeNote} placeholder="例如：日落前 30 分钟顺光最佳" onChange={(e) => setSf({ ...sf, timeNote: e.target.value })} />
            </Field>
            <Field label="站位 & 构图指南">
              <textarea
                className={p.textarea}
                rows={3}
                value={sf.standingTip}
                placeholder="例如：站在马路对面斑马线安全岛，手机放低仰拍避开人群"
                onChange={(e) => setSf({ ...sf, standingTip: e.target.value })}
              />
            </Field>
            <Field label="穿搭 / 姿势建议（可选）">
              <TextInput value={sf.poseTip} placeholder="例如：浅色系或和服更出片，侧身回眸" onChange={(e) => setSf({ ...sf, poseTip: e.target.value })} />
            </Field>
            <Field label="机位地址（可选）">
              <TextInput value={sf.address} placeholder="用于一键导航" onChange={(e) => setSf({ ...sf, address: e.target.value })} />
            </Field>
            <Field label="门票 / 限制说明（可选）">
              <TextInput value={sf.ticketNote} placeholder="例如：免费 / 禁止使用三脚架" onChange={(e) => setSf({ ...sf, ticketNote: e.target.value })} />
            </Field>
            <Button icon="CheckCircle2" onClick={() => void saveSpot()}>
              保存机位
            </Button>
          </div>
        </Sheet>

        {/* 编辑主题弹层 */}
        <Sheet open={themeEditOpen} onClose={() => setThemeEditOpen(false)} title="编辑拍照主题">
          <div className={s.form}>
            <Field label="主题名称">
              <TextInput value={tName} onChange={(e) => setTName(e.target.value)} />
            </Field>
            <div className={s.twoCol}>
              <Field label="所属分类">
                <select className={p.select} value={tCat} onChange={(e) => setTCat(e.target.value)}>
                  {categories.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="地区 / 分区（可选）">
                <TextInput value={tArea} placeholder="例如：浅草、涩谷" onChange={(e) => setTArea(e.target.value)} />
              </Field>
            </div>
            <Field label="主题封面图（可选）" hint="点击图框即可直接上传或更换封面">
              <div className={s.photoPick}>
                <button
                  type="button"
                  className={s.photoPreview}
                  disabled={busyThemePhoto}
                  aria-label={tCover ? '更换主题封面' : '上传主题封面'}
                  onClick={() => themeFileRef.current?.click()}
                >
                  <SpotImg photoKey={tCover} alt="主题封面" cls={s.photoPreviewImg} />
                </button>
                <div className={s.summaryActions}>
                  <Button type="button" size="sm" variant="outline" disabled={busyThemePhoto} onClick={() => themeFileRef.current?.click()}>
                    {busyThemePhoto ? '处理中…' : tCover ? '更换封面' : '上传封面'}
                  </Button>
                  {tCover && (
                    <Button type="button" size="sm" variant="link" chevron={false} onClick={() => setTCover(undefined)}>
                      移除
                    </Button>
                  )}
                </div>
              </div>
              <input ref={themeFileRef} type="file" accept={PHOTO_ACCEPT} hidden onChange={(e) => void handlePickThemeCover(e.target.files)} />
            </Field>
            <Field label="地址（可选）">
              <TextInput value={tAddr} onChange={(e) => setTAddr(e.target.value)} />
            </Field>
            <Field label="备注（可选）">
              <textarea className={p.textarea} rows={2} value={tNote} onChange={(e) => setTNote(e.target.value)} />
            </Field>
            <Button icon="CheckCircle2" onClick={() => void saveTheme()}>
              保存修改
            </Button>
            <Button type="button" variant="danger" icon="Trash2" onClick={() => setConfirmDelTheme(true)}>
              删除整个主题
            </Button>
          </div>
        </Sheet>

        <Dialog
          open={confirmDelTheme}
          onClose={() => setConfirmDelTheme(false)}
          title={`删除「${theme.name}」？`}
          text="这个主题下的全部机位和打卡记录也会一起删除。"
          actions={
            <>
              <Button variant="outline" onClick={() => setConfirmDelTheme(false)}>取消</Button>
              <Button
                variant="danger"
                onClick={() => {
                  void deletePhotoTheme(theme.id).then(() => {
                    toast('已删除主题');
                    nav(fromPath || '/photos', { replace: true });
                  });
                }}
              >
                确认删除
              </Button>
            </>
          }
        />

        <Dialog
          open={!!confirmDelSpotId}
          onClose={() => setConfirmDelSpotId(null)}
          title="删除这个机位？"
          text="删除后无法恢复该机位的攻略和打卡记录。"
          actions={
            <>
              <Button variant="outline" onClick={() => setConfirmDelSpotId(null)}>取消</Button>
              <Button
                variant="danger"
                onClick={() => {
                  if (!confirmDelSpotId) return;
                  void deletePhotoSpot(confirmDelSpotId).then(() => {
                    setConfirmDelSpotId(null);
                    setActiveId(null);
                    toast('已删除机位');
                  });
                }}
              >
                删除
              </Button>
            </>
          }
        />
      </Screen>
    </>
  );
}
