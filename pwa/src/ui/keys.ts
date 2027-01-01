// PC のキー操作の割り当て（docs/DESIGN.md「PC のキー操作」）。確認と明細で同じものを使う。実行するかどうか（端・処理中・ダイアログ）は呼ぶ側が決める。
// typing は文字・日付の入力や select にいるとき、row は一覧の行にいるとき。大文字（CapsLock）でも同じに扱い、長押しと IME の変換中は何もしない。
export type KeyAction = 'submit' | 'close' | 'edit' | 1 | -1;
export function keyAction(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat' | 'isComposing'>, typing: boolean, row: boolean): KeyAction | undefined {
  if (e.repeat || e.isComposing || e.shiftKey || e.altKey) return;
  if (e.ctrlKey || e.metaKey) return e.key === 'Enter' ? 'submit' : undefined;
  if (e.key === 'Escape') return 'close';
  if (e.key === 'Enter' && row) return 'edit';
  const key = e.key.toLowerCase();
  if (!typing && (key === 'j' || key === 'k')) return key === 'j' ? 1 : -1;
}

export const isTyping = (el: HTMLElement | null): boolean => !!el && (el.isContentEditable === true || !!el.matches?.('textarea,select,input:not([type=radio],[type=checkbox])'));
