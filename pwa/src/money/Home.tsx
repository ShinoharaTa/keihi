// ホーム（GET /api/bank/overview・/api/documents/counts など）。上から 今日使えるお金と手を付ける件数 → 口座残高・直近の予定・確認すること → 今月の進み・残高の推移。
// PC は 2 列（左に予算と作業と推移、右に残高と予定。style.css の .home）。スマホの最初の画面には、件数の行と予定 2 件までを収める。
// - 件数の行は押した先の一覧と同じ条件・全期間（未設定は使用中の口座で、振替等を除く）。読めなかったものを 0 件と言わない。
// - 確認すること: 引落元が未設定のカード（上の警告帯にも出す。Money.tsx）・口座の同期・見通しの不足・メール・提案・領収書待ち・収入の予定なし。
// - /api/bank/overview が無い古いサーバー（404）では、資金繰り・月次・口座から代わりを作る（overviewFallback）。残高の推移が無ければ隠す。
// ヘッダの同期ボタンは POST /api/bank/sync（created:false は 10 分以内に実行済み）。
import { useEffect, useState } from 'preact/hooks';
import { getJson, postJson } from '../api.ts';
import { BalanceTrend, StackBar } from './Charts.tsx';
import { Icon } from '../ui/Icons.tsx';
import { Notices } from '../ui/Notices.tsx';
import {
  balanceSeries,
  cardUsage,
  dayOfMonth,
  daysBetween,
  failText,
  incomeAhead,
  incomePct,
  linkStopped,
  mailAttention,
  md,
  notices,
  overviewFallback,
  shortTime,
  signedYen,
  spendBand,
  syncErrorCount,
  syncText,
  verdict,
  weekday,
  yen,
  type Account,
  type BalanceHistory,
  type BankStatus,
  type Candidate,
  type Forecast,
  type LoadState,
  type MailStatus,
  type MonthlySummary,
  type Overview,
  type TxnPage,
  type Upcoming,
  pageCount,
  retryText,
} from './model.ts';
import type { Go } from '../nav/route.ts';

export type DocCounts = { review: number; attention: number };
export type HomeData = {
  o: Overview | null;
  // GET /api/documents/counts（読めなければ null）
  counts: DocCounts | null;
  history: BalanceHistory | null;
  cf: Forecast | null;
  months: MonthlySummary[];
  // 読めなければ null（予定なしとは言わない）
  upcoming: Upcoming[] | null;
  status: BankStatus[];
  // GET /api/mail/status（無い・読めなければ null）。
  mail?: MailStatus | null;
  // 読めなかった理由（retryText）。overview か未設定の件数を読めなかったときに、再読み込みのボタンと一緒に出す。
  error?: string;
};

const NO_COUNT = '取得できませんでした';

// 件数の行。n は null なら読めなかった。0 件は印にしない。
function CountRow({ label, n, more, onClick }: { label: string; n: number | null; more?: boolean; onClick: () => void }) {
  return (
    <li>
      <button type="button" class="menu-row" onClick={onClick}>
        <span class="menu-text">
          <span>
            {label}
            <span class="sub"> 全期間</span>
          </span>
        </span>
        {n === null ? <span class="sub warn-text">{NO_COUNT}</span> : <span class={n > 0 ? 'badge badge-num' : 'sub'}>{`${n}${more ? '+' : ''}件`}</span>}
        <Icon name="next" size={18} />
      </button>
    </li>
  );
}

type Check = { key: string; title: string; sub?: string; warn?: boolean; on: () => void };

// 「確認すること」の行。並びは、金額が誤って見えるもの → 取り込みの停止 → 不足 → 手作業の残り。
export function homeChecks(d: HomeData, accounts: Account[], go: Go): Check[] {
  const { o, cf } = d;
  const ns = o ? notices(o, cf) : [];
  const errors = d.status.filter((s) => s.last_error).length;
  const stopped = accounts.filter((a) => a.active && linkStopped(d.status.find((s) => s.account_id === a.id)?.remote_sync_status ?? a.sync_status?.remote_sync_status)).length;
  const out: Check[] = [];
  for (const n of ns)
    if (n.kind === 'card_settlement')
      out.push({ key: n.accountId, title: `${n.name}の引落元を設定`, sub: 'カードの利用と銀行の引落が両方とも支出に入り、二重に数えています。', warn: true, on: () => go('accounts', { account: n.accountId }) });
  if (errors > 0 || stopped > 0)
    out.push({
      key: 'sync',
      title: '口座の同期を確認',
      sub: [errors > 0 ? `同期エラー ${errors}件` : null, stopped > 0 ? `口座連携の停止 ${stopped}件` : null].filter(Boolean).join('・'),
      warn: true,
      on: () => go('accounts'),
    });
  if (cf?.first_shortfall_month) out.push({ key: 'short', title: verdict(cf).title, sub: '見通しで月ごとの残高を見られます。', warn: true, on: () => go('forecast') });
  const mail = mailAttention(d.mail);
  if (mail > 0) out.push({ key: 'mail', title: `取り込めていないメール ${mail}件`, warn: true, on: () => go('mail') });
  const waiting = o?.receipt_waiting_count ?? 0;
  if (waiting > 0) out.push({ key: 'waiting', title: `領収書待ちの経費 ${waiting}件`, sub: '直近12か月の分です。', on: () => go('expenses', { receipt: 'waiting' }) });
  for (const n of ns) {
    if (n.kind === 'candidates') out.push({ key: n.kind, title: `定期の支払いの候補 ${n.count}件`, sub: '予定に入れると見通しに反映されます。', on: () => go('schedule') });
    if (n.kind === 'no_income') out.push({ key: n.kind, title: '収入の予定がありません', sub: '収入を登録しないと、見通しの残高は減る一方になります。', on: () => go('schedule', { add: 'in' }) });
  }
  return out;
}

// 長い金額は幅に合わせて小さくする（下限は 28px。style.css の .budget が --len を使う）。
function Budget({ n }: { n: number }) {
  const t = yen(n);
  return (
    <p class="budget" style={`--len:${[...t].length + 1}`}>
      {t}
      <small>円</small>
    </p>
  );
}

const dueText = (due: string, today: string) => {
  const left = daysBetween(today, due);
  return left <= 0 ? '今日' : left <= 14 ? `あと${left}日` : null;
};

export function HomeView({ today, d, accounts, accountsState = 'ok', go }: { today: string; d: HomeData; accounts: Account[]; accountsState?: LoadState; go: Go }) {
  const { o, cf } = d;
  const month = today.slice(0, 7);
  const day = dayOfMonth(today);
  const band = o ? spendBand(o.this_month) : null;
  const inc = incomeAhead(cf, month);
  const expected = (o?.this_month.income ?? 0) + inc.total;
  const cardsUsed = Object.values(cardUsage(accounts, d.months.find((m) => m.month === month))).reduce((x, y) => x + y, 0);
  const checks = homeChecks(d, accounts, go);
  const trend = d.history ? balanceSeries(d.history.months) : [];
  const have = o?.balances.by_account.filter((b) => b.balance !== null) ?? [];
  return (
    <div class="home">
      <section class="home-budget" aria-labelledby="home-avail">
        <h2 id="home-avail" class="sub">
          今日使えるお金
        </h2>
        {o ? (
          <>
            <Budget n={o.available} />
            <p class="sub num">
              残高 {yen(o.balances.total)}円 − この先の支払い {yen(o.reserve)}円
            </p>
            {cardsUsed > 0 && <p class="sub num">カードの今月の利用 {yen(cardsUsed)}円は、まだ残高から引かれていません。</p>}
          </>
        ) : (
          <div class="msg msg-warn" role="alert">
            <p>残高を取得できませんでした。{d.error}</p>
            <button type="button" class="btn" onClick={() => go('home')}>
              再読み込み
            </button>
          </div>
        )}
        {o && d.error && (
          <div class="msg msg-warn" role="alert">
            <p>未設定の件数を取得できませんでした。{d.error}</p>
            <button type="button" class="btn" onClick={() => go('home')}>
              再読み込み
            </button>
          </div>
        )}
        <ul class="menu">
          <CountRow label="要確認の領収書" n={d.counts?.review ?? null} onClick={() => go('review')} />
          <CountRow label="要対応" n={d.counts?.attention ?? null} onClick={() => go('attention')} />
          <CountRow label="未設定の明細" n={o?.untagged_count ?? null} more={o?.untagged_more} onClick={() => go('txns', { filter: { period: 'all', tag: 'unset' } })} />
        </ul>
      </section>

      <div class="home-side">
        {o && (
          <details class="panel fold">
            <summary>
              <h2>口座残高</h2>
              <b class="num">{yen(o.balances.total)}円</b>
              <Icon name="next" size={18} class="chev" />
            </summary>
            {have.length > 0 ? (
              <dl class="dl">
                {have.map((b) => [
                  <dt key={b.account_id}>
                    {b.name}
                    {b.as_of_date && <span class="sub"> {md(b.as_of_date)}時点</span>}
                  </dt>,
                  <dd key={`${b.account_id}-v`}>{yen(b.balance!)}</dd>,
                ])}
              </dl>
            ) : (
              <p class="sub">{accountsState === 'error' ? '口座を取得できませんでした。' : '残高のある口座はありません。'}</p>
            )}
            <button type="button" class="link" onClick={() => go('accounts')}>
              口座の設定を開く
            </button>
          </details>
        )}

        <section aria-labelledby="home-due">
          <div class="row">
            <h2 id="home-due">直近の予定</h2>
            <button type="button" class="link" onClick={() => go('schedule')}>
              すべての予定
            </button>
          </div>
          {d.upcoming === null ? (
            <p class="msg">予定を取得できませんでした。時間をおいて開き直してください。</p>
          ) : d.upcoming.length === 0 ? (
            <div class="msg row">
              <span>60日以内の予定はありません。</span>
              <button type="button" class="btn" onClick={() => go('schedule')}>
                予定を追加
              </button>
            </div>
          ) : (
            <ul class="menu">
              {d.upcoming.slice(0, 2).map((u) => (
                <li key={`${u.id}-${u.due_date}`} class="due">
                  <span class="due-date">
                    <b>{md(u.due_date)}</b>（{weekday(u.due_date)}）
                  </span>
                  <span class="due-name">{u.name}</span>
                  <b class={u.direction === 'in' ? 'amount income' : 'amount'}>{signedYen(u.direction === 'in' ? 'income' : 'expense', u.amount)}</b>
                  <span class="sub">{dueText(u.due_date, today)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {checks.length > 0 && (
          <section aria-labelledby="home-checks">
            <h2 id="home-checks">確認すること</h2>
            <ul class="menu">
              {checks.map((c) => (
                <li key={c.key}>
                  <button type="button" class="menu-row" onClick={c.on}>
                    <span class="menu-text">
                      <b class={c.warn ? 'warn-text' : undefined}>{c.title}</b>
                      {c.sub && <span class="sub">{c.sub}</span>}
                    </span>
                    <Icon name="next" size={18} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div class="home-main">
        {o && band && (
          <section class="panel" aria-labelledby="home-month">
            <div class="row">
              <h2 id="home-month">{Number(month.slice(5, 7))}月の進み</h2>
              <span class="sub">
                {day.day}日目 / {day.days}日
              </span>
            </div>
            <div class="meter">
              <span class="row num">
                <span>収入</span>
                <span>
                  <b>{yen(o.this_month.income)}</b>
                  <span class="sub"> / 見込み {yen(expected)}円</span>
                </span>
              </span>
              <StackBar parts={[{ cls: 'f-in', pct: incomePct(o.this_month.income, expected) }]} label={`収入 ${yen(o.this_month.income)}円、見込み ${yen(expected)}円`} />
              {inc.first && (
                <span class="sub">
                  {md(inc.first.due)}に「{inc.first.name}」の入金予定 {yen(inc.first.amount)}円
                </span>
              )}
            </div>
            <div class="meter">
              <span class="row num">
                <span>支出</span>
                <span>
                  <b>{yen(band.done)}</b>
                  <span class="sub"> / 見込み {yen(band.total)}円</span>
                </span>
              </span>
              <StackBar
                parts={[
                  { cls: 'f-out', pct: band.pct[0] },
                  { cls: 'f-mid', pct: band.pct[1] },
                  { cls: 'f-soft', pct: band.pct[2] },
                ]}
                label={`支出 済み ${yen(band.done)}円、予定 ${yen(band.planned)}円、予定にない支出の目安 ${yen(band.unplanned)}円`}
              />
              <span class="legend num">
                <span>
                  <span class="sw sw-out" />
                  済み {yen(band.done)}
                </span>
                <span>
                  <span class="sw sw-mid" />
                  予定の残り {yen(band.planned)}
                </span>
                <span>
                  <span class="sw sw-soft" />
                  目安 {yen(band.unplanned)}
                </span>
              </span>
            </div>
            <div class="total">
              <span>月末の見込み残高</span>
              <b>{yen(o.this_month.projected_end_balance)}円</b>
            </div>
          </section>
        )}

        {trend.length >= 2 && (
          <section class="panel" aria-labelledby="home-trend">
            <div class="row">
              <h2 id="home-trend">残高の推移</h2>
              <span class="sub">月末・直近{trend.length}か月</span>
            </div>
            <BalanceTrend months={trend} reserve={o?.reserve ?? null} />
            <button type="button" class="link" onClick={() => go('forecast')}>
              36か月先までの見通し
            </button>
          </section>
        )}
      </div>
    </div>
  );
}

type Raw = Omit<HomeData, 'o'> & { o: Overview | null; fallback: boolean; untagged: { n: number; more: boolean } | null; candidates: number };

export function Home({ today, accounts, accountsState, go }: { today: string; accounts: Account[]; accountsState: LoadState; go: Go }) {
  const [raw, setRaw] = useState<Raw | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let live = true;
    void (async () => {
      const month = today.slice(0, 7);
      const [o, h, cf, m, up, st, ml, dc] = await Promise.all([
        getJson<Overview>('/api/bank/overview'),
        getJson<BalanceHistory>('/api/balance_history?months=12'),
        getJson<Forecast>('/api/cashflow?months=36'),
        getJson<{ months: MonthlySummary[] }>(`/api/summary/monthly?from=${month}&to=${month}`),
        getJson<{ items: Upcoming[] }>('/api/scheduled_items/upcoming?days=60'),
        getJson<{ accounts: BankStatus[] }>('/api/bank/status'),
        getJson<MailStatus>('/api/mail/status'),
        getJson<DocCounts>('/api/documents/counts'),
      ]);
      // overview が無い古いサーバー（404）だけ、未設定の明細と提案の数を別に読み、描画のときに代わりを作る。
      // それ以外の失敗は代わりを作らず、理由を出す（残高を間違って見せないため）。
      const fallback = !o.ok && o.status === 404;
      const [u, c] = !fallback
        ? [null, null]
        : await Promise.all([getJson<TxnPage>('/api/bank_txns?tag=unset&excluded=0&limit=100'), getJson<{ candidates: Candidate[] }>('/api/recurrence_candidates?state=open')]);
      if (!live) return;
      const bad = !o.ok && !fallback ? o : fallback && !cf.ok ? cf : u && !u.ok ? u : null;
      setRaw({
        o: o.ok ? o.data : null,
        history: h.ok ? h.data : null,
        cf: cf.ok ? cf.data : null,
        months: m.ok ? m.data.months : [],
        counts: dc.ok ? dc.data : null,
        upcoming: up.ok ? [...up.data.items].sort((a, b) => a.due_date.localeCompare(b.due_date)) : null,
        status: st.ok ? st.data.accounts : [],
        mail: ml.ok ? ml.data : null,
        error: bad ? retryText(bad.status) : undefined,
        fallback,
        untagged: u?.ok ? pageCount(u.data, 100) : null,
        candidates: c?.ok ? c.data.candidates.length : 0,
      });
    })();
    return () => {
      live = false;
    };
  }, [today]);

  const sync = async () => {
    setBusy(true);
    const r = await postJson('/api/bank/sync', {});
    setBusy(false);
    setMsg(r.status === 200 ? syncText((r.body as { created?: boolean } | null)?.created === true) : failText(r.status, r.body));
  };

  const d: HomeData | null = raw && {
    ...raw,
    o:
      raw.o ??
      (raw.fallback
        ? overviewFallback({
        today,
        accounts,
        cf: raw.cf,
        month: raw.months.find((x) => x.month === today.slice(0, 7)) ?? null,
        untagged: raw.untagged,
        candidates: raw.candidates,
        lastOkAt: raw.status.map((s) => s.last_ok_at).filter((x): x is string => !!x).sort().pop() ?? null,
          })
        : null),
  };
  const lastOk = d?.o?.sync.last_ok_at ?? null;
  const syncErr = syncErrorCount(d?.o?.sync.errors);
  return (
    <>
      <header class="head head-root">
        <h1>ホーム</h1>
        <span class={syncErr > 0 ? 'sub warn-text' : 'sub'}>
          同期 {shortTime(lastOk, today)}
          {syncErr > 0 ? `・エラー ${syncErr}` : ''}
        </span>
        <button type="button" class="icon-btn" aria-label="今すぐ同期" disabled={busy} onClick={() => void sync()}>
          <Icon name="sync" size={22} />
        </button>
      </header>
      <Notices />
      <div class="screen">
        {msg && (
          <p class="msg" role="status">
            {msg}
          </p>
        )}
        {d ? <HomeView today={today} d={d} accounts={accounts} accountsState={accountsState} go={go} /> : <p class="empty">読み込み中…</p>}
      </div>
    </>
  );
}
