// 主・副・破壊のボタン（docs/DESIGN.md「共通部品」）。見た目は style.css の .btn。
// guide は主ボタンの「あと何が要るか」。あれば文言をそれに変えて aria-disabled にし、押すと送らずに不足の欄へ移す（onGuide）。
import type { ComponentChildren } from 'preact';

type Props = {
  kind?: 'primary' | 'sub' | 'danger';
  guide?: string | null;
  disabled?: boolean;
  onClick: () => void;
  onGuide?: () => void;
  children: ComponentChildren;
};

export function Button({ kind = 'sub', guide = null, disabled, onClick, onGuide, children }: Props) {
  const cls = kind === 'sub' ? 'btn' : `btn btn-${kind}`;
  return (
    <button type="button" class={cls} disabled={disabled} aria-disabled={guide !== null && !disabled ? true : undefined} onClick={() => (guide === null ? onClick() : onGuide?.())}>
      {guide ?? children}
    </button>
  );
}

// 不足の欄へ移す。id は入力そのものか、選択肢のまとまり（中のフォーカスできるもの）。
export function focusField(id: string): void {
  const el = document.getElementById(id);
  const to = el?.matches('input, select, textarea') ? el : el?.querySelector<HTMLElement>('[tabindex="0"], input');
  to?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: 'center' });
}
