// PWA のエントリ（docs/DESIGN.md「画面と履歴」）。下タブ（PC は左ナビ）の 5 項目と、URL・履歴・通知・送信待ちの再送をここで持つ。
// - 画面は URL（nav/route.ts）で決まる。通常の起動は #/home、共有から戻ったとき（/?share=）は件数かエラーを知らせて #/review/queue へ。
// - 件数は GET /api/documents/counts と端末の送信待ち。警告（freee・メールの再認証、バックアップ）は GET /api/status から、優先順に通知の領域へ。
// - 送信待ちは開いたとき・オンラインに戻ったとき・画面に戻ったとき・追加したときに再送する（iOS は Background Sync が無いため）。
import { render } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { getJson, sendIngest } from './api.ts';
import { Capture } from './capture/Capture.tsx';
import { applyChange, emptyDraft, isDirty, onDay, type Draft } from './capture/draft.ts';
import { todayJst, todayLocal } from './capture/form.ts';
import { SentList } from './list/SentList.tsx';
import { Money } from './money/Money.tsx';
import { More } from './more/More.tsx';
import { Nav } from './nav/Nav.tsx';
import { isMoney, isReview, tabOf, TITLES } from './nav/route.ts';
import { createRouter, restoreScroll, type Entry, type Router } from './nav/router.ts';
import { shareNotice } from './nav/share.ts';
import { idbStore } from './queue/idb.ts';
import { QueueList } from './queue/QueueList.tsx';
import { ReviewList } from './review/ReviewList.tsx';
import { ReviewTabs } from './review/ReviewTabs.tsx';
import { createFlusher, type FlushReport, type QueueItem } from './queue/queue.ts';
import { STATUS_URL, warningsOf, type StatusResponse } from './status.ts';
import { ScreenHead } from './ui/Head.tsx';
import { setWarnings, showToast } from './ui/notices.ts';
import { blocksLeave, markUnsaved } from './ui/stash.ts';
import './style.css';

// upcoming は T305 で足す。無いサーバーでは 0 として扱う。
type Counts = { review: number; attention: number; urgent: number; upcoming?: number };

function reportText(r: FlushReport): string {
  const parts: string[] = [];
  const done = r.sent.filter((s) => s.outcome === 'done').length;
  const dup = r.sent.length - done;
  if (done) parts.push(`${done}件を送信しました。`);
  if (dup) parts.push(`${dup}件は送信済みでした（重複）。`);
  if (r.rejected) parts.push(`${r.rejected}件が受け付けられませんでした（送信待ちを確認）。`);
  if (r.retryLater) parts.push(`${r.retryLater}件は後で再送します。`);
  return parts.join('');
}

function App({ router }: { router: Router }) {
  const [entry, setEntry] = useState<Entry>(router.current);
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [sentKey, setSentKey] = useState(0);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const today = todayLocal(new Date());
  const receivedToday = todayJst(new Date());
  // 撮影の下書き。タブを移っても消えないよう、ここで持つ。
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(receivedToday));
  const drafting = isDirty(draft);
  useEffect(() => markUnsaved('capture', drafting), [drafting]);
  const flusher = useMemo(() => createFlusher(idbStore, sendIngest), []);

  useEffect(() => {
    setEntry(router.current());
    return router.subscribe(setEntry);
  }, [router]);
  useLayoutEffect(() => restoreScroll(entry.y), [entry.key]);
  useEffect(() => {
    document.title = `${TITLES[entry.view]} - keihi`;
  }, [entry.view]);

  const reloadCounts = useCallback(async () => {
    const [r, st] = await Promise.all([getJson<Counts>('/api/documents/counts'), getJson<StatusResponse>(STATUS_URL)]);
    if (r.ok) setCounts(r.data);
    if (st.ok) {
      setStatus(st.data);
      setWarnings(warningsOf(st.data, new Date()));
    }
  }, []);

  const reload = useCallback(async () => {
    const all = await idbStore.list();
    setItems(all.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }, []);

  const flush = useCallback(async () => {
    try {
      const r = await flusher();
      const t = reportText(r);
      if (t) showToast(t);
      if (r.sent.length) setSentKey((k) => k + 1);
      void reloadCounts();
    } catch {
      showToast('送信待ちを読めませんでした。アプリを開き直してください。');
    }
    await reload();
  }, [flusher, reload, reloadCounts]);

  useEffect(() => {
    void flush();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void flush();
    };
    // 予定・口座・税の保存していない入力と、撮影の下書きは、再読み込みやページを閉じると消える。
    const onLeave = (e: BeforeUnloadEvent) => {
      if (blocksLeave()) e.preventDefault();
    };
    window.addEventListener('online', flush);
    window.addEventListener('beforeunload', onLeave);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', flush);
      window.removeEventListener('beforeunload', onLeave);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [flush]);

  const save = async (item: QueueItem) => {
    await idbStore.put(item);
    await reload();
    void flush();
  };
  const remove = async (id: string) => {
    await idbStore.remove(id);
    await reload();
  };

  const { view, id } = entry;
  const upcoming = counts?.upcoming ?? 0;
  const mail = status?.mail?.enabled ? status.mail.accounts.reduce((n, a) => n + a.attention_count, 0) : 0;
  const reviewCounts = { review: counts?.review, attention: counts?.attention, queue: items?.length, sent: status?.documents?.total };
  return (
    <div class="app">
      <main class={view === 'review' ? 'review-main' : undefined}>
        {view === 'capture' && (
          <>
            <ScreenHead title="撮影" />
            <Capture today={receivedToday} draft={onDay(draft, receivedToday)} onDraft={(f) => setDraft((d) => applyChange(d, f, todayJst(new Date())))} onQueue={save} />
          </>
        )}
        {isReview(view) && (
          <>
            <ScreenHead title={id === undefined ? '確認' : '領収書の確認'} onBack={id === undefined ? undefined : router.back} />
            {id === undefined && <ReviewTabs view={view} counts={reviewCounts} onView={router.tab} />}
            {(view === 'review' || view === 'attention') && (
              <ReviewList view={view} openId={id} onOpen={(x) => router.go('review', {}, x)} onNext={(x) => router.replace('review', {}, x)} onClose={router.back} hold={router.hold} onChanged={() => void reloadCounts()} />
            )}
            {view === 'queue' && (items ? <QueueList items={items} today={receivedToday} onSave={save} onRemove={remove} onRetry={() => void flush()} /> : <p class="empty">読み込み中…</p>)}
            {view === 'sent' && <SentList reloadKey={sentKey} />}
          </>
        )}
        {view === 'more' && <More today={today} counts={{ schedule: upcoming, mail }} go={router.go} />}
        {isMoney(view) && <Money today={today} entry={{ ...entry, view }} router={router} />}
      </main>
      <Nav tab={tabOf(view)} counts={{ home: upcoming, review: (counts ? counts.review + counts.attention : 0) + (items?.length ?? 0) }} onTab={router.tab} />
    </div>
  );
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
}

const root = document.getElementById('app');
if (root) {
  const shared = shareNotice(location.search);
  const router = createRouter(window, shared === null ? undefined : { view: 'queue', intent: {} });
  if (shared !== null) showToast(shared);
  render(<App router={router} />, root);
}
