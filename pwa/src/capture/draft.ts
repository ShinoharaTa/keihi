// 撮影画面の下書き（選んだファイルと入力値）。タブを移ると Capture は外れるので、親（main.tsx の App）のメモリに置く。
// 消すのは、送信待ちに保存できたときと「クリア」を押したときだけ。端末には保存しない（再読み込みすると消える）。純関数だけを置く。
import { emptyFields, type Fields } from './form.ts';

// day は受領日の既定（その日の日付）を入れた日。saving は送信待ちに保存している間（タブを往復しても二重に送らない）。
export type Draft = { file: File | null; fields: Fields; day: string; saving: boolean };

export const emptyDraft = (today: string): Draft => ({ file: null, fields: emptyFields(today, 'pwa'), day: today, saving: false });

// 利用者が何か選んだか（「クリア」を出すか）。
export function isDirty(d: Draft): boolean {
  const init = emptyFields(d.day, 'pwa');
  return d.file !== null || (Object.keys(init) as (keyof Fields)[]).some((k) => d.fields[k] !== init[k]);
}

// 開いたまま日付が変わったとき、まだファイルを選んでおらず受領日も既定のままなら、受領日を今日に直す。
export function onDay(d: Draft, today: string): Draft {
  if (d.day === today || d.file !== null || d.fields.receivedOn !== d.day) return d;
  return { ...d, day: today, fields: { ...d.fields, receivedOn: today } };
}

// 保存できた下書きだけを消す。保存中に別のファイルを選び直していたら、そちらは残す。
export const afterSaved = (d: Draft, saved: File, today: string): Draft => (d.file === saved ? emptyDraft(today) : { ...d, saving: false });
