// 主なナビゲーション。5 項目の定義は 1 つで、幅 900px 未満は下タブ、900px 以上は左の縦ナビとして CSS で並べ替える（style.css の .tabs）。
import { Icon, type IconName } from '../ui/Icons.tsx';
import { formatRoute, type Tab } from './route.ts';

export const TABS: readonly { tab: Tab; icon: IconName; label: string }[] = [
  { tab: 'home', icon: 'home', label: 'ホーム' },
  { tab: 'txns', icon: 'list', label: '明細' },
  { tab: 'capture', icon: 'camera', label: '撮影' },
  { tab: 'review', icon: 'check', label: '確認' },
  { tab: 'more', icon: 'more', label: 'その他' },
];

// 別のタブで開く操作（修飾キー）はブラウザに任せる。
export function onLink(e: MouseEvent, go: () => void): void {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  go();
}

export function Nav({ tab, counts, onTab }: { tab: Tab; counts: Partial<Record<Tab, number>>; onTab: (t: Tab) => void }) {
  return (
    <nav class="tabs" aria-label="メイン">
      <span class="tabs-logo">keihi</span>
      {TABS.map((t) => {
        const n = counts[t.tab] ?? 0;
        return (
          <a key={t.tab} class={`tab tab-${t.tab}`} href={formatRoute({ view: t.tab, intent: {} })} aria-current={tab === t.tab ? 'page' : undefined} onClick={(e) => onLink(e, () => onTab(t.tab))}>
            <span class="tab-icon">
              <Icon name={t.icon} size={24} />
            </span>
            <span>{t.label}</span>
            {n > 0 && (
              <span class="tab-pill">
                {n > 99 ? '99+' : n}
                <span class="sr-only">件</span>
              </span>
            )}
          </a>
        );
      })}
    </nav>
  );
}
