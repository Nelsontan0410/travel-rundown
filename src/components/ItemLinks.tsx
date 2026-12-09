import { useRef, useState } from 'react';
import s from './ItemLinks.module.css';
import { Icon } from './Icon';
import { useBlobUrl } from '../hooks/data';
import { ingestItemPhotos } from './ItemPhotos';
import { PHOTO_ACCEPT } from '../lib/photo';
import { openExternal } from '../links/openLink';
import { linkSourceLabel } from '../domain/photoSpots';
import { uuid } from '../db/uuid';
import type { ItemLink } from '../domain/types';

function LinkCover({ photoKey, alt }: { photoKey?: string; alt: string }) {
  const url = useBlobUrl(photoKey, true);
  if (photoKey && url) {
    return <img className={s.coverImg} src={url} alt={alt} loading="lazy" />;
  }
  return (
    <div className={s.coverEmpty}>
      <Icon name="Globe" size="lg" />
    </div>
  );
}

/** 行程详情页参考链接画廊：封面图 + 标题 + 来源角标，不直接暴露难看的网址 */
export function ItemLinksGallery({ links }: { links: ItemLink[] }) {
  if (!links.length) return null;
  return (
    <div className={s.grid}>
      {links.map((link) => {
        const source = linkSourceLabel(link.url);
        return (
          <button
            key={link.id}
            type="button"
            className={s.card}
            onClick={() => openExternal(link.url, link.title)}
          >
            <div className={s.cover}>
              <LinkCover photoKey={link.photoKey} alt={link.title} />
              <span className={s.source}>
                <Icon name="ExternalLink" size="xs" />
                {source}
              </span>
            </div>
            <div className={s.body}>
              <span className={s.title}>{link.title}</span>
              <span className={s.openHint}>打开查看</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

function EditThumb({
  photoKey,
  busy,
  onPick,
  onClear,
}: {
  photoKey?: string;
  busy: boolean;
  onPick: () => void;
  onClear: () => void;
}) {
  const url = useBlobUrl(photoKey, true);
  return (
    <div className={s.thumbCol}>
      <button type="button" className={s.thumbBtn} disabled={busy} onClick={onPick} aria-label="选择封面图">
        {photoKey && url ? (
          <img className={s.thumbImg} src={url} alt="" />
        ) : (
          <>
            <Icon name="Image" size="sm" />
            <span>{busy ? '处理中' : '封面图'}</span>
          </>
        )}
      </button>
      {photoKey && (
        <button type="button" className={s.thumbClear} onClick={onClear}>
          移除图
        </button>
      )}
    </div>
  );
}

/** 行程编辑页参考链接编辑器：支持上传封面图 + 填写标题与网址 */
export function ItemLinksEditor({
  links,
  onChange,
}: {
  links: ItemLink[];
  onChange: (next: ItemLink[]) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const pickTargetRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const addOne = () => {
    onChange([...links, { id: uuid(), title: '', url: '' }]);
  };

  const update = (id: string, patch: Partial<ItemLink>) => {
    onChange(links.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const remove = (id: string) => {
    onChange(links.filter((l) => l.id !== id));
  };

  const triggerPick = (id: string) => {
    pickTargetRef.current = id;
    inputRef.current?.click();
  };

  const handleFile = async (files: FileList | null) => {
    const id = pickTargetRef.current;
    if (!id || !files?.length) return;
    setBusyId(id);
    try {
      const keys = await ingestItemPhotos([files[0]]);
      if (keys[0]) update(id, { photoKey: keys[0] });
    } finally {
      setBusyId(null);
      pickTargetRef.current = null;
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className={s.editor}>
      {links.map((link) => (
        <div key={link.id} className={s.editCard}>
          <EditThumb
            photoKey={link.photoKey}
            busy={busyId === link.id}
            onPick={() => triggerPick(link.id)}
            onClear={() => update(link.id, { photoKey: undefined })}
          />
          <div className={s.fields}>
            <input
              type="text"
              className={s.input}
              placeholder="标题（例如：浅草寺雷门机位攻略）"
              value={link.title}
              onChange={(e) => update(link.id, { title: e.target.value })}
            />
            <input
              type="url"
              className={s.input}
              placeholder="粘贴网址（小红书 / IG / 网页链接）"
              value={link.url}
              onChange={(e) => update(link.id, { url: e.target.value })}
            />
            <div className={s.editFoot}>
              <span className={s.badge}>{link.url.trim() ? `来源：${linkSourceLabel(link.url)}` : '显示为图片卡片，不展示网址'}</span>
              <button type="button" className={s.delBtn} onClick={() => remove(link.id)}>
                <Icon name="Trash2" size="xs" />
                删除
              </button>
            </div>
          </div>
        </div>
      ))}
      <button type="button" className={s.addBtn} onClick={addOne}>
        <Icon name="Plus" size="sm" />
        添加参考链接卡片
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={PHOTO_ACCEPT}
        hidden
        onChange={(e) => void handleFile(e.target.files)}
      />
    </div>
  );
}
