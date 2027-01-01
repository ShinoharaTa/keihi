// 要確認・要対応の一覧と確認カード（docs/mvp-plan.md T2-10・T2-11）。
// - 要確認は期限の近い順（2 営業日以内は強調）。要対応（GET /api/attention）は「要対応」の区分で理由と
//   「もう一度試す」（retry）・「対応済みにする」（dismiss）を出す（T4-5）。
// - 項目を押すとカード（#/review/<id>）。確定したら次の要確認を自動で開く（a2ui-review-ui.md §3.7。履歴は置き換える）。区分の切替は ReviewTabs.tsx。
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { getJson, postJson } from '../api.ts';
import type { DecisionAction } from './catalog.ts';
import { ACTION_LABELS, ATTENTION_URL, reasonText, remoteMessages, resolveMessage, resolveUrl, type AttentionAction, type AttentionItem } from './attention.ts';
import { DocLines, type DocSummary } from '../list/DocLines.tsx';
import { ReviewCard } from './ReviewCard.tsx';
import { showToast } from '../ui/notices.ts';
import { daysLeftText, ENDPOINTS, errorText, isUrgent, readFailText, requestBody, type CardResponse, type Values } from './model.ts';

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
  const opening = useRef<string | undefined>(undefined);

  const load = useCallback(async (): Promise<ListItem[]> => {
    const [r, a] = await Promise.all([
      getJson<{ items: ListItem[] }>('/api/documents?status=review'),
      getJson<{ items: AttentionItem[] }>(ATTENTION_URL),
    ]);
    const bad = !r.ok ? r : !a.ok ? a : null;
    setListErr(bad ? readFailText('一覧', bad.status) : '');
    const list = r.ok ? r.data.items : [];
    setItems(r.ok ? list : 'error');
    setAttention(a.ok ? a.data.items : 'error');
    return list;
  }, []);

  const open = useCallback(async (id: string) => {
    const r = await getJson<CardResponse>(`/api/documents/${encodeURIComponent(id)}/card`);
    if (opening.current !== id) return; // 待っている間に別の書類を開いたか、閉じた
    if (r.ok) setCard(r.data);
    else setMsg(readFailText('カード', r.status));
  }, []);

  useEffect(() => {
    opening.current = openId;
    setCard(null);
    setMsg('');
    if (openId !== undefined) void open(openId);
  }, [openId, open]);
  useEffect(() => setMsg(''), [view]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (action: DecisionAction, draft: Values, integrityChecked?: boolean) => {
    if (!card) return;
    const here = hold();
    setBusy(true);
    const id = card.dataModel.document_id;
    const r = await postJson(`/api/documents/${encodeURIComponent(id)}/${ENDPOINTS[action]}`, requestBody(card.card_id, card.dataModel, draft, integrityChecked));
    setBusy(false);
    if (r.status === 200) {
      onChanged();
      const next = (await load()).find((x) => x.id !== id);
      if (!here()) return; // 待っている間に利用者が離れた（同じ書類を開き直していても動かさない）
      if (next) onNext(next.id);
      else onClose();
      return;
    }
    const text = errorText(r.status, r.body);
    if (!here()) return showToast(text);
    setMsg(text);
    if (r.status === 409) await open(id);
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

  if (openId !== undefined) {
    return (
      <section class="screen">
        {msg && <p class="msg">{msg}</p>}
        {!card && !msg && <p class="empty">読み込み中…</p>}
        {card && <ReviewCard key={card.card_id} card={card} busy={busy} onDecide={(a, d, ic) => void decide(a, d, ic)} />}
      </section>
    );
  }

  return (
    <section class="screen">
      {listErr && <p class="msg">{listErr}</p>}
      {msg && <p class="msg">{msg}</p>}
      {view === 'attention' ? <AttentionRows list={attention} busy={busy} onResolve={(id, a) => void resolve(id, a)} /> : <ReviewRows list={items} onOpen={onOpen} />}
    </section>
  );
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
          <p class="sub">{reasonText(d.reason)}</p>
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

export function ReviewRows({ list, onOpen }: { list: Loaded<ListItem>; onOpen: (id: string) => void }) {
  if (list === 'loading') return <p class="empty">読み込み中…</p>;
  if (list === 'error') return null;
  if (list.length === 0) return <p class="empty">要確認の領収書はありません。</p>;
  return (
    <ul class="list">
      {list.map((d) => (
        <li key={d.id}>
          <button type="button" class="item item-btn" onClick={() => onOpen(d.id)}>
            <DocLines d={d}>
              <span class={isUrgent(d.days_left) ? 'badge badge-warn' : 'sub nowrap'}>{daysLeftText(d.days_left)}</span>
            </DocLines>
          </button>
        </li>
      ))}
    </ul>
  );
}
