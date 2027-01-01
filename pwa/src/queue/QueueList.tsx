// 送信待ちの一覧。draft（共有から来て種類が未入力）と rejected（サーバーが受け付けなかった）は入力し直して送る。
import { useState } from 'preact/hooks';
import { FieldsEditor } from '../capture/FieldsEditor.tsx';
import { missingField, reasonText, type Fields } from '../capture/form.ts';
import { Button, focusField } from '../ui/Button.tsx';
import { markPending, type QueueItem } from './queue.ts';

type Props = {
  items: QueueItem[];
  today: string;
  onSave: (item: QueueItem) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onRetry: () => void;
};

const STATE_TEXT = { draft: '入力待ち', pending: '送信待ち', rejected: '受付エラー' } as const;

function Row({ item, today, onSave, onRemove }: { item: QueueItem } & Pick<Props, 'today' | 'onSave' | 'onRemove'>) {
  const [fields, setFields] = useState<Fields>(item.fields);
  const editable = item.state !== 'pending';
  const missing = missingField(fields, today);
  const send = () => {
    const next = markPending(item, fields, today);
    if (next) void onSave(next);
  };
  const remove = () => {
    if (confirm('この領収書を送信待ちから削除します。よろしいですか？')) void onRemove(item.id);
  };
  return (
    <li class="item">
      <div class="item-head">
        <span class={item.state === 'pending' ? 'sub nowrap' : 'badge badge-warn'}>{STATE_TEXT[item.state]}</span>
        <span class="item-name">{item.name}</span>
      </div>
      {item.lastError && <p class="msg">{reasonText(item.lastError)}</p>}
      {editable && <FieldsEditor rejection={item.lastError} idp={item.id} fields={fields} today={today} onChange={(patch) => setFields((f) => ({ ...f, ...patch }))} />}
      <div class="row-btns">
        {editable && (
          <Button kind="primary" guide={missing?.text} onGuide={() => missing && focusField(`${item.id}-${missing.field}`)} onClick={send}>
            送信
          </Button>
        )}
        <Button kind="danger" onClick={remove}>
          削除
        </Button>
      </div>
    </li>
  );
}

export function QueueList({ items, today, onSave, onRemove, onRetry }: Props) {
  if (items.length === 0) {
    return (
      <section class="screen">
        <p class="empty">送信待ちはありません。</p>
      </section>
    );
  }
  const pending = items.filter((i) => i.state === 'pending').length;
  return (
    <section class="screen">
      {pending > 0 && (
        <button type="button" class="btn" onClick={onRetry}>
          もう一度送る（{pending}件）
        </button>
      )}
      <ul class="list">
        {items.map((i) => (
          <Row key={`${i.id}:${i.state}`} item={i} today={today} onSave={onSave} onRemove={onRemove} />
        ))}
      </ul>
    </section>
  );
}
