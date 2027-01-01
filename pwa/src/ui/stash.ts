// 保存していない入力の退避（docs/DESIGN.md「通知と下書き」）。種類と対象ごとの鍵（'tax'・'schedule:<id>' など）でメモリだけに置き、再読み込みで消える。
// 画面を離れるか「閉じる」を押したら預かって「保存せずに閉じました。」と「編集に戻る」を出し、同じ対象を開いたら続きから始める。
// 読んでも消えない（読み込み中にもう一度離れても残る）。消すのは保存できたときと、「変更を戻す」などで変更が無くなったときだけ。
import { useEffect, useRef } from 'preact/hooks';
import { dismissToast, showToast } from './notices.ts';

// open は、次に画面を開いたときに自動で開き直すか（開いたまま画面を離れた・「編集に戻る」を押した）。
type Kept = { value: unknown; open: boolean };
const kept = new Map<string, Kept>();
const editing = new Set<string>();

export const LEFT_TEXT = '保存せずに閉じました。';
const tagOf = (key: string) => `stash:${key}`;

// 預かった入力を読む（消さない）。
export const peekStash = <T>(key: string): T | null => (kept.get(key)?.value as T | undefined) ?? null;
// 画面を開いたときに開き直す入力。prefix で始まる鍵のうち、最後に預かったもの。
export function peekOpen<T>(prefix: string): T | null {
  let found: T | null = null;
  for (const [key, k] of kept) if (k.open && key.startsWith(prefix)) found = k.value as T;
  return found;
}
export function keepStash(key: string, value: unknown, onReturn: () => void, open = true): void {
  kept.delete(key); // 並びを最後にする
  kept.set(key, { value, open });
  const back = () => {
    const k = kept.get(key);
    if (k) k.open = true;
    onReturn();
  };
  showToast(LEFT_TEXT, { label: '編集に戻る', onClick: back }, tagOf(key));
}
// 保存できた・変更を戻したとき、預かった分と通知を片付ける。
export function clearStash(key: string): void {
  kept.delete(key);
  dismissToast(tagOf(key));
}

// ほかの画面の、再読み込みで消える入力（撮影の下書き）。
export function markUnsaved(key: string, on: boolean): void {
  if (on) editing.add(key);
  else editing.delete(key);
}
export const hasUnsaved = (): boolean => kept.size > 0 || editing.size > 0;

// 画面の中の「再読み込み」。消える入力があれば先に確かめる（beforeunload を出さないブラウザがあるため。二重には聞かない）。
let reloading = false;
export const blocksLeave = (): boolean => !reloading && hasUnsaved();
export function reloadPage(): void {
  if (hasUnsaved() && !confirm('保存していない入力は消えます。再読み込みしますか？')) return;
  reloading = true;
  location.reload();
}

// key は今編集している対象（無ければ null）、value は保存していない入力（無ければ null。比べる元を読み込み中なら、預かっていた入力をそのまま渡す）。
// 返す関数は、画面に残ったまま閉じる・別の対象に移るときに呼ぶ（変えていれば預かる）。reopen は「編集に戻る」で同じ画面の中で開き直す。
export function useStash<T>(key: string | null, value: T | null, onReturn: () => void): (reopen: (value: T) => void) => void {
  const last = useRef({ key, value, onReturn });
  last.current = { key, value, onReturn };
  const alive = useRef(false);
  const changed = useRef<string | null>(null); // この画面で変更があった対象
  const dirty = value !== null;
  useEffect(() => {
    if (key === null || !dirty) return;
    changed.current = key;
    dismissToast(tagOf(key)); // もう戻っている
    editing.add(key);
    return () => void editing.delete(key);
  }, [key, dirty]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const { key: k, value: v, onReturn: back } = last.current;
      if (k === null) return;
      if (v !== null) keepStash(k, v, back);
      else if (changed.current === k) clearStash(k); // 手で元の値に戻した
    };
  }, []);
  return (reopen) => {
    const { key: k, value: v, onReturn: back } = last.current;
    if (k === null) return;
    if (v === null) return clearStash(k);
    keepStash(k, v, () => (alive.current ? reopen(v) : back()), false);
  };
}
