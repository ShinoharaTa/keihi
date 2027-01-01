export function reviewKeyAction(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat' | 'isComposing'>, typing: boolean, row: boolean) {
  if (e.repeat || e.isComposing || e.shiftKey || e.altKey) return;
  if (e.ctrlKey || e.metaKey) return e.key === 'Enter' ? 'approve' : undefined;
  if (e.key === 'Escape') return 'close';
  if (e.key === 'Enter' && row) return 'edit';
  const key = e.key.toLowerCase();
  if (!typing && (key === 'j' || key === 'k')) return key === 'j' ? 1 : -1;
}
