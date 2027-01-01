// 経費の一覧（docs/cashflow.md §16.1、GET /api/expenses?month）。上で月を切り替える（既定は今月、今月より先へは進めない）。
// ホームの「領収書待ち」から来たとき（initialWaiting）は直近 12 か月（今月を含む）で読み、「今月だけにする」で単月に戻す。
// 合計（経費・件数・領収書待ち）→「領収書待ちだけ」→ 相手ごとの行（件数・金額・待ち・カテゴリ）。行を押すとその月・その相手の明細へ
// （tag=business・side=expense・excluded=0・vendor_key。待ちだけのときは receipt=waiting も）。行の表示と操作は明細に任せ、ここは合計だけ。
// 「その他」（上位 50 の外。vendor_key = null）は相手で絞れないので押せない。月を速く切り替えたときは連番で古い応答を捨てる。
import { useEffect, useRef, useState } from 'preact/hooks';
import { getJson } from '../api.ts';
import { Icon } from '../ui/Icons.tsx';
import { categoryLabel, expensesUrl, expensesYear, expenseVendors, failText, vendorFilter, waitingText, yen, type Categories, type Expenses as ExpensesData, type ExpenseVendor, type TxnFilter } from './model.ts';
import { ScreenHead } from '../ui/Head.tsx';
import type { Go } from '../nav/route.ts';
import { MonthBar } from './Monthly.tsx';

// 待ちだけで絞っている間は、全部の行に付く「待ち」の印を平文にする。
function VendorRow({ v, cats, waitingOnly, onOpen }: { v: ExpenseVendor; cats: Categories | null; waitingOnly: boolean; onOpen: (() => void) | null }) {
  const body = (
    <>
      <span class="menu-text">
        <span class="line-name">{v.label}</span>
        <span class="sub">
          {v.count}件{v.category ? `・${categoryLabel(cats, v.category)}` : ''}
        </span>
      </span>
      {v.waiting_count > 0 && (waitingOnly ? v.waiting_count !== v.count && <span class="sub">待ち {v.waiting_count}件</span> : <span class="badge">領収書待ち {v.waiting_count}件</span>)}
      <span class="amount">{yen(v.amount)}</span>
      {onOpen && <Icon name="next" size={18} />}
    </>
  );
  return (
    <li>
      {onOpen ? (
        <button type="button" class="menu-row" onClick={onOpen}>
          {body}
        </button>
      ) : (
        <div class="menu-row">{body}</div>
      )}
    </li>
  );
}

// 直近 12 か月で開いているときの上の帯（月の切り替えの代わり）。
export function YearBar({ from, to, onMonth }: { from: string; to: string; onMonth: () => void }) {
  return (
    <div class="monthbar">
      <div class="monthbar-label">
        <b>直近12か月</b>
        <span class="sub">
          {from}〜{to}
        </span>
      </div>
      <button type="button" class="btn" onClick={onMonth}>
        今月だけにする
      </button>
    </div>
  );
}

export function ExpensesView({
  data,
  month,
  cats,
  waitingOnly,
  onWaiting,
  onTxns,
}: {
  data: ExpensesData;
  // null なら直近 12 か月。
  month: string | null;
  cats: Categories | null;
  waitingOnly: boolean;
  onWaiting: (v: boolean) => void;
  onTxns: (f: Partial<TxnFilter>) => void;
}) {
  const t = data.total;
  const rows = expenseVendors(data.vendors, waitingOnly);
  return (
    <>
      <section class="panel" aria-label={month ? `${Number(month.slice(5, 7))}月の経費` : '直近12か月の経費'}>
        <p class="sub">経費・{t.count}件</p>
        <p class="lead num">{yen(t.amount)}円</p>
        <p class="sub num">{waitingText(t.waiting_count, t.waiting_amount)}</p>
      </section>
      <section class="panel" aria-labelledby="m-vendors">
        <div class="row">
          <h2 id="m-vendors">取引先ごと</h2>
          <button type="button" class="chip" aria-pressed={waitingOnly} onClick={() => onWaiting(!waitingOnly)}>
            領収書待ちだけ
          </button>
        </div>
        {rows.length === 0 ? (
          <p class="empty">{waitingOnly ? '領収書待ちの経費はありません。' : 'この期間の経費はありません。事業に分類した支出がここに並びます。'}</p>
        ) : (
          <ul class="menu menu-flat">
            {rows.map((v) => {
              const f = vendorFilter(v, month, waitingOnly);
              return <VendorRow key={v.vendor_key ?? ''} v={v} cats={cats} waitingOnly={waitingOnly} onOpen={f ? () => onTxns(f) : null} />;
            })}
          </ul>
        )}
      </section>
    </>
  );
}

export function Expenses({ today, cats, initialWaiting, onBack, go }: { today: string; cats: Categories | null; initialWaiting?: boolean; onBack: () => void; go: Go }) {
  const cur = today.slice(0, 7);
  const [month, setMonth] = useState<string | null>(initialWaiting ? null : cur);
  const [waitingOnly, setWaitingOnly] = useState(initialWaiting === true);
  const [data, setData] = useState<ExpensesData | null>(null);
  const [msg, setMsg] = useState('');
  const seq = useRef(0);

  useEffect(() => {
    const n = ++seq.current;
    void (async () => {
      const r = await getJson<ExpensesData>(expensesUrl(month, today));
      if (n !== seq.current) return; // 後から別の月を選んだ
      setMsg(r.ok ? '' : failText(r.status, r.body));
      setData(r.ok ? r.data : null);
    })();
  }, [month, today]);
  const y = expensesYear(today);

  return (
    <>
      <ScreenHead title="経費" onBack={onBack} />
      {month ? (
        <MonthBar month={month} today={today} onSelect={(m) => setMonth(m > cur ? cur : m)} />
      ) : (
        <YearBar from={y.from} to={y.to} onMonth={() => setMonth(cur)} />
      )}
      <div class="screen">
        {msg && <p class="msg">{msg}</p>}
        {data ? (
          <ExpensesView data={data} month={month} cats={cats} waitingOnly={waitingOnly} onWaiting={setWaitingOnly} onTxns={(filter) => go('txns', { filter })} />
        ) : (
          !msg && <p class="empty">読み込み中…</p>
        )}
      </div>
    </>
  );
}
