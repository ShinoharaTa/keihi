// 口座（モック Accounts。GET /api/accounts・GET /api/bank/status、src/web/routes/bank.ts）。上に最終同期と「今すぐ同期」（POST /api/bank/sync。created:false は 10 分以内に実行済み）。
// 口座ごとのカード: 名前・種別・同期の時刻・過去分の取り込み・エラー・最新残高。押すと設定（既定タグ・見通しに含める・AI に見せる範囲・有効、カードなら引落元と摘要の文字）を開き、
// PATCH /api/accounts/:id（変わった項目だけ）。引落元が未設定のカードは警告のカードにして、その場で引落元（銀行だけ）と摘要の文字を直せる。
// focus の口座は開いたときに設定を開く（ホームの「引落元を設定」から）。設定を変えたまま離れたら ui/stash.ts が預かり、戻ったら続きから直せる。
// CSV だけの口座（source=csv）のカードには「CSV を取り込む」（POST /api/accounts/:id/import、multipart の file）。結果の件数と壊れた行をカードの中に出し、
// 取り込んだら口座一覧を読み直す（ホームは戻ったときに読み直す）。409 は「取り込み済み」。
// 一番下の「CSV だけの口座を追加」で名前と種別（PayPay / 銀行 / その他 = wallet）を入れて POST /api/accounts。
import { useCallback, useEffect, useState } from 'preact/hooks';
import { getJson, patchJson, postForm, postJson } from '../api.ts';
import { Icon, type IconName } from '../ui/Icons.tsx';
import {
  ACCOUNT_KIND_LABELS,
  accountDraft,
  accountPatch,
  toggleBreakdown,
  cardUsage,
  CSV_ACCOUNT_KINDS,
  CSV_ERRORS_SHOWN,
  CSV_MAX_BYTES,
  ERROR_TEXT,
  csvRowError,
  failText,
  importSummary,
  linkCheckedNote,
  linkStatusLabel,
  linkStopped,
  md,
  needsSettlement,
  settlementChoices,
  shortTime,
  syncErrorText,
  syncText,
  TAG_LABELS,
  TAG_ORDER,
  TEXT_MAX,
  VISIBILITY_LABELS,
  VISIBILITY_ORDER,
  withStatus,
  yen,
  type Account,
  type AccountDraft,
  type AccountKind,
  type BankStatus,
  type CsvImportResult,
  type LoadState,
  type MonthlySummary,
} from './model.ts';
import { Choice } from '../ui/Choice.tsx';
import { ScreenHead } from '../ui/Head.tsx';
import { clearStash, peekOpen, peekStash, useStash } from '../ui/stash.ts';

type Row = Account & { status: BankStatus | null };
const KIND_ICON: Record<string, IconName> = { bank: 'bank', card: 'card', wallet: 'wallet', paypay: 'wallet', cash: 'cash' };
const TAG_SEG_LABELS = { ...TAG_LABELS, unset: '決めない' };

// CSV の取り込みの状態（口座ごと）。
export type CsvOutcome = { busy: boolean; result?: CsvImportResult; fail?: string };

function CsvImport({ a, idp, outcome, disabled, onImport }: { a: Account; idp: string; outcome?: CsvOutcome; disabled: boolean; onImport: (f: File) => void }) {
  const paypay = a.kind === 'paypay';
  const r = outcome?.result;
  return (
    <div class="acct-body">
      <label class={disabled || outcome?.busy ? 'btn csv-pick off' : 'btn csv-pick'} for={`${idp}-csv`}>
        <Icon name="upload" size={18} />
        {outcome?.busy ? '取り込み中…' : paypay ? 'PayPay の CSV を取り込む' : 'CSV を取り込む'}
        <input
          id={`${idp}-csv`}
          type="file"
          accept=".csv,text/csv"
          disabled={disabled || outcome?.busy}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (f) onImport(f);
          }}
        />
      </label>
      <p class="sub">{paypay ? 'PayPay アプリ → 取引履歴 → CSV で書き出したファイル。' : ''}重なる期間は自動で重複を除きます。</p>
      {outcome?.fail && (
        <p class="msg" role="status">
          {outcome.fail}
        </p>
      )}
      {r && (
        <div class="msg col" role="status">
          <b>取り込みました。</b>
          <span>{importSummary(r)}</span>
          {r.errors.length > 0 && (
            <ul class="csv-errs">
              {r.errors.slice(0, CSV_ERRORS_SHOWN).map((e) => (
                <li key={e.line}>{csvRowError(e)}</li>
              ))}
              {r.errors.length > CSV_ERRORS_SHOWN && <li>ほか {r.errors.length - CSV_ERRORS_SHOWN}件</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export type NewCsvAccount = { name: string; kind: AccountKind };

export function CsvAccountForm({
  draft,
  busy,
  onChange,
  onSave,
  onClose,
  dirty,
  onReset,
}: {
  draft: NewCsvAccount;
  busy: boolean;
  onChange: (d: NewCsvAccount) => void;
  onSave: () => void;
  // 変えていれば預かって閉じる
  onClose: () => void;
  dirty?: boolean;
  onReset?: () => void;
}) {
  return (
    <section class="panel" aria-labelledby="m-newacct-h">
      <h2 id="m-newacct-h">
        CSV だけの口座を追加
      </h2>
      <label class="field-wrap" for="m-newacct-name">
        <span class="label">名前</span>
        <input id="m-newacct-name" class="field" maxLength={TEXT_MAX} placeholder="例: PayPay 残高" value={draft.name} onInput={(e) => onChange({ ...draft, name: e.currentTarget.value })} />
      </label>
      <fieldset class="group">
        <legend>種別</legend>
        <Choice label="種別" cols={3} options={CSV_ACCOUNT_KINDS.map((k) => ({ value: k.kind, label: k.label }))} value={draft.kind} onChange={(kind) => onChange({ ...draft, kind })} />
      </fieldset>
      <div class="row-btns">
        <button type="button" class="btn btn-primary" disabled={busy || !draft.name.trim()} onClick={onSave}>
          追加
        </button>
        <button type="button" class="btn" onClick={onClose}>
          閉じる
        </button>
      </div>
      <button type="button" class="btn" disabled={busy || !dirty} onClick={onReset}>
        変更を戻す
      </button>
    </section>
  );
}

export function Switch({ label, sub, checked, disabled, onChange }: { label: string; disabled?: boolean; sub?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="switch">
      <span>
        <b class="small">{label}</b>
        {sub && <span class="sub">{sub}</span>}
      </span>
      <input type="checkbox" role="switch" disabled={disabled} checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span class="knob" aria-hidden="true" />
    </label>
  );
}

function SettlementFields({ draft, accounts, idp, onChange }: { draft: AccountDraft; accounts: Account[]; idp: string; onChange: (d: AccountDraft) => void }) {
  return (
    <>
      <label class="field-wrap" for={`${idp}-from`}>
        <span class="label">引落元の口座</span>
        <select id={`${idp}-from`} class="field" value={draft.card_settlement_account_id} onChange={(e) => onChange({ ...draft, card_settlement_account_id: e.currentTarget.value })}>
          <option value="">選んでください</option>
          {settlementChoices(accounts).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <label class="field-wrap" for={`${idp}-pat`}>
        <span class="label">銀行明細の摘要に出る文字</span>
        <input
          id={`${idp}-pat`}
          class="field"
          maxLength={TEXT_MAX}
          placeholder="例: ミツイスミトモ"
          value={draft.card_settlement_pattern}
          onInput={(e) => onChange({ ...draft, card_settlement_pattern: e.currentTarget.value })}
        />
        <span class="sub">銀行明細の摘要に含まれる文字を入れてください（伸ばし棒「ー」は不要です）。</span>
      </label>
    </>
  );
}

export function AccountCard({
  a,
  today,
  accounts,
  usage,
  edit,
  open,
  busy,
  csv,
  onOpen,
  onDraft,
  onSave,
  onReset,
  onImport,
}: {
  a: Row;
  today: string;
  accounts: Account[];
  // カードの今月の利用（月次集計を読めたときだけ）。
  usage?: number;
  // 書きかけの設定（この口座のときだけ）と、設定を開いているか。
  edit: AccountDraft | null;
  open: boolean;
  busy: boolean;
  csv?: CsvOutcome;
  onOpen: (open: boolean) => void;
  onDraft: (d: AccountDraft) => void;
  onSave: () => void;
  onReset?: () => void;
  onImport: (f: File) => void;
}) {
  const s = a.status;
  const fix = needsSettlement(a);
  const idp = `m-a-${a.id}`;
  const draft = edit ?? accountDraft(a);
  const dirty = Object.keys(accountPatch(a, draft)).length > 0;
  // freee 側の自動連携の状態（CSV の口座には無い）。/api/bank/status が無ければ口座の sync_status から。
  const remote = a.source === 'csv' ? null : (s?.remote_sync_status ?? a.sync_status?.remote_sync_status ?? null);
  const remoteAt = s?.remote_last_synced_at ?? a.sync_status?.remote_last_synced_at ?? null;
  const link = linkStatusLabel(remote);
  // 状態を確かめたのが 36 時間（LINK_STALE_MS）より前なら、確かめた日を状態のすぐ後ろに添える（停止の警告は古くても出す）。
  const checked = linkCheckedNote(s?.remote_checked_at ?? a.sync_status?.remote_checked_at ?? null, new Date());
  const stopped = linkStopped(remote);
  const subs = [
    ACCOUNT_KIND_LABELS[a.kind] ?? a.kind,
    a.source === 'csv' ? (s?.last_csv_at ? `CSV・最後の取り込み ${md(s.last_csv_at.slice(0, 10))}` : 'CSV・まだ取り込んでいません') : `同期 ${shortTime(s?.last_ok_at ?? null, today)}`,
    link ? `freee 連携 ${link}${checked ?? ''}${remoteAt ? `・最終取得 ${shortTime(remoteAt, today)}` : ''}` : null,
    s?.backfill_done_until ? `過去分 ${s.backfill_done_until.slice(0, 7)}まで済み` : null,
    a.active ? null : '無効',
  ].filter(Boolean);
  return (
    <article class="acct" aria-labelledby={`${idp}-name`}>
      <button type="button" class="acct-head" aria-expanded={open} onClick={() => onOpen(!open)}>
        <span class="acct-icon">
          <Icon name={KIND_ICON[a.kind] ?? 'bank'} />
        </span>
        <span class="menu-text">
          <b id={`${idp}-name`}>{a.name}</b>
          <span class="sub">{subs.join('・')}</span>
          {s?.last_error && (
            <span class="sub warn-text">
              {syncErrorText(s.last_error)}（{shortTime(s.last_sync_at, today)}）
            </span>
          )}
          {stopped && <span class="sub warn-text">freee の口座連携が止まっています（{link}）。freee の「口座」画面で確認してください。</span>}
        </span>
        <span class="acct-bal">
          {a.kind === 'card' && usage !== undefined ? (
            <>
              {usage > 0 ? yen(-usage) : '0'}
              <br />
              <span class="sub">今月の利用</span>
            </>
          ) : a.latest_balance ? (
            yen(a.latest_balance.balance)
          ) : (
            '—'
          )}
          {!(a.kind === 'card' && usage !== undefined) && a.latest_balance && (
            <>
              <br />
              <span class="sub">{md(a.latest_balance.as_of_date)} 時点</span>
            </>
          )}
        </span>
      </button>
      {a.source === 'csv' && <CsvImport a={a} idp={idp} outcome={csv} disabled={busy} onImport={onImport} />}
      {fix && !open && (
        <div class="acct-fix">
          <p class="small">
            <b class="warn-text">引落の設定が済んでいません。</b>引落元の口座と摘要の文字の両方が要ります。無いあいだは、カードの利用と銀行の引落が両方とも支出に入ります。
          </p>
          <SettlementFields draft={draft} accounts={accounts} idp={`${idp}-fix`} onChange={(d) => onDraft(d)} />
          <button type="button" class="btn btn-primary btn-big" disabled={busy || !draft.card_settlement_account_id || !draft.card_settlement_pattern.trim()} onClick={onSave}>
            保存して二重計上を直す
          </button>
        </div>
      )}
      {open && (
        <div class="acct-body">
          <fieldset class="group">
            <legend>既定のタグ</legend>
            <Choice label="既定のタグ" cols={3} options={TAG_ORDER.map((t) => ({ value: t, label: TAG_SEG_LABELS[t] }))} value={draft.default_tag} onChange={(t) => onDraft({ ...draft, default_tag: t })} />
          </fieldset>
          {a.kind !== 'card' && (
            <Switch
              label="ほかの支払いの内訳として扱う"
              sub="二重に数えないよう、この口座の明細は収支から外します。"
              checked={draft.breakdown}
              onChange={(v) => onDraft(toggleBreakdown(a, draft, v))}
            />
          )}
          <Switch
            label="見通しに含める"
            sub={draft.breakdown ? '内訳の口座は見通しに含められません。' : '残高と予定にない支出の目安に入れる'}
            disabled={draft.breakdown}
            checked={draft.include_in_cashflow}
            onChange={(v) => onDraft({ ...draft, include_in_cashflow: v })}
          />
          <fieldset class="group">
            <legend>AI に見せる範囲</legend>
            <Choice label="AI に見せる範囲" cols={3} options={VISIBILITY_ORDER.map((v) => ({ value: v, label: VISIBILITY_LABELS[v] }))} value={draft.mcp_visibility} onChange={(v) => onDraft({ ...draft, mcp_visibility: v })} />
          </fieldset>
          <Switch label="有効" sub="切ると同期と集計から外れます" checked={draft.active} onChange={(v) => onDraft({ ...draft, active: v })} />
          {a.kind === 'card' && <SettlementFields draft={draft} accounts={accounts} idp={idp} onChange={onDraft} />}
          <div class="row-btns">
            <button type="button" class="btn btn-primary" disabled={busy || !dirty} onClick={onSave}>
              保存
            </button>
            <button type="button" class="btn" onClick={() => onOpen(false)}>
              閉じる
            </button>
          </div>
          <button type="button" class="btn" disabled={busy || !dirty} onClick={onReset}>
            変更を戻す
          </button>
        </div>
      )}
    </article>
  );
}

export type Edit = { id: string; draft: AccountDraft; open: boolean };

export function AccountsView({
  rows,
  today,
  accounts,
  usage = {},
  edit,
  busy,
  csv = {},
  onOpen,
  onDraft,
  onSave,
  onReset,
  onImport,
}: {
  rows: Row[];
  today: string;
  accounts: Account[];
  usage?: Record<string, number>;
  edit: Edit | null;
  busy: boolean;
  csv?: Record<string, CsvOutcome>;
  onOpen: (a: Account, open: boolean) => void;
  onDraft: (a: Account, d: AccountDraft) => void;
  onSave: (a: Account, d: AccountDraft) => void;
  onReset?: (a: Account) => void;
  onImport: (a: Account, f: File) => void;
}) {
  // 引落元が未設定のカードを先に。
  const sorted = [...rows].sort((x, y) => Number(needsSettlement(y)) - Number(needsSettlement(x)));
  return (
    <>
      {sorted.map((a) => {
        const mine = edit?.id === a.id ? edit : null;
        return (
          <AccountCard
            key={a.id}
            a={a}
            today={today}
            accounts={accounts}
            usage={usage[a.id]}
            edit={mine?.draft ?? null}
            open={mine?.open ?? false}
            busy={busy}
            csv={csv[a.id]}
            onOpen={(o) => onOpen(a, o)}
            onDraft={(d) => onDraft(a, d)}
            onSave={() => onSave(a, mine?.draft ?? accountDraft(a))}
            onReset={() => onReset?.(a)}
            onImport={(f) => onImport(a, f)}
          />
        );
      })}
    </>
  );
}

// 口座が 1 つも無いときの文。読めなかったときは「まだありません」と言い切らない。
export function accountsText(s: LoadState): string {
  if (s === 'loading') return '読み込み中…';
  if (s === 'error') return '口座を読み込めませんでした。時間をおいて開き直してください。';
  return '口座はまだありません。上の「今すぐ同期」か、下の「CSV だけの口座を追加」から取り込んでください。';
}

const EDIT = 'accounts:edit:'; // + 口座の id
const NEW = 'accounts:new';
const NEW_CSV: NewCsvAccount = { name: '', kind: 'paypay' };

export function Accounts({
  today,
  accounts,
  accountsState,
  focus,
  onChanged,
  onReturn,
  onBack,
}: {
  today: string;
  accounts: Account[];
  accountsState: LoadState;
  focus?: string;
  onChanged: () => Promise<void>;
  // 離れた後の「編集に戻る」
  onReturn: () => void;
  onBack: () => void;
}) {
  const [status, setStatus] = useState<BankStatus[]>([]);
  const [edit, setEdit] = useState<Edit | null>(() => peekOpen<Edit>(EDIT));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [summary, setSummary] = useState<MonthlySummary | null>(null);
  const [csv, setCsv] = useState<Record<string, CsvOutcome>>({});
  const [adding, setAdding] = useState<NewCsvAccount | null>(() => peekOpen<NewCsvAccount>(NEW));

  // 口座を読み終えるまでは比べられないので、預かっていた入力を変更ありとして持ち続ける。
  const editing = edit && accounts.find((x) => x.id === edit.id);
  const editDirty = edit !== null && (!editing || Object.keys(accountPatch(editing, edit.draft)).length > 0);
  const shelveEdit = useStash(edit && EDIT + edit.id, editDirty ? edit : null, onReturn);
  const addDirty = adding !== null && (adding.name !== NEW_CSV.name || adding.kind !== NEW_CSV.kind);
  const shelveNew = useStash(adding && NEW, addDirty ? adding : null, onReturn);
  // 編集中の口座を替える・閉じる（null）。変えていれば預かる。
  const switchEdit = (next: Edit | null) => {
    shelveEdit(switchEdit);
    setEdit(next);
  };

  // focus の口座（ホームの「引落元を設定」）: 引落元が未設定のカードは警告のカードのまま、それ以外は設定を開く。
  useEffect(() => {
    const a = accounts.find((x) => x.id === focus);
    if (a && !needsSettlement(a)) setEdit((e) => e ?? { ...(peekStash<Edit>(EDIT + a.id) ?? { id: a.id, draft: accountDraft(a) }), open: true });
    if (focus) requestAnimationFrame(() => document.getElementById(`m-a-${focus}-name`)?.scrollIntoView({ block: 'center' }));
  }, [focus, accounts.length]);

  const loadStatus = useCallback(async () => {
    const r = await getJson<{ accounts: BankStatus[] }>('/api/bank/status');
    if (r.ok) setStatus(r.data.accounts);
    else setMsg(failText(r.status, r.body));
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // カードの「今月の利用」（今月の月次集計の口座別の支出）。読めなければ出さない。
  useEffect(() => {
    void getJson<MonthlySummary>(`/api/summary/monthly?month=${today.slice(0, 7)}`).then((r) => {
      if (r.ok) setSummary(r.data);
    });
  }, [today]);

  const sync = async () => {
    setBusy(true);
    const r = await postJson('/api/bank/sync', {});
    setBusy(false);
    setMsg(r.status === 200 ? syncText((r.body as { created?: boolean } | null)?.created === true) : failText(r.status, r.body));
  };

  const save = async (a: Account, d: AccountDraft) => {
    const body = accountPatch(a, d);
    if (Object.keys(body).length === 0) return;
    setBusy(true);
    const r = await patchJson(`/api/accounts/${encodeURIComponent(a.id)}`, body);
    setBusy(false);
    if (r.status !== 200) {
      setMsg(failText(r.status, r.body));
      return;
    }
    clearStash(EDIT + a.id);
    setMsg(`「${a.name}」を保存しました。`);
    setEdit((e) => (e?.id === a.id ? null : e));
    await Promise.all([onChanged(), loadStatus()]);
  };

  const importCsv = async (a: Account, f: File) => {
    if (f.size > CSV_MAX_BYTES) {
      setCsv((m) => ({ ...m, [a.id]: { busy: false, fail: ERROR_TEXT.too_large! } }));
      return;
    }
    setCsv((m) => ({ ...m, [a.id]: { busy: true } }));
    const fd = new FormData();
    fd.append('file', f, f.name);
    const r = await postForm(`/api/accounts/${encodeURIComponent(a.id)}/import`, fd);
    if (r.status === 201) {
      setCsv((m) => ({ ...m, [a.id]: { busy: false, result: r.body as CsvImportResult } }));
      await Promise.all([onChanged(), loadStatus()]);
      return;
    }
    const fail = r.status === 409 ? '同じファイルは取り込み済みです。' : failText(r.status, r.body);
    setCsv((m) => ({ ...m, [a.id]: { busy: false, fail } }));
  };

  const addAccount = async (d: NewCsvAccount) => {
    setBusy(true);
    const r = await postJson('/api/accounts', { name: d.name.trim(), kind: d.kind });
    setBusy(false);
    if (r.status !== 201) {
      setMsg(failText(r.status, r.body));
      return;
    }
    clearStash(NEW);
    setMsg(`「${d.name.trim()}」を追加しました。`);
    setAdding(null);
    await Promise.all([onChanged(), loadStatus()]);
  };

  const lastOk = status.map((s) => s.last_ok_at).filter((x): x is string => !!x).sort().pop() ?? null;
  return (
    <>
      <ScreenHead title="口座" onBack={onBack} />
      <div class="screen">
        <section class="panel" aria-label="同期">
          <div class="row">
            <b>最終同期 {shortTime(lastOk, today)}</b>
          <button type="button" class="btn btn-accent" disabled={busy} onClick={() => void sync()}>
            <Icon name="sync" size={18} />
            今すぐ同期
          </button>
          </div>
          <p class="sub">毎朝自動で同期します（手動の同期は10分間隔）。</p>
        </section>
        {msg && (
          <p class="msg" role="status">
            {msg}
          </p>
        )}
        {accounts.length === 0 && (
          <p class="empty">{accountsText(accountsState)}</p>
        )}
        <AccountsView
          rows={withStatus(accounts, status)}
          today={today}
          accounts={accounts}
          usage={cardUsage(accounts, summary)}
          edit={edit}
          busy={busy}
          csv={csv}
          onOpen={(a, open) => {
            if (!open) switchEdit(null);
            else if (edit?.id === a.id) setEdit({ ...edit, open });
            else switchEdit({ ...(peekStash<Edit>(EDIT + a.id) ?? { id: a.id, draft: accountDraft(a) }), open });
          }}
          onDraft={(a, d) => (edit?.id === a.id ? setEdit({ ...edit, draft: d }) : switchEdit({ id: a.id, draft: d, open: false }))}
          onSave={(a, d) => void save(a, d)}
          onReset={(a) => {
            clearStash(EDIT + a.id);
            setEdit({ id: a.id, draft: accountDraft(a), open: true });
          }}
          onImport={(a, f) => void importCsv(a, f)}
        />
        {adding ? (
          <CsvAccountForm
            draft={adding}
            busy={busy}
            onChange={setAdding}
            onSave={() => void addAccount(adding)}
            onClose={() => {
              shelveNew(setAdding);
              setAdding(null);
            }}
            dirty={addDirty}
            onReset={() => {
              clearStash(NEW);
              setAdding(NEW_CSV);
            }}
          />
        ) : (
          <button type="button" class="link" onClick={() => setAdding(peekStash<NewCsvAccount>(NEW) ?? NEW_CSV)}>
            CSV だけの口座を追加
          </button>
        )}
      </div>
    </>
  );
}
