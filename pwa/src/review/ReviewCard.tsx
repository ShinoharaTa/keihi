// surface で許可された欄と操作だけを描画する。本人の編集は差分で持ち、409 後も最新のカードに重ねる。
import { useLayoutEffect, useState } from 'preact/hooks';
import { Button, focusField } from '../ui/Button.tsx';
import { Choice } from '../ui/Choice.tsx';
import { clearStash, peekStash, reloadPage, useStash } from '../ui/stash.ts';
import { findComponent, renderableComponents, type DecisionAction, type TaxCategory } from './catalog.ts';
import {
  ACTION_LABELS,
  changedValues,
  daysLeftText,
  formatAmount,
  integrityCheckedText,
  isUrgent,
  missingRequired,
  FIELD_LABELS,
  parseAmount,
  pickCandidate,
  TAX_LABELS,
  type CardResponse,
  type Values,
} from './model.ts';

type Props = {
  card: CardResponse;
  saved: boolean;
  busy: boolean;
  onDecide: (action: DecisionAction, draft: Values, integrityChecked?: boolean) => void;
  onReturn: () => void;
  onLater: () => void;
};
type Edit = { changes: Partial<Values>; amount?: string; checked?: boolean };
export const reviewKey = (id: string) => 'review:' + id;

export function Preview({ src, loadZoom = () => import('./Zoom.tsx') }: { src: string; loadZoom?: () => Promise<typeof import('./Zoom.tsx')> }) {
  const [zoomError, setZoomError] = useState(false);
  const [Zoom, setZoom] = useState<typeof import('./Zoom.tsx').Zoom | null>(null);
  const [failed, setFailed] = useState(false);
  if (failed) return <div class="receipt">画像を表示できません。原本を確認してください。</div>;
  return (
    <div class="receipt">
      <img src={src} alt="領収書" onError={() => setFailed(true)} />
      <button
        type="button"
        class="btn"
        onClick={async () => {
          try {
            const mod = await loadZoom();
            setZoomError(false);
            setZoom(() => mod.Zoom);
          } catch {
            setZoomError(true);
          }
        }}
      >
        拡大
      </button>
      {/* 読み込みに失敗したチャンクは、同じページの中ではもう一度押しても読めない。入力が残っていれば reloadPage が先に確かめる */}
      {zoomError && (
        <div class="zoom-error" role="alert">
          <p>拡大を開けませんでした。ページを再読み込みしてください。</p>
          <button type="button" class="btn" onClick={reloadPage}>
            再読み込み
          </button>
        </div>
      )}
      {Zoom && <Zoom src={src} close={() => setZoom(null)} />}
    </div>
  );
}

export function ReviewCard({ card, saved, busy, onDecide, onReturn, onLater }: Props) {
  const comps = renderableComponents(card.surface);
  const dm = card.dataModel;
  const key = reviewKey(dm.document_id);
  const [edit, update] = useState<Edit>(() => peekStash<Edit>(key) ?? { changes: {} });
  useLayoutEffect(() => {
    if (saved) update({ changes: {} });
  }, [saved]);
  const draft = { ...dm.values, ...edit.changes };
  // 金額は無効な入力途中の文字列も残す。その間は最新値で確定させない。
  if (edit.amount !== undefined) draft.amount = parseAmount(edit.amount);
  const checked = !!(dm.integrity_checked_at || dm.integrity_checked || edit.checked);
  const dirty = Object.keys(edit.changes).length > 0 || edit.checked || edit.amount !== undefined;
  useStash(saved ? null : key, dirty ? edit : null, onReturn);
  const set = (patch: Partial<Values>, raw = edit.amount) => {
    const changes = changedValues(dm.values, { ...draft, ...patch });
    update({ ...edit, changes, amount: changes.amount === undefined && (!raw || parseAmount(raw) !== null) ? undefined : raw });
  };

  const thumb = findComponent(comps, 'ReceiptThumb');
  const amount = findComponent(comps, 'AmountField');
  const date = findComponent(comps, 'DateField');
  const vendor = findComponent(comps, 'VendorField');
  const chips = findComponent(comps, 'AccountChips');
  const accountSheet = findComponent(comps, 'AccountSheet');
  const payment = findComponent(comps, 'PaymentChips');
  const bar = findComponent(comps, 'DecisionBar');
  const missing = missingRequired(draft)[0];
  const scan = dm.integrity_checked !== undefined;
  const guide = missing ? FIELD_LABELS[missing] + (['account_id', 'payment', 'tax_id'].includes(missing) ? 'を選んでください' : 'を入力してください') : null;
  const other = !chips?.candidates.some((c) => c.account_id === draft.account_id);
  const [query, search] = useState('');
  const [accountsOpen, expand] = useState(false);
  return (
    <>
      {thumb ? <Preview src={'/api/documents/' + encodeURIComponent(thumb.document_id) + '/thumbnail'} /> : <div class="receipt">原本を確認してください。</div>}
      <section class="review-form">
        <fieldset disabled={busy} class="review-fields">
          <div class="review-info">
            <span class={isUrgent(dm.days_left) ? 'badge' : 'sub'}>{daysLeftText(dm.days_left)}</span>
            <span class="sub">期限 {dm.deadline_on}</span>
          </div>
          {vendor && (
            <label class="label">
              取引先（必須）
              <input id="rv-vendor" class="field" value={draft.vendor ?? ''} maxLength={100} onInput={(e) => set({ vendor: e.currentTarget.value || null })} />
            </label>
          )}
          <div class={(draft.amount ?? 0) >= 10000000 ? 'review-large' : 'review-numbers'}>
            {date && (
              <label class="label">
                日付（必須）
                <input id="rv-txn_date" class="field" type="date" value={draft.txn_date ?? ''} onInput={(e) => set({ txn_date: e.currentTarget.value || null })} />
              </label>
            )}
            {amount && (
              <label class="label">
                金額（円・必須）
                <input
                  id="rv-amount"
                  class="field"
                  inputMode="numeric"
                  value={edit.amount ?? draft.amount?.toLocaleString('ja-JP') ?? ''}
                  onInput={(e) => set({ amount: parseAmount(e.currentTarget.value) }, e.currentTarget.value)}
                />
                {amount.by_rate.length > 0 && <span class="sub">{amount.by_rate.map((r) => TAX_LABELS[r.category] + ' ' + formatAmount(r.amount_incl_tax)).join(' / ')}</span>}
                {dm.warnings.includes('amount_mismatch') && <span class="msg">内訳と合計が一致しません。金額を確認してください。</span>}
              </label>
            )}
          </div>
          {chips && (
            <div>
              <div class="label">科目（必須）</div>
              <Choice
                id="rv-account_id"
                label="科目"
                options={chips.candidates.map((c) => ({ label: c.name, value: c.account_id }))}
                value={draft.account_id}
                onChange={(id) => {
                  set(
                    pickCandidate(
                      draft,
                      chips.candidates.find((c) => c.account_id === id)!,
                    ),
                  );
                  expand(false);
                }}
              />
              {accountSheet && (
                <details open={accountsOpen || (other && !!draft.account_id) || !chips.candidates.length} onToggle={(e) => expand(e.currentTarget.open)}>
                  <summary>他の科目</summary>
                  <label class="label">
                    科目を検索
                    <input class="field" value={query} onInput={(e) => search(e.currentTarget.value)} />
                  </label>
                  <label class="label">
                    科目を選ぶ
                    <select
                      id="rv-other"
                      class="field"
                      value={other ? (draft.account_id ?? '') : ''}
                      onChange={(e) => {
                        const a = dm.accounts.find((x) => x.id === e.currentTarget.value);
                        if (a) set({ account_id: a.id, tax_id: a.private ? 'out_of_scope' : draft.tax_id });
                      }}
                    >
                      <option value="" disabled>
                        選んでください
                      </option>
                      {dm.accounts
                        .filter((a) => a.id === draft.account_id || a.name.includes(query.trim()))
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </details>
              )}
            </div>
          )}
          {payment && (
            <div>
              <div class="label">支払手段（必須）</div>
              <Choice id="rv-payment" label="支払手段" options={payment.options.map((o) => ({ value: o.id, label: o.label }))} value={draft.payment} onChange={(payment) => set({ payment })} />
            </div>
          )}
          {chips && (
            <label class="label">
              税区分（必須）
              <select id="rv-tax_id" class="field" value={draft.tax_id ?? ''} onChange={(e) => set({ tax_id: e.currentTarget.value as TaxCategory })}>
                <option value="" disabled>
                  選んでください
                </option>
                {Object.entries(TAX_LABELS).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {vendor && (
            <label class="label">
              登録番号
              <input
                class="field"
                id="rv-invoice"
                placeholder="T と数字13桁"
                value={draft.invoice_reg_no ?? ''}
                maxLength={20}
                onInput={(e) => {
                  const v = e.currentTarget.value.trim();
                  set({ invoice_reg_no: v || null, qualified_invoice: !!v });
                }}
              />
            </label>
          )}
          {dirty && (
            <Button
              onClick={() => {
                clearStash(key);
                update({ changes: {} });
              }}
            >
              変更を戻す
            </Button>
          )}
          {scan && <IntegrityCheck checked={checked} checkedAt={dm.integrity_checked_at ?? null} onChange={(checked) => update({ ...edit, checked })} />}
        </fieldset>
        {bar && (
          <div class="review-actions">
            <p class="sub key-help">⌘↵ / Ctrl+↵ で確定　Esc で閉じる</p>
            {bar.actions.includes('approve') && (
              <Button
                kind="primary"
                guide={guide}
                disabled={busy}
                onGuide={() => {
                  if (missing === 'account_id' && !chips?.candidates.length) {
                    expand(true);
                    requestAnimationFrame(() => focusField('rv-other'));
                  } else focusField('rv-' + missing);
                }}
                onClick={() => onDecide('approve', draft, scan ? checked : undefined)}
              >
                {ACTION_LABELS.approve}
              </Button>
            )}
            <div>
              {bar.actions
                .filter((a) => a !== 'approve')
                .map((a) => (
                  <Button key={a} disabled={busy} onClick={() => onDecide(a, draft)}>
                    {ACTION_LABELS[a]}
                  </Button>
                ))}
              <Button disabled={busy} onClick={onLater}>
                後回しにする
              </Button>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
export function IntegrityCheck({ checked, checkedAt, onChange }: { checked: boolean; checkedAt: string | null; onChange: (v: boolean) => void }) {
  const done = checkedAt !== null;
  return (
    <label class="toggle">
      <input type="checkbox" checked={done || checked} disabled={done} onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)} />
      <span>欠け・折れ・裏面を確認しました。</span>
      {done && <span class="sub">{integrityCheckedText(checkedAt)}</span>}
    </label>
  );
}
