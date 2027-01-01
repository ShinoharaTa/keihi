// 要確認・要対応の一覧と確認カード（docs/mvp-plan.md T2-10・T2-11）。
// - 要確認は期限の近い順（2 営業日以内は強調）。要対応（GET /api/attention）は「要対応」の区分で理由と
//   「もう一度試す」（retry）・「対応済みにする」（dismiss）を出す（T4-5）。
// - 項目を押すとカード（#/review/<id>）。確定したら次の要確認を自動で開く（a2ui-review-ui.md §3.7。履歴は置き換える）。区分の切替は ReviewTabs.tsx。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { getJson, postJson } from '../api.ts';
import type { DecisionAction } from './catalog.ts';
import { ACTION_LABELS, ATTENTION_URL, reasonText, remoteMessages, resolveMessage, resolveUrl, type AttentionAction, type AttentionItem } from './attention.ts';
import { DocLines, type DocSummary } from '../list/DocLines.tsx';
import { clearStash } from '../ui/stash.ts';
import { reviewKeyAction } from './keys.ts';
import { useWide } from '../money/useWide.ts';
import { ReviewCard, reviewKey } from './ReviewCard.tsx';
import { showToast } from '../ui/notices.ts';
import { conflictText, daysLeftText, ENDPOINTS, errorText, isUrgent, readFailText, requestBody, type CardResponse, type Values } from './model.ts';

// 別タブ経由で ReviewList 自体を開き直した場合にも、保存済みの書類だけを同期する。
const reopened = new Map<string, () => Promise<void>>();

export type ListItem = DocSummary & { id: string; status: string; deadline_on: string; days_left: number; needs_attention_reason: string | null };

type Props = {
  view: 'review' | 'attention';
  // 開いている書類（URL の #/review/<id>）
  openId?: string;
  onOpen: (id: string) => void;
  onNext: (id: string) => void;
  onClose: () => void;
  // 今の画面にまだいるかを確かめる関数を作る（nav/router.ts）
  hold: () => () => boolean;
  onChanged: () => void;
};

export function ReviewList({ view, openId, onOpen, onNext, onClose, hold, onChanged }: Props) {
  const [items, setItems] = useState<Loaded<ListItem>>('loading');
  const [attention, setAttention] = useState<Loaded<AttentionItem>>('loading');
  const [card, setCard] = useState<CardResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [listErr, setListErr] = useState('');
  const wide = useWide();
  const [saved, setSaved] = useState(false);
  // 後回しの順番はこの画面の間だけ保持。再取得後も末尾へ並べる。
  const [later, setLater] = useState<string[]>([]);
  const pendingFocus = useRef<{ id: string; field: string } | null>(null);
  // 同じ ID に戻ったときも、以前の通信結果を採用しない。
  const request = useRef(0);
  const listRequest = useRef(0);
  const rows = Array.isArray(items) ? ordered(items, later) : [];

  const load = useCallback(async (): Promise<ListItem[]> => {
    const seq = ++listRequest.current;
    const [r, a] = await Promise.all([readPages(), getJson<{ items: AttentionItem[] }>(ATTENTION_URL)]);
    if (seq !== listRequest.current) return [];
    const bad = !r.ok ? r : !a.ok ? a : null;
    setListErr(bad ? readFailText('一覧', bad.status) : '');
    const list = r.ok ? r.data.items : [];
    setItems(r.ok ? list : 'error');
    setAttention(a.ok ? a.data.items : 'error');
    return list;
  }, []);

  const open = useCallback(async (id: string, conflict?: { before: Values; draft: Values; approve: boolean }) => {
    const seq = ++request.current;
    const r = await getJson<CardResponse>(`/api/documents/${encodeURIComponent(id)}/card`);
    if (seq !== request.current) return;
    if (r.ok) {
      setCard(r.data);
      if (conflict) setMsg(conflictText(conflict.before, conflict.draft, r.data, conflict.approve));
    } else setMsg(readFailText('カード', r.status));
  }, []);

  useLayoutEffect(() => {
    if (pendingFocus.current?.id !== openId) pendingFocus.current = null;
    setCard(null);
    setSaved(false);
    setMsg('');
    if (openId === undefined) return;
    void open(openId);
    const sync = async () => {
      setSaved(true);
      setMsg('');
      await open(openId);
      if (reopened.get(openId) === sync) setSaved(false);
    };
    reopened.set(openId, sync);
    return () => {
      reopened.delete(openId);
      request.current++;
    };
  }, [openId, view, open]);
  useEffect(() => {
    void load();
  }, [load]);

  const current = card?.dataModel.document_id === openId ? card : null;
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!current || !target || target.id !== openId) return;
    pendingFocus.current = null;
    const field = document.getElementById(target.field);
    const first = document.querySelector<HTMLElement>('.review-fields input');
    (field?.matches('input,select') ? field : (field?.querySelector<HTMLElement>('[tabindex="0"]') ?? first))?.focus();
  }, [current, openId]);

  useEffect(() => {
    if (!openId) return;
    if (wide) document.querySelector<HTMLElement>('[data-review][aria-current]')?.scrollIntoView({ block: 'nearest' });
    else document.querySelector('.review-layout')?.scrollTo(0, 0);
  }, [openId, wide, items]);

  const select = (id: string) => {
    if (id === openId) {
      if (!current && msg) {
        setMsg('');
        void open(id);
      }
      return;
    }
    (openId ? onNext : onOpen)(id);
  };
  useLayoutEffect(() => {
    if (!wide || view !== 'review') return;
    const keydown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
      const el = e.target as HTMLElement;
      const row = el.closest?.<HTMLElement>('[data-review]');
      if (row && e.key === 'Enter' && (e.repeat || e.isComposing || e.shiftKey || e.altKey)) {
        e.preventDefault();
        return;
      }
      const typing = el.isContentEditable || !!el.matches?.('textarea,select,input:not([type=radio],[type=checkbox])');
      const action = reviewKeyAction(e, typing, !!row);
      if (!action) return;
      if (action === 'close') {
        if (openId) {
          e.preventDefault();
          onClose();
        }
        return;
      }
      if (action === 'approve') {
        e.preventDefault();
        const button = document.querySelector<HTMLButtonElement>('.review-actions .btn-primary');
        if (button && !busy && !button.hasAttribute('aria-disabled')) button.click();
        return;
      }
      e.preventDefault();
      if (action === 'edit') {
        const id = row?.dataset.review;
        if (!id) return;
        if (id === openId && current) document.querySelector<HTMLElement>('.review-fields input')?.focus();
        else {
          pendingFocus.current = { id, field: 'rv-vendor' };
          select(id);
        }
        return;
      }
      const index = rows.findIndex((x) => x.id === (row?.dataset.review ?? openId));
      const next = rows[index + action];
      if (!next) return;
      const node = document.querySelectorAll<HTMLElement>('[data-review]')[index + action];
      node?.focus();
      node?.scrollIntoView({ block: 'nearest' });
      select(next.id);
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  });

  const decide = async (action: DecisionAction, draft: Values, integrityChecked?: boolean) => {
    if (!current || busy) return;
    const here = hold();
    setBusy(true);
    const id = current.dataModel.document_id;
    const field = document.activeElement?.closest?.('[id^="rv-"]')?.id;
    try {
      const r = await postJson(`/api/documents/${encodeURIComponent(id)}/${ENDPOINTS[action]}`, requestBody(current.card_id, current.dataModel, draft, integrityChecked));
      if (r.status === 200) {
        if (here()) setSaved(true);
        clearStash(reviewKey(id));
        if (!here()) await reopened.get(id)?.();
        onChanged();
        const remaining = ordered(await load(), later).filter((x) => x.id !== id);
        if (!here()) return;
        const next = remaining[rows.findIndex((x) => x.id === id)] ?? remaining[0];
        if (next) {
          if (wide && field) pendingFocus.current = { id: next.id, field };
          onNext(next.id);
        } else onClose();
        return;
      }
      if (!here()) return showToast(r.status === 409 ? 'ほかで更新されました。内容をもう一度確認してください。' : errorText(r.status, r.body));
      if (r.status === 409) await open(id, { before: current.dataModel.values, draft, approve: action === 'approve' });
      else setMsg(errorText(r.status, r.body));
    } finally {
      setBusy(false);
    }
  };

  const postpone = () => {
    if (!openId) return;
    setLater([...later.filter((id) => id !== openId), openId]);
    const next = rows[rows.findIndex((x) => x.id === openId) + 1] ?? rows.find((x) => x.id !== openId);
    if (next) onNext(next.id);
    else onClose();
  };

  const resolve = async (documentId: string, action: AttentionAction) => {
    const here = hold();
    setBusy(true);
    const r = await postJson(resolveUrl(documentId), { action });
    setBusy(false);
    (here() ? setMsg : showToast)(resolveMessage(action, r.status));
    onChanged();
    await load();
  };

  if (view === 'attention')
    return (
      <section class="screen">
        {(msg || listErr) && <p class="msg">{msg || listErr}</p>}
        <AttentionRows list={attention} busy={busy} onResolve={(id, a) => void resolve(id, a)} />
      </section>
    );

  return (
    <>
      {(msg || listErr) && (
        <p class="msg" role="alert">
          {msg || listErr}
        </p>
      )}
      <div class={openId ? 'review-layout detail' : 'review-layout'}>
        <section class="review-rows">
          <p class="sub key-help">J / K で移動　Enter で編集</p>
          <ReviewRows list={Array.isArray(items) ? rows : items} selected={openId} onOpen={select} />
        </section>
        {current ? (
          <ReviewCard key={openId} card={current} busy={busy || saved} saved={saved} onDecide={decide} onLater={postpone} onReturn={() => onOpen(current.dataModel.document_id)} />
        ) : (
          <p class="review-placeholder">{openId ? (msg ? '' : '読み込み中…') : rows.length ? '確認する領収書を選んでください。' : ''}</p>
        )}
      </div>
    </>
  );
}

function ordered(list: ListItem[], later: string[]) {
  const rank = new Map(later.map((id, i) => [id, i]));
  return [...list].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
}

async function readPages() {
  const items: ListItem[] = [];
  let offset = 0;
  for (;;) {
    const r = await getJson<{ items: ListItem[]; next_offset?: number }>('/api/documents?status=review' + (offset ? '&offset=' + offset : ''));
    if (!r.ok) return r;
    items.push(...r.data.items);
    if (!r.data.next_offset || r.data.next_offset <= offset) return { ok: true as const, data: { items } };
    offset = r.data.next_offset;
  }
}

// 一覧の読み込みの状態。0 件と言うのは、読み終えて空だったときだけ。error の理由は上の msg に出す。
export type Loaded<T> = T[] | 'loading' | 'error';

// 描画だけ（hooks を使わない。SSR のテスト用に分けている）。
export function AttentionRows({ list, busy, onResolve }: { list: Loaded<AttentionItem>; busy: boolean; onResolve: (documentId: string, action: AttentionAction) => void }) {
  if (list === 'loading') return <p class="empty">読み込み中…</p>;
  if (list === 'error') return null;
  if (list.length === 0) return <p class="empty">要対応はありません。</p>;
  return (
    <ul class="list">
      {list.map((d) => (
        <li class="item" key={d.document_id}>
          <div class="item-head">
            <span class="item-name">受領 {d.received_on}</span>
            <span class="badge badge-warn">要対応</span>
          </div>
          <p class="sub">{reasonText(d.reason)}。</p>
          {remoteMessages(d).map((m, i) => (
            <p class="sub" key={i}>
              freee: {m}
            </p>
          ))}
          <div class="row-btns row-btns-even">
            {d.actions.map((a) => (
              <button type="button" key={a} class={a === 'retry' ? 'btn btn-primary' : 'btn'} disabled={busy} onClick={() => onResolve(d.document_id, a)}>
                {ACTION_LABELS[a]}
              </button>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ReviewRows({ list, selected, onOpen }: { selected?: string; list: Loaded<ListItem>; onOpen: (id: string) => void }) {
  if (list === 'loading') return <p class="empty">読み込み中…</p>;
  if (list === 'error') return null;
  if (list.length === 0)
    return (
      <div class="empty">
        要確認の領収書はありません。新しい領収書を撮影できます。
        <a class="btn" href="#/capture">
          撮影を開く
        </a>
      </div>
    );
  return (
    <ul class="list">
      {list.map((d) => (
        <li key={d.id}>
          <button type="button" class="item item-btn" data-review={d.id} aria-current={selected === d.id ? 'true' : undefined} onClick={() => onOpen(d.id)}>
            <DocLines d={d}>
              <span class={isUrgent(d.days_left) ? 'badge badge-warn' : 'sub nowrap'}>{daysLeftText(d.days_left)}</span>
            </DocLines>
          </button>
        </li>
      ))}
    </ul>
  );
}
