// 明細の編集欄（描画だけ。hooks は使わない）。スマホは下から出るシート、PC は右の固定の欄で、中の項目・検証・保存は同じ（ui/Sheet.tsx の wide）。
// 事業/私用 → カテゴリ → 同じ摘要にも適用（ルール化）→ 領収書。主ボタンは足りない項目を案内し、揃えば「保存する」か「保存して次の未設定へ」。
// 領収書（docs/cashflow.md §16）: 支出なら、紐付いた領収書と「外す」・候補（押すと紐付け）・注文の確認メールの手がかり・撮影へ。
import { categoryColor } from './analysis/colors.ts';
import { Dot } from './CategoryForm.tsx';
import { Button, focusField } from '../ui/Button.tsx';
import { Choice } from '../ui/Choice.tsx';
import { Icon } from '../ui/Icons.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { categoryLabel, dayLabel, docLine, draftGuide, mailHintText, signedYen, TAG_LABELS, type Categories, type EditDraft, type MailHint, type Matches, type Tag, type Txn } from './model.ts';

export const EDIT_FIELDS = { tag: 'txn-tag', category: 'txn-category' } as const;

function DocRow({ d }: { d: Matches['links'][number]['document'] }) {
  return (
    <span class="att-main">
      {d.thumbnail_url ? <img class="att-thumb" src={d.thumbnail_url} alt="" loading="lazy" /> : <span class="att-thumb">PDF</span>}
      <span>{docLine(d)}</span>
    </span>
  );
}

function ReceiptSection({
  matches,
  mailHint,
  busy,
  onLink,
  onUnlink,
  onCapture,
}: {
  matches: Matches | 'error' | null;
  mailHint?: MailHint | null;
  busy: boolean;
  onLink?: (documentId: string) => void;
  onUnlink?: (documentId: string) => void;
  onCapture?: () => void;
}) {
  const m = matches && matches !== 'error' ? matches : null;
  return (
    <fieldset class="group">
      <legend>領収書</legend>
      {matches === null && <p class="sub">読み込み中…</p>}
      {matches === 'error' && <p class="sub">領収書を読み込めませんでした。明細を開き直してください。</p>}
      {m?.links.map((l) => (
        <div key={l.document_id} class="att">
          <DocRow d={l.document} />
          <button type="button" class="btn" disabled={busy} onClick={() => onUnlink?.(l.document_id)}>
            外す
          </button>
        </div>
      ))}
      {m && m.candidates.length > 0 && <span class="sub">候補を押すと紐付けます。</span>}
      {m?.candidates.map((c) => (
        <button type="button" key={c.document_id} class="att att-cand" disabled={busy} onClick={() => onLink?.(c.document_id)}>
          <DocRow d={c.document} />
          <Icon name="plus" size={18} />
        </button>
      ))}
      {m && m.links.length === 0 && m.candidates.length === 0 && <p class="sub">紐付いた領収書も候補もありません。</p>}
      {mailHint && <p class="sub">{mailHintText(mailHint)}</p>}
      {onCapture && (
        <button type="button" class="btn btn-start" onClick={onCapture}>
          領収書を撮影する
        </button>
      )}
    </fieldset>
  );
}

export type EditProps = {
  wide: boolean;
  txn: Txn;
  draft: EditDraft;
  // 保存していない変更がある
  dirty: boolean;
  // 未設定の中での位置（未設定でなければ index 0）
  pos: { index: number; total: number };
  // 保存したら次の未設定へ進む
  next: boolean;
  cats: Categories | null;
  saving: boolean;
  error: string;
  // undefined なら領収書の段を出さない。null は読み込み中。
  matches?: Matches | 'error' | null;
  matchBusy?: boolean;
  onDraft: (d: EditDraft) => void;
  onSave: () => void;
  onReset: () => void;
  onClose: () => void;
  onLink?: (documentId: string) => void;
  onUnlink?: (documentId: string) => void;
  onCapture?: () => void;
};

const TAGS: readonly Exclude<Tag, 'unset'>[] = ['business', 'private'];
const Need = ({ id, on }: { id: string; on: boolean }) => (on ? <span id={id} class="need">必須</span> : null);

export function TxnEdit({ wide, txn, draft, dirty, pos, next, cats, saving, error, matches, matchBusy, onDraft, onSave, onReset, onClose, onLink, onUnlink, onCapture }: EditProps) {
  const guide = draftGuide(draft);
  const canRule = draft.tag !== 'unset';
  const what = `${TAG_LABELS[draft.tag]}${draft.category ? `・${categoryLabel(cats, draft.category)}` : ''}`;
  return (
    <Sheet
      id="txn-edit"
      title="明細の分類"
      sub={pos.index > 0 ? `未設定 ${pos.index} / ${pos.total}` : undefined}
      wide={wide}
      onClose={onClose}
      foot={
        <>
          {dirty && (
            <Button disabled={saving} onClick={onReset}>
              変更を戻す
            </Button>
          )}
          {/* 保存中も disabled にしない（フォーカスが外れ、キーでの続きの操作が切れる） */}
          <Button kind="primary" guide={saving ? '保存中…' : (guide?.text ?? null)} disabled={!saving && !guide && !dirty} onClick={onSave} onGuide={() => !saving && guide && focusField(EDIT_FIELDS[guide.field])}>
            {next ? '保存して次の未設定へ' : '保存する'}
          </Button>
        </>
      }
    >
      <div class="edit-txn">
        <span class="sub">
          {dayLabel(txn.txn_date, '')}・{txn.account_name}
        </span>
        <b>{txn.description}</b>
        <span class={txn.side === 'income' ? 'edit-amount income' : 'edit-amount'}>{signedYen(txn.side, txn.amount)}</span>
        {txn.excluded && <span class="sub">{txn.exclusion_reason === 'breakdown' ? 'カード照合待ちのため、収支の集計には入りません。' : '口座どうしの移動のため、収支の集計には入りません。'}</span>}
        {txn.tag_source === 'rule' && <span class="sub">ルールで分類されています。</span>}
      </div>
      <fieldset class="group">
        <legend>
          事業 / 私用
          <Need id="txn-tag-need" on={draft.tag === 'unset'} />
        </legend>
        <Choice id={EDIT_FIELDS.tag} label="事業 / 私用" cols={2} options={TAGS.map((t) => ({ value: t, label: TAG_LABELS[t] }))} value={draft.tag} onChange={(tag) => onDraft({ ...draft, tag })} />
      </fieldset>
      <fieldset class="group">
        <legend>
          カテゴリ
          <Need id="txn-category-need" on={draft.category === null} />
        </legend>
        {/* アーカイブ済みは出さない。ただし明細の今のカテゴリなら、その 1 件だけ出す（今の値のまま事業/私用だけ変えられる） */}
        <Choice
          id={EDIT_FIELDS.category}
          label="カテゴリ"
          cols={3}
          options={(cats?.items ?? [])
            .filter((c) => !c.archived || c.id === txn.category)
            .map((c) => ({
              value: c.id,
              label: (
                <>
                  <Dot cls={categoryColor(cats, c.id)} />
                  {c.label}
                </>
              ),
            }))}
          value={draft.category}
          onChange={(category) => onDraft({ ...draft, category })}
        />
      </fieldset>
      <label class="switch">
        <span>
          <b>同じ摘要にも適用（ルール化）</b>
          <span class="sub">{canRule ? `${txn.account_name}の「${txn.description}」を、未設定の明細とこれからの明細も含めて${what}にします。` : '事業か私用を選ぶと使えます。'}</span>
        </span>
        <input type="checkbox" role="switch" checked={draft.rule} disabled={!canRule} onChange={(e) => onDraft({ ...draft, rule: e.currentTarget.checked })} />
        <span class="knob" aria-hidden="true" />
      </label>
      {matches !== undefined && <ReceiptSection matches={matches} mailHint={txn.mail_hint} busy={matchBusy === true} onLink={onLink} onUnlink={onUnlink} onCapture={onCapture} />}
      {wide && <KeyHelp />}
      {error && (
        <p class="msg msg-error" role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}

// PC で明細を選ぶ前の右の欄。
export function EditPlaceholder() {
  return (
    <aside class="pane pane-empty" aria-label="明細の分類">
      <p>明細を選ぶと、ここで分類できます。</p>
      <KeyHelp />
    </aside>
  );
}

export const KeyHelp = () => (
  <dl class="keys">
    <dt>J / K</dt>
    <dd>次 / 前の明細</dd>
    <dt>Enter</dt>
    <dd>編集欄へ移動</dd>
    <dt>⌘↵ / Ctrl+↵</dt>
    <dd>保存</dd>
    <dt>Esc</dt>
    <dd>閉じる・選択を解除</dd>
  </dl>
);
