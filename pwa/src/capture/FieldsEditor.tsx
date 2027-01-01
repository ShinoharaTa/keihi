// 種類・サイズ・受領日・no_ai・force の入力。撮影画面と送信待ち（draft / rejected）の両方で使う。
import { Choice } from '../ui/Choice.tsx';
import { KINDS, SIZE_PRESETS, type Fields } from './form.ts';

// onChange には変えた項目だけを渡す（描いた時の古い値で、親が直した受領日などを上書きしないため）。
// disabled は保存中（入力を変えても、もう送る内容には入らない）。
// idp は欄の id の前置き（送信待ちは 1 画面に複数並ぶ）。
type Props = { rejection?: string | null; idp: string; fields: Fields; today: string; disabled?: boolean; onChange: (patch: Partial<Fields>) => void };

export function FieldsEditor({ rejection, idp, fields, today, disabled = false, onChange }: Props) {
  return (
    <div class="fields">
      <div class="label">種類（必須）</div>
      <Choice
        id={`${idp}-kind`}
        label="種類"
        cols={2}
        options={KINDS}
        value={fields.kind}
        disabled={disabled}
        onChange={(kind) => onChange({ kind, sizePreset: kind === 'scan' ? fields.sizePreset : null })}
      />
      {fields.kind === 'scan' && (
        <>
          <div class="label">書類の大きさ（必須）</div>
          <Choice
            id={`${idp}-size`}
            label="書類の大きさ"
            cols={3}
            options={SIZE_PRESETS}
            value={fields.sizePreset}
            disabled={disabled}
            onChange={(sizePreset) => onChange({ sizePreset })}
          />
        </>
      )}
      <label class="label" for={`${idp}-received-on`}>
        受領日（必須）
      </label>
      <input
        id={`${idp}-received-on`}
        class="date"
        type="date"
        max={today}
        disabled={disabled}
        value={fields.receivedOn}
        onInput={(e) => onChange({ receivedOn: (e.currentTarget as HTMLInputElement).value })}
      />
      <details open={fields.force || fields.noAi || ['resolution_too_low', 'grayscale_or_low_bit_depth', 'scan_requires_image'].includes(rejection ?? '')}>
        <summary>AI 読み取り・画質の設定</summary>
        <label class="toggle">
          <input type="checkbox" disabled={disabled} checked={fields.noAi} onChange={(e) => onChange({ noAi: (e.currentTarget as HTMLInputElement).checked })} />
          <span>AI に送らない（手で入力する）</span>
        </label>
        <label class="toggle">
          <input type="checkbox" disabled={disabled} checked={fields.force} onChange={(e) => onChange({ force: (e.currentTarget as HTMLInputElement).checked })} />
          <span>要件を満たさなくても送信する（紙の原本を保管する）</span>
        </label>
      </details>
    </div>
  );
}
