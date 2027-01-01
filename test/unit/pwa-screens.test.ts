// 応答が遅れている間に画面を離れたときの動き（#128 のレビュー）。実際の画面を最小の DOM で動かし、応答の順番をテストが決める。
// - 離れた後に届いた応答で、別の画面から引き戻さない。
// - 保存していない入力は、読み込み中にもう一度離れても残る。消えるのは保存か「変更を戻す」だけ。
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import type { ViteDevServer } from 'vite';
import type { Intent, View } from '../../pwa/src/nav/route.ts';
import type { Entry, Router } from '../../pwa/src/nav/router.ts';
import { fakeFetch, fakeWin, FakeNode, installDom } from './pwa-dom-helpers.ts';
import { keyAction } from '../../pwa/src/ui/keys.ts';
import { startSsr } from './pwa-ssr-helpers.ts';

const TODAY = '2026-12-18';
const TAX = '/api/tax/profile';
const ACCOUNTS = '/api/accounts';
const SCHEDULED = '/api/scheduled_items?all=1';
const doc = (id: string) => ({
  id,
  status: 'needs_review',
  received_on: '2026-12-10',
  txn_date: '2026-12-10',
  vendor: id,
  amount: 100,
  kind: 'scan',
  deadline_on: '2026-12-28',
  days_left: 5,
  needs_attention_reason: null,
});
const card = (id: string) => ({
  card_id: `card-${id}`,
  surface: {
    catalogId: 'keihi.catalog/v1',
    surfaceId: 's',
    components: [
      { id: 'image', component: 'ReceiptThumb', document_id: id },
      { id: 'vendor', component: 'VendorField', name: id, invoice_reg_no: null },
      { id: 'amount', component: 'AmountField', total: 100, by_rate: [] },
      {
        id: 'payment',
        component: 'PaymentChips',
        options: [
          { id: 'cash', label: '現金' },
          { id: 'card', label: 'カード' },
        ],
        selected: 'cash',
      },
      { id: 'bar', component: 'DecisionBar', actions: ['approve', 'personal', 'duplicate'] },
    ],
  },
  dataModel: {
    document_id: id,
    status: 'needs_review',
    deadline_on: '2026-12-28',
    days_left: 5,
    version: 1,
    values: {
      txn_date: TODAY,
      amount: 100,
      tax_by_rate: [],
      vendor: id,
      invoice_reg_no: null,
      qualified_invoice: false,
      account_id: 'A',
      tax_id: 'taxable_10',
      payment: 'cash',
      proration_pct: 100,
      memo: null,
    },
    sources: {},
    accounts: [],
    warnings: [],
  },
});
const account = (id: string, name: string) => ({
  id,
  name,
  kind: 'paypay',
  source: 'csv',
  default_tag: 'unset',
  mcp_visibility: 'summary',
  include_in_cashflow: true,
  card_settlement_account_id: null,
  card_settlement_pattern: null,
  active: true,
  sync_status: null,
  latest_balance: null,
});
const txn = (id: string) => ({
  id,
  account_id: 'A1',
  account_name: '口座',
  txn_date: TODAY,
  amount: 500,
  side: 'income',
  description: `摘要${id}`,
  balance: null,
  tag: 'unset',
  category: null,
  tag_source: null,
  excluded: false,
  transfer_kind: null,
});
const item = (id: string, name: string) => ({
  id,
  direction: 'out',
  name,
  amount: 1000,
  amount_kind: 'fixed',
  recurrence: 'monthly',
  anchor_date: '2026-12-25',
  end_date: null,
  category: 'other',
  notify_days_before: 7,
  active: true,
  origin: 'manual',
  pinned: 0,
});

let vite: ViteDevServer;
let undoDom: () => void;
let net: ReturnType<typeof fakeFetch>;
let root: FakeNode;
let router: Router;
let close: () => void;
let stash: typeof import('../../pwa/src/ui/stash.ts');
let notices: typeof import('../../pwa/src/ui/notices.ts');

const settle = () => new Promise((r) => setTimeout(r, 90)); // hooks の effect（最長 35ms）が続けて 2回動くまで
const until = async (ok: () => unknown, what: string) => {
  for (let i = 0; i < 200; i++) {
    if (ok()) return settle();
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`現れない: ${what}\n${root.text}`);
};
const sees = (t: string) => until(() => root.text.includes(t), t);
const button = (t: string) => root.all('button').find((b) => b.text.includes(t));
const fire = async (n: FakeNode | undefined, type: string, set: Partial<FakeNode> = {}) => {
  assert.ok(n, `部品が無い（${type}）\n${root.text}`);
  Object.assign(n, set);
  for (const f of [...(n.listeners.get(type) ?? [])]) f.call(n, { type, target: n, currentTarget: n, preventDefault: () => {} });
  await settle();
};
const click = async (t: string) => {
  const b = button(t);
  assert.ok(!b?.disabled, `押せない: ${t}`);
  await fire(b, 'click');
};
const type = (n: FakeNode | undefined, value: string) => fire(n, 'input', { value });
const go = async (view: View, intent?: Intent, id?: string) => {
  router.go(view, intent, id);
  await settle();
};
const toast = () => notices.noticeState().toast;

// main.tsx と同じつなぎ方で画面を出す（お金の画面は Money をそのまま使う）。
async function start(hash: string) {
  const load = (f: string) => vite.ssrLoadModule(f) as Promise<Record<string, any>>;
  const { createRouter } = await load('/src/nav/router.ts');
  const { isMoney, isReview } = await load('/src/nav/route.ts');
  const { ReviewList } = await load('/src/review/ReviewList.tsx');
  const { Money } = await load('/src/money/Money.tsx');
  const r: Router = createRouter(fakeWin(hash).win);
  router = r;
  root = new FakeNode(1, 'div');
  const draw = (e: Entry) =>
    render(
      isReview(e.view)
        ? h(ReviewList, {
            view: e.view,
            openId: e.id,
            onOpen: (x: string) => r.go('review', {}, x),
            onNext: (x: string) => r.replace('review', {}, x),
            onClose: r.back,
            hold: r.hold,
            onChanged: () => {},
          })
        : isMoney(e.view)
          ? h(Money, { today: TODAY, entry: e, router: r } as never)
          : h('p', null, 'その他の画面'),
      root as never,
    );
  r.subscribe(draw);
  draw(r.current());
  close = () => {
    render(null, root as never);
    r.stop();
  };
}

describe('遅れた応答と保存していない入力', () => {
  before(async () => {
    undoDom = installDom();
    vite = await startSsr();
    stash = (await vite.ssrLoadModule('/src/ui/stash.ts')) as typeof stash;
    notices = (await vite.ssrLoadModule('/src/ui/notices.ts')) as typeof notices;
  });
  after(async () => {
    await vite.close();
    undoDom();
  });
  beforeEach(() => {
    net = fakeFetch({
      '/api/documents?status=review': { items: [doc('D1'), doc('D2')] },
      '/api/attention': { items: [] },
      '/api/documents/D1/card': card('D1'),
      '/api/documents/D2/card': card('D2'),
      '/api/categories?all=1': { items: [], uncategorized_label: '未分類' },
      [ACCOUNTS]: { accounts: [account('A1', '口座一'), account('A2', '口座二')] },
      '/api/bank/status': { accounts: [] },
      [TAX]: { profile: null, years: [], presets: [], missing: ['profile'] },
      '/api/recurrence_candidates?state=open': { candidates: [] },
      [SCHEDULED]: { items: [item('S1', '家賃'), item('S2', '電話')] },
      '/api/scheduled_items/upcoming?days=1096': { items: [] },
      '/api/tax/estimates': { created_at: null },
      '/api/large_expenses': { items: [] },
    });
  });
  afterEach(async () => {
    close();
    await settle();
    for (const k of ['review:D1', 'review:D2', 'tax', 'accounts:new', 'accounts:edit:A1', 'accounts:edit:A2', 'schedule:new', 'schedule:item:S1', 'schedule:item:S2', 'txn:1', 'txn:2']) stash.clearStash(k);
    notices.dismissToast();
    net.restore();
  });

  describe('確認カード', () => {
    test('201件目も一覧から開ける', async () => {
      net.routes['/api/documents?status=review'] = { items: Array.from({ length: 200 }, (_, i) => doc('R' + i)), next_offset: 200 };
      net.routes['/api/documents?status=review&offset=200'] = { items: [doc('D2')] };
      await start('#/review');
      await sees('D2');
      await click('D2');
      assert.equal(router.current().id, 'D2');
    });
    test('行の選択で URL・画像・編集欄が一緒に替わる。後回しは末尾に移すだけ', async () => {
      await start('#/review');
      await sees('D1');
      await click('D1');
      assert.equal(router.current().id, 'D1');
      assert.equal(root.all('input')[0]?.value, 'D1');
      assert.equal(root.all('img')[0]?.attrs.get('src'), '/api/documents/D1/thumbnail');
      assert.equal(button('現金')?.attrs.get('aria-checked'), 'true');
      await click('カード');
      assert.equal(button('カード')?.attrs.get('aria-checked'), 'true');
      await click('後回しにする');
      assert.equal(router.current().id, 'D2');
      assert.equal(root.all('input')[0]?.value, 'D2');
      assert.equal(root.all('img')[0]?.attrs.get('src'), '/api/documents/D2/thumbnail');
      assert.deepEqual(
        root
          .all('button')
          .map((b) => b.attrs.get('data-review'))
          .filter(Boolean),
        ['D2', 'D1'],
      );
      assert.equal(net.waiting.length, 0);
    });
    test('別タブに移っても ID ごとに退避して復元する。明示破棄で消す', async () => {
      await start('#/review/D1');
      await sees('重複にする');
      await type(root.all('input')[0], '修正');
      await go('more');
      assert.equal(toast()?.text, '保存せずに閉じました。');
      assert.equal(toast()?.action?.label, '編集に戻る');
      toast()?.action?.onClick();
      await settle();
      assert.equal(root.all('input')[0]?.value, '修正');
      assert.ok(stash.peekStash('review:D1'));
      await click('変更を戻す');
      await go('more');
      assert.equal(stash.peekStash('review:D1'), null);
    });
    test('拡大と縮小で描画幅を単位付きで変更する', async () => {
      await start('#/more');
      const { Zoom } = await vite.ssrLoadModule('/src/review/Zoom.tsx');
      render(h(Zoom, { src: '/image', close: () => {} }), root as never);
      const width = () => root.all('img')[0]?.style.width;
      assert.equal(width(), '100%');
      await click('拡大');
      assert.equal(width(), '200%');
      await click('縮小');
      assert.equal(width(), '100%');
    });
    test('拡大部品を取得できなくても元画像と再試行を残す', async () => {
      await start('#/more');
      const { Preview } = await vite.ssrLoadModule('/src/review/ReviewCard.tsx');
      render(h(Preview, { src: '/image', loadZoom: () => Promise.reject(new Error()) }), root as never);
      await click('拡大');
      assert.match(root.text, /拡大を開けませんでした。ページを再読み込みしてください。/);
      assert.ok(button('再読み込み'));
      assert.equal(root.all('img')[0]?.attrs.get('src'), '/image');
      assert.ok(button('拡大'));
    });
    test('未編集の私用操作で409なら最新の内容だけを案内する', async () => {
      await start('#/review/D1');
      await sees('私用にする');
      await click('私用にする');
      net.reply('mark_private', {}, 409);
      await sees('最新の内容を表示しています。');
      assert.doesNotMatch(root.text, /もう一度確定|編集した項目/);
    });
    test('別タブから同じ書類に戻ってから確定成功しても古い下書きを復活させない', async () => {
      await start('#/review/D1');
      await sees('この内容で確定する');
      await type(root.all('input')[0], '送信時');
      await click('この内容で確定する');
      await go('more');
      await go('review', {}, 'D1');
      assert.equal(root.all('input')[0]?.value, '送信時');
      const fresh = card('D1');
      fresh.dataModel.values.vendor = '保存後';
      net.routes['/api/documents/D1/card'] = fresh;
      net.reply('/approve', {});
      await settle();
      assert.equal(root.all('input')[0]?.value, '保存後');
      assert.doesNotMatch(root.text, /変更を戻す/);
      await go('more');
      assert.equal(stash.peekStash('review:D1'), null);
    });
    test('409は自動再送せず自分の取引先と最新の金額を残す。成功時に退避を消す', async () => {
      await start('#/review/D1');
      await sees('重複にする');
      await type(root.all('input')[0], '手入力');
      await click('この内容で確定する');
      const fresh = card('D1');
      fresh.dataModel.values.amount = 500;
      fresh.dataModel.values.vendor = '他の変更';
      fresh.dataModel.version++;
      fresh.card_id = 'latest';
      net.routes['/api/documents/D1/card'] = fresh;
      net.reply('/approve', {}, 409);
      await sees('もう一度確定');
      assert.match(root.text, /取引先：最新は「他の変更」、入力は「手入力」/);
      assert.doesNotMatch(root.text, /金額：最新/);
      assert.equal(net.waiting.length, 0);
      assert.equal(root.all('input')[0]?.value, '手入力');
      assert.equal(root.all('input')[1]?.value, '500');
      await click('この内容で確定する');
      net.reply('/approve', {});
      await until(() => router.current().id === 'D2', 'D2');
      assert.equal(stash.peekStash('review:D1'), null);
    });
    test('PC のキー操作は入力、修飾、長押し、変換中を区別する', () => {
      const key = (key: string, props: Partial<KeyboardEvent> = {}, typing = false) => keyAction({ key, ...props } as KeyboardEvent, typing, true);
      assert.equal(key('J'), 1);
      assert.equal(key('K'), -1);
      assert.equal(key('j'), 1);
      assert.equal(key('k'), -1);
      assert.equal(key('j', {}, true), undefined);
      for (const props of [{ repeat: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { isComposing: true }]) assert.equal(key('k', props), undefined);
      assert.equal(key('Enter'), 'edit');
      assert.equal(key('Escape', {}, true), 'close');
      assert.equal(key('Enter', { metaKey: true }, true), 'submit');
      assert.equal(key('Enter', { ctrlKey: true }), 'submit');
    });
    test('J で移動すると未保存入力を退避し、K で復元する', async () => {
      const old = window.matchMedia;
      window.matchMedia = (q) => Object.assign(old(q), { matches: true });
      try {
        await start('#/review/D1');
        await sees('重複にする');
        await type(root.all('input')[0], '未保存');
        const key = async (key: string, typing = false) => {
          for (const f of (document as unknown as FakeNode).listeners.get('keydown') ?? []) f({ key, target: { matches: () => typing }, preventDefault: () => {} });
          await settle();
        };
        await key('j', true);
        assert.equal(router.current().id, 'D1');
        await key('j');
        assert.equal(router.current().id, 'D2');
        assert.ok(stash.peekStash('review:D1'));
        await key('k');
        assert.equal(root.all('input')[0]?.value, '未保存');
        await key('Escape');
        assert.equal(router.current().id, undefined);
        assert.ok(stash.peekStash('review:D1'));
      } finally {
        window.matchMedia = old;
      }
    });
    test('そのまま待てば、次の領収書に進む', async () => {
      await start('#/review/D1');
      await sees('重複にする');
      await click('重複にする');
      net.reply('mark_duplicate', {});
      await until(() => router.current().id === 'D2', 'D2');
    });
    test('応答を待つ間に「その他」へ移ったら、引き戻さない', async () => {
      await start('#/review/D1');
      await sees('重複にする');
      await click('重複にする');
      await go('more');
      net.reply('mark_duplicate', {});
      await settle();
      assert.deepEqual([router.current().view, root.text], ['more', 'その他の画面']);
    });
    test('一覧に戻って同じ書類を開き直していても、動かさない', async () => {
      await start('#/review');
      await sees('D1');
      await go('review', {}, 'D1');
      await sees('重複にする');
      await click('重複にする');
      router.back();
      await settle();
      await go('review', {}, 'D1');
      net.reply('mark_duplicate', {});
      await settle();
      assert.equal(router.current().id, 'D1');
    });
    test('一覧の読み直しを待つ間に離れても、引き戻さない', async () => {
      await start('#/review/D1');
      await sees('重複にする');
      delete net.routes['/api/documents?status=review'];
      await click('重複にする');
      net.reply('mark_duplicate', {});
      await until(() => net.waiting.length === 1, '読み直し');
      await go('more');
      net.reply('status=review', { items: [doc('D2')] });
      await settle();
      assert.equal(router.current().view, 'more');
    });
    test('離れた後の失敗は、別の書類に出さず通知で知らせる', async () => {
      await start('#/review/D1');
      await sees('重複にする');
      await click('重複にする');
      await go('review', {}, 'D2');
      net.reply('mark_duplicate', {}, 500);
      await settle();
      assert.doesNotMatch(root.text, /確定できませんでした/);
      assert.match(toast()!.text, /確定できませんでした/);
    });
  });

  describe('明細', () => {
    const LIST = (u: string) => u.startsWith('/api/bank_txns?');
    const serveList = async (next: string | null = null) => {
      await until(() => net.waiting.some((w) => LIST(w.url)), '明細の通信');
      for (const w of net.waiting.splice(0)) w.resolve(new Response(JSON.stringify({ items: LIST(w.url) ? [txn('1'), txn('2')] : [], next_cursor: next })));
      await sees('摘要1');
    };
    const saved = { effective: { tag: 'business', category: 'food', source: 'override' } };
    const radio = (t: string) => root.all('button').find((b) => b.getAttribute('role') === 'radio' && b.text.includes(t));
    const checked = (t: string) => radio(t)?.getAttribute('aria-checked');
    const open = async (id: string) => go('txns', router.current().intent, id);
    // 事業・食費を選ぶ（保存できる状態にする）
    const fill = async () => {
      await sees('事業か私用を選んでください');
      await fire(radio('事業'), 'click');
      assert.ok(button('カテゴリを選んでください'));
      await fire(radio('食費'), 'click');
    };
    const key = async (k: string, over: object = {}, typing = false) => {
      for (const f of [...((document as unknown as FakeNode).listeners.get('keydown') ?? [])]) f({ key: k, target: { matches: () => typing, closest: () => null }, preventDefault: () => {}, ...over });
      await settle();
    };
    const wideScreen = async (run: () => Promise<void>) => {
      const old = window.matchMedia;
      window.matchMedia = (q) => Object.assign(old(q), { matches: true });
      try {
        await run();
      } finally {
        window.matchMedia = old;
      }
    };
    beforeEach(() => {
      net.routes['/api/categories?all=1'] = { items: [{ id: 'food', label: '食費', color: 0 }], uncategorized_label: '未分類' };
    });

    test('未設定の絞り込み中は、保存したら次の未設定を開く', async () => {
      await start('#/txns?period=all&filter=unset');
      await serveList();
      await open('1');
      await fill();
      await click('保存して次の未設定へ');
      net.reply('/tag', saved);
      await until(() => router.current().id === '2', '次の明細');
      assert.equal(stash.peekStash('txn:1'), null);
    });
    test('保存の応答を待つ間に離れたら、成功しても引き戻さず、預かった入力は片付ける', async () => {
      await start('#/txns?period=all&filter=unset');
      await serveList();
      await open('1');
      await fill();
      await click('保存して次の未設定へ');
      await go('more');
      net.reply('/tag', saved);
      await settle();
      assert.equal(router.current().view, 'more');
      assert.equal(stash.peekStash('txn:1'), null);
    });
    test('離れた後に保存が失敗したら、入力を預かったまま知らせる', async () => {
      await start('#/txns?period=all&filter=unset');
      await serveList();
      await open('1');
      await fill();
      await click('保存して次の未設定へ');
      await go('more');
      net.reply('/tag', {}, 503);
      await settle();
      assert.equal(router.current().view, 'more');
      assert.ok(stash.peekStash('txn:1'));
      assert.match(toast()?.text ?? '', /保存/);
      assert.equal(toast()?.action?.label, '編集に戻る');
    });
    test('待つ間に閉じて別の明細を開いても、閉じたり移ったりしない', async () => {
      await start('#/txns?period=all');
      await serveList();
      await open('1');
      await fill();
      await click('保存して次の未設定へ');
      router.back();
      await settle();
      await open('2');
      net.reply('/tag', saved);
      await settle();
      assert.equal(router.current().id, '2');
    });
    test('保存せずに閉じると対象ごとに預かり、「編集に戻る」で同じ入力を開く。「変更を戻す」で捨てる', async () => {
      await start('#/txns?period=all');
      await serveList();
      await open('1');
      await fill();
      router.back();
      await settle();
      assert.equal(toast()?.text, '保存せずに閉じました。');
      await open('2');
      assert.ok(button('事業か私用を選んでください'), '別の明細には混ざらない');
      toast()?.action?.onClick();
      await settle();
      assert.equal(router.current().id, '1');
      assert.deepEqual([checked('事業'), checked('食費')], ['true', 'true']);
      router.back();
      await settle();
      assert.equal(router.current().id, undefined, '別の明細の上に重ねて開かないので、1 回で一覧へ戻る');
      await open('1');
      await click('変更を戻す');
      assert.equal(stash.peekStash('txn:1'), null);
      assert.ok(button('事業か私用を選んでください'));
    });
    test('PC: J/K で移ると未保存の入力を預かる。入力中は動かない。Ctrl+Enter で保存、Esc で閉じる', async () => {
      await wideScreen(async () => {
        await start('#/txns?period=all&filter=unset');
        await serveList();
        await key('j');
        assert.equal(router.current().id, '1');
        await fill();
        await key('j', {}, true);
        assert.equal(router.current().id, '1', '入力中');
        await key('J');
        assert.equal(router.current().id, '2');
        assert.ok(stash.peekStash('txn:1'));
        await key('k');
        assert.deepEqual([router.current().id, checked('食費')], ['1', 'true']);
        await key('Enter', { ctrlKey: true });
        net.reply('/tag', saved);
        await until(() => router.current().id === '2', '次の明細');
        await key('Escape');
        assert.equal(router.current().id, undefined);
      });
    });
    test('幅が変わっても（シート → 固定の編集欄）同じ入力を続けられる', async () => {
      const old = window.matchMedia;
      const on = new Set<() => void>();
      const mq = { matches: false, addEventListener: (_: string, f: () => void) => void on.add(f), removeEventListener: (_: string, f: () => void) => void on.delete(f) };
      window.matchMedia = (() => mq) as never;
      const roles = () => root.all('section').map((x) => x.getAttribute('role'));
      try {
        await start('#/txns?period=all');
        await serveList();
        await open('1');
        await fill();
        assert.ok(roles().includes('dialog'));
        mq.matches = true;
        on.forEach((f) => f());
        await settle();
        assert.ok(roles().includes('region') && !roles().includes('dialog'));
        assert.deepEqual([checked('事業'), checked('食費')], ['true', 'true']);
      } finally {
        window.matchMedia = old;
      }
    });
    // 一覧の取得（件数の取得は limit=100）に rows を返す
    const answer = async (rows: object[], next: string | null = null) => {
      const isList = (w: { url: string }) => LIST(w.url) && !w.url.includes('limit=100');
      await until(() => net.waiting.some(isList), '一覧の通信');
      for (const w of net.waiting.filter(isList)) {
        net.waiting.splice(net.waiting.indexOf(w), 1);
        w.resolve(new Response(JSON.stringify({ items: rows, next_cursor: next })));
      }
      await settle();
    };
    const rows = () => root.all('li').flatMap((x) => x.text.match(/摘要\d/)?.[0] ?? []);
    const checkAll = async () => {
      for (const c of root.all('span').filter((x) => x.getAttribute('class') === 'check').slice(-2)) await fire(c, 'click');
      assert.match(root.text, /2件選択中/);
    };
    for (const filter of ['', '&filter=unset'])
      test(`保存の前に始まった一覧の取得が後から届いても、保存した内容のまま（${filter || '絞り込みなし'}）`, async () => {
        await wideScreen(async () => {
          await start(`#/txns?period=all${filter}`);
          await serveList();
          await open('1');
          await fill();
          await click('保存して次の未設定へ');
          const { intent } = router.current();
          await go('more');
          await go('txns', intent, '1');
          net.reply('/tag', saved);
          await settle();
          await answer([txn('1'), txn('2')]);
          assert.equal(router.current().id, '1');
          assert.deepEqual([checked('事業'), checked('食費')], ['true', 'true']);
          assert.equal(button('事業か私用を選んでください'), undefined);
          assert.deepEqual(rows(), filter ? ['摘要2'] : ['摘要1', '摘要2']);
        });
      });
    test('保存の結果を遅れて届いた一覧に重ねても、別の明細の下書きは残る', async () => {
      await start('#/txns?period=all');
      await serveList();
      await open('2');
      await fill();
      router.back();
      await settle();
      await open('1');
      await fill();
      await click('保存して次の未設定へ');
      await go('more');
      await go('txns', { filter: { period: 'all' } }, '2');
      net.reply('/tag', saved);
      await settle();
      await answer([txn('1'), txn('2')]);
      assert.deepEqual([router.current().id, checked('事業'), checked('食費')], ['2', 'true', 'true']);
      assert.ok(stash.peekStash('txn:2'));
    });
    test('PC: 未設定の絞り込み中は、保存した行が一覧と選択から外れ、最後の 1 件で編集欄が閉じる', async () => {
      await wideScreen(async () => {
        await start('#/txns?period=all&filter=unset');
        await serveList();
        await checkAll();
        await open('1');
        await fill();
        await click('保存して次の未設定へ');
        net.reply('/tag', saved);
        await until(() => router.current().id === '2', '次の明細');
        await settle();
        assert.deepEqual(rows(), ['摘要2']);
        assert.match(root.text, /1件選択中/);
        await fill();
        await click('保存する');
        net.reply('/tag', saved);
        await until(() => router.current().id === undefined, '編集欄が閉じる');
        await settle();
        assert.deepEqual(rows(), []);
        assert.match(root.text, /条件に合う明細はありません/);
        assert.doesNotMatch(root.text, /件選択中/);
      });
    });
    test('PC: 未設定の絞り込み中の一括でも、外れた行が残らず、続きがあれば読み込む', async () => {
      await wideScreen(async () => {
        await start('#/txns?period=all&filter=unset');
        await serveList('next');
        await checkAll();
        await open('1');
        await fire(root.all('button').find((b) => b.text === '私用' && b.getAttribute('class') === 'btn'), 'click');
        net.reply('bulk_tag', { batch_id: 'B', changed: 2, unchanged: 0, learned_rules: [], effective: ['1', '2'].map((id) => ({ id, tag: 'private', category: null, tag_source: 'override' })) });
        await until(() => net.waiting.some((w) => w.url.includes('cursor=')), '続きの通信');
        await answer([txn('3')]);
        assert.deepEqual([rows(), router.current().id], [['摘要3'], undefined]);
        assert.doesNotMatch(root.text, /件選択中/);
      });
    });
    test('直リンクの明細を探している間に離れたら、引き戻さない', async () => {
      await start('#/txns/99?period=all');
      await serveList('next');
      await until(() => net.waiting.some((w) => w.url.includes('cursor=')), '続きの通信');
      await go('more');
      net.reply('cursor=', {}, 503);
      await settle();
      assert.deepEqual([router.current().view, toast()], ['more', null]);
    });
  });

  describe('税・保険', () => {
    const dependents = () => root.all('input').find((i) => i.listeners.has('input')); // 扶養の人数
    test('戻って読み込んでいる間にもう一度離れても、入力は残る', async () => {
      await start('#/more/tax');
      await sees('保存して再計算');
      await type(dependents(), '3');
      const answer = net.routes[TAX];
      delete net.routes[TAX];
      await go('more');
      assert.equal(toast()?.text, stash.LEFT_TEXT);
      for (let i = 0; i < 2; i++) {
        await go('tax');
        assert.match(root.text, /読み込み中/);
        assert.equal(stash.hasUnsaved(), true);
        await go('more');
      }
      net.routes[TAX] = answer;
      await go('tax');
      await sees('保存して再計算');
      assert.equal(dependents()?.value, '3');
      // 「変更を戻す」で消える
      await click('変更を戻す');
      await go('more');
      assert.deepEqual([stash.peekStash('tax'), stash.hasUnsaved()], [null, false]);
    });
    test('保存できたら消える。失敗なら残る', async () => {
      await start('#/more/tax');
      await sees('保存して再計算');
      await type(dependents(), '3');
      await click('保存して再計算');
      await go('more');
      net.reply('PUT /api/tax', {}, 500);
      await settle();
      assert.ok(stash.peekStash('tax'));
      await go('tax');
      await sees('保存して再計算');
      await click('保存して再計算');
      await go('more');
      net.reply('PUT /api/tax', { run: { run_id: 'r', created: 0, updated: 0, deactivated: 0, skipped_pinned: [], warnings: [] } });
      await settle();
      assert.deepEqual([stash.peekStash('tax'), toast()], [null, null]);
    });
  });

  describe('口座', () => {
    const name = () => root.all('input').find((i) => i.attrs.get('id') === 'm-newacct-name' || (i as unknown as { id?: string }).id === 'm-newacct-name');
    test('口座を読み込んでいる間にもう一度離れても、設定と追加の入力が残る', async () => {
      await start('#/more/accounts');
      await sees('口座一');
      await click('口座一');
      await click('見せない').catch(() => click('なし'));
      await click('CSV だけの口座を追加');
      await type(name(), 'PayPay 残高');
      close();
      await settle();
      const answer = net.routes[ACCOUNTS];
      delete net.routes[ACCOUNTS];
      for (let i = 0; i < 2; i++) {
        await start('#/more/accounts');
        await sees('CSV だけの口座を追加');
        assert.ok(stash.peekStash('accounts:edit:A1') && stash.peekStash('accounts:new'));
        close();
        await settle();
      }
      net.waiting.length = 0;
      net.routes[ACCOUNTS] = answer;
      await start('#/more/accounts');
      await sees('口座一');
      assert.equal(name()?.value, 'PayPay 残高');
      assert.ok(root.all('button').some((b) => b.text === '変更を戻す' && !b.disabled));
    });
    test('「閉じる」は預かって通知し、「編集に戻る」で同じ入力を開く。「変更を戻す」で捨てる', async () => {
      await start('#/more/accounts');
      await sees('口座一');
      await click('CSV だけの口座を追加');
      await click('閉じる');
      assert.equal(toast(), null, '何も入れていなければ知らせない');
      await click('CSV だけの口座を追加');
      await type(name(), 'PayPay 残高');
      await click('閉じる');
      assert.deepEqual([name(), toast()?.text], [undefined, stash.LEFT_TEXT]);
      toast()!.action!.onClick();
      await settle();
      assert.equal(name()?.value, 'PayPay 残高');
      await click('変更を戻す');
      assert.deepEqual([name()?.value, stash.hasUnsaved()], ['', false]);
    });
    test('別の口座を開いても、前の口座の入力は残る', async () => {
      await start('#/more/accounts');
      await sees('口座一');
      await click('口座一');
      await click('見せない').catch(() => click('なし'));
      await click('口座二');
      assert.ok(stash.peekStash('accounts:edit:A1'));
      await click('口座一');
      assert.ok(root.all('button').some((b) => b.text === '変更を戻す' && !b.disabled));
    });
  });

  describe('予定', () => {
    const nameField = () => root.all('input').find((i) => i.listeners.has('input'));
    test('「閉じる」は対象ごとに預かり、同じ行から再開できる。「変更を戻す」で元の値に戻る', async () => {
      await start('#/more/schedule');
      await sees('家賃');
      await click('家賃');
      await type(nameField(), '家賃（更新）');
      await click('閉じる');
      assert.equal(toast()?.text, stash.LEFT_TEXT);
      await click('電話');
      assert.equal(nameField()?.value, '電話');
      await type(nameField(), '電話（更新）');
      await click('閉じる');
      await click('家賃');
      assert.equal(nameField()?.value, '家賃（更新）');
      await click('変更を戻す');
      assert.equal(nameField()?.value, '家賃');
      assert.deepEqual([stash.peekStash('schedule:item:S1'), stash.peekStash('schedule:item:S2') !== null], [null, true]);
    });
    test('「閉じる」で閉じた予定は、画面を開き直しても勝手に開かない。開いたまま離れたら開き直す', async () => {
      await start('#/more/schedule');
      await sees('家賃');
      await click('家賃');
      await type(nameField(), '家賃（更新）');
      await click('閉じる');
      await go('more');
      await go('schedule');
      await sees('電話');
      assert.equal(button('変更を戻す'), undefined);
      await click('家賃');
      await go('more');
      await go('schedule');
      await sees('変更を戻す');
      assert.equal(nameField()?.value, '家賃（更新）');
    });
    test('保存を待つ間に別の予定を開いたら、保存後もそちらは開いたまま', async () => {
      await start('#/more/schedule');
      await sees('家賃');
      await click('家賃');
      await type(nameField(), '家賃（更新）');
      await click('保存');
      await click('閉じる');
      await click('電話');
      net.reply('PATCH /api/scheduled_items/S1', {});
      await settle();
      assert.equal(nameField()?.value, '電話');
      assert.equal(stash.peekStash('schedule:item:S1'), null);
    });
  });
});
