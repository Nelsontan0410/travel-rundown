import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import s from './ItemPhotos.module.css';
import { Icon } from './Icon';
import { useBlobUrl } from '../hooks/data';
import { makeThumb, PHOTO_ACCEPT, PhotoError, processPhoto, storageErrorText } from '../lib/photo';
import { saveItemPhoto } from '../db/repo';
import { toast } from '../store/ui';
import type { ItemPhotoLayout, ItemPhotoPos, ItemPhotoSize } from '../domain/types';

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
  return <img className={full ? s.viewerImg : natural ? s.imgFull : s.img} src={url} alt={alt} loading="lazy" />;
}

const SIZE_OPTS: { value: ItemPhotoSize; label: string }[] = [
  { value: 'sm', label: '紧凑' },
  { value: 'md', label: '适中' },
  { value: 'full', label: '完整原图' },
];

/** 行程详情页里的照片展示框：支持自由调整位置、比例与大小；点开全屏查看、继续添加或删除 */
export function ItemPhotoGallery({
  photos,
  title,
  busy,
  layout,
  hasMustDo,
  spaced,
  onAdd,
  onRemove,
  onLayoutChange,
}: {
  photos: string[];
  title: string;
  busy?: boolean;
  layout?: ItemPhotoLayout;
  hasMustDo?: boolean;
  spaced?: boolean;
  onAdd: () => void;
  onRemove: (key: string) => void;
  onLayoutChange?: (next: ItemPhotoLayout) => void;
}) {
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [draftScale, setDraftScale] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const touchX = useRef<number | null>(null);

  const pos: ItemPhotoPos = layout?.pos ?? 'top';
  const size: ItemPhotoSize = layout?.size ?? 'md';
  const scale = draftScale ?? layout?.scale ?? 100;

  useEffect(() => {
    setDraftScale(null);
  }, [layout?.scale]);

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

  const commitLayout = (patch: Partial<ItemPhotoLayout>) => {
    const next: ItemPhotoLayout = {
      pos: patch.pos ?? pos,
      size: patch.size ?? size,
      scale: patch.scale ?? scale,
    };
    onLayoutChange?.(next);
    if (patch.pos && patch.pos !== pos) {
      setTimeout(() => wrapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 60);
    }
  };

  const posOpts: { value: ItemPhotoPos; label: string }[] = [
    { value: 'top', label: '顶部' },
    { value: 'afterMustDo', label: hasMustDo ? '清单下' : '中部' },
    { value: 'bottom', label: '底部' },
  ];

  const activeIdx = viewerIdx !== null ? Math.min(viewerIdx, photos.length - 1) : null;
  const activeKey = activeIdx !== null ? photos[activeIdx] : undefined;
  const singleSizeCls = size === 'sm' ? s.singleSm : size === 'full' ? s.singleFull : s.singleMd;
  const slideSizeCls = size === 'sm' ? s.slideSm : size === 'full' ? s.slideFull : s.slideMd;
  const slideBasis = `${Math.round(74 * (scale / 100))}%`;
  const slideMax = `${Math.round(272 * (scale / 100))}px`;

  return (
    <div ref={wrapRef} className={`${s.gallery} ${spaced ? s.gallerySpaced : ''}`}>
      {photos.length === 1 ? (
        <div className={s.singleWrap} style={scale < 100 ? { width: `${scale}%` } : undefined}>
          <button type="button" className={`${s.singleBtn} ${singleSizeCls}`} aria-label={`查看「${title}」照片`} onClick={() => setViewerIdx(0)}>
            <PhotoThumb photoKey={photos[0]} alt={title} natural={size === 'full'} />
          </button>
          <div className={s.cornerTools}>
            {onLayoutChange && (
              <button
                type="button"
                className={`${s.cornerPill} ${adjusting ? s.cornerPillOn : ''}`}
                aria-expanded={adjusting}
                aria-label="调整照片位置与大小"
                onClick={() => setAdjusting((v) => !v)}
              >
                <Icon name="SlidersHorizontal" size="chip" />
                <span>{adjusting ? '收起' : '调整'}</span>
              </button>
            )}
            <button type="button" className={`${s.cornerPill} ${s.cornerIcon}`} aria-label="继续添加照片" disabled={busy} onClick={onAdd}>
              <Icon name="Plus" size="chip" />
            </button>
          </div>
        </div>
      ) : (
        <>
          {onLayoutChange && (
            <div className={s.stripHead}>
              <button
                type="button"
                className={`${s.cornerPill} ${adjusting ? s.cornerPillOn : ''}`}
                aria-expanded={adjusting}
                aria-label="调整照片位置与大小"
                onClick={() => setAdjusting((v) => !v)}
              >
                <Icon name="SlidersHorizontal" size="chip" />
                <span>{adjusting ? '收起调整' : '调整排版'}</span>
              </button>
            </div>
          )}
          <div className={s.strip}>
            {photos.map((key, i) => (
              <div key={key} className={s.slide} style={scale < 100 ? { flexBasis: slideBasis, maxWidth: slideMax } : undefined}>
                <button type="button" className={`${s.slideBtn} ${slideSizeCls}`} aria-label={`查看第 ${i + 1} 张照片`} onClick={() => setViewerIdx(i)}>
                  <PhotoThumb photoKey={key} alt={`${title} ${i + 1}`} natural={size === 'full'} />
                </button>
                <span className={s.countBadge}>
                  {i + 1} / {photos.length}
                </span>
              </div>
            ))}
            <button type="button" className={s.addSlide} disabled={busy} onClick={onAdd}>
              <Icon name="Camera" size="md" />
              <span>{busy ? '处理中…' : '加照片'}</span>
            </button>
          </div>
        </>
      )}

      {adjusting && onLayoutChange && (
        <div className={s.layoutPanel} role="region" aria-label="照片位置与大小设置">
          <div className={s.layoutRow}>
            <span className={s.layoutLabel}>位置</span>
            <div className={s.segGroup}>
              {posOpts.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={pos === o.value}
                  className={`${s.segBtn} ${pos === o.value ? s.segBtnOn : ''}`}
                  onClick={() => commitLayout({ pos: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <div className={s.layoutRow}>
            <span className={s.layoutLabel}>比例</span>
            <div className={s.segGroup}>
              {SIZE_OPTS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={size === o.value}
                  className={`${s.segBtn} ${size === o.value ? s.segBtnOn : ''}`}
                  onClick={() => commitLayout({ size: o.value })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <div className={s.layoutRow}>
            <span className={s.layoutLabel}>大小</span>
            <div className={s.sliderWrap}>
              <input
                type="range"
                min={50}
                max={100}
                step={5}
                value={scale}
                aria-label="照片显示大小"
                className={s.slider}
                onChange={(e) => setDraftScale(Number(e.target.value))}
                onPointerUp={(e) => commitLayout({ scale: Number((e.target as HTMLInputElement).value) })}
                onTouchEnd={(e) => commitLayout({ scale: Number((e.target as HTMLInputElement).value) })}
                onKeyUp={(e) => commitLayout({ scale: Number((e.target as HTMLInputElement).value) })}
              />
              <span className={s.sliderVal}>{scale}%</span>
              <button type="button" className={s.doneBtn} onClick={() => setAdjusting(false)}>
                完成
              </button>
            </div>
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
