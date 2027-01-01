import { useEffect, useState } from 'react';
import { Button } from '../components/Basics';
import { Dialog, Sheet } from '../components/Layout';
import { listCloudVersions, restoreCloudVersion, type CloudVersionSummary } from '../cloud/sync';
import { toast } from '../store/ui';
import s from './CloudHistorySheet.module.css';

interface Props {
  open: boolean;
  tripId: string;
  onClose: () => void;
}

function fmtVerTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return iso;
  }
}

export function CloudHistorySheet({ open, tripId, onClose }: Props) {
  const [items, setItems] = useState<CloudVersionSummary[]>([]);
  const [oldest, setOldest] = useState(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState<number | null>(null);

  const load = async (before?: number) => {
    setLoading(true);
    setErr(null);
    try {
      const r = await listCloudVersions(tripId, 20, before);
      setItems((prev) => (before ? [...prev, ...r.items] : r.items));
      setOldest(r.oldestVersion);
    } catch (e) {
      setErr((e as Error).message || '读取云端历史版本失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setItems([]);
    setOldest(0);
    void load();
  }, [open, tripId]);

  const doRestore = async (version: number, scope: 'all' | 'food' | 'photos') => {
    const key = `${version}:${scope}`;
    setBusy(key);
    try {
      const r = await restoreCloudVersion(tripId, version, scope);
      toast(r.message);
      setConfirmAll(null);
      onClose();
    } catch (e) {
      toast(`恢复失败：${(e as Error).message || '请稍后再试'}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Sheet open={open} onClose={onClose} title="云端历史版本恢复">
        <div className={s.body}>
          <p className={s.hint}>选择任一历史快照，可单独恢复「美食专区」「拍照机位」或将整份旅程退回该版本。</p>
          {err && <p className={s.empty}>{err}</p>}
          {!err && loading && items.length === 0 && <p className={s.empty}>正在读取云端历史版本…</p>}
          {!err && !loading && items.length === 0 && <p className={s.empty}>这份旅程在云端暂无历史版本。</p>}
          {items.length > 0 && (
            <ul className={s.list}>
              {items.map((v) => (
                <li key={v.version} className={s.item}>
                  <div className={s.top}>
                    <span className={s.ver}>v{v.version}</span>
                    <span className={s.time}>{fmtVerTime(v.createdAt)}</span>
                  </div>
                  {v.note && <p className={s.note}>{v.note}</p>}
                  <div className={s.counts}>
                    行程 {v.itemsCount} 项 · 美食 {v.foodCount} 道 · 机位 {v.photoSpotsCount} 个
                  </div>
                  <div className={s.actions}>
                    {v.foodCount > 0 && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        onClick={() => void doRestore(v.version, 'food')}
                      >
                        {busy === `${v.version}:food` ? '恢复中…' : '仅恢复美食'}
                      </Button>
                    )}
                    {(v.photoSpotsCount > 0 || v.photoThemesCount > 0) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        onClick={() => void doRestore(v.version, 'photos')}
                      >
                        {busy === `${v.version}:photos` ? '恢复中…' : '仅恢复机位'}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!busy}
                      onClick={() => setConfirmAll(v.version)}
                    >
                      整份恢复
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {oldest > 1 && (
            <Button block variant="outline" disabled={loading} onClick={() => void load(oldest)}>
              {loading ? '加载中…' : `继续查看更早版本（v${oldest - 1} 之前）`}
            </Button>
          )}
        </div>
      </Sheet>
      <Dialog
        open={confirmAll !== null}
        onClose={() => !busy && setConfirmAll(null)}
        title={`将旅程恢复到 v${confirmAll ?? ''}？`}
        text="整份恢复会用该版本的行程、美食与机位替换当前本机内容，并同步为新的云端版本。"
        actions={
          <>
            <Button variant="outline" disabled={!!busy} onClick={() => setConfirmAll(null)}>
              取消
            </Button>
            <Button
              disabled={!!busy}
              onClick={() => confirmAll !== null && void doRestore(confirmAll, 'all')}
            >
              {busy ? '恢复中…' : '确认恢复'}
            </Button>
          </>
        }
      />
    </>
  );
}
