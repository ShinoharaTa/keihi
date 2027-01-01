import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Button } from '../ui/Button.tsx';

export function Zoom({ src, close }: { src: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} class="receipt-zoom" aria-label="領収書の拡大" onClose={close}>
      <div>
        <Button onClick={() => dialog.current?.close()}>閉じる</Button>
        <Button disabled={scale === 1} onClick={() => setScale(scale - 1)}>
          縮小
        </Button>
        <Button disabled={scale === 4} onClick={() => setScale(scale + 1)}>
          拡大
        </Button>
      </div>
      <img src={src} alt="領収書" style={{ width: `${scale * 100}%` }} />
    </dialog>
  );
}
