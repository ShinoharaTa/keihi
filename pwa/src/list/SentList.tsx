// 送信済み一覧（GET /api/documents）とサーバーの状態（GET /api/status）。文字列はすべてテキストとして描画する。
import { useEffect, useState } from 'preact/hooks';
import { getJson } from '../api.ts';
import { KINDS } from '../capture/form.ts';
import { readFailText } from '../review/model.ts';
import { DocLines, type DocSummary } from './DocLines.tsx';
import { statusLabel } from './status.ts';

export type Doc = DocSummary & { id: string; kind: string; status: string; deadline_on: string; paper_required: boolean; created_at: string };
type Status = { user: string | null; documents: { total: number }; jobs: { queued: number; running: number; failed: number } };

// GET /api/documents が返す上限（src/web/routes/documents.ts の LIMIT）。
export const SENT_LIMIT = 50;

const kindText = (k: string) => KINDS.find((x) => x.value === k)?.label ?? '種類不明';

export function SentList({ reloadKey }: { reloadKey: number }) {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [errs, setErrs] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [d, s] = await Promise.all([getJson<{ items: Doc[] }>('/api/documents'), getJson<Status>('/api/status')]);
      if (!alive) return;
      setDocs(d.ok ? d.data.items : null);
      setStatus(s.ok ? s.data : null);
      setErrs([...new Set([...(d.ok ? [] : [readFailText('送信済みの一覧', d.status)]), ...(s.ok ? [] : [readFailText('処理の状況', s.status)])])]);
    })();
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  return (
    <section class="screen">
      {errs.map((e) => (
        <p class="msg" key={e}>
          {e}
        </p>
      ))}
      {status && (
        <dl class="status">
          <dt>ユーザー</dt>
          <dd>{status.user ?? '-'}</dd>
          <dt>取り込み済み</dt>
          <dd>{status.documents.total} 件</dd>
          <dt>処理待ち / 処理中 / 失敗</dt>
          <dd>
            {status.jobs.queued} / {status.jobs.running} / {status.jobs.failed}
          </dd>
        </dl>
      )}
      {docs && <SentDocs docs={docs} />}
    </section>
  );
}

// 描画だけ（hooks を使わない。SSR のテスト用に分けている）。
export function SentDocs({ docs }: { docs: Doc[] }) {
  if (docs.length === 0) return <p class="empty">送信済みの書類はまだありません。「撮影」タブから取り込んでください。</p>;
  return (
    <>
      <h2 class="list-head">最新 {SENT_LIMIT} 件まで（新しい順）</h2>
      <ul class="list">
        {docs.map((d) => (
          <li class="item" key={d.id}>
            <DocLines d={d}>
              <span class={d.status === 'needs_attention' ? 'badge badge-rejected' : 'badge'}>{statusLabel(d.status)}</span>
            </DocLines>
            <p class="sub sub-small">
              {kindText(d.kind)}・<span class="nowrap">期限 {d.deadline_on}</span>
              {d.paper_required ? '・紙の原本を保管' : ''}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}
