// 明細の画面（GET /api/bank_txns。描画は TxnList.tsx・TxnEdit.tsx・BulkBar.tsx）。日付の新しい順に 50 件ずつ、「続きを読み込む」で続き（keyset cursor）。
// 絞り込みを変えたら cursor を捨てて読み直す。応答は連番で古いものを捨てる。絞り込みと開いている明細は URL が持つ（履歴の「戻る」で変わる）。
// 編集欄: PC（useWide）は右の固定の欄、スマホは下から出るシート。幅が変わっても同じ状態を使う。保存は POST /api/bank_txns/:id/tag、
// 「同じ摘要にも適用」なら続けて POST /api/tag_rules（exact。同じ口座・同じ摘要の未設定の行にも映す）。支出なら GET …/matches で領収書を読む。
// - 未保存のまま別の行・別の画面へ移ったら、明細ごとに ui/stash.ts へ預ける。同じ明細を開けば続きから始まる。
// - 保存を待つ間に離れていても、終わったら開いている明細画面すべてに映す（watchers）。送った内容と同じ下書きだけを片付け、その後の入力は残す。画面は移さない。
// - 一覧の取得より後に終わった変更は、遅れて届いた応答にも重ねる（late）。保存で絞り込みから外れた行は、一覧・件数・選択から外す（shown）。
// - キー操作（PC）は ui/keys.ts。J / K で行を移り、Enter で編集欄へ、⌘↵ / Ctrl+↵ で保存、Esc で閉じる。
// 選択モードと一括（#74 PR4。BulkBar.tsx・selection.ts）: スマホは上の「選択」か行の長押しで入り、行を押すと切り替え、長押しで anchor からその行まで。
// PC は行頭に常にチェック（Shift で範囲、上のチェックで見えている行をすべて、Esc で解除）。一括は POST /api/bank_txns/bulk_tag を 1 回。
// 結果の帯（元に戻す・学んだルールを削除）は 10 秒で消え、その後も上の「直前の一括を元に戻す」から戻せる。絞り込みを変えたら選択を捨てる。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { deleteJson, getJson, postJson } from '../api.ts';
import { BulkBar, BulkNoticeBand, CategoryPicker, SelectBand, SelectTools } from './BulkBar.tsx';
import type { CategoryDraft } from './CategoryForm.tsx';
import {
  applyMatches,
  applyRuleLocally,
  applyTag,
  categoryLabelError,
  countLabel,
  draftGuide,
  draftOfTxn,
  emptyFilter,
  failText,
  filterCount,
  fitsFilter,
  linkedText,
  nextUnset,
  pageCount,
  quickFilter,
  quickOf,
  sameDraft,
  saveFailText,
  txnsEmptyText,
  txnsUrl,
  unsetPosition,
  type Account,
  type Categories,
  type EditDraft,
  type Matches,
  type TagResult,
  type Txn,
  type TxnFilter,
  type TxnPage,
} from './model.ts';
import { focusField } from '../ui/Button.tsx';
import { ScreenHead } from '../ui/Head.tsx';
import { isTyping, keyAction } from '../ui/keys.ts';
import { Notices } from '../ui/Notices.tsx';
import { showToast } from '../ui/notices.ts';
import { clearStash, peekStash, useStash } from '../ui/stash.ts';
import {
  allSelected,
  applyEffective,
  BULK_MAX,
  bulkBody,
  bulkNotice,
  collectFiltered,
  dropSel,
  emptySelection,
  escAction,
  FILTERED_PAGE,
  keepVisible,
  longPress,
  NOTICE_MS,
  plainNotice,
  rangeSel,
  revertFailText,
  revertNotice,
  rowAction,
  selectAll,
  toggleSel,
  TOO_MANY_TEXT,
  type BulkChange,
  type BulkNotice,
  type BulkTagResult,
  type RevertResult,
  type RowAction,
  type Selection,
} from './selection.ts';
import { EDIT_FIELDS, EditPlaceholder, TxnEdit } from './TxnEdit.tsx';
import { TxnFilters, TxnList, type QuickCounts } from './TxnList.tsx';
import { useWide } from './useWide.ts';

// URL で開いた明細を探すときに読む上限（件）
const SEEK_MAX = 500;
const COUNT_MAX = 100;
const LAST_TEXT = '保存しました。読み込んだ未設定の明細はこれで終わりです。';

// 編集中の明細。filter は開いたときの絞り込み（「編集に戻る」で同じ一覧に戻す）。
type Open = { txn: Txn; draft: EditDraft; filter: Partial<TxnFilter> };
const stashKey = (id: string) => `txn:${id}`;

// 保存中の明細と、変更の結果を受け取る画面。変更を始めた画面が閉じていても、開き直した画面に映せるようモジュールで持つ。
// 'saving' は保存中かどうかだけが変わった、'reload' は読み直しが要る（一括の取り消し・ルールの削除）。
type Saved = { txn: Txn; sent: EditDraft; result: TagResult; rule: boolean };
type Change = Saved | { bulk: BulkTagResult } | 'saving' | 'reload';
const saving = new Set<string>();
const watchers = new Set<(c: Change) => void>();
const tell = (c: Change) => {
  for (const fn of [...watchers]) fn(c);
};
const applySaved = (xs: Txn[], s: Saved): Txn[] => {
  const tagged = applyTag(xs, s.txn.id, s.result);
  return s.rule ? applyRuleLocally(tagged, s.txn, s.sent.tag, s.sent.category) : tagged;
};

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-txn=${JSON.stringify(id)}]`);

export function Txns({
  today,
  accounts,
  cats,
  initial,
  openId,
  onFilter,
  onOpen,
  onClose,
  onReturn,
  hold,
  onBack,
  onCapture,
  onCatsChanged,
}: {
  today: string;
  accounts: Account[];
  cats: Categories | null;
  initial?: Partial<TxnFilter>;
  openId?: string;
  onFilter: (f: TxnFilter) => void;
  // next は続けて次の行へ移るとき（履歴を置き換える）
  onOpen: (id: string, next?: boolean) => void;
  // gone は開こうとした明細が見つからないとき（履歴を戻らずに一覧へ置き換える）
  onClose: (gone?: boolean) => void;
  // 「編集に戻る」: 元の絞り込みで、その明細を開く
  onReturn: (f: Partial<TxnFilter>, id: string) => void;
  // 今の画面にまだいるかを確かめる関数を作る（nav/router.ts）
  hold: () => () => boolean;
  onBack?: () => void;
  onCapture?: () => void;
  // カテゴリを作った後に台帳を読み直す（Money の loadCats）
  onCatsChanged?: () => Promise<void>;
}) {
  const filterKey = JSON.stringify(initial ?? {});
  const filter = useMemo<TxnFilter>(() => ({ ...emptyFilter(), ...initial }), [filterKey]);
  const [q, setQ] = useState(filter.q);
  const [expanded, setExpanded] = useState(() => filterCount({ ...filter, q: '', tag: quickOf(filter) ? '' : filter.tag }) > 0);
  const [items, setItems] = useState<Txn[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  // items を読んだときの絞り込み（切り替えた直後は、まだ前の絞り込みの行が残っている）
  const [loadedFor, setLoadedFor] = useState<TxnFilter | null>(null);
  const [counts, setCounts] = useState<QuickCounts>({});
  const [open, setOpen] = useState<Open | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editErr, setEditErr] = useState('');
  const [msg, setMsg] = useState('');
  const [matches, setMatches] = useState<Matches | 'error' | null>(null);
  const [matchBusy, setMatchBusy] = useState(false);
  const [, redraw] = useState(0);
  const seq = useRef(0);
  const countSeq = useRef(0);
  const matchSeq = useRef(0);
  const wide = useWide();
  const [sel, setSel] = useState<Selection>(emptySelection);
  const [mode, setMode] = useState(false);
  const [picker, setPicker] = useState(false);
  // 一括の「カテゴリを追加…」の入力（CategoryPicker の中。閉じたら捨てる）
  const [creating, setCreating] = useState<CategoryDraft | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [notice, setNotice] = useState<BulkNotice | null>(null);
  const [lastBatch, setLastBatch] = useState<string | null>(null);
  const [selMsg, setSelMsg] = useState('');
  const [collecting, setCollecting] = useState(false);
  const collectSeq = useRef(0);
  // 応答を待った後に見る今の値
  const now = useRef({ items, cursor, open });
  now.current = { items, cursor, open };

  // 今の読み込みを始めた後に終わった変更。応答は変更前の内容かもしれないので、届いた行にも重ねる。
  const late = useRef<((xs: Txn[]) => Txn[])[]>([]);
  const patch = useCallback((fn: (xs: Txn[]) => Txn[]) => {
    late.current.push(fn);
    setItems((cur) => (cur ? fn(cur) : cur));
  }, []);

  // 読めたら、絞り込みに合う行を返す。
  const load = useCallback(
    async (f: TxnFilter, after: string | null) => {
      const n = ++seq.current;
      late.current = [];
      setLoading(true);
      const r = await getJson<TxnPage>(txnsUrl(f, today, after));
      if (n !== seq.current) return; // 新しい読み込みが後から始まった
      setLoading(false);
      if (!r.ok) {
        setMsg(failText(r.status, r.body));
        // 続きの読み込みの失敗は cursor を残す（「続きを読み込む」をもう一度押せる）。
        // 最初の読み込みの失敗は 0 件と言い切らない（items は null のまま、理由だけ出す）。
        if (!after) {
          setCursor(null);
          setItems(null);
          setFailed(true);
        }
        return;
      }
      setMsg('');
      setFailed(false);
      setLoadedFor(f);
      const got = late.current.reduce((xs, fn) => fn(xs), r.data.items);
      setItems((cur) => (after && cur ? [...cur, ...got] : got));
      setCursor(r.data.next_cursor);
      return got.filter((t) => fitsFilter(t, f));
    },
    [today],
  );

  useEffect(() => {
    endSelect(); // 履歴の「戻る」で絞り込みが変わったときも、見えない行を選んだままにしない
    setQ(filter.q);
    setCursor(null);
    void load(filter, null);
  }, [filter, load]);

  // URL の明細を開く・閉じる。読み込んだ分に無ければ続きから探し、最後まで無ければ一覧に戻す。
  const openedId = open?.txn.id;
  useEffect(() => {
    if (openId === openedId) return;
    if (openId === undefined) return showTxn(null);
    if (!items || loading || loadedFor !== filter) return;
    const t = items.find((x) => x.id === openId);
    if (t) return showTxn(t);
    if (cursor && items.length < SEEK_MAX) {
      const here = hold();
      return void load(filter, cursor).then((r) => r ?? (here() && gone()));
    }
    gone();
  }, [openId, openedId, items, cursor, loading, loadedFor]);
  const gone = () => {
    showToast('明細を開けませんでした。期間や絞り込みを変えて探してください。');
    onClose(true);
  };

  // 「未設定」「領収書待ち」の件数（上限 100 件）。押した先と同じ条件で数え、保存と一括の後に数え直す。
  const recount = useCallback(async () => {
    const n = ++countSeq.current;
    const [unset, waiting] = await Promise.all((['unset', 'waiting'] as const).map((k) => getJson<TxnPage>(txnsUrl(quickFilter(filter, k), today, null, COUNT_MAX))));
    if (n !== countSeq.current) return;
    const text = (r: typeof unset) => (r?.ok ? countLabel(pageCount(r.data, COUNT_MAX)) : undefined);
    setCounts({ unset: text(unset), waiting: text(waiting) });
  }, [filter, today]);
  useEffect(() => void recount(), [recount]);

  // 開いた明細の照合を読む（支出だけ）。読み終える前に別の明細を開いたら古い応答を捨てる。
  const loadMatches = async (t: Txn): Promise<Matches | null> => {
    const n = ++matchSeq.current;
    const r = await getJson<Matches>(`/api/bank_txns/${encodeURIComponent(t.id)}/matches`);
    if (n !== matchSeq.current) return null;
    setMatches(r.ok ? r.data : 'error');
    return r.ok ? r.data : null;
  };

  // ---- 編集欄 ----

  const dirty = open !== null && !sameDraft(open.draft, draftOfTxn(open.txn));
  const back = (o: Open) => onReturn(o.filter, o.txn.id);
  const shelve = useStash<Open>(open && stashKey(open.txn.id), dirty ? open : null, () => open && back(open));

  const showTxn = (t: Txn | null) => {
    shelve(back); // 変えていれば預かる
    setEditErr('');
    setOpen(t ? { txn: t, draft: peekStash<Open>(stashKey(t.id))?.draft ?? draftOfTxn(t), filter: initial ?? {} } : null);
    matchSeq.current++;
    setMatches(null);
    if (t && t.side === 'expense') void loadMatches(t);
  };

  // 一括・読み直しで行が変わったら、まだ変えていない編集欄にも映す。変えていれば入力は残し、比べる元だけを替える。
  const row = openedId === undefined ? undefined : items?.find((t) => t.id === openedId);
  useEffect(() => {
    if (row) setOpen((o) => (o && o.txn.id === row.id && o.txn !== row ? { ...o, txn: row, draft: sameDraft(o.draft, draftOfTxn(o.txn)) ? draftOfTxn(row) : o.draft } : o));
  }, [row]);

  useEffect(() => {
    const on = (c: Change) => {
      redraw((n) => n + 1);
      if (c === 'saving') return;
      if (c === 'reload') return void reload();
      if ('bulk' in c) {
        patch((xs) => applyEffective(xs, c.bulk.effective));
        // ルールを学んだら同じ摘要の他の行も変わりうるので読み直す。それ以外は応答の effective で行だけ差し替える。
        return void (c.bulk.learned_rules.length > 0 ? reload() : recount());
      }
      patch((xs) => applySaved(xs, c));
      setOpen((o) => {
        if (o?.txn.id !== c.txn.id) return o;
        const txn = applyTag([o.txn], o.txn.id, c.result)[0]!;
        return { ...o, txn, draft: sameDraft(o.draft, c.sent) ? draftOfTxn(txn) : o.draft };
      });
      void recount();
    };
    watchers.add(on);
    return () => void watchers.delete(on);
  }, [recount]);

  // 一覧に出す行。変更で絞り込みから外れた行は除く（未保存の入力がある行は、片付くまで残す）。items には残し、次に進む先の位置に使う。
  const shown = useMemo(() => items && items.filter((t) => fitsFilter(t, loadedFor ?? filter) || (dirty && t.id === openedId)), [items, loadedFor, filter, dirty, openedId]);
  useEffect(() => {
    if (!items || !shown || loadedFor !== filter) return;
    const out = new Set(items.filter((t) => !shown.includes(t)).map((t) => t.id));
    setSel((s) => dropSel(s, out));
    if (shown.length > 0) return;
    if (!cursor) setMode(false);
    else if (items.length > 0 && !loading) void load(filter, cursor); // 読み込んだ分がすべて外れたら続きを出す
  }, [shown, cursor]);

  // 保存した後に進む先。一覧の下にある未設定、無ければ上から。
  const nextOf = (all: readonly Txn[], id: string) => {
    const xs = all.filter((t) => t.id === id || fitsFilter(t, filter));
    return nextUnset(xs, id) ?? xs.find((t) => t.tag === 'unset' && !t.excluded && t.id !== id) ?? null;
  };
  const goesNext = open !== null && open.txn.tag === 'unset' && items !== null && (nextOf(items, open.txn.id) !== null || (filter.tag === 'unset' && cursor !== null));

  const save = async () => {
    if (!open || saving.has(open.txn.id) || draftGuide(open.draft) || !dirty) return;
    const { txn, draft } = open;
    const next = goesNext;
    const here = hold();
    saving.add(txn.id);
    setEditErr('');
    tell('saving');
    const r = await postJson(`/api/bank_txns/${encodeURIComponent(txn.id)}/tag`, { tag: draft.tag, category: draft.category });
    if (r.status !== 200) {
      saving.delete(txn.id);
      tell('saving');
      // 待っている間に離れていたら、別の明細や画面に出さず通知にする。
      const text = saveFailText(r.status, r.body);
      if (here()) setEditErr(text);
      else showToast(text, { label: '編集に戻る', onClick: () => back(open) });
      return;
    }
    let rule = false;
    let warn = '';
    if (draft.rule) {
      const rr = await postJson('/api/tag_rules', { account_id: txn.account_id, pattern: txn.description, match: 'exact', tag: draft.tag, category: draft.category });
      rule = rr.status === 201;
      if (!rule) warn = `明細は保存しましたが、ルールは作れませんでした。${failText(rr.status, rr.body)}`;
    }
    saving.delete(txn.id);
    // 預かっている入力は、送った内容と同じときだけ消す（待っている間に書き足した分は残す）。
    const kept = peekStash<Open>(stashKey(txn.id));
    if (kept && sameDraft(kept.draft, draft)) clearStash(stashKey(txn.id));
    const done: Saved = { txn, sent: draft, result: r.body as TagResult, rule };
    tell(done);
    const cur = now.current.open;
    const more = cur?.txn.id === txn.id && !sameDraft(cur.draft, draft);
    if (!here() || more) return showToast(warn || `「${txn.description}」を保存しました。`);
    if (next) {
      let to = nextOf(applySaved(now.current.items ?? [], done), txn.id);
      if (!to && filter.tag === 'unset' && now.current.cursor) to = nextOf((await load(filter, now.current.cursor)) ?? [], txn.id);
      if (!here()) return;
      if (warn) showToast(warn);
      if (to) return goRow(to.id);
      if (!warn) showToast(LAST_TEXT);
      return onClose();
    }
    // 絞り込みから外れた行は一覧に無いので、PC の編集欄も閉じる。
    const left = !fitsFilter(applyTag([txn], txn.id, done.result)[0]!, filter);
    showToast(warn || (left && filter.tag === 'unset' ? LAST_TEXT : '保存しました。'));
    if (!wide || left) onClose();
  };

  // 紐付け（documentId と linked = true）・解除（false）。終わったら照合を読み直し、行の印を差し替える。
  const changeMatch = async (documentId: string, linked: boolean) => {
    if (!open || matchBusy) return;
    const { txn } = open;
    const here = hold();
    const base = `/api/bank_txns/${encodeURIComponent(txn.id)}/matches`;
    setMatchBusy(true);
    const r = linked ? await postJson(base, { document_id: documentId }) : await postJson(`${base}/${encodeURIComponent(documentId)}/unlink`, {});
    setMatchBusy(false);
    const text = r.status !== (linked ? 201 : 200) ? failText(r.status, r.body) : linked ? linkedText((r.body as { warnings?: string[] }).warnings ?? []) : '';
    if (here()) setEditErr(text);
    else if (text) showToast(text);
    if (now.current.open?.txn.id !== txn.id) return;
    const m = await loadMatches(txn);
    if (m) patch((xs) => xs.map((t) => (t.id === txn.id ? applyMatches(t, m) : t)));
    void recount();
  };

  // ---- 行の移動とフォーカス ----

  // 表示順の id（J / K と範囲選択に使う）
  const order = useMemo(() => (shown ?? []).map((t) => t.id), [shown]);
  const wantField = useRef<string | null>(null);
  // 続けて別の行を開く。一覧の行を見える所まで動かす。
  const goRow = (id: string) => {
    rowOf(id)?.scrollIntoView({ block: 'nearest' });
    onOpen(id, now.current.open !== null);
  };
  // 閉じたら元の行へフォーカスを戻す。
  const lastId = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (openedId === undefined && lastId.current !== undefined) {
      const at = document.activeElement;
      if (!at || at === document.body) rowOf(lastId.current)?.focus({ preventScroll: true });
    }
    lastId.current = openedId;
    if (openedId !== undefined && wantField.current === openedId) {
      wantField.current = null;
      focusField(EDIT_FIELDS.tag);
    }
  }, [openedId]);

  // ---- 選択モードと一括の操作（#74 PR4）。スマホは「選択」か長押しで入り、PC は行頭のチェックを 1 つ入れると入る。 ----
  const selecting = wide ? sel.ids.size > 0 : mode || sel.ids.size > 0;
  // 選択を変えたら結果の帯は消す（「次の操作」）。
  const changeSel = (s: Selection) => {
    setSel(s);
    setNotice(null);
    setSelMsg('');
  };
  const endSelect = () => {
    collectSeq.current++;
    setCollecting(false);
    setSel(emptySelection());
    setMode(false);
    setPicker(false);
    setSelMsg('');
  };
  // 絞り込みを変えたら選択を捨てる（見えない行を選んだまま一括にしない）。
  const changeFilter = (f: TxnFilter) => {
    endSelect();
    onFilter(f);
  };
  const act = (t: Txn, a: RowAction | null) => {
    if (a === 'open') {
      if (t.id !== openId) onOpen(t.id, wide && openId !== undefined);
    } else if (a === 'toggle') changeSel(toggleSel(sel, t.id));
    else if (a === 'range') changeSel(rangeSel(sel, t.id, order));
  };
  const onLong = useRef<(id: string) => void>(() => {});
  onLong.current = (id) => {
    const t = items?.find((x) => x.id === id);
    if (!t) return;
    if (!selecting) setMode(true);
    act(t, rowAction({ wide, selecting, via: 'long' }));
  };
  const pressRef = useRef<ReturnType<typeof longPress> | null>(null);
  const press = (pressRef.current ??= longPress((id) => onLong.current(id)));
  useEffect(() => () => press.up(), []); // 離れたら長押しのタイマーを止める
  // 一括の後に 1 ページ目から読み直し、選択を見えている行だけに絞る（絞り込みを変えたら選択を捨てるのと揃える）。
  const reload = async () => {
    void recount();
    const xs = await load(filter, null);
    if (xs) setSel((s) => keepVisible(s, xs.map((t) => t.id)));
  };
  const onRow = (t: Txn) => {
    if (!wide && press.consumeClick()) return; // 長押しの後に来る click
    act(t, rowAction({ wide, selecting, via: 'tap' }));
  };
  const onAll = () => changeSel(wide && allSelected(sel, order) ? emptySelection() : selectAll(sel, order));

  // キー操作。スマホのシートの Esc はシートが受ける。カテゴリの一覧を出している間は Esc だけを受ける。
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const el = e.target as HTMLElement;
    const row = el.closest?.<HTMLElement>('[data-txn]') ?? null;
    const typing = isTyping(el);
    const a = keyAction(e, typing, row !== null);
    if (!a) {
      // 行の上での長押しの Enter で、click を続けて起こさない
      if (wide && row && e.key === 'Enter') e.preventDefault();
      return;
    }
    if (a === 'close') {
      const esc = typing ? null : escAction({ key: e.key, sheetOpen: open !== null, pickerOpen: picker, selecting });
      if (esc === 'picker') setPicker(false);
      else if (esc === 'edit') onClose();
      else if (esc === 'clear') endSelect();
      return;
    }
    if (picker) return;
    if (a === 'submit') {
      if (!open) return;
      e.preventDefault();
      return void save();
    }
    if (!wide) return;
    e.preventDefault();
    if (a === 'edit') {
      const id = row!.dataset.txn!;
      if (id === openedId) return focusField(EDIT_FIELDS.tag);
      wantField.current = id;
      return onOpen(id, openId !== undefined);
    }
    const id = order[order.indexOf(row?.dataset.txn ?? openId ?? '') + a];
    if (id === undefined) return;
    rowOf(id)?.focus({ preventScroll: true });
    goRow(id);
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);

  // カテゴリの一覧を閉じたら「カテゴリを追加…」の入力を捨てる。
  useEffect(() => {
    if (!picker) setCreating(null);
  }, [picker]);

  // 結果の帯は 10 秒で消す（消えた後も「直前の一括を元に戻す」から戻せる）。
  useEffect(() => {
    if (!notice) return;
    const h = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(h);
  }, [notice]);

  const selectFiltered = async () => {
    const n = ++collectSeq.current;
    setCollecting(true);
    setSelMsg('');
    const r = await collectFiltered((c) => getJson<TxnPage>(txnsUrl(filter, today, c, FILTERED_PAGE)));
    if (n !== collectSeq.current) return; // 途中で絞り込みを変えた・選択をやめた
    setCollecting(false);
    if (r.kind === 'too_many') return setSelMsg(TOO_MANY_TEXT);
    if (r.kind === 'error') return setSelMsg(failText(r.status, r.body));
    setNotice(null);
    setSel((s) => ({ ids: new Set(r.ids), anchor: s.anchor }));
  };

  // 一括（tag だけか category だけ）。確定前の確認は出さない。選択は、絞り込みから外れた行だけを外して残す（続けてカテゴリも変えられる）。
  // 一括が書けたら true（結果の帯を出す）。
  const runBulk = async (change: BulkChange, force = false): Promise<boolean> => {
    if ((bulkBusy && !force) || collecting || sel.ids.size === 0) return false;
    setPicker(false);
    if (sel.ids.size > BULK_MAX) {
      setNotice(plainNotice(TOO_MANY_TEXT));
      return false;
    }
    const here = hold();
    setBulkBusy(true);
    setNotice(null);
    const r = await postJson('/api/bank_txns/bulk_tag', bulkBody(sel.ids, change));
    setBulkBusy(false);
    if (r.status !== 200) {
      setNotice(plainNotice(failText(r.status, r.body)));
      return false;
    }
    const res = r.body as BulkTagResult;
    const n = bulkNotice(res);
    setNotice(n);
    if (n.undo) setLastBatch(n.undo);
    tell({ bulk: res });
    // 読み込んでいない行も選べるので、外れたかどうかは応答で決める（経費のままの行の領収書の状態は、一括では変わらない）。
    const out = new Set(res.effective.filter((e) => !fitsFilter({ ...e, receipt: e.tag === 'business' ? filter.receipt : null }, filter)).map((e) => e.id));
    setSel((s) => dropSel(s, out));
    const o = now.current.open;
    if (o && out.has(o.txn.id) && sameDraft(o.draft, draftOfTxn(o.txn)) && here()) onClose();
    return true;
  };

  // 「新しく作る…」: POST /api/categories → 台帳を読み直す → そのまま選択中の明細に一括（category = 新しい id）。
  // 作るのに失敗したら入力に理由を出す（何も書かない）。作れて一括が失敗したらカテゴリは残し、入れ直しを頼む。
  const createAndApply = async () => {
    if (!creating || bulkBusy || collecting || sel.ids.size === 0) return;
    // 一括で付けられない件数なら作りもしない（runBulk と同じ案内）
    if (sel.ids.size > BULK_MAX) {
      setPicker(false);
      return setNotice(plainNotice(TOO_MANY_TEXT));
    }
    const bad = categoryLabelError(creating.label);
    if (bad) return setCreating({ ...creating, error: bad });
    setBulkBusy(true);
    try {
      const r = await postJson('/api/categories', { label: creating.label.trim(), color: creating.color });
      if (r.status !== 201) return setCreating({ ...creating, error: failText(r.status, r.body) });
      const item = (r.body as { item: { id: string; label: string } }).item;
      await onCatsChanged?.();
      const ok = await runBulk({ category: item.id }, true);
      if (!ok) setNotice(plainNotice(`カテゴリ「${item.label}」を追加しました。明細への設定をもう一度試してください。`));
    } finally {
      setBulkBusy(false);
    }
  };

  const revert = async (batchId: string) => {
    if (bulkBusy) return;
    setBulkBusy(true);
    setNotice(null);
    const r = await postJson(`/api/bank_txns/bulk_tag/${encodeURIComponent(batchId)}/revert`, {});
    setBulkBusy(false);
    if (r.status === 200) {
      setLastBatch((b) => (b === batchId ? null : b));
      setNotice(revertNotice(r.body as RevertResult));
      tell('reload');
      return;
    }
    const known = revertFailText(r.status, r.body);
    // 409（戻せない・戻してある）と 404（無い一括）はもう戻せないので「直前の一括を元に戻す」を消す。
    if (known || r.status === 404) setLastBatch((b) => (b === batchId ? null : b));
    setNotice(plainNotice(known ?? failText(r.status, r.body)));
  };

  const deleteRules = async (ids: string[]) => {
    if (bulkBusy) return;
    setBulkBusy(true);
    let done = 0;
    let fail = '';
    for (const id of ids) {
      const r = await deleteJson(`/api/tag_rules/${encodeURIComponent(id)}`);
      if (r.status === 200 || r.status === 404) done++; // 404 はもう無い
      else fail = failText(r.status, r.body);
    }
    setBulkBusy(false);
    setNotice(plainNotice(fail ? `ルールを削除できませんでした。${fail}` : `ルールを${done}件削除しました。`));
    tell('reload');
  };

  const pickerCreate = {
    create: creating,
    busy: bulkBusy,
    onPick: (category: string | null) => void runBulk({ category }),
    onCreate: setCreating,
    onCreateSubmit: () => void createAndApply(),
    onClose: () => setPicker(false),
  };
  const dock = sel.ids.size > 0 || notice !== null;
  const undoLast = lastBatch !== null && notice?.undo !== lastBatch;
  const filtered = (wide || selecting) && cursor !== null && shown ? countLabel({ n: shown.length, more: true }) : null;

  return (
    <div class="split">
      <div class={dock ? 'split-main split-dock' : 'split-main'}>
        {!wide && selecting ? (
          <>
            <SelectBand wide={false} count={sel.ids.size} allChecked={allSelected(sel, order)} onAll={onAll} onDone={endSelect} />
            <Notices />
          </>
        ) : (
          <ScreenHead title="明細" onBack={onBack}>
            {!wide && shown && shown.length > 0 && (
              <button type="button" class="btn" onClick={() => setMode(true)}>
                選択
              </button>
            )}
          </ScreenHead>
        )}
        <TxnFilters f={filter} q={q} expanded={expanded} counts={counts} accounts={accounts} cats={cats} onChange={changeFilter} onQ={setQ} onExpand={setExpanded} />
        {(filtered !== null || undoLast || selMsg) && (
          <SelectTools filtered={filtered} busy={collecting || bulkBusy} notice={selMsg} undoLast={undoLast} onFiltered={() => void selectFiltered()} onUndoLast={() => lastBatch && void revert(lastBatch)} />
        )}
        {msg && (
          <div class="msg msg-warn" role="alert">
            <p>{msg}</p>
            {failed && (
              <button type="button" class="btn" disabled={loading} onClick={() => void load(filter, null)}>
                再読み込み
              </button>
            )}
          </div>
        )}
        {items && shown?.length === 0 && (items.length === 0 || !cursor) && (
          <div class="empty">
            <p>{txnsEmptyText(filter)}</p>
            {filter.q && (
              <button type="button" class="btn" onClick={() => changeFilter({ ...filter, q: '' })}>
                検索をクリア
              </button>
            )}
          </div>
        )}
        {wide && shown && shown.length > 0 && <SelectBand wide count={sel.ids.size} allChecked={allSelected(sel, order)} onAll={onAll} onDone={endSelect} />}
        {shown && shown.length > 0 && (
          <TxnList
            items={shown}
            f={filter}
            today={today}
            more={cursor !== null}
            cats={cats}
            openId={openedId}
            sel={{ wide, selecting, ids: sel.ids }}
            press={wide ? undefined : press}
            onOpen={onRow}
            onCheck={(t, shift) => act(t, rowAction({ wide, selecting, via: 'check', shift }))}
          />
        )}
        {!items && !failed && <p class="empty">読み込み中…</p>}
        {cursor && (
          <button type="button" class="btn btn-more" disabled={loading} onClick={() => void load(filter, cursor)}>
            続きを読み込む
          </button>
        )}
      </div>
      {open ? (
        <TxnEdit
          key="edit"
          wide={wide}
          txn={open.txn}
          draft={open.draft}
          dirty={dirty}
          pos={unsetPosition(shown ?? [], open.txn.id)}
          next={goesNext}
          cats={cats}
          saving={saving.has(open.txn.id)}
          error={editErr}
          matches={open.txn.side === 'expense' ? matches : undefined}
          matchBusy={matchBusy}
          onDraft={(draft) => setOpen({ ...open, draft })}
          onSave={() => void save()}
          onReset={() => {
            clearStash(stashKey(open.txn.id));
            setOpen({ ...open, draft: draftOfTxn(open.txn) });
          }}
          onClose={() => onClose()}
          onLink={(id) => void changeMatch(id, true)}
          onUnlink={(id) => void changeMatch(id, false)}
          onCapture={onCapture}
        />
      ) : (
        wide && <EditPlaceholder key="none" />
      )}
      {dock && (
        <div class="dock" key="dock">
          {notice && <BulkNoticeBand notice={notice} busy={bulkBusy} onUndo={(id) => void revert(id)} onDeleteRules={(ids) => void deleteRules(ids)} />}
          {sel.ids.size > 0 && (
            <BulkBar count={sel.ids.size} busy={bulkBusy || collecting} picker={picker} onTag={(tag) => void runBulk({ tag })} onPicker={setPicker} onClear={endSelect}>
              {picker && wide && <CategoryPicker wide count={sel.ids.size} cats={cats} {...pickerCreate} />}
            </BulkBar>
          )}
        </div>
      )}
      {picker && !wide && sel.ids.size > 0 && <CategoryPicker wide={false} count={sel.ids.size} cats={cats} {...pickerCreate} />}
    </div>
  );
}
