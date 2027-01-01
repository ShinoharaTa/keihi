// 撮影の下書き・一覧の行・選択中の見た目（#124）。描画は SSR、選択中の色は style.css の詳細度で確かめる。
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { h } from 'preact';
import type { ViteDevServer } from 'vite';
import { afterSaved, emptyDraft, isDirty, onDay } from '../../pwa/src/capture/draft.ts';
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
  assert.equal(statusLabel('brand_new_state'), '状態不明');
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
    assert.match(out, /class="seg-on" aria-pressed="true">紙/);
    assert.match(out, /class="seg-on" aria-pressed="true">A4/);
    assert.equal((out.match(/type="checkbox" checked/g) ?? []).length, 2);
    assert.match(out, /class="btn btn-primary">送信/);
    assert.match(await render('/src/capture/Capture.tsx', 'CaptureView', { ...props, draft: { ...draft, saving: true } }), /class="btn btn-primary" disabled>送信/);
    assert.doesNotMatch(await render('/src/capture/Capture.tsx', 'CaptureView', { ...props, draft: d }), /クリア/);
  });

  test('送信済み: 取引先・金額・日付・日本語の状態・最新 50 件。無い値は「未入力」', async () => {
    const doc = { id: 'A', received_on: '2026-10-15', kind: 'scan', status: 'needs_review', deadline_on: '2026-10-26', paper_required: false, created_at: '', vendor: 'サンプル商店', amount: 12300, txn_date: '2026-10-14' };
    const out = await render('/src/list/SentList.tsx', 'SentDocs', { docs: [doc, { ...doc, id: 'B', status: 'received', vendor: null, amount: null, txn_date: null }] });
    assert.match(out, /最新 50 件/);
    assert.match(out, /サンプル商店<\/span><span class="doc-amount">¥12,300<\/span>/);
    assert.match(out, /取引日 2026-10-14<\/span><span class="badge">確認待ち/);
    assert.match(out, /取引先は未入力[\s\S]*金額は未入力[\s\S]*受領日 2026-10-15/);
    assert.doesNotMatch(out, />(needs_review|received)</);
    assert.match(await render('/src/list/SentList.tsx', 'SentDocs', { docs: [] }), /まだありません。「撮影」タブから取り込んでください。/);
  });

  test('送信待ちの空表示は .screen の中（PC 幅で左端に寄らない）', async () => {
    const out = await render('/src/queue/QueueList.tsx', 'QueueList', { items: [], today: TODAY });
    assert.match(out, /^<section class="screen"><p class="empty">送信待ちはありません。/);
  });

  test('科目・支払手段: 見出しと、選択中の aria-pressed', async () => {
    const out = await render('/src/review/ReviewCard.tsx', 'ChipGroup', { id: 'x', label: '科目', options: [{ key: '1', label: '会議費', on: true, onClick: noop }, { key: '2', label: '消耗品費', on: false, onClick: noop }] });
    assert.match(out, /<div class="label" id="x">科目<\/div><div class="chips" role="group" aria-labelledby="x">/);
    assert.match(out, /class="chip seg-on" aria-pressed="true">会議費/);
    assert.match(out, /class="chip" aria-pressed="false">消耗品費/);
  });
});

describe('style.css', () => {
  const css = readFileSync(path.resolve(import.meta.dirname, '../../pwa/src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').some((s) => s.trim() === sel)).map((m) => m[2]!).join('');

  test('選択中は .seg button・.chip より詳細度の高いセレクタで、色のほかに枠と太字でも示す', () => {
    for (const sel of ['.seg button.seg-on', '.chip.seg-on']) {
      const body = rule(sel);
      assert.match(body, /background: var\(--accent\)/, sel);
      assert.match(body, /border: 2px/, sel);
      assert.match(body, /font-weight: 700/, sel);
    }
    assert.equal(rule('.seg-on'), '', '単独の .seg-on は .seg button に負けるので使わない');
  });
  test('シートの中のスイッチの枠は縮まない（説明がはみ出さない）', () => {
    assert.match(rule('.m-switchrow-box'), /flex: none/);
  });
});
