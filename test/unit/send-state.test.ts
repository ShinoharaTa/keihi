// 送信の状態機械と send_deal ジョブ（docs/mvp-plan.md T4-2・T4-3）。fake の Provider の障害注入で確かめる。
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyAudit } from '../../src/audit.ts';
import type { Db } from '../../src/db/index.ts';
import { canTransition, DEAL_STATES, dealRowForDocument, ensureDealRow, markNeedsAttention, requeueDeal, type DealState } from '../../src/deals/stateMachine.ts';
import { enqueue, getJob } from '../../src/jobs/queue.ts';
import { runUntilEmpty } from '../../src/jobs/worker.ts';
import { applyMasterItems } from '../../src/masters/sync.ts';
import { createFakeProvider, type FakeProvider } from '../../src/providers/fake/index.ts';
import { createSendDealHandler } from '../../src/worker/handlers/send.ts';
import { remoteRefNumber, type TaxResolver } from '../../src/deals/builder.ts';
import { addDocument, addReview, markUploaded, openTestDb, T0 } from './deals-helpers.ts';
import { makeEnv } from '../contracts/mock.ts';

const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const SEND = 'send_deal';
const resolveTax: TaxResolver = (cat) => ({ taxable_10: 1, taxable_8_reduced: 2, non_taxable: 4, out_of_scope: 3 })[cat];

let root: string;
let n = 0;
let db: Db;
let fake: FakeProvider;
let clock: Date;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'keihi-send-'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  db = openTestDb(path.join(root, `${n++}.db`));
  applyMasterItems(db, 'freee', 'account', [{ remoteId: '104', name: '事業主貸', data: {} }], T0.toISOString());
  applyMasterItems(db, 'freee', 'walletable', [{ remoteId: 'wallet:9', name: '現金', data: { id: 9, type: 'wallet', name: '現金' } }], T0.toISOString());
  fake = createFakeProvider();
  clock = T0;
});

const handlers = () => ({ send_deal: createSendDealHandler(() => ({ provider: fake, resolveTax })) });
async function runAt(min: number) {
  clock = at(min);
  return runUntilEmpty(db, handlers(), { now: () => clock });
}

// 証憑を fake に上げ、provider_uploads に記録する（upload_receipt ジョブの代わり）。
async function uploadReceipt(docId: string): Promise<number> {
  const r = await fake.uploadReceipt({ bytes: Buffer.from('x'), fileName: 'a.jpg', mime: 'image/jpeg', key: `kh-${docId}` });
  markUploaded(db, docId, r.id);
  fake.calls.length = 0;
  return r.id;
}

function setup(o: { uploaded?: boolean } = {}) {
  const doc = addDocument(db);
  addReview(db, doc, { amount: 1100, taxId: '1' });
  return { doc, upload: o.uploaded === false ? Promise.resolve(null) : uploadReceipt(doc) };
}

const methods = () => fake.calls.map((c) => `${c.method}:${c.outcome}`);
const deal = (doc: string) => dealRowForDocument(db, doc, 'freee')!;
const docStatus = (doc: string) => (db.prepare('SELECT status FROM documents WHERE id = ?').get(doc) as { status: string }).status;
const actions = () => (db.prepare('SELECT action FROM audit_log ORDER BY seq').all() as { action: string }[]).map((r) => r.action);

describe('状態機械', () => {
  test('許す遷移だけ', () => {
    const ok: [DealState, DealState][] = [
      ['queued', 'sending'],
      ['sending', 'deal_created'],
      ['sending', 'sending'],
      ['deal_created', 'receipt_linked'],
      ['receipt_linked', 'verified'],
      ['verified', 'needs_attention'],
    ];
    for (const [a, b] of ok) assert.equal(canTransition(a, b), true, `${a} → ${b}`);
    const ng: [DealState, DealState][] = [
      ['queued', 'deal_created'],
      ['deal_created', 'verified'],
      ['verified', 'sending'],
      ['receipt_linked', 'deal_created'],
    ];
    for (const [a, b] of ng) assert.equal(canTransition(a, b), false, `${a} → ${b}`);
    for (const s of DEAL_STATES) assert.equal(canTransition('needs_attention', s), s === 'queued', `needs_attention → ${s}`);
  });
});

describe('needs_attention からの復帰', () => {
  test('requeueDeal: 4xx の要対応を queued に戻し、再送で作る。文書の状態も approved に戻す', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('client');
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.equal(deal(doc).state, 'needs_attention');
    const row = requeueDeal(db, doc, { reason: 'user_retry', now: at(10) })!;
    assert.equal(row.state, 'queued');
    assert.equal(docStatus(doc), 'approved');
    assert.equal(actions().filter((a) => a === 'deal.queued').length, 2); // 作成と戻し
    enqueue(db, SEND, doc, { now: at(10) });
    await runAt(10);
    assert.equal(deal(doc).state, 'receipt_linked');
    // 2 回目は送る前に一覧で照合する（attempts は数え続ける）
    assert.deepEqual(methods(), ['createExpenseDeal:client', 'listDeals:ok', 'createExpenseDeal:ok']);
    assert.equal(fake.state.deals.size, 1);
    assert.equal(verifyAudit(db).ok, true);
  });

  test('requeueDeal: needs_attention でなければ null、freee に取引がある行は戻せない', async () => {
    const { doc, upload } = setup();
    await upload;
    assert.equal(requeueDeal(db, doc, { reason: 'user_retry', now: T0 }), null);
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.equal(requeueDeal(db, doc, { reason: 'user_retry', now: T0 }), null);
    markNeedsAttention(db, deal(doc).id, 'amount_changed', {}, at(1));
    assert.throws(() => requeueDeal(db, doc, { reason: 'user_retry', now: at(2) }), /queued に戻せない/);
    assert.equal(deal(doc).state, 'needs_attention');
  });

  test('build_failed の後に新しい確定版が来たら、新しい下書きで queued に戻して送る', async () => {
    const doc = addDocument(db);
    addReview(db, doc, { amount: 1100, creditAccount: 'owner' }); // 事業主借がマスタに無い
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.equal(deal(doc).attention_reason, 'build_failed');
    addReview(db, doc, { version: 2, amount: 1100, creditAccount: 'cash' });
    enqueue(db, SEND, doc, { now: at(5) });
    await runAt(5);
    const row = deal(doc);
    assert.equal(row.state, 'deal_created');
    assert.equal(row.review_id, `R-${doc}-2`);
    assert.equal(fake.state.deals.get(1)!.amount, 1100);
  });

  test('build_failed をマスタで直して requeueDeal: 同じ確定版でも下書きを作り直して送る', async () => {
    const doc = addDocument(db);
    addReview(db, doc, { amount: 1100, creditAccount: 'owner' });
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.equal(deal(doc).attention_reason, 'build_failed');
    applyMasterItems(db, 'freee', 'account', [{ remoteId: '104', name: '事業主貸', data: {} }, { remoteId: '105', name: '事業主借', data: {} }], at(1).toISOString());
    requeueDeal(db, doc, { reason: 'user_retry', now: at(2) });
    enqueue(db, SEND, doc, { now: at(2) });
    await runAt(2);
    const sent = fake.calls.find((c) => c.method === 'createExpenseDeal')!.args[0] as { details: unknown[]; payments: { fromWalletableId: number }[] };
    assert.equal(sent.details.length, 1);
    assert.equal(sent.payments[0].fromWalletableId, 105);
    assert.equal(deal(doc).state, 'deal_created');
  });

  test('送った後の新しい確定版でも、送る内容が同じ（memo だけの変更など）なら何もしない', async () => {
    const { doc } = setup({ uploaded: false });
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.equal(deal(doc).state, 'deal_created');
    await uploadReceipt(doc); // 下書きの receiptIds は変わるが、比べるときは揃える
    addReview(db, doc, { version: 2, amount: 1100, taxId: '1' });
    enqueue(db, SEND, doc, { now: at(5) });
    await runAt(5);
    const row = deal(doc);
    assert.equal(row.state, 'receipt_linked');
    assert.equal(row.attention_reason, null);
    assert.equal(row.review_id, `R-${doc}-1`);
  });
});

describe('send_deal', () => {
  test('成功: 証憑付きで 1 回作り receipt_linked。現金は決済済み・ref_number・監査ログ', async () => {
    const { doc, upload } = setup();
    const rid = await upload;
    enqueue(db, SEND, doc, { now: T0 });
    assert.deepEqual(await runAt(0), { done: 1, failed: 0 });
    assert.deepEqual(methods(), ['createExpenseDeal:ok']);
    const d = fake.state.deals.get(1)!;
    // freee の管理番号は 20 文字まで。手元の ref_number（kh-<書類 ID>）は長いので、短くした番号で送る。
    assert.equal(d.refNumber, remoteRefNumber(`kh-${doc}`));
    assert.ok(d.refNumber.length <= 20 && d.refNumber.startsWith('kh-'));
    assert.equal(deal(doc).ref_number, `kh-${doc}`);
    assert.equal(d.settled, true);
    const sent = fake.calls.find((c) => c.method === 'createExpenseDeal')!.args[0] as { payments?: unknown };
    assert.deepEqual(sent.payments, [{ date: '2026-10-15', amount: 1100, fromWalletableType: 'wallet', fromWalletableId: 9 }]);
    assert.deepEqual(d.receiptIds, [rid]);
    assert.deepEqual(d.details, [{ accountItemId: 101, taxCode: 1, amount: 1100, description: 'テスト商店' }]);
    const row = deal(doc);
    assert.equal(row.state, 'receipt_linked');
    assert.equal(row.remote_deal_id, '1');
    assert.equal(row.attempts, 1);
    assert.equal(docStatus(doc), 'sent');
    assert.deepEqual(
      actions().filter((a) => a.startsWith('deal.')),
      ['deal.queued', 'deal.sending', 'deal.deal_created', 'deal.receipt_linked'],
    );
    assert.equal(verifyAudit(db).ok, true);
  });

  test('証憑がまだ: 取引を先に作り deal_created。アップロード後の再実行で attachReceipts → receipt_linked', async () => {
    const doc = addDocument(db);
    addReview(db, doc);
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.equal(deal(doc).state, 'deal_created');
    assert.deepEqual(fake.state.deals.get(1)!.receiptIds, []);
    const rid = await uploadReceipt(doc);
    enqueue(db, SEND, doc, { now: at(10) });
    await runAt(10);
    assert.deepEqual(methods(), ['attachReceipts:ok']);
    assert.equal(deal(doc).state, 'receipt_linked');
    assert.deepEqual(fake.state.deals.get(1)!.receiptIds, [rid]);
    assert.equal(fake.state.deals.size, 1);
  });

  test('タイムアウトだが成功: 再送の前に発生日の範囲で一覧を取り、ref_number で既存を採用（取引は 1 件）', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('timeout', { butSucceed: true });
    const job = enqueue(db, SEND, doc, { now: T0 });
    assert.deepEqual(await runAt(0), { done: 0, failed: 1 });
    assert.equal(deal(doc).state, 'sending');
    assert.equal(getJob(db, job)!.run_after, at(1).toISOString()); // バックオフ 1 分
    assert.deepEqual(await runAt(1), { done: 1, failed: 0 });
    assert.deepEqual(methods(), ['createExpenseDeal:timeout', 'listDeals:ok']);
    assert.deepEqual(fake.calls[1].args, [{ startIssueDate: '2026-10-15', endIssueDate: '2026-10-15' }]); // ref_number では絞らない
    assert.equal(fake.state.deals.size, 1);
    assert.equal(deal(doc).state, 'receipt_linked');
    assert.equal(deal(doc).attempts, 1);
  });

  test('タイムアウト（届いていない）: 一覧に無ければ送り直す', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('timeout');
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    await runAt(1);
    assert.deepEqual(methods(), ['createExpenseDeal:timeout', 'listDeals:ok', 'createExpenseDeal:ok']);
    assert.equal(fake.state.deals.size, 1);
    assert.equal(deal(doc).attempts, 2);
  });

  test('5xx が 2 回: 1 → 5 分のバックオフで 3 回目に成功', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('server', { times: 2 });
    const job = enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    await runAt(1);
    assert.equal(getJob(db, job)!.run_after, at(1 + 5).toISOString());
    await runAt(6);
    assert.equal(getJob(db, job)!.state, 'done');
    assert.equal(deal(doc).state, 'receipt_linked');
    assert.equal(fake.state.deals.size, 1);
  });

  test('403（使用制限）は再試行に回す', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('usage_limited');
    const job = enqueue(db, SEND, doc, { now: T0 });
    assert.deepEqual(await runAt(0), { done: 0, failed: 1 });
    assert.equal(getJob(db, job)!.state, 'queued');
    assert.notEqual(deal(doc).state, 'needs_attention');
    await runAt(1);
    assert.equal(deal(doc).state, 'receipt_linked');
  });

  test('4xx: 再送せず needs_attention（ジョブは完了）', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('client');
    const job = enqueue(db, SEND, doc, { now: T0 });
    assert.deepEqual(await runAt(0), { done: 1, failed: 0 });
    assert.equal(getJob(db, job)!.state, 'done');
    const row = deal(doc);
    assert.equal(row.state, 'needs_attention');
    assert.equal(row.attention_reason, 'send_rejected');
    assert.match(row.last_error!, /client\(400\)/);
    assert.equal(docStatus(doc), 'needs_attention');
    await runAt(200);
    assert.deepEqual(methods(), ['createExpenseDeal:client']);
  });

  test('401 invalid_grant: needs_attention にせず 6 時間後に積み直す（再認可待ち）', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('auth_invalid_grant', { times: 2 });
    const job = enqueue(db, SEND, doc, { now: T0 });
    assert.deepEqual(await runAt(0), { done: 1, failed: 0 });
    assert.equal(getJob(db, job)!.state, 'done');
    assert.notEqual(deal(doc).state, 'needs_attention');
    assert.equal(deal(doc).attention_reason, null);
    const queued = () => db.prepare(`SELECT run_after FROM jobs WHERE kind = 'send_deal' AND state = 'queued'`).all().map((r) => (r as { run_after: string }).run_after);
    assert.deepEqual(queued(), [at(360).toISOString()]);
    assert.ok(actions().includes('deal.waiting_reauth'));
    await runAt(359);
    assert.equal(methods().length, 1);
    await runAt(360); // まだ再認可されていない
    assert.deepEqual(queued(), [at(720).toISOString()]);
    await runAt(720);
    assert.equal(deal(doc).state, 'receipt_linked');
    assert.equal(fake.state.deals.size, 1);
  });

  test('build_failed: 既にある queued 行の下書き・発生日は上書きしない', async () => {
    const doc = addDocument(db);
    addReview(db, doc, { amount: 1100 });
    const draft = { refNumber: `kh-${doc}`, issueDate: '2026-10-15', details: [{ accountItemId: 101, taxCode: 1, amount: 1100 }], receiptIds: [], payment: { kind: 'cash' as const } };
    const before = ensureDealRow(db, { documentId: doc, reviewId: `R-${doc}-1`, provider: 'freee', draft }, T0);
    addReview(db, doc, { version: 2, amount: 1100, txnDate: '2026-10-16', creditAccount: 'owner' }); // 事業主借がマスタに無い
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    const row = deal(doc);
    assert.equal(row.attention_reason, 'build_failed');
    assert.match(JSON.parse(row.attention_detail_json!).error, /事業主借/);
    assert.equal(row.draft_json, before.draft_json);
    assert.equal(row.issue_date, '2026-10-15');
    assert.equal(row.ref_number, `kh-${doc}`);
    assert.deepEqual(methods(), []);
  });

  test('最大 6 回で諦めて needs_attention（send_retries_exhausted）、ジョブは failed', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('server', { times: 6 });
    const job = enqueue(db, SEND, doc, { now: T0 });
    for (const m of [0, 1, 6, 36, 156, 276]) await runAt(m);
    assert.equal(getJob(db, job)!.state, 'failed');
    assert.equal(deal(doc).state, 'needs_attention');
    assert.equal(deal(doc).attention_reason, 'send_retries_exhausted');
    assert.equal(fake.state.deals.size, 0);
  });

  test('一覧に同じ ref_number が 2 件: 小さい ID を採用して duplicate_deals', async () => {
    const { doc, upload } = setup();
    await upload;
    fake.failNext('timeout', { butSucceed: true });
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    await fake.createExpenseDeal({ issueDate: '2026-10-15', refNumber: remoteRefNumber(`kh-${doc}`), details: [{ accountItemId: 101, taxCode: 1, amount: 1100 }] });
    await runAt(1);
    const row = deal(doc);
    assert.equal(row.remote_deal_id, '1');
    assert.equal(row.attention_reason, 'duplicate_deals');
    assert.ok(actions().includes('deal.duplicate_found'));
  });

  test('最新の版が approve でなければ送らない', async () => {
    const doc = addDocument(db);
    addReview(db, doc, { version: 1 });
    addReview(db, doc, { version: 2, decision: 'personal' });
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.deepEqual(methods(), []);
    assert.equal(dealRowForDocument(db, doc, 'freee'), null);
    assert.ok(actions().includes('deal.skipped'));
  });

  test('送った後に確定版が変わったら上書きせず needs_attention', async () => {
    const { doc, upload } = setup();
    await upload;
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    addReview(db, doc, { version: 2, amount: 2200 });
    enqueue(db, SEND, doc, { now: at(5) });
    await runAt(5);
    assert.equal(deal(doc).attention_reason, 'review_changed_after_send');
    assert.equal(fake.state.deals.get(1)!.amount, 1100);
    assert.deepEqual(methods(), ['createExpenseDeal:ok']);
  });

  test('取引を作れない確定版（事業主貸が無いのに按分 50）: build_failed で送らない', async () => {
    db.prepare(`INSERT INTO provider_master_versions (provider, kind, remote_id, name, data_json, data_sha256, fetched_at, retired_at) VALUES ('freee', 'account', '104', '事業主貸', '{}', 'x', ?, ?)`).run(at(1).toISOString(), at(1).toISOString());
    const doc = addDocument(db);
    addReview(db, doc, { prorationPct: 50 });
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.deepEqual(methods(), []);
    assert.equal(deal(doc).attention_reason, 'build_failed');
  });

  test('連携カードは未決済（payments を送らない）。事業主借が無いのに owner は build_failed', async () => {
    const card = addDocument(db);
    addReview(db, card, { amount: 1100, taxId: '1', creditAccount: 'card:credit_card:1' });
    enqueue(db, SEND, card, { now: T0 });
    await runAt(0);
    assert.equal(fake.state.deals.get(1)!.settled, false);
    assert.equal((fake.calls[0].args[0] as { payments?: unknown }).payments, undefined);
    const owner = addDocument(db);
    addReview(db, owner, { amount: 1100, taxId: '1', creditAccount: 'owner' });
    enqueue(db, SEND, owner, { now: T0 });
    await runAt(0);
    assert.equal(deal(owner).attention_reason, 'build_failed');
  });

  test('同じ文書のジョブを 2 回積んでも取引は 1 件', async () => {
    const { doc, upload } = setup();
    await upload;
    enqueue(db, SEND, doc, { now: T0 });
    enqueue(db, SEND, doc, { now: T0 });
    await runAt(0);
    assert.equal(fake.state.deals.size, 1);
    assert.equal((db.prepare('SELECT count(*) n FROM deals').get() as { n: number }).n, 1);
  });

  test('freee に取引先が無くても partner_id なしで取引を作り deal_created。店名は明細の備考（freee の Provider とモック。#112）', async () => {
    const env = await makeEnv(path.join(root, `freee-${n++}`), { start: T0 });
    applyMasterItems(env.db, 'freee', 'account', [{ remoteId: '104', name: '事業主貸', data: {} }], T0.toISOString());
    applyMasterItems(env.db, 'freee', 'walletable', [{ remoteId: 'wallet:9', name: '現金', data: { id: 9, type: 'wallet', name: '現金' } }], T0.toISOString());
    const doc = addDocument(env.db);
    addReview(env.db, doc, { amount: 1100, taxId: '1', vendor: 'ダミー未登録商店', prorationPct: 50 });
    enqueue(env.db, SEND, doc, { now: T0 });
    await runUntilEmpty(env.db, { send_deal: createSendDealHandler(() => ({ provider: env.provider, resolveTax })) }, { now: () => T0 });
    const row = dealRowForDocument(env.db, doc, 'freee')!;
    assert.equal(row.state, 'deal_created');
    assert.equal(row.attention_reason, null);
    const posts = env.mock.reqs.filter((r) => r.method === 'POST' && r.url.pathname === '/api/1/deals').map((r) => JSON.parse(String(r.body)));
    assert.equal(posts.length, 1);
    assert.equal('partner_id' in posts[0], false);
    assert.deepEqual(posts[0].details.map((d: { description?: string }) => d.description), ['ダミー未登録商店', 'ダミー未登録商店']);
    env.db.close();
  });
  test('freee が 400 で拒否したら、理由（errors[].messages）を要対応の詳細に残す。last_error には入れない', async () => {
    const env = await makeEnv(path.join(root, `freee-${n++}`), {
      start: T0,
      override: (r) =>
        r.method === 'POST' && r.url.pathname === '/api/1/deals'
          ? new Response(JSON.stringify({ status_code: 400, errors: [{ type: 'status', messages: ['不正なリクエストです。'] }, { type: 'validation', messages: ['ダミーの検証メッセージ', 7] }] }), { status: 400, headers: { 'Content-Type': 'application/json' } })
          : null,
    });
    applyMasterItems(env.db, 'freee', 'account', [{ remoteId: '104', name: '事業主貸', data: {} }], T0.toISOString());
    applyMasterItems(env.db, 'freee', 'walletable', [{ remoteId: 'wallet:9', name: '現金', data: { id: 9, type: 'wallet', name: '現金' } }], T0.toISOString());
    const doc = addDocument(env.db);
    addReview(env.db, doc, { amount: 1100, taxId: '1', vendor: 'ダミー未登録商店', prorationPct: 50 });
    enqueue(env.db, SEND, doc, { now: T0 });
    await runUntilEmpty(env.db, { send_deal: createSendDealHandler(() => ({ provider: env.provider, resolveTax })) }, { now: () => T0 });
    const row = dealRowForDocument(env.db, doc, 'freee')!;
    assert.equal(row.attention_reason, 'send_rejected');
    const detail = JSON.parse(row.attention_detail_json!);
    assert.equal(detail.status, 400);
    assert.deepEqual(detail.remote_messages, ['不正なリクエストです。', 'ダミーの検証メッセージ']);
    assert.doesNotMatch(row.last_error!, /検証メッセージ/);
    env.db.close();
  });
});
