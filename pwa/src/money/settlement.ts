// 引落元が未設定のカード（利用と銀行の引落を二重に数える）。上の警告帯は起動時の JS（Money.tsx）で出すので、大きな model.ts とは分けておく。
import type { Account } from './model.ts';

export const needsSettlement = (a: Account): boolean => a.kind === 'card' && !a.breakdown && a.active && (!a.card_settlement_account_id || !a.card_settlement_pattern);
