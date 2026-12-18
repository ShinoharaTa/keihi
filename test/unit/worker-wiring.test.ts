// worker の配線（docs/mvp-plan.md T1-11・T1-15）。設定から Provider を組み立てて HANDLERS に渡す。一時ディレクトリだけを使う。
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ConfigError, loadConfig } from '../../src/config.ts';
import { openDb } from '../../src/db/index.ts';
import { ulid } from '../../src/db/ids.ts';
import { migrate } from '../../src/db/migrate.ts';
import { enqueue, getJob } from '../../src/jobs/queue.ts';
import { putObject } from '../../src/storage/objects.ts';
import { buildGmailClient, buildProvider, buildTokenRefresher, createRuntime, runWith } from '../../src/worker/main.ts';

const T0 = new Date('2026-10-16T03:00:00.000Z');
let root: string;
let n = 0;
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'keihi-wiring-'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

async function cfgWith(toml: string, env = '') {
  const d = path.join(root, String(n++));
  await mkdir(d);
  await writeFile(path.join(d, 'config.toml'), toml);
  await writeFile(path.join(d, 'secrets.env'), env);
  await chmod(path.join(d, 'secrets.env'), 0o600);
  return loadConfig({ configDir: d, dataDir: path.join(d, 'data') });
}

describe('buildProvider', () => {
  test('kind = "fake" は fake（freee の設定は要らない）', async () => {
    const cfg = await cfgWith('[provider]\nkind = "fake"\n');
    const db = openDb(':memory:');
    migrate(db);
    const p = buildProvider(cfg, db);
    assert.ok('calls' in p); // fake だけが呼び出し記録を持つ
    db.close();
  });

  test('kind = "freee" は target の事業所 ID とシークレットが無ければ ConfigError', async () => {
    const db = openDb(':memory:');
    migrate(db);
    const noSecrets = await cfgWith('[freee]\npoc_company_id = 1\n');
    assert.throws(() => buildProvider(noSecrets, db), ConfigError);
    const cfg = await cfgWith('[freee]\npoc_company_id = 1\ntarget = "prod"\n', 'FREEE_CLIENT_ID=a\nFREEE_CLIENT_SECRET=b\n');
    assert.throws(() => buildProvider(cfg, db), /prod_company_id/);
    const ok = await cfgWith('[freee]\npoc_company_id = 1\n', 'FREEE_CLIENT_ID=a\nFREEE_CLIENT_SECRET=b\n');
    assert.ok(!('calls' in buildProvider(ok, db)));
    db.close();
  });
});

test('接続先の URL の設定（[freee] api_base_url / auth_base_url、[gemini] base_url、[mail] gmail_api_base_url / google_token_url）が呼び出しに届く', async () => {
  const cfg = await cfgWith(
    [
      '[freee]', 'poc_company_id = 1', 'api_base_url = "http://127.0.0.1:9/freee-api"', 'auth_base_url = "http://127.0.0.1:9/freee-auth"',
      '[gemini]', 'paid_tier_confirmed = true', 'base_url = "http://127.0.0.1:9/gemini"',
      '[mail]', 'gmail_api_base_url = "http://127.0.0.1:9/gmail"', 'google_token_url = "http://127.0.0.1:9/google-token"',
    ].join('\n'),
    'FREEE_CLIENT_ID=a\nFREEE_CLIENT_SECRET=b\nGEMINI_API_KEY=k\nGMAIL_CLIENT_ID=c\nGMAIL_CLIENT_SECRET=d\n',
  );
  await mkdir(cfg.dataDir);
  // どちらのトークンも期限切れ（作った時刻が 0）にして、トークンエンドポイントを呼ばせる。
  const old = { access_token: 'old', refresh_token: 'r', token_type: 'bearer', expires_in: 1, created_at: 0, scope: '' };
  for (const f of ['freee-token.json', 'gmail-token-main.json']) {
    await writeFile(path.join(cfg.dataDir, f), JSON.stringify({ ...old, company_id: 1 }), { mode: 0o600 });
  }
  const urls: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith('/freee-auth/token') || url.endsWith('/google-token')) {
      return Response.json({ access_token: 'new', refresh_token: 'r2', token_type: 'bearer', expires_in: 3600, company_id: 1 });
    }
    if (url.endsWith('/gmail/profile')) return Response.json({ emailAddress: 'you@example.com' });
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
  const db = openDb(':memory:');
  migrate(db);
  await buildTokenRefresher(cfg, db, { fetch: fakeFetch })!();
  assert.equal((await buildGmailClient(cfg, 'main', { fetch: fakeFetch }).getProfile()).emailAddress, 'you@example.com');
  const gemini = createRuntime(cfg, db, { fetch: fakeFetch }).gemini();
  await gemini.client
    .generate({ model: 'm', systemInstruction: '', prompt: 'x', responseJsonSchema: {}, thinkingLevel: 'low', mediaResolution: 'medium', maxOutputTokens: 1 })
    .catch(() => {});
  assert.deepEqual(urls, [
    'http://127.0.0.1:9/freee-auth/token',
    'http://127.0.0.1:9/google-token',
    'http://127.0.0.1:9/gmail/profile',
    'http://127.0.0.1:9/gemini/models/m:generateContent',
  ]);
  db.close();
});

test('runWith: upload_receipt に設定の Provider（fake）が渡る', async () => {
  const cfg = await cfgWith('[provider]\nkind = "fake"\n');
  const db = openDb(':memory:');
  migrate(db);
  const bytes = Buffer.from('%PDF-1.4 test');
  const stored = await putObject(cfg.objectsDir, bytes);
  const id = ulid(T0.getTime());
  db.prepare(
    `INSERT INTO documents (id, sha256, bytes, mime, source, kind, received_at, received_on, received_on_source, deadline_on, deadline_mode, storage_key, created_at)
     VALUES (?, ?, ?, 'application/pdf', 'pwa', 'e_transaction', ?, '2026-10-16', 'server', '2026-10-26', 'early', ?, ?)`,
  ).run(id, stored.sha256, bytes.length, T0.toISOString(), stored.key, T0.toISOString());
  const job = enqueue(db, 'upload_receipt', id, { now: T0 });
  const rt = createRuntime(cfg, db);
  assert.deepEqual(await runWith(rt, { now: () => T0 }), { done: 1, failed: 0 });
  assert.equal(getJob(db, job)!.state, 'done');
  assert.equal((db.prepare('SELECT state FROM provider_uploads').get() as { state: string }).state, 'uploaded');
  db.close();
});
