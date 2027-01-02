// 明細の絞り込みと一覧（描画だけ。hooks は使わない）。状態は Txns.tsx。
// 行は 1 つの部品で、スマホは「日付｜摘要・金額 / 分類・口座・領収書」の 2 段、PC は列の揃った表として CSS で並べ替える（style.css の .txn）。
// 印は手を打つもの（未設定・領収書待ちなど）だけに付け、その条件で絞り込んでいる間は繰り返さない。行を押すと編集欄、行頭のチェックは一括の選択。
import { Choice } from '../ui/Choice.tsx';
import { Icon } from '../ui/Icons.tsx';
import {
  categoryLabel,
  expenseFilterText,
  groupByMonth,
  KIND_LABELS,
  md,
  monthLabel,
  PERIOD_LABELS,
  PERIODS,
  periodText,
  QUICK_LABELS,
  quickFilter,
  quickOf,
  QUICKS,
  receiptMark,
  signedYen,
  TAG_LABELS,
  TAG_ORDER,
  TEXT_MAX,
  txnIncome,
  txnSummary,
  UNCATEGORIZED_QUERY,
  yen,
  type Account,
  type Categories,
  type Period,
  type Quick,
  type Txn,
  type TxnFilter,
} from './model.ts';
import { pressStarts } from './selection.ts';

// 未設定・領収書待ちの件数（読めていなければ空）。
export type QuickCounts = Partial<Record<Quick, string>>;

export function TxnFilters({
  f,
  q,
  expanded,
  counts,
  accounts,
  cats,
  onChange,
  onQ,
  onExpand,
}: {
  f: TxnFilter;
  // 検索欄の入力（確定したものは f.q）
  q: string;
  expanded: boolean;
  counts: QuickCounts;
  accounts: Account[];
  cats: Categories | null;
  onChange: (f: TxnFilter) => void;
  onQ: (q: string) => void;
  onExpand: (v: boolean) => void;
}) {
  const quick = quickOf(f);
  const exp = quick === null ? expenseFilterText(f) : null;
  const more = [f.accountId, f.category, quick === null ? f.tag : ''].filter((x) => x !== '').length;
  const other = f.period === 'month' ? (f.month ? monthLabel(f.month) : '') : f.period === 'year' ? '直近12か月' : f.period === 'range' ? f.rangeLabel : undefined;
  const clearQ = () => {
    onQ('');
    if (f.q) onChange({ ...f, q: '' });
  };
  return (
    <div class="filters">
      <form
        class="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          onChange({ ...f, q });
        }}
      >
        <Icon name="search" size={20} />
        <input class="field" type="search" enterkeyhint="search" placeholder="摘要で検索" aria-label="摘要で検索" maxLength={TEXT_MAX} value={q} onInput={(e) => onQ(e.currentTarget.value)} />
        {q !== '' && q === f.q ? (
          <button type="button" class="btn" onClick={clearQ}>
            検索をクリア
          </button>
        ) : (
          <button type="submit" class="btn">
            検索
          </button>
        )}
      </form>
      <Choice
        label="明細の絞り込み"
        options={QUICKS.map((k) => ({ value: k, label: counts[k] ? `${QUICK_LABELS[k]} ${counts[k]}件` : QUICK_LABELS[k] }))}
        value={quick}
        onChange={(k) => k !== quick && onChange(quickFilter(f, k))}
      />
      <div class="chips">
        <select class="field field-fit" aria-label="期間" value={f.period} onChange={(e) => onChange({ ...f, period: e.currentTarget.value as Period, month: undefined, range: undefined, rangeLabel: undefined })}>
          {PERIODS.map((p) => (
            <option key={p} value={p}>
              {p === 'all' ? '全期間' : PERIOD_LABELS[p]}
            </option>
          ))}
          {other && <option value={f.period}>{other}</option>}
        </select>
        <button type="button" class="btn" aria-expanded={expanded} aria-controls="txn-more" onClick={() => onExpand(!expanded)}>
          <Icon name="filter" size={18} />
          口座・カテゴリ{more ? `（${more}）` : ''}
        </button>
        {exp && (
          <button type="button" class="chip" aria-pressed="true" aria-label={`${exp}。押すと外す`} onClick={() => onChange(quickFilter(f, 'all'))}>
            {exp}
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      {expanded && (
        <div class="grid-2" id="txn-more">
          <select class="field" aria-label="口座" value={f.accountId} onChange={(e) => onChange({ ...f, accountId: e.currentTarget.value })}>
            <option value="">口座: すべて</option>
            {accounts
              .filter((a) => a.active)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
          <select class="field" aria-label="カテゴリ" value={f.category} onChange={(e) => onChange({ ...f, category: e.currentTarget.value })}>
            <option value="">カテゴリ: すべて</option>
            <option value={UNCATEGORIZED_QUERY}>{categoryLabel(cats, null)}</option>
            {(cats?.items ?? [])
              .filter((c) => !c.archived || c.id === f.category)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
          </select>
          <select class="field" aria-label="事業 / 私用" value={f.tag} onChange={(e) => onChange({ ...quickFilter(f, 'all'), tag: e.currentTarget.value as TxnFilter['tag'] })}>
            <option value="">事業 / 私用: すべて</option>
            {TAG_ORDER.map((t) => (
              <option key={t} value={t}>
                {TAG_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}

// 選択モード（#74 PR4）。wide は PC 幅（行頭に常にチェック）、selecting は選択中（スマホは行頭にチェックを出す）。
export type ListSelect = { wide: boolean; selecting: boolean; ids: ReadonlySet<string> };
// 長押しの配線（スマホだけ。selection.ts の longPress）。
export type RowPress = { down: (id: string, x: number, y: number) => void; move: (x: number, y: number) => void; up: () => void };

function TxnRow({
  t,
  cats,
  quick,
  current,
  sel,
  press,
  onOpen,
  onCheck,
}: {
  t: Txn;
  cats: Categories | null;
  quick: Quick | null;
  current: boolean;
  sel?: ListSelect;
  press?: RowPress;
  onOpen: (t: Txn) => void;
  onCheck?: (t: Txn, shift: boolean) => void;
}) {
  const mark = receiptMark(t);
  const check = sel !== undefined && (sel.wide || sel.selecting);
  const on = sel?.ids.has(t.id) === true;
  const business = quick === 'expense' || quick === 'waiting';
  return (
    <li class={['txn', on && 'txn-on', t.excluded && 'txn-off'].filter(Boolean).join(' ')}>
      {check && (
        <span class="check" onClick={(e) => onCheck?.(t, e.shiftKey)}>
          <input type="checkbox" checked={on} aria-label={`選ぶ: ${t.description}`} />
        </span>
      )}
      <button
        type="button"
        class="txn-row"
        data-txn={t.id}
        aria-current={current ? 'true' : undefined}
        onClick={() => onOpen(t)}
        onPointerDown={press ? (e) => pressStarts(e) && press.down(t.id, e.clientX, e.clientY) : undefined}
        onPointerMove={press ? (e) => press.move(e.clientX, e.clientY) : undefined}
        onPointerUp={press?.up}
        onPointerCancel={press?.up}
        onPointerLeave={press?.up}
        onContextMenu={press ? (e) => e.preventDefault() : undefined}
      >
        <span class="txn-date">{md(t.txn_date)}</span>
        <span class="txn-name">{t.description}</span>
        <span class="txn-acct">{t.account_name}</span>
        <span class={t.exclusion_reason === 'breakdown' ? 'txn-kind txn-breakdown' : 'txn-kind'}>
          {t.exclusion_reason === 'breakdown' ? (
            <span>カード照合待ち（集計外）</span>
          ) : t.excluded ? (
            <span>{t.transfer_kind ? KIND_LABELS[t.transfer_kind] : ''}（集計外）</span>
          ) : (
            <>
              {t.tag === 'unset' ? quick !== 'unset' && <span class="badge">未設定</span> : !business && <span>{TAG_LABELS[t.tag]}</span>}
              {(t.tag !== 'unset' || t.category !== null) && <span>{categoryLabel(cats, t.category)}</span>}
            </>
          )}
        </span>
        <span class="txn-receipt">{mark && !(quick === 'waiting' && t.receipt === 'waiting') && <span class={mark.todo ? 'badge' : undefined}>{mark.label}</span>}</span>
        <span class={t.side === 'income' && !t.excluded ? 'amount income' : 'amount'}>{signedYen(t.side, t.amount)}</span>
      </button>
    </li>
  );
}

export function TxnList({
  items,
  f,
  today,
  more,
  cats,
  openId,
  sel,
  press,
  onOpen,
  onCheck,
}: {
  items: Txn[];
  f: TxnFilter;
  today: string;
  more: boolean;
  cats: Categories | null;
  // 編集欄で開いている明細
  openId?: string;
  // 選択モード（無ければチェックを出さない）
  sel?: ListSelect;
  press?: RowPress;
  onOpen: (t: Txn) => void;
  onCheck?: (t: Txn, shift: boolean) => void;
}) {
  const sum = txnSummary(items);
  const quick = quickOf(f);
  const months = groupByMonth(items);
  return (
    <>
      <p class="sumline">
        <span>
          {periodText(f, today)}・{sum.count}
          {more ? '+' : ''}件
        </span>
        <span>
          支出 <b>{yen(sum.expense)}円</b>・収入 <b>{yen(txnIncome(items))}円</b>
          {more ? '（読み込んだ分）' : ''}
        </span>
      </p>
      {months.map((g) => (
        <section key={g.month} aria-label={monthLabel(g.month)}>
          {months.length > 1 && <h2 class="month-head">{monthLabel(g.month)}</h2>}
          <ul class="txns">
            {g.items.map((t) => (
              <TxnRow key={t.id} t={t} cats={cats} quick={quick} current={t.id === openId} sel={sel} press={press} onOpen={onOpen} onCheck={onCheck} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
