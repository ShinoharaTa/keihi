// 確認の 4 区分（要確認 / 要対応 / 送信待ち / 送信済み）の切替。画面ごとに URL を持つのでリンクとして置く。件数は全件（一覧の読み込み上限に左右されない）。
import { onLink } from '../nav/Nav.tsx';
import { formatRoute, REVIEW_VIEWS, TITLES, type ReviewView } from '../nav/route.ts';

export type ReviewCounts = Partial<Record<ReviewView, number>>;

export function ReviewTabs({ view, counts, onView }: { view: ReviewView; counts: ReviewCounts; onView: (v: ReviewView) => void }) {
  return (
    <nav class="seg seg-4 review-tabs" aria-label="確認の区分">
      {REVIEW_VIEWS.map((v) => (
        <a key={v} href={formatRoute({ view: v, intent: {} })} aria-current={view === v ? 'page' : undefined} onClick={(e) => onLink(e, () => onView(v))}>
          <span>{TITLES[v]}</span>
          <span class="seg-count">{counts[v] === undefined ? '—' : `${counts[v]}件`}</span>
        </a>
      ))}
    </nav>
  );
}
