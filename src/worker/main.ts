// worker のエントリ（docs/mvp-plan-v0.1.md T1-8、§4.4 keihi-worker.service）。
// 実行可能なジョブが無くなったら（[worker] linger_ms の猶予の後）終了する（ワンショット）。常駐しない。ポートを開かない。
// 再試行のバックオフや取りこぼしは keihi-worker.timer（2 分ごと）が拾う。
// - Provider は config.toml の [provider] kind（既定 freee）と [freee] target（既定 poc）から、最初に要るジョブで 1 回だけ作る
//   （設定が無くても Provider を使わないジョブは動く）。freee の予算の日の区切りは [freee] day_boundary。
// - Gemini（[gemini]）も同じく、最初に要るジョブで 1 回だけ作る（no_ai の抽出では作らない）。
// - Gmail（fetch_mail）はアカウントごとに、最初に要るジョブで 1 回だけ作る（secrets.env の GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET）。
//
//   node src/worker/main.ts [--db /path/to.db]
import { parseArgs } from 'node:util';
import { createGeminiFromConfig, type Gemini } from '../ai/gemini/client.ts';
import { matchWindowsOf } from '../bank/match.ts';
import { loadConfig, requireFreee, requireGmail, type Config } from '../config.ts';
import { openDb, type Db } from '../db/index.ts';
import { runUntilEmpty, type Handlers, type RunOptions } from '../jobs/worker.ts';
import { addSecrets, log, setService } from '../log.ts';
import { createGmailTokenProvider, gmailTokenPaths, type GmailToken } from '../mail/gmail/auth.ts';
import { createGmailClient, type GmailClient } from '../mail/gmail/client.ts';
import { createFakeProvider } from '../providers/fake/index.ts';
import { freeeAuthUrls, refreshIfExpiringSoon, TokenStore } from '../providers/freee/auth.ts';
import { budgetedFetch, createBudget, resetHourJstFor } from '../providers/freee/budget.ts';
import { createFreeeProvider, freeeTokenPaths, type FreeeProvider } from '../providers/freee/provider.ts';
import { createDailyHandler } from './handlers/daily.ts';
import { createFetchMailHandler } from './handlers/fetchMail.ts';
import { createExtractHandler } from './handlers/extract.ts';
import { createReconcileHandler } from './handlers/reconcile.ts';
import { createSendDealHandler } from './handlers/send.ts';
import { createSyncBankHandler } from './handlers/syncBank.ts';
import { createUpdateReceiptMetaHandler } from './handlers/updateReceiptMeta.ts';
import { createUploadReceiptHandler } from './handlers/uploadReceipt.ts';

export type WorkerRuntime = {
  cfg: Config;
  db: Db;
  provider(): FreeeProvider;
  gemini(): Gemini;
  // アカウントごとの Gmail のクライアント（最初に要るジョブで 1 回だけ作る）。
  gmail(accountId: string): GmailClient;
};

// アカウントの Gmail のクライアント。トークンは <data_dir>/gmail-token-<id>.json（client_id / secret は全アカウントで 1 組）。
export function buildGmailClient(cfg: Config, accountId: string, opts: { fetch?: typeof fetch } = {}): GmailClient {
  const creds = requireGmail(cfg);
  const { tokenPath, lockPath } = gmailTokenPaths(cfg.dataDir, accountId);
  const tokens = createGmailTokenProvider({ store: new TokenStore<GmailToken>(tokenPath, lockPath), creds, fetch: opts.fetch, tokenUrl: cfg.mail.googleTokenUrl });
  return createGmailClient({ tokens, fetch: opts.fetch, apiBase: cfg.mail.gmailApiBaseUrl });
}

// 設定から Provider を組み立てる。fake は開発用（freee を呼ばない。状態はこのプロセスの中だけ）。
export function buildProvider(cfg: Config, db: Db, opts: { fetch?: typeof fetch } = {}): FreeeProvider {
  if (cfg.provider.kind === 'fake') return createFakeProvider();
  const f = requireFreee(cfg, cfg.freee.target);
  const { tokenPath, lockPath } = freeeTokenPaths(cfg.dataDir);
  return createFreeeProvider({
    db,
    companyId: f.companyId,
    creds: { clientId: f.clientId, clientSecret: f.clientSecret },
    tokenPath,
    lockPath,
    fetch: opts.fetch,
    baseUrl: cfg.freee.apiBaseUrl,
    tokenUrl: freeeAuthUrls(cfg.freee.authBaseUrl).tokenUrl,
    resetHourJst: resetHourJstFor(cfg.freee.dayBoundary),
  });
}

// daily のトークン更新（残り 30 日）。トークンエンドポイントの呼び出しは予算（auth）に通す。fake では null。
export function buildTokenRefresher(cfg: Config, db: Db, opts: { fetch?: typeof fetch } = {}) {
  if (cfg.provider.kind === 'fake') return null;
  return () => {
    const f = requireFreee(cfg, cfg.freee.target);
    const { tokenPath, lockPath } = freeeTokenPaths(cfg.dataDir);
    const budget = createBudget({ db, resetHourJst: resetHourJstFor(cfg.freee.dayBoundary) });
    const { tokenUrl } = freeeAuthUrls(cfg.freee.authBaseUrl);
    return refreshIfExpiringSoon({
      store: new TokenStore(tokenPath, lockPath),
      creds: { clientId: f.clientId, clientSecret: f.clientSecret },
      fetch: budgetedFetch(budget, 'auth', new URL(tokenUrl).pathname, opts.fetch ?? fetch),
      tokenUrl,
    });
  };
}

export function createRuntime(cfg: Config, db: Db, opts: { fetch?: typeof fetch } = {}): WorkerRuntime {
  let provider: FreeeProvider | null = null;
  let gemini: Gemini | null = null;
  const gmail = new Map<string, GmailClient>();
  return {
    cfg,
    db,
    provider: () => (provider ??= buildProvider(cfg, db, opts)),
    gemini: () => (gemini ??= createGeminiFromConfig(cfg, { fetch: opts.fetch })),
    gmail: (id) => {
      let c = gmail.get(id);
      if (!c) gmail.set(id, (c = buildGmailClient(cfg, id, opts)));
      return c;
    },
  };
}

let current: WorkerRuntime | null = null;

function runtime(): WorkerRuntime {
  if (!current) throw new Error('worker の実行環境が未設定（main() から動かす）');
  return current;
}

// HANDLERS はテストと他のハンドラの登録のために定数のまま置く。依存は main() が設定した実行環境から取る。
export const HANDLERS: Handlers = {
  upload_receipt: createUploadReceiptHandler(() => {
    const rt = runtime();
    return {
      provider: rt.provider(),
      objectsDir: rt.cfg.objectsDir,
      calendar: { yearEndHolidays: rt.cfg.calendar.yearEndHolidays },
      reauthWaitDays: rt.cfg.worker.reauthWaitDays,
    };
  }),
  extract: createExtractHandler(() => {
    const rt = runtime();
    return { gemini: rt.gemini, objectsDir: rt.cfg.objectsDir, matchWindows: matchWindowsOf(rt.cfg.bank) };
  }),
  update_receipt_meta: createUpdateReceiptMetaHandler(() => ({ provider: runtime().provider() })),
  send_deal: createSendDealHandler(() => ({ provider: runtime().provider() })),
  reconcile_deals: createReconcileHandler(() => {
    const rt = runtime();
    return { provider: rt.provider(), verifiedLookbackDays: rt.cfg.reconcile.verifiedLookbackDays, maxListPages: rt.cfg.reconcile.maxListPages };
  }),
  sync_bank: createSyncBankHandler(() => {
    const rt = runtime();
    return {
      provider: rt.provider(),
      providerKind: rt.cfg.provider.kind,
      backfillFrom: rt.cfg.bank.backfillFrom,
      transferWindowDays: rt.cfg.bank.transferWindowDays,
      matchWindows: matchWindowsOf(rt.cfg.bank),
    };
  }),
  fetch_mail: createFetchMailHandler(() => {
    const rt = runtime();
    return { mail: rt.cfg.mail, config: rt.cfg, objectsDir: rt.cfg.objectsDir, client: rt.gmail, gemini: rt.gemini };
  }),
  daily: createDailyHandler(() => {
    const rt = runtime();
    return {
      provider: rt.provider,
      providerKind: rt.cfg.provider.kind,
      matchWindows: matchWindowsOf(rt.cfg.bank),
      mailAccounts: rt.cfg.mail.enabled ? rt.cfg.mail.accounts.map((a) => a.id) : null,
      refreshToken: buildTokenRefresher(rt.cfg, rt.db),
      // 月 1 回の証憑の照合は予算の用途 sync で数える（既定の user ではない）。
      remoteVerify: {
        provider: () => {
          const p = rt.provider();
          return { downloadReceipt: (id: number) => p.downloadReceipt(id, { purpose: 'sync' }) };
        },
        objectsDir: rt.cfg.objectsDir,
        mode: rt.cfg.backup.remoteVerifyMode,
      },
    };
  }),
};

// 実行環境を設定して HANDLERS を動かす（テストからも使う）。
export async function runWith(rt: WorkerRuntime, opts: RunOptions = {}) {
  current = rt;
  try {
    return await runUntilEmpty(rt.db, HANDLERS, opts);
  } finally {
    current = null;
  }
}

// SIGTERM / SIGINT を受けたら、実行中のジョブを終えてから止まる（runUntilEmpty の shouldStop）。
// linger の待ちは信号で切り上げる（web の stop() は待ちきれなければ SIGKILL を送るので、待ちで時間を使わない）。
export type StopSignal = { shouldStop(): boolean; sleep(ms: number): Promise<void>; dispose(): void };

export function createStopSignal(proc: Pick<NodeJS.Process, 'on' | 'off'> = process): StopSignal {
  let stopped = false;
  const wakers = new Set<() => void>();
  const onSignal = () => {
    stopped = true;
    for (const w of wakers) w();
    wakers.clear();
  };
  proc.on('SIGTERM', onSignal);
  proc.on('SIGINT', onSignal);
  return {
    shouldStop: () => stopped,
    sleep: (ms) =>
      new Promise<void>((resolve) => {
        if (stopped) return resolve();
        const wake = () => {
          clearTimeout(t);
          wakers.delete(wake);
          resolve();
        };
        const t = setTimeout(wake, ms);
        wakers.add(wake);
      }),
    dispose: () => {
      proc.off('SIGTERM', onSignal);
      proc.off('SIGINT', onSignal);
    },
  };
}

export async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { db: { type: 'string' } } });
  const cfg = loadConfig();
  addSecrets(Object.values(cfg.secrets));
  const db = openDb(values.db ?? cfg.dbPath);
  const stop = createStopSignal();
  try {
    const s = await runWith(createRuntime(cfg, db), { log: (s) => log.info(s), lingerMs: cfg.worker.lingerMs, shouldStop: stop.shouldStop, sleep: stop.sleep });
    log.info(`worker: done=${s.done} failed=${s.failed}`);
    return 0;
  } finally {
    stop.dispose();
    db.close();
  }
}

if (import.meta.main) {
  setService('keihi-worker');
  process.exitCode = await main(process.argv.slice(2));
}
