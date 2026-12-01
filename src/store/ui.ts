import { create } from 'zustand';
import type { ImportFormat, ParseResult } from '../importer/parseMd';

interface ImportDraft {
  /** 原始输入（MD / JSON / CSV / 文字），确认导入后存进 Trip.sourceMd */
  md: string;
  result: ParseResult;
  targetTripId?: string;
  from: 'file' | 'paste';
  /** 修订 2026-10：识别出的格式、交给解析器的标准文本（预览「查看原文」用）、文件名 */
  format?: ImportFormat;
  normalized?: string;
  fileName?: string;
}

interface ToastAction {
  label: string;
  onClick: () => void;
}

interface UIState {
  toast: { id: number; text: string; action?: ToastAction } | null;
  /** 带按钮（如「撤销」）的提示停留 5 秒 */
  showToast: (text: string, action?: ToastAction) => void;
  draft: ImportDraft | null;
  setDraft: (d: ImportDraft | null) => void;
  pasteText: string;
  setPasteText: (t: string) => void;
  /** 2026-11-15：侧栏「账号」打开的账号弹窗（登录状态 / 找回旅程 / 退出登录） */
  accountOpen: boolean;
  setAccountOpen: (open: boolean) => void;
  restoreAsk: boolean; // 恢复备份前的确认
  updateSW: (() => void) | null; // 有新版本时的刷新函数
  selectedDay: Record<string, string>; // tripId → dayId
  selectDay: (tripId: string, dayId: string) => void;
}

let timer: ReturnType<typeof setTimeout> | undefined;

const DRAFT_KEY = 'trip-paste-draft';
function readDraft(): string {
  try {
    return localStorage.getItem(DRAFT_KEY) ?? '';
  } catch {
    return '';
  }
}
function writeDraft(t: string) {
  try {
    if (t) localStorage.setItem(DRAFT_KEY, t);
    else localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* 存不了就只留在内存里 */
  }
}

export const useUI = create<UIState>((set) => ({
  toast: null,
  showToast: (text, action) => {
    clearTimeout(timer);
    set({ toast: { id: Date.now(), text, action } });
    timer = setTimeout(() => set({ toast: null }), action ? 5000 : 2000);
  },
  draft: null,
  setDraft: (draft) => set({ draft }),
  accountOpen: false,
  setAccountOpen: (accountOpen) => set({ accountOpen }),
  // 2026-10-19：粘贴的草稿存在这台设备上，返回、切换步骤、刷新都不会丢；导入成功后清掉
  pasteText: readDraft(),
  setPasteText: (pasteText) => {
    writeDraft(pasteText);
    set({ pasteText });
  },
  restoreAsk: false,
  updateSW: null,
  selectedDay: {},
  selectDay: (tripId, dayId) => set((s) => ({ selectedDay: { ...s.selectedDay, [tripId]: dayId } })),
}));

export const toast = (text: string, action?: ToastAction) => useUI.getState().showToast(text, action);
