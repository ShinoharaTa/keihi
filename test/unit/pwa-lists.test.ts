// 撮影の下書き・一覧の行・選択中の見た目（#124）。描画は SSR、選択中の色は style.css の詳細度で確かめる。
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { h } from 'preact';
import type { ViteDevServer } from 'vite';
import { afterSaved, applyChange, emptyDraft, isDirty, onDay, withFields, withFile, type Draft } from '../../pwa/src/capture/draft.ts';
import { statusLabel } from '../../pwa/src/list/status.ts';
import { renderHtml, startSsr } from './pwa-ssr-helpers.ts';

const TODAY = '2026-10-16';
const noop = () => {};
const pdf = new File(['x'], '領収書.pdf', { type: 'application/pdf' });

describe('撮影の下書き', () => {
  test('何も選んでいなければ「クリア」は出ない。ファイルか入力を変えたら出る', () => {
    const d = emptyDraft(TODAY);
    assert.equal(isDirty(d), false);
    assert.equal(isDirty({ ...d, file: pdf }), true);
    assert.equal(isDirty({ ...d, fields: { ...d.fields, noAi: true } }), true);
  });
  test('保存できた下書きだけ消す。保存中に選び直したファイルは残す', () => {
    const d = { ...emptyDraft(TODAY), file: pdf, saving: true };
    assert.deepEqual(afterSaved(d, pdf, TODAY), emptyDraft(TODAY));
    const other = new File(['y'], 'b.pdf');
    const kept = afterSaved({ ...d, file: other }, pdf, TODAY);
    assert.equal(kept.file, other);
    assert.equal(kept.saving, false);
  });
  test('日付が変わったら、手つかずの受領日だけ今日に直す', () => {
    const d = emptyDraft(TODAY);
    assert.equal(onDay(d, '2026-10-17').fields.receivedOn, '2026-10-17');
    assert.equal(isDirty(onDay(d, '2026-10-17')), false);
    assert.equal(onDay({ ...d, file: pdf }, '2026-10-17').fields.receivedOn, TODAY, 'ファイルを選んだ後は変えない');
    const picked = { ...d, fields: { ...d.fields, receivedOn: '2026-10-01' } };
    assert.equal(onDay(picked, '2026-10-17'), picked);
  });
});

test('状態の表示は日本語だけ（知らない値でも内部の英語を出さない）', () => {
  const all = ['received', 'needs_review', 'needs_attention', 'approved', 'sent', 'verified', 'personal', 'duplicate', 'rejected'];
  assert.equal(new Set(all.map(statusLabel)).size, all.length);
  for (const s of all) assert.notEqual(statusLabel(s), '状態不明', s);
  for (const s of ['brand_new_state', 'constructor', 'toString', '__proto__', '']) assert.equal(statusLabel(s), '状態不明', s);
});

describe('下書きの更新', () => {
  const NEXT = '2026-10-17';
  test('開いたまま日をまたいで最初のファイルを選ぶと、受領日は選んだ日になる', () => {
    const d = applyChange(emptyDraft(TODAY), (x) => withFile(x, pdf), NEXT);
    assert.equal(d.file, pdf);
    assert.equal(d.fields.receivedOn, NEXT);
    assert.equal(applyChange(d, (x) => ({ ...x }), '2026-10-18').fields.receivedOn, NEXT, '選んだ後は動かさない');
  });
  test('日をまたいだ後の「クリア」と保存成功も、その時の今日で始め直す', () => {
    const d = { ...emptyDraft(TODAY), file: pdf };
    assert.deepEqual(
      applyChange(d, (_d, now) => emptyDraft(now), NEXT),
      emptyDraft(NEXT),
    );
    assert.deepEqual(
      applyChange(d, (x, now) => afterSaved(x, pdf, now), NEXT),
      emptyDraft(NEXT),
    );
  });
  test('HEIC を選んでも、先に選んだファイルと入力値は消えない', () => {
    const d = emptyDraft(TODAY);
    const draft = { ...d, file: pdf, fields: { ...d.fields, kind: 'e_transaction' as const } };
    assert.equal(withFile(draft, new File(['x'], 'IMG_0001.HEIC')), draft);
    assert.equal(withFile(d, new File(['x'], 'a', { type: 'image/heic' })).file, null);
  });
});

describe('描画', () => {
  let vite: ViteDevServer;
  const render = async (file: string, name: string, props: object) => {
    const m = (await vite.ssrLoadModule(file)) as Record<string, (p: never) => unknown>;
    return renderHtml(h(m[name] as never, props as never));
  };
  before(async () => {
    vite = await startSsr();
  });
  after(async () => {
    await vite.close();
  });

  test('撮影: 親が持つ下書きのファイルと入力値をそのまま出す（タブから戻っても同じ）', async () => {
    const d = emptyDraft(TODAY);
    const draft = { ...d, file: pdf, fields: { ...d.fields, kind: 'scan' as const, sizePreset: 'a4', noAi: true, force: true } };
    const props = { today: TODAY, msg: '', onPick: noop, onFields: noop, onClear: noop, onSubmit: noop };
    const out = await render('/src/capture/Capture.tsx', 'CaptureView', { ...props, draft });
    assert.match(out, /領収書\.pdf・1KB/);
    assert.match(out, /クリア/);
    assert.match(out, /aria-checked="true" tabIndex="0">紙/);
    assert.match(out, /aria-checked="true" tabIndex="0">A4/);
    assert.equal((out.match(/type="checkbox" checked/g) ?? []).length, 2);
    assert.match(out, /class="btn btn-primary">送信/);
    const saving = await render('/src/capture/Capture.tsx', 'CaptureView', { ...props, draft: { ...draft, saving: true } });
    const controls = saving.match(/<(?:button|input)[^>]*>/g) ?? [];
    assert.ok(controls.length >= 13);
    for (const c of controls) assert.match(c, / disabled/, `保存中は変えられない: ${c}`);
    assert.doesNotMatch(out, / disabled/);
    assert.doesNotMatch(await render('/src/capture/Capture.tsx', 'CaptureView', { ...props, draft: d }), /クリア/);
  });

  test('撮影: 日をまたいだ直後に、種類 → ファイルの順で選んでも受領日は新しい日になる', async () => {
    const m = (await vite.ssrLoadModule('/src/capture/FieldsEditor.tsx')) as { FieldsEditor: (p: object) => unknown };
    // 23:59 に描いた画面のボタンを 00:01 に押す
    let d: Draft = emptyDraft('2026-12-12');
    const NEXT = '2026-12-13';
    const tree = m.FieldsEditor({ idp: 'x', fields: d.fields, today: '2026-12-12', onChange: (patch: object) => (d = applyChange(d, (x) => withFields(x, patch), NEXT)) });
    const find = (v: any): any =>
      Array.isArray(v)
        ? v.map(find).find(Boolean)
        : v?.type === 'button' && String(v.props.children).startsWith('電子')
          ? v
          : typeof v?.type === 'function'
            ? find(v.type(v.props))
            : v?.props
              ? find(v.props.children)
              : undefined;
    find(tree).props.onClick();
    assert.deepEqual([d.fields.kind, d.fields.receivedOn], ['e_transaction', NEXT]);
    d = applyChange(d, (x) => withFile(x, pdf), NEXT);
    assert.deepEqual([d.file, d.fields.kind, d.fields.receivedOn], [pdf, 'e_transaction', NEXT]);
  });

  test('送信済み: 取引先・金額・日付・日本語の状態・最新 50 件。無い値は「未入力」', async () => {
    const doc = {
      id: 'A',
      received_on: '2026-10-15',
      kind: 'scan',
      status: 'needs_review',
      deadline_on: '2026-10-26',
      paper_required: false,
      created_at: '',
      vendor: 'サンプル商店',
      amount: 12300,
      txn_date: '2026-10-14',
    };
    const out = await render('/src/list/SentList.tsx', 'SentDocs', { docs: [doc, { ...doc, id: 'B', status: 'received', vendor: null, amount: null, txn_date: null }] });
    assert.match(out, /最新50件/);
    assert.match(out, /サンプル商店<\/span><span class="doc-amount">¥12,300<\/span>/);
    assert.match(out, /取引日 2026-10-14<\/span><span class="sub nowrap">要確認/);
    assert.match(out, /取引先は未入力[\s\S]*金額は未入力[\s\S]*受領日 2026-10-15/);
    assert.doesNotMatch(out, />(needs_review|received)</);
    assert.match(await render('/src/list/SentList.tsx', 'SentDocs', { docs: [] }), /まだありません。「撮影」タブから取り込んでください。/);
  });

  test('確認待ち・要対応: 読み終えるまでと失敗では「ありません」と言わない', async () => {
    for (const [name, none] of [
      ['AttentionRows', '要対応はありません。'],
      ['ReviewRows', '要確認の領収書はありません。'],
    ] as const) {
      const rows = (list: unknown) => render('/src/review/ReviewList.tsx', name, { list, busy: false, onResolve: noop, onOpen: noop });
      assert.equal(await rows('loading'), '<p class="empty">読み込み中…</p>');
      assert.equal(await rows('error'), '');
      const empty = await rows([]);
      assert.ok(empty.includes(none));
      if (name === 'ReviewRows') assert.match(empty, /href="#\/capture"/);
    }
  });

  test('送信待ちの空表示は .screen の中（PC 幅で左端に寄らない）', async () => {
    const out = await render('/src/queue/QueueList.tsx', 'QueueList', { items: [], today: TODAY });
    assert.match(out, /^<section class="screen"><p class="empty">送信待ちはありません。/);
  });

  test('撮影前は撮影が主操作。選択後は送信の案内に替わる', async () => {
    const draft = emptyDraft(TODAY);
    const props = { today: TODAY, msg: '', onPick: noop, onFields: noop, onClear: noop, onSubmit: noop };
    const before = await render('/src/capture/Capture.tsx', 'CaptureView', { ...props, draft });
    assert.match(before, /btn-primary btn-big[\s\S]*撮影する/);
    assert.doesNotMatch(before, /種類を選んでください/);
    const after = await render('/src/capture/Capture.tsx', 'CaptureView', { ...props, draft: { ...draft, file: pdf } });
    assert.match(after, /選び直す[\s\S]*aria-disabled="true">種類を選んでください/);
  });
  test('補助設定は画質エラーで開く。例外チェックは本人が選ぶ', async () => {
    const editor = (rejection: string | null) => render('/src/capture/FieldsEditor.tsx', 'FieldsEditor', { fields: emptyDraft(TODAY).fields, today: TODAY, idp: 'test', rejection, onChange: noop });
    assert.match(await editor(null), /<details><summary>/);
    for (const reason of ['resolution_too_low', 'grayscale_or_low_bit_depth', 'scan_requires_image']) {
      const out = await editor(reason);
      assert.match(out, /<details open><summary>/);
      assert.doesNotMatch(out, /type="checkbox" checked/);
    }
  });
});

describe('style.css', () => {
  const css = readFileSync(path.resolve(import.meta.dirname, '../../pwa/src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel: string) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1]!.split(',').some((s) => s.trim() === sel))
      .map((m) => m[2]!)
      .join('');

  test('選択中は、色のほかに枠・太字・✓ でも示す（セグメント・区分の切替・チップで同じ）', () => {
    for (const sel of [".seg > [aria-checked='true']", ".seg > [aria-current='page']", ".chip[aria-pressed='true']"]) {
      const body = rule(sel);
      assert.match(body, /background: var\(--green-t\)/, sel);
      assert.match(body, /border-color: var\(--green\)/, sel);
      assert.match(body, /font-weight: 700/, sel);
      assert.match(rule(`${sel}::before`), /content: '✓'/, sel);
    }
  });
  test('色は先頭の共通トークンだけで決める（旧トークンと直書きの色を残さない）', () => {
    const tokens = css.slice(0, css.indexOf('* {'));
    const rest = css.slice(css.indexOf('* {'));
    assert.doesNotMatch(rest, /#[0-9a-f]{3,8}\b|rgba?\(/i);
    const names = new Set([...tokens.matchAll(/(--[\w-]+):/g)].map((m) => m[1]!));
    const used = new Set([...rest.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!));
    // 色でないその場の値: --n は .seg の列の数、--len はホームの金額の文字数、--pane は編集欄の幅。--k はカテゴリの色で、共通トークンだけを指す。
    for (const n of ['--n', '--len', '--pane', '--k']) used.delete(n);
    for (const [, v] of rest.matchAll(/--k: ([^;]+);/g)) assert.match(v!, /^var\(--(cat-\d+|other|line2)\)$/);
    assert.deepEqual(
      [...used].filter((n) => !names.has(n)),
      [],
    );
  });
  test('docs/DESIGN.md のトークン表と同じ値（ライト・ダーク）', () => {
    const doc = readFileSync(path.resolve(import.meta.dirname, '../../docs/DESIGN.md'), 'utf8');
    const rows = [...doc.matchAll(/^\| `(--[\w-]+)` \| ([^|]+) \| ([^|]+) \|/gm)];
    assert.ok(rows.length >= 38);
    const dark = css.slice(css.indexOf('prefers-color-scheme: dark'));
    const norm = (v: string) =>
      v
        .toLowerCase()
        .replace(/\s/g, '')
        .replace(/(^|,)0?\./g, '$1.');
    const get = (src: string, name: string) => norm(new RegExp(`${name}: ([^;]+);`).exec(src)?.[1] ?? '');
    for (const [, name, light, darkValue] of rows) {
      assert.equal(get(css, name!), norm(light!), name);
      assert.equal(get(dark, name!), norm(darkValue!), `${name}（ダーク）`);
    }
  });
  test('確認の区分の ✓ は件数の前（320px で文字に重ねない）。警告を開いた一覧は高さに上限があり中でスクロールする', () => {
    assert.match(rule(".review-tabs > [aria-current='page']::before"), /content: none/);
    assert.match(rule(".review-tabs > [aria-current='page'] .seg-count::before"), /content: '✓ '/);
    assert.match(rule('.notice ul'), /max-height: [\s\S]*overflow-y: auto/);
  });
  test('通知の操作は縦に折れない。無効の主ボタンは薄くせず、文言が読める', () => {
    assert.match(rule('.notice-act'), /white-space: nowrap/);
    assert.match(rule('.notice-act'), /flex-shrink: 0/);
    assert.match(rule('.notice p'), /overflow-wrap: anywhere/);
    assert.match(rule(".btn[aria-disabled='true']"), /color: var\(--ink2\)[\s\S]*opacity: 1/);
  });
  test('スイッチの枠は縮まず、説明は枠の中で折り返す', () => {
    assert.match(rule('.knob'), /flex: none/);
    assert.match(rule('.switch > span:first-child'), /min-width: 0/);
  });
  test('お金の画面だけの旧クラス（m-*）を残さない', () => {
    assert.doesNotMatch(css, /\.m-[a-z]/);
  });
});
