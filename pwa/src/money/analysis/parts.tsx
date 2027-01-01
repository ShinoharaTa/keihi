// 分析の画面（#74）の描画だけの部品（hooks を使わない。SSR のスナップショットで試す）。状態と読み込みは殻の Analysis.tsx。
// wide（PC 幅、3 カラム）と スマホ（1 カラム）で出す数値・できる操作は同じ。スマホのクロス表は「計 / 事業 / 私用 / 未設定」の切替で 1 列ずつ。
// 推移はインライン SVG（chart.ts の stackBars。外部ライブラリは使わない）。棒は押せる（role=button）。色は colors.ts の k-*。
import type { ComponentChildren } from 'preact';
import { r1, stackBars, type Plot } from '../chart.ts';
import { Choice } from '../../ui/Choice.tsx';
import { Icon } from '../../ui/Icons.tsx';
import { Sheet } from '../../ui/Sheet.tsx';
import { Fit } from '../Fit.tsx';
import { Totals as TotalRows } from '../Totals.tsx';
import { categoryLabel, dayLabel, KIND_LABELS, man, signedYen, TAG_LABELS, TAG_ORDER, yen, type Categories, type Tag, type Txn } from '../model.ts';
import {
  COL_LABELS,
  COLS,
  SIDE_LABELS,
  SPAN_LABELS,
  SPANS,
  share,
  type Col,
  type Cross,
  type CrossCell,
  type Pick,
  type Side,
  type Span,
  type Totals,
  type TrendBar,
  samePick,
} from './aggregate.ts';
import { categoryColor, categoryRank } from './colors.ts';

const SIDES: readonly Side[] = ['expense', 'income'];
const count = (n: number) => `${n}件`;

// 期間の切替（月 / 四半期 / 年 と 前後の矢印）。
export function PeriodSwitch({ span, label, canNext, onSpan, onShift }: { span: Span; label: string; canNext: boolean; onSpan: (s: Span) => void; onShift: (n: number) => void }) {
  return (
    <div class="an-period">
      <Choice label="期間の種類" cols={3} options={SPANS.map((s) => ({ value: s, label: SPAN_LABELS[s] }))} value={span} onChange={onSpan} />
      <div class="an-step">
        <button type="button" class="icon-btn" aria-label="前の期間" onClick={() => onShift(-1)}>
          <Icon name="back" size={22} />
        </button>
        <b>{label}</b>
        <button type="button" class="icon-btn" aria-label="次の期間" disabled={!canNext} onClick={() => onShift(1)}>
          <Icon name="next" size={22} />
        </button>
      </div>
    </div>
  );
}

// 向き（支出 / 収入）とタグの絞り込み（全部 / 事業 / 私用 / 未設定）。
export function FilterControls({ side, tag, onSide, onTag }: { side: Side; tag: '' | Tag; onSide: (s: Side) => void; onTag: (t: '' | Tag) => void }) {
  return (
    <div class="col">
      <span class="sub">収支</span>
      <Choice label="収支" cols={2} options={SIDES.map((s) => ({ value: s, label: SIDE_LABELS[s] }))} value={side} onChange={onSide} />
      <span class="sub">タグ</span>
      <Choice label="タグ" cols={2} options={(['', ...TAG_ORDER] as const).map((t) => ({ value: t, label: t ? TAG_LABELS[t] : 'すべて' }))} value={tag} onChange={onTag} />
    </div>
  );
}

// 絞り込みのボタンの文言（スマホの帯）。
export const filterText = (side: Side, tag: '' | Tag) => `${SIDE_LABELS[side]}${tag ? `・${TAG_LABELS[tag]}` : ''}`;

// 合計（収入・支出・差額と、向きに合ったほうの件数）。
export function TotalsCard({ t, side, label }: { t: Totals; side: Side; label: string }) {
  return (
    <section class="panel" aria-label={`${label}の合計`}>
      <div class="row">
        <h2>{label}の合計</h2>
        <span class="sub">
          {SIDE_LABELS[side]} {count(side === 'income' ? t.income_count : t.expense_count)}
        </span>
      </div>
      <TotalRows income={t.income} expense={t.expense} net={t.net} />
    </section>
  );
}

const TREND: Plot = { w: 576, h: 196, l: 8, r: 8, t: 22, b: 44 };
const BAR_W = 22;
// 金額を全部の棒に書くと重なる幅。狭いときは最大・最後・選んだ棒だけ。
const TREND_LABEL_MIN = 44;
// 横スクロールの初期位置は新しい期間（右端）。参照を変えないこと（描き直すたびに戻ってしまう）。
const toLatest = (el: HTMLElement | null) => {
  if (el) el.scrollLeft = el.scrollWidth;
};

// 推移（期間ごとのカテゴリの積み上げ）。スマホは横スクロール（最大 12 本）。棒を押すとその期間のドリルダウン。
export function TrendChart({
  bars,
  side,
  cats,
  selected,
  wide,
  onPick,
}: {
  bars: TrendBar[];
  side: Side;
  cats: Categories | null;
  selected: string | null;
  wide: boolean;
  onPick: (start: string) => void;
}) {
  // 段の順は固定（下から固定 13 種の順、未分類が上）。未分類のキーは ''。
  const keys = [...new Set(bars.flatMap((b) => b.segs.map((s) => s.category ?? '')))].sort((a, b) => categoryRank(cats, a || null) - categoryRank(cats, b || null));
  const rows = bars.map((b) => Object.fromEntries(keys.map((k) => [k, b.segs.find((s) => (s.category ?? '') === k)?.amount ?? 0])) as Record<string, number>);
  const draw = (w: number) => {
    const p = { ...TREND, w };
    const g = stackBars(rows, keys, p);
    const slot = (p.w - p.l - p.r) / Math.max(1, bars.length);
    const base = p.h - p.b;
    const top = Math.max(...bars.map((b) => b.amount));
    return (
    <svg class="chart" role="group" aria-label={`${SIDE_LABELS[side]}の推移`} width={p.w} height={p.h} viewBox={`0 0 ${p.w} ${p.h}`}>
      {bars.map((b, i) =>
        b.start === selected ? <rect key="sel" class="f-sel" x={r1(g[i]!.cx - slot / 2 + 2)} y="2" width={r1(slot - 4)} height={p.h - 4} rx="6" /> : null,
      )}
      <line class="c-base" x1={p.l} x2={p.w - p.r} y1={base} y2={base} />
      {bars.map((b, i) => (
        <g key={b.start} class={b.partial ? 'an-partial' : undefined}>
          {g[i]!.segs.map((s) => (
            <rect key={s.key} class={categoryColor(cats, s.key === '' ? null : s.key)} x={r1(g[i]!.cx - BAR_W / 2)} y={s.y} width={BAR_W} height={s.h} />
          ))}
          {b.amount > 0 && (slot >= TREND_LABEL_MIN || i === bars.length - 1 || b.start === selected || b.amount === top) && (
            <text class="c-fg2" x={g[i]!.cx} y={g[i]!.top - 6} text-anchor="middle">
              {man(b.amount)}
            </text>
          )}
          <text class={b.start === selected ? 'c-fg2 t-b' : 'c-fg2'} x={g[i]!.cx} y={base + 17} text-anchor="middle">
            {b.short}
          </text>
          {b.yearMark && (
            <text class="c-axis" x={g[i]!.cx} y={base + 34} text-anchor="middle">
              {b.yearMark}
            </text>
          )}
        </g>
      ))}
      {bars.map((b, i) => (
        <rect
          key={`hit${b.start}`}
          class="hit"
          x={r1(g[i]!.cx - slot / 2)}
          y="0"
          width={r1(slot)}
          height={p.h}
          fill="transparent"
          tabindex={0}
          role="button"
          aria-label={`${b.label} ${SIDE_LABELS[side]} ${yen(b.amount)}円 ${count(b.count)}。明細を見る`}
          aria-pressed={b.start === selected}
          onClick={() => onPick(b.start)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onPick(b.start);
            }
          }}
        />
      ))}
    </svg>
    );
  };
  return (
    <section class="panel" aria-labelledby="m-an-trend">
      <div class="row">
        <h2 id="m-an-trend">
          {SIDE_LABELS[side]}の推移
        </h2>
        <span class="sub">棒を押すと明細</span>
      </div>
      {wide ? <Fit base={TREND.w}>{draw}</Fit> : <div class="an-scroll" ref={toLatest}>{draw(TREND.w)}</div>}
      <div class="legend" aria-hidden="true">
        {keys.map((k) => (
          <span key={k || 'none'}>
            <span class={`sw ${categoryColor(cats, k === '' ? null : k)}`} />
            {categoryLabel(cats, k === '' ? null : k)}
          </span>
        ))}
      </div>
      {bars.some((b) => b.partial) && <p class="sub">薄い棒は、まだ途中か読めていない月がある期間です。</p>}
    </section>
  );
}

const ColBar = ({ cls, pct }: { cls: string; pct: number }) => (
  <svg class="an-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
    <rect class="f-track" x="0" y="0" width="100" height="6" />
    <rect class={cls} x="0" y="0" width={Math.min(100, pct)} height="6" />
  </svg>
);

const colPick = (start: string, category: string | null | undefined, col: Col): Pick => ({ start, ...(category !== undefined ? { category } : {}), ...(col !== 'all' ? { tag: col } : {}) });

// クロス表（行 = カテゴリ、列 = 事業 / 私用 / 未設定 / 計）。PC は 4 列の表、スマホは上の切替で 1 列（金額・件数・割合の棒）。セルを押すとドリルダウン。
export function CrossTable({
  cross,
  start,
  side,
  cats,
  col,
  selected,
  wide,
  onCol,
  onPick,
}: {
  cross: Cross;
  start: string;
  side: Side;
  cats: Categories | null;
  col: Col;
  selected: Pick | null;
  wide: boolean;
  onCol: (c: Col) => void;
  onPick: (p: Pick) => void;
}) {
  const head = (
    <div class="row">
      <h2 id="m-an-cross">
        カテゴリ × 事業/私用（{SIDE_LABELS[side]}）
      </h2>
      <span class="sub">押すと明細</span>
    </div>
  );
  if (cross.rows.length === 0) {
    return (
      <section class="panel" aria-labelledby="m-an-cross">
        {head}
        <p class="sub">この期間の{SIDE_LABELS[side]}はありません。</p>
      </section>
    );
  }
  const cellBtn = (c: CrossCell, category: string | null | undefined, k: Col, label: string) => {
    if (c.amount <= 0) return <span class="an-zero">―</span>;
    const p = colPick(start, category, k);
    return (
      <button type="button" class="an-cell" aria-pressed={samePick(selected, p)} aria-label={`${label} ${COL_LABELS[k]} ${yen(c.amount)}円 ${count(c.count)}。明細を見る`} onClick={() => onPick(p)}>
        <b>{yen(c.amount)}</b>
        <span>{count(c.count)}</span>
      </button>
    );
  };
  if (wide) {
    const cols: Col[] = [...TAG_ORDER, 'all'];
    return (
      <section class="panel" aria-labelledby="m-an-cross">
        {head}
        <table class="an-table">
          <thead>
            <tr>
              <th scope="col">カテゴリ</th>
              {cols.map((k) => (
                <th key={k} scope="col">
                  {COL_LABELS[k]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cross.rows.map((r) => {
              const label = categoryLabel(cats, r.category);
              return (
                <tr key={r.category ?? 'none'}>
                  <th scope="row">
                    <span class={`sw ${categoryColor(cats, r.category)}`} />
                    {label}
                  </th>
                  {cols.map((k) => (
                    <td key={k}>{cellBtn(r.cells[k], r.category, k, label)}</td>
                  ))}
                </tr>
              );
            })}
            <tr class="an-sum">
              <th scope="row">計</th>
              {cols.map((k) => (
                <td key={k}>{cellBtn(cross.total[k], undefined, k, '計')}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </section>
    );
  }
  const total = cross.total[col];
  const rows = cross.rows.filter((r) => r.cells[col].amount > 0);
  return (
    <section class="panel" aria-labelledby="m-an-cross">
      {head}
      <Choice label="列" cols={4} options={COLS.map((k) => ({ value: k, label: COL_LABELS[k] }))} value={col} onChange={onCol} />
      {rows.length === 0 && <p class="sub">{COL_LABELS[col]}の{SIDE_LABELS[side]}はありません。</p>}
      <ul class="an-list">
        {rows.map((r) => {
          const c = r.cells[col];
          const label = categoryLabel(cats, r.category);
          const p = colPick(start, r.category, col);
          const pct = share(c.amount, total.amount);
          return (
            <li key={r.category ?? 'none'}>
              <button type="button" class="an-row" aria-pressed={samePick(selected, p)} aria-label={`${label} ${COL_LABELS[col]} ${yen(c.amount)}円 ${count(c.count)} ${pct}%。明細を見る`} onClick={() => onPick(p)}>
                <span class="an-name">
                  <span class={`sw ${categoryColor(cats, r.category)}`} />
                  {label}
                </span>
                <b>{yen(c.amount)}</b>
                <span class="an-n">{count(c.count)}</span>
                <span class="an-pct">{pct}%</span>
                <ColBar cls={categoryColor(cats, r.category)} pct={pct} />
              </button>
            </li>
          );
        })}
        {total.amount > 0 && (
          <li class="an-sum">
            <button type="button" class="an-row" aria-pressed={samePick(selected, colPick(start, undefined, col))} aria-label={`計 ${COL_LABELS[col]} ${yen(total.amount)}円 ${count(total.count)}。明細を見る`} onClick={() => onPick(colPick(start, undefined, col))}>
              <span class="an-name">計</span>
              <b>{yen(total.amount)}</b>
              <span class="an-n">{count(total.count)}</span>
              <span class="an-pct">100%</span>
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

// ドリルダウンの題「2026 年 11 月・食費・事業・支出」。
export function pickTitle(p: Pick, periodText: string, side: Side, cats: Categories | null): string {
  return [periodText, p.category === undefined ? 'すべてのカテゴリ' : categoryLabel(cats, p.category), p.tag ? TAG_LABELS[p.tag] : null, SIDE_LABELS[side]].filter(Boolean).join('・');
}

export type Drill = { items: Txn[]; more: boolean; loading: boolean; msg: string };

// 明細の行（読むだけ。直すのは「明細で開く」から）。題にある条件（事業/私用・カテゴリ）は行に繰り返さない。
function DrillRow({ t, cats, today, pick }: { t: Txn; cats: Categories | null; today: string; pick: Pick | null }) {
  const meta = [
    dayLabel(t.txn_date, today),
    t.account_name,
    pick?.category !== undefined ? null : t.excluded && t.transfer_kind ? KIND_LABELS[t.transfer_kind] : categoryLabel(cats, t.category),
    pick?.tag ? null : TAG_LABELS[t.tag],
  ];
  return (
    <li class="menu-row">
      <span class="menu-text">
        <span class="line-name">{t.description}</span>
        <span class="sub">{meta.filter(Boolean).join('・')}</span>
      </span>
      <span class={t.side === 'expense' ? 'amount' : 'amount income'}>{signedYen(t.side, t.amount)}</span>
    </li>
  );
}

// ドリルダウンの一覧（最初の 1 ページ +「もっと見る」）。上に集計の金額と件数、下に「明細で開く」。
export function DrillList({ cell, drill, cats, today, pick = null, onMore }: { pick?: Pick | null; cell: CrossCell; drill: Drill; cats: Categories | null; today: string; onMore: () => void }) {
  return (
    <>
      <div class="row num">
        <span>集計 {count(cell.count)}</span>
        <span>
          合計 <b>{yen(cell.amount)}円</b>
        </span>
      </div>
      {drill.msg && <p class="msg">{drill.msg}</p>}
      {drill.items.length > 0 && (
        <ul class="menu menu-flat">
          {drill.items.map((t) => (
            <DrillRow key={t.id} t={t} cats={cats} today={today} pick={pick} />
          ))}
        </ul>
      )}
      {drill.loading ? (
        <p class="empty">読み込み中…</p>
      ) : drill.more ? (
        <button type="button" class="link" onClick={onMore}>
          もっと見る
        </button>
      ) : (
        drill.items.length === 0 && !drill.msg && <p class="empty">明細はありません。</p>
      )}
    </>
  );
}

// PC の右の列。選ぶ前は案内だけ。
export function DrillPane({ title, children, onTxns }: { title: string | null; children?: ComponentChildren; onTxns: () => void }) {
  return (
    <aside class="panel an-drill" aria-labelledby="m-an-drill">
      <h2 id="m-an-drill">
        {title ?? '明細'}
      </h2>
      {title === null ? (
        <p class="sub">推移の棒か表のセルを押すと、ここに明細が出ます。</p>
      ) : (
        <>
          {children}
          <button type="button" class="btn" onClick={onTxns}>
            明細で開く
          </button>
        </>
      )}
    </aside>
  );
}

export type AnalysisProps = {
  wide: boolean;
  today: string;
  span: Span;
  // 基準の期間の最初の月（YYYY-MM）と表示
  start: string;
  label: string;
  canNext: boolean;
  side: Side;
  tag: '' | Tag;
  col: Col;
  cats: Categories | null;
  // 期間の合計・推移・クロス表（aggregate.ts で作ったもの）。読み込み中は null
  view: { totals: Totals; bars: TrendBar[]; cross: Cross } | null;
  msg: string;
  pick: Pick | null;
  pickTitle: string | null;
  pickCell: CrossCell | null;
  drill: Drill | null;
  filterOpen: boolean;
  onSpan: (s: Span) => void;
  onShift: (n: number) => void;
  onSide: (s: Side) => void;
  onTag: (t: '' | Tag) => void;
  onCol: (c: Col) => void;
  onPick: (p: Pick | null) => void;
  onBar: (start: string) => void;
  onMore: () => void;
  onTxns: () => void;
  onFilter: (open: boolean) => void;
  // カテゴリ管理（Categories.tsx）へ
  onCategories: () => void;
};

// 画面全体（PC は 3 カラム: 左 = 期間・向き・タグとその下に「カテゴリ管理」、中央 = 合計 → 推移 → クロス表、右 = ドリルダウン。スマホは 1 カラムで、上の帯に期間と絞り込み・その横に「カテゴリ管理」）。
export function AnalysisView(p: AnalysisProps) {
  const barSel = p.pick && p.pick.category === undefined && p.pick.tag === (p.tag || undefined) ? p.pick.start : null;
  const center = p.view ? (
    <>
      <TotalsCard t={p.view.totals} side={p.side} label={p.label} />
      <TrendChart bars={p.view.bars} side={p.side} cats={p.cats} selected={barSel} wide={p.wide} onPick={p.onBar} />
      <CrossTable cross={p.view.cross} start={p.start} side={p.side} cats={p.cats} col={p.col} selected={p.pick} wide={p.wide} onCol={p.onCol} onPick={p.onPick} />
    </>
  ) : (
    !p.msg && <p class="empty">読み込み中…</p>
  );
  const drill = p.pick && p.drill && p.pickCell ? <DrillList pick={p.pick} cell={p.pickCell} drill={p.drill} cats={p.cats} today={p.today} onMore={p.onMore} /> : null;
  const period = <PeriodSwitch span={p.span} label={p.label} canNext={p.canNext} onSpan={p.onSpan} onShift={p.onShift} />;
  const filters = <FilterControls side={p.side} tag={p.tag} onSide={p.onSide} onTag={p.onTag} />;
  const manage = (
    <button type="button" class="btn btn-start" onClick={p.onCategories}>
      カテゴリ管理
    </button>
  );
  if (p.wide) {
    return (
      <div class="an-cols">
        <div class="an-left">
          <div class="panel">
            {period}
            {filters}
          </div>
          {manage}
        </div>
        <div class="an-center">
          {p.msg && <p class="msg">{p.msg}</p>}
          {center}
        </div>
        <DrillPane title={p.pick ? p.pickTitle : null} onTxns={p.onTxns}>
          {drill}
        </DrillPane>
      </div>
    );
  }
  return (
    <>
      <div class="an-band">
        {period}
        <div class="chips">
          <button type="button" class="btn" aria-haspopup="dialog" onClick={() => p.onFilter(true)}>
            <Icon name="filter" size={18} />
            {filterText(p.side, p.tag)}
          </button>
          {manage}
        </div>
      </div>
      <div class="screen">
        {p.msg && <p class="msg">{p.msg}</p>}
        {center}
      </div>
      {p.filterOpen && (
        <Sheet id="m-an-filter" title="絞り込み" onClose={() => p.onFilter(false)}>
          {filters}
        </Sheet>
      )}
      {drill && (
        <Sheet
          id="m-an-drill"
          title={p.pickTitle ?? '明細'}
          foot={
            <button type="button" class="btn btn-primary btn-wide" onClick={p.onTxns}>
              明細で開く
            </button>
          }
          onClose={() => p.onPick(null)}
        >
          {drill}
        </Sheet>
      )}
    </>
  );
}
