import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import s from './ItemPhotos.module.css';
import { Icon } from './Icon';
import { useBlobUrl } from '../hooks/data';
import { makeThumb, PHOTO_ACCEPT, PhotoError, processPhoto, storageErrorText } from '../lib/photo';
import { saveItemPhoto } from '../db/repo';
import { toast } from '../store/ui';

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

function PhotoThumb({ photoKey, alt, full }: { photoKey: string; alt: string; full?: boolean }) {
  const url = useBlobUrl(photoKey, !full);
  if (!url) {
    return (
      <span className={s.placeholder}>
        <Icon name="Image" size="md" />
      </span>
    );
  }
  return <img className={full ? s.viewerImg : s.img} src={url} alt={alt} loading="lazy" />;
}

/** 行程详情页里的照片展示框：1 张为精致单图框，多张为横滑相册；点开全屏查看、继续添加或删除 */
export function ItemPhotoGallery({
  photos,
  title,
  busy,
  onAdd,
  onRemove,
}: {
  photos: string[];
  title: string;
  busy?: boolean;
  onAdd: () => void;
  onRemove: (key: string) => void;
}) {
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);
  const touchX = useRef<number | null>(null);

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

  const activeIdx = viewerIdx !== null ? Math.min(viewerIdx, photos.length - 1) : null;
  const activeKey = activeIdx !== null ? photos[activeIdx] : undefined;

  return (
    <div className={s.gallery}>
      {photos.length === 1 ? (
        <div className={s.singleWrap}>
          <button type="button" className={s.singleBtn} aria-label={`查看「${title}」照片`} onClick={() => setViewerIdx(0)}>
            <PhotoThumb photoKey={photos[0]} alt={title} />
          </button>
          <button type="button" className={s.cornerAdd} disabled={busy} onClick={onAdd}>
            <Icon name="Plus" size="chip" />
            <span>{busy ? '处理中…' : '加照片'}</span>
          </button>
        </div>
      ) : (
        <div className={s.strip}>
          {photos.map((key, i) => (
            <div key={key} className={s.slide}>
              <button type="button" className={s.slideBtn} aria-label={`查看第 ${i + 1} 张照片`} onClick={() => setViewerIdx(i)}>
                <PhotoThumb photoKey={key} alt={`${title} ${i + 1}`} />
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
