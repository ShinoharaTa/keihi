// 予定（モック Schedule。docs/mvp-plan-v3.md T301・T302。src/web/routes/cashflow.ts）。
// 上に明細から見つけた定期の支払い（GET /api/recurrence_candidates?state=open）: 「予定にする（分類）」で accept（分類は摘要から推す）、「しない」で dismiss。
// 金額が毎回変わる候補（amount_kind = variable）は「約」を付け、明細の金額の幅を小さく出す。台帳の行には「 · 概算」。
// その下に大きな出費（GET /api/large_expenses。5 万円以上の支出を口座・摘要ごとに 1 行。読めなければ出さない）: 既定で LARGE_SHOWN 件、「もっと見る」で全件。
// 「毎月」「毎年」「2 年ごと」は分類を摘要から推して POST …/schedule、「1 回だけ」は支払日を入れるフォーム（周期は LARGE_FORM_RECURRENCES だけ、
// 通知日数・終わりの日・向きは出さない）を開いて保存で POST …/schedule、「しない」で POST …/dismiss。
// 次に この先 12 か月の山（GET /api/scheduled_items/upcoming の期日から、毎月の分を除いて分類別に積む）。
// 下に台帳（GET /api/scheduled_items?all=1。分類で絞り、次の期日順。停止中は「停止中の n 件も表示」で出す）。
// ヘッダの「追加」で POST、行を押すと同じフォームで PATCH と停止（deactivate）/ 再開（activate）。停止の後は「元に戻す」。
// 先頭に税・保険の見積もりのカード（GET /api/tax/profile・/api/tax/estimates。読めなければ出さない）。見積もりの行（origin = estimate）に「 · 見積」、
// 手直しした行（pinned）に「 · 手直し」。手直しした行のフォームに「自動計算に戻す」（PATCH pinned: false）。
// フォームを開いたまま離れたら ui/stash.ts が預かり、戻ったら続きから直せる。周期の「3 か月ごと」は追加中の API（古いサーバーは invalid_recurrence で断る）。
import { useCallback, useEffect, useState } from 'preact/hooks';
import { getJson, patchJson, postJson } from '../api.ts';
import { PeakStrip } from './Charts.tsx';
import { Icon } from '../ui/Icons.tsx';
import { TaxCard } from './Tax.tsx';
import {
  candidateName,
  candidateNext,
  candidateRange,
  categoriesFor,
  dateShort,
  daysBetween,
  draftBody,
  draftError,
  draftOf,
  emptyDraft,
  failText,
  guessCategory,
  heavyMonths,
  LARGE_FORM_RECURRENCES,
  LARGE_SHOWN,
  lastOccurrence,
  ledgerRows,
  md,
  monthlyFixed,
  nextDueMap,
  NOTIFY_MAX,
  occurrenceCount,
  peakMonths,
  runText,
  RECURRENCE_LABELS,
  RECURRENCES,
  SCHEDULE_CATEGORIES,
  SCHEDULE_CATEGORY_LABELS,
  TEXT_MAX,
  UPCOMING_DAYS,
  yen,
  type Account,
  type Candidate,
  type Direction,
  type ItemDraft,
  type LargeExpense,
  type LargeRecurrence,
  type LedgerFilter,
  type PeakMonth,
  type Recurrence,
  type RunSummary,
  type ScheduleCategory,
  type ScheduledItem,
  type TaxProfileResponse,
  type TaxSummary,
  type Upcoming,
} from './model.ts';
import { Choice } from '../ui/Choice.tsx';
import { ScreenHead } from '../ui/Head.tsx';
import { clearStash, peekOpen, peekStash, useStash } from '../ui/stash.ts';

const PER: Record<string, string> = { monthly: '毎月', bimonthly: '2 か月ごと', quarterly: '3 か月ごと', yearly: '毎年', biennial: '2 年ごと' };

export function CandidateList({ items, accounts, today, busy, onAccept, onDismiss }: { items: Candidate[]; accounts: Account[]; today: string; busy: boolean; onAccept: (c: Candidate) => void; onDismiss: (c: Candidate) => void }) {
  const nameOf = (id: string) => accounts.find((a) => a.id === id)?.name ?? id;
  return (
    <>
      {items.map((c) => {
        const cat = guessCategory(c.description_norm);
        const last = lastOccurrence(c);
        const next = candidateNext(c);
        const n = occurrenceCount(c);
        const range = c.amount_kind === 'variable' ? candidateRange(c) : null;
        return (
          <article key={c.id} class="m-card m-cand">
            <div class="m-row">
              <h3 class="m-h3">{candidateName(c)}</h3>
              <span class="m-h3 m-num">
                {c.amount_kind === 'variable' ? '約 ' : ''}
                {yen(c.amount)}
                <span class="m-per"> / {PER[c.interval] ?? RECURRENCE_LABELS[c.interval]}</span>
              </span>
            </div>
            {range && (
              <p class="m-sub m-num">
                {yen(range.min)}〜{yen(range.max)}
              </p>
            )}
            <p class="m-sub">
              {c.account_name || nameOf(c.account_id)}
              {last ? ` · 最後 ${dateShort(last, today)}${n > 0 ? `（${n} 回）` : ''}` : ''}
              {next ? ` · 次は ${dateShort(next, today)} ごろ` : ''}
            </p>
            <div class="m-grid2">
              <button type="button" class="btn btn-accent" disabled={busy} onClick={() => onAccept(c)}>
                予定にする（{SCHEDULE_CATEGORY_LABELS[cat]}）
              </button>
              <button type="button" class="btn" disabled={busy} onClick={() => onDismiss(c)}>
                しない
              </button>
            </div>
          </article>
        );
      })}
    </>
  );
}

// 結果の文に使う周期の言い方。
const LARGE_PER: Record<LargeRecurrence, string> = { monthly: '毎月', yearly: '毎年', biennial: '2 年ごと', once: '1 回だけ' };

export function LargeList({
  items,
  today,
  busy,
  showAll,
  onShowAll,
  onSchedule,
  onDismiss,
}: {
  items: LargeExpense[];
  today: string;
  busy: boolean;
  showAll: boolean;
  onShowAll: () => void;
  onSchedule: (x: LargeExpense, recurrence: LargeRecurrence) => void;
  onDismiss: (x: LargeExpense) => void;
}) {
  const shown = showAll ? items : items.slice(0, LARGE_SHOWN);
  const btn = (x: LargeExpense, r: 'monthly' | 'yearly' | 'biennial') => (
    <button type="button" class={x.suggested === r ? 'btn btn-accent' : 'btn'} disabled={busy} onClick={() => onSchedule(x, r)}>
      {LARGE_PER[r]}
    </button>
  );
  return (
    <section class="m-col" aria-labelledby="m-large">
      <h2 id="m-large" class="m-h2 m-px4">
        大きな出費（5 万円以上）（{items.length}）
      </h2>
      {items.length > 0 && <p class="m-sub13 m-px4">保険の年払い・積立など、また出るものは予定にしておきましょう。</p>}
      {shown.map((x) => (
        <article key={x.bank_txn_id} class="m-card m-cand">
          <div class="m-row">
            <h3 class="m-h3">{candidateName(x)}</h3>
            <span class="m-h3 m-num">{yen(x.amount)}</span>
          </div>
          <p class="m-sub">
            {x.account_name} · {dateShort(x.txn_date, today)}
            {x.same_desc_count >= 2 ? ` · 同じ摘要 ${x.same_desc_count} 回 · 合計 ${yen(x.total_amount)}` : ''}
          </p>
          <div class="m-grid2x2">
            {btn(x, 'monthly')}
            {btn(x, 'yearly')}
            {btn(x, 'biennial')}
            <button type="button" class="btn" disabled={busy} onClick={() => onSchedule(x, 'once')}>
              1 回だけ
            </button>
            <button type="button" class="btn m-span2" disabled={busy} onClick={() => onDismiss(x)}>
              しない
            </button>
          </div>
        </article>
      ))}
      {!showAll && items.length > LARGE_SHOWN && (
        <button type="button" class="m-link m-link-center" onClick={onShowAll}>
          もっと見る（あと {items.length - LARGE_SHOWN} 件）
        </button>
      )}
    </section>
  );
}

export function PeakCard({ peaks, fixed }: { peaks: PeakMonth[]; fixed: number }) {
  const heavy = heavyMonths(peaks);
  return (
    <section class="m-card m-pad12 m-gap6" aria-labelledby="m-peak">
      <div class="m-row">
        <h2 id="m-peak" class="m-h2">
          この先 12 か月の山
        </h2>
        {fixed > 0 && <span class="m-sub">毎月の {yen(fixed)} は除く</span>}
      </div>
      <div class="m-legend" aria-hidden="true">
        <span>
          <span class="m-sw sw-tax" />
          税金
        </span>
        <span>
          <span class="m-sw sw-ins" />
          保険
        </span>
        <span>
          <span class="m-sw sw-car" />
          車
        </span>
        <span>
          <span class="m-sw sw-other" />
          その他
        </span>
      </div>
      <PeakStrip peaks={peaks} heavy={heavy} />
      <p class="m-sub">
        {heavy.length > 0 ? `${heavy.map((m) => `${Number(m.slice(5, 7))} 月`).join('・')}が重い月です。前の月までに残しておきましょう。` : 'この先 12 か月に大きな予定支出はありません。'}
      </p>
    </section>
  );
}

const FILTERS: { id: LedgerFilter; label: string }[] = [{ id: '', label: 'すべて' }, ...SCHEDULE_CATEGORIES.map((c) => ({ id: c, label: SCHEDULE_CATEGORY_LABELS[c] }))];

export function Ledger({
  items,
  nextDue,
  today,
  filter,
  showInactive,
  onFilter,
  onShowInactive,
  onOpen,
}: {
  items: ScheduledItem[];
  nextDue: Record<string, string>;
  today: string;
  filter: LedgerFilter;
  showInactive: boolean;
  onFilter: (f: LedgerFilter) => void;
  onShowInactive: (v: boolean) => void;
  onOpen: (it: ScheduledItem) => void;
}) {
  const rows = ledgerRows(items, nextDue, filter, showInactive);
  const inactive = items.filter((it) => !it.active && (filter === '' || it.category === filter)).length;
  return (
    <section class="m-col" aria-labelledby="m-ledger">
      <h2 id="m-ledger" class="m-h2 m-px4">
        台帳（次の期日順）
      </h2>
      <Choice label="分類で絞り込む" options={FILTERS.map((f) => ({ value: f.id, label: f.label }))} value={filter} onChange={onFilter} />
      {rows.length === 0 ? (
        <p class="m-sub13 m-px4">{filter !== '' ? 'この分類の予定はありません。' : inactive > 0 ? '有効な予定はありません。' : '予定はまだありません。右上の「追加」から登録できます。'}</p>
      ) : (
        <ul class="m-ledger">
          {rows.map((it) => {
            const due = it.active ? (nextDue[it.id] ?? null) : null;
            const left = due ? daysBetween(today, due) : null;
            return (
              <li key={it.id}>
                <button type="button" class={it.active ? 'm-lrow' : 'm-lrow m-lrow-off'} onClick={() => onOpen(it)}>
                  <span class="m-lrow-date">
                    <b>{due ? md(due) : '—'}</b>
                    <span>{!it.active ? '停止中' : due === null ? '期日なし' : left !== null && left <= 60 ? (left <= 0 ? '今日' : `あと ${left} 日`) : due.slice(0, 4)}</span>
                  </span>
                  <span class="m-lrow-name">
                    <span>{it.name}</span>
                    <span>
                      <span class={`m-badge b-${it.category}`}>{SCHEDULE_CATEGORY_LABELS[it.category]}</span>
                      {PER[it.recurrence] ?? RECURRENCE_LABELS[it.recurrence]}
                      {it.origin === 'detected' ? ' · 明細から' : ''}
                      {it.amount_kind === 'variable' ? ' · 概算' : ''}
                      {it.origin === 'estimate' ? ' · 見積' : ''}
                      {it.pinned ? ' · 手直し' : ''}
                    </span>
                  </span>
                  <span class={it.direction === 'in' ? 'm-lrow-amt m-amt-in' : 'm-lrow-amt'}>
                    {it.direction === 'in' ? '+' : ''}
                    {yen(it.amount)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {inactive > 0 && (
        <button type="button" class="m-link m-link-center" onClick={() => onShowInactive(!showInactive)}>
          {showInactive ? '停止中を隠す' : `停止中の ${inactive} 件も表示`}
        </button>
      )}
    </section>
  );
}

export function ItemForm({
  draft,
  editing,
  busy,
  onChange,
  onSave,
  onToggle,
  onUnpin,
  onClose,
  dirty,
  onReset,
  recurrences,
}: {
  draft: ItemDraft;
  editing: ScheduledItem | null;
  busy: boolean;
  onChange: (d: ItemDraft) => void;
  onSave: () => void;
  onToggle: () => void;
  // 手直しした見積もりの行を自動計算に戻す。
  onUnpin?: () => void;
  // 変えていれば預かって閉じる
  onClose: () => void;
  dirty?: boolean;
  onReset?: () => void;
  // 選べる周期を絞る（大きな出費から開くとき）。渡したときは向き・通知日数・終わりの日の入力を出さない（その API は受けない）。
  recurrences?: readonly Recurrence[];
}) {
  const set = <K extends keyof ItemDraft>(k: K, v: ItemDraft[K]) => onChange({ ...draft, [k]: v });
  const err = draftError(draft);
  const limited = recurrences !== undefined;
  const anchor = (
    <label class="m-field-wrap">
      <span class="m-label">最初の支払日</span>
      <input class="m-field" type="date" value={draft.anchor_date} onInput={(e) => set('anchor_date', e.currentTarget.value)} />
    </label>
  );
  return (
    <section class="m-card m-form" aria-labelledby="m-item-form">
      <h2 id="m-item-form" class="m-h2">
        {editing ? `「${editing.name}」を編集` : '予定を追加'}
      </h2>
      {editing?.origin === 'estimate' && <p class="m-sub13">金額や日付を直すと、再計算で上書きされなくなります。</p>}
      {!limited && (
        <Choice<Direction>
          label="収支"
          cols={2}
          options={[
            { value: 'out', label: '支出' },
            { value: 'in', label: '収入' },
          ]}
          value={draft.direction}
          onChange={(d) =>
            onChange(
              d === 'out'
                ? { ...draft, direction: d, category: draft.category === 'income' ? 'other' : draft.category }
                : { ...draft, direction: d, category: draft.category === 'other' || draft.category === 'savings' ? 'income' : draft.category },
            )
          }
        />
      )}
      <label class="m-field-wrap">
        <span class="m-label">名称</span>
        <input class="m-field" maxLength={TEXT_MAX} value={draft.name} onInput={(e) => set('name', e.currentTarget.value)} />
      </label>
      <div class="m-form-2">
        <label class="m-field-wrap">
          <span class="m-label">金額（円）</span>
          <input class="m-field" inputMode="numeric" value={draft.amount} onInput={(e) => set('amount', e.currentTarget.value)} />
        </label>
        <label class="m-field-wrap">
          <span class="m-label">分類</span>
          <select class="m-field" value={draft.category} onChange={(e) => set('category', e.currentTarget.value as ScheduleCategory)}>
            {categoriesFor(draft.direction).map((k) => (
              <option key={k} value={k}>
                {SCHEDULE_CATEGORY_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div class="m-form-2">
        <label class="m-field-wrap">
          <span class="m-label">周期</span>
          <select class="m-field" value={draft.recurrence} onChange={(e) => set('recurrence', e.currentTarget.value as ItemDraft['recurrence'])}>
            {(recurrences ?? RECURRENCES).map((k) => (
              <option key={k} value={k}>
                {RECURRENCE_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        {limited ? (
          anchor
        ) : (
          <label class="m-field-wrap">
            <span class="m-label">何日前に知らせる（0〜{NOTIFY_MAX}）</span>
            <input class="m-field" inputMode="numeric" maxLength={3} value={draft.notify_days_before} onInput={(e) => set('notify_days_before', e.currentTarget.value)} />
          </label>
        )}
      </div>
      {!limited && (
        <div class="m-form-2">
          {anchor}
          <label class="m-field-wrap">
            <span class="m-label">終わりの日（任意）</span>
            <input class="m-field" type="date" min={draft.anchor_date} value={draft.end_date} onInput={(e) => set('end_date', e.currentTarget.value)} />
          </label>
        </div>
      )}
      {err && draft.name !== '' && <p class="m-msg">{err}</p>}
      <div class="m-grid2">
        <button type="button" class="btn btn-primary" disabled={busy || err !== null} onClick={onSave}>
          保存
        </button>
        <button type="button" class="btn" onClick={onClose}>
          閉じる
        </button>
      </div>
      <button type="button" class="btn" disabled={busy || !dirty} onClick={onReset}>
        変更を戻す
      </button>
      {editing && (
        <button type="button" class={editing.active ? 'btn btn-warn' : 'btn'} disabled={busy} onClick={onToggle}>
          {editing.active ? '停止する' : '再開する'}
        </button>
      )}
      {editing?.origin === 'estimate' && editing.pinned === 1 && (
        <button type="button" class="btn" disabled={busy} onClick={onUnpin}>
          自動計算に戻す
        </button>
      )}
    </section>
  );
}

const STASH = 'schedule:';
// base は開いたときの値（変えたかどうかと「変更を戻す」に使う）。large は「1 回だけ」で開いたときの大きな出費（保存は POST /api/large_expenses/:id/schedule）。
type FormState = { draft: ItemDraft; base: ItemDraft; editing: ScheduledItem | null; large?: LargeExpense };
const formOf = (base: ItemDraft, editing: ScheduledItem | null = null, large?: LargeExpense): FormState => ({ draft: base, base, editing, large });
const formKey = (f: FormState): string => STASH + (f.large ? `large:${f.large.bank_txn_id}` : f.editing ? `item:${f.editing.id}` : 'new');

export function Schedule({
  today,
  accounts,
  addDirection,
  onOpened,
  onReturn,
  onBack,
  onTax,
  onTaxSim,
}: {
  today: string;
  accounts: Account[];
  // 開いたときに追加フォームを出す（ホーム・見通しから「収入を予定に追加」）。
  addDirection?: Direction;
  // 追加フォームを開いた後に呼ぶ（戻ったとき・再読み込みで空のフォームを開き直さない）
  onOpened?: () => void;
  // 離れた後の「編集に戻る」
  onReturn: () => void;
  onBack: () => void;
  // 税・保険の見積もりの設定画面へ。
  onTax: () => void;
  // 税の試算へ。
  onTaxSim: () => void;
}) {
  const [tax, setTax] = useState<TaxSummary | null>(null);
  const [cands, setCands] = useState<Candidate[]>([]);
  const [large, setLarge] = useState<LargeExpense[] | null>(null);
  const [largeAll, setLargeAll] = useState(false);
  const [items, setItems] = useState<ScheduledItem[] | null>(null);
  const [upcoming, setUpcoming] = useState<Upcoming[]>([]);
  const [filter, setFilter] = useState<LedgerFilter>('');
  const [showInactive, setShowInactive] = useState(false);
  const [form, setForm] = useState<FormState | null>(() => peekOpen<FormState>(STASH) ?? (addDirection ? (peekStash<FormState>(`${STASH}new`) ?? formOf(emptyDraft(today, addDirection))) : null));
  const [undo, setUndo] = useState<ScheduledItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (addDirection) onOpened?.();
  }, []);
  // 開いただけで何も変えていなければ預からない。
  const dirty = form !== null && JSON.stringify(form.draft) !== JSON.stringify(form.base);
  const shelve = useStash(form && formKey(form), dirty ? form : null, onReturn);
  // 変えていれば預かって閉じる。「編集に戻る」は同じ画面の中で開き直す（そのとき別の予定を編集していれば、そちらを預かる）。
  const closeForm = () => {
    shelve(reopen);
    setForm(null);
  };
  const reopen = (f: FormState) => {
    shelve(reopen);
    setForm(f);
  };
  // 同じ対象の預かった入力があれば、その続きから。
  const openForm = (f: FormState) => {
    const k = peekStash<FormState>(formKey(f));
    setForm(k ? { ...f, draft: k.draft, base: k.base } : f);
  };

  // 読み直す。失敗したときだけ msg を書く（書き込みの結果の文を消さない）。
  const load = useCallback(async () => {
    const [c, s, u, tp, te, le] = await Promise.all([
      getJson<{ candidates: Candidate[] }>('/api/recurrence_candidates?state=open'),
      getJson<{ items: ScheduledItem[] }>('/api/scheduled_items?all=1'),
      getJson<{ items: Upcoming[] }>(`/api/scheduled_items/upcoming?days=${UPCOMING_DAYS}`),
      getJson<TaxProfileResponse>('/api/tax/profile'),
      getJson<{ created_at: string | null }>('/api/tax/estimates'),
      getJson<{ items: LargeExpense[] }>('/api/large_expenses'),
    ]);
    setTax(tp.ok ? { ...tp.data, last_run_at: te.ok ? te.data.created_at : null } : null);
    const failed = [c, s, u].find((r) => !r.ok);
    if (failed && !failed.ok) setMsg(failText(failed.status, failed.body));
    setCands(c.ok ? c.data.candidates : []);
    setLarge(le.ok ? le.data.items : null);
    setItems(s.ok ? s.data.items : null);
    setUpcoming(u.ok ? u.data.items : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 書き込み → 結果の文 → 読み直し → busy を戻す。成功なら true。
  const run = async (p: Promise<{ status: number; body: unknown }>, ok: (body: unknown) => string): Promise<boolean> => {
    setBusy(true);
    setUndo(null);
    const r = await p;
    const good = r.status === 200 || r.status === 201;
    setMsg(good ? ok(r.body) : failText(r.status, r.body));
    if (good) await load();
    setBusy(false);
    return good;
  };

  // f を保存できた。待っている間に別の予定を開いていたら、そちらは閉じない。
  const done = (f: FormState) => {
    clearStash(formKey(f));
    setForm((cur) => (cur && formKey(cur) !== formKey(f) ? cur : null));
  };
  const save = async () => {
    if (!form) return;
    const body = draftBody(form.draft);
    if (!body) return;
    const x = form.large;
    if (x) {
      const { recurrence, category, name, amount, anchor_date } = body;
      const p = postJson(`/api/large_expenses/${encodeURIComponent(x.bank_txn_id)}/schedule`, { recurrence, category, name, amount, anchor_date });
      if (await run(p, () => `「${name as string}」を${LARGE_PER[recurrence as LargeRecurrence] ?? ''}の予定にしました。`)) done(form);
      return;
    }
    const p = form.editing ? patchJson(`/api/scheduled_items/${encodeURIComponent(form.editing.id)}`, body) : postJson('/api/scheduled_items', body);
    if (await run(p, () => '保存しました。')) done(form);
  };

  const setActive = async (it: ScheduledItem, active: boolean) => {
    const action = active ? 'activate' : 'deactivate';
    const ok = await run(postJson(`/api/scheduled_items/${encodeURIComponent(it.id)}/${action}`, {}), () => (active ? '再開しました。' : `「${it.name}」を停止しました。`));
    // 停止・再開は入力を保存しないので、変えていれば預かる。
    if (ok && form?.editing?.id === it.id) closeForm();
    if (ok && !active) setUndo(it);
  };

  const nextDue = nextDueMap(upcoming);
  // 預かっている間に停止などで変わっていれば、読み直した行を使う。
  const editing = form?.editing ? (items?.find((x) => x.id === form.editing!.id) ?? form.editing) : null;
  return (
    <>
      <ScreenHead title="予定" onBack={onBack}>
        {!form && (
          <button type="button" class="btn btn-primary" onClick={() => openForm(formOf(emptyDraft(today)))}>
            <Icon name="plus" size={18} />
            追加
          </button>
        )}
      </ScreenHead>
      <div class="m-main">
        {msg && (
          <div class="m-msg m-row" role="status">
            <span>{msg}</span>
            {undo && (
              <button type="button" class="btn" disabled={busy} onClick={() => void setActive(undo, true)}>
                元に戻す
              </button>
            )}
          </div>
        )}
        {form ? (
          <ItemForm
            draft={form.draft}
            editing={editing}
            busy={busy}
            onChange={(draft) => setForm({ ...form, draft })}
            onSave={() => void save()}
            onToggle={() => editing && void setActive(editing, !editing.active)}
            onUnpin={() => {
              const it = editing;
              if (!it) return;
              void run(patchJson(`/api/scheduled_items/${encodeURIComponent(it.id)}`, { pinned: false }), () => `「${it.name}」を自動計算に戻しました（次の再計算で計算値になります）。`).then((ok) => ok && done(form));
            }}
            onClose={closeForm}
            dirty={dirty}
            onReset={() => {
              clearStash(formKey(form));
              setForm({ ...form, draft: form.base });
            }}
            recurrences={form.large ? LARGE_FORM_RECURRENCES : undefined}
          />
        ) : (
          <>
            {tax && (
              <TaxCard
                tax={tax}
                today={today}
                busy={busy}
                onOpen={onTax}
                onSim={onTaxSim}
                onRecalc={() => void run(postJson('/api/tax/recalculate', {}), (b) => runText(b as RunSummary, '再計算しました。'))}
              />
            )}
            <section class="m-col" aria-labelledby="m-sugg">
              <h2 id="m-sugg" class="m-h2 m-px4">
                明細から見つけた定期の支払い（{cands.length}）
              </h2>
              {cands.length > 0 && <p class="m-sub13 m-px4">予定にすると見通しと残す額に入ります。</p>}
              <CandidateList
                items={cands}
                accounts={accounts}
                today={today}
                busy={busy}
                onAccept={(c) =>
                  void run(postJson(`/api/recurrence_candidates/${encodeURIComponent(c.id)}/accept`, { category: guessCategory(c.description_norm) }), () => `「${candidateName(c)}」を予定にしました。`)
                }
                onDismiss={(c) => void run(postJson(`/api/recurrence_candidates/${encodeURIComponent(c.id)}/dismiss`, {}), () => '予定にしないことにしました。')}
              />
              <button
                type="button"
                class="m-link"
                disabled={busy}
                onClick={() =>
                  void run(postJson('/api/recurrence_candidates/detect', {}), (b) => {
                    const r = b as { created?: number; updated?: number } | null;
                    return `探しました（新しい提案 ${r?.created ?? 0} 件、更新 ${r?.updated ?? 0} 件）。`;
                  })
                }
              >
                明細から定期の支払いを探す
              </button>
            </section>
            {large && (
              <LargeList
                items={large}
                today={today}
                busy={busy}
                showAll={largeAll}
                onShowAll={() => setLargeAll(true)}
                onSchedule={(x, recurrence) => {
                  const category = guessCategory(x.description_norm);
                  if (recurrence === 'once') {
                    openForm(formOf({ ...emptyDraft(today), name: candidateName(x), amount: String(x.amount), category, recurrence: 'once', anchor_date: '' }, null, x));
                    return;
                  }
                  void run(postJson(`/api/large_expenses/${encodeURIComponent(x.bank_txn_id)}/schedule`, { recurrence, category, name: candidateName(x) }), () => `「${candidateName(x)}」を${LARGE_PER[recurrence]}の予定にしました。`);
                }}
                onDismiss={(x) => void run(postJson(`/api/large_expenses/${encodeURIComponent(x.bank_txn_id)}/dismiss`, {}), () => '予定にしないことにしました。')}
              />
            )}
            {items && <PeakCard peaks={peakMonths(upcoming, today)} fixed={monthlyFixed(items)} />}
            {items && (
              <Ledger
                items={items}
                nextDue={nextDue}
                today={today}
                filter={filter}
                showInactive={showInactive}
                onFilter={setFilter}
                onShowInactive={setShowInactive}
                onOpen={(it) => openForm(formOf(draftOf(it), it))}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
