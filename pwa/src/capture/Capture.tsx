// 撮影・選択画面（docs/mvp-plan-v0.1.md T1-12）。送信は必ず送信待ちキューを通す（オフラインでも失わない）。
// 選んだファイルと入力値は親が持つ（draft.ts。タブを移っても消えない）。
import { useState } from 'preact/hooks';
import type { QueueItem } from '../queue/queue.ts';
import { afterSaved, emptyDraft, isDirty, withFields, withFile, type Draft, type DraftChange } from './draft.ts';
import { FieldsEditor } from './FieldsEditor.tsx';
import { canSend, isHeic, missingField, type Fields } from './form.ts';
import { Icon } from '../ui/Icons.tsx';
import { Button, focusField } from '../ui/Button.tsx';

type Props = { today: string; draft: Draft; onDraft: (f: DraftChange) => void; onQueue: (item: QueueItem) => Promise<void> };

const HEIC_MSG = 'HEIC は未対応のため送れません。カメラの設定で JPEG（互換性優先）にして撮り直してください。';

function sizeText(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.ceil(n / 1024)}KB`;
}

export function Capture({ today, draft, onDraft, onQueue }: Props) {
  const [msg, setMsg] = useState('');

  const pick = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const f = input.files?.[0] ?? null;
    input.value = '';
    if (f === null) return;
    setMsg(!isHeic(f.name, f.type) ? '' : draft.file === null ? HEIC_MSG : `${HEIC_MSG}先に選んだファイルはそのまま残しています。`);
    onDraft((d) => withFile(d, f));
  };

  const clear = () => {
    if (draft.file !== null && !confirm('選んだファイルと入力を消します。よろしいですか？')) return;
    setMsg('');
    onDraft((_d, now) => emptyDraft(now));
  };

  const submit = async () => {
    const { file, fields } = draft;
    if (file === null || draft.saving || !canSend(fields, today)) return;
    onDraft((d) => ({ ...d, saving: true }));
    try {
      await onQueue({
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        name: file.name || 'capture.jpg',
        type: file.type,
        blob: file,
        fields,
        state: 'pending',
        attempts: 0,
        lastError: null,
      });
      onDraft((d, now) => afterSaved(d, file, now));
      setMsg('送信待ちに追加しました。');
    } catch {
      onDraft((d) => ({ ...d, saving: false }));
      setMsg('端末に保存できませんでした。もう一度試してください。');
    }
  };

  return <CaptureView today={today} draft={draft} msg={msg} onPick={pick} onFields={(patch) => onDraft((d) => withFields(d, patch))} onClear={clear} onSubmit={() => void submit()} />;
}

// 描画だけ（hooks を使わない。SSR のテスト用に分けている）。
export function CaptureView({
  today,
  draft,
  msg,
  onPick,
  onFields,
  onClear,
  onSubmit,
}: {
  today: string;
  draft: Draft;
  msg: string;
  onPick: (e: Event) => void;
  onFields: (patch: Partial<Fields>) => void;
  onClear: () => void;
  onSubmit: () => void;
}) {
  const { file, fields, saving } = draft;
  const missing = file === null ? { field: 'camera', text: '領収書を撮るか選んでください' } : missingField(fields, today);
  return (
    <section class="screen">
      <div class="pickers">
        <label class="btn btn-big">
          <Icon name="camera" size={28} />
          撮影する
          <input id="capture-camera" class="hidden" type="file" accept="image/*" capture="environment" disabled={saving} onChange={onPick} />
        </label>
        <label class="btn">
          画像・PDF を選ぶ
          <input class="hidden" type="file" accept="image/*,application/pdf" disabled={saving} onChange={onPick} />
        </label>
      </div>
      {isDirty(draft) && (
        <div class="file-row">
          <p class="file">{file ? `${file.name || '（名前なし）'}・${sizeText(file.size)}` : 'ファイルは未選択です'}</p>
          <button type="button" class="btn" disabled={saving} onClick={onClear}>
            クリア
          </button>
        </div>
      )}
      {msg && (
        <p class="msg" role="status">
          {msg}
        </p>
      )}
      <FieldsEditor idp="capture" fields={fields} today={today} disabled={saving} onChange={onFields} />
      <div class="bottom">
        <Button kind="primary" disabled={saving} guide={missing?.text} onGuide={() => missing && focusField(`capture-${missing.field}`)} onClick={onSubmit}>
          送信
        </Button>
      </div>
    </section>
  );
}
