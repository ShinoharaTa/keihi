// 撮影・取り込みの入力（docs/mvp-plan-v0.1.md T1-12）。純関数だけを置く（node:test で単体テストする）。
// - 種類（R1）は既定値を置かず、必ず選ばせる。scan はサイズのプリセットも必須（src/web/routes/ingest.ts と同じ）。
// - 撮影の受領日の既定は日本の今日。未来日は送らない。
// - HEIC は F14 の結果待ちなので未対応として送らない。
export type Kind = 'scan' | 'e_transaction';
export type Source = 'pwa' | 'share';

export type Fields = {
  kind: Kind | null;
  sizePreset: string | null;
  receivedOn: string; // YYYY-MM-DD
  noAi: boolean;
  force: boolean;
  source: Source;
};

export const KINDS: { value: Kind; label: string }[] = [
  { value: 'scan', label: '紙（撮影・スキャン）' },
  { value: 'e_transaction', label: '電子（PDF・データ）' },
];

// src/ingest/validate.ts の SIZE_PRESETS と同じキー。
export const SIZE_PRESETS: { value: string; label: string }[] = [
  { value: 'receipt58', label: 'レシート 58mm' },
  { value: 'receipt80', label: 'レシート 80mm' },
  { value: 'a5', label: 'A5' },
  { value: 'b5', label: 'B5' },
  { value: 'a4', label: 'A4' },
];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HEIC_TYPES = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);

const pad = (n: number) => String(n).padStart(2, '0');

// 端末のローカル時刻での今日（YYYY-MM-DD）。
export function todayLocal(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const todayJst = (d: Date): string => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10);

export function isHeic(name: string, type: string): boolean {
  return HEIC_TYPES.has(type.toLowerCase()) || /\.hei[cf]$/i.test(name);
}

export function emptyFields(today: string, source: Source): Fields {
  return { kind: null, sizePreset: null, receivedOn: today, noAi: false, force: false, source };
}

export function validDate(d: string): boolean {
  if (!DATE_RE.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

// 送信までに足りない最初の項目と、主ボタンに出す案内。揃っていれば null。
export type Missing = { field: 'kind' | 'size' | 'received-on'; text: string };
export function missingField(f: Fields, today: string): Missing | null {
  if (f.kind === null) return { field: 'kind', text: '種類を選んでください' };
  if (f.kind === 'scan' && (f.sizePreset === null || !SIZE_PRESETS.some((p) => p.value === f.sizePreset))) return { field: 'size', text: '書類の大きさを選んでください' };
  return validDate(f.receivedOn) && f.receivedOn <= today ? null : { field: 'received-on', text: '受領日を今日までの日付にしてください' };
}

// 送信ボタンを押せるか。
export const canSend = (f: Fields, today: string): boolean => missingField(f, today) === null;

// サーバーの reason を利用者向けの文に直す。本文の無い応答は http_<status>（queue/queue.ts）。
const REASONS: Record<string, string> = {
  network: '通信できません。オンラインに戻ると自動で再送します。',
  unauthenticated: '認証できません。Tailscale の接続を確認してください。',
  forbidden: 'このユーザーは許可されていません。サーバーの許可ユーザーの設定を確認してください。',
  invalid_origin: 'この送信元は許可されていません。サーバーの許可ホストの設定を確認してください。',
  too_large: 'ファイルが大きすぎます。小さいファイルを選んでください。',
  unsupported_media_type: '対応していない形式です。JPEG・PNG・PDF のどれかを選んでください。',
  kind_required: '種類を選んでください。',
  size_preset_required: '書類の大きさを選んでください。',
  invalid_received_on: '受領日が正しくありません。',
  received_on_in_future: '受領日が未来の日付です。今日までの日付を選んでください。',
  invalid_image: '画像を読み込めませんでした。別のファイルを選ぶか、撮り直してください。',
  resolution_too_low: '解像度が足りません。近づいて撮り直すか、「画質要件を満たさなくても送信する」を選んで紙の原本を保管してください。',
  grayscale_or_low_bit_depth: 'カラーの画像ではありません。カラーで撮り直すか、「画質要件を満たさなくても送信する」を選んで紙の原本を保管してください。',
  scan_requires_image: '紙の書類は画像で送ってください。PDF で送るときは「画質要件を満たさなくても送信する」を選び、紙の原本を保管してください。',
  file_required: 'ファイルがありません。選び直してください。',
};

export function reasonText(reason: string | null): string {
  if (reason === null) return '';
  const known = REASONS[reason];
  if (known) return known;
  const status = /^http_(\d+)$/.exec(reason)?.[1];
  if (status && Number(status) >= 500) return 'サーバーが応答できません。時間をおいて再送してください。';
  if (status === '429' || status === '408') return 'サーバーが混み合っています。時間をおいて再送してください。';
  return 'サーバーが受け付けませんでした。入力とファイルを確かめて、もう一度送ってください。';
}
