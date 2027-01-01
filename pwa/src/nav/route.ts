// 画面とハッシュ URL の対応（docs/DESIGN.md「画面と履歴」）。純関数だけを置く（履歴の操作は router.ts）。
// - URL に書くのは画面・対象の ID・期間などの条件だけ。摘要の検索文字列・相手の名前・下書きは書かない（intent として history.state にだけ置く）。
// - 知らないハッシュは null（呼ぶ側がホームへ置き換える）。
import type { Direction, Period, ReceiptStatus, Tag, TxnFilter } from '../money/model.ts';

export type MoneyView = 'home' | 'monthly' | 'txns' | 'forecast' | 'schedule' | 'accounts' | 'tax' | 'tax_sim' | 'expenses' | 'mail' | 'analysis' | 'categories';
export type ReviewView = 'review' | 'attention' | 'queue' | 'sent';
export type View = MoneyView | ReviewView | 'capture' | 'more';
export type Intent = { filter?: Partial<TxnFilter>; account?: string; add?: Direction; month?: string; receipt?: 'waiting' };
export type Go = (view: View, intent?: Intent) => void;
export type Route = { view: View; id?: string; intent: Intent };
export type Tab = 'home' | 'txns' | 'capture' | 'review' | 'more';

export const PATHS: Record<View, string> = {
  home: '/home',
  txns: '/txns',
  capture: '/capture',
  review: '/review',
  attention: '/review/attention',
  queue: '/review/queue',
  sent: '/review/sent',
  more: '/more',
  monthly: '/more/monthly',
  analysis: '/more/analysis',
  expenses: '/more/expenses',
  forecast: '/more/forecast',
  schedule: '/more/schedule',
  accounts: '/more/accounts',
  mail: '/more/mail',
  tax: '/more/tax',
  tax_sim: '/more/tax-sim',
  categories: '/more/categories',
};
const VIEWS = new Map(Object.entries(PATHS).map(([v, p]) => [p, v as View]));

export const TITLES: Record<View, string> = {
  home: 'ホーム',
  txns: '明細',
  capture: '撮影',
  review: '要確認',
  attention: '要対応',
  queue: '送信待ち',
  sent: '送信済み',
  more: 'その他',
  monthly: '月次',
  analysis: '分析',
  expenses: '経費',
  forecast: '見通し',
  schedule: '予定',
  accounts: '口座',
  mail: 'メール',
  tax: '税・保険の見積もり',
  tax_sim: '税の試算',
  categories: 'カテゴリの管理',
};

export const REVIEW_VIEWS: readonly ReviewView[] = ['review', 'attention', 'queue', 'sent'];
export const isReview = (v: View): v is ReviewView => (REVIEW_VIEWS as readonly View[]).includes(v);
export const isMoney = (v: View): v is MoneyView => !isReview(v) && v !== 'capture' && v !== 'more';

export function tabOf(v: View): Tab {
  if (v === 'home' || v === 'txns' || v === 'capture') return v;
  return isReview(v) ? 'review' : 'more';
}

// 直リンクで開いた画面の「戻る」の行き先。
export function parentOf(r: Route): Route {
  if (r.id !== undefined) return { view: r.view, intent: r.intent };
  const tab = tabOf(r.view);
  return { view: tab === r.view ? 'home' : tab, intent: {} };
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TAGS: readonly string[] = ['business', 'private', 'unset'];
const PERIOD_QUERY: readonly string[] = ['last', 'three', 'all', 'year'];
const RECEIPTS: readonly string[] = ['matched', 'pending_review', 'candidate', 'waiting'];
const oneOf = <T extends string>(xs: readonly string[], v: string | null): T | undefined => (v !== null && xs.includes(v) ? (v as T) : undefined);

function filterParams(f: Partial<TxnFilter>, p: URLSearchParams): void {
  if (f.period === 'month' && f.month) p.set('month', f.month);
  else if (f.period === 'range' && f.range) {
    p.set('from', f.range.from);
    p.set('to', f.range.to);
  } else if (f.period && f.period !== 'this') p.set('period', f.period);
  if (f.tag === 'unset') p.set('filter', 'unset');
  else if (f.tag) p.set('tag', f.tag);
  if (f.accountId) p.set('account', f.accountId);
  if (f.category) p.set('category', f.category);
  if (f.side) p.set('side', f.side);
  if (f.excluded) p.set('excluded', f.excluded);
  if (f.receipt) p.set('receipt', f.receipt);
}

function parseFilter(p: URLSearchParams): Partial<TxnFilter> {
  const f: Partial<TxnFilter> = {};
  const month = p.get('month');
  const from = p.get('from');
  const to = p.get('to');
  if (month && MONTH.test(month)) Object.assign(f, { period: 'month', month });
  else if (from && to && DATE.test(from) && DATE.test(to)) Object.assign(f, { period: 'range', range: { from, to }, rangeLabel: `${from}〜${to}` });
  else {
    const period = oneOf<Period>(PERIOD_QUERY, p.get('period'));
    if (period) f.period = period;
  }
  const tag = p.get('filter') === 'unset' ? 'unset' : oneOf<Tag>(TAGS, p.get('tag'));
  if (tag) f.tag = tag;
  const account = p.get('account');
  if (account) f.accountId = account;
  const category = p.get('category');
  if (category) f.category = category;
  const side = oneOf<NonNullable<TxnFilter['side']>>(['income', 'expense'], p.get('side'));
  if (side) f.side = side;
  const excluded = oneOf<'0' | '1'>(['0', '1'], p.get('excluded'));
  if (excluded) f.excluded = excluded;
  const receipt = oneOf<ReceiptStatus>(RECEIPTS, p.get('receipt'));
  if (receipt) f.receipt = receipt;
  return f;
}

export function formatRoute({ view, id, intent }: Route): string {
  const p = new URLSearchParams();
  if (view === 'txns') filterParams(intent.filter ?? {}, p);
  else {
    if (intent.month) p.set('month', intent.month);
    if (intent.account) p.set('account', intent.account);
    if (intent.receipt) p.set('receipt', intent.receipt);
  }
  const q = p.toString();
  return `#${PATHS[view]}${id === undefined ? '' : `/${encodeURIComponent(id)}`}${q ? `?${q}` : ''}`;
}

export function parseRoute(hash: string): Route | null {
  const [path = '', query = ''] = hash.replace(/^#/, '').split(/\?(.*)/s);
  const clean = path.replace(/\/+$/, '');
  const p = new URLSearchParams(query);
  let view = VIEWS.get(clean);
  let id: string | undefined;
  if (view === undefined) {
    // 詳細を持つのは 明細（#/txns/<id>）と 確認（#/review/<id>）だけ
    const m = /^\/(txns|review)\/([^/]+)$/.exec(clean);
    if (!m) return null;
    try {
      id = decodeURIComponent(m[2]!);
    } catch {
      return null;
    }
    view = m[1] as 'txns' | 'review';
  }
  if (view === 'txns') {
    const filter = parseFilter(p);
    return { view, id, intent: Object.keys(filter).length ? { filter } : {} };
  }
  const intent: Intent = {};
  const month = p.get('month');
  if (month && MONTH.test(month) && (view === 'monthly' || view === 'analysis' || view === 'forecast')) intent.month = month;
  const account = p.get('account');
  if (account && view === 'accounts') intent.account = account;
  if (p.get('receipt') === 'waiting' && view === 'expenses') intent.receipt = 'waiting';
  return { view, id, intent };
}
