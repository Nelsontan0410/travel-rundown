import { useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import s from './Photos.module.css';
import p from '../Page.module.css';
import { Screen, BackHeader, Sheet } from '../../components/Layout';
import { Button } from '../../components/Basics';
import { Field, TextInput } from '../../components/Form';
import { Icon } from '../../components/Icon';
import { TripThemeScope } from '../../components/TripTheme';
import { ingestItemPhotos } from '../../components/ItemPhotos';
import { useBlobUrl, useCurrentTripId } from '../../hooks/data';
import { usePhotoZone } from '../../hooks/photoSpots';
import { addPhotoTheme, savePhotoCategories } from '../../db/photoSpots';
import { PHOTO_ACCEPT } from '../../lib/photo';
import { toast } from '../../store/ui';
import { uuid } from '../../db/uuid';
import { photoThemeAreasOf, type PhotoSpotCategory, type PhotoTheme } from '../../domain/photoSpots';

function ThemeCover({ photoKey, alt }: { photoKey?: string; alt: string }) {
  const url = useBlobUrl(photoKey, true);
  if (photoKey && url) return <img className={s.coverImg} src={url} alt={alt} loading="lazy" />;
  return (
    <div className={s.coverEmpty}>
      <Icon name="Camera" size="lg" />
      <span>拍照主题</span>
    </div>
  );
}

function PhotoPickPreview({ photoKey, onClick, disabled }: { photoKey?: string; onClick?: () => void; disabled?: boolean }) {
  const url = useBlobUrl(photoKey, true);
  return (
    <button
      type="button"
      className={s.photoPreview}
      disabled={disabled}
      aria-label={photoKey ? '更换主题封面' : '上传主题封面'}
      onClick={onClick}
    >
      {photoKey && url ? <img className={s.photoPreviewImg} src={url} alt="" /> : <Icon name="Image" size="md" />}
    </button>
  );
}

export default function PhotosPage() {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const fromPath = sp.get('from');
  const tripId = useCurrentTripId();
  const zone = usePhotoZone(tripId);

  const [catFilter, setCatFilter] = useState<string>('all');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'todo' | 'done'>('all');
  const [query, setQuery] = useState('');

  // 新建主题弹层
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState('');
  const [catId, setCatId] = useState('');
  const [area, setArea] = useState('');
  const [coverKey, setCoverKey] = useState<string | undefined>(undefined);
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [busyPhoto, setBusyPhoto] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // 管理分类弹层
  const [catOpen, setCatOpen] = useState(false);
  const [draftCats, setDraftCats] = useState<PhotoSpotCategory[]>([]);
  const [newCatName, setNewCatName] = useState('');

  const catMap = useMemo(() => new Map((zone?.categories ?? []).map((c) => [c.key, c.label])), [zone?.categories]);
  const areas = useMemo(() => (zone ? photoThemeAreasOf(zone.themes) : []), [zone]);
  const activeArea = areaFilter !== 'all' && areas.includes(areaFilter) ? areaFilter : 'all';

  const spotsByTheme = useMemo(() => {
    const m = new Map<string, { total: number; shot: number; fallbackPhoto?: string }>();
    for (const spItem of zone?.spots ?? []) {
      const cur = m.get(spItem.themeId) ?? { total: 0, shot: 0 };
      cur.total += 1;
      if (spItem.shot) cur.shot += 1;
      if (!cur.fallbackPhoto && (spItem.refPhotoKey || spItem.shotPhotoKey)) {
        cur.fallbackPhoto = spItem.refPhotoKey ?? spItem.shotPhotoKey;
      }
      m.set(spItem.themeId, cur);
    }
    return m;
  }, [zone?.spots]);

  const filteredThemes = useMemo(() => {
    if (!zone) return [];
    const q = query.trim().toLowerCase();
    return zone.themes.filter((t) => {
      if (catFilter !== 'all' && t.category !== catFilter) return false;
      if (activeArea !== 'all' && (t.area?.trim() ?? '') !== activeArea) return false;
      const st = spotsByTheme.get(t.id) ?? { total: 0, shot: 0 };
      if (statusFilter === 'done' && (st.total === 0 || st.shot < st.total)) return false;
      if (statusFilter === 'todo' && st.total > 0 && st.shot >= st.total) return false;
      if (q) {
        const spotHit = zone.spots.some((x) => x.themeId === t.id && x.name.toLowerCase().includes(q));
        if (
          !t.name.toLowerCase().includes(q) &&
          !(t.area ?? '').toLowerCase().includes(q) &&
          !(t.address ?? '').toLowerCase().includes(q) &&
          !spotHit
        )
          return false;
      }
      return true;
    });
  }, [zone, catFilter, activeArea, statusFilter, query, spotsByTheme]);

  if (!tripId || zone === null) {
    return (
      <Screen tab="photos" header={<BackHeader title="拍照机位" onBack={() => nav('/trips')} />}>
        <div className={s.emptyBox}>
          <Icon name="Camera" size="xl" color="var(--color-text-3)" />
          <div className={s.emptyTitle}>先选择一趟旅程</div>
          <div className={s.emptySub}>拍照打卡机位按旅程管理，请先打开或新建一趟旅程。</div>
          <Button onClick={() => nav('/trips')}>去我的旅程</Button>
        </div>
      </Screen>
    );
  }

  if (!zone) {
    return <Screen tab="photos" header={<BackHeader title="拍照机位" />}>{null}</Screen>;
  }

  const totalSpots = zone.spots.length;
  const shotSpots = zone.spots.filter((x) => x.shot).length;

  const openAddTheme = () => {
    setName('');
    setCatId(catFilter !== 'all' ? catFilter : (zone.categories[0]?.key ?? 'landmark'));
    setArea(activeArea !== 'all' ? activeArea : '');
    setCoverKey(undefined);
    setAddress('');
    setNote('');
    setAddOpen(true);
  };

  const handlePickCover = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusyPhoto(true);
    try {
      const keys = await ingestItemPhotos([files[0]]);
      if (keys[0]) setCoverKey(keys[0]);
    } finally {
      setBusyPhoto(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleCreateTheme = async () => {
    if (!name.trim()) return toast('请填写主题名称（例如：浅草寺）');
    const id = await addPhotoTheme(zone.trip.id, {
      name: name.trim(),
      category: catId || zone.categories[0]?.key || 'landmark',
      area: area.trim() || undefined,
      coverKey,
      address: address.trim() || undefined,
      note: note.trim() || undefined,
    });
    setAddOpen(false);
    toast('已新建拍照主题');
    nav(`/photos/theme/${id}${fromPath ? `?from=${encodeURIComponent(fromPath)}` : ''}`);
  };

  const openCatManager = () => {
    setDraftCats(zone.categories.map((c) => ({ ...c })));
    setNewCatName('');
    setCatOpen(true);
  };

  const addDraftCat = () => {
    const label = newCatName.trim();
    if (!label) return;
    setDraftCats([...draftCats, { key: `cat-${uuid().slice(0, 8)}`, label }]);
    setNewCatName('');
  };

  const saveCategories = async () => {
    const cleaned = draftCats.map((c) => ({ ...c, label: c.label.trim() })).filter((c) => c.label);
    if (!cleaned.length) return toast('至少保留一个分类');
    await savePhotoCategories(zone.trip.id, cleaned);
    if (catFilter !== 'all' && !cleaned.some((c) => c.key === catFilter)) setCatFilter('all');
    setCatOpen(false);
    toast('分类已更新');
  };

  const openTheme = (t: PhotoTheme) => {
    nav(`/photos/theme/${t.id}${fromPath ? `?from=${encodeURIComponent(fromPath)}` : ''}`);
  };

  return (
    <>
      <TripThemeScope theme={zone.trip.theme} />
      <Screen
        tab="photos"
        header={
          <BackHeader
            title="拍照打卡机位"
            onBack={() => (fromPath ? nav(fromPath) : nav(`/itinerary/${zone.trip.id}`))}
            right={{ icon: 'Plus', label: '新建主题', onClick: openAddTheme }}
          />
        }
      >
        {fromPath && (
          <div className={s.topBar}>
            <button type="button" className={s.returnPill} onClick={() => nav(fromPath)}>
              <Icon name="ChevronLeft" size="xs" />
              一键返回原日程
            </button>
          </div>
        )}

        <div className={s.summaryBar}>
          <div className={s.summaryStats}>
            <div className={s.summaryTitle}>{zone.trip.title}</div>
            <div className={s.summarySub}>
              {zone.themes.length} 个主题 · {totalSpots ? `已拍打卡 ${shotSpots} / ${totalSpots} 个机位` : '还没添加机位'}
            </div>
          </div>
          <div className={s.summaryActions}>
            <Button size="sm" variant="outline" icon="SlidersHorizontal" onClick={openCatManager}>
              管理分类
            </Button>
            <Button size="sm" icon="Plus" onClick={openAddTheme}>
              新建主题
            </Button>
          </div>
        </div>

        <div className={s.catRow} role="tablist" aria-label="机位分类">
          <button
            type="button"
            className={`${s.catChip} ${catFilter === 'all' ? s.catChipActive : ''}`}
            onClick={() => setCatFilter('all')}
          >
            全部 ({zone.themes.length})
          </button>
          {zone.categories.map((c) => {
            const cnt = zone.themes.filter((t) => t.category === c.key).length;
            return (
              <button
                key={c.key}
                type="button"
                className={`${s.catChip} ${catFilter === c.key ? s.catChipActive : ''}`}
                onClick={() => setCatFilter(c.key)}
              >
                {c.label}
                {cnt > 0 ? ` (${cnt})` : ''}
              </button>
            );
          })}
          <button type="button" className={`${s.catChip} ${s.catManage}`} onClick={openCatManager}>
            <Icon name="Pencil" size="xs" />
            增改分类
          </button>
        </div>

        {areas.length > 0 && (
          <div className={s.catRow} role="tablist" aria-label="按地区分区筛选">
            <button
              type="button"
              className={`${s.catChip} ${activeArea === 'all' ? s.catChipActive : ''}`}
              onClick={() => setAreaFilter('all')}
            >
              全部地区
            </button>
            {areas.map((a) => (
              <button
                key={a}
                type="button"
                className={`${s.catChip} ${activeArea === a ? s.catChipActive : ''}`}
                onClick={() => setAreaFilter(a)}
              >
                {a}
              </button>
            ))}
          </div>
        )}

        <div className={s.filterBar}>
          <div className={s.searchWrap}>
            <span className={s.searchIcon}>
              <Icon name="Search" size="xs" />
            </span>
            <input
              type="search"
              className={s.searchInput}
              placeholder="搜主题、地区或具体机位名…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className={s.seg} role="group" aria-label="打卡筛选">
            {([['all', '全部'], ['todo', '待拍'], ['done', '已全拍']] as const).map(([v, label]) => (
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
        </div>

        {filteredThemes.length === 0 ? (
          <div className={s.emptyBox}>
            <Icon name="Camera" size="xl" color="var(--color-text-3)" />
            <div className={s.emptyTitle}>
              {zone.themes.length === 0 ? '还没有拍照主题' : '当前筛选下没有匹配的主题'}
            </div>
            <div className={s.emptySub}>
              {zone.themes.length === 0
                ? '先建一个主题（比如「浅草寺」），点进去再拆分成雷门、五重塔等具体机位。'
                : '换个分类或清空搜索词看看，或者直接新建一个主题。'}
            </div>
            <Button icon="Plus" onClick={openAddTheme}>
              新建拍照主题
            </Button>
          </div>
        ) : (
          <div className={s.grid}>
            {filteredThemes.map((t) => {
              const st = spotsByTheme.get(t.id) ?? { total: 0, shot: 0 };
              const allDone = st.total > 0 && st.shot >= st.total;
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`${s.card} ${allDone ? s.cardShot : ''}`}
                  onClick={() => openTheme(t)}
                >
                  <div className={s.cover}>
                    <ThemeCover photoKey={t.coverKey ?? st.fallbackPhoto} alt={t.name} />
                    <span className={s.pillTL}>{catMap.get(t.category) ?? '机位'}</span>
                    <span className={`${s.pillBR} ${allDone ? s.pillBRDone : ''}`}>
                      {st.total ? `${st.shot}/${st.total} 已拍` : '待加机位'}
                    </span>
                  </div>
                  <div className={s.cardBody}>
                    <span className={s.cardTitle}>{t.name}</span>
                    <span className={s.cardMeta}>
                      {[t.area, t.address].filter(Boolean).join(' · ') || (st.total ? `共 ${st.total} 个机位` : '点击进入添加机位')}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* 新建主题弹层 */}
        <Sheet open={addOpen} onClose={() => setAddOpen(false)} title="新建拍照主题">
          <div className={s.form}>
            <Field label="主题名称" hint="例如：浅草寺、涩谷天空、清水寺">
              <TextInput value={name} placeholder="例如：浅草寺" onChange={(e) => setName(e.target.value)} />
            </Field>
            <div className={s.twoCol}>
              <Field label="所属分类">
                <select className={p.select} value={catId} onChange={(e) => setCatId(e.target.value)}>
                  {zone.categories.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="地区 / 分区（可选）">
                <TextInput value={area} placeholder="例如：浅草、涩谷" onChange={(e) => setArea(e.target.value)} />
              </Field>
            </div>
            <Field label="主题封面图（可选）" hint="点击图框即可直接上传或更换封面；不上传时会自动使用第一个机位的参考样片">
              <div className={s.photoPick}>
                <PhotoPickPreview photoKey={coverKey} disabled={busyPhoto} onClick={() => fileRef.current?.click()} />
                <div className={s.summaryActions}>
                  <Button type="button" size="sm" variant="outline" disabled={busyPhoto} onClick={() => fileRef.current?.click()}>
                    {busyPhoto ? '处理中…' : coverKey ? '更换封面' : '上传封面'}
                  </Button>
                  {coverKey && (
                    <Button type="button" size="sm" variant="link" chevron={false} onClick={() => setCoverKey(undefined)}>
                      移除
                    </Button>
                  )}
                </div>
              </div>
              <input ref={fileRef} type="file" accept={PHOTO_ACCEPT} hidden onChange={(e) => void handlePickCover(e.target.files)} />
            </Field>
            <Field label="大致地址（可选）">
              <TextInput value={address} placeholder="例如：东京都台东区浅草 2-3-1" onChange={(e) => setAddress(e.target.value)} />
            </Field>
            <Field label="主题备注（可选）">
              <textarea className={p.textarea} rows={2} value={note} placeholder="例如：建议早上 7 点前到，人少光线柔和" onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Button icon="CheckCircle2" onClick={() => void handleCreateTheme()}>
              创建并进入添加机位
            </Button>
          </div>
        </Sheet>

        {/* 管理分类弹层 */}
        <Sheet open={catOpen} onClose={() => setCatOpen(false)} title="管理机位分类">
          <div className={s.form}>
            {draftCats.map((c, idx) => (
              <div key={c.key} className={s.catManagerRow}>
                <TextInput
                  value={c.label}
                  aria-label={`分类 ${idx + 1}`}
                  onChange={(e) => setDraftCats(draftCats.map((x) => (x.key === c.key ? { ...x, label: e.target.value } : x)))}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  icon="Trash2"
                  disabled={draftCats.length <= 1}
                  aria-label={`删除分类 ${c.label}`}
                  onClick={() => setDraftCats(draftCats.filter((x) => x.key !== c.key))}
                >
                  删
                </Button>
              </div>
            ))}
            <div className={s.catManagerRow}>
              <TextInput
                value={newCatName}
                placeholder="输入新分类名称（例如：樱花 / 美食）"
                onChange={(e) => setNewCatName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addDraftCat();
                  }
                }}
              />
              <Button type="button" size="sm" variant="outline" icon="Plus" onClick={addDraftCat}>
                新增
              </Button>
            </div>
            <Button icon="CheckCircle2" onClick={() => void saveCategories()}>
              保存分类设置
            </Button>
          </div>
        </Sheet>
      </Screen>
    </>
  );
}
