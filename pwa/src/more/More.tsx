// その他（#/more）。下タブに無い画面への入口と、CSV の書き出し（GET /api/export/mapping.csv[?year=]。src/web/routes/export.ts）。
import { useState } from 'preact/hooks';
import { onLink } from '../nav/Nav.tsx';
import { formatRoute, TITLES, type View } from '../nav/route.ts';
import { ScreenHead } from '../ui/Head.tsx';
import { Icon } from '../ui/Icons.tsx';

type Row = { view: View; sub: string };
export const MORE_GROUPS: readonly { title: string; rows: readonly Row[] }[] = [
  {
    title: '集計と見通し',
    rows: [
      { view: 'monthly', sub: '月ごとの収入と支出' },
      { view: 'analysis', sub: 'カテゴリ別、事業・私用別の内訳' },
      { view: 'expenses', sub: '事業の支出と領収書の有無' },
      { view: 'forecast', sub: '36か月先までの残高' },
    ],
  },
  {
    title: '登録と設定',
    rows: [
      { view: 'schedule', sub: '税金・保険などの支払いと入金' },
      { view: 'accounts', sub: '同期、引落元、CSV の取り込み' },
      { view: 'mail', sub: '領収書メールの取り込み' },
      { view: 'categories', sub: '名前、色、並び順' },
    ],
  },
  {
    title: '税・保険',
    rows: [
      { view: 'tax', sub: '申告と控除の設定' },
      { view: 'tax_sim', sub: '売上と経費から負担額を計算' },
    ],
  },
];

// 保存義務の最長（10 年）までの年を選べるようにする。
export const EXPORT_YEARS = 10;
export const exportYears = (today: string): string[] => Array.from({ length: EXPORT_YEARS }, (_, i) => String(Number(today.slice(0, 4)) - i));
export const exportUrl = (year: string): string => `/api/export/mapping.csv${year ? `?year=${year}` : ''}`;

type ViewProps = { today: string; year: string; counts: Partial<Record<View, number>>; onYear: (y: string) => void; go: (v: View) => void };

// 描画だけ（hooks を使わない。SSR のテスト用に分けている）。
export function MoreView({ today, year, counts, onYear, go }: ViewProps) {
  return (
    <div class="screen more">
      {MORE_GROUPS.map((g) => (
        <nav key={g.title} aria-label={g.title}>
          <h2 class="list-head">{g.title}</h2>
          <ul class="menu">
            {g.rows.map(({ view, sub }) => {
              const n = counts[view] ?? 0;
              return (
                <li key={view}>
                  <a class="menu-row" href={formatRoute({ view, intent: {} })} onClick={(e) => onLink(e, () => go(view))}>
                    <span class="menu-text">
                      <b>{TITLES[view]}</b>
                      <span class="sub">{sub}</span>
                    </span>
                    {n > 0 && <span class="badge badge-num">{n}件</span>}
                    <Icon name="next" size={18} />
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      ))}
      <section aria-labelledby="more-csv">
        <h2 class="list-head" id="more-csv">
          書き出し
        </h2>
        <div class="menu menu-csv">
          <p>
            <b>領収書と取引の対応表</b>
            <span class="sub">受領日の年で絞り込めます。</span>
          </p>
          <label class="sr-only" for="more-year">
            書き出す年
          </label>
          <select id="more-year" class="date" value={year} onChange={(e) => onYear(e.currentTarget.value)}>
            <option value="">すべての年</option>
            {exportYears(today).map((y) => (
              <option key={y} value={y}>
                {y}年
              </option>
            ))}
          </select>
          <a class="btn" href={exportUrl(year)} download>
            CSV を書き出す
          </a>
        </div>
      </section>
    </div>
  );
}

export function More({ today, counts, go }: Pick<ViewProps, 'today' | 'counts' | 'go'>) {
  const [year, setYear] = useState(today.slice(0, 4));
  return (
    <>
      <ScreenHead title="その他" />
      <MoreView today={today} year={year} counts={counts} onYear={setYear} go={go} />
    </>
  );
}
