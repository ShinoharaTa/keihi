// 口座の API と明細の同期の API（docs/mvp-plan-v3.md T103・T104）。app.request() で叩く（ポートを開かない）。
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Hono } from 'hono';
import { verifyAudit } from '../../src/audit.ts';
import { detectTransfers } from '../../src/bank/transfers.ts';
import { buildOverview } from '../../src/bank/overview.ts';
import { buildForecast } from '../../src/cashflow/forecast.ts';
import { listExpenseTxnsForDetect, listLargeExpenseTxns } from '../../src/cashflow/repo.ts';
import { expensesSummary } from '../../src/expenses/summary.ts';
import type { MonthlySummary, TxnPage } from '../../src/bank/summary.ts';
import { insertBankTxn, upsertFreeeAccount, appendBalance, getAccountByWalletable, updateSyncStatus } from '../../src/bank/repo.ts';
import { openDb, type Db } from '../../src/db/index.ts';
import { migrate } from '../../src/db/migrate.ts';
import { syncMasters } from '../../src/masters/sync.ts';
import { createFakeProvider, DEFAULT_MASTERS } from '../../src/providers/fake/index.ts';
import { createApp } from '../../src/web/app.ts';
import { createAuth } from '../../src/web/auth.ts';

const LOCAL = '127.0.0.1:8795';
const USER = 'test@example.com';
const T0 = new Date('2026-11-06T03:00:00.000Z');

let db: Db;
let app: Hono;
let clock: Date;
let triggered: number;

beforeEach(async () => {
  db = openDb(':memory:');
  migrate(db);
  clock = T0;
  triggered = 0;
  await syncMasters(
    db,
    createFakeProvider({ masters: { ...DEFAULT_MASTERS, walletables: [{ id: 1, type: 'credit_card', name: 'テストカード' }, { id: 2, type: 'bank_account', name: 'テスト銀行' }] } }),
    { providerName: 'freee', accountProvider: 'fake', now: () => T0 },
  );
  app = createApp({
    db,
    objectsDir: '/nonexistent',
    config: {
      ingest: { maxBytes: 1024 },
      calendar: { deadlineMode: 'early', yearEndHolidays: false },
      deadline: { countFrom: 'receipt_day' },
      retention: { years: 7, extraYears: 1, start: 'next_year_0316' },
      cashflow: { unplannedLookbackMonths: 6, reserveMonths: 3, includeUnplannedIncome: false },
      provider: { kind: 'fake' },
    },
    auth: createAuth({ allowedUsers: [USER], allowedHosts: [LOCAL] }),
    triggerWorker: () => void triggered++,
    now: () => clock,
  });
});

function req(p: string, opts: { method?: string; body?: unknown; user?: string } = {}) {
  const headers: Record<string, string> = { Host: LOCAL, 'Tailscale-User-Login': opts.user ?? USER };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  return app.request(`http://${LOCAL}${p}`, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}

const bankId = () => getAccountByWalletable(db, 'fake', 'bank_account:2')!.id;

describe('口座の API', () => {
  test('GET /api/accounts は sync_status と最新残高も返す', async () => {
    updateSyncStatus(db, bankId(), {
      lastOkAt: T0.toISOString(),
      backfillDoneUntil: '2026-08-06',
      remoteSyncStatus: 'token_refresh_error',
      remoteLastSyncedAt: '2026-11-01T08:00:00.000+09:00',
      remoteCheckedAt: T0.toISOString(),
    });
    appendBalance(db, { accountId: bankId(), asOfDate: '2026-11-06', balance: 51000, source: 'freee_walletable', now: T0.toISOString() });
    const r = await req('/api/accounts');
    assert.equal(r.status, 200);
    const { accounts } = (await r.json()) as { accounts: Record<string, unknown>[] };
    assert.deepEqual(accounts.map((a) => [a.name, a.kind, a.include_in_cashflow, a.active]), [
      ['テストカード', 'card', true, true],
      ['テスト銀行', 'bank', true, true],
    ]);
    assert.equal(accounts[0].sync_status, null);
    assert.equal(accounts[0].latest_balance, null);
    assert.deepEqual(accounts[1].sync_status, {
      last_sync_at: null,
      last_ok_at: T0.toISOString(),
      last_error: null,
      last_csv_at: null,
      backfill_done_until: '2026-08-06',
      remote_sync_status: 'token_refresh_error',
      remote_last_synced_at: '2026-11-01T08:00:00.000+09:00',
      remote_checked_at: T0.toISOString(),
    });
    assert.deepEqual(accounts[1].latest_balance, { as_of_date: '2026-11-06', balance: 51000, source: 'freee_walletable' });
  });

  test('POST /api/accounts は CSV だけの口座を作り、監査に残す', async () => {
    const r = await req('/api/accounts', { method: 'POST', body: { name: ' PayPay 残高 ', kind: 'paypay' } });
    assert.equal(r.status, 201);
    const a = (await r.json()) as Record<string, unknown>;
    assert.deepEqual([a.name, a.kind, a.source, a.provider, a.freee_walletable_id, a.default_tag, a.mcp_visibility], ['PayPay 残高', 'paypay', 'csv', 'fake', null, 'unset', 'summary']);
    const audit = db.prepare(`SELECT actor, entity_id, payload_json FROM audit_log WHERE action = 'money_account.created'`).get() as { actor: string; entity_id: string; payload_json: string };
    assert.equal(audit.entity_id, a.id);
    assert.equal(JSON.parse(audit.payload_json).user, USER);
    assert.equal((await req('/api/accounts', { method: 'POST', body: { name: '', kind: 'paypay' } })).status, 400);
    assert.equal((await req('/api/accounts', { method: 'POST', body: { name: 'x', kind: 'stock' } })).status, 400);
    assert.equal((await req('/api/accounts', { method: 'POST', body: { name: 'x'.repeat(201), kind: 'paypay' } })).status, 400);
    assert.equal((await req('/api/accounts', { method: 'POST', body: { name: 'x'.repeat(200), kind: 'paypay' } })).status, 201);
    assert.equal((await req('/api/accounts', { method: 'POST', body: [] })).status, 400);
  });

  test('PATCH /api/accounts/:id は変わった列だけを監査に残す', async () => {
    const card = getAccountByWalletable(db, 'fake', 'credit_card:1')!.id;
    const body = { default_tag: 'business', mcp_visibility: 'none', include_in_cashflow: false, card_settlement_account_id: bankId(), card_settlement_pattern: 'ﾃｽﾄｶｰﾄﾞ', active: true };
    const r = await req(`/api/accounts/${card}`, { method: 'PATCH', body });
    assert.equal(r.status, 200);
    const a = (await r.json()) as Record<string, unknown>;
    assert.deepEqual([a.default_tag, a.mcp_visibility, a.include_in_cashflow, a.card_settlement_account_id, a.card_settlement_pattern, a.active], ['business', 'none', false, bankId(), 'ﾃｽﾄｶｰﾄﾞ', true]);
    const rows = db.prepare(`SELECT entity_id, payload_json FROM audit_log WHERE action = 'money_account.updated'`).all() as { entity_id: string; payload_json: string }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0].entity_id, card);
    const p = JSON.parse(rows[0].payload_json);
    assert.equal(p.user, USER);
    assert.deepEqual(Object.keys(p.changes).sort(), ['card_settlement_account_id', 'card_settlement_pattern', 'default_tag', 'include_in_cashflow', 'mcp_visibility']);
    assert.deepEqual(p.changes.default_tag, { from: 'unset', to: 'business' });
    assert.deepEqual(p.changes.include_in_cashflow, { from: 1, to: 0 });
    // 同じ値をもう一度送っても監査は増えない。
    assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body })).status, 200);
    assert.equal((db.prepare(`SELECT count(*) n FROM audit_log WHERE action = 'money_account.updated'`).get() as { n: number }).n, 1);
    assert.equal(verifyAudit(db).ok, true);
  });

  test('PATCH の不正は 400、無い口座は 404', async () => {
    const card = getAccountByWalletable(db, 'fake', 'credit_card:1')!.id;
    for (const body of [{ default_tag: 'x' }, { mcp_visibility: 1 }, { include_in_cashflow: 1 }, { active: 'yes' }, { card_settlement_pattern: 3 }, { name: 'x' }, { kind: 'bank' }]) {
      assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body: { card_settlement_account_id: card } })).status, 400);
    assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body: { card_settlement_account_id: 'NOPE' } })).status, 400);
    // 引き落とし口座は bank だけ。
    const paypay = ((await (await req('/api/accounts', { method: 'POST', body: { name: 'PayPay', kind: 'paypay' } })).json()) as { id: string }).id;
    assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body: { card_settlement_account_id: paypay } })).status, 400);
    // パターンは 1〜200 文字。
    assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body: { card_settlement_pattern: '' } })).status, 400);
    assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body: { card_settlement_pattern: 'x'.repeat(201) } })).status, 400);
    assert.equal((await req(`/api/accounts/${card}`, { method: 'PATCH', body: { card_settlement_pattern: 'x'.repeat(200) } })).status, 200);
    assert.equal((await req('/api/accounts/NOPE', { method: 'PATCH', body: { active: false } })).status, 404);
    assert.equal((db.prepare(`SELECT count(*) n FROM audit_log WHERE action = 'money_account.updated'`).get() as { n: number }).n, 1); // 200 文字のパターンだけ
  });

  test('allowed_users 以外は拒否', async () => {
    for (const [method, p] of [['GET', '/api/accounts'], ['POST', '/api/accounts'], ['PATCH', `/api/accounts/${bankId()}`], ['POST', '/api/bank/sync'], ['GET', '/api/bank/status']]) {
      assert.equal((await req(p, { method, user: 'other@example.com', body: method === 'GET' ? undefined : {} })).status, 403, `${method} ${p}`);
    }
    assert.equal((db.prepare(`SELECT count(*) n FROM jobs`).get() as { n: number }).n, 0);
  });
});

describe('同期の API', () => {
  test('POST /api/bank/sync は積んで worker を起こす。10 分以内は積まない', async () => {
    const a = await req('/api/bank/sync', { method: 'POST' });
    assert.equal(a.status, 200);
    const ja = (await a.json()) as { job_id: number; created: boolean };
    assert.equal(ja.created, true);
    assert.equal(triggered, 1);
    db.prepare(`UPDATE jobs SET state = 'done'`).run();
    clock = new Date(T0.getTime() + 9 * 60_000);
    const b = await req('/api/bank/sync', { method: 'POST' });
    assert.equal(b.status, 200);
    assert.deepEqual(await b.json(), { job_id: ja.job_id, created: false });
    assert.equal(triggered, 1);
    clock = new Date(T0.getTime() + 11 * 60_000);
    assert.equal(((await (await req('/api/bank/sync', { method: 'POST' })).json()) as { created: boolean }).created, true);
    assert.equal((db.prepare(`SELECT count(*) n FROM jobs WHERE kind = 'sync_bank'`).get() as { n: number }).n, 2);
  });

  test('GET /api/bank/status と /api/status の bank', async () => {
    updateSyncStatus(db, bankId(), {
      lastSyncAt: T0.toISOString(),
      lastOkAt: T0.toISOString(),
      backfillDoneUntil: '2026-08-06',
      remoteSyncStatus: 'success',
      remoteLastSyncedAt: '2026-11-06T09:00:00.000+09:00',
      remoteCheckedAt: T0.toISOString(),
    });
    const card = getAccountByWalletable(db, 'fake', 'credit_card:1')!.id;
    updateSyncStatus(db, card, { lastSyncAt: T0.toISOString(), lastError: 'server(500): x' });
    const r = await req('/api/bank/status');
    assert.equal(r.status, 200);
    const { accounts } = (await r.json()) as { accounts: Record<string, unknown>[] };
    assert.deepEqual(accounts, [
      { account_id: card, name: 'テストカード', kind: 'card', source: 'freee', active: true, last_sync_at: T0.toISOString(), last_ok_at: null, last_error: 'server(500): x', last_csv_at: null, backfill_done_until: null, remote_sync_status: null, remote_last_synced_at: null, remote_checked_at: null },
      {
        account_id: bankId(),
        name: 'テスト銀行',
        kind: 'bank',
        source: 'freee',
        active: true,
        last_sync_at: T0.toISOString(),
        last_ok_at: T0.toISOString(),
        last_error: null,
        last_csv_at: null,
        backfill_done_until: '2026-08-06',
        remote_sync_status: 'success',
        remote_last_synced_at: '2026-11-06T09:00:00.000+09:00',
        remote_checked_at: T0.toISOString(),
      },
    ]);
    const s = (await (await req('/api/status')).json()) as { bank: unknown };
    assert.deepEqual(s.bank, { accounts: 2, last_ok_at: T0.toISOString(), errors: 1, latest_txn_date: null });
  });
});

describe('内訳の口座', () => {
  const sync = () => syncMasters(db, createFakeProvider({ masters: { ...DEFAULT_MASTERS, walletables: [
    { id: 1, type: 'credit_card', name: 'Amazonカード' },
    { id: 2, type: 'bank_account', name: 'アマゾン銀行' },
    { id: 3, type: 'wallet', name: 'Amazon' },
    { id: 4, type: 'wallet', name: 'Amazonビジネス' },
    { id: 5, type: 'wallet', name: '通販 ＡＭＡＺＯＮ' },
    { id: 6, type: 'wallet', name: 'ｱﾏｿﾞﾝ' },
    { id: 7, type: 'wallet', name: '電子マネー' },
  ] } }), { providerName: 'freee', accountProvider: 'fake', now: () => T0 });
  const account = (key: string) => getAccountByWalletable(db, 'fake', key)!;
  const patch = (id: string, body: unknown) => req('/api/accounts/' + id, { method: 'PATCH', body });
  const add = (accountId: string, side: 'income' | 'expense', txnDate = '2026-11-03') =>
    insertBankTxn(db, { accountId, txnDate, amount: 3000, side, description: 'Amazon', descriptionNorm: 'amazon', now: T0.toISOString() });

  test('既存・新規 wallet だけを判定して監査し、手動解除を次の同期でも維持する', async () => {
    upsertFreeeAccount(db, { provider: 'fake', freeeWalletableId: 'wallet:3', kind: 'wallet', name: 'Amazon', now: T0.toISOString() });
    await sync();
    for (const key of ['wallet:3', 'wallet:4', 'wallet:5', 'wallet:6']) {
      const a = account(key);
      assert.deepEqual([a.breakdown, a.include_in_cashflow], [1, 0]);
      const log = db.prepare("SELECT payload_json FROM audit_log WHERE actor='system' AND action='money_account.updated' AND entity_id=?").get(a.id)!;
      assert.deepEqual(JSON.parse(String(log.payload_json)).changes, { breakdown: { from: null, to: 1 }, include_in_cashflow: { from: 1, to: 0 } });
    }
    for (const key of ['credit_card:1', 'bank_account:2', 'wallet:7']) {
      const a = account(key);
      assert.deepEqual([a.breakdown, a.include_in_cashflow], [null, 1]);
    }
    const id = account('wallet:3').id;
    assert.equal((await patch(id, { include_in_cashflow: true })).status, 400);
    assert.equal((await patch(id, { breakdown: false })).status, 200);
    await sync();
    const a = account('wallet:3');
    assert.deepEqual([a.breakdown, a.include_in_cashflow], [0, 0]);
    assert.equal(verifyAudit(db).ok, true);
  });

  test('支払いだけを集計し、除外額と明細一覧の合計が合う。残高や予定外の目安に内訳を混ぜない', async () => {
    await sync();
    const card = account('credit_card:1').id;
    const wallet = account('wallet:3').id;
    const payment = add(card, 'expense');
    const item = add(wallet, 'expense');
    add(bankId(), 'income', '2026-11-06');
    assert.deepEqual(detectTransfers(db, { windowDays: 3, now: T0 }), []);
    appendBalance(db, { accountId: wallet, asOfDate: '2026-11-05', balance: 99000, source: 'freee_walletable', now: T0.toISOString() });
    // 旧設定が残っても、内訳なら見通しから除く。
    db.prepare('UPDATE money_accounts SET include_in_cashflow=1 WHERE id=?').run(wallet);
    const m = await (await req('/api/summary/monthly?month=2026-11')).json() as MonthlySummary;
    assert.equal(m.total.expense, 3000);
    assert.equal(m.total.income, 3000);
    assert.deepEqual(m.excluded.find((e) => e.kind === 'breakdown'), { kind: 'breakdown', count: 1, expense: 3000, income: 0 });
    const list = async (filter: string) => (await (await req('/api/bank_txns?side=expense&from=2026-11-01&to=2026-11-30' + filter)).json() as TxnPage).items;
    const all = await list('');
    assert.equal(all.find((t) => t.id === item.id)?.exclusion_reason, 'breakdown');
    assert.equal(all.reduce((n, t) => n + t.amount, 0), m.total.expense + m.excluded.reduce((n, e) => n + e.expense, 0));
    const counted = await list('&excluded=0&tag=unset&category=none');
    assert.deepEqual(counted.map((t) => t.id), [payment.id]);
    assert.equal(m.by_tag_category[0].expense_count, counted.length);
    assert.equal(m.by_tag_category[0].expense, counted[0].amount);
    const home = () => buildOverview(db, { today: '2026-11-06' });
    assert.equal(home().this_month.expense, 3000);
    assert.equal(home().untagged_count, 2); // カードと銀行入金
    assert.equal(home().balances.total, 0);
    assert.deepEqual(listExpenseTxnsForDetect(db, '2026-11-01', '2026-11-30').map((t) => t.id), [payment.id]);
    assert.deepEqual(listLargeExpenseTxns(db, '2026-11-01', '2026-11-30', 3000).map((t) => t.id), [payment.id]);
    await patch(bankId(), { default_tag: 'private' });
    assert.equal(home().untagged_count, 1);
    add(bankId(), 'income', '2026-10-01');
    assert.equal(buildForecast(db, { today: '2026-12-01', unplannedLookbackMonths: 1 }).unplanned_out_per_month, 3000);
    for (const id of [wallet, card]) await patch(id, { default_tag: 'business' });
    assert.equal(home().receipt_waiting_count, 1);
    assert.equal(expensesSummary(db, ['2026-11']).total.amount, 3000);
  });

  test('カードを内訳にする変更は拒否し、引落を除いた利用額が残る', async () => {
    const card = account('credit_card:1').id;
    await patch(card, { card_settlement_account_id: bankId(), card_settlement_pattern: 'Amazon' });
    add(card, 'expense');
    add(bankId(), 'expense');
    assert.equal(detectTransfers(db, { windowDays: 3, now: T0 })[0].kind, 'card_settlement');
    assert.equal((await patch(card, { breakdown: true })).status, 400);
    assert.equal(buildOverview(db, { today: '2026-11-06' }).this_month.expense, 3000);
  });

  for (const side of ['expense', 'income'] as const) {
    test(`内訳解除後も新しい振替だけが有効（元の明細は ${side}）`, async () => {
      await sync();
      const original = account('wallet:7').id;
      const first = add(original, side);
      add(bankId(), side === 'expense' ? 'income' : 'expense');
      const detect = () => detectTransfers(db, { windowDays: 3, now: T0 });
      assert.equal(detect().length, 1);
      await patch(original, { breakdown: true });
      const other = account('wallet:3').id;
      await patch(other, { breakdown: false });
      add(other, side);
      assert.equal(detect().length, 1);
      await patch(original, { breakdown: false });
      assert.deepEqual(detect(), []);
      const page = await (await req('/api/bank_txns?excluded=0')).json() as TxnPage;
      assert.deepEqual(page.items.map((t) => t.id), [first.id]);
    });
  }

  test('振替検出後に内訳に変えても相手の入金が戻る', async () => {
    await sync();
    const id = account('wallet:7').id;
    add(id, 'expense');
    add(bankId(), 'income');
    assert.equal(detectTransfers(db, { windowDays: 3, now: T0 }).length, 1);
    assert.equal((await patch(id, { breakdown: true })).status, 200);
    assert.equal(account('wallet:7').include_in_cashflow, 0);
    assert.equal(buildOverview(db, { today: '2026-11-06' }).this_month.income, 3000);
  });
});
