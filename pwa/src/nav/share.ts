// 共有シートから戻ったとき（/?share=...。queue/share.ts の shareRedirect）の知らせ。画面は送信待ちへ移す。共有でなければ null。
export function shareNotice(search: string): string | null {
  const q = new URLSearchParams(search);
  const share = q.get('share');
  if (share === null) return null;
  if (share === 'no_sw') return '共有を受け取れませんでした。アプリを一度開いてから、もう一度共有してください。';
  if (share === 'error') return '共有されたファイルを保存できませんでした。もう一度共有してください。';
  const n = Number(share);
  const heic = Number(q.get('unsupported') ?? '0');
  const parts: string[] = [];
  if (n > 0) parts.push(`共有から${n}件を送信待ちに追加しました。種類を選んで送信してください。`);
  if (heic > 0) parts.push(`HEIC の${heic}件は未対応のため追加していません。`);
  if (parts.length === 0) parts.push('共有されたファイルがありませんでした。');
  return parts.join('');
}
