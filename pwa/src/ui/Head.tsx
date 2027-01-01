// 各画面の見出し: 「戻る」（下の階層だけ）・題・右端（任意）。直下に通知の領域を置く。
import type { ComponentChildren } from 'preact';
import { Icon } from './Icons.tsx';
import { Notices } from './Notices.tsx';

type Props = { title: string; sub?: string; onBack?: () => void; children?: ComponentChildren };

// 描画だけ（hooks を使わない。SSR のテスト用に分けている）。
export function HeadBar({ title, sub, onBack, children }: Props) {
  return (
    <header class={`head${onBack ? '' : ' head-root'}`}>
      {onBack && (
        <button type="button" class="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="back" size={22} />
        </button>
      )}
      {sub ? (
        <div class="head-titles">
          <h1>{title}</h1>
          <span class="sub">{sub}</span>
        </div>
      ) : (
        <h1>{title}</h1>
      )}
      {children}
    </header>
  );
}

export function ScreenHead(p: Props) {
  return (
    <>
      <HeadBar {...p} />
      <Notices />
    </>
  );
}
