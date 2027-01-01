// 通知の置き場（docs/DESIGN.md「通知と下書き」）。警告は解消まで残し、トーストは最新の 1 件を 10 秒間出す。
// 表示は Notices.tsx（各画面の見出しの直下）。画面を移っても消えないよう、ここ（モジュール）で持つ。
export type NoticeAction = { label: string; onClick: () => void };
export type Warning = { id: string; text: string; action?: NoticeAction };
export type Toast = { text: string; action?: NoticeAction; tag?: string };
export type NoticeState = { warnings: readonly Warning[]; toast: Toast | null };

export const TOAST_MS = 10_000;

let state: NoticeState = { warnings: [], toast: null };
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<(s: NoticeState) => void>();

const set = (next: Partial<NoticeState>) => {
  state = { ...state, ...next };
  for (const fn of listeners) fn(state);
};

export const noticeState = (): NoticeState => state;
export function subscribeNotices(fn: (s: NoticeState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 並びが優先順（先頭だけを帯に出し、残りは「ほかn件」で開く）。出どころごとに差し替える: status（再認証・バックアップ）→ money（引落元の未設定）。
const SOURCES = ['status', 'money'] as const;
type Source = (typeof SOURCES)[number];
const bySource = new Map<Source, readonly Warning[]>();
export function setWarnings(warnings: readonly Warning[], source: Source = 'status'): void {
  bySource.set(source, warnings);
  set({ warnings: SOURCES.flatMap((s) => bySource.get(s) ?? []) });
}

// tag を付けたトーストは dismissToast(tag) で消せる（下書きを保存できたあとに「編集に戻る」を残さないため）。
export function showToast(text: string, action?: NoticeAction, tag?: string): void {
  clearTimeout(timer);
  timer = setTimeout(() => set({ toast: null }), TOAST_MS);
  set({ toast: { text, action, tag } });
}
export function dismissToast(tag?: string): void {
  if (tag !== undefined && state.toast?.tag !== tag) return;
  clearTimeout(timer);
  set({ toast: null });
}

export const splitWarnings = (ws: readonly Warning[]): { first: Warning | null; rest: readonly Warning[] } => ({ first: ws[0] ?? null, rest: ws.slice(1) });
