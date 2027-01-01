// 下から出るシート（暗幕つき）。PC の固定の編集欄としても同じ部品を使い（wide）、幅が変わっても中の入力と DOM を保つ。hooks は使わない。
// シートのときは開いたら中へフォーカスを移し、Tab を中で回し、閉じたら元の要素へ戻す。Esc と暗幕で閉じる。
import type { ComponentChildren } from 'preact';
import { Icon } from './Icons.tsx';

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';
const openers: (HTMLElement | null)[] = [];

// 参照が変わらない関数なので、開いたときと閉じたときに 1 回ずつ呼ばれる。
function keepFocus(el: HTMLElement | null): void {
  if (el) {
    openers.push(document.activeElement as HTMLElement | null);
    if (el.getAttribute('aria-modal')) el.focus({ preventScroll: true });
  } else {
    const from = openers.pop();
    if (from?.isConnected) from.focus({ preventScroll: true });
  }
}

function trapTab(e: KeyboardEvent): void {
  const box = e.currentTarget as HTMLElement;
  const all = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.tabIndex >= 0);
  const at = document.activeElement;
  const first = all[0];
  const last = all[all.length - 1];
  if (!first || !last) return;
  if (e.shiftKey ? at === first || at === box : at === last) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}

type Props = { id: string; title: string; sub?: string; wide?: boolean; foot?: ComponentChildren; children: ComponentChildren; onClose: () => void };

export function Sheet({ id, title, sub, wide = false, foot, children, onClose }: Props) {
  return (
    <>
      {!wide && <div key="scrim" class="scrim" onClick={onClose} />}
      <section
        key="sheet"
        ref={keepFocus}
        class={wide ? 'pane' : 'sheet'}
        role={wide ? 'region' : 'dialog'}
        aria-modal={wide ? undefined : true}
        aria-labelledby={id}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (wide || e.isComposing) return;
          if (e.key === 'Tab') trapTab(e);
          else if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div class="sheet-head">
          <h2 id={id}>{title}</h2>
          {sub && <span class="sub">{sub}</span>}
          <button type="button" class="icon-btn" aria-label="閉じる" onClick={onClose}>
            <Icon name="close" size={22} />
          </button>
        </div>
        <div class="sheet-body">{children}</div>
        {foot && <div class="sheet-foot">{foot}</div>}
      </section>
    </>
  );
}
