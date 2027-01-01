// documents.status の日本語の表示。値はサーバーの src/review/confirm.ts（STATUS_OF）・src/deals/stateMachine.ts（DOCUMENT_STATUS）・src/worker/handlers/extract.ts。
const STATUS_LABELS: Record<string, string> = {
  received: '受付済み',
  needs_review: '確認待ち',
  needs_attention: '要対応',
  approved: '確定済み',
  sent: 'freee 送信済み',
  verified: 'freee 照合済み',
  personal: '私用',
  duplicate: '重複',
  rejected: '却下',
};

// 知らない値（新しいサーバー）でも内部の英語は出さない。
export const statusLabel = (s: string): string => (Object.hasOwn(STATUS_LABELS, s) ? STATUS_LABELS[s]! : '状態不明');
