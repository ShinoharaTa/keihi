// 見出しの直下に固定する通知の領域。警告帯（最優先の 1 件 +「ほかn件」）とトースト。高さは本文を縮めて確保する（見出し・戻る・確定に重ねない）。
// 領域の高さを CSS の --notice に書き、下に続く固定の帯（月の切替・絞り込み）はその分だけ下げる。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './Icons.tsx';
import { dismissToast, noticeState, splitWarnings, subscribeNotices, type Toast, type Warning } from './notices.ts';

const Act = ({ w }: { w: Warning }) =>
  w.action ? (
    <button type="button" class="notice-act" onClick={w.action.onClick}>
      {w.action.label}
    </button>
  ) : null;

// 描画だけ（hooks を使わない。SSR のテスト用に分けている）。
export function WarningBand({ warnings, open, onToggle }: { warnings: readonly Warning[]; open: boolean; onToggle: () => void }) {
  const { first, rest } = splitWarnings(warnings);
  if (!first) return null;
  return (
    <div class="notice notice-warn">
      <p>{first.text}</p>
      <Act w={first} />
      {rest.length > 0 && (
        <button type="button" class="notice-act" aria-expanded={open} aria-controls="notice-rest" onClick={onToggle}>
          {open ? '閉じる' : `ほか${rest.length}件`}
        </button>
      )}
      {open && rest.length > 0 && (
        <ul id="notice-rest" tabIndex={0} aria-label="ほかの警告">
          {rest.map((w) => (
            <li key={w.id}>
              <span>{w.text}</span>
              <Act w={w} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ToastBand({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const { action } = toast;
  return (
    <div class="notice notice-toast">
      <p>{toast.text}</p>
      {action ? (
        <button
          type="button"
          class="notice-act"
          onClick={() => {
            onClose();
            action.onClick();
          }}
        >
          {action.label}
        </button>
      ) : (
        <button type="button" class="notice-act" aria-label="通知を閉じる" onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      )}
    </div>
  );
}

export function Notices() {
  const [s, setS] = useState(noticeState);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setS(noticeState());
    return subscribeNotices(setS);
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const root = document.documentElement;
    const put = () => root.style.setProperty('--notice', `${el.offsetHeight}px`);
    put();
    const ro = new ResizeObserver(put);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div class="notices" ref={box}>
      <div role="status">
        <WarningBand warnings={s.warnings} open={open} onToggle={() => setOpen(!open)} />
      </div>
      <div role="status">{s.toast && <ToastBand toast={s.toast} onClose={() => dismissToast()} />}</div>
    </div>
  );
}
