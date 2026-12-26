// 2026-10-26 账号：Google 登录 / 邮箱注册登录 / 从云端找回旅程 / 退出。
// 主用户必须用账号：换手机、清缓存后重新登录就能找回旅程。同伴可以先匿名加入，之后在这里绑定账号（不会丢已加入的旅程）。
import { useState } from 'react';
import p from './Page.module.css';
import { Sheet } from '../components/Layout';
import { Button, InfoBanner } from '../components/Basics';
import { Field, TextInput } from '../components/Form';
import { useCloud } from '../store/cloud';
import { toast } from '../store/ui';
import { cloudErrorText } from '../cloud/backend';
import { hasAccount, signInWithEmail, signInWithGoogle, signOutAccount, signUpWithEmail, syncAccountNow } from '../cloud/session';

/** 登录 / 注册 / 找回 / 退出的表单（弹窗和登录页共用） */
export function AccountForm({ onClose, gate = false }: { onClose: () => void; gate?: boolean }) {
  const session = useCloud((s) => s.session);
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const signedIn = hasAccount(session);
  const anonymous = !!session && !!session.anonymous;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg('');
    try {
      await fn();
    } catch (e) {
      setMsg(cloudErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const google = () =>
    run(async () => {
      setMsg('正在跳转到 Google…');
      await signInWithGoogle();
    });

  const submit = () =>
    run(async () => {
      if (!email.trim()) throw new Error('请填邮箱');
      if (pw.length < 6) throw new Error('密码太短：至少 6 位');
      if (mode === 'up') {
        const r = await signUpWithEmail(email, pw);
        if (r.needsConfirm) {
          setMsg(`确认邮件已发到 ${email.trim()}。点邮件里的链接确认后，回到这里用邮箱和密码登录。`);
          setMode('in');
          setPw('');
          return;
        }
        toast('已注册并登录');
      } else {
        await signInWithEmail(email, pw);
        toast('已登录');
      }
      onClose();
    });

  const syncNow = () =>
    run(async () => {
      const r = await syncAccountNow();
      const parts: string[] = [];
      if (r.restored.length) parts.push(`已找回 ${r.restored.join('、')}`);
      if (r.updated.length) parts.push(`已拉取更新 ${r.updated.join('、')}`);
      if (r.pushed.length) parts.push(`已上传同步 ${r.pushed.join('、')}`);
      if (parts.length) toast(parts.join('；'));
      else if (r.failed.length) throw new Error(`「${r.failed.join('、')}」同步失败，请检查网络后再试`);
      else toast('已是最新，所有设备内容已同步');
    });

  const out = () =>
    run(async () => {
      await signOutAccount();
      toast('已退出登录，本机的旅程还在');
      onClose();
    });

  return (
    <>
      {signedIn ? (
        <>
          <p className={p.lockNote}>已登录：{session?.email || '账号'}</p>
          <InfoBanner variant="info">
            已开启同账号多设备自动同步：你在手机和电脑上修改行程、照片、机位、参考链接、完成勾选、记账、穿搭与主题，都会自动双向同步（标记「仅本机」的私人凭证不上云）。
          </InfoBanner>
          <div className={p.sheetActions}>
            <Button block disabled={busy} onClick={() => void syncNow()}>
              {busy ? '同步中…' : '立即同步云端'}
            </Button>
            <Button block variant="outline" disabled={busy} onClick={() => void out()}>
              退出登录
            </Button>
          </div>
        </>
      ) : (
        <>
          {anonymous ? (
            <InfoBanner variant="warning">这台手机现在是临时身份，清除网站资料后就找不回已加入或已发布的旅程。绑定 Google 或邮箱后就不怕了，已有的旅程不受影响。</InfoBanner>
          ) : (
            <InfoBanner variant="info">{gate ? '登录后才能看到你的旅程。旅程存在云端，换手机或清缓存后重新登录就能找回。' : '登录后，开启同步的旅程存在云端；换手机或清缓存后重新登录就能找回。'}</InfoBanner>
          )}
          <div className={p.sheetActions}>
            <Button block disabled={busy} onClick={() => void google()}>
              用 Google 登录
            </Button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field label="邮箱">
              <TextInput type="email" value={email} autoComplete="email" inputMode="email" autoCapitalize="none" placeholder="name@example.com" aria-label="邮箱" onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="密码" hint="至少 6 位">
              <TextInput type="password" value={pw} autoComplete={mode === 'up' ? 'new-password' : 'current-password'} aria-label="密码" onChange={(e) => setPw(e.target.value)} />
            </Field>
            <div className={p.sheetActions}>
              <Button block type="submit" variant="outline" disabled={busy}>
                {mode === 'up' ? '邮箱注册' : '邮箱登录'}
              </Button>
              <Button type="button" variant="link" onClick={() => setMode(mode === 'up' ? 'in' : 'up')}>
                {mode === 'up' ? '已有账号？去登录' : '没有账号？邮箱注册'}
              </Button>
            </div>
          </form>
        </>
      )}
      {msg && (
        <p className={p.pasteError} role="alert">
          {msg}
        </p>
      )}
    </>
  );
}

export function AccountSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="账号">
      <AccountForm onClose={onClose} />
    </Sheet>
  );
}
