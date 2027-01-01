// 収入・支出と差額（月次・分析）。内訳を並べ、差額を二重線の合計で締める。
import { signed, signedYen } from './model.ts';

export function Totals({ income, expense, net }: { income: number; expense: number; net: number }) {
  return (
    <div>
      <dl class="dl">
        <dt>収入</dt>
        <dd class="income">{income ? signedYen('income', income) : 0}</dd>
        <dt>支出</dt>
        <dd>{expense ? signedYen('expense', expense) : 0}</dd>
      </dl>
      <div class="total">
        <span>差額</span>
        <b>{signed(net)}円</b>
      </div>
    </div>
  );
}
