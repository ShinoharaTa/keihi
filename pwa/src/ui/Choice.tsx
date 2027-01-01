// 1 つだけ選ぶ切替（セグメント・チップ）。radio として読み上げ、矢印キーで移る。選択中は色・枠・✓・太字で示す（style.css の .seg）。
// 独立した切替（オン / オフ）は aria-pressed のボタン（.chip）を使う。hooks を使わない。
import type { ComponentChildren } from 'preact';

export type Option<T extends string> = { value: T; label: ComponentChildren };
type Props<T extends string> = {
  label: string;
  options: readonly Option<T>[];
  // 一致するものが無ければ、どれも選ばれていない
  value: string | null;
  // 1 行に並べる数。無ければ幅なりに折り返す
  cols?: 2 | 3 | 4 | 5;
  id?: string;
  disabled?: boolean;
  onChange: (v: T) => void;
};

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

function onKey(e: KeyboardEvent): void {
  const d = STEP[e.key];
  if (d === undefined) return;
  const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const next = all[(all.indexOf(e.target as HTMLButtonElement) + d + all.length) % all.length];
  if (!next) return;
  e.preventDefault();
  next.focus();
  next.click();
}

export function Choice<T extends string>({ label, options, value, cols, id, disabled, onChange }: Props<T>) {
  const none = !options.some((o) => o.value === value);
  return (
    <div class={cols ? `seg seg-${cols}` : 'seg seg-flow'} id={id} role="radiogroup" aria-label={label} onKeyDown={onKey}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button type="button" key={o.value} role="radio" aria-checked={on} tabIndex={on || (none && i === 0) ? 0 : -1} disabled={disabled} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
