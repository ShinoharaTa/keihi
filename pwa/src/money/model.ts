// 「お金」タブの型と純関数（docs/mvp-plan-v3.md T111・T304）。API の形は src/web/routes/{bank,tags,cashflow}.ts・src/bank/summary.ts・
// src/cashflow/forecast.ts に合わせる。描画（*.tsx）から使い、テスト（test/unit/money-pwa.test.ts）からも直接読む。
// 給与所得の計算はサーバーと同じ関数（rates.ts は import の無い定数と純関数だけ。money のチャンクに入る）。
import { salaryIncomeOf } from '../../../src/cashflow/tax/rates.ts';
import { needsSettlement } from './settlement.ts';

export type Tag = 'business' | 'private' | 'unset';
export type TransferKind = 'transfer' | 'card_settlement' | 'charge';
export type Amounts = { income: number; expense: number };
// 入金・出金それぞれの件数（月次集計）。
export type Counts = { income_count: number; expense_count: number };
// カテゴリの台帳（GET /api/categories?all=1。src/bank/categories.ts）。並びは sort_order → id（サーバーの順のまま）。
// color（0〜11 → style.css の k-*）・sort_order・builtin・archived は台帳（0014）から。古いサーバーには無い。
export type CategoryItem = { id: string; label: string; color?: number; sort_order?: number; builtin?: boolean; archived?: boolean };
export type Categories = { items: CategoryItem[]; uncategorized_label: string };
// 新しく付けられる（選択肢に出す）カテゴリ。アーカイブ済みを除く。ラベルの表示（categoryLabel）はアーカイブ済みも引く。
export const assignable = (cats: Categories | null): CategoryItem[] => (cats?.items ?? []).filter((c) => !c.archived);
// カテゴリの名前（POST・PATCH /api/categories の label）の上限と色の数。
export const CATEGORY_LABEL_MAX = 20;
export const CATEGORY_COLORS = 12;
// 名前の検査（前後の空白を落として 1〜20 字）。正しければ ''、だめなら文言。
export function categoryLabelError(label: string): string {
  const n = [...label.trim()].length;
  if (n === 0) return '名前を入れてください。';
  return n > CATEGORY_LABEL_MAX ? `名前は${CATEGORY_LABEL_MAX}字までです。` : '';
}

export type Txn = {
  id: string;
  account_id: string;
  account_name: string;
  txn_date: string;
  amount: number;
  side: 'income' | 'expense';
  description: string;
  balance: number | null;
  tag: Tag;
  category: string | null;
  tag_source: string;
  excluded: boolean;
  exclusion_reason?: 'breakdown';
  transfer_kind: TransferKind | null;
  // 照合（src/bank/match.ts。古いサーバーには無い）。receipt は経費の明細のときだけ。
  receipt?: ReceiptStatus | null;
  receipt_hint?: { document_id: string; status: string } | null;
  // 本文だけのメールの手がかり（receipt が candidate / waiting のときだけ。古いサーバーには無い）。
  mail_hint?: MailHint | null;
};
export type MailHint = { mail_message_id: string; account_id: string; received_on: string | null; from_domain: string | null; subject: string | null; order_ref: string | null };
export type TxnPage = { items: Txn[]; next_cursor: string | null };

export type MonthlySummary = {
  month: string;
  by_account: ({ account_id: string; name: string; include_in_cashflow: boolean; active: boolean; net: number } & Amounts)[];
  // 件数（income_count・expense_count）と by_tag_category は分析の画面のため（#74。古いサーバーには無い）。
  by_category: ({ category: string | null } & Amounts & Partial<Counts>)[];
  by_tag: ({ tag: Tag } & Amounts & Partial<Counts>)[];
  by_tag_category?: ({ tag: Tag; category: string | null } & Amounts & Counts)[];
  total: Amounts & { net: number } & Partial<Counts>;
  excluded: ({ kind: TransferKind | 'breakdown'; count: number } & Amounts)[];
};

export type AccountKind = 'bank' | 'card' | 'wallet' | 'paypay' | 'cash';
export type McpVisibility = 'full' | 'summary' | 'none';
export type Account = {
  id: string;
  name: string;
  kind: AccountKind;
  source: 'freee' | 'csv';
  default_tag: Tag;
  mcp_visibility: McpVisibility;
  breakdown?: boolean;
  include_in_cashflow: boolean;
  card_settlement_account_id: string | null;
  card_settlement_pattern: string | null;
  active: boolean;
  sync_status: {
    last_sync_at: string | null;
    last_ok_at: string | null;
    last_error: string | null;
    last_csv_at: string | null;
    backfill_done_until: string | null;
    // freee 側の自動連携の状態・最終同期成功日時・それを最後に確かめた時刻（古いサーバーには無い。無ければ null 扱い）。
    remote_sync_status?: string | null;
    remote_last_synced_at?: string | null;
    remote_checked_at?: string | null;
  } | null;
  latest_balance: { as_of_date: string; balance: number; source: string } | null;
};
export type BankStatus = {
  account_id: string;
  name: string;
  kind: AccountKind;
  source: string;
  active: boolean;
  last_sync_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_csv_at: string | null;
  backfill_done_until: string | null;
  // 古いサーバーには無い（無ければ null 扱い）。
  remote_sync_status?: string | null;
  remote_last_synced_at?: string | null;
  remote_checked_at?: string | null;
};

export type Direction = 'in' | 'out';
// savings（積立）は支出だけ（古いサーバーは invalid_category で断る）。
export type ScheduleCategory = 'tax' | 'insurance' | 'car' | 'savings' | 'other' | 'income';
// 金額の種類。variable は金額が毎回変わる支払い（額は概算）。古いサーバーには無い。
export type AmountKind = 'fixed' | 'variable';
// quarterly は API 側で追加中（古いサーバーは invalid_recurrence で断る）。
export type Recurrence = 'once' | 'monthly' | 'bimonthly' | 'quarterly' | 'yearly' | 'biennial';
export type ScheduledItem = {
  id: string;
  name: string;
  amount: number;
  direction: Direction;
  category: ScheduleCategory;
  account_id: string | null;
  recurrence: Recurrence;
  anchor_date: string;
  end_date: string | null;
  notify_days_before: number;
  origin: string;
  active: 0 | 1;
  // 税・保険の見積もり（origin = estimate）の key と、人が手直ししたか（古いサーバーには無い）。
  estimate_key?: string | null;
  pinned?: 0 | 1;
  amount_kind?: AmountKind;
};
export type Candidate = {
  id: string;
  account_id: string;
  description_norm: string;
  // 追加中の項目（古いサーバーには無い）: 正規化前の摘要と口座名。
  description?: string;
  account_name?: string;
  amount: number;
  interval: Exclude<Recurrence, 'once'>;
  occurrences_json: string;
  state: string;
  amount_kind?: AmountKind;
};

// 提案の表示名。正規化前の摘要（description）があればそれ、無ければ description_norm。大きな出費の名前も同じ規則。
export const candidateName = (c: { description?: string; description_norm: string }) => c.description || c.description_norm;

// 大きな出費（5 万円以上。GET /api/large_expenses、src/cashflow/large.ts）。同じ口座・摘要の明細を 1 行にまとめ、bank_txn_id・金額・日付は最新の明細。
export type LargeExpense = {
  bank_txn_id: string;
  account_id: string;
  account_name: string;
  txn_date: string;
  amount: number;
  description: string;
  description_norm: string;
  same_desc_count: number;
  total_amount: number;
  first_date: string;
  suggested: 'monthly' | 'yearly' | 'biennial';
};
export type LargeRecurrence = 'monthly' | 'yearly' | 'biennial' | 'once';
// 大きな出費から開くフォームで選べる周期。
export const LARGE_FORM_RECURRENCES: readonly Recurrence[] = ['once', 'monthly', 'yearly', 'biennial'];
// 一覧に最初から出す件数（残りは「もっと見る」）。
export const LARGE_SHOWN = 3;

// origin・estimate_key・pinned・amount_kind は追加中の項目（古いサーバーには無い）。
export type ForecastItem = { id: string; name: string; amount: number; direction: Direction; due: string; origin?: string; estimate_key?: string | null; pinned?: 0 | 1; amount_kind?: AmountKind };
export type ForecastMonth = {
  month: string;
  planned_in: number;
  planned_out: number;
  unplanned_in: number;
  unplanned_out: number;
  balance_end: number;
  reserve: number;
  margin: number;
  items: ForecastItem[];
};
export type ForecastWarning =
  | { kind: 'no_balance'; account_id: string }
  | { kind: 'stale_balance'; account_id: string; as_of_date: string }
  | { kind: 'short_history'; months_available: number }
  | { kind: 'tax_profile_missing' }
  | { kind: 'consumption_tax_mode_unset' }
  | { kind: 'special20_expired'; year: number }
  | { kind: 'simplified_class_missing' }
  | { kind: 'revenue_missing'; year: number };
export type Forecast = {
  as_of: string;
  opening_balance: number;
  reserve: number;
  unplanned_out_per_month: number;
  unplanned_in_per_month: number;
  months: ForecastMonth[];
  first_shortfall_month: string | null;
  warnings: ForecastWarning[];
  // 追加中の項目（古いサーバーには無い）。
  min_month?: { month: string; balance_end: number; margin: number } | null;
  cut_per_month_to_survive?: number | null;
};

// GET /api/bank/overview（src/bank/overview.ts。404 の古いサーバーでは overviewFallback で代わりを作る）。
export type ThisMonth = { month: string; income: number; expense: number; planned_out_remaining: number; unplanned_out_estimate: number; projected_end_balance: number };
export type Overview = {
  today: string;
  // 残高の無い口座（カードなど）は balance null で入り、total には入らない。
  balances: { total: number; by_account: { account_id: string; name: string; kind: string; balance: number | null; as_of_date: string | null }[] };
  reserve: number;
  available: number;
  // null はクライアントだけの印: 代わりの計算で件数を読めなかった（0 件とは区別する）。
  untagged_count: number | null;
  // クライアントだけの印: 代わりの計算で未設定が 100 件を超えた（「100+」と出す）。
  untagged_more?: boolean;
  // 領収書待ちの経費の明細の件数（今日の 12 か月前の月初〜今日。古いサーバーには無い）。
  receipt_waiting_count?: number;
  cards_without_settlement: { account_id: string; name: string }[];
  open_candidates: number;
  upcoming_due?: unknown;
  this_month: ThisMonth;
  sync: { last_ok_at: string | null; errors: unknown };
};
// GET /api/balance_history?months=12（追加中。古い順、最後が今月）。
// 今のサーバーは残高の無い口座を 0 で返す（null で返すようになっても読めるようにしておく）。
export type BalanceHistory = { months: { month: string; total: number | null; by_account: Record<string, number | null> }[] };
// 残高の推移の系列。全口座の残高が無い月（total が null、または 0 で口座ごとも全部 null か 0）は null。
// 最初に残高がある月より前は落とす（0 に落ちた線を描かない）。どの月にも無ければ空。
export function balanceSeries(months: BalanceHistory['months']): { month: string; total: number | null }[] {
  const out = months.map((m) => {
    const none = m.total === null || (m.total === 0 && Object.values(m.by_account).every((v) => v === null || v === 0));
    return { month: m.month, total: none ? null : m.total };
  });
  const first = out.findIndex((m) => m.total !== null);
  return first < 0 ? [] : out.slice(first);
}
// GET /api/scheduled_items/upcoming の項目（台帳の項目 + 期日）。
export type Upcoming = ScheduledItem & { due_date: string };

// 一覧の読み込みの状態。error は 0 件と区別する（「ありません」と言い切らない）。
export type LoadState = 'loading' | 'ok' | 'error';

// ---- 表示の文言 ----

export const TAG_LABELS: Record<Tag, string> = { business: '事業', private: '私用', unset: '未設定' };
export const TAG_ORDER: readonly Tag[] = ['business', 'private', 'unset'];
export const KIND_LABELS: Record<TransferKind, string> = { transfer: '振替', card_settlement: '引落', charge: 'チャージ' };
export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = { bank: '銀行', card: 'カード', wallet: '電子マネー', paypay: 'PayPay', cash: '現金' };
export const VISIBILITY_LABELS: Record<McpVisibility, string> = { full: '明細も', summary: '合計だけ', none: '見せない' };
export const VISIBILITY_ORDER: readonly McpVisibility[] = ['none', 'summary', 'full'];
export const SCHEDULE_CATEGORY_LABELS: Record<ScheduleCategory, string> = { tax: '税金', insurance: '保険', car: '車', savings: '積立', other: 'その他', income: '収入' };
export const SCHEDULE_CATEGORIES: readonly ScheduleCategory[] = ['tax', 'insurance', 'car', 'savings', 'other', 'income'];
export const RECURRENCE_LABELS: Record<Recurrence, string> = { once: '1回だけ', monthly: '毎月', bimonthly: '2か月ごと', quarterly: '3か月ごと', yearly: '毎年', biennial: '2年ごと' };
export const RECURRENCES: readonly Recurrence[] = ['once', 'monthly', 'bimonthly', 'quarterly', 'yearly', 'biennial'];
export const RECURRENCE_MONTHS: Record<Exclude<Recurrence, 'once'>, number> = { monthly: 1, bimonthly: 2, quarterly: 3, yearly: 12, biennial: 24 };
export const DEFAULT_NOTIFY_DAYS = 14;

// 3 桁区切りの円。負は「−」。
export function yen(n: number): string {
  const s = String(Math.abs(Math.trunc(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return n < 0 ? `−${s}` : s;
}
// 明細の金額。支出は「−」、収入は「+」。
export const signedYen = (side: Txn['side'], amount: number) => (side === 'expense' ? `−${yen(amount)}` : `+${yen(amount)}`);

export function categoryLabel(cats: Categories | null, id: string | null): string {
  if (id === null) return cats?.uncategorized_label ?? '未分類';
  return cats?.items.find((c) => c.id === id)?.label ?? id;
}

// API の {error} の文言。知らないコードはそのまま出す。
export const ERROR_TEXT: Record<string, string> = {
  invalid_q: '検索語が短すぎるか、法人格だけです。',
  invalid_range: '期間か金額の範囲が逆になっています。',
  invalid_cursor: '続きの位置が読めませんでした。読み直してください。',
  invalid_from: '期間の始まりが正しくありません。',
  invalid_to: '期間の終わりが正しくありません。',
  invalid_category: 'カテゴリが正しくありません。',
  category_archived: 'このカテゴリはアーカイブしてあります。戻してから使ってください。',
  duplicate_label: '同じ名前のカテゴリがあります。',
  invalid_label: `名前は1〜${CATEGORY_LABEL_MAX}字にしてください。`,
  invalid_color: '色が正しくありません。',
  too_many_categories: 'カテゴリが多すぎます（使っているものは40件まで）。使わないものをアーカイブしてください。',
  cannot_archive: '「その他」はアーカイブできません。',
  invalid_tag: 'タグが正しくありません。',
  invalid_name: '名称を入れてください（200文字まで）。',
  invalid_amount: '金額は1円以上の整数で入れてください。',
  invalid_anchor_date: '最初の支払日が正しくありません。',
  invalid_end_date: '終わりの日が正しくありません。',
  invalid_notify_days_before: '知らせる日数は0〜365で入れてください。',
  end_before_anchor: '終わりの日は最初の支払日より後にしてください。',
  invalid_category_for_direction: 'この分類は、選んだ収支（支出・収入）の予定には使えません。',
  invalid_recurrence: '周期が正しくありません（「3か月ごと」はサーバーの更新後に使えます）。',
  invalid_pattern: '摘要の文字が正しくありません。',
  card_breakdown: 'カードの口座は支払いの内訳にできません。',
  breakdown_in_cashflow: '見通しに含めるには、「ほかの支払いの内訳として扱う」をオフにしてください。',
  invalid_card_settlement_account_id: '引落元の口座が正しくありません。',
  invalid_card_settlement_pattern: '引落の摘要の文字は1〜200文字で入れてください。',
  unknown_account: '口座が見つかりません。',
  not_open: 'この提案はもう処理されています。',
  not_found: '見つかりませんでした。読み直してください。',
  anchor_date_required: '1回だけの予定は、今日より後の支払日を入れてください。',
  already_decided: 'この出費はもう処理されています。',
  invalid_kind: '種別が正しくありません。',
  not_csv_account: 'この口座は CSV では取り込めません（freee から同期する口座です）。',
  unknown_format: 'この CSV の形式は読めません（今は PayPay の CSV だけ）。',
  file_required: 'ファイルを選んでください。',
  too_large: 'ファイルが大きすぎます（5MB まで）。',
  already_imported: '同じファイルは取り込み済みです。',
  empty_file: 'CSV に明細の行がありません。',
  income_required: '売上を入れてください（保存した年の売上も所得もありません）。',
  invalid_year: '年が正しくありません。',
  invalid_revenue: '売上は0以上の整数で入れてください。',
  invalid_expenses: '経費は0以上の整数で入れてください。',
  invalid_taxable_purchases: '課税仕入は0以上の整数で入れてください。',
  invalid_ideco: 'iDeCo は0以上の整数で入れてください。',
  invalid_kyosai: '小規模企業共済は0以上の整数で入れてください。',
  already_linked: 'この領収書はもう紐付いています。',
  not_linked: 'この領収書は紐付いていません。読み直してください。',
  document_not_found: '領収書が見つかりませんでした。',
  document_not_matchable: 'この領収書は却下・重複・私用のため紐付けられません。',
  // 給与の 2 つはサーバーの応答に年が入らない。画面は taxYearBodies が年つきで先に止めるので、ここに来るのは画面を通さない保存だけ。
  invalid_salary_after_deduction: 'どれかの年で、給与所得控除後の金額が支払金額より大きくなっています。',
  salary_income_required: 'どれかの年で、源泉徴収税額・社会保険料等の金額だけが入っています。支払金額か給与所得控除後の金額も入れてください。',
  invalid_consumption_mode: '消費税の方式の値が正しくありません。',
  simplified_class_required: '簡易課税は事業区分（第1〜6種）を選んでください。',
  invalid_simplified_class: '事業区分は簡易課税のときだけ選べます。',
};

// 次にすること。何に失敗したかを先に書いてある所（ホームの取得の失敗）ではこれだけ添える。
export const retryText = (status: number): string => (status === 0 ? '通信環境を確認してもう一度試してください。' : '時間をおいてもう一度試してください。');

// 知らないコードや HTTP の番号は、そのまま見せない。
export function failText(status: number, body?: unknown): string {
  const err = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : null;
  const known = status !== 0 && typeof err === 'string' ? ERROR_TEXT[err] : undefined;
  return known ?? `${status === 0 ? '通信できませんでした。' : '処理できませんでした。'}${retryText(status)}`;
}

// ---- CSV の取り込み（POST /api/accounts/:id/import、src/bank/csv/import.ts） ----

export type CsvImportResult = {
  csv_import_id: string;
  parser: string;
  rows_total: number;
  rows_new: number;
  rows_merged: number;
  rows_skipped_points: number;
  rows_error: number;
  errors: { line: number; reason: string }[];
  date_range: { from: string; to: string } | null;
};

const CSV_ROW_ERROR_TEXT: Record<string, string> = {
  invalid_columns: '列の数が違います',
  invalid_date: '日付が読めません',
  invalid_amount: '金額が読めません',
  no_amount: '出金にも入金にも金額がありません',
  both_amounts: '出金と入金の両方に金額があります',
  missing_external_id: '取引番号がありません',
  duplicate_in_file: '同じ取引番号の行が前にあります',
  mixed_method: 'ポイントとの併用払いで、残高から出た額が読めません',
  external_id_conflict: '取り込み済みの同じ取引番号と日付か金額が違います',
};
export const CSV_ERRORS_SHOWN = 20;
// サーバーの上限（src/web/routes/bank.ts の CSV_MAX_BYTES）。選んだ時点で超えていれば送らない。
export const CSV_MAX_BYTES = 5 * 1024 * 1024;

export function csvRowError(e: { line: number; reason: string }): string {
  return `${e.line}行目: ${CSV_ROW_ERROR_TEXT[e.reason] ?? '読み取れません'}`;
}

export function importSummary(r: CsvImportResult): string {
  return `新規 ${r.rows_new}件・統合 ${r.rows_merged}件・ポイント ${r.rows_skipped_points}件を除外・エラー ${r.rows_error}件`;
}

// CSV だけの口座の種別（POST /api/accounts の kind）。「その他」は wallet。
export const CSV_ACCOUNT_KINDS: readonly { kind: AccountKind; label: string }[] = [
  { kind: 'paypay', label: 'PayPay' },
  { kind: 'bank', label: '銀行' },
  { kind: 'wallet', label: 'その他' },
];

// 口座の同期の失敗（sync_status.last_error。src/bank/sync.ts）の文。last_error は内部の値なので画面に出さない。
// 「skipped」「truncated」で始まるのは、同期はできて一部の行を飛ばした・打ち切ったとき。
export const syncErrorText = (e: string): string =>
  /^(skipped|truncated) /.test(e) ? '一部の明細を取り込めませんでした。時間をおいて再度同期してください。' : '同期できませんでした。時間をおいて再度同期してください。';

// ---- 明細の絞り込み ----

// month は月次から来たときの「その月」（TxnFilter.month）。year は経費の「直近 12 か月」から来たとき（今月を含む 12 か月）。
// range は分析の画面（四半期・年）から来たときだけ（TxnFilter.range の from〜to）。
export type Period = 'this' | 'last' | 'three' | 'all' | 'month' | 'year' | 'range';
export const PERIOD_LABELS: Record<Exclude<Period, 'month' | 'year' | 'range'>, string> = { this: '今月', last: '先月', three: '3か月', all: 'すべて' };
export const PERIODS: readonly Exclude<Period, 'month' | 'year' | 'range'>[] = ['this', 'last', 'three', 'all'];

const pad = (n: number) => String(n).padStart(2, '0');
// YYYY-MM に n か月足す（負も可）。
export function addMonth(month: string, n: number): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12);
  return `${yy}-${pad(((m % 12) + 12) % 12 + 1)}`;
}
function lastDay(month: string): string {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  return `${month}-${pad(d.getUTCDate())}`;
}

// 期間 → {from, to}（YYYY-MM-DD）。3 か月は今月を含む直近 3 か月。全部は絞らない。month は指定の月。range は指定の from〜to。
export function periodRange(p: Period, today: string, month?: string, range?: { from: string; to: string }): { from?: string; to?: string } {
  const m = today.slice(0, 7);
  if (p === 'month' && month) return { from: `${month}-01`, to: lastDay(month) };
  if (p === 'range' && range) return { from: range.from, to: range.to };
  if (p === 'this') return { from: `${m}-01`, to: today };
  if (p === 'last') {
    const l = addMonth(m, -1);
    return { from: `${l}-01`, to: lastDay(l) };
  }
  if (p === 'three') return { from: `${addMonth(m, -2)}-01`, to: today };
  if (p === 'year') return { from: `${addMonth(m, -(EXPENSES_YEAR_MONTHS - 1))}-01`, to: today };
  return {};
}

// side・excluded・vendorKey・receipt は経費の一覧から来たときだけ（vendorLabel は表示だけで送らない）。
// range・rangeLabel・pillLabel は分析の画面から来たときだけ（rangeLabel は期間の表示、pillLabel は上のピルの文言。どちらも送らない）。
export type TxnFilter = {
  period: Period;
  month?: string;
  range?: { from: string; to: string };
  rangeLabel?: string;
  pillLabel?: string;
  accountId: string;
  tag: '' | Tag;
  category: string;
  q: string;
  side?: Txn['side'];
  excluded?: '0' | '1';
  vendorKey?: string;
  vendorLabel?: string;
  receipt?: ReceiptStatus;
};
export const emptyFilter = (): TxnFilter => ({ period: 'this', accountId: '', tag: '', category: '', q: '' });
// 「絞り込み（n）」の n（期間は数えない）。
export const filterCount = (f: TxnFilter) => [f.accountId, f.tag, f.category, f.q.trim()].filter((x) => x !== '').length;
// 明細が 0 件のときの文。絞り込み中・期間だけ・まだ 1 件も無い、を分けて次の操作を案内する。
export function txnsEmptyText(f: TxnFilter): string {
  if (f.q.trim()) return '該当する明細はありません。検索条件を変えてください。';
  if (filterCount(f) > 0 || f.side || f.excluded || f.vendorKey || f.receipt) return '条件に合う明細はありません。絞り込みを変えてください。';
  if (f.period !== 'all') return 'この期間の明細はありません。期間を変えるか、「口座」で同期してください。';
  return '明細はまだありません。「口座」で同期するか、CSV を取り込んでください。';
}
export const UNCATEGORIZED_QUERY = 'none';
export const TXN_PAGE = 50;

// GET /api/bank_txns の URL。category は '' = 全部、'none' = 未分類。q は前後の空白を落とし、空なら送らない。
export function txnsUrl(f: TxnFilter, today: string, cursor: string | null, limit = TXN_PAGE): string {
  const p = new URLSearchParams({ limit: String(limit) });
  const r = periodRange(f.period, today, f.month, f.range);
  if (r.from) p.set('from', r.from);
  if (r.to) p.set('to', r.to);
  if (f.accountId) p.set('account_id', f.accountId);
  if (f.tag) p.set('tag', f.tag);
  if (f.category) p.set('category', f.category);
  const q = f.q.trim();
  if (q) p.set('q', q);
  if (f.side) p.set('side', f.side);
  // 未設定は振替・引落・チャージを除く（GET /api/bank/overview の untagged_count と同じ条件）
  const excluded = f.excluded ?? (f.tag === 'unset' ? '0' : undefined);
  if (excluded) p.set('excluded', excluded);
  if (f.vendorKey) p.set('vendor_key', f.vendorKey);
  if (f.receipt) p.set('receipt', f.receipt);
  if (cursor) p.set('cursor', cursor);
  return `/api/bank_txns?${p.toString()}`;
}

// タグを付けた結果（POST /api/bank_txns/:id/tag の effective）で行を差し替える。
export type TagResult = { effective: { tag: Tag; category: string | null; source: string } };
// 事業でなくなったら receipt（経費の明細だけに付く）を外す。事業になったときの receipt は次の読み込みから。
export function applyTag(items: Txn[], id: string, r: TagResult): Txn[] {
  return items.map((t) => {
    if (t.id !== id) return t;
    const out = { ...t, tag: r.effective.tag, category: r.effective.category, tag_source: r.effective.source };
    return t.receipt && r.effective.tag !== 'business' ? { ...out, receipt: null } : out;
  });
}

// タグ・カテゴリ・領収書の変更で変わる条件（tag・category・receipt）に、行が今も合うか。期間などの条件はサーバーが絞った行なら変わらない。
export const fitsFilter = (t: Pick<Txn, 'tag' | 'category' | 'receipt'>, f: TxnFilter): boolean =>
  (!f.tag || t.tag === f.tag) && (!f.category || (t.category ?? UNCATEGORIZED_QUERY) === f.category) && (!f.receipt || t.receipt === f.receipt);

// 読み込んだ明細の件数と、集計から除く分を除いた支出の合計。
export function txnSummary(items: Txn[]): { count: number; expense: number } {
  return { count: items.length, expense: items.reduce((a, t) => (t.side === 'expense' && !t.excluded ? a + t.amount : a), 0) };
}

// タグを付けた後に開く、次の未設定の明細（今の行より下）。無ければ null。
export function nextUnset(items: Txn[], id: string): Txn | null {
  const i = items.findIndex((t) => t.id === id);
  return items.slice(i + 1).find((t) => t.tag === 'unset' && !t.excluded) ?? null;
}

// ---- 月次 ----

export const MONTHLY_MONTHS = 6;

// カテゴリ別: 支出の大きい順に、取った月（最大 6 か月）の平均との差（支出）を付ける。無い月は 0 円として数える。
export type CategoryRow = { category: string | null; income: number; expense: number; diff: number };
export function categoryRows(months: MonthlySummary[], month: string): CategoryRow[] {
  const cur = months.find((m) => m.month === month);
  if (!cur || months.length === 0) return [];
  const key = (c: string | null) => c ?? '';
  const sum = new Map<string, number>();
  for (const m of months) for (const r of m.by_category) sum.set(key(r.category), (sum.get(key(r.category)) ?? 0) + r.expense);
  return cur.by_category
    .map((r) => ({ ...r, diff: r.expense - Math.round((sum.get(key(r.category)) ?? 0) / months.length) }))
    .sort((a, b) => b.expense - a.expense);
}
export const signed = (n: number) => (n > 0 ? `+${yen(n)}` : yen(n));

// ---- 予定 ----

// 候補の最後の出現（occurrences_json の date の最大）。読めなければ null。
export function lastOccurrence(c: Candidate): string | null {
  try {
    const v = JSON.parse(c.occurrences_json) as unknown;
    if (!Array.isArray(v)) return null;
    let last: string | null = null;
    for (const o of v) {
      const d = (o as { date?: unknown } | null)?.date;
      if (typeof d === 'string' && (last === null || d > last)) last = d;
    }
    return last;
  } catch {
    return null;
  }
}

// 次の期日: GET /api/scheduled_items/upcoming の項目（期日順）から、項目ごとに最初の due_date。
export const UPCOMING_DAYS = 1096;
export function nextDueMap(items: { id: string; due_date: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const it of items) if (!(it.id in out)) out[it.id] = it.due_date;
  return out;
}

// 提案の分類の初期値を摘要から推す。摘要は normalizeVendor 済み（NFKC で半角カナは全角）。
const GUESS: [RegExp, ScheduleCategory][] = [
  [/ソンポ|保険|生命|共済/, 'insurance'],
  [/税|ゼイ|国保|年金/, 'tax'],
  [/車|ジドウシャ|ガソリン|駐車/, 'car'],
  [/積立|ツミタテ|投信|証券/, 'savings'],
];
export function guessCategory(description: string): ScheduleCategory {
  const s = description.normalize('NFKC');
  return GUESS.find(([re]) => re.test(s))?.[1] ?? 'other';
}

// 支出の予定には「収入」、収入の予定には「積立」の分類を選べない（サーバーも invalid_category_for_direction で断る）。
export const categoriesFor = (d: Direction): readonly ScheduleCategory[] => SCHEDULE_CATEGORIES.filter((c) => c !== (d === 'out' ? 'income' : 'savings'));

export type ItemDraft = {
  name: string;
  amount: string;
  direction: Direction;
  category: ScheduleCategory;
  recurrence: Recurrence;
  anchor_date: string;
  end_date: string;
  notify_days_before: string;
};
export const emptyDraft = (today: string, direction: Direction = 'out'): ItemDraft => ({
  name: '',
  amount: '',
  direction,
  category: direction === 'in' ? 'income' : 'other',
  recurrence: 'monthly',
  anchor_date: today,
  end_date: '',
  notify_days_before: String(DEFAULT_NOTIFY_DAYS),
});
export const draftOf = (it: ScheduledItem): ItemDraft => ({
  name: it.name,
  amount: String(it.amount),
  direction: it.direction,
  category: it.category,
  recurrence: it.recurrence,
  anchor_date: it.anchor_date,
  end_date: it.end_date ?? '',
  notify_days_before: String(it.notify_days_before),
});

// 全角数字・カンマ・円記号を許す正の整数。だめなら null。
export function parseYen(s: string): number | null {
  const t = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，¥￥円\s]/g, '');
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

export const TEXT_MAX = 200;
export const NOTIFY_MAX = 365;
const notifyOf = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);

// 予定の下書きのまずい所（サーバーと同じ条件）。良ければ null。
export function draftError(d: ItemDraft): string | null {
  const name = d.name.trim();
  if (!name || name.length > TEXT_MAX) return ERROR_TEXT.invalid_name!;
  if (parseYen(d.amount) === null) return ERROR_TEXT.invalid_amount!;
  if (!d.anchor_date) return ERROR_TEXT.invalid_anchor_date!;
  if (d.end_date && d.end_date < d.anchor_date) return ERROR_TEXT.end_before_anchor!;
  const n = notifyOf(d.notify_days_before);
  if (n === null || n > NOTIFY_MAX) return ERROR_TEXT.invalid_notify_days_before!;
  if (d.direction === 'out' && d.category === 'income') return ERROR_TEXT.invalid_category_for_direction!;
  if (d.direction === 'in' && d.category === 'savings') return ERROR_TEXT.invalid_category_for_direction!;
  return null;
}

// POST / PATCH /api/scheduled_items の本文。だめなら null（保存ボタンを押せない。理由は draftError）。
export function draftBody(d: ItemDraft): Record<string, unknown> | null {
  if (draftError(d) !== null) return null;
  const amount = parseYen(d.amount);
  const notify = notifyOf(d.notify_days_before);
  return {
    name: d.name.trim(),
    amount,
    direction: d.direction,
    category: d.category,
    recurrence: d.recurrence,
    anchor_date: d.anchor_date,
    end_date: d.end_date || null,
    notify_days_before: notify,
  };
}

// ---- 資金繰り ----

export function warningText(w: ForecastWarning, accountName: (id: string) => string): string {
  if (w.kind === 'no_balance') return `${accountName(w.account_id)}の残高がありません（0円として計算しています）。`;
  if (w.kind === 'stale_balance') return `${accountName(w.account_id)}の残高が${w.as_of_date}から更新されていません。`;
  if (w.kind === 'tax_profile_missing') return '税・保険の見積もりが未設定です（その他 → 税・保険）。';
  if (w.kind === 'consumption_tax_mode_unset') return '消費税は見通しに入っていません（方式が未設定）。';
  if (w.kind === 'special20_expired') return SPECIAL20_EXPIRED;
  if (w.kind === 'simplified_class_missing') return SIMPLIFIED_CLASS_MISSING;
  if (w.kind === 'revenue_missing') return revenueMissing(w.year);
  return w.months_available === 0
    ? '過去の明細がまだ無いため、予定外支出の目安を0円にしています。'
    : `過去の明細が${w.months_available}か月分しかないため、予定外支出の目安は粗い値です。`;
}

// 予定収入が 36 か月で 0 なら、残高は減る一方の見通し（収入の予定を足すよう促す）。
export const noIncome = (cf: Forecast) => cf.months.every((m) => m.planned_in === 0);
// ---- 口座 ----

// 引落の設定が済んでいないカード（引落元か摘要の文字が空。サーバーの cards_without_settlement と同じ条件）。二重計上になる。
export { needsSettlement };

// GET /api/bank_txns（tag=unset・category=none など）の 1 ページから件数（集計外は数えない）。
// 上限（limit）まで返ってきたか次があるなら、集計外を除いた数に関係なく返ってきた件数で more（limit=100 なら「100+」）。
export function pageCount(p: TxnPage, limit: number): { n: number; more: boolean } {
  if (p.next_cursor !== null || p.items.length >= limit) return { n: p.items.length, more: true };
  return { n: p.items.filter((t) => !t.excluded).length, more: false };
}
export const countLabel = (c: { n: number; more: boolean }) => `${c.n}${c.more ? '+' : ''}`;

// freee 側の口座の自動連携の状態（sync_status.remote_sync_status）の表示名。知らない値はそのまま、null（値なし・古いサーバー）は null（表示しない）。
const LINK_STATUS_LABELS: Record<string, string> = {
  success: '正常',
  syncing: '取得中',
  disabled: '自動連携なし',
  unsupported: '連携対象外',
  token_refresh_error: '再認証が必要',
  other_error: 'エラー',
};
export const linkStatusLabel = (status: string | null | undefined): string | null =>
  status == null ? null : Object.hasOwn(LINK_STATUS_LABELS, status) ? LINK_STATUS_LABELS[status] : status;
// 連携の状態を確かめた時刻（remote_checked_at）がこれより前なら、状態が古いかもしれないので確かめた日を添える。
// 同期は日次なので、実行時刻のぶれで出ないよう 1 日半にする（同期を 1 回落としたときだけ出る）。
export const LINK_STALE_MS = 36 * 60 * 60 * 1000;
// 確かめた時刻が古ければ「（確認 M/D）」（端末の現地時刻の月日）。新しい・値なし・解釈できないときは null（添えない）。
export function linkCheckedNote(checkedAt: string | null | undefined, now: Date): string | null {
  if (!checkedAt) return null;
  const t = new Date(checkedAt);
  if (Number.isNaN(t.getTime()) || now.getTime() - t.getTime() <= LINK_STALE_MS) return null;
  return `（確認 ${t.getMonth() + 1}/${t.getDate()}）`;
}
// 自動連携が止まっている（freee が口座を取りに行けていない）状態か。
export const linkStopped = (status: string | null | undefined): boolean => status === 'token_refresh_error' || status === 'other_error';

// カードの引落元に選べる口座（銀行だけ）。
export const settlementChoices = (accounts: Account[]) => accounts.filter((a) => a.kind === 'bank');
// 口座と同期の状態を id で結ぶ。
export function withStatus(accounts: Account[], status: BankStatus[]): (Account & { status: BankStatus | null })[] {
  const by = new Map(status.map((s) => [s.account_id, s]));
  return accounts.map((a) => ({ ...a, status: by.get(a.id) ?? null }));
}

export type AccountDraft = {
  default_tag: Tag;
  breakdown: boolean;
  include_in_cashflow: boolean;
  mcp_visibility: McpVisibility;
  active: boolean;
  card_settlement_account_id: string;
  card_settlement_pattern: string;
};
export const accountDraft = (a: Account): AccountDraft => ({
  default_tag: a.default_tag,
  breakdown: !!a.breakdown,
  include_in_cashflow: a.include_in_cashflow,
  mcp_visibility: a.mcp_visibility,
  active: a.active,
  card_settlement_account_id: a.card_settlement_account_id ?? '',
  card_settlement_pattern: a.card_settlement_pattern ?? '',
});

// 保存前に切替を取り消したら、元の口座の設定に戻す。保存済みの内訳を解除しても見通しはオフのまま。
export function toggleBreakdown(a: Account, draft: AccountDraft, breakdown: boolean): AccountDraft {
  return { ...draft, breakdown, include_in_cashflow: breakdown ? false : a.breakdown ? draft.include_in_cashflow : a.include_in_cashflow };
}

// PATCH /api/accounts/:id の本文。変わった項目だけ。カード以外は引落の設定を送らない。
export function accountPatch(a: Account, d: AccountDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (d.default_tag !== a.default_tag) out.default_tag = d.default_tag;
  if (d.breakdown !== !!a.breakdown) out.breakdown = d.breakdown;
  if (d.include_in_cashflow !== a.include_in_cashflow) out.include_in_cashflow = d.include_in_cashflow;
  if (d.mcp_visibility !== a.mcp_visibility) out.mcp_visibility = d.mcp_visibility;
  if (d.active !== a.active) out.active = d.active;
  if (a.kind === 'card') {
    const sid = d.card_settlement_account_id || null;
    if (sid !== a.card_settlement_account_id) out.card_settlement_account_id = sid;
    const pat = d.card_settlement_pattern.trim() || null;
    if (pat !== a.card_settlement_pattern) out.card_settlement_pattern = pat;
  }
  return out;
}

export const syncText = (created: boolean) => (created ? '同期を始めました。しばらくしてから読み直してください。' : '実行中か、10分以内に実行済みです。');

// ---- お金のホーム（今日使えるお金・今月の進み・確認すること・各画面への入口） ----

// 「125万」「13.2万」「−1.8万」。100 万以上は整数、それ未満は小数 1 桁（.0 は落とす）。
export function man(n: number): string {
  if (Math.abs(n) < 10000) return yen(n);
  const v = n / 10000;
  const a = Math.abs(v);
  const s = a >= 100 ? String(Math.round(a)) : String(Math.round(a * 10) / 10);
  return `${v < 0 && s !== '0' ? '−' : ''}${s}万`;
}
// 差額の「+6.8万」。
export const signedMan = (n: number) => (n > 0 ? `+${man(n)}` : man(n));

// 今日は月の何日目か。
export function dayOfMonth(today: string): { day: number; days: number } {
  const days = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  return { day: Number(today.slice(8, 10)), days };
}

// 「11/6」。
export const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
export const weekday = (date: string) => WEEK[new Date(`${date}T00:00:00Z`).getUTCDay()]!;
// 日付の差（b − a、日）。
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

// ISO の日時 → 「今日 9:12」「11/5 9:12」（端末のローカル時刻）。null は「—」。
export function shortTime(iso: string | null, today: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  return day === today ? `今日 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

// overview の sync.errors（形は追加中）を件数にする。配列なら長さ、数ならそのまま。
export function syncErrorCount(e: unknown): number {
  if (Array.isArray(e)) return e.length;
  return typeof e === 'number' && e > 0 ? e : 0;
}

// /api/bank/overview が無いサーバー向けの代わり。資金繰り（起点残高・残す額・今月の行）、今月の月次、口座から作る。
// 資金繰りが読めなければ残高が分からないので null（その部分を隠す）。
export function overviewFallback(x: {
  today: string;
  accounts: Account[];
  cf: Forecast | null;
  month: MonthlySummary | null;
  untagged: { n: number; more: boolean } | null;
  candidates: number;
  lastOkAt: string | null;
}): Overview | null {
  if (!x.cf) return null;
  const cur = x.cf.months.find((m) => m.month === x.today.slice(0, 7)) ?? null;
  // 今月の収支は資金繰りに入れる口座の分だけ（サーバーの overview と同じ）。
  const inCf = (x.month?.by_account ?? []).filter((r) => r.include_in_cashflow && r.active);
  const byAccount = x.accounts
    .filter((a) => a.active && a.include_in_cashflow && a.kind !== 'card' && a.latest_balance)
    .map((a) => ({ account_id: a.id, name: a.name, kind: a.kind, balance: a.latest_balance!.balance, as_of_date: a.latest_balance!.as_of_date }));
  return {
    today: x.today,
    balances: { total: x.cf.opening_balance, by_account: byAccount },
    reserve: x.cf.reserve,
    available: x.cf.opening_balance - x.cf.reserve,
    untagged_count: x.untagged?.n ?? null,
    untagged_more: x.untagged?.more ?? false,
    cards_without_settlement: x.accounts.filter(needsSettlement).map((a) => ({ account_id: a.id, name: a.name })),
    open_candidates: x.candidates,
    this_month: {
      month: x.today.slice(0, 7),
      income: inCf.reduce((a, r) => a + r.income, 0),
      expense: inCf.reduce((a, r) => a + r.expense, 0),
      planned_out_remaining: cur?.planned_out ?? 0,
      unplanned_out_estimate: cur?.unplanned_out ?? 0,
      projected_end_balance: cur?.balance_end ?? x.cf.opening_balance,
    },
    sync: { last_ok_at: x.lastOkAt, errors: 0 },
  };
}

// 支出の帯: 済み / 予定の残り / 予定にない支出の目安 の割合（%、合計 100。全部 0 なら 0）。
export function spendBand(t: ThisMonth): { done: number; planned: number; unplanned: number; total: number; pct: [number, number, number] } {
  const done = Math.max(0, t.expense);
  const planned = Math.max(0, t.planned_out_remaining);
  const unplanned = Math.max(0, t.unplanned_out_estimate);
  const total = done + planned + unplanned;
  if (total === 0) return { done, planned, unplanned, total, pct: [0, 0, 0] };
  const a = Math.round((done / total) * 1000) / 10;
  const b = Math.round((planned / total) * 1000) / 10;
  return { done, planned, unplanned, total, pct: [a, b, Math.round((100 - a - b) * 10) / 10] };
}
// 収入の進み（%、0〜100）。
export const incomePct = (income: number, expected: number) => (expected <= 0 ? (income > 0 ? 100 : 0) : Math.min(100, Math.round((income / expected) * 1000) / 10));

// 今月の残りの予定収入（資金繰りの今月の行）と、いちばん早い入金。
export function incomeAhead(cf: Forecast | null, month: string): { total: number; first: ForecastItem | null } {
  const m = cf?.months.find((x) => x.month === month);
  const items = (m?.items ?? []).filter((it) => it.direction === 'in').sort((a, b) => a.due.localeCompare(b.due));
  return { total: m?.planned_in ?? 0, first: items[0] ?? null };
}

// ホームの「確認すること」。並びは 引落元 → 提案 → 収入の予定なし（未設定の明細は上の件数の行にある）。
export type Notice =
  | { kind: 'card_settlement'; accountId: string; name: string }
  | { kind: 'candidates'; count: number }
  | { kind: 'no_income' };
export function notices(o: Overview, cf: Forecast | null): Notice[] {
  const out: Notice[] = o.cards_without_settlement.map((c) => ({ kind: 'card_settlement' as const, accountId: c.account_id, name: c.name }));
  if (o.open_candidates > 0) out.push({ kind: 'candidates', count: o.open_candidates });
  if (cf && noIncome(cf)) out.push({ kind: 'no_income' });
  return out;
}

// カテゴリ別の差が目立つか（平均より 2 万円以上、かつ平均の半分以上多い）。太字に使う。
export function notableDiff(r: { expense: number; diff: number }): boolean {
  const avg = r.expense - r.diff;
  return r.diff >= 20000 && r.diff >= avg * 0.5;
}

// 有効なカードの今月の利用（月次集計の口座別の支出）。口座 id → 額。カードは残高を持たないので、口座の画面とホームの注記はこれを出す。
export function cardUsage(accounts: Account[], s: MonthlySummary | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!s) return out;
  for (const a of accounts) {
    if (a.kind !== 'card' || !a.active) continue;
    out[a.id] = s.by_account.find((r) => r.account_id === a.id)?.expense ?? 0;
  }
  return out;
}

// ---- 見通し ----

// 結論。不足する月があれば「YYYY-MM に残す額を下回ります」、無ければ「3 年間足ります」。減らせば足りる額（cut_per_month_to_survive）があれば添える。
export function verdict(cf: Forecast): { short: boolean; title: string; detail: string; cut: string | null } {
  const n = cf.months.length;
  const span = n > 0 && n % 12 === 0 ? `${n / 12}年間` : `${n}か月`;
  const last = cf.months[n - 1];
  const cut = cf.cut_per_month_to_survive;
  const cutText = typeof cut === 'number' && cut > 0 ? `予定にない支出を月${yen(cut)}円減らすと、${span}は足ります。` : null;
  if (cf.first_shortfall_month) {
    const detail =
      last && last.balance_end < 0 ? `このままだと${last.month}に残高が${yen(last.balance_end)}になります。` : `このままだと${cf.first_shortfall_month}から残す額に足りません。`;
    return { short: true, title: `${cf.first_shortfall_month}に残す額を下回ります`, detail, cut: cutText };
  }
  const lo = cf.months.reduce<ForecastMonth | null>((a, m) => (a === null || m.margin < a.margin ? m : a), null);
  const low = cf.min_month ?? (lo ? { month: lo.month, margin: lo.margin } : null);
  return { short: false, title: `${span}足ります`, detail: low ? `いちばん余裕が少ないのは${low.month}（残す額を引いて ${yen(low.margin)}）。` : '', cut: null };
}

// 年ごとに 12 か月ずつ。足りない月（margin < 0）の数と、最低の余裕（同じなら早い月）。
export type YearGroup = { index: number; from: string; to: string; months: ForecastMonth[]; shortCount: number; low: { month: string; margin: number } };
export function yearGroups(months: ForecastMonth[]): YearGroup[] {
  const out: YearGroup[] = [];
  for (let i = 0; i < months.length; i += 12) {
    const ms = months.slice(i, i + 12);
    const low = ms.reduce((a, m) => (m.margin < a.margin ? m : a), ms[0]!);
    out.push({ index: i / 12, from: ms[0]!.month, to: ms[ms.length - 1]!.month, months: ms, shortCount: ms.filter((m) => m.margin < 0).length, low: { month: low.month, margin: low.margin } });
  }
  return out;
}
export function yearSummary(g: YearGroup): string {
  if (g.shortCount === 0) return `ずっと足りる・最低の余裕 ${yen(g.low.margin)}（${g.low.month}）`;
  const all = g.shortCount === g.months.length;
  return `${all ? `${g.months.length}か月とも` : `${g.shortCount}か月`}残す額に足りない・最大 ${yen(g.low.margin)}（${g.low.month}）`;
}

// 予定の分類と周期（資金繰りの items は id・名前・金額だけなので、台帳から id で引く）。
export type ItemInfo = { category: ScheduleCategory; recurrence: Recurrence };
export const itemInfoMap = (items: ScheduledItem[]): Record<string, ItemInfo> => Object.fromEntries(items.map((it) => [it.id, { category: it.category, recurrence: it.recurrence }]));

// 見通しの印: 月ごとの 税金・保険・車 の予定支出（毎月の分は除く）。
export type MarkCat = 'tax' | 'insurance' | 'car';
export type MonthMarks = { month: string; tax: number; insurance: number; car: number; names: { category: MarkCat; name: string; amount: number; estimate?: true; variable?: true }[] };
export function monthMarks(months: ForecastMonth[], info: Record<string, ItemInfo>): MonthMarks[] {
  return months.map((m) => {
    const out: MonthMarks = { month: m.month, tax: 0, insurance: 0, car: 0, names: [] };
    for (const it of m.items) {
      const i = info[it.id];
      if (it.direction !== 'out' || !i || i.recurrence === 'monthly') continue;
      if (i.category !== 'tax' && i.category !== 'insurance' && i.category !== 'car') continue;
      out[i.category] += it.amount;
      out.names.push({
        category: i.category,
        name: it.name,
        amount: it.amount,
        ...(it.origin === 'estimate' ? { estimate: true as const } : {}),
        ...(it.amount_kind === 'variable' ? { variable: true as const } : {}),
      });
    }
    return out;
  });
}
// 印の大きさ（0 = 無し、1〜3）。いちばん大きい月を 3。
export function markSize(amount: number, max: number): 0 | 1 | 2 | 3 {
  if (amount <= 0 || max <= 0) return 0;
  const r = amount / max;
  return r > 0.66 ? 3 : r > 0.33 ? 2 : 1;
}
// 予定収入が毎月同じなら、その額（行では省略する）。違えば null。
export function flatIncome(months: ForecastMonth[]): number | null {
  if (months.length === 0) return null;
  const v = months[0]!.planned_in;
  return v > 0 && months.every((m) => m.planned_in === v) ? v : null;
}

// ---- 予定 ----

// この先 12 か月の山: 今月から 12 か月、月ごとに分類別の予定支出（毎月の分は除く）。upcoming は期日つきの項目。
export type PeakMonth = { month: string; tax: number; insurance: number; car: number; other: number; total: number };
export function peakMonths(upcoming: Upcoming[], today: string): PeakMonth[] {
  const start = today.slice(0, 7);
  const out: PeakMonth[] = Array.from({ length: 12 }, (_, i) => ({ month: addMonth(start, i), tax: 0, insurance: 0, car: 0, other: 0, total: 0 }));
  for (const it of upcoming) {
    if (it.direction !== 'out' || it.recurrence === 'monthly') continue;
    const m = out.find((x) => x.month === it.due_date.slice(0, 7));
    if (!m) continue;
    // 収入・積立は その他 に寄せる（凡例は 4 色のまま）。
    const k = it.category === 'tax' || it.category === 'insurance' || it.category === 'car' ? it.category : 'other';
    m[k] += it.amount;
    m.total += it.amount;
  }
  return out;
}
// 山から除いた毎月の予定支出（1 か月あたり）。
export const monthlyFixed = (items: ScheduledItem[]) => items.filter((it) => it.active && it.direction === 'out' && it.recurrence === 'monthly').reduce((a, it) => a + it.amount, 0);
// 重い月（いちばん大きい月の半分以上のうち、大きい順に 3 つまで。並びは月の順）。
export function heavyMonths(peaks: PeakMonth[]): string[] {
  const max = Math.max(0, ...peaks.map((p) => p.total));
  if (max === 0) return [];
  const top = peaks.filter((p) => p.total >= max / 2).sort((a, b) => b.total - a.total).slice(0, 3);
  return peaks.filter((p) => top.includes(p)).map((p) => p.month);
}

// 台帳: 分類で絞り、次の期日の順（期日の無いものは後ろ、停止中は最後）。
export type LedgerFilter = '' | ScheduleCategory;
export function ledgerRows(items: ScheduledItem[], nextDue: Record<string, string>, filter: LedgerFilter, showInactive: boolean): ScheduledItem[] {
  const key = (it: ScheduledItem) => (it.active ? (nextDue[it.id] ?? '9999') : '~');
  return items
    .filter((it) => (showInactive || it.active) && (filter === '' || it.category === filter))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.name.localeCompare(b.name)));
}

// 提案の次の見込み日（最後の出現 + 周期。月末を超えたら月末）。
export function candidateNext(c: Candidate): string | null {
  const last = lastOccurrence(c);
  if (!last) return null;
  const m = addMonth(last.slice(0, 7), RECURRENCE_MONTHS[c.interval]);
  const d = Math.min(Number(last.slice(8, 10)), Number(lastDay(m).slice(8, 10)));
  return `${m}-${pad(d)}`;
}
// 提案の金額の幅（occurrences の最小〜最大）。読めなければ null。
export function candidateRange(c: Candidate): { min: number; max: number } | null {
  try {
    const v = JSON.parse(c.occurrences_json) as unknown;
    if (!Array.isArray(v)) return null;
    const xs = v.map((o) => (o as { amount?: unknown } | null)?.amount).filter((a): a is number => typeof a === 'number');
    return xs.length ? { min: Math.min(...xs), max: Math.max(...xs) } : null;
  } catch {
    return null;
  }
}
// 提案の出現回数。
export function occurrenceCount(c: Candidate): number {
  try {
    const v = JSON.parse(c.occurrences_json) as unknown;
    return Array.isArray(v) ? v.length : 0;
  } catch {
    return 0;
  }
}

// ---- 明細 ----

// 月ごとのまとまり（並びはそのまま）。
export type MonthGroup = { month: string; items: Txn[] };
export function groupByMonth(items: Txn[]): MonthGroup[] {
  const out: MonthGroup[] = [];
  for (const t of items) {
    const month = t.txn_date.slice(0, 7);
    const g = out[out.length - 1];
    if (g?.month === month) g.items.push(t);
    else out.push({ month, items: [t] });
  }
  return out;
}
export const monthLabel = (month: string) => `${month.slice(0, 4)}年${Number(month.slice(5, 7))}月`;
// 「11/6（金）今日」。
export const dayLabel = (date: string, today: string) => `${md(date)}（${weekday(date)}）${date === today ? '今日' : ''}`;
// 読み込んだ分の収入の合計（集計外は数えない）。
export const txnIncome = (items: Txn[]) => items.reduce((a, t) => (t.side === 'income' && !t.excluded ? a + t.amount : a), 0);
// 期間の表示「11/1〜11/6」。全部は「全期間」。
export function periodText(f: TxnFilter, today: string): string {
  const r = periodRange(f.period, today, f.month, f.range);
  return r.from && r.to ? `${md(r.from)}〜${md(r.to)}` : '全期間';
}
// ルール化したとき、同じ口座・同じ摘要の未設定の行にも同じタグを付けて見せる（サーバーのルールは次の読み込みから効く）。
export function applyRuleLocally(items: Txn[], src: Txn, tag: Tag, category: string | null): Txn[] {
  return items.map((t) =>
    t.id !== src.id && t.tag === 'unset' && !t.excluded && t.account_id === src.account_id && t.description === src.description ? { ...t, tag, category, tag_source: 'rule' } : t,
  );
}
// 未設定の中での位置（1 始まり。未設定でなければ 0）と数（読み込んだ分）。
export function unsetPosition(items: Txn[], id: string): { index: number; total: number } {
  const unset = items.filter((t) => t.tag === 'unset' && !t.excluded);
  return { index: unset.findIndex((t) => t.id === id) + 1, total: unset.length };
}

// ---- 月次 ----

// 選んだ月で終わる 6 か月（平均と 6 か月の棒に使う）。
export const monthlyRangeUrl = (month: string) => `/api/summary/monthly?from=${addMonth(month, -(MONTHLY_MONTHS - 1))}&to=${month}`;
// 事業/私用/未設定の支出と割合（%）。
export function tagShares(cur: MonthlySummary): { tag: Tag; expense: number; pct: number }[] {
  const total = cur.by_tag.reduce((a, r) => a + r.expense, 0);
  return TAG_ORDER.map((tag) => {
    const expense = cur.by_tag.find((r) => r.tag === tag)?.expense ?? 0;
    return { tag, expense, pct: total > 0 ? Math.round((expense / total) * 1000) / 10 : 0 };
  });
}

// 期日の短い表示: 今年なら「11/27」、それ以外は「2027-01-31」。
export const dateShort = (date: string, today: string) => (date.slice(0, 4) === today.slice(0, 4) ? md(date) : date);

// ---- 税・保険の見積もり（GET /api/tax/profile・PUT /api/tax（一括保存）・POST /api/tax/recalculate、src/web/routes/tax.ts） ----

export type BlueReturn = '65' | '55' | '10' | 'white';
export type ConsumptionMode = 'unset' | 'exempt' | 'special20' | 'simplified' | 'standard';
export type PensionMode = 'monthly' | 'prepay6' | 'prepay12' | 'prepay24' | 'none';
export type TaxProfile = {
  blue_return: BlueReturn;
  consumption_mode: ConsumptionMode;
  // 簡易課税の事業区分（1〜6）。
  simplified_class: number | null;
  revenue_includes_tax: boolean;
  biz_tax_rate: number | null;
  nhi_preset: string | null;
  nhi_members: number;
  nhi_members_40_64: number;
  pension_mode: PensionMode;
  pension_addon: boolean;
  dependents: number;
  spouse: boolean;
  other_deductions: number;
  payment_account_id: string | null;
};
export type TaxYearKind = 'actual' | 'estimate';
export type TaxYear = {
  year: number;
  kind: TaxYearKind;
  revenue: number | null;
  expenses: number | null;
  business_income: number | null;
  social_insurance_paid: number | null;
  income_tax_final: number | null;
  consumption_tax_final: number | null;
  prepaid_income_tax: number | null;
  // 源泉徴収票の 4 欄（給与の無い年は null）。
  salary_income: number | null; // 支払金額
  salary_after_deduction: number | null; // 給与所得控除後の金額（無ければ支払金額から計算）
  salary_withheld_tax: number | null; // 源泉徴収税額
  salary_social_insurance: number | null; // 社会保険料等の金額
  // その年分の消費税の方式（null = プロファイルの方式を使う）。簡易課税なら事業区分も。
  consumption_mode: Exclude<ConsumptionMode, 'unset'> | null;
  simplified_class: number | null;
};
export type TaxProfileResponse = { profile: TaxProfile | null; years: TaxYear[]; presets: { id: string; label: string }[]; missing: string[] };
export type TaxWarning =
  | { kind: 'tax_profile_missing' }
  | { kind: 'consumption_tax_mode_unset' }
  | { kind: 'special20_expired'; year: number }
  | { kind: 'special_base_over_10m'; year: number; base_year: number; base_sales: number }
  | { kind: 'simplified_class_missing' }
  | { kind: 'revenue_missing'; year: number }
  | { kind: 'income_missing'; year: number }
  | { kind: 'income_tax_refund'; year: number; amount: number }
  | { kind: 'pinned_withdrawn'; key: string; item_id: string }
  | { kind: 'possible_duplicate'; key: string; item_ids: [string, string] };
export type RunSummary = { run_id: string; created: number; updated: number; deactivated: number; skipped_pinned: unknown[]; warnings: TaxWarning[] };
// 予定の先頭のカードに出すもの（profile の応答と、最新の再計算の時刻 = GET /api/tax/estimates の created_at）。
export type TaxSummary = TaxProfileResponse & { last_run_at: string | null };

export const BLUE_RETURN_LABELS: Record<BlueReturn, string> = { '65': '65万', '55': '55万', '10': '10万', white: '白色' };
export const BLUE_RETURNS: readonly BlueReturn[] = ['65', '55', '10', 'white'];
const BLUE_DEDUCTION: Record<BlueReturn, number> = { '65': 650000, '55': 550000, '10': 100000, white: 0 };
export const PENSION_LABELS: Record<Exclude<PensionMode, 'none'>, string> = { monthly: '月払い', prepay6: '6か月', prepay12: '1年', prepay24: '2年' };
export const PENSION_MODES: readonly Exclude<PensionMode, 'none'>[] = ['monthly', 'prepay6', 'prepay12', 'prepay24'];
export const CONSUMPTION_LABELS: Record<string, string> = { unset: '未設定', exempt: '免税', special20: '2割・3割特例', simplified: '簡易課税', standard: '本則' };
export const CONSUMPTION_MODES: readonly Exclude<ConsumptionMode, 'unset'>[] = ['exempt', 'special20', 'simplified', 'standard'];
// 簡易課税の事業区分（みなし仕入率）。
export const SIMPLIFIED_CLASS_LABELS: readonly { v: number; label: string }[] = [
  { v: 1, label: '第1種 卸売 90%' },
  { v: 2, label: '第2種 小売 80%' },
  { v: 3, label: '第3種 製造 70%' },
  { v: 4, label: '第4種 その他 60%' },
  { v: 5, label: '第5種 サービス 50%' },
  { v: 6, label: '第6種 不動産 40%' },
];
// 2 割特例・3 割特例の最後の年分（src/cashflow/tax/rates.ts の CTAX_SPECIAL20_LAST_YEAR）。方式の値は 2 つとも special20。
export const SPECIAL20_LAST_YEAR = 2026;
export const SPECIAL30_LAST_YEAR = 2028;
// 特例で納める割合（売上税額に対する %）。期限切れの年は null。
export function specialPayPct(year: number): 20 | 30 | null {
  if (year <= SPECIAL20_LAST_YEAR) return 20;
  if (year <= SPECIAL30_LAST_YEAR) return 30;
  return null;
}
export const SPECIAL20_EXPIRED = '2割・3割特例は2028年分までです（2026年分までは2割、2027・2028年分は3割）。2029年分以降の消費税は、方式を選ぶまで見通しに入りません。';
// 方式の表示名。year があれば special20 をその年の特例（2 割 / 3 割）で出す。
export function consumptionModeLabel(mode: ConsumptionMode, cls: number | null, year?: number): string {
  if (mode === 'special20') {
    const pct = year === undefined ? null : specialPayPct(year);
    return pct === 20 ? '2割特例' : pct === 30 ? '3割特例' : CONSUMPTION_LABELS.special20!;
  }
  if (mode === 'simplified') return cls === null ? '簡易課税' : `簡易課税 第${cls}種`;
  return CONSUMPTION_LABELS[mode] ?? mode;
}
export const SIMPLIFIED_CLASS_MISSING = '簡易課税の事業区分が未設定なので消費税は見通しに入りません。';
// 消費税を作る方式なのに、その年分の売上が無い（所得を直接入れた年）。
export const revenueMissing = (year: number) => `${year}年分は売上が未入力なので消費税は見通しに入りません（所得だけでは計算できません）。`;
// 個人事業税の納税通知が来ているときの税率。
export const BIZ_TAX_RATE = 0.05;

// プロファイルが無いときのフォームの初期値（サーバーの DEFAULT_PROFILE と同じ）。
export const DEFAULT_TAX_PROFILE: TaxProfile = {
  blue_return: '65',
  consumption_mode: 'unset',
  simplified_class: null,
  revenue_includes_tax: true,
  biz_tax_rate: null,
  nhi_preset: 'saitama-city-2026',
  nhi_members: 1,
  nhi_members_40_64: 0,
  pension_mode: 'monthly',
  pension_addon: false,
  dependents: 0,
  spouse: false,
  other_deductions: 0,
  payment_account_id: null,
};

// その年の合計所得 = 事業所得（青色控除後）+ 給与所得（負なら 0。サーバーの engine.ts の resolve と同じ）。出せなければ null。
// 事業はその年に無ければ前の年で最も新しいものを繰り越す（その年に給与があれば事業 0 で繰り越さない）。給与は繰り越さない。
// さかのぼって最初に当たった行が給与だけなら、そこで止めて事業 0（それより古い事業の行まで飛ばさない）。
export function taxIncome(years: TaxYear[], year: number, blue: BlueReturn): number | null {
  const business = (y: TaxYear): number | null => {
    if (y.business_income !== null) return y.business_income;
    if (y.revenue !== null && y.expenses !== null) return Math.max(0, y.revenue - y.expenses - BLUE_DEDUCTION[blue]);
    return null;
  };
  // 給与所得: 控除後の金額があればそれ、無ければ支払金額から給与所得控除の表で（engine と同じ関数）。
  const salary = (y: TaxYear): number | null =>
    y.salary_after_deduction != null ? y.salary_after_deduction : y.salary_income != null ? salaryIncomeOf(y.salary_income, y.year) : null;
  const row = years.find((y) => y.year === year);
  if (row) {
    const b = business(row);
    const s = salary(row);
    if (b !== null || s !== null) return Math.max(0, (b ?? 0) + (s ?? 0));
  }
  for (const y of years.filter((y) => y.year < year).sort((a, b) => b.year - a.year)) {
    const b = business(y);
    if (b !== null) return Math.max(0, b);
    if (salary(y) !== null) return 0;
  }
  return null;
}

// ISO の日時 → 東京の暦日（YYYY-MM-DD）。
export const tokyoDate = (iso: string) => new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 10);

// カードの 1 行: 「2026 年分 所得 400万円・消費税 2 割特例 / 最終計算 11/7」。消費税はその年に効く方式（年の行の指定 → プロファイル）。
export function taxCardLine(t: TaxSummary, today: string): string {
  const y = Number(today.slice(0, 4));
  const inc = taxIncome(t.years, y, t.profile?.blue_return ?? '65');
  const last = t.last_run_at ? md(tokyoDate(t.last_run_at)) : '—';
  const eff = yearCtaxEffective(y, [], t.years, { mode: t.profile?.consumption_mode ?? 'unset', cls: t.profile?.simplified_class ?? null });
  return `${y}年分 所得 ${inc === null ? '未入力' : `${man(inc)}円`}・消費税 ${consumptionModeLabel(eff.mode, eff.cls, y)} / 最終計算 ${last}`;
}

export type TaxProfileDraft = {
  blue_return: BlueReturn;
  consumption_mode: ConsumptionMode;
  // '' は未設定。
  simplified_class: string;
  revenue_includes_tax: boolean;
  biz_tax_rate: number | null;
  nhi_preset: string;
  nhi_members: string;
  nhi_members_40_64: string;
  pension_mode: PensionMode;
  pension_addon: boolean;
  spouse: boolean;
  dependents: string;
  other_deductions: string;
  payment_account_id: string;
};
export function taxProfileDraft(p: TaxProfile | null): TaxProfileDraft {
  const v = p ?? DEFAULT_TAX_PROFILE;
  return {
    blue_return: v.blue_return,
    consumption_mode: v.consumption_mode,
    simplified_class: v.simplified_class === null ? '' : String(v.simplified_class),
    revenue_includes_tax: v.revenue_includes_tax,
    biz_tax_rate: v.biz_tax_rate,
    nhi_preset: v.nhi_preset ?? '',
    nhi_members: String(v.nhi_members),
    nhi_members_40_64: String(v.nhi_members_40_64),
    pension_mode: v.pension_mode,
    pension_addon: v.pension_addon,
    spouse: v.spouse,
    dependents: String(v.dependents),
    other_deductions: String(v.other_deductions),
    payment_account_id: v.payment_account_id ?? '',
  };
}

// 全角数字・カンマ・円記号を許す 0 以上の整数（signed なら負も）。空は null、だめなら undefined。
export function parseAmount(s: string, signed = false): number | null | undefined {
  const t = s
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[,，¥￥円\s]/g, '')
    .replace(/^[−－]/, '-');
  if (t === '') return null;
  if (!(signed ? /^-?\d+$/ : /^\d+$/).test(t)) return undefined;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : undefined;
}

// プロファイルの本文（フォームで扱う列だけ）。だめなら理由の文。PUT /api/tax にはこのうち変えた列だけを送る（taxSaveBody）。
export function taxProfileBody(d: TaxProfileDraft): Record<string, unknown> | string {
  const members = parseAmount(d.nhi_members);
  const m4064 = parseAmount(d.nhi_members_40_64);
  const deps = parseAmount(d.dependents);
  const other = parseAmount(d.other_deductions);
  if (typeof members !== 'number' || members > 20) return '国保の加入人数は0〜20で入れてください。';
  if (typeof m4064 !== 'number' || m4064 > members) return '40〜64歳の人数は加入人数以下で入れてください。';
  if (typeof deps !== 'number' || deps > 20) return '扶養の人数は0〜20で入れてください。';
  if (other === undefined) return 'iDeCo 等の年額は0以上の整数で入れてください。';
  if (d.consumption_mode === 'simplified' && d.simplified_class === '') return '簡易課税の事業区分を選んでください。';
  return {
    blue_return: d.blue_return,
    consumption_mode: d.consumption_mode,
    // 簡易課税のときだけ事業区分を送る（他の方式では null）。
    simplified_class: d.consumption_mode === 'simplified' ? Number(d.simplified_class) : null,
    revenue_includes_tax: d.revenue_includes_tax,
    biz_tax_rate: d.biz_tax_rate,
    nhi_preset: d.nhi_preset || null,
    nhi_members: members,
    nhi_members_40_64: m4064,
    pension_mode: d.pension_mode,
    pension_addon: d.pension_addon,
    spouse: d.spouse,
    dependents: deps,
    other_deductions: other ?? 0,
    payment_account_id: d.payment_account_id || null,
  };
}

// 年ごとの入力の列。確定の年と見込みの年で項目が違う。
export type TaxYearField = Exclude<keyof TaxYear, 'year' | 'kind' | 'consumption_mode' | 'simplified_class'>;
// social_insurance_paid は給与天引き以外で払った社会保険料（国保・国民年金など。空なら年金・国保の見積もり。docs/cashflow.md §14）。
export type TaxYearFieldDef = { k: TaxYearField; label: string; placeholder?: string; note?: string };
const SOCIAL_SELF: TaxYearFieldDef = { k: 'social_insurance_paid', label: '社会保険料（給与天引き以外）', placeholder: '空なら見積もり' };
export const ACTUAL_FIELDS: readonly TaxYearFieldDef[] = [
  { k: 'business_income', label: '事業所得（青色控除後）' },
  { k: 'income_tax_final', label: '所得税の申告納税額' },
  { k: 'prepaid_income_tax', label: '納めた予定納税' },
  { k: 'consumption_tax_final', label: '消費税額（国税分）' },
  SOCIAL_SELF,
];
export const ESTIMATE_FIELDS: readonly TaxYearFieldDef[] = [
  { k: 'revenue', label: '売上' },
  { k: 'expenses', label: '経費' },
  { k: 'business_income', label: '所得を直接（入れたら優先）' },
  SOCIAL_SELF,
];
// 給与（源泉徴収票）。確定・見込みの両方の年に出す。ラベルは票の欄名どおり。空欄は null。
export const SALARY_FIELDS: readonly TaxYearFieldDef[] = [
  { k: 'salary_income', label: '支払金額' },
  { k: 'salary_after_deduction', label: '給与所得控除後の金額', note: '退職した年の票は空欄のことがあります。空なら支払金額から計算します' },
  { k: 'salary_withheld_tax', label: '源泉徴収税額' },
  { k: 'salary_social_insurance', label: '社会保険料等の金額' },
];
// 給与の欄を開いておくか（保存した行に給与の値がどれかあれば開く）。
export const taxSalaryOpen = (row: TaxYear | undefined): boolean => !!row && SALARY_FIELDS.some((f) => row[f.k] != null);
// ---- 年ごとの消費税の方式（GET /api/tax/profile の years の consumption_mode・simplified_class。null = プロファイルの方式） ----

export type CtaxPick = { mode: ConsumptionMode; cls: number | null };
type YearCtax = { consumption_mode: Exclude<ConsumptionMode, 'unset'> | null; simplified_class: number | null };

// select の値: ''（基本の設定）・'exempt'・'special20'・'simplified:1'〜'simplified:6'・'standard'。
export function yearCtaxValue(row: Partial<YearCtax> | undefined): string {
  const mode = row?.consumption_mode ?? null;
  if (mode === null) return '';
  return mode === 'simplified' ? `simplified:${row?.simplified_class ?? ''}` : mode;
}
export function parseYearCtaxValue(v: string): YearCtax {
  if (v === '') return { consumption_mode: null, simplified_class: null };
  if (v.startsWith('simplified:')) return { consumption_mode: 'simplified', simplified_class: Number(v.slice('simplified:'.length)) };
  return { consumption_mode: v as Exclude<ConsumptionMode, 'unset'>, simplified_class: null };
}
// 年の select の選択肢。先頭は「基本の設定（プロファイルの方式）」。
export function yearCtaxOptions(year: number, profile: CtaxPick | null): { v: string; label: string }[] {
  const base = !profile || profile.mode === 'unset' ? '未設定' : consumptionModeLabel(profile.mode, profile.cls, year);
  return [
    { v: '', label: `基本の設定（${base}）` },
    { v: 'exempt', label: CONSUMPTION_LABELS.exempt! },
    { v: 'special20', label: consumptionModeLabel('special20', null, year) },
    ...SIMPLIFIED_CLASS_LABELS.map((c) => ({ v: `simplified:${c.v}`, label: consumptionModeLabel('simplified', c.v, year) })),
    { v: 'standard', label: CONSUMPTION_LABELS.standard! },
  ];
}
// その年に効く方式。下書きの年は下書きの値、下書きに無い年は保存した行、指定が無ければプロファイル。
export function yearCtaxEffective(year: number, drafts: TaxYearDraft[], years: TaxYear[], profile: CtaxPick): CtaxPick {
  const d = drafts.find((x) => x.year === year);
  const v = d ? parseYearCtaxValue(d.ctax) : (years.find((r) => r.year === year) ?? { consumption_mode: null, simplified_class: null });
  return v.consumption_mode === null ? profile : { mode: v.consumption_mode, cls: v.simplified_class };
}
// 簡易課税の区分ごとの納める割合（売上税額に対する %。100 − みなし仕入率）。
const SIMPLIFIED_PAY_PCT: Record<number, number> = { 1: 10, 2: 20, 3: 30, 4: 40, 5: 50, 6: 60 };
// 年の欄の下に出す注記。cur はその年、prev は前の年に効く方式。
export function yearCtaxNotes(year: number, cur: CtaxPick, prev: CtaxPick): string[] {
  const out: string[] = [];
  const pct = specialPayPct(year);
  if (cur.mode === 'special20' && pct === null) out.push(SPECIAL20_EXPIRED);
  if (cur.mode === 'special20' && pct === 30) {
    out.push(`3割特例（売上税額の30%）で計算します。2年前（${year - 2}年）の課税売上が1,000万円を超える年は使えません。`);
  }
  if (cur.mode === 'simplified') {
    const afterSpecial = prev.mode === 'special20' && year - 1 <= SPECIAL30_LAST_YEAR;
    if (afterSpecial) {
      out.push(
        `前の年分に2割・3割特例を使っていれば、簡易課税制度選択届出書は${year}年分の確定申告の期限（${year + 1}年3月31日。土日なら翌月曜）までに出せば、${year}年分から簡易課税にできます。簡易課税は2年続ける必要があります。`,
      );
    } else if (prev.mode !== 'simplified') {
      out.push(`${year}年分から簡易課税にするには、${year - 1}年12月31日までに簡易課税制度選択届出書を出す必要があります。`);
    }
    if (pct === 30 && cur.cls !== null && cur.cls >= 4) {
      out.push(`3割特例は売上税額の30%、簡易課税 第${cur.cls}種は${SIMPLIFIED_PAY_PCT[cur.cls]}%です。3割特例は2年前（${year - 2}年）の課税売上が1,000万円以下の年だけ使えます。`);
    }
  }
  return out;
}

// placeholders: 確定の年に見込みの行（売上・経費だけ）が残っているときの所得欄の注記。
// ctax: 消費税の方式の select の値（yearCtaxValue。'' は基本の設定）。
export type TaxYearDraft = {
  year: number;
  kind: TaxYearKind;
  values: Partial<Record<TaxYearField, string>>;
  ctax: string;
  placeholders?: Partial<Record<TaxYearField, string>>;
};
export const ESTIMATE_KEPT = '見込みの値（売上 − 経費）のまま';
const fieldsOf = (kind: TaxYearKind) => [...(kind === 'actual' ? ACTUAL_FIELDS : ESTIMATE_FIELDS), ...SALARY_FIELDS];

// 今年の前年は確定、今年から 3 年は見込み。
export function taxYearDrafts(years: TaxYear[], today: string): TaxYearDraft[] {
  const y = Number(today.slice(0, 4));
  return [y - 1, y, y + 1, y + 2].map((year) => {
    const kind: TaxYearKind = year < y ? 'actual' : 'estimate';
    const row = years.find((r) => r.year === year);
    const values = Object.fromEntries(fieldsOf(kind).map((f) => [f.k, row?.[f.k] == null ? '' : String(row[f.k])]));
    const ctax = yearCtaxValue(row);
    const kept = kind === 'actual' && row && row.business_income === null && row.revenue !== null && row.expenses !== null;
    return kept ? { year, kind, values, ctax, placeholders: { business_income: ESTIMATE_KEPT } } : { year, kind, values, ctax };
  });
}

// 変えた年の本文（PUT /api/tax の years に入れる）。だめな値があれば理由の文。まだ無い年で全部空欄なら送らない（前の年を繰り越す）。
// 年が替わって見込みの行が確定の年に来ても、確定の欄に値を入れるまでは kind を変えない（何もしなければ送らない）。
export function taxYearBodies(drafts: TaxYearDraft[], years: TaxYear[]): { year: number; body: Record<string, unknown> }[] | string {
  const out: { year: number; body: Record<string, unknown> }[] = [];
  for (const d of drafts) {
    const row = years.find((r) => r.year === d.year);
    const body: Record<string, unknown> = {};
    let changed = false;
    let any = false;
    for (const f of fieldsOf(d.kind)) {
      const v = parseAmount(d.values[f.k] ?? '', f.k === 'business_income');
      if (v === undefined) return `${d.year}年の「${f.label}」は整数で入れてください。`;
      body[f.k] = v;
      if (v !== null) any = true;
      if ((row?.[f.k] ?? null) !== v) changed = true;
    }
    // 給与の欄はサーバー（sync.ts）と同じ検査を先にする（サーバーの 400 には年が入らないので、ここで年つきで止める）。
    const salaryError = taxSalaryError(d.year, body);
    if (salaryError) return salaryError;
    // 消費税の方式（両方 null で上書きを消す）。方式だけを選んだまだ無い年も送る。kind の判定（any）には数えない。
    const ctax = parseYearCtaxValue(d.ctax ?? '');
    body.consumption_mode = ctax.consumption_mode;
    body.simplified_class = ctax.simplified_class;
    if ((row?.consumption_mode ?? null) !== ctax.consumption_mode || (row?.simplified_class ?? null) !== ctax.simplified_class) changed = true;
    if (!row && !any && ctax.consumption_mode === null) continue;
    if (changed) out.push({ year: d.year, body: { kind: !row || any ? d.kind : row.kind, ...body } });
  }
  return out;
}

// 給与の 4 欄の組み合わせの検査（サーバーの invalid_salary_after_deduction・salary_income_required と同じ条件）。良ければ null。
function taxSalaryError(year: number, b: Record<string, unknown>): string | null {
  const income = b.salary_income as number | null | undefined;
  const after = b.salary_after_deduction as number | null | undefined;
  if (income != null && after != null && after > income) return `${year}年の「給与所得控除後の金額」は「支払金額」以下で入れてください。`;
  if ((b.salary_withheld_tax != null || b.salary_social_insurance != null) && income == null && after == null) {
    return `${year}年の「源泉徴収税額」「社会保険料等の金額」を入れるときは、「支払金額」か「給与所得控除後の金額」も入れてください。`;
  }
  return null;
}

export function taxWarningText(w: TaxWarning): string {
  switch (w.kind) {
    case 'tax_profile_missing':
      return '設定がまだ無いので作っていません。';
    case 'consumption_tax_mode_unset':
      return '消費税は未反映です。';
    case 'special20_expired':
      return SPECIAL20_EXPIRED;
    case 'special_base_over_10m':
      return `${w.year}年分は2割・3割特例を使えない見込みです（基準期間の${w.base_year}年の課税売上が1,000万円を超えています）。簡易課税か本則を選んでください。今は特例のまま計算しています。`;
    case 'simplified_class_missing':
      return SIMPLIFIED_CLASS_MISSING;
    case 'revenue_missing':
      return revenueMissing(w.year);
    case 'income_missing':
      return `${w.year}年の所得が無い分は作っていません。`;
    case 'income_tax_refund':
      return `${w.year}年分の所得税は約${yen(w.amount)}円の還付見込み（入金予定には入れていません）。`;
    case 'pinned_withdrawn':
      return '計算から外れた手直しの項目を残しています。';
    case 'possible_duplicate':
      return '似た予定が台帳にあります。重なりを確かめてください。';
  }
}

// PUT /api/tax の本文: プロファイルは今の値から変えた列だけ、年は変えた年だけ。まだプロファイルが無ければ全部の列を送る（作る）。
// 何も変えていなければ null（送らない）。だめな値があれば理由の文。
export function taxSaveBody(
  draft: TaxProfileDraft,
  drafts: TaxYearDraft[],
  data: Pick<TaxProfileResponse, 'profile' | 'years'>,
): { profile?: Record<string, unknown>; years?: Record<string, unknown>[] } | null | string {
  const body = taxProfileBody(draft);
  if (typeof body === 'string') return body;
  const ys = taxYearBodies(drafts, data.years);
  if (typeof ys === 'string') return ys;
  const cur = data.profile as Record<string, unknown> | null;
  const profile = cur ? Object.fromEntries(Object.entries(body).filter(([k, v]) => JSON.stringify(cur[k] ?? null) !== JSON.stringify(v))) : body;
  const out: { profile?: Record<string, unknown>; years?: Record<string, unknown>[] } = {};
  // 方式を簡易課税から変えたら、事業区分の null も必ず送る。
  if ('consumption_mode' in profile && body.consumption_mode !== 'simplified') profile.simplified_class = null;
  if (Object.keys(profile).length > 0) out.profile = profile;
  if (ys.length > 0) out.years = ys.map((y) => ({ year: y.year, ...y.body }));
  return out.profile || out.years ? out : null;
}

// 保存・再計算の結果の 1 行（件数と警告）。
export function runText(run: RunSummary, head: string): string {
  const pinned = run.skipped_pinned.length;
  const warns = [...new Set(run.warnings.map(taxWarningText))];
  return [`${head}予定は作成 ${run.created}・更新 ${run.updated}・停止 ${run.deactivated}件`, pinned > 0 ? `（手直しの${pinned}件はそのまま）` : '', '。', ...warns].join('');
}

// ---- 税の試算（POST /api/tax/simulate、src/cashflow/tax/simulate.ts。同じ売上が続いた年の 1 年分。何も保存しない） ----

export type TaxSimKind = 'income_tax' | 'resident' | 'nhi' | 'pension' | 'biz_tax' | 'ctax';
export type TaxSimAmount = { kind: TaxSimKind; year: number; basis: 'year' | 'fiscal_year'; amount: number; lines: { label: string; amount: number }[] };
export type CtaxReason = 'over_10m' | 'over_50m' | 'special20_expired' | 'revenue_missing';
export type CtaxCompareRow = {
  mode: Exclude<ConsumptionMode, 'unset'>;
  simplified_class: number | null;
  available: boolean;
  reason: CtaxReason | null;
  // available=false の行は null。
  tax: number | null;
  take_home: number | null;
  notes: string[];
};
export type TaxSimWarning =
  | TaxWarning
  | { kind: 'selected_mode_unavailable'; mode: Exclude<ConsumptionMode, 'unset'>; reason: CtaxReason }
  // プロファイルの方式がその年に使えないので、既定の方式（簡易課税 or 本則）で計算した。方式を選べば出ない。
  | { kind: 'mode_defaulted'; from: Exclude<ConsumptionMode, 'unset'>; to: 'simplified' | 'standard'; simplified_class: number | null }
  | { kind: 'rates_assumed'; year: number; latest: number };
export type TaxSimResponse = {
  year: number;
  inputs: {
    revenue: number | null;
    expenses: number;
    business_income: number | null;
    taxable_purchases: number;
    ideco: number;
    kyosai: number;
    other_deductions: number;
    revenue_includes_tax: boolean;
    blue_return: BlueReturn;
    consumption_mode: ConsumptionMode;
    simplified_class: number | null;
    // revenue・expenses は 'body' / 'tax_years:<年>' / 'default'。consumption_mode は 'profile' / 'body' / 'defaulted'。
    source: Record<string, string>;
  };
  income: { pre_blue: number; business_income: number };
  // 常に 6 要素（所得税・住民税・国保・国民年金・個人事業税・消費税の順）。
  amounts: TaxSimAmount[];
  total: number;
  cash_profit: number;
  take_home: number;
  free_cash: number;
  effective_rate: number | null;
  marginal: { delta: number; total_increase: number; take_home_increase: number; rate: number };
  deductions: { ideco: number; kyosai: number; saving: number };
  // 常に 9 要素（exempt・special20・simplified 1〜6・standard）。
  ctax_compare: CtaxCompareRow[];
  best: { mode: Exclude<ConsumptionMode, 'unset'>; simplified_class: number | null } | null;
  warnings: TaxSimWarning[];
  assumptions: string[];
};

export const TAX_SIM_LABELS: Record<TaxSimKind, string> = { income_tax: '所得税', resident: '住民税', nhi: '国保', pension: '国民年金', biz_tax: '個人事業税', ctax: '消費税' };
// 比較表で簡易課税の区分が入力にもプロファイルにも無いときの区分（第 5 種 サービス）。
export const SIM_DEFAULT_CLASS = 5;
export const SIM_STEP_MAN = 100;
export const SIM_DEBOUNCE_MS = 300;
export const SIM_NOTE = '同じ売上が続いた年の概算。給与など他の所得・医療費控除等は入れていない。';

// 円 → 入力欄の万円（整数に丸める）。
export const toManInput = (n: number) => String(Math.round(n / 10000));
// 入力欄の万円 → 円。空は null、だめ（負・小数・文字）なら undefined。
export function parseMan(s: string): number | null | undefined {
  const v = parseAmount(s);
  return v === null || v === undefined ? v : v * 10000;
}
// 「−100 万」「+100 万」: 万円の欄に足す。読めない・空は 0 から。0 未満にはしない。
export function stepMan(s: string, delta: number): string {
  const v = parseAmount(s);
  return String(Math.max(0, (typeof v === 'number' ? v : 0) + delta));
}
// 「123.4万」。万円・小数 1 桁。負は「−」。
export function simMan(n: number): string {
  const s = (Math.abs(n) / 10000).toFixed(1);
  return `${n < 0 && s !== '0.0' ? '−' : ''}${s}万`;
}
// 「27.5%」。null は「—」。
export const simPct = (r: number | null) => (r === null ? '—' : `${(Math.round(r * 1000) / 10).toFixed(1)}%`);

// 試算の入力（万円の文字列）。'' は既定（売上・経費は保存した年の値、課税仕入は経費と同じ、掛金は 0。方式・区分はプロファイル）。
export type TaxSimForm = {
  year: string;
  revenue: string;
  expenses: string;
  purchases: string;
  ideco: string;
  kyosai: string;
  mode: ConsumptionMode | '';
  cls: string;
};
// 年も空（最初は本文なしで呼び、サーバーの既定 = 翌年を使う）。
export const emptySimForm = (): TaxSimForm => ({
  year: '',
  revenue: '',
  expenses: '',
  purchases: '',
  ideco: '',
  kyosai: '',
  mode: '',
  cls: '',
});
// 年のセレクト: 今年・翌年・翌々年。
export const simYears = (today: string) => [0, 1, 2].map((d) => Number(today.slice(0, 4)) + d);

// 最初に読めた応答で、空の欄を埋める（課税仕入は経費と同じなら空のまま。掛金は 0 なら空のまま）。
export function seedSimForm(f: TaxSimForm, r: TaxSimResponse): TaxSimForm {
  const i = r.inputs;
  const fill = (cur: string, v: string) => (cur === '' ? v : cur);
  return {
    year: fill(f.year, String(r.year)),
    revenue: fill(f.revenue, i.revenue === null ? '' : toManInput(i.revenue)),
    expenses: fill(f.expenses, toManInput(i.expenses)),
    purchases: fill(f.purchases, i.taxable_purchases === i.expenses ? '' : toManInput(i.taxable_purchases)),
    ideco: fill(f.ideco, i.ideco > 0 ? toManInput(i.ideco) : ''),
    kyosai: fill(f.kyosai, i.kyosai > 0 ? toManInput(i.kyosai) : ''),
    mode: f.mode === '' ? i.consumption_mode : f.mode,
    cls: fill(f.cls, i.simplified_class === null ? '' : String(i.simplified_class)),
  };
}

const SIM_FIELDS: readonly { k: 'revenue' | 'expenses' | 'purchases' | 'ideco' | 'kyosai'; key: string; label: string }[] = [
  { k: 'revenue', key: 'revenue', label: '売上' },
  { k: 'expenses', key: 'expenses', label: '経費' },
  { k: 'purchases', key: 'taxable_purchases', label: '本則の課税仕入' },
  { k: 'ideco', key: 'ideco', label: 'iDeCo' },
  { k: 'kyosai', key: 'kyosai', label: '小規模企業共済' },
];
// POST /api/tax/simulate の本文。空の欄は送らない（既定）。方式を選んでいればプロファイルを上書き（区分は簡易課税のときだけ）。だめなら理由の文。
export function taxSimBody(f: TaxSimForm): Record<string, unknown> | string {
  const body: Record<string, unknown> = f.year === '' ? {} : { year: Number(f.year) };
  for (const x of SIM_FIELDS) {
    const v = parseMan(f[x.k]);
    if (v === undefined) return `「${x.label}」は0以上の整数（万円）で入れてください。`;
    if (v !== null) body[x.key] = v;
  }
  if (f.mode !== '') body.profile = { consumption_mode: f.mode, ...(f.mode === 'simplified' && f.cls !== '' ? { simplified_class: Number(f.cls) } : {}) };
  return body;
}

// 負担の表の行: 「所得税（2027 年分）」「住民税（2028 年度）」。個人事業税は 0 なら出さない。
export function simAmountRows(amounts: TaxSimAmount[]): { kind: TaxSimKind; label: string; amount: number }[] {
  return amounts
    .filter((a) => a.kind !== 'biz_tax' || a.amount !== 0)
    .map((a) => ({ kind: a.kind, label: `${TAX_SIM_LABELS[a.kind]}（${a.year}年${a.basis === 'year' ? '分' : '度'}）`, amount: a.amount }));
}

// 「+100万で手取り +62.3万（負担率 37.7%）」。
export const marginalText = (m: TaxSimResponse['marginal']) =>
  `+${man(m.delta)}で手取り ${m.take_home_increase > 0 ? '+' : ''}${simMan(m.take_home_increase)}（負担率 ${simPct(m.rate)}）`;

// 方式の比較の画面の行: 2 割特例 / 簡易（区分）/ 本則（概算）。免税は出さない（インボイス登録済みのため。API は返す）。
// 簡易の区分は 入力の区分 → プロファイルの区分 → 第 5 種 の順。
export function simCompareRows(rows: CtaxCompareRow[], inputClass: number | null, profileClass: number | null): CtaxCompareRow[] {
  const cls = inputClass ?? profileClass ?? SIM_DEFAULT_CLASS;
  const pick = (mode: CtaxCompareRow['mode'], c: number | null = null) => rows.find((r) => r.mode === mode && (c === null || r.simplified_class === c));
  return [pick('special20'), pick('simplified', cls), pick('standard')].filter((r): r is CtaxCompareRow => r !== undefined);
}
// year は試算の年（special20 の行を 2 割特例 / 3 割特例で出す）。
export function ctaxRowLabel(r: CtaxCompareRow, year?: number): string {
  if (r.mode === 'simplified') return `簡易（第${r.simplified_class}種）`;
  if (r.mode === 'standard') return '本則（概算）';
  return consumptionModeLabel(r.mode, null, year);
}
// 「最安」の行: 表示する行（simCompareRows の結果）のうち、使えて消費税が最小の行。同額なら前の行（2 割特例 → 簡易 → 本則）。
// API の best は簡易の全区分から選ぶので使わない。使える行が無ければ null。
export function bestRow(rows: CtaxCompareRow[]): CtaxCompareRow | null {
  let best: CtaxCompareRow | null = null;
  for (const r of rows) if (r.available && r.tax !== null && (best === null || r.tax < best.tax!)) best = r;
  return best;
}

// 方式が使えない理由。
export const CTAX_REASON_TEXT: Record<CtaxReason, string> = {
  special20_expired: `${SPECIAL30_LAST_YEAR}年分まで`,
  over_10m: '売上1,000万超',
  over_50m: '売上5,000万超',
  revenue_missing: '売上が未入力',
};
export const ctaxReasonText = (r: CtaxReason) => CTAX_REASON_TEXT[r] ?? r;

// year は試算の年（mode_defaulted の理由を分けるのに使う）。
export function simWarningText(w: TaxSimWarning, year?: number): string {
  switch (w.kind) {
    case 'consumption_tax_mode_unset':
      return '消費税の方式が未設定なので、消費税は0円で計算しています。';
    case 'simplified_class_missing':
      return '簡易課税の事業区分が未選択なので、消費税は0円で計算しています。';
    case 'revenue_missing':
      return '売上が無いので消費税は計算していません。';
    case 'selected_mode_unavailable':
      // 2 割特例の期限切れはエンジンが消費税を作らない（0 円）。売上の上限超えはその方式のまま計算する。
      return `選んだ方式（${CONSUMPTION_LABELS[w.mode] ?? w.mode}）は使えない条件です（${ctaxReasonText(w.reason)}）。${
        w.reason === 'special20_expired' ? '消費税は0円で計算しています。' : '消費税はその方式のまま計算しています。'
      }`;
    case 'mode_defaulted': {
      // 2 割・3 割特例は期限切れか売上 1,000 万超、免税は売上 1,000 万超。
      const why =
        w.from === 'special20' && (year === undefined || year > SPECIAL30_LAST_YEAR)
          ? `2割・3割特例は${SPECIAL30_LAST_YEAR + 1}年分から使えないため`
          : '売上1,000万円超のため';
      return `${why}、${w.to === 'simplified' ? `簡易課税（第${w.simplified_class}種）` : '本則（概算）'}で計算しています。`;
    }
    case 'rates_assumed':
      return `${w.year}年の税率・料率はまだ無いので、${w.latest}年の値で計算しています。`;
    default:
      return taxWarningText(w);
  }
}
const ASSUMPTION_TEXT: Record<string, string> = { pension_prepay24_as_prepay12: '国民年金の2年前納は、1年前納として計算しています。' };
// 結果の上に 1 行ずつ出す文（警告と、該当する前提。同じ文はまとめる）。
export function simNotices(r: Pick<TaxSimResponse, 'year' | 'warnings' | 'assumptions'>): string[] {
  return [...new Set([...r.warnings.map((w) => simWarningText(w, r.year)), ...r.assumptions.flatMap((a) => (ASSUMPTION_TEXT[a] ? [ASSUMPTION_TEXT[a]] : []))])];
}

// ---- 照合・経費の一覧（docs/cashflow.md §16・§16.1。src/bank/match.ts・src/expenses/summary.ts） ----

export type ReceiptStatus = 'matched' | 'pending_review' | 'candidate' | 'waiting';
export const RECEIPT_LABELS: Record<ReceiptStatus, string> = { matched: '領収書あり', pending_review: '確認待ち', candidate: '候補あり', waiting: '領収書待ち' };
// 明細の行の領収書の状態。経費は 4 つの状態、それ以外は領収書が紐付いていれば「領収書あり」。todo は手を打つもの（印にする）。
export function receiptMark(t: Txn): { label: string; todo: boolean } | null {
  if (t.receipt) return { label: RECEIPT_LABELS[t.receipt], todo: t.receipt !== 'matched' };
  return t.tag === 'unset' && t.receipt_hint ? { label: RECEIPT_LABELS.matched, todo: false } : null;
}

// GET /api/bank_txns/:id/matches
export type DocBrief = { id: string; status: string; kind: string; source: string; txn_date: string | null; amount: number | null; vendor: string | null; thumbnail_url: string | null };
export type MatchLink = { bank_txn_id: string; document_id: string; state: string; actor: string; score: number | null; created_at: string; document: DocBrief };
export type MatchCandidate = { document_id: string; score: number; date_diff: number; vendor_match: 0 | 1; document: DocBrief };
export type Matches = { links: MatchLink[]; candidates: MatchCandidate[] };
const DOC_DONE = ['approved', 'sent', 'verified'];
// 証憑の 1 行の文「相手・11/3・1,234 円」（無い値は飛ばす）と、確認前なら「確認前」。
export function docLine(d: DocBrief): string {
  return [d.vendor || '取引先なし', d.txn_date ? md(d.txn_date) : null, d.amount === null ? null : `${yen(d.amount)}円`, DOC_DONE.includes(d.status) ? null : '確認前'].filter(Boolean).join('・');
}

// GET /api/expenses
export type ExpenseVendor = { vendor_key: string | null; label: string; count: number; amount: number; waiting_count: number; category: string | null };
export type Expenses = {
  from: string;
  to: string;
  total: { amount: number; count: number; waiting_count: number; waiting_amount: number };
  months: { month: string; amount: number; count: number; waiting_count: number }[];
  vendors: ExpenseVendor[];
};
// 領収書待ちで開いたときの期間（ホームの件数と同じ、今月を含む直近 12 か月）。YYYY-MM。
export const EXPENSES_YEAR_MONTHS = 12;
export const expensesYear = (today: string) => ({ from: addMonth(today.slice(0, 7), -(EXPENSES_YEAR_MONTHS - 1)), to: today.slice(0, 7) });
// month が null なら直近 12 か月。
export const expensesUrl = (month: string | null, today = '') => {
  if (month) return `/api/expenses?month=${month}`;
  const y = expensesYear(today);
  return `/api/expenses?from=${y.from}&to=${y.to}`;
};
export const waitingText = (n: number, amount?: number) => (n > 0 ? `領収書待ち ${n}件${amount === undefined ? '' : ` / ${yen(amount)}円`}` : '領収書待ちはありません');
// 「領収書待ちだけ」なら待ちのある相手だけ。
export const expenseVendors = (vs: ExpenseVendor[], waitingOnly: boolean) => (waitingOnly ? vs.filter((v) => v.waiting_count > 0) : vs);
// 相手の行から明細へ移るときの絞り込み（month が null なら直近 12 か月）。「その他」（vendor_key = null）は相手で絞れないので null。
export function vendorFilter(v: ExpenseVendor, month: string | null, waitingOnly: boolean): Partial<TxnFilter> | null {
  if (v.vendor_key === null) return null;
  return { ...(month ? { period: 'month' as const, month } : { period: 'year' as const }), tag: 'business', side: 'expense', excluded: '0', vendorKey: v.vendor_key, vendorLabel: v.label, ...(waitingOnly ? { receipt: 'waiting' as const } : {}) };
}
// 明細の上の 4 つの絞り込み。期間・口座・カテゴリ・検索は変えずに、タグと経費の条件だけを差し替える。件数を数えるときも同じ関数で作る。
export type Quick = 'all' | 'unset' | 'expense' | 'waiting';
export const QUICK_LABELS: Record<Quick, string> = { all: 'すべて', unset: '未設定', expense: '経費', waiting: '領収書待ち' };
export const QUICKS = Object.keys(QUICK_LABELS) as Quick[];
export function quickFilter(f: TxnFilter, k: Quick): TxnFilter {
  const base: TxnFilter = { ...f, tag: '', side: undefined, excluded: undefined, vendorKey: undefined, vendorLabel: undefined, receipt: undefined, pillLabel: undefined };
  if (k === 'all') return base;
  if (k === 'unset') return { ...base, tag: 'unset' };
  return { ...base, tag: 'business', side: 'expense', excluded: '0', ...(k === 'waiting' ? { receipt: 'waiting' as const } : {}) };
}
// 今の絞り込みが 4 つのどれか（相手・分析から来た条件などで、どれでもなければ null）。
export function quickOf(f: TxnFilter): Quick | null {
  if (f.vendorKey || f.pillLabel) return null;
  const same = (g: TxnFilter) => f.tag === g.tag && f.side === g.side && f.receipt === g.receipt && (f.excluded ?? '') === (g.excluded ?? '');
  return QUICKS.find((k) => same(quickFilter(f, k))) ?? null;
}

// ---- 明細の編集欄 ----

export type EditDraft = { tag: Tag; category: string | null; rule: boolean };
export const draftOfTxn = (t: Txn): EditDraft => ({ tag: t.tag, category: t.category, rule: false });
export const sameDraft = (a: EditDraft, b: EditDraft) => a.tag === b.tag && a.category === b.category && a.rule === b.rule;
// 保存に足りないもの（主ボタンの文言と、移る先の欄）。揃っていれば null。
export function draftGuide(d: EditDraft): { text: string; field: 'tag' | 'category' } | null {
  if (d.tag === 'unset') return { text: '事業か私用を選んでください', field: 'tag' };
  return d.category === null ? { text: 'カテゴリを選んでください', field: 'category' } : null;
}
export const saveFailText = (status: number, body?: unknown) =>
  status === 0 ? '明細を保存できませんでした。通信環境を確認してもう一度保存してください。' : `明細を保存できませんでした。${failText(status, body).replace('処理できませんでした。', '')}`;

// 経費の一覧から来た絞り込みの見出し「経費・相手・待ちだけ」。経費の絞り込みでなければ null。
export function expenseFilterText(f: TxnFilter): string | null {
  if (!f.vendorKey && !f.receipt && !f.side && !f.excluded) return null;
  if (f.pillLabel) return f.pillLabel;
  return ['経費', f.vendorLabel || f.vendorKey || null, f.receipt ? `${RECEIPT_LABELS[f.receipt]}だけ` : null].filter(Boolean).join('・');
}
// 紐付け・解除の後に読み直した照合（GET /api/bank_txns/:id/matches）で行の receipt・receipt_hint を差し替える（match.ts と同じ決め方）。
// receipt の無い明細（経費でない・古いサーバー）は receipt_hint だけ。
export function applyMatches(t: Txn, m: Matches): Txn {
  const last = m.links.reduce<MatchLink | null>((a, l) => (!a || l.created_at > a.created_at ? l : a), null);
  const receipt_hint = last && t.tag !== 'private' ? { document_id: last.document_id, status: last.document.status } : null;
  if (!t.receipt) return { ...t, receipt_hint };
  const receipt: ReceiptStatus = m.links.length
    ? m.links.some((l) => DOC_DONE.includes(l.document.status))
      ? 'matched'
      : 'pending_review'
    : m.candidates.length
      ? 'candidate'
      : 'waiting';
  // mail_hint は待ち・候補の明細だけに付く（match.ts）。紐付いたら消す。
  const mail_hint = receipt === 'candidate' || receipt === 'waiting' ? (t.mail_hint ?? null) : null;
  return { ...t, receipt, receipt_hint, mail_hint };
}
// シートの「証憑」の段の 1 行（mail_hint）。「注文 #… の確認メールあり（11/3、example.com）→ …」。
export function mailHintText(h: MailHint): string {
  const meta = [h.received_on ? md(h.received_on) : null, h.from_domain].filter(Boolean).join('、');
  return `${h.order_ref ? `注文 #${h.order_ref}の` : '注文の'}確認メールあり${meta ? `（${meta}）` : ''}→ 注文履歴から領収書を保存して共有シートで入れてください。`;
}
// 紐付けの警告（POST /api/bank_txns/:id/matches の warnings。拒否はされない）。
export const MATCH_WARNINGS: Record<string, string> = { amount_mismatch: '金額が明細と違います', date_out_of_window: '日付が離れています' };
export const linkedText = (warnings: string[]) => (warnings.length ? `紐付けました（${warnings.map((w) => MATCH_WARNINGS[w] ?? w).join('・')}）。` : '');

// ---- メールの取り込み（docs/cashflow.md §17。GET /api/mail/status・GET /api/mail/messages・POST /api/mail/sync、src/web/routes/mail.ts） ----

export type MailAccount = { id: string; label: string; last_run_at: string | null; last_ok_at: string | null; last_error: string | null; reauth_required: boolean; attention_count: number };
export type MailStatus = { enabled: boolean; provider: string; accounts: MailAccount[] };
export type MailState = 'ingested' | 'body_only' | 'unsupported' | 'too_large' | 'error';
export type MailAttachmentResult = 'ingested' | 'duplicate' | 'unsupported' | 'too_large';
export type MailAttachment = { filename: string | null; result: MailAttachmentResult; document_id: string | null };
export type MailMessage = {
  id: string;
  account_id: string;
  received_on: string | null;
  from_domain: string | null;
  subject: string | null;
  state: MailState;
  error_reason: 'fetch_failed' | 'parse_failed' | null;
  attempts: number;
  attachments: MailAttachment[];
  hint: { txn_date: string | null; amount: number | null; vendor: string | null; order_ref: string | null } | null;
};
export type MailPage = { items: MailMessage[]; next_cursor: string | null };

// 要対応のメール（src/mail/status.ts の ATTENTION_SQL）。1 回に読む上限は API の最大（100）。
export const MAIL_ATTENTION_URL = '/api/mail/messages?state=attention&limit=100';
export const MAIL_STATE_LABELS: Record<MailState, string> = { ingested: '取り込み済み', body_only: '添付なし', unsupported: '未対応の形式', too_large: '大きすぎる', error: '失敗' };
export const MAIL_ERROR_LABELS: Record<NonNullable<MailMessage['error_reason']>, string> = { fetch_failed: '取得に失敗', parse_failed: '解析に失敗' };
export const MAIL_ATTACHMENT_LABELS: Record<MailAttachmentResult, string> = { ingested: '取り込み済み', duplicate: '取り込み済み（重複）', unsupported: '未対応の形式', too_large: '大きすぎる' };
// 要対応の件数の合計。取り込みが無効（enabled = false）か、読めなければ 0（何も出さない）。
export const mailAttention = (s: MailStatus | null | undefined) => (s?.enabled ? s.accounts.reduce((n, a) => n + a.attention_count, 0) : 0);
// 行の状態の文。error は理由と試した回数（「取得に失敗（3 回）」）。
export function mailStateText(m: MailMessage): string {
  if (m.state !== 'error') return MAIL_STATE_LABELS[m.state];
  return `${m.error_reason ? MAIL_ERROR_LABELS[m.error_reason] : MAIL_STATE_LABELS.error}（${m.attempts}回）`;
}
// 添付の 1 行「invoice.pdf: 未対応の形式」。
export const mailAttachmentText = (a: MailAttachment) => `${a.filename || '名前なし'}: ${MAIL_ATTACHMENT_LABELS[a.result] ?? a.result}`;
// POST /api/mail/sync の結果の文。どのアカウントも積まなければ「実行中か、10 分以内に実行済み」。409 は取り込みが無効。
export function mailSyncText(status: number, body: unknown): string {
  if (status === 409) return 'メールの取り込みは無効です（config.toml の [mail] enabled）。';
  if (status !== 200) return failText(status, body);
  const accounts = (body as { accounts?: { created?: boolean }[] } | null)?.accounts ?? [];
  return accounts.some((a) => a.created === true) ? '取り込みを始めました。しばらくしてから読み直してください。' : '実行中か、10分以内に実行済みです。';
}
