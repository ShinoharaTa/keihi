// ハッシュ URL とブラウザの履歴（docs/DESIGN.md「画面と履歴」）。
// - タブ・絞り込み・詳細を開くのは push、連続処理の次の行は replace。端末の「戻る」は popstate で履歴を足さずに復元する。
// - history.state に通し番号（idx）・キー・intent を置く。再読み込みしても同じ画面と条件に戻る。idx が 0 なら前の画面は無い（直リンク）。
// - スクロール位置は履歴ごとに覚え（history.state にも。再読み込みの後も戻せる）、戻ったときに entry.y で返す。
import { formatRoute, parentOf, parseRoute, type Intent, type Route, type View } from './route.ts';

// fromLink は、ほかの画面の行から開いたとき（タブで来たのではない）。
type State = { keihi: 1; idx: number; key: number; intent: Intent; fromLink?: boolean; y?: number };
export type Entry = Route & { idx: number; key: number; y: number; fromLink: boolean };
export type Router = {
  current: () => Entry;
  subscribe: (fn: (e: Entry) => void) => () => void;
  // タブ（前の画面とのつながりを持たない）
  tab: (view: View) => void;
  go: (view: View, intent?: Intent, id?: string) => void;
  replace: (view: View, intent?: Intent, id?: string) => void;
  // 前の画面へ。アプリ内の前の画面が無ければ親の画面に置き換える。
  back: () => void;
  // 今の画面の条件だけを書き直す（描き直さない。再読み込みと「戻る」で同じ月などに戻すため）。
  remember: (intent: Intent) => void;
  // 今の画面・履歴を覚え、まだそこにいるかを返す関数を作る。遅れて届いた応答で、離れた後に画面を移さないため。
  hold: () => () => boolean;
  stop: () => void;
};
type WinEvent = 'popstate' | 'hashchange' | 'pagehide' | 'visibilitychange' | 'scroll';
// テストで差し替えられるよう、window のうち使う所だけを型にする。
export type Win = {
  location: { hash: string };
  history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'back'> & { scrollRestoration?: ScrollRestoration };
  scrollY: number;
  addEventListener: (type: WinEvent, fn: () => void) => void;
  removeEventListener: (type: WinEvent, fn: () => void) => void;
};

const isState = (s: unknown): s is State => typeof s === 'object' && s !== null && (s as State).keihi === 1;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const SCROLL_SAVE_MS = 150;

export function createRouter(win: Win, start?: Route): Router {
  const listeners = new Set<(e: Entry) => void>();
  const scrolls = new Map<number, number>();
  let keys = isState(win.history.state) ? win.history.state.key : 0;
  if ('scrollRestoration' in win.history) win.history.scrollRestoration = 'manual';

  // path を / に固定する（?share= などのクエリを残さない）。
  const url = (r: Route) => `/${formatRoute(r)}`;
  const write = (how: 'pushState' | 'replaceState', r: Route, idx: number, key: number, fromLink: boolean, y?: number) => {
    const state: State = { keihi: 1, idx, key, intent: r.intent, ...(fromLink ? { fromLink } : {}), ...(y ? { y } : {}) };
    win.history[how](state, '', url(r));
  };

  // 今の URL と history.state から画面を読む。手で直した URL・初めて開いた URL には state を付ける。
  const read = (prevIdx: number): Entry => {
    const st = win.history.state as unknown;
    const r = parseRoute(win.location.hash);
    if (r && isState(st)) return { ...r, intent: st.intent, idx: st.idx, key: st.key, y: scrolls.get(st.key) ?? st.y ?? 0, fromLink: st.fromLink === true };
    const route = r ?? { view: 'home' as const, intent: {} };
    const e = { ...route, idx: prevIdx + 1, key: ++keys, y: 0, fromLink: false };
    write('replaceState', route, e.idx, e.key, false);
    return e;
  };

  let moves = 0; // 移動の回数（hold 用）
  let cur: Entry;
  if (start) {
    cur = { ...start, idx: 0, key: ++keys, y: 0, fromLink: false };
    write('replaceState', start, 0, cur.key, false);
  } else cur = read(-1);

  const emit = (e: Entry) => {
    cur = e;
    moves++;
    for (const fn of listeners) fn(e);
  };
  // 明細の詳細（シート）は一覧の上に重なるので、開いても一覧の位置を動かさない。
  const keepY = (r: Route) => r.view === 'txns' && cur.view === 'txns' && same(r.intent, cur.intent);
  const move = (how: 'pushState' | 'replaceState', r: Route, fromLink: boolean) => {
    const y = keepY(r) ? win.scrollY : 0;
    scrolls.set(cur.key, win.scrollY);
    if (how === 'pushState') write('replaceState', cur, cur.idx, cur.key, cur.fromLink, win.scrollY);
    const e: Entry = { ...r, idx: how === 'pushState' ? cur.idx + 1 : cur.idx, key: ++keys, y, fromLink };
    write(how, r, e.idx, e.key, fromLink, y);
    emit(e);
  };
  const open = (r: Route, fromLink: boolean) => {
    // 同じ画面・同じ条件をもう一度開くのは読み直し（履歴を足さない）。
    const again = formatRoute(r) === formatRoute(cur) && same(r.intent, cur.intent);
    move(again ? 'replaceState' : 'pushState', r, again ? cur.fromLink : fromLink);
  };

  const onPop = () => {
    const st = win.history.state as unknown;
    // popstate の後に hashchange も来る。もう反映した所なら何もしない。
    if (isState(st) && st.key === cur.key) return;
    scrolls.set(cur.key, win.scrollY);
    emit(read(cur.idx));
  };
  // 今の位置を残す。ページを離れる途中の replaceState は捨てられることがある（Chromium の再読み込み）ので、スクロールが止まるたびにも書く。
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onScroll = () => {
    clearTimeout(timer);
    timer = setTimeout(onHide, SCROLL_SAVE_MS);
  };
  const onHide = () => {
    const st = win.history.state as unknown;
    if (isState(st) && st.key === cur.key) write('replaceState', cur, cur.idx, cur.key, cur.fromLink, win.scrollY);
  };
  win.addEventListener('scroll', onScroll);
  win.addEventListener('pagehide', onHide);
  win.addEventListener('visibilitychange', onHide);
  win.addEventListener('popstate', onPop);
  win.addEventListener('hashchange', onPop);

  return {
    current: () => cur,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    tab: (view) => open({ view, intent: {} }, false),
    go: (view, intent = {}, id) => open({ view, intent, id }, view === cur.view ? cur.fromLink : true),
    replace: (view, intent = {}, id) => move('replaceState', { view, intent, id }, cur.fromLink),
    back: () => {
      moves++; // popstate が届く前から離れたとみなす
      if (cur.idx > 0) win.history.back();
      else move('replaceState', parentOf(cur), false);
    },
    remember: (intent) => {
      if (same(intent, cur.intent)) return;
      cur = { ...cur, intent };
      write('replaceState', cur, cur.idx, cur.key, cur.fromLink, win.scrollY);
    },
    hold: () => {
      const at = moves;
      return () => moves === at;
    },
    stop: () => {
      clearTimeout(timer);
      win.removeEventListener('scroll', onScroll);
      win.removeEventListener('pagehide', onHide);
      win.removeEventListener('visibilitychange', onHide);
      win.removeEventListener('popstate', onPop);
      win.removeEventListener('hashchange', onPop);
    },
  };
}

// 戻った画面の中身は後から読み込まれて伸びるので、届く高さになるまで待ってから位置を戻す（最長 2 秒。利用者が触ったらやめる）。
const RESTORE_MS = 2000;
export function restoreScroll(y: number): () => void {
  window.scrollTo(0, y);
  if (y === 0) return () => {};
  const until = performance.now() + RESTORE_MS;
  const types = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const t of types) window.removeEventListener(t, stop);
  };
  const tick = () => {
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) > 1 && performance.now() < until) frame = requestAnimationFrame(tick);
    else stop();
  };
  for (const t of types) window.addEventListener(t, stop, { passive: true });
  frame = requestAnimationFrame(tick);
  return stop;
}
