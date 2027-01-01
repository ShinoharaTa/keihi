// 書類の一覧の行（確認待ち・送信済み）。1 行目に取引先と金額、2 行目に日付と状態。描画だけ（hooks は使わない）。
import type { ComponentChildren } from 'preact';
import { formatAmount } from '../review/model.ts';

// GET /api/documents の項目のうち、行に出すもの。値は最新の確定の版、無ければ最新の抽出（無い・古いサーバーでは null / undefined）。
export type DocSummary = { received_on: string; vendor?: string | null; amount?: number | null; txn_date?: string | null };

// 日付: 取引日があればそれ、無ければ受領日。
export const docDate = (d: DocSummary): string => (d.txn_date ? `取引日 ${d.txn_date}` : `受領日 ${d.received_on}`);

export function DocLines({ d, children }: { d: DocSummary; children?: ComponentChildren }) {
  return (
    <>
      <div class="doc-main">
        <span class={d.vendor ? 'doc-vendor' : 'doc-vendor doc-none'}>{d.vendor || '取引先は未入力'}</span>
        <span class={d.amount ? 'doc-amount' : 'doc-amount doc-none'}>{d.amount ? formatAmount(d.amount) : '金額は未入力'}</span>
      </div>
      <div class="doc-meta">
        <span class="sub nowrap">{docDate(d)}</span>
        {children}
      </div>
    </>
  );
}
