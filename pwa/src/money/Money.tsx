// お金の画面（ホーム・明細と、「その他」の下の画面）の入れ物。どの画面を出すかは URL（nav/route.ts）で決まり、画面ごとに別チャンクで読む（初回を軽くする）。
// 口座（GET /api/accounts）とカテゴリ（GET /api/categories）はここで読んで各画面に渡す。口座はホームに戻るたびに読み直す（他の画面で直した設定を映すため）。
// 画面の移動は go(view, intent)。intent は移った先の初期状態（明細の絞り込み・口座の設定・予定の追加フォーム・月次の月・見通しの月）。
// 経費（expenses）の相手の行を押すと明細へ（intent.receipt = 'waiting' なら「領収書待ちだけ」で開く）。
// 「戻る」は履歴の前の画面（直リンクなら親の画面）。入力中に離れたら ui/stash.ts が預かる。
// カテゴリは GET /api/categories?all=1（アーカイブ済みも。ラベルを引くため）。選択肢はアーカイブを除く（model.ts の assignable）。作る・変えたら読み直す（loadCats）。
import { h, type ComponentType } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { getJson } from '../api.ts';
import type { Entry, Router } from '../nav/router.ts';
import { TITLES, type MoneyView, type View } from '../nav/route.ts';
import { ScreenHead } from '../ui/Head.tsx';
import { reloadPage } from '../ui/stash.ts';
import { setWarnings } from '../ui/notices.ts';
import type { Account, Categories, LoadState } from './model.ts';
import { needsSettlement } from './settlement.ts';

// 別チャンクの画面を読んでいる間・読めなかったときの表示。label は画面の名前。
export function Pending({ label, failed, onReload }: { label: string; failed: boolean; onReload?: () => void }) {
  if (!failed) return <p class="empty">読み込み中…</p>;
  return (
    <div class="empty" role="alert">
      <p>{label}の画面を読み込めませんでした。再読み込みしてください。</p>
      <button type="button" class="btn" onClick={onReload}>
        再読み込み
      </button>
    </div>
  );
}

// 初めて開いたときに読む画面。読めなければ、開き直したときにもう一度読む。
function lazy<P extends object>(view: MoneyView, load: () => Promise<ComponentType<P>>) {
  let Screen: ComponentType<P> | null = null;
  return function Lazy(props: P) {
    const [failed, setFailed] = useState(false);
    const [, setReady] = useState(Screen !== null);
    useEffect(() => {
      if (Screen) return;
      let live = true;
      load().then(
        (c) => {
          Screen = c;
          if (live) setReady(true);
        },
        () => live && setFailed(true),
      );
      return () => {
        live = false;
      };
    }, []);
    if (Screen) return h(Screen, props);
    return (
      <>
        <ScreenHead title={TITLES[view]} onBack={(props as { onBack?: () => void }).onBack} />
        <Pending label={TITLES[view]} failed={failed} onReload={reloadPage} />
      </>
    );
  };
}

const Home = lazy('home', () => import('./Home.tsx').then((m) => m.Home));
const Txns = lazy('txns', () => import('./Txns.tsx').then((m) => m.Txns));
const Monthly = lazy('monthly', () => import('./Monthly.tsx').then((m) => m.Monthly));
const Cashflow = lazy('forecast', () => import('./Cashflow.tsx').then((m) => m.Cashflow));
const Schedule = lazy('schedule', () => import('./Schedule.tsx').then((m) => m.Schedule));
const Accounts = lazy('accounts', () => import('./Accounts.tsx').then((m) => m.Accounts));
const Tax = lazy('tax', () => import('./Tax.tsx').then((m) => m.Tax));
const TaxSim = lazy('tax_sim', () => import('./TaxSim.tsx').then((m) => m.TaxSim));
const Expenses = lazy('expenses', () => import('./Expenses.tsx').then((m) => m.Expenses));
const Mail = lazy('mail', () => import('./Mail.tsx').then((m) => m.Mail));
const Analysis = lazy('analysis', () => import('./analysis/Analysis.tsx').then((m) => m.Analysis));
const CategoryAdmin = lazy('categories', () => import('./analysis/Analysis.tsx').then((m) => m.Categories));

export function Money({ today, entry, router }: { today: string; entry: Entry & { view: MoneyView }; router: Router }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountsState, setAccountsState] = useState<LoadState>('loading');
  const [cats, setCats] = useState<Categories | null>(null);
  const { view, intent, key, id } = entry;
  const { go, back, remember } = router;

  const loadAccounts = useCallback(async () => {
    const r = await getJson<{ accounts: Account[] }>('/api/accounts');
    if (r.ok) setAccounts(r.data.accounts);
    setAccountsState(r.ok ? 'ok' : 'error');
  }, []);

  const loadCats = useCallback(async () => {
    const r = await getJson<Categories>('/api/categories?all=1');
    if (r.ok) setCats(r.data);
  }, []);

  useEffect(() => {
    void loadCats();
  }, [loadCats]);

  // 引落元が未設定のカードは、利用と引落を二重に数える。口座を読めたときだけ、上の警告帯を差し替える。
  useEffect(() => {
    if (accountsState !== 'ok') return;
    setWarnings(
      accounts.filter(needsSettlement).map((a) => ({
        id: `card-${a.id}`,
        text: `${a.name}の引落元が未設定のため、利用と引落を二重に数えています。`,
        action: { label: '引落元を設定', onClick: () => go('accounts', { account: a.id }) },
      })),
      'money',
    );
  }, [accounts, accountsState]);

  // 開いたとき（直リンクならどの画面でも）と、ホームに戻るたびに読む。
  const homeKey = view === 'home' ? key : 0;
  useEffect(() => {
    if (homeKey || accountsState !== 'ok') void loadAccounts();
  }, [homeKey, loadAccounts]);

  const open = (v: View) => () => go(v);
  return (
    <>
      {view === 'home' && <Home key={key} today={today} accounts={accounts} accountsState={accountsState} go={go} />}
      {view === 'txns' && (
        <Txns
          key="txns"
          today={today}
          accounts={accounts}
          cats={cats}
          initial={intent.filter}
          openId={id}
          onFilter={(filter) => go('txns', { filter })}
          onOpen={(x, next) => (next ? router.replace : go)('txns', intent, x)}
          onClose={(gone) => (gone ? router.replace('txns', intent) : back())}
          onReturn={(filter, x) => {
            // 別の明細を開いているときは置き換える（閉じたときに、その明細へ戻らない）
            const at = router.current();
            (at.view === 'txns' && at.id ? router.replace : router.go)('txns', { filter }, x);
          }}
          hold={router.hold}
          onBack={entry.fromLink ? back : undefined}
          onCapture={open('capture')}
          onCatsChanged={loadCats}
        />
      )}
      {view === 'monthly' && <Monthly key={key} today={today} cats={cats} initialMonth={intent.month} onMonth={(month) => remember({ month })} onBack={back} go={go} />}
      {view === 'expenses' && <Expenses key={key} today={today} cats={cats} initialWaiting={intent.receipt === 'waiting'} onBack={back} go={go} />}
      {view === 'analysis' && <Analysis key={key} today={today} cats={cats} initialMonth={intent.month} onMonth={(month) => remember({ month })} onBack={back} onCategories={open('categories')} go={go} />}
      {view === 'categories' && <CategoryAdmin key={key} cats={cats} onChanged={loadCats} onBack={back} />}
      {view === 'mail' && <Mail key={key} today={today} onBack={back} />}
      {view === 'forecast' && <Cashflow key={key} accounts={accounts} focus={intent.month} onBack={back} go={go} />}
      {view === 'schedule' && <Schedule key={key} today={today} accounts={accounts} addDirection={intent.add} onOpened={() => remember({})} onReturn={open('schedule')} onBack={back} onTax={open('tax')} onTaxSim={open('tax_sim')} />}
      {view === 'accounts' && <Accounts key={key} today={today} accounts={accounts} accountsState={accountsState} focus={intent.account} onChanged={loadAccounts} onReturn={open('accounts')} onBack={back} />}
      {view === 'tax' && <Tax key={key} today={today} accounts={accounts} onReturn={open('tax')} onBack={back} onSim={open('tax_sim')} />}
      {view === 'tax_sim' && <TaxSim key={key} today={today} onBack={back} />}
    </>
  );
}
