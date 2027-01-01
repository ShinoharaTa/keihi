// 明細の選択モードと一括の操作の描画だけの部品（#74 PR4。docs/cashflow.md §5）。hooks は使わず、幅は wide で受ける（判定は Txns.tsx の useWide）。
// スマホ（wide=false）と PC（wide=true）で出る数値・できる操作は同じで、並べ方だけ変える。
// - SelectBand: 上の帯。スマホは画面のヘッダの代わりに「n 件選択中 ・ すべて選択 ・ 完了」。PC は一覧の上の行で、チェック（見えている行をすべて）・件数・完了。
// - SelectTools: 一覧の上の小さな段。「絞り込み結果をすべて選択（n 件）」・その案内（500 件を超えた等）・「直前の一括を元に戻す」。
// - BulkBar: 選択中に画面の下（下タブのすぐ上）に固定する操作の帯。「n 件」/ 事業・私用・未設定 /「カテゴリ」/「選択を外す」。
// - CategoryPicker: カテゴリ（台帳のうちアーカイブしていないもの + 未分類 + 最後に「カテゴリを追加…」）。スマホはボトムシート、
//   PC は「カテゴリ」の上の小さなポップオーバー。「カテゴリを追加…」を押すと同じ所が名前と色の入力（CategoryForm）に変わる。
// - BulkNoticeBand: 結果の帯。「n 件を変えました（m 件は変わらず）・元に戻す」「ルールを k 件作りました・消す」。
import type { ComponentChildren } from 'preact';
import { categoryColor } from './analysis/colors.ts';
import { CategoryForm, Dot, type CategoryDraft } from './CategoryForm.tsx';
import { Sheet } from '../ui/Sheet.tsx';
import { assignable, CATEGORY_COLORS, categoryLabel, TAG_LABELS, TAG_ORDER, type Categories, type Tag } from './model.ts';
import type { BulkNotice } from './selection.ts';

export function SelectBand({
  wide,
  count,
  allChecked,
  onAll,
  onDone,
}: {
  wide: boolean;
  count: number;
  // 見えている行がすべて選ばれている（PC のチェックの状態）
  allChecked: boolean;
  onAll: () => void;
  onDone: () => void;
}) {
  if (!wide)
    return (
      <header class="head head-root">
        <h1 aria-live="polite">{count}件選択中</h1>
        <button type="button" class="btn" onClick={onAll}>
          すべて選択
        </button>
        <button type="button" class="btn" onClick={onDone}>
          完了
        </button>
      </header>
    );
  return (
    <div class="txn-head">
      <span class="check" onClick={onAll}>
        <input type="checkbox" checked={allChecked} aria-label="すべて選択（見えている行）" />
      </span>
      {count > 0 ? (
        <div class="row">
          <b aria-live="polite">{count}件選択中</b>
          <button type="button" class="btn" onClick={onDone}>
            完了
          </button>
        </div>
      ) : (
        <div class="txn-row" aria-hidden="true">
          <span>日付</span>
          <span>摘要・口座</span>
          <span>分類</span>
          <span>領収書</span>
          <span class="amount">金額</span>
        </div>
      )}
    </div>
  );
}

export function SelectTools({
  filtered,
  busy,
  notice,
  undoLast,
  onFiltered,
  onUndoLast,
}: {
  // 「絞り込み結果をすべて選択（n件）」の n（null なら出さない。続きが無ければ見えている行の全選択と同じなので出さない）
  filtered: string | null;
  busy: boolean;
  notice: string;
  undoLast: boolean;
  onFiltered: () => void;
  onUndoLast: () => void;
}) {
  return (
    <div class="chips">
      {filtered !== null && (
        <button type="button" class="btn" disabled={busy} onClick={onFiltered}>
          絞り込み結果をすべて選択（{filtered}件）
        </button>
      )}
      {undoLast && (
        <button type="button" class="btn" disabled={busy} onClick={onUndoLast}>
          直前の一括を元に戻す
        </button>
      )}
      {notice && (
        <p class="msg" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}

export function BulkBar({
  count,
  busy,
  picker,
  onTag,
  onPicker,
  onClear,
  children,
}: {
  count: number;
  busy: boolean;
  // カテゴリの一覧を開いている（PC のポップオーバーは children で「カテゴリ」の上に出す）
  picker: boolean;
  onTag: (t: Tag) => void;
  onPicker: (open: boolean) => void;
  onClear: () => void;
  children?: ComponentChildren;
}) {
  return (
    <div class="bulkbar" role="toolbar" aria-label="選択した明細の操作">
      <b class="bulk-count">{count}件</b>
      {TAG_ORDER.map((t) => (
        <button type="button" key={t} class="btn" disabled={busy} onClick={() => onTag(t)}>
          {t === 'unset' ? '未設定に戻す' : TAG_LABELS[t]}
        </button>
      ))}
      <span class="bulk-cat">
        <button type="button" class="btn" aria-expanded={picker} aria-haspopup="dialog" disabled={busy} onClick={() => onPicker(!picker)}>
          カテゴリ
        </button>
        {children}
      </span>
      <button type="button" class="btn bulk-clear" disabled={busy} onClick={onClear}>
        選択を外す
      </button>
    </div>
  );
}

export function CategoryPicker({
  wide,
  count,
  cats,
  create = null,
  busy = false,
  onPick,
  onCreate,
  onCreateSubmit,
  onClose,
}: {
  wide: boolean;
  count: number;
  cats: Categories | null;
  // 「カテゴリを追加…」の入力中（null は一覧）
  create?: CategoryDraft | null;
  busy?: boolean;
  onPick: (category: string | null) => void;
  // 入力を開く・書き換える・やめる（null）
  onCreate?: (d: CategoryDraft | null) => void;
  // 作って選択中の明細に付ける
  onCreateSubmit?: () => void;
  onClose: () => void;
}) {
  const grid =
    create && onCreate && onCreateSubmit ? (
      <CategoryForm idp="m-catpick-new" draft={create} busy={busy} submitLabel={`作って${count}件に付ける`} onDraft={onCreate} onSubmit={onCreateSubmit} onCancel={() => onCreate(null)} />
    ) : (
      <div class="seg">
        {assignable(cats).map((c) => (
          <button type="button" key={c.id} onClick={() => onPick(c.id)}>
            <Dot cls={categoryColor(cats, c.id)} />
            {c.label}
          </button>
        ))}
        <button type="button" onClick={() => onPick(null)}>
          {categoryLabel(cats, null)}
        </button>
        {onCreate && (
          <button type="button" onClick={() => onCreate({ label: '', color: assignable(cats).length % CATEGORY_COLORS, error: '' })}>
            カテゴリを追加…
          </button>
        )}
      </div>
    );
  const title = create ? '新しいカテゴリ' : `カテゴリを変える（${count}件）`;
  if (wide)
    return (
      <>
        <div class="pop-catch" onClick={onClose} />
        <div class="pop" role="dialog" aria-label={title}>
          {grid}
        </div>
      </>
    );
  return (
    <Sheet id="m-catpick-title" title={title} onClose={onClose}>
      {grid}
    </Sheet>
  );
}

// 結果の帯。通知トーストと同じ見た目で、一括だけは「元に戻す」「ルールを削除」の 2 つの操作を持つ。
export function BulkNoticeBand({ notice, busy, onUndo, onDeleteRules }: { notice: BulkNotice; busy: boolean; onUndo: (batchId: string) => void; onDeleteRules: (ids: string[]) => void }) {
  return (
    <div class="notice notice-toast" role="status">
      <p>
        {notice.text}
        {notice.rulesText}
      </p>
      {notice.undo !== null && (
        <button type="button" class="notice-act" disabled={busy} onClick={() => onUndo(notice.undo!)}>
          元に戻す
        </button>
      )}
      {notice.rules.length > 0 && (
        <button type="button" class="notice-act" disabled={busy} onClick={() => onDeleteRules(notice.rules)}>
          ルールを削除
        </button>
      )}
    </div>
  );
}
