// 口座（money_accounts）の管理（docs/mvp-plan-v3.md T103、requirements-v2.md R-A）。
// - マスタ同期のたびに freee の walletable ごとに 1 行を upsert する（既存の設定は維持し、未判定の口座だけ内訳かどうか調べる）。
// - CSV だけの口座（PayPay 残高など）は API で作る（source = csv）。
// - 設定の変更（PATCH /api/accounts/:id）は、変わった列の前後を監査ログ（money_account.updated）に残す。同じトランザクション。
import { appendAudit } from '../audit.ts';
import { tx, type Db } from '../db/index.ts';
import type { WalletableType } from '../providers/types.ts';
import {
  ACCOUNT_KINDS,
  TAGS,
  getAccount,
  getSyncStatus,
  insertAccount,
  latestBalance,
  listAccounts,
  updateAccountSettings,
  upsertFreeeAccount,
  type AccountKind,
  type AccountProvider,
  type AccountSettings,
  type MoneyAccountRow,
  type SyncStatusRow,
} from './repo.ts';

const KIND_OF: Record<WalletableType, AccountKind> = { bank_account: 'bank', credit_card: 'card', wallet: 'wallet' };
const MCP_VISIBILITIES = ['full', 'summary', 'none'] as const;

export const NAME_MAX = 200;
export const PATTERN_MAX = 200;

// 知らない種類は null（その walletable は口座にしない）。
export function walletableKind(type: string): AccountKind | null {
  return Object.hasOwn(KIND_OF, type) ? KIND_OF[type as WalletableType] : null;
}

// walletable（remote_id は src/masters/sync.ts の walletableRemoteId = `type:id`）ごとに口座を upsert する。
// 知らない種類の walletable は飛ばす（マスタ同期全体は止めない）。
export function upsertWalletableAccounts(
  db: Db,
  provider: AccountProvider,
  walletables: { remoteId: string; type: WalletableType; name: string }[],
  now: string,
): MoneyAccountRow[] {
  return tx(db, () => {
    const out: MoneyAccountRow[] = [];
    for (const w of walletables) {
      const kind = walletableKind(w.type);
      if (kind === null) continue;
      const a = upsertFreeeAccount(db, { provider, freeeWalletableId: w.remoteId, name: w.name, kind, now });
      if (a.breakdown === null && a.kind === 'wallet' && /amazon|アマゾン/.test(a.name.normalize('NFKC').toLowerCase())) {
        out.push(updateAccount(db, a.id, { breakdown: true }, { actor: 'system', user: null }, new Date(now)));
      } else out.push(a);
    }
    return out;
  });
}

export class AccountError extends Error {
  readonly status: 400 | 404;
  readonly reason: string;
  constructor(status: 400 | 404, reason: string) {
    super(reason);
    this.name = 'AccountError';
    this.status = status;
    this.reason = reason;
  }
}

// CSV だけの口座を作る。
export function createCsvAccount(
  db: Db,
  input: { provider: AccountProvider; name: unknown; kind: unknown },
  by: { user: string | null },
  now: Date,
): MoneyAccountRow {
  if (typeof input.name !== 'string' || input.name.trim() === '' || input.name.trim().length > NAME_MAX) throw new AccountError(400, 'invalid_name');
  if (!(ACCOUNT_KINDS as readonly unknown[]).includes(input.kind)) throw new AccountError(400, 'invalid_kind');
  const name = input.name.trim();
  const kind = input.kind as AccountKind;
  return tx(db, () => {
    const a = insertAccount(db, { provider: input.provider, name, kind, source: 'csv', now: now.toISOString() });
    appendAudit(
      db,
      { actor: 'user', action: 'money_account.created', entity: 'money_account', entityId: a.id, payload: { provider: a.provider, name, kind, source: 'csv', user: by.user } },
      now,
    );
    return a;
  });
}

// PATCH の本文（snake_case）→ 設定。知らないキー・型の違いは AccountError(400)。
const PATCH_FIELDS: Record<string, keyof AccountSettings> = {
  default_tag: 'defaultTag',
  mcp_visibility: 'mcpVisibility',
  breakdown: 'breakdown',
  include_in_cashflow: 'includeInCashflow',
  card_settlement_account_id: 'cardSettlementAccountId',
  card_settlement_pattern: 'cardSettlementPattern',
  active: 'active',
};

export function parseAccountPatch(body: Record<string, unknown>): AccountSettings {
  const out: AccountSettings = {};
  for (const [k, v] of Object.entries(body)) {
    const key = PATCH_FIELDS[k];
    if (!key) throw new AccountError(400, `unknown_field: ${k}`);
    const bad = () => new AccountError(400, `invalid_${k}`);
    switch (key) {
      case 'defaultTag':
        if (!(TAGS as readonly unknown[]).includes(v)) throw bad();
        out.defaultTag = v as AccountSettings['defaultTag'];
        break;
      case 'mcpVisibility':
        if (!(MCP_VISIBILITIES as readonly unknown[]).includes(v)) throw bad();
        out.mcpVisibility = v as AccountSettings['mcpVisibility'];
        break;
      case 'includeInCashflow':
      case 'breakdown':
      case 'active':
        if (typeof v !== 'boolean') throw bad();
        out[key] = v;
        break;
      case 'cardSettlementAccountId':
        if (v !== null && typeof v !== 'string') throw bad();
        out.cardSettlementAccountId = v as string | null;
        break;
      case 'cardSettlementPattern':
        if (v !== null && (typeof v !== 'string' || v.length < 1 || v.length > PATTERN_MAX)) throw bad();
        out.cardSettlementPattern = v as string | null;
        break;
    }
  }
  return out;
}

const COLUMN_OF: Record<keyof AccountSettings, keyof MoneyAccountRow> = {
  name: 'name',
  defaultTag: 'default_tag',
  mcpVisibility: 'mcp_visibility',
  breakdown: 'breakdown',
  includeInCashflow: 'include_in_cashflow',
  cardSettlementAccountId: 'card_settlement_account_id',
  cardSettlementPattern: 'card_settlement_pattern',
  active: 'active',
};

// 設定を変え、変わった列だけを監査に残す（何も変わらなければ残さない）。
export function updateAccount(db: Db, id: string, patch: AccountSettings, by: { actor?: 'system'; user: string | null }, now: Date): MoneyAccountRow {
  return tx(db, () => {
    const cur = getAccount(db, id);
    if (!cur) throw new AccountError(404, 'not_found');
    if (cur.kind === 'card' && patch.breakdown) throw new AccountError(400, 'card_breakdown');
    if (patch.breakdown ?? (cur.breakdown === 1)) {
      if (patch.includeInCashflow) throw new AccountError(400, 'breakdown_in_cashflow');
      patch = { ...patch, includeInCashflow: false };
    }
    const sid = patch.cardSettlementAccountId;
    // 引き落とし口座は銀行の口座だけ（自分自身は kind が bank でも不可）。
    if (sid !== undefined && sid !== null && (sid === id || getAccount(db, sid)?.kind !== 'bank')) throw new AccountError(400, 'invalid_card_settlement_account_id');
    const next = updateAccountSettings(db, id, patch, now.toISOString())!;
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of Object.keys(patch) as (keyof AccountSettings)[]) {
      const col = COLUMN_OF[k];
      if (cur[col] !== next[col]) changes[col] = { from: cur[col], to: next[col] };
    }
    if (Object.keys(changes).length) {
      appendAudit(db, { actor: by.actor ?? 'user', action: 'money_account.updated', entity: 'money_account', entityId: id, payload: { changes, user: by.user } }, now);
    }
    return next;
  });
}

export type AccountView = Omit<MoneyAccountRow, 'breakdown' | 'include_in_cashflow' | 'active'> & {
  breakdown?: boolean;
  include_in_cashflow: boolean;
  active: boolean;
  sync_status: Omit<SyncStatusRow, 'account_id'> | null;
  latest_balance: { as_of_date: string; balance: number; source: string } | null;
};

export function accountView(db: Db, a: MoneyAccountRow): AccountView {
  const s = getSyncStatus(db, a.id);
  const b = latestBalance(db, a.id);
  const { breakdown, ...account } = a;
  return {
    ...account,
    ...(breakdown === null ? {} : { breakdown: breakdown === 1 }),
    include_in_cashflow: breakdown !== 1 && a.include_in_cashflow === 1,
    active: a.active === 1,
    sync_status: s
      ? {
          last_sync_at: s.last_sync_at,
          last_ok_at: s.last_ok_at,
          last_error: s.last_error,
          last_csv_at: s.last_csv_at,
          backfill_done_until: s.backfill_done_until,
          remote_sync_status: s.remote_sync_status,
          remote_last_synced_at: s.remote_last_synced_at,
          remote_checked_at: s.remote_checked_at,
        }
      : null,
    latest_balance: b ? { as_of_date: b.as_of_date, balance: b.balance, source: b.source } : null,
  };
}

export function listAccountViews(db: Db): AccountView[] {
  return listAccounts(db).map((a) => accountView(db, a));
}
