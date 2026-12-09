import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import s from './ItemPhotos.module.css';
import { Icon } from './Icon';
import { useBlobUrl } from '../hooks/data';
import { makeThumb, PHOTO_ACCEPT, PhotoError, processPhoto, storageErrorText } from '../lib/photo';
import { saveItemPhoto } from '../db/repo';
import { toast } from '../store/ui';
import type { ItemPhotoLayout, ItemPhotoSize } from '../domain/types';

/** 处理并保存用户选中的多张照片，返回保存好的 cloud:<sha256> 键列表 */
export async function ingestItemPhotos(fileList: FileList | File[]): Promise<string[]> {
  const files = Array.from(fileList);
  if (!files.length) return [];
  const keys: string[] = [];
  for (const file of files) {
    try {
      const blob = await processPhoto(file);
      const thumb = await makeThumb(blob);
      const key = await saveItemPhoto(blob, thumb);
      if (!keys.includes(key)) keys.push(key);
    } catch (e) {
      if (e instanceof PhotoError) toast(e.message);
      else toast(storageErrorText(e) ?? '处理照片失败，请再试一次');
    }
  }
  return keys;
}

function PhotoThumb({
  photoKey,
  alt,
  full,
  natural,
}: {
  photoKey: string;
  alt: string;
  full?: boolean;
  natural?: boolean;
}) {
  // 完整原图模式和全屏查看使用原图，保证长图文字清晰
  const url = useBlobUrl(photoKey, !full && !natural);
  if (!url) {
    return (
      <span className={s.placeholder}>
        <Icon name="Image" size="md" />
      </span>
    );
  }
  return <img className={full ? s.viewerImg : natural ? s.imgFull : s.img} src={url} alt={alt} draggable={false} loading="lazy" />;
}

const SIZE_OPTS: { value: ItemPhotoSize; label: string }[] = [
  { value: 'sm', label: '紧凑' },
  { value: 'md', label: '适中' },
  { value: 'full', label: '完整原图' },
];

type DragSession =
  | {
      mode: 'move';
      pointerId: number;
      downX: number;
      downY: number;
      startX: number;
      startY: number;
      startScale: number;
      canvasW: number;
      moved: boolean;
    }
  | {
      mode: 'resize';
      pointerId: number;
      downX: number;
      startScale: number;
      startX: number;
      startY: number;
      wasFree: boolean;
      canvasW: number;
    };

/** 行程详情页里的照片框：点「调整」后像设计图一样直接按住拖动到任意位置、拖右下角缩放大小 */
export function ItemPhotoGallery({
  photos,
  title,
  busy,
  layout,
  spaced,
  canvasRef,
  onAdd,
  onRemove,
  onLayoutChange,
  onFreeBottomChange,
}: {
  photos: string[];
  title: string;
  busy?: boolean;
  layout?: ItemPhotoLayout;
  spaced?: boolean;
  canvasRef?: RefObject<HTMLDivElement | null>;
  onAdd: () => void;
  onRemove: (key: string) => void;
  onLayoutChange?: (next: ItemPhotoLayout) => void;
  onFreeBottomChange?: (bottomPx: number) => void;
}) {
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [draft, setDraft] = useState<ItemPhotoLayout | null>(null);
  const [dragging, setDragging] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const draftRef = useRef<ItemPhotoLayout | null>(null);
  const touchX = useRef<number | null>(null);

  const cur: ItemPhotoLayout = draft ?? layout ?? {};
  const isFree = !!cur.free;
  const size: ItemPhotoSize = cur.size ?? 'md';
  const scale = cur.scale ?? 100;
  const x = cur.x ?? 0;
  const y = cur.y ?? 0;

  useEffect(() => {
    if (!dragRef.current) {
      setDraft(null);
      draftRef.current = null;
    }
  }, [layout]);

  // 自由模式下，测量照片底边位置，保证画布底部自动撑开不裁切
  useEffect(() => {
    if (!onFreeBottomChange) return;
    if (!photos.length || !isFree) {
      onFreeBottomChange(0);
      return;
    }
    const report = () => {
      const h = wrapRef.current?.offsetHeight ?? 0;
      onFreeBottomChange(Math.ceil(y + h + 24));
    };
    report();
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFree, y, photos.length, adjusting, size, scale, onFreeBottomChange]);

  useEffect(() => {
    if (viewerIdx === null) return;
    if (!photos.length) {
      setViewerIdx(null);
      return;
    }
    if (viewerIdx >= photos.length) setViewerIdx(photos.length - 1);
  }, [photos.length, viewerIdx]);

  useEffect(() => {
    if (viewerIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setViewerIdx(null);
      else if (e.key === 'ArrowLeft' && photos.length > 1) setViewerIdx((i) => (i === null ? null : (i - 1 + photos.length) % photos.length));
      else if (e.key === 'ArrowRight' && photos.length > 1) setViewerIdx((i) => (i === null ? null : (i + 1) % photos.length));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [viewerIdx, photos.length]);

  if (!photos.length) return null;

  const updateDraft = (next: ItemPhotoLayout) => {
    draftRef.current = next;
    setDraft(next);
  };

  const commitLayout = (next: ItemPhotoLayout) => {
    draftRef.current = null;
    setDraft(null);
    onLayoutChange?.(next);
  };

  const startMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!adjusting || !onLayoutChange) return;
    const canvas = canvasRef?.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const cr = canvas.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    if (!cr.width) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startScale = Math.max(25, Math.min(100, Math.round((fr.width / cr.width) * 100)));
    dragRef.current = {
      mode: 'move',
      pointerId: e.pointerId,
      downX: e.clientX,
      downY: e.clientY,
      startX: isFree ? x : Math.max(0, ((fr.left - cr.left) / cr.width) * 100),
      startY: isFree ? y : Math.max(0, fr.top - cr.top),
      startScale,
      canvasW: cr.width,
      moved: false,
    };
    setDragging(true);
  };

  const startResize = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!adjusting || !onLayoutChange) return;
    const canvas = canvasRef?.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;
    const cr = canvas.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    if (!cr.width) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startScale = Math.max(25, Math.min(100, Math.round((fr.width / cr.width) * 100)));
    dragRef.current = {
      mode: 'resize',
      pointerId: e.pointerId,
      downX: e.clientX,
      startScale,
      startX: isFree ? x : Math.max(0, ((fr.left - cr.left) / cr.width) * 100),
      startY: isFree ? y : Math.max(0, fr.top - cr.top),
      wasFree: isFree,
      canvasW: cr.width,
    };
    setDragging(true);
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    if (d.mode === 'move') {
      const dx = e.clientX - d.downX;
      const dy = e.clientY - d.downY;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      const nextX = Math.max(0, Math.min(Math.max(0, 100 - d.startScale), d.startX + (dx / d.canvasW) * 100));
      const nextY = Math.max(0, d.startY + dy);
      updateDraft({
        ...cur,
        free: true,
        scale: d.startScale,
        x: Math.round(nextX * 10) / 10,
        y: Math.round(nextY),
      });
      // 拖到屏幕上下边缘时轻柔自动滚动，方便把图片拖到更靠下的位置
      const vh = window.innerHeight;
      if (e.clientY > vh - 96) window.scrollBy(0, 12);
      else if (e.clientY < 80) window.scrollBy(0, -12);
    } else {
      const dx = e.clientX - d.downX;
      const nextScale = Math.max(25, Math.min(100, Math.round(d.startScale + (dx / d.canvasW) * 100)));
      const nextX = d.wasFree ? Math.max(0, Math.min(Math.max(0, 100 - nextScale), d.startX)) : undefined;
      updateDraft({
        ...cur,
        scale: nextScale,
        ...(d.wasFree ? { free: true, x: Math.round((nextX ?? 0) * 10) / 10, y: Math.round(d.startY) } : {}),
      });
    }
  };

  const endDrag = (e: ReactPointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (draftRef.current) commitLayout(draftRef.current);
  };

  const activeIdx = viewerIdx !== null ? Math.min(viewerIdx, photos.length - 1) : null;
  const activeKey = activeIdx !== null ? photos[activeIdx] : undefined;
  const singleSizeCls = size === 'sm' ? s.singleSm : size === 'full' ? s.singleFull : s.singleMd;
  const slideSizeCls = size === 'sm' ? s.slideSm : size === 'full' ? s.slideFull : s.slideMd;

  const wrapCls = [
    s.gallery,
    spaced && !isFree ? s.gallerySpaced : '',
    isFree ? s.galleryFree : '',
    adjusting ? s.galleryEditing : '',
  ]
    .filter(Boolean)
    .join(' ');

  const wrapStyle = isFree ? { left: `${x}%`, top: `${y}px`, width: `${scale}%` } : undefined;
  const frameCls = [
    photos.length === 1 ? s.singleWrap : s.multiWrap,
    adjusting ? s.editingFrame : '',
    dragging ? s.draggingFrame : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={wrapRef} className={wrapCls} style={wrapStyle}>
      {photos.length === 1 ? (
        <div
          ref={frameRef}
          className={frameCls}
          style={!isFree && scale < 100 ? { width: `${scale}%` } : undefined}
          onPointerDown={startMove}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <button
            type="button"
            className={`${s.singleBtn} ${singleSizeCls}`}
            aria-label={`查看「${title}」照片`}
            onClick={() => !adjusting && setViewerIdx(0)}
          >
            <PhotoThumb photoKey={photos[0]} alt={title} natural={size === 'full'} />
          </button>
          {adjusting ? (
            <>
              <span className={s.dragBadge}>按住拖动</span>
              <button
                type="button"
                className={s.resizeHandle}
                aria-label="拖动调整照片大小"
                onPointerDown={startResize}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                <Icon name="GripVertical" size="chip" />
              </button>
            </>
          ) : (
            <div className={s.cornerTools}>
              {onLayoutChange && (
                <button
                  type="button"
                  className={s.cornerPill}
                  aria-label="自由拖动与调整大小"
                  onClick={() => setAdjusting(true)}
                >
                  <Icon name="SlidersHorizontal" size="chip" />
                  <span>调整</span>
                </button>
              )}
              <button type="button" className={`${s.cornerPill} ${s.cornerIcon}`} aria-label="继续添加照片" disabled={busy} onClick={onAdd}>
                <Icon name="Plus" size="chip" />
              </button>
            </div>
          )}
        </div>
      ) : (
        <div
          ref={frameRef}
          className={frameCls}
          style={!isFree && scale < 100 ? { width: `${scale}%`, marginInline: 'auto' } : undefined}
          onPointerDown={startMove}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {!adjusting && onLayoutChange && (
            <div className={s.stripHead}>
              <button
                type="button"
                className={s.cornerPill}
                aria-label="自由拖动与调整大小"
                onClick={() => setAdjusting(true)}
              >
                <Icon name="SlidersHorizontal" size="chip" />
                <span>调整排版</span>
              </button>
            </div>
          )}
          <div className={s.strip}>
            {photos.map((key, i) => (
              <div key={key} className={s.slide}>
                <button
                  type="button"
                  className={`${s.slideBtn} ${slideSizeCls}`}
                  aria-label={`查看第 ${i + 1} 张照片`}
                  onClick={() => !adjusting && setViewerIdx(i)}
                >
                  <PhotoThumb photoKey={key} alt={`${title} ${i + 1}`} natural={size === 'full'} />
                </button>
                <span className={s.countBadge}>
                  {i + 1} / {photos.length}
                </span>
              </div>
            ))}
            {!adjusting && (
              <button type="button" className={s.addSlide} disabled={busy} onClick={onAdd}>
                <Icon name="Camera" size="md" />
                <span>{busy ? '处理中…' : '加照片'}</span>
              </button>
            )}
          </div>
          {adjusting && (
            <>
              <span className={s.dragBadge}>按住拖动</span>
              <button
                type="button"
                className={s.resizeHandle}
                aria-label="拖动调整照片大小"
                onPointerDown={startResize}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                <Icon name="GripVertical" size="chip" />
              </button>
            </>
          )}
        </div>
      )}

      {adjusting && onLayoutChange && (
        <div className={s.layoutPanel} role="region" aria-label="照片自由排版工具条" onPointerDown={(e) => e.stopPropagation()}>
          <div className={s.layoutHead}>
            <span className={s.layoutHint}>按住图片拖到任意位置 · 拖右下角改大小</span>
          </div>
          <div className={s.layoutRow}>
            <div className={s.segGroup}>
              {SIZE_OPTS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={size === o.value}
                  className={`${s.segBtn} ${size === o.value ? s.segBtnOn : ''}`}
                  onClick={() => commitLayout({ ...cur, size: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <div className={s.layoutRow}>
            <span className={s.scaleChip}>宽度 {scale}%</span>
            <button
              type="button"
              className={s.resetBtn}
              onClick={() => commitLayout({ pos: 'top', size: 'md', scale: 100 })}
            >
              还原默认
            </button>
            <button type="button" className={s.doneBtn} onClick={() => setAdjusting(false)}>
              完成
            </button>
          </div>
        </div>
      )}

      {activeIdx !== null &&
        activeKey &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={s.viewer}
            role="dialog"
            aria-modal="true"
            aria-label={`${title} 照片查看`}
            onClick={() => setViewerIdx(null)}
          >
            <div className={s.viewerBar} onClick={(e) => e.stopPropagation()}>
              <span className={s.viewerIndex}>
                {activeIdx + 1} / {photos.length}
              </span>
              <div className={s.viewerTools}>
                <button type="button" className={s.viewerIconBtn} aria-label="继续添加照片" disabled={busy} onClick={onAdd}>
                  <Icon name="Plus" size="sm" />
                </button>
                <button
                  type="button"
                  className={s.viewerIconBtn}
                  aria-label="移除这张照片"
                  onClick={() => onRemove(activeKey)}
                >
                  <Icon name="Trash2" size="sm" />
                </button>
                <button type="button" className={s.viewerIconBtn} aria-label="关闭照片查看" onClick={() => setViewerIdx(null)}>
                  <Icon name="X" size="sm" />
                </button>
              </div>
            </div>
            <div
              className={s.viewerStage}
              onClick={(e) => e.stopPropagation()}
              onTouchStart={(e) => {
                touchX.current = e.touches[0]?.clientX ?? null;
              }}
              onTouchEnd={(e) => {
                if (touchX.current === null || photos.length <= 1) return;
                const dx = (e.changedTouches[0]?.clientX ?? touchX.current) - touchX.current;
                touchX.current = null;
                if (Math.abs(dx) < 44) return;
                setViewerIdx((i) => (i === null ? null : dx < 0 ? (i + 1) % photos.length : (i - 1 + photos.length) % photos.length));
              }}
            >
              <PhotoThumb photoKey={activeKey} alt={`${title} ${activeIdx + 1}`} full />
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    className={`${s.navArrow} ${s.navPrev}`}
                    aria-label="上一张"
                    onClick={() => setViewerIdx((activeIdx - 1 + photos.length) % photos.length)}
                  >
                    <Icon name="ChevronLeft" size="sm" />
                  </button>
                  <button
                    type="button"
                    className={`${s.navArrow} ${s.navNext}`}
                    aria-label="下一张"
                    onClick={() => setViewerIdx((activeIdx + 1) % photos.length)}
                  >
                    <Icon name="ChevronRight" size="sm" />
                  </button>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** 编辑页里的照片管理：可添加多张、左右调整顺序、删除 */
export function ItemPhotoEditor({
  photos,
  onChange,
}: {
  photos: string[];
  onChange: (next: string[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const onPick = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      const added = await ingestItemPhotos(files);
      if (added.length) {
        const next = [...photos];
        for (const k of added) if (!next.includes(k)) next.push(k);
        onChange(next);
      }
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const move = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= photos.length) return;
    const next = [...photos];
    [next[idx], next[j]] = [next[j], next[idx]];
    onChange(next);
  };

  return (
    <div className={s.editorGrid}>
      {photos.map((key, i) => (
        <div key={key} className={s.editorTile}>
          <PhotoThumb photoKey={key} alt={`照片 ${i + 1}`} />
          <div className={s.editorBar}>
            {photos.length > 1 ? (
              <>
                <button type="button" className={s.editorMiniBtn} aria-label="前移" disabled={i === 0} onClick={() => move(i, -1)}>
                  <Icon name="ChevronLeft" size="chip" />
                </button>
                <button type="button" className={s.editorMiniBtn} aria-label="后移" disabled={i === photos.length - 1} onClick={() => move(i, 1)}>
                  <Icon name="ChevronRight" size="chip" />
                </button>
              </>
            ) : (
              <span />
            )}
            <button type="button" className={s.editorMiniBtn} aria-label="移除照片" onClick={() => onChange(photos.filter((k) => k !== key))}>
              <Icon name="X" size="chip" />
            </button>
          </div>
        </div>
      ))}
      <button type="button" className={s.editorAdd} disabled={busy} onClick={() => inputRef.current?.click()}>
        <Icon name="Camera" size="sm" />
        <span>{busy ? '处理中…' : '添加照片'}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={PHOTO_ACCEPT}
        multiple
        hidden
        onChange={(e) => void onPick(e.target.files)}
      />
    </div>
  );
}
