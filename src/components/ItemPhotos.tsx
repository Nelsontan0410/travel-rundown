import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import s from './ItemPhotos.module.css';
import { Icon } from './Icon';
import { useBlobUrl } from '../hooks/data';
import { makeThumb, PHOTO_ACCEPT, PhotoError, processPhoto, storageErrorText } from '../lib/photo';
import { saveItemPhoto } from '../db/repo';
import { toast } from '../store/ui';
import type { ItemPhotoAlign, ItemPhotoLayout, ItemPhotoSize, ItemSectionId } from '../domain/types';

export type PhotoDropTarget =
  | { kind: 'slot'; after: 'top' | ItemSectionId; align: ItemPhotoAlign }
  | { kind: 'beside'; section: ItemSectionId; side: 'left' | 'right' };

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
      moved: boolean;
    }
  | {
      mode: 'resize';
      pointerId: number;
      downX: number;
      startScale: number;
      canvasW: number;
      isRightBeside: boolean;
    };

/** 根据当前手指坐标计算不遮挡的落点：区块间隙插槽，或缩小（≤60%）时自动左右并排 */
function hitTestDrop(canvas: HTMLElement, clientX: number, clientY: number, scale: number): PhotoDropTarget {
  const cr = canvas.getBoundingClientRect();
  const rx = cr.width > 0 ? Math.max(0, Math.min(1, (clientX - cr.left) / cr.width)) : 0.5;
  const align: ItemPhotoAlign = scale >= 95 ? 'center' : rx < 0.34 ? 'left' : rx > 0.66 ? 'right' : 'center';
  const nodes = Array.from(canvas.querySelectorAll<HTMLElement>('[data-item-section]'));

  // 1) 图片缩小到 ≤ 60% 且拖到某个区块的左 / 右两侧 → 自动左右并排避让
  if (scale <= 60 && (rx < 0.36 || rx > 0.64)) {
    for (const el of nodes) {
      const id = el.dataset.itemSection as ItemSectionId | undefined;
      if (!id) continue;
      const r = el.getBoundingClientRect();
      const pad = r.height > 84 ? r.height * 0.14 : 4;
      if (clientY >= r.top + pad && clientY <= r.bottom - pad) {
        return { kind: 'beside', section: id, side: rx < 0.5 ? 'left' : 'right' };
      }
    }
  }

  // 2) 否则插到最近的区块间隙，其余区块自动顺延下移不遮盖
  let after: 'top' | ItemSectionId = 'top';
  for (const el of nodes) {
    const id = el.dataset.itemSection as ItemSectionId | undefined;
    if (!id) continue;
    const r = el.getBoundingClientRect();
    if (clientY > (r.top + r.bottom) / 2) after = id;
  }
  return { kind: 'slot', after, align };
}

/** 行程详情页照片框：点「调整」后可拖到任意区块之间插队，或缩小后拖到区块左右自动并排避让 */
export function ItemPhotoGallery({
  photos,
  title,
  busy,
  layout,
  spaced,
  besideMode,
  adjusting,
  onAdjustingChange,
  draftScale,
  onDraftScaleChange,
  onDropTargetChange,
  canvasRef,
  onAdd,
  onRemove,
  onLayoutChange,
}: {
  photos: string[];
  title: string;
  busy?: boolean;
  layout?: ItemPhotoLayout;
  spaced?: boolean;
  besideMode?: boolean;
  adjusting: boolean;
  onAdjustingChange: (on: boolean) => void;
  draftScale: number | null;
  onDraftScaleChange: (v: number | null) => void;
  onDropTargetChange: (t: PhotoDropTarget | null) => void;
  canvasRef?: RefObject<HTMLDivElement | null>;
  onAdd: () => void;
  onRemove: (key: string) => void;
  onLayoutChange?: (next: ItemPhotoLayout) => void;
}) {
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const targetRef = useRef<PhotoDropTarget | null>(null);
  const scaleRef = useRef<number | null>(null);
  const touchX = useRef<number | null>(null);

  const cur: ItemPhotoLayout = layout ?? {};
  const size: ItemPhotoSize = cur.size ?? 'md';
  const scale = draftScale ?? cur.scale ?? 100;
  const align = cur.align ?? 'center';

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

  const commitLayout = (next: ItemPhotoLayout) => {
    onLayoutChange?.(next);
  };

  const startMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!adjusting || !onLayoutChange) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      mode: 'move',
      pointerId: e.pointerId,
      downX: e.clientX,
      downY: e.clientY,
      moved: false,
    };
    targetRef.current = null;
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
      canvasW: cr.width,
      isRightBeside: !!besideMode && cur.side === 'right',
    };
    scaleRef.current = startScale;
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    if (d.mode === 'move') {
      const dx = e.clientX - d.downX;
      const dy = e.clientY - d.downY;
      if (!d.moved && Math.hypot(dx, dy) < 5) return;
      d.moved = true;
      setDragOffset({ x: dx, y: dy });
      const canvas = canvasRef?.current;
      if (canvas) {
        const hit = hitTestDrop(canvas, e.clientX, e.clientY, scale);
        targetRef.current = hit;
        onDropTargetChange(hit);
      }
      const vh = window.innerHeight;
      if (e.clientY > vh - 110) window.scrollBy(0, 12);
      else if (e.clientY < 80) window.scrollBy(0, -12);
    } else {
      const dx = e.clientX - d.downX;
      // 图片并排在右侧时，向左拖是放大、向右拖是缩小；其他情况向右拖是放大
      const signedDx = d.isRightBeside ? -dx : dx;
      const nextScale = Math.max(25, Math.min(100, Math.round(d.startScale + (signedDx / d.canvasW) * 100)));
      scaleRef.current = nextScale;
      onDraftScaleChange(nextScale);
    }
  };

  const endDrag = (e: ReactPointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (d.mode === 'move') {
      setDragOffset(null);
      const hit = targetRef.current;
      targetRef.current = null;
      onDropTargetChange(null);
      if (hit) {
        if (hit.kind === 'beside') {
          commitLayout({ size, scale: Math.min(scale, 60), beside: hit.section, side: hit.side });
        } else {
          commitLayout({ size, scale, after: hit.after, align: hit.align });
        }
      }
    } else {
      const nextScale = scaleRef.current ?? scale;
      scaleRef.current = null;
      onDraftScaleChange(null);
      if (cur.beside && nextScale > 60) {
        // 拉宽超过 60% 自动切回独占一行，避免旁边文字挤成竖条
        commitLayout({ size, scale: nextScale, after: cur.beside, align: 'center' });
      } else {
        commitLayout({ ...cur, size, scale: nextScale });
      }
    }
  };

  const activeIdx = viewerIdx !== null ? Math.min(viewerIdx, photos.length - 1) : null;
  const activeKey = activeIdx !== null ? photos[activeIdx] : undefined;
  const singleSizeCls = size === 'sm' ? s.singleSm : size === 'full' ? s.singleFull : s.singleMd;
  const slideSizeCls = size === 'sm' ? s.slideSm : size === 'full' ? s.slideFull : s.slideMd;
  const alignCls = align === 'left' ? s.alignLeft : align === 'right' ? s.alignRight : s.alignCenter;

  const wrapCls = [
    s.gallery,
    besideMode ? s.galleryBeside : spaced ? s.gallerySpaced : '',
  ]
    .filter(Boolean)
    .join(' ');

  const frameCls = [
    photos.length === 1 ? s.singleWrap : s.multiWrap,
    !besideMode && scale < 100 ? alignCls : '',
    adjusting ? s.editingFrame : '',
    dragOffset ? s.draggingFrame : '',
  ]
    .filter(Boolean)
    .join(' ');

  const frameStyle = {
    ...(!besideMode && scale < 100 ? { width: `${scale}%` } : {}),
    ...(dragOffset ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) scale(1.02)` } : {}),
  };

  return (
    <div className={wrapCls}>
      {photos.length === 1 ? (
        <div
          ref={frameRef}
          className={frameCls}
          style={frameStyle}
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
                  onClick={() => onAdjustingChange(true)}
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
          style={frameStyle}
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
                onClick={() => onAdjustingChange(true)}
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

      {adjusting &&
        onLayoutChange &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className={s.editDock} role="region" aria-label="照片排版工具条">
            <div className={s.layoutHead}>
              <span className={s.layoutHint}>
                {scale <= 60 ? '拖到区块间插队，或拖到区块左右自动并排' : '按住图片上下拖放插队 · 缩小到 60% 内可左右并排'}
              </span>
              <span className={s.scaleChip}>{scale}%</span>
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
              <button
                type="button"
                className={s.resetBtn}
                onClick={() => commitLayout({ size: 'md', scale: 100, after: 'top', align: 'center' })}
              >
                还原
              </button>
              <button type="button" className={s.doneBtn} onClick={() => onAdjustingChange(false)}>
                完成
              </button>
            </div>
          </div>,
          document.body,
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
