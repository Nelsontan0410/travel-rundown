import { Fragment, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import s from './Layout.module.css';
import { Icon, TabIconFilled, type IconKey } from './Icon';
import { BrandFull, BrandLockup } from './Brand';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { useCurrentTripId } from '../hooks/data';
import { useUI } from '../store/ui';
import { useOverlay } from '../hooks/layout';
import { unreadOf, useCloud } from '../store/cloud';

/** 手机底栏只有 trips / itinerary / docs / notify；电脑侧栏还有这趟旅程的各个页面 */
export type TabKey = 'trips' | 'itinerary' | 'docs' | 'notify' | 'story' | 'highlights' | 'ledger' | 'outfits' | 'food' | 'photos' | 'settings';

interface ScreenProps {
  header?: ReactNode;
  sidebarHeader?: ReactNode;
  /** 2026-10-19：false = 侧栏内容只在电脑上显示（手机上页面自己另外安排） */
  sidebarMobile?: boolean;
  /** 电脑上内容区不限制在 960px（旅行亮点总览用） */
  wideContent?: boolean;
  tab?: TabKey;
  bottom?: ReactNode; // ActionBar 或底部按钮区
  bottomStyle?: 'action' | 'plain';
  full?: boolean;
  children: ReactNode;
}

/** 页面骨架：页头 + 内容 + 可选的底部操作栏 + 同一套响应式导航 */
export function Screen({ header, sidebarHeader, sidebarMobile = true, tab, bottom, bottomStyle = 'action', full, wideContent, children }: ScreenProps) {
  const pad = tab ? (bottom ? s.withTabBottom : s.withTab) : bottom ? s.withBottom : '';
  return (
    <div className={`${s.screen} ${tab ? s.withSidebar : ''}`}>
      <div className={`${s.contentColumn} ${wideContent ? s.contentWide : ''}`}>
      {header}
      {sidebarHeader && sidebarMobile && <div className={s.mobileSidebarHeader}>{sidebarHeader}</div>}
      <main className={`${s.main} ${sidebarHeader ? s.mainWithSidebarHeader : ''} ${full ? s.full : ''} ${pad}`}>{children}</main>
      {bottom && (
        <div
          className={`${s.fixedCol} ${s.shellBottom} ${tab ? s.bottomWithTab : ''} ${bottomStyle === 'action' ? s.actionBar : s.plainBottom}`}
        >
          {bottom}
        </div>
      )}
      </div>
      {tab && <TabBar active={tab} header={sidebarHeader} />}
    </div>
  );
}

/** AppHeader · 根页面型（01、04） */
export function RootHeader({ title, icon, iconLabel, onIcon }: { title: string; icon: IconKey; iconLabel: string; onIcon: () => void }) {
  return (
    <header className={s.header}>
      <div className={s.headerRow}>
        <span className={s.brand}><BrandLockup height={32} /></span>
        <h1 className={s.headerTitle}>{title}</h1>
        <button type="button" className={s.hit} aria-label={iconLabel} onClick={onIcon}>
          <Icon name={icon} />
        </button>
      </div>
    </header>
  );
}

/** AppHeader · 返回型（02、05、06） */
export function BackHeader({
  title,
  right,
  onBack,
}: {
  title: string;
  right?: { icon: IconKey; label: string; onClick: () => void; primary?: boolean };
  onBack?: () => void;
}) {
  const nav = useNavigate();
  const back = () => {
    if (onBack) return onBack();
    if (window.history.state && window.history.state.idx > 0) nav(-1);
    else nav('/');
  };
  return (
    <header className={s.header} style={{ paddingLeft: 'var(--space-2)' }}>
      <div className={s.backRow}>
        <button type="button" className={s.hit} aria-label="返回" onClick={back}>
          <Icon name="ChevronLeft" />
        </button>
        <h1 className={s.navTitle}>{title}</h1>
        {right ? (
          <button type="button" className={`${s.hit} ${right.primary ? s.hitPrimary : ''}`} aria-label={right.label} onClick={right.onClick}>
            <Icon name={right.icon} />
          </button>
        ) : (
          <span />
        )}
      </div>
    </header>
  );
}

/** AppHeader · 大标题型（03） */
export function BigHeader({ title, sub, action }: { title: string; sub?: string; action?: { label: string; onClick: () => void } }) {
  return (
    <header className={s.header}>
      <div className={s.bigRow}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 className={s.bigTitle}>{title}</h1>
          {sub && <p className={s.bigSub}>{sub}</p>}
        </div>
        {action && (
          <button type="button" className={s.textBtn} onClick={action.onClick}>
            <Icon name="Plus" size="sm" />
            {action.label}
          </button>
        )}
      </div>
    </header>
  );
}

type MainKey = 'trips' | 'itinerary' | 'docs' | 'notify';
const TABS: { key: MainKey; label: string; to: string; icon: 'Home' | 'CalendarDays' | 'FileText' | 'Bell' }[] = [
  // 2026-10-19：底部用短标签「旅程 / 日程 / 资料」，页面标题用完整名称（我的旅程 / 每日行程 / 预订资料）
  { key: 'trips', label: '旅程', to: '/trips', icon: 'Home' },
  { key: 'itinerary', label: '日程', to: '/itinerary', icon: 'CalendarDays' },
  { key: 'docs', label: '资料', to: '/docs', icon: 'FileText' },
  { key: 'notify', label: '通知', to: '/notifications', icon: 'Bell' },
];
/** 电脑侧栏里不在底栏上的页面，手机上高亮它们所属的底栏项 */
const MOBILE_OF: Record<TabKey, MainKey> = {
  trips: 'trips', itinerary: 'itinerary', docs: 'docs', notify: 'notify',
  story: 'itinerary', highlights: 'itinerary', ledger: 'itinerary', outfits: 'itinerary', food: 'trips', photos: 'itinerary', settings: 'trips',
};

/** 2026-10-20：电脑侧栏的完整导航（和旅程页同一个侧栏、同一种样式），标题写清楚每页是做什么的 */
// 2026-11-15 侧栏重新分三块：① 这趟旅程（封面 / 亮点 / 每日行程 / 预订凭证）② 旅途助手（美食专区 / 拍照机位 / 旅行账本 / 穿搭打包）
// ③ 最下面（通知 / 旅程设置 / 账号）。「我的旅程」放在最上面。
type Group = 'all' | 'trip' | 'tools' | 'end';
function deskItems(tripId: string | null | undefined): { key: TabKey; label: string; to: string; icon: IconKey; group: Group }[] {
  const t = tripId ? (path: string) => `/trip/${tripId}/${path}` : null;
  return [
    { key: 'trips', label: '我的旅程', to: '/trips', icon: 'Home', group: 'all' },
    ...(t
      ? ([
          { key: 'story', label: '旅程封面', to: t('story'), icon: 'Image', group: 'trip' },
          { key: 'highlights', label: '旅行亮点', to: t('highlights'), icon: 'Mountain', group: 'trip' },
          { key: 'itinerary', label: '每日行程', to: `/itinerary/${tripId}`, icon: 'CalendarDays', group: 'trip' },
          { key: 'docs', label: '预订凭证', to: '/docs', icon: 'FileText', group: 'trip' },
        ] as const)
      : ([
          { key: 'itinerary', label: '每日行程', to: '/itinerary', icon: 'CalendarDays', group: 'trip' },
          { key: 'docs', label: '预订凭证', to: '/docs', icon: 'FileText', group: 'trip' },
        ] as const)),
    // 2026-10-23 美食专区全站共用，不属于某一趟旅程
    { key: 'food', label: '美食专区', to: '/food', icon: 'Utensils', group: 'tools' },
    { key: 'photos', label: '拍照机位', to: '/photos', icon: 'Camera', group: 'tools' },
    ...(t
      ? ([
          { key: 'ledger', label: '旅行账本', to: t('ledger'), icon: 'Wallet', group: 'tools' },
          { key: 'outfits', label: '穿搭打包', to: t('outfits'), icon: 'StickyNote', group: 'tools' },
        ] as const)
      : []),
    { key: 'notify', label: '通知', to: '/notifications', icon: 'Bell', group: 'end' },
    ...(t ? ([{ key: 'settings', label: '旅程设置', to: t('settings'), icon: 'Settings', group: 'end' }] as const) : []),
  ];
}

export function TabBar({ active, header }: { active: TabKey; header?: ReactNode }) {
  // 2026-10-19：这台手机用过同步才显示「通知」，红点 = 别人做的、还没看过的
  const synced = useCloud((st) => !!st.session);
  const unread = useCloud((st) => unreadOf(st).length);
  const tripId = useCurrentTripId();
  const tripTitle = useLiveQuery(async () => (tripId ? (await db.trips.get(tripId))?.title ?? '' : ''), [tripId]);
  const mobileActive = MOBILE_OF[active];
  const tabs = TABS.filter((t) => t.key !== 'notify' || synced || mobileActive === 'notify');
  const desk = deskItems(tripId).filter((t) => t.key !== 'notify' || synced || active === 'notify');
  const badgeOf = (key: TabKey) => (key === 'notify' && unread > 0 ? unread : 0);
  return (
    <nav className={`${s.fixedCol} ${s.tabbar}`} aria-label="主导航" style={{ gridTemplateColumns: `repeat(${tabs.length}, 1fr)` }}>
      <span className={s.navLogo}><BrandFull height={72} /></span>
      {/* 手机：底栏 */}
      {tabs.map((t) => {
        const on = t.key === mobileActive;
        const badge = badgeOf(t.key);
        return (
          <Link
            key={t.key}
            to={t.to}
            replace
            className={`${s.tab} ${s.mobileOnly} ${on ? s.tabOn : ''}`}
            aria-current={on ? 'page' : undefined}
            aria-label={badge ? `${t.label}（${badge} 条未读）` : undefined}
          >
            <span className={s.tabIcon}>
              {on ? <TabIconFilled name={t.icon} /> : <Icon name={t.icon} />}
              {badge > 0 && <span className={s.badge}>{badge > 99 ? '99+' : badge}</span>}
            </span>
            {t.label}
          </Link>
        );
      })}
      {/* 电脑：侧栏完整导航 */}
      {desk.map((t, i) => {
        const on = t.key === active;
        const badge = badgeOf(t.key);
        const groupStart = t.group !== desk[i - 1]?.group;
        return (
          <Fragment key={`d-${t.key}`}>
            {groupStart && t.group === 'trip' && tripTitle && <p className={`${s.navGroup} ${s.deskOnly}`}>{tripTitle}</p>}
            {groupStart && t.group === 'tools' && <p className={`${s.navGroup} ${s.deskOnly}`}>旅途助手</p>}
            {groupStart && t.group === 'end' && <span className={`${s.navGap} ${s.deskOnly}`} aria-hidden />}
            <Link
              to={t.to}
              className={`${s.tab} ${s.deskOnly} ${on ? s.tabOn : ''}`}
              aria-current={on ? 'page' : undefined}
              aria-label={badge ? `${t.label}（${badge} 条未读）` : undefined}
            >
              <span className={s.tabIcon}>
                <Icon name={t.icon} />
                {badge > 0 && <span className={s.badge}>{badge > 99 ? '99+' : badge}</span>}
              </span>
              {t.label}
            </Link>
          </Fragment>
        );
      })}
      {/* 账号：登录状态 / 找回旅程 / 退出登录（最下面，和通知、旅程设置排在一起） */}
      <button type="button" className={`${s.tab} ${s.deskOnly} ${s.tabBtn}`} aria-label="账号" onClick={() => useUI.getState().setAccountOpen(true)}>
        <span className={s.tabIcon}>
          <Icon name="UserRound" />
        </span>
        账号
      </button>
      {/* 页面自己的侧栏内容（例如每日行程的「今日行程 / 出发准备」）放在导航下面 */}
      {header && <div className={s.sidebarHeader}>{header}</div>}
    </nav>
  );
}

export function Toast() {
  const t = useUI((st) => st.toast);
  if (!t) return null;
  return (
    <div key={t.id} className={t.action ? `${s.toast} ${s.toastRaised}` : s.toast} role="status">
      {t.text}
      {t.action && (
        <button type="button" className={s.toastAction} onClick={t.action.onClick}>
          {t.action.label}
        </button>
      )}
    </div>
  );
}

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  const { panelRef, backdropRef, titleId, dismiss } = useOverlay(open, onClose);
  if (!open) return null;
  return createPortal(
    <>
      <div ref={backdropRef} className={s.scrim} onClick={dismiss} />
      <div ref={panelRef} className={`${s.fixedCol} ${s.sheet}`} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} tabIndex={-1}>
        <div className={s.handle} />
        {title && <h2 id={titleId} className={s.sheetTitle}>{title}</h2>}
        {children}
      </div>
    </>,
    document.body,
  );
}

export function Dialog({
  open,
  onClose,
  title,
  text,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  text?: string;
  actions: ReactNode;
}) {
  const { panelRef, backdropRef, titleId, dismiss } = useOverlay(open, onClose);
  if (!open) return null;
  return createPortal(
    <div ref={backdropRef} className={s.dialogWrap} onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }}>
      <div ref={panelRef} className={s.dialog} role="alertdialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className={s.handle} />
        <h2 id={titleId} className={s.dialogTitle}>{title}</h2>
        {text && <p className={s.dialogText}>{text}</p>}
        <div className={s.dialogBtns}>{actions}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Menu({ open, onClose, items }: { open: boolean; onClose: () => void; items: { label: string; onClick: () => void }[] }) {
  const { panelRef, backdropRef, dismiss } = useOverlay(open, onClose);
  if (!open) return null;
  return createPortal(
    <>
      <div ref={backdropRef} className={s.menuScrim} onClick={dismiss} />
      <div className={`${s.fixedCol} ${s.menuPosition}`}>
      <div ref={panelRef} className={s.menu} role="menu" tabIndex={-1}>
        <div className={s.handle} />
        {items.map((it) => (
          <button
            key={it.label}
            type="button"
            role="menuitem"
            className={s.menuItem}
            onClick={() => {
              onClose();
              it.onClick();
            }}
          >
            {it.label}
          </button>
        ))}
      </div>
      </div>
    </>,
    document.body,
  );
}
