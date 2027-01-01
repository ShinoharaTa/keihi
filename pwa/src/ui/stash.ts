// 保存していない入力の退避（docs/DESIGN.md「通知と下書き」）。メモリだけに置き、再読み込みで消える。
// 画面を離れたら預かって「保存せずに閉じました。」と「編集に戻る」を出し、戻ったら同じ入力から続ける。
import { useEffect, useRef } from 'preact/hooks';
import { dismissToast, showToast } from './notices.ts';

const kept = new Map<string, unknown>();
const editing = new Set<string>();

export const LEFT_TEXT = '保存せずに閉じました。';

// 預かった入力を受け取る（受け取ったら空になる）。
export function takeStash<T>(key: string): T | null {
  const v = (kept.get(key) as T | undefined) ?? null;
  kept.delete(key);
  return v;
}
export function keepStash(key: string, value: unknown, onReturn: () => void): void {
  kept.set(key, value);
  showToast(LEFT_TEXT, { label: '編集に戻る', onClick: onReturn }, `stash:${key}`);
}
// 保存が画面を離れた後に終わったとき、預かった分と通知を片付ける。
export function dropStash(key: string): void {
  kept.delete(key);
  dismissToast(`stash:${key}`);
}
export const hasUnsaved = (): boolean => kept.size > 0 || editing.size > 0;

// value は保存していない入力（無ければ null）。
export function useStash(key: string, value: unknown, onReturn: () => void): void {
  const last = useRef({ value, onReturn });
  last.current = { value, onReturn };
  const dirty = value !== null;
  useEffect(() => {
    if (dirty) editing.add(key);
    else editing.delete(key);
  }, [key, dirty]);
  useEffect(
    () => () => {
      editing.delete(key);
      if (last.current.value !== null) keepStash(key, last.current.value, last.current.onReturn);
    },
    [key],
  );
}
