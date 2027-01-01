// 画面の URL・履歴・通知・下書きの退避・主なナビゲーション（docs/DESIGN.md「画面と履歴」「通知と下書き」、#128）。
import { after, before, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { h } from 'preact';
import type { ViteDevServer } from 'vite';
import { missingField, emptyFields } from '../../pwa/src/capture/form.ts';
import { formatRoute, parentOf, parseRoute, PATHS, tabOf, TITLES, type Route, type View } from '../../pwa/src/nav/route.ts';
import { createRouter } from '../../pwa/src/nav/router.ts';
import { shareNotice } from '../../pwa/src/nav/share.ts';
import { dismissToast, noticeState, setWarnings, showToast, splitWarnings, TOAST_MS } from '../../pwa/src/ui/notices.ts';
import { blocksLeave, clearStash, hasUnsaved, keepStash, LEFT_TEXT, markUnsaved, peekOpen, peekStash } from '../../pwa/src/ui/stash.ts';
import { warningsOf } from '../../pwa/src/status.ts';
import { fakeWin } from './pwa-dom-helpers.ts';
import { renderHtml, startSsr } from './pwa-ssr-helpers.ts';

const noop = () => {};

describe('URL の対応', () => {
  test('docs/DESIGN.md「移行先」の表にあるハッシュ URL を全部開ける', () => {
    const doc = readFileSync(new URL('../../docs/DESIGN.md', import.meta.url), 'utf8');
    const table = doc.slice(doc.indexOf('### 移行先'), doc.indexOf('URL は `#/home`'));
    const urls = [...table.matchAll(/`(#\/[a-z/-]+)`/g)].map((m) => m[1]!);
    assert.ok(urls.length >= 17);
    for (const u of urls) assert.equal(formatRoute(parseRoute(u)!), u);
  });
  test('全画面を URL にして読み直すと同じ画面になる。題もある', () => {
    for (const view of Object.keys(PATHS) as View[]) {
      assert.deepEqual(parseRoute(formatRoute({ view, intent: {} })), { view, id: undefined, intent: {} });
      assert.ok(TITLES[view]);
    }
  });
  test('明細の条件と詳細。検索文字列と相手の名前は URL に書かない', () => {
    assert.deepEqual(parseRoute('#/txns/42?month=2026-12&filter=unset'), { view: 'txns', id: '42', intent: { filter: { period: 'month', month: '2026-12', tag: 'unset' } } });
    assert.equal(formatRoute({ view: 'txns', intent: { filter: { period: 'all', tag: 'unset' } } }), '#/txns?period=all&filter=unset');
    const url = formatRoute({ view: 'txns', intent: { filter: { period: 'year', tag: 'business', q: '秘密', vendorKey: '相手', vendorLabel: '相手', side: 'expense', excluded: '0', receipt: 'waiting' } } });
    assert.equal(url, '#/txns?period=year&tag=business&side=expense&excluded=0&receipt=waiting');
    const range = { period: 'range' as const, range: { from: '2026-10-01', to: '2026-12-31' }, rangeLabel: '2026-10-01〜2026-12-31', category: 'food', accountId: 'A1' };
    assert.deepEqual(parseRoute(formatRoute({ view: 'txns', intent: { filter: range } }))?.intent.filter, range);
  });
  test('確認の詳細と 4 区分を取り違えない。知らない URL・壊れた値は受けない', () => {
    assert.deepEqual(parseRoute('#/review/01KCDOC'), { view: 'review', id: '01KCDOC', intent: {} });
    assert.equal(parseRoute('#/review/attention')?.view, 'attention');
    assert.equal(parseRoute('#/review/')?.view, 'review');
    for (const bad of ['', '#', '#/nope', '#/more/nope', '#/home/1', '#/review/a/b', '#/txns/%E0%A4%A']) assert.equal(parseRoute(bad), null, bad);
    assert.deepEqual(parseRoute('#/txns?period=zzz&tag=x&month=2026-13&side=q')?.intent, {});
    assert.deepEqual(parseRoute('#/more/monthly?month=2026-11')?.intent, { month: '2026-11' });
  });
  test('タブと、直リンクで開いたときの戻り先', () => {
    assert.deepEqual((['queue', 'tax_sim', 'txns', 'capture'] as const).map(tabOf), ['review', 'more', 'txns', 'capture']);
    const parent = (r: Route) => formatRoute(parentOf(r));
    assert.equal(parent({ view: 'tax', intent: {} }), '#/more');
    assert.equal(parent({ view: 'sent', intent: {} }), '#/review');
    assert.equal(parent({ view: 'txns', id: '1', intent: { filter: { period: 'all' } } }), '#/txns?period=all');
  });
});

describe('履歴', () => {
  test('通常の起動は #/home。タブは push、戻る・進むは履歴を足さずに復元する', () => {
    const f = fakeWin();
    const r = createRouter(f.win);
    assert.equal(f.url(), '/#/home');
    assert.equal(f.win.history.scrollRestoration, 'manual');
    const seen: string[] = [];
    r.subscribe((e) => seen.push(e.view));
    r.tab('capture');
    r.tab('review');
    f.win.history.back();
    assert.deepEqual([r.current().view, f.url(), f.stack.length], ['capture', '/#/capture', 3]);
    f.forward();
    assert.deepEqual(seen, ['capture', 'review', 'capture', 'review'], 'popstate と hashchange の両方が来ても 1回だけ');
  });
  test('再読み込みしても同じ画面・同じ条件（URL に書かない検索文字列も）に戻り、そこから戻れる', () => {
    const f = fakeWin();
    const r = createRouter(f.win);
    f.win.scrollY = 120;
    r.go('txns', { filter: { period: 'all', q: '電気' } });
    r.stop();
    const again = createRouter(fakeWin('', f.stack).win);
    assert.deepEqual(again.current().intent, { filter: { period: 'all', q: '電気' } });
    assert.equal(f.url(), '/#/txns?period=all');
    again.back();
    assert.deepEqual([again.current().view, again.current().y], ['home', 120]);
  });
  test('再読み込みやアプリの切り替えの前に、今の位置を残す', () => {
    for (const how of ['pagehide', 'visibilitychange']) {
      const f = fakeWin('#/txns?period=all');
      const r = createRouter(f.win);
      f.win.scrollY = 640;
      f.fire(how);
      r.stop();
      const again = createRouter(fakeWin('', f.stack).win).current();
      assert.deepEqual([again.view, again.y, again.intent], ['txns', 640, { filter: { period: 'all' } }], how);
      f.win.scrollY = 10;
      f.fire(how);
      assert.equal((f.stack[0]!.state as { y: number }).y, 640, '止めた後は書かない');
    }
  });
  test('スクロールが止まるたびに位置を残す（離れる途中に書けないブラウザのため）', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const f = fakeWin('#/txns');
      const r = createRouter(f.win);
      f.win.scrollY = 300;
      f.fire('scroll');
      f.win.scrollY = 700;
      f.fire('scroll');
      assert.equal((f.stack[0]!.state as { y?: number }).y, undefined, '動いている間は書かない');
      mock.timers.tick(150);
      assert.equal((f.stack[0]!.state as { y?: number }).y, 700);
      r.remember({ filter: { period: 'all' } });
      assert.equal((f.stack[0]!.state as { y?: number }).y, 700, '条件だけ変えても位置は残る');
      r.stop();
    } finally {
      mock.timers.reset();
    }
  });
  test('hold: 移動・戻る・同じ画面の開き直しの後は false。条件を覚えるだけなら true のまま', () => {
    const r = createRouter(fakeWin('#/review').win);
    const a = r.hold();
    r.remember({ month: '2026-10' });
    assert.equal(a(), true);
    r.go('review', {}, 'A');
    assert.equal(a(), false);
    const b = r.hold();
    r.back();
    assert.equal(b(), false);
    r.go('review', {}, 'A');
    assert.equal(b(), false, '同じ書類を開き直しても、前の操作の続きにはしない');
  });
  test('詳細は1回の「戻る」で一覧へ。次の行は置き換え、一覧のスクロール位置を返す', () => {
    const f = fakeWin('#/review');
    const r = createRouter(f.win);
    f.win.scrollY = 480;
    r.go('review', {}, 'A');
    assert.equal(r.current().y, 0);
    f.win.scrollY = 30;
    r.replace('review', {}, 'B');
    assert.deepEqual([f.url(), f.stack.length], ['/#/review/B', 2]);
    r.back();
    assert.deepEqual([f.url(), r.current().y], ['/#/review', 480]);
  });
  test('明細のシートは一覧の位置を動かさない', () => {
    const f = fakeWin('#/txns?period=all');
    const r = createRouter(f.win);
    f.win.scrollY = 900;
    r.go('txns', r.current().intent, '42');
    assert.deepEqual([f.url(), r.current().y], ['/#/txns/42?period=all', 900]);
    r.go('txns', { filter: { period: 'last' } });
    assert.equal(r.current().y, 0, '絞り込みを変えたら先頭から');
  });
  test('直リンクの「戻る」は親の画面への置き換え', () => {
    const f = fakeWin('#/more/tax');
    const r = createRouter(f.win);
    r.back();
    assert.deepEqual([f.url(), f.stack.length], ['/#/more', 1]);
  });
  test('同じ画面をもう一度開くのは読み直し。remember は描き直さずに条件だけ残す', () => {
    const f = fakeWin();
    const r = createRouter(f.win);
    const key = r.current().key;
    r.tab('home');
    assert.equal(f.stack.length, 1);
    assert.notEqual(r.current().key, key);
    r.go('monthly');
    let n = 0;
    r.subscribe(() => n++);
    r.remember({ month: '2026-10' });
    assert.deepEqual([n, f.url(), r.current().intent.month], [0, '/#/more/monthly?month=2026-10', '2026-10']);
  });
  test('書き換えたハッシュも履歴に入り、知らない URL はホームに置き換える', () => {
    const f = fakeWin('#/review');
    const r = createRouter(f.win);
    f.type('#/more/accounts');
    assert.deepEqual([r.current().view, r.current().idx], ['accounts', 1]);
    r.back();
    assert.equal(r.current().view, 'review');
    f.type('#/zzz');
    assert.equal(f.url(), '/#/home');
  });
  test('共有の戻り先: クエリを消して送信待ちに置き換え、件数かエラーを知らせる', () => {
    const f = fakeWin();
    f.stack[0]!.url = '/?share=2&unsupported=1';
    createRouter(f.win, { view: 'queue', intent: {} });
    assert.deepEqual([f.url(), f.stack.length], ['/#/review/queue', 1]);
    assert.match(shareNotice('?share=2&unsupported=1')!, /2件を送信待ちに追加しました。.*HEIC の1件/);
    assert.match(shareNotice('?share=error')!, /保存できませんでした/);
    assert.match(shareNotice('?share=no_sw')!, /受け取れませんでした/);
    assert.match(shareNotice('?share=0&unsupported=0')!, /ありませんでした/);
    assert.equal(shareNotice(''), null);
  });
});

describe('通知と退避', () => {
  test('警告は freee → メール → バックアップの順', () => {
    const now = new Date('2026-12-18T03:00:00Z');
    const st = { freee_reauth_required: true, mail: { enabled: true, accounts: [{ id: 'work', reauth_required: true, attention_count: 0 }] }, backup: { last_success_at: null, last_drill: null } };
    assert.deepEqual(warningsOf(st, now).map((w) => w.id), ['freee', 'mail-0', 'backup']);
    assert.deepEqual(warningsOf({}, now), []);
    setWarnings(warningsOf(st, now));
    const { first, rest } = splitWarnings(noticeState().warnings);
    assert.equal(first?.id, 'freee');
    assert.equal(rest.length, 2);
  });
  test('トーストは最新の 1件を10 秒', () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      showToast('1');
      mock.timers.tick(TOAST_MS - 1);
      showToast('2');
      mock.timers.tick(TOAST_MS - 1);
      assert.equal(noticeState().toast?.text, '2', '前の時計で消えない');
      mock.timers.tick(1);
      assert.equal(noticeState().toast, null);
    } finally {
      mock.timers.reset();
    }
  });
  test('離れた画面の入力は読んでも消えない。保存か「変更を戻す」でだけ、通知ごと片付ける', () => {
    keepStash('tax', { a: 1 }, noop);
    assert.equal(noticeState().toast?.text, LEFT_TEXT);
    assert.deepEqual(peekStash('tax'), { a: 1 });
    assert.deepEqual(peekStash('tax'), { a: 1 }, '2回目も読める');
    clearStash('schedule:new');
    assert.ok(noticeState().toast, '別の対象の通知は消さない');
    clearStash('tax');
    assert.deepEqual([noticeState().toast, hasUnsaved(), peekStash('tax')], [null, false, null]);
  });
  test('対象ごとに預かる。「閉じる」で閉じた分は自動では開かず、「編集に戻る」を押すと開く', () => {
    let back = 0;
    keepStash('schedule:item:1', 'A', () => back++, false);
    const toast = noticeState().toast;
    keepStash('tax', 'T', noop);
    assert.equal(peekOpen('schedule:'), null);
    toast?.action?.onClick();
    assert.deepEqual([back, peekOpen('schedule:')], [1, 'A']);
    keepStash('schedule:new', 'B', noop);
    assert.deepEqual([peekOpen('schedule:'), peekStash('schedule:item:1')], ['B', 'A']);
    for (const k of ['schedule:item:1', 'schedule:new', 'tax']) clearStash(k);
    dismissToast();
  });
  test('撮影の下書きも、ページを離れる前の確認の対象', () => {
    markUnsaved('capture', true);
    assert.equal(blocksLeave(), true);
    markUnsaved('capture', false);
    assert.equal(blocksLeave(), false);
  });
  test('主ボタンの案内は不足を上から1つずつ', () => {
    const f = emptyFields('2026-12-18', 'pwa');
    const at = (x: object) => missingField({ ...f, ...x }, '2026-12-18')?.field ?? null;
    assert.deepEqual([at({}), at({ kind: 'scan' }), at({ kind: 'scan', sizePreset: 'a4' }), at({ kind: 'e_transaction', receivedOn: '2026-12-19' })], ['kind', 'size', null, 'received-on']);
  });
});

describe('描画', () => {
  let vite: ViteDevServer;
  const load = (file: string) => vite.ssrLoadModule(file) as Promise<Record<string, any>>;
  const render = async (file: string, name: string, props: object) => renderHtml(h((await load(file))[name] as never, props as never));
  before(async () => {
    vite = await startSsr();
  });
  after(async () => {
    await vite.close();
  });

  test('ナビは1つの定義で5 項目。現在地と件数', async () => {
    const out = await render('/src/nav/Nav.tsx', 'Nav', { tab: 'review', counts: { home: 2, review: 120, more: 0 }, onTab: noop });
    assert.deepEqual([...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ['#/home', '#/txns', '#/capture', '#/review', '#/more']);
    assert.deepEqual([...out.matchAll(/<\/svg><\/span><span>([^<]+)</g)].map((m) => m[1]), ['ホーム', '明細', '撮影', '確認', 'その他']);
    assert.match(out, /href="#\/review" aria-current="page"/);
    assert.equal((out.match(/aria-current/g) ?? []).length, 1);
    assert.deepEqual([...out.matchAll(/tab-pill">([^<]+)</g)].map((m) => m[1]), ['2', '99+']);
  });
  test('900px 以上は左ナビ（76px、1160px から 208px）。useWide も 900px', async () => {
    const css = readFileSync(new URL('../../pwa/src/style.css', import.meta.url), 'utf8');
    assert.match(css, /@media \(min-width: 900px\) \{\s*:root \{[^}]*--tabbar: 0px;\s*--side: 76px;/);
    assert.match(css, /@media \(min-width: 1160px\) \{\s*:root \{\s*--side: 208px;/);
    assert.equal((await load('/src/money/useWide.ts')).WIDE_QUERY, '(min-width: 900px)');
  });
  test('確認の 4 区分: 件数つきのリンク。読めていない件数は0 と言わない', async () => {
    const out = await render('/src/review/ReviewTabs.tsx', 'ReviewTabs', { view: 'queue', counts: { review: 7, attention: 0, queue: 2 }, onView: noop });
    assert.deepEqual([...out.matchAll(/href="([^"]+)"[^>]*><span>([^<]+)<\/span><span class="seg-count">([^<]+)</g)].map((m) => m.slice(1)), [
      ['#/review', '要確認', '7件'],
      ['#/review/attention', '要対応', '0件'],
      ['#/review/queue', '送信待ち', '2件'],
      ['#/review/sent', '送信済み', '—'],
    ]);
    assert.match(out, /href="#\/review\/queue" aria-current="page"/);
  });
  test('要対応の「もう一度試す」「対応済みにする」と、確認カードの操作名', async () => {
    const item = { document_id: 'D', received_on: '2026-12-16', deadline_on: '2026-12-28', reason: 'upload_rejected', kind: 'upload', attention_at: null, actions: ['retry', 'dismiss'] };
    const out = await render('/src/review/ReviewList.tsx', 'AttentionRows', { list: [item], busy: false, onResolve: noop });
    assert.match(out, />もう一度試す<[\s\S]*>対応済みにする</);
    assert.deepEqual((await load('/src/review/model.ts')).ACTION_LABELS, { approve: 'この内容で確定する', personal: '私用にする', duplicate: '重複にする' });
  });
  test('その他: 下タブに無いお金の画面へすべて行ける。CSV は年を選んで書き出す', async () => {
    const props = { today: '2026-12-18', year: '2026', counts: { schedule: 2 }, onYear: noop, go: noop };
    const out = await render('/src/more/More.tsx', 'MoreView', props);
    const want = Object.values(PATHS).filter((p) => p.startsWith('/more/')).map((p) => `#${p}`);
    assert.deepEqual([...out.matchAll(/href="(#[^"]+)"/g)].map((m) => m[1]).sort(), want.sort());
    assert.match(out, /<b>予定<\/b>[\s\S]*?<span class="badge badge-num">2件<\/span>/);
    assert.match(out, /href="\/api\/export\/mapping\.csv\?year=2026" download>CSV を書き出す/);
    assert.match(await render('/src/more/More.tsx', 'MoreView', { ...props, year: '' }), /href="\/api\/export\/mapping\.csv" download/);
    assert.equal((out.match(/<option value="\d{4}"/g) ?? []).length, 10);
  });
  test('警告の出どころ（状態・お金）は別々に差し替わり、片方の更新でもう片方を消さない', async () => {
    const n = (await load('/src/ui/notices.ts')) as unknown as { setWarnings: (w: object[], source?: string) => void; noticeState: () => { warnings: { id: string }[] } };
    const shown = () => n.noticeState().warnings.map((w) => w.id).join();
    n.setWarnings([{ id: 'S', text: '状態。' }]);
    n.setWarnings([{ id: 'M', text: 'お金。' }], 'money');
    assert.equal(shown(), 'S,M');
    n.setWarnings([]);
    assert.equal(shown(), 'M');
    n.setWarnings([], 'money');
    assert.equal(shown(), '');
  });
  test('警告帯は最優先の 1件と「ほかn件」。開くと残りも出す', async () => {
    const warnings = ['A', 'B', 'C'].map((id) => ({ id, text: `警告${id}。` }));
    const band = (open: boolean, ws = warnings) => render('/src/ui/Notices.tsx', 'WarningBand', { warnings: ws, open, onToggle: noop });
    assert.match(await band(false), /<p>警告A。<\/p><button[^>]*aria-expanded="false"[^>]*>ほか2件</);
    assert.doesNotMatch(await band(false), /警告B/);
    assert.match(await band(true), /<li><span>警告B。<\/span><\/li><li><span>警告C。<\/span><\/li>/);
    assert.doesNotMatch(await band(false, warnings.slice(0, 1)), /button/);
    const act = { label: '引落元を設定', onClick: noop };
    assert.match(await band(false, [{ ...warnings[0]!, action: act }] as never), />引落元を設定<\/button>/, '直し方のある警告はその場から開ける');
    assert.equal(await band(false, []), '');
  });
  test('選択は radio。選んだものだけ Tab で止まり、未選択なら先頭に止まる', async () => {
    const options = [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }];
    const c = (value: string | null) => render('/src/ui/Choice.tsx', 'Choice', { label: '種類', cols: 2, options, value, onChange: noop });
    assert.match(await c('b'), /role="radiogroup" aria-label="種類"/);
    assert.match(await c('b'), /aria-checked="false" tabIndex="-1">甲[\s\S]*aria-checked="true" tabIndex="0">乙/);
    assert.match(await c(null), /aria-checked="false" tabIndex="0">甲[\s\S]*tabIndex="-1">乙/);
  });
  test('主ボタン: 不足があれば文言で案内し、押しても送らない', async () => {
    const { Button } = await load('/src/ui/Button.tsx');
    const calls: string[] = [];
    const props = { kind: 'primary', guide: '種類を選んでください', onClick: () => calls.push('send'), onGuide: () => calls.push('guide'), children: '送信' };
    assert.equal(renderHtml(Button(props)), '<button type="button" class="btn btn-primary" aria-disabled="true">種類を選んでください</button>');
    Button(props).props.onClick();
    Button({ ...props, guide: null }).props.onClick();
    assert.deepEqual(calls, ['guide', 'send']);
  });
});
