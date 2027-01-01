import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import p from './Page.module.css';
import { TripThemeScope } from '../components/TripTheme';
import { Screen, BackHeader, Menu } from '../components/Layout';
import { Button, NoteBox, SectionTitle, StatusChip } from '../components/Basics';
import { BookingCard, KeyValueCard, LocationCard } from '../components/Cards';
import { Icon } from '../components/Icon';
import { db } from '../db/schema';
import { appendItemPhotos, removeItemPhoto, setItemChecked, setItemStatus, updateItem } from '../db/repo';
import { statusOf, useSettings, useTripData } from '../hooks/data';
import { usePhotoZone } from '../hooks/photoSpots';
import { useFoodEntries } from '../hooks/food';
import { navLink } from '../links/maps';
import MustDoList from '../components/MustDoList';
import { ingestItemPhotos, ItemPhotoGallery, type PhotoDropTarget } from '../components/ItemPhotos';
import { ItemLinksGallery } from '../components/ItemLinks';
import { PHOTO_ACCEPT } from '../lib/photo';
import { fmtMoney, fmtMonthDay, fmtTimeRange, SEP, utcOffsetLabel } from '../domain/format';
import {
  bookingChip,
  bookingIcon,
  bookingStatusOf,
  bookingSubtitle,
  bookingTitle,
  docsForItem,
  itemIcon,
  MEAL_LABEL,
  mustDoTitle,
  placeCopyText,
  statusChip,
  typeInfo,
  TYPE_LABEL,
} from '../domain/rules';
import { copyWithToast, openExternal } from '../links/openLink';
import { toast } from '../store/ui';
import { followingItem } from '../domain/today';
import { isLinkDoc, OFFLINE_LABEL, offlineState } from '../domain/bookings';
import { BookingFooter } from '../components/BookingExtras';
import { PassViewer } from '../components/PassViewer';
import { AddressCardSheet } from '../components/AddressCard';
import { addressCard } from '../domain/address';
import { translateUrl } from '../links/linkLabel';
import { AddDocSheet } from './AddDoc';
import { FoodPickerSheet, PhotoThemePickerSheet } from './ZonePickerSheet';
import SourceSheet from '../components/SourceSheet';
import type { FoodEntry } from '../domain/food';
import type { PhotoTheme } from '../domain/photoSpots';
import type { Item, ItemPhotoLayout, ItemSectionId, Place } from '../domain/types';

function placeLines(pl: Place, city?: string): string[] {
  const lines: string[] = [];
  if (pl.localName) lines.push(pl.localName);
  const addr = pl.localAddress || pl.address;
  if (addr) lines.push(addr);
  else if (city) lines.push(city);
  return lines;
}

function allText(it: Item, dateLine: string): string {
  const out = [it.title, dateLine];
  const pl = (label: string, x?: Place) => {
    if (!x) return;
    out.push(`${label}: ${[x.name, x.localName].filter(Boolean).join(' | ')}`);
    if (x.address || x.localAddress) out.push(`地址: ${[x.address, x.localAddress].filter(Boolean).join(' | ')}`);
  };
  pl('地点', it.place);
  pl('终点', it.toPlace);
  const info = typeInfo(it);
  for (const [k, v] of info?.rows ?? []) out.push(`${k}: ${v}`);
  if (it.mustDo?.length) out.push(`${mustDoTitle(it)}: ${it.mustDo.join('；')}`);
  if (it.bookingRef) out.push(`订单: ${it.bookingRef}`);
  if (it.note) out.push(`备注: ${it.note}`);
  for (const [k, v] of Object.entries(it.meta ?? {})) out.push(`${k}: ${v}`);
  return out.join('\n');
}

/** 02 行程详情（行程 Tab，从 01 点进） */
export default function ItemPage() {
  const nav = useNavigate();
  const { itemId } = useParams();
  const item = useLiveQuery(async () => (itemId ? (await db.items.get(itemId)) ?? null : null), [itemId]);
  const td = useTripData(item?.tripId);
  const photoZone = usePhotoZone(item?.tripId);
  const foodEntries = useFoodEntries(item?.tripId);
  const settings = useSettings();
  const [menu, setMenu] = useState(false);
  const [add, setAdd] = useState(false);
  const [srcOpen, setSrcOpen] = useState(false);
  const [show, setShow] = useState(false);
  const [addrOpen, setAddrOpen] = useState(false);
  const [foodPickerOpen, setFoodPickerOpen] = useState(false);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoAdjusting, setPhotoAdjusting] = useState(false);
  const [draftScale, setDraftScale] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<PhotoDropTarget | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  // 防连点：刚跳到下一项的瞬间，按钮在同一位置，第二下不能把下一项也标掉
  const lockUntil = useRef(0);

  if (item === null) return <Navigate to="/itinerary" replace />;
  if (!item || !td) return <Screen tab="itinerary" header={<BackHeader title="行程详情" />}>{null}</Screen>;

  const day = td.dayById.get(item.dayId)!;
  const status = statusOf(td, item.key);
  const chip = statusChip(status);
  const docs = docsForItem(td.docs, item.key);
  const fileDocs = docs.filter((d) => !isLinkDoc(d));
  const time = fmtTimeRange(item.start, item.end, item.endDayOffset);
  const prettyTime =
    item.start && item.end
      ? `${item.start} – ${item.end}${item.endDayOffset ? ` +${item.endDayOffset}` : ''}`
      : time || item.timeNote || '';
  // 航班起飞时间是出发地当地时间，和当天时区可能不同，所以不标 UTC 偏移
  const tzLabel = time && item.type !== 'flight' ? utcOffsetLabel(day.tz) : '';
  const dateLine = `${fmtMonthDay(day.date)}${time ? ` ${time}` : ''}${tzLabel ? `${SEP}${tzLabel}` : ''}`;
  const photos = item.photos ?? [];
  const pickPhotos = () => photoInputRef.current?.click();
  const handlePickPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const targetId = item.id;
    setPhotoBusy(true);
    try {
      const keys = await ingestItemPhotos(files);
      if (keys.length) {
        await appendItemPhotos(targetId, keys);
        toast(keys.length > 1 ? `已添加 ${keys.length} 张照片` : '已添加照片');
      }
    } finally {
      setPhotoBusy(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };
  const handleRemovePhoto = (key: string) => {
    const targetId = item.id;
    const prev = [...photos];
    void removeItemPhoto(targetId, key).then(() => {
      toast('已移除照片', {
        label: '撤销',
        onClick: () => void appendItemPhotos(targetId, prev.filter((k) => k === key)),
      });
    });
  };
  const copyPlace = (pl: Place) => void copyWithToast(placeCopyText(pl));
  const hasBooking = !!item.bookingRef || docs.length > 0 || item.type === 'flight' || item.type === 'lodging';
  const metaRows = Object.entries(item.meta ?? {});
  const set = (s: 'todo' | 'done' | 'skipped') => void setItemStatus(td.trip.id, item.key, s);
  // 底部「标记完成 / 跳过」：先存好状态，再跳到下一个待办；提示里可以撤销
  const finish = async (s: 'done' | 'skipped') => {
    // item.id !== itemId：新一项还没读出来，屏幕上还是上一项
    if (item.id !== itemId || Date.now() < lockUntil.current) return;
    lockUntil.current = Date.now() + 800;
    const tripId = td.trip.id;
    const { id, key, title } = item;
    try {
      await setItemStatus(tripId, key, s);
    } catch {
      lockUntil.current = 0;
      toast('保存失败，请再试一次');
      return;
    }
    const next = followingItem(td.items, key, (k) => statusOf(td, k));
    nav(next ? `/item/${next.id}` : `/itinerary/${tripId}`, { replace: true });
    const done = s === 'done' ? '已完成' : '已跳过';
    const short = title.length > 8 ? `${title.slice(0, 8)}…` : title;
    toast(next ? `${done}「${short}」` : '全部完成', {
      label: '撤销',
      onClick: () =>
        void setItemStatus(tripId, key, 'todo').then(() => {
          nav(`/item/${id}`, { replace: true });
          toast('已撤销');
        }),
    });
  };
  const openDoc = (id: string) => nav(`/doc/${id}?item=${encodeURIComponent(item.key)}`);
  const navUrl = navLink(item, day.tz, settings);
  // 地址卡的「请带我到这里」按地点所在时区：第一天的航班在出发地
  const addr = addressCard(item, item.type === 'flight' && day.index === 1 ? td.trip.homeTz : day.tz);
  const openRoute = () => navUrl && openExternal(navUrl, placeCopyText(item.toPlace ?? item.place ?? { name: item.title }));
  const info = typeInfo(item);
  const checked = td.checked.get(item.key) ?? [];
  const toggleCheck = (t: string) =>
    void setItemChecked(td.trip.id, item.key, checked.includes(t) ? checked.filter((x) => x !== t) : [...checked, t]);
  const openTranslate = () => openExternal(translateUrl(td.trip.translate.to));
  const hasMustDo = !!item.mustDo?.length;
  const handleLayoutChange = (next: ItemPhotoLayout) => void updateItem(item.id, { photoLayout: next });

  // 按顺序收集当前项所有可见区块，让照片可以插入任意间隙，或缩小后与任意区块左右并排（绝不遮盖）
  const sections: { id: ItemSectionId; node: ReactNode }[] = [];
  if (item.place || (item.toPlace && (item.type === 'flight' || item.type === 'transit')) || navUrl || addr) {
    sections.push({
      id: 'place',
      node: (
        <>
          {item.place && (
            <LocationCard name={item.place.name} lines={placeLines(item.place, [day.city, td.trip.destination].filter(Boolean).join(SEP))} onCopy={() => copyPlace(item.place!)} />
          )}
          {item.toPlace && (item.type === 'flight' || item.type === 'transit') && (
            <div className={p.mt8}>
              <LocationCard name={item.toPlace.name} lines={placeLines(item.toPlace)} onCopy={() => copyPlace(item.toPlace!)} />
            </div>
          )}
          {(navUrl || addr) && (
            <div className={p.btnRow}>
              {navUrl && (
                <Button icon="Navigation" onClick={openRoute}>
                  看路线
                </Button>
              )}
              {addr && (
                <Button variant="outline" icon="MapPin" onClick={() => setAddrOpen(true)}>
                  给司机看
                </Button>
              )}
            </div>
          )}
        </>
      ),
    });
  }
  if (info) {
    sections.push({
      id: 'info',
      node: (
        <>
          <SectionTitle>{info.title}</SectionTitle>
          <KeyValueCard rows={info.rows} />
        </>
      ),
    });
  }
  if (item.budget !== undefined) {
    sections.push({
      id: 'budget',
      node: (
        <>
          <SectionTitle>预算</SectionTitle>
          <KeyValueCard
            rows={[
              ['预算', fmtMoney(item.budget)],
              ['已花', fmtMoney(td.expenses.filter((x) => x.itemKey === item.key).reduce((a, x) => a + x.amount, 0))],
            ]}
          />
        </>
      ),
    });
  }
  if (hasMustDo) {
    sections.push({
      id: 'mustDo',
      node: (
        <>
          <SectionTitle>{mustDoTitle(item)}</SectionTitle>
          <MustDoList title={item.type === 'meal' ? '推荐必吃' : '必逛 / 必体验'} items={item.mustDo!} checked={checked} onToggle={toggleCheck} />
        </>
      ),
    });
  }
  if (hasBooking) {
    sections.push({
      id: 'booking',
      node: (
        <>
          <SectionTitle>关联预订</SectionTitle>
          <BookingCard
            icon={bookingIcon(item)}
            warnIcon={bookingIcon(item) === 'Ticket'}
            title={bookingTitle(item)}
            subtitle={bookingSubtitle(item, day)}
            chip={bookingChip(bookingStatusOf(item, docs.length))}
            bookingRef={item.bookingRef}
            onCopyRef={() => void copyWithToast(item.bookingRef!)}
            files={fileDocs.map((d) => ({ id: d.id, title: d.title, mime: d.mime, blobKey: d.blobKey, saved: td.savedBlobs.has(d.blobKey), locked: !!d.lock }))}
            onOpenFile={openDoc}
            onUpload={docs.length ? undefined : () => setAdd(true)}
            footer={
              <>
                <BookingFooter
                  offline={OFFLINE_LABEL[offlineState(item, docs, td.savedBlobs).level]}
                  links={docs.filter(isLinkDoc).map((d) => ({ id: d.id, title: d.title, dynamic: d.codeKind === 'dynamic', app: d.app }))}
                  onOpenLink={(id) => {
                    const d = docs.find((x) => x.id === id);
                    if (d?.url) openExternal(d.url);
                  }}
                  onShow={docs.length || item.bookingRef ? () => setShow(true) : undefined}
                />
                {fileDocs.length > 0 && (
                  <Button block variant="outline" icon="FileText" onClick={() => openDoc(fileDocs[0].id)}>
                    查看证明
                  </Button>
                )}
                {docs.length > 0 && (
                  <Button block variant="link" icon="Plus" chevron={false} onClick={() => setAdd(true)}>
                    再添加一份
                  </Button>
                )}
              </>
            }
          />
          <PassViewer
            open={show}
            onClose={() => setShow(false)}
            title={bookingTitle(item)}
            subtitle={bookingSubtitle(item, day)}
            bookingRef={item.bookingRef}
            docs={docs.map((d) => ({
              id: d.id, title: d.title, mime: d.mime, blobKey: d.blobKey, saved: td.savedBlobs.has(d.blobKey), locked: !!d.lock,
              codeKind: d.codeKind, url: d.url, app: d.app, link: isLinkDoc(d),
            }))}
            onCopyRef={() => void copyWithToast(item.bookingRef!)}
            onOpenDoc={openDoc}
            onOpenLink={(url) => openExternal(url)}
          />
        </>
      ),
    });
  }
  if (item.links?.length) {
    sections.push({
      id: 'links',
      node: (
        <>
          <SectionTitle>参考链接</SectionTitle>
          <ItemLinksGallery links={item.links} />
        </>
      ),
    });
  }
  if (item.alt) {
    sections.push({
      id: 'alt',
      node: (
        <>
          <SectionTitle>备选方案</SectionTitle>
          <NoteBox>{item.alt}</NoteBox>
        </>
      ),
    });
  }
  if (item.note) {
    sections.push({
      id: 'note',
      node: (
        <>
          <SectionTitle>行程备注</SectionTitle>
          <NoteBox>{item.note}</NoteBox>
        </>
      ),
    });
  }
  if (metaRows.length > 0) {
    sections.push({
      id: 'meta',
      node: (
        <>
          <SectionTitle>详细信息</SectionTitle>
          <KeyValueCard rows={metaRows} />
        </>
      ),
    });
  }

  const linkedTheme = item.type === 'spot' && item.photoThemeId ? photoZone?.themes.find((t) => t.id === item.photoThemeId) : undefined;
  const linkedSpots = linkedTheme ? (photoZone?.spots.filter((s) => s.themeId === linkedTheme.id) ?? []) : [];
  const linkedShot = linkedSpots.filter((s) => s.shot).length;
  const openPhotoSpots = () => {
    const from = encodeURIComponent(`/item/${item.id}`);
    if (linkedTheme) nav(`/photos/theme/${linkedTheme.id}?from=${from}`);
    else nav(`/photos?from=${from}`);
  };
  const linkedFood = item.type === 'meal' && item.foodEntryId ? foodEntries?.find((fe) => fe.id === item.foodEntryId) : undefined;
  const openFoodZone = () => {
    const from = encodeURIComponent(`/item/${item.id}`);
    if (linkedFood) nav(`/food?entry=${encodeURIComponent(linkedFood.id)}&from=${from}`);
    else nav(`/food?from=${from}`);
  };
  const handlePickFood = (fe: FoodEntry) => {
    const title = fe.restaurantName && fe.restaurantName !== fe.name ? `${fe.restaurantName} · ${fe.name}` : fe.name;
    void updateItem(item.id, {
      foodEntryId: fe.id,
      title,
      place: { ...item.place, name: fe.restaurantName || fe.name, address: fe.address },
      ...(fe.mustEat?.length ? { mustDo: fe.mustEat } : {}),
    }).then(() => toast(`已关联「${fe.name}」`));
  };
  const handleClearFood = () => {
    void updateItem(item.id, { foodEntryId: undefined }).then(() => toast('已解除美食关联'));
  };
  const handlePickPhotoTheme = (th: PhotoTheme) => {
    void updateItem(item.id, {
      photoThemeId: th.id,
      title: th.name,
      place: { ...item.place, name: th.name, ...(th.address ? { address: th.address } : {}) },
    }).then(() => toast(`已关联「${th.name}」`));
  };
  const handleClearPhotoTheme = () => {
    void updateItem(item.id, { photoThemeId: undefined }).then(() => toast('已解除机位关联'));
  };

  const layout = item.photoLayout;
  const liveScale = draftScale ?? layout?.scale ?? 100;
  const secIds = new Set(sections.map((s) => s.id));
  const besideId = photos.length && layout?.beside && liveScale <= 60 && secIds.has(layout.beside) ? layout.beside : undefined;
  const besideSide = layout?.side === 'right' ? 'right' : 'left';
  let afterId: 'top' | ItemSectionId = 'top';
  if (!besideId && photos.length) {
    if (layout?.after === 'bottom' && sections.length) afterId = sections[sections.length - 1].id;
    else if (layout?.after && layout.after !== 'top' && layout.after !== 'bottom' && secIds.has(layout.after)) afterId = layout.after;
    else if (layout?.beside && secIds.has(layout.beside)) afterId = layout.beside;
    else if (layout?.pos === 'afterMustDo' && secIds.has('mustDo')) afterId = 'mustDo';
    else if (layout?.pos === 'bottom' && sections.length) afterId = sections[sections.length - 1].id;
  }

  const renderPhotoGallery = (spaced = false, besideMode = false) => (
    <ItemPhotoGallery
      photos={photos}
      title={item.title}
      busy={photoBusy}
      layout={layout}
      spaced={spaced}
      besideMode={besideMode}
      adjusting={photoAdjusting}
      onAdjustingChange={setPhotoAdjusting}
      draftScale={draftScale}
      onDraftScaleChange={setDraftScale}
      onDropTargetChange={setDropTarget}
      canvasRef={canvasRef}
      onAdd={pickPhotos}
      onRemove={handleRemovePhoto}
      onLayoutChange={handleLayoutChange}
    />
  );

  return (
    <>
    <TripThemeScope theme={td.trip.theme} />
    <Screen
      tab="itinerary"
      header={<BackHeader title="行程详情" right={{ icon: 'MoreHorizontal', label: '更多', onClick: () => setMenu(true) }} />}
      bottom={
        status === 'todo' ? (
          <>
            <Button icon="CheckCircle2" onClick={() => void finish('done')}>
              标记完成
            </Button>
            <Button variant="outline" style={{ flex: '0 0 auto', paddingInline: 'var(--space-3)' }} onClick={() => void finish('skipped')}>
              跳过
            </Button>
            <Button
              variant="outline"
              icon="Languages"
              style={{ flex: '0 0 auto', paddingInline: 'var(--space-3)' }}
              aria-label="打开翻译"
              onClick={openTranslate}
            >
              翻译
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={() => set('todo')}>
              改为待完成
            </Button>
            <Button
              variant="outline"
              icon="Languages"
              style={{ flex: '0 0 auto', paddingInline: 'var(--space-3)' }}
              aria-label="打开翻译"
              onClick={openTranslate}
            >
              翻译
            </Button>
          </>
        )
      }
    >
      <div ref={canvasRef} className={`${p.itemCanvas} ${photoAdjusting ? p.itemCanvasAdjusting : ''}`}>
        <div className={p.itemTopRow}>
          <div className={p.itemTags}>
            <span className={p.tag}>
              <Icon name={itemIcon(item)} size="sm" />
              {item.type === 'meal' && item.meal ? `${TYPE_LABEL.meal}${SEP}${MEAL_LABEL[item.meal]}` : TYPE_LABEL[item.type]}
            </span>
            {item.fixed && <span className={p.tag}>固定时间</span>}
            {(() => {
              const norm = item.title.trim();
              const sameCount = norm ? td.items.filter((i) => i.title.trim() === norm).length : 0;
              if (sameCount < 2) return null;
              return (
                <button
                  type="button"
                  className={`${p.tag} ${p.syncTag}`}
                  title="图片、必吃清单、备注与关联美食已同步；时间、门店地址与完成状态各自独立"
                  onClick={() => toast('图片、必吃清单、备注与关联美食已同步；时间、门店地址与完成状态各自独立')}
                >
                  <Icon name="RotateCcw" size="xs" />
                  <span>{`内容已同步${SEP}共 ${sameCount} 处`}</span>
                </button>
              );
            })()}
          </div>
          <div className={p.itemTopActions}>
            <button
              type="button"
              className={p.topPhotoBtn}
              aria-label="添加照片"
              disabled={photoBusy}
              onClick={pickPhotos}
            >
              <Icon name="Camera" size="xs" />
              <span>{photoBusy ? '处理中…' : photos.length ? `${photos.length}` : '照片'}</span>
            </button>
            <button
              type="button"
              className={p.topEditBtn}
              aria-label="编辑这一项"
              onClick={() => nav(`/item/${item.id}/edit`)}
            >
              <Icon name="Pencil" size="xs" />
            </button>
          </div>
        </div>

        <h1 className={p.h1}>{item.title}</h1>

        <div className={p.timeBar}>
          <div className={p.timeBadge}>
            <span className={p.timeDate}>
              <Icon name="CalendarDays" size="chip" color="var(--color-accent)" />
              {fmtMonthDay(day.date)}
            </span>
            {prettyTime && (
              <>
                <span className={p.timeSep} aria-hidden />
                <span className={p.timeClock}>{prettyTime}</span>
              </>
            )}
            {tzLabel && <span className={p.timeTz}>{tzLabel}</span>}
          </div>
          <StatusChip variant={chip.variant}>{chip.label}</StatusChip>
        </div>

        {item.type === 'spot' && (
          <div className={p.zoneBannerRow}>
            <button type="button" className={p.photoLinkBanner} onClick={openPhotoSpots}>
              <span className={p.photoLinkLeft}>
                <span className={p.photoLinkTile}>
                  <Icon name="Camera" size="sm" />
                </span>
                <span className={p.photoLinkText}>
                  <span className={p.photoLinkTitle}>
                    {linkedTheme ? `拍照机位 · ${linkedTheme.name}` : '拍照打卡机位专区'}
                  </span>
                  <span className={p.photoLinkSub}>
                    {linkedTheme
                      ? linkedSpots.length
                        ? `已拍 ${linkedShot}/${linkedSpots.length} 个机位 · 点进后可一键返回`
                        : '暂无具体机位 · 点进添加'
                      : '查看本趟旅程机位清单 · 点进后可一键返回'}
                  </span>
                </span>
              </span>
              <Icon name="ChevronRight" size="sm" color="var(--color-text-3)" />
            </button>
            <button type="button" className={p.zoneSwitchBtn} onClick={() => setPhotoPickerOpen(true)}>
              {linkedTheme ? '更换' : '选择'}
            </button>
          </div>
        )}

        {item.type === 'meal' && (
          <div className={p.zoneBannerRow}>
            <button type="button" className={p.photoLinkBanner} onClick={openFoodZone}>
              <span className={p.photoLinkLeft}>
                <span className={p.photoLinkTile}>
                  <Icon name="Utensils" size="sm" />
                </span>
                <span className={p.photoLinkText}>
                  <span className={p.photoLinkTitle}>
                    {linkedFood ? `美食专区 · ${linkedFood.name}` : '美食专区'}
                  </span>
                  <span className={p.photoLinkSub}>
                    {linkedFood
                      ? `${[linkedFood.area, linkedFood.restaurantName].filter(Boolean).join(' · ') || '已关联美食'} · 点进后可一键返回`
                      : '查看本趟旅程美食清单 · 点进后可一键返回'}
                  </span>
                </span>
              </span>
              <Icon name="ChevronRight" size="sm" color="var(--color-text-3)" />
            </button>
            <button type="button" className={p.zoneSwitchBtn} onClick={() => setFoodPickerOpen(true)}>
              {linkedFood ? '更换' : '选择'}
            </button>
          </div>
        )}

        <input
          ref={photoInputRef}
          type="file"
          accept={PHOTO_ACCEPT}
          multiple
          hidden
          onChange={(e) => void handlePickPhotos(e.target.files)}
        />

        {dropTarget?.kind === 'slot' && dropTarget.after === 'top' && <div className={p.dropLine} aria-hidden />}
        {!besideId && afterId === 'top' && renderPhotoGallery(false, false)}

        {sections.map((sec) => {
          const isBeside = besideId === sec.id;
          const dropSide = dropTarget?.kind === 'beside' && dropTarget.section === sec.id ? dropTarget.side : null;
          const secCls = [
            p.itemSection,
            dropSide === 'left' ? p.dropBesideLeft : '',
            dropSide === 'right' ? p.dropBesideRight : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <Fragment key={sec.id}>
              <div data-item-section={sec.id} className={secCls}>
                {isBeside ? (
                  <div className={p.besideRow}>
                    {besideSide === 'left' && (
                      <div className={p.besidePhoto} style={{ flexBasis: `${liveScale}%` }}>
                        {renderPhotoGallery(false, true)}
                      </div>
                    )}
                    <div className={p.besideBody}>{sec.node}</div>
                    {besideSide === 'right' && (
                      <div className={p.besidePhoto} style={{ flexBasis: `${liveScale}%` }}>
                        {renderPhotoGallery(false, true)}
                      </div>
                    )}
                  </div>
                ) : (
                  sec.node
                )}
              </div>
              {dropTarget?.kind === 'slot' && dropTarget.after === sec.id && <div className={p.dropLine} aria-hidden />}
              {!besideId && afterId === sec.id && renderPhotoGallery(true, false)}
            </Fragment>
          );
        })}

        {addr && (
          <AddressCardSheet
            open={addrOpen}
            onClose={() => setAddrOpen(false)}
            card={addr}
            onCopy={(text, what) => void copyWithToast(text, `已复制${what}`)}
            onRoute={navUrl ? openRoute : undefined}
          />
        )}
      </div>

      <Menu
        open={menu}
        onClose={() => setMenu(false)}
        items={[
          { label: '编辑这一项', onClick: () => nav(`/item/${item.id}/edit`) },
          { label: '添加照片', onClick: pickPhotos },
          { label: '改为待完成', onClick: () => set('todo') },
          { label: '复制全部文字', onClick: () => void copyWithToast(allText(item, dateLine)) },
          { label: '记一笔花费', onClick: () => nav(`/trip/${td.trip.id}/ledger?add=1&item=${encodeURIComponent(item.key)}`) },
          ...(!hasBooking ? [{ label: '添加预订证明', onClick: () => setAdd(true) }] : []),
          ...(item.src ? [{ label: '查看原文', onClick: () => setSrcOpen(true) }] : []),
        ]}
      />
      {item.src && <SourceSheet open={srcOpen} onClose={() => setSrcOpen(false)} md={td.trip.sourceMd} from={item.src.from} to={item.src.to} />}
      <AddDocSheet open={add} onClose={() => setAdd(false)} td={td} presetKeys={[item.key]} presetType={item.type} />
      <FoodPickerSheet
        open={foodPickerOpen}
        onClose={() => setFoodPickerOpen(false)}
        foods={foodEntries ?? []}
        selectedId={item.foodEntryId}
        onSelect={handlePickFood}
        onClear={item.foodEntryId ? handleClearFood : undefined}
        onGoZone={() => nav('/food/database/new')}
      />
      <PhotoThemePickerSheet
        open={photoPickerOpen}
        onClose={() => setPhotoPickerOpen(false)}
        themes={photoZone?.themes ?? []}
        spots={photoZone?.spots ?? []}
        categories={photoZone?.categories ?? []}
        selectedId={item.photoThemeId}
        onSelect={handlePickPhotoTheme}
        onClear={item.photoThemeId ? handleClearPhotoTheme : undefined}
        onGoZone={() => nav('/photos')}
      />
    </Screen>
    </>
  );
}
