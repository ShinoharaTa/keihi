# keihi をコンテナで動かす（Proxmox VE の OCI イメージ由来の CT）

keihi をコンテナイメージにして、Proxmox VE 9.x の CT（OCI イメージから作る LXC。unprivileged、linux/amd64）で動かすための手順書。
従来の構成（systemd --user + Tailscale。`docs/ops/systemd.md`・`docs/ops/serve.md`）は**そのまま使える**。
環境変数を何も足さなければ、動作は従来と同じ。Docker でもそのまま動く（§2）。

## 1. イメージ

| 項目 | 内容 |
|---|---|
| イメージ | `ghcr.io/shinoharata/keihi` |
| タグ | commit の SHA（`ghcr.io/shinoharata/keihi:<40 桁の SHA>`）と `latest`。本番は **SHA のタグ**を使う（何が動いているかが分かる） |
| プラットフォーム | `linux/amd64` だけ（マニフェストは 1 つ。attestation を付けない） |
| 作られるとき | `main` への push ごと（`.github/workflows/container.yml` の `publish`。`smoke` が通った後） |
| ベース | `node:24.20.0-bookworm-slim`。サーバー側はビルドしない（Node の型ストリップで `.ts` をそのまま実行）。ビルドするのは PWA だけ |
| プロセス | `node src/web/main.ts` が 1 つ（PID 1）。worker はこのプロセスが子プロセスで起動する |
| 待ち受け | `0.0.0.0:8795`（HTTP。ポートは `KEIHI_WEB_PORT`。TLS は前段で終える） |
| 永続化 | `/data` 1 か所（SQLite・原本の画像と PDF・OAuth のトークン） |
| レプリカ | **1 つだけ**（SQLite のファイルを 1 つのプロセスが持つ） |
| 外向きの通信 | freee API・Gemini API・Gmail API・Cloudflare Access の公開鍵（Access を使うとき） |
| 外からの通信 | ブラウザ（PWA）と iOS ショートカットの HTTP だけ。Webhook の受け口・WebSocket・SSE は無い |

**GHCR のパッケージは、最初の push で private になる。** Proxmox から取るには、パッケージの設定で公開範囲を **Public** にするか、
Proxmox 側で GHCR の認証を設定する。Proxmox の「Pull from OCI registry」が private registry の認証に対応しているかは**未確認**。
イメージには秘密を入れていない（`.dockerignore` で `.env`・DB などを除いている。リポジトリ自体も公開）。

手元でビルドするとき: `docker build -t keihi .`

## 2. 起動のしかた（root で起動し、非 root で動く）

Proxmox はイメージの Entrypoint・Cmd・Env・WorkingDir・StopSignal を使い、**User・Volumes・ExposedPorts・Healthcheck は使わない**（公開の資料から。実機では未確認）。
そのため CT のプロセスは root（CT の中の uid 0）で起動し、新しく付けた mount point の所有者も root になる、と考えて作ってある（公開の資料から。実機では未確認）。

イメージの Entrypoint は `/usr/local/bin/keihi-entrypoint`（`deploy/container/entrypoint.sh`）、Cmd は `node src/web/main.ts`、WorkingDir は `/app`。

- **root で起動したとき**: `KEIHI_DATA_DIR`（既定 `/data`）を作り、その下で所有者が `KEIHI_RUN_UID:KEIHI_RUN_GID`（既定 `1000:1000`）で
  ないものを**起動のたびに**すべて `chown` する（違うものだけ。下の別のマウントは越えず、シンボリックリンクは辿らない）。
  直せないもの（unprivileged の CT で nobody に見えるファイルなど）があれば、1 行のエラーで終了コード 1。
  `/data` 自体のモードを `0700` にし、`setpriv`（`--no-new-privs`）でその uid / gid に切り替えて実行する。`HOME` が未設定か `/root` なら `/tmp` にする。
- `KEIHI_DATA_DIR` は絶対パスで、`/`・`/app`（とその下）・`/usr`・`/etc`・`/var`・`/tmp` などのシステムの場所は拒否する（終了コード 1）。
- **root 以外で起動したとき**（`docker run --user` など）: 何も変えない。`/data` に書けなければ `keihi-entrypoint: /data に書けない（uid=…）` を 1 行出して終了コード 1。
- `KEIHI_RUN_UID`・`KEIHI_RUN_GID` が数字でない・`0` のときは、1 行のエラーで終了コード 1。
- どちらも `exec` で置き換えるので、プロセスは 1 つ（node が PID 1 で SIGTERM を受ける）。

Docker で手元で動かす（外部の API を呼ばない設定。ポートは 127.0.0.1 にだけ出す）:

```sh
docker run --rm --name keihi -p 127.0.0.1:18795:8795 -v keihi-data:/data \
  -e KEIHI_PROVIDER_KIND=fake -e KEIHI_WEB_AUTH=none \
  -e KEIHI_WEB_ALLOWED_USERS=you@example.com -e KEIHI_WEB_ALLOWED_HOSTS=127.0.0.1:18795 \
  keihi
curl -s http://127.0.0.1:18795/health/ready     # {"status":"ok"}
```

停止は `docker stop -t 30 keihi`（`docker stop` の既定の猶予は 10 秒しかない。§7）。

## 3. Proxmox での作り方

1. **イメージを取る**: ストレージ（CT Templates を置けるもの）の「CT Templates」→「Pull from OCI registry」で
   `ghcr.io/shinoharata/keihi:<SHA>` を取る（§1 の公開設定が先に要る。画面の名前は公開の資料から。実機では未確認）。
2. **CT を作る**: 取ったテンプレートから作る。**Unprivileged container** にする。
3. **mount point を付ける**: CT の Resources に mount point を足し、Path を **`/data`** にする。**ローカルディスク**のストレージに置く
   （NFS・SMB の上に SQLite を置かない）。新しい mount point は root 所有で空（公開の資料から。実機では未確認）だが、起動スクリプトがそろえる（§2）。
   Proxmox のバックアップの対象にするかは §13 の 2 と合わせて決める。
4. **環境変数を入れる**: CT の Options → Environment（公開の資料から。実機では未確認） に §4 の変数を入れる。
   **ここに入れた値は CT の設定ファイル（`/etc/pve/lxc/<CTID>.conf`）に平文で残る**（公開の資料から。実機では未確認）。 シークレットを入れる場合は、
   Proxmox の管理者権限を持つ人・設定のバックアップを見られる人には読める、と考える。
5. **ネットワーク**: CT は自分の IP を持つ（ポートの公開・転送は無い）。前段（リバースプロキシ・Cloudflare Tunnel など）から
   `http://<CT の IP>:8795` に届くようにし、届く範囲はファイアウォールで絞る。
6. **起動する**: §5 の `/health/ready` が 200 になることを確かめる。

- Proxmox の application container（OCI イメージから作る CT）は **technology preview**（公開の資料から。実機では未確認）。
- CT の時刻は UTC のままでよい（`TZ` は設定しない。日付の計算はコードが JST で行う）。**同じ `/data` を 2 つの CT に付けて同時に起動しない**（§10）。

## 4. 環境変数

例は [`.env.example`](.env.example)。本物の値はリポジトリに置かない。
「既定」はイメージ（またはコード）の値。空欄の変数は未設定と同じ扱い。

### 認証まわり（必須）

| 変数 | 必須 | 内容 |
|---|---|---|
| `KEIHI_WEB_AUTH` | 必須 | 認証の方式。`cloudflare_access`（JWT を検証）か `none`（認証なし。VPN・LAN の内側だけで届く構成向け）。既定の `tailscale` は 127.0.0.1 でしか使えないので、コンテナでは起動を拒否する（§8） |
| `KEIHI_WEB_ACCESS_TEAM_DOMAIN` | `cloudflare_access` のとき | Zero Trust のチームドメイン（`example.cloudflareaccess.com` の形） |
| `KEIHI_WEB_ACCESS_AUD` | `cloudflare_access` のとき | Access のアプリの「Application Audience (AUD) Tag」 |
| `KEIHI_WEB_ACCESS_SERVICE_TOKENS` | 任意 | 通してよいサービストークンの Client ID（カンマ区切り。§8） |
| `KEIHI_WEB_ALLOWED_USERS` | 必須 | 通してよい利用者のメールアドレス（カンマ区切り）。`none` のときはちょうど 1 件（監査ログの「だれが」） |
| `KEIHI_WEB_ALLOWED_HOSTS` | 必須 | 届くときのホスト名（`Host` ヘッダ。カンマ区切り）。これ以外は 400。`127.0.0.1:<ポート>` は常に通る |

### シークレット

| 変数 | 必要なとき |
|---|---|
| `GEMINI_API_KEY` | 証憑の読み取り（無ければ取り込みのジョブが失敗して残る） |
| `FREEE_CLIENT_ID`・`FREEE_CLIENT_SECRET` | freee との連携 |
| `GMAIL_CLIENT_ID`・`GMAIL_CLIENT_SECRET` | Gmail の取り込みを使うとき |

`/config/secrets.env` があるときはそのファイルだけを読み、環境変数のシークレットは見ない（従来の構成と同じ規則）。
ファイルで渡すときは 0600 で、所有者を `KEIHI_RUN_UID` にする（root 所有の 0600 だと読めずに起動に失敗する）。

### 業務の設定

`config.toml` の `[セクション] キー` は、どれも `KEIHI_<セクション>_<キー>`（大文字）で上書きできる。キーの一覧と意味は
[`deploy/config.example.toml`](deploy/config.example.toml)。主なもの:

| 変数 | config.toml |
|---|---|
| `KEIHI_PROVIDER_KIND` | `[provider] kind`（`fake` にすると freee を呼ばない） |
| `KEIHI_FREEE_TARGET`・`KEIHI_FREEE_POC_COMPANY_ID`・`KEIHI_FREEE_PROD_COMPANY_ID` | `[freee]` の事業所 |
| `KEIHI_GEMINI_PAID_TIER_CONFIRMED` | `[gemini] paid_tier_confirmed`（`true` でないと Gemini を呼ばない） |
| `KEIHI_CASHFLOW_INCLUDE_UNPLANNED_INCOME` | `[cashflow] include_unplanned_income` |
| `KEIHI_MAIL_ENABLED`・`KEIHI_MAIL_ACCOUNTS` | `[mail] enabled`・`[[mail.accounts]]` |

- 配列はカンマ区切り。真偽値は `true` / `false`。`KEIHI_MAIL_ACCOUNTS` だけは TOML のインライン配列（`[{ id = "main", label = "keihi" }]`）。
- **知らない `KEIHI_…` があると起動しない**（綴り違いで設定が効いていない、を防ぐ）。
- 環境変数で書きにくければ、`/config/config.toml` を置いてもよい（環境変数が優先）。

### 接続先の URL

ふつうは設定しない（既定が本物の接続先）。**ここに API キー・OAuth のクライアントシークレットとトークンが送られる。信頼できる送り先だけを設定する。**
`https://` だけ受け付ける（`http://` は `127.0.0.1`・`localhost`・`[::1]` のときだけ）。末尾の `/` は取り除く。
前後の空白・ユーザー名とパスワード・クエリ・フラグメントがあるもの、その他の不正な値なら起動しない。

| 変数 | config.toml | 既定 |
|---|---|---|
| `KEIHI_FREEE_API_BASE_URL` | `[freee] api_base_url` | `https://api.freee.co.jp` |
| `KEIHI_FREEE_AUTH_BASE_URL` | `[freee] auth_base_url` | `https://accounts.secure.freee.co.jp/public_api`（`/authorize`・`/token` を足して使う） |
| `KEIHI_GEMINI_BASE_URL` | `[gemini] base_url` | `https://generativelanguage.googleapis.com/v1beta` |
| `KEIHI_MAIL_GMAIL_API_BASE_URL` | `[mail] gmail_api_base_url` | `https://gmail.googleapis.com/gmail/v1/users/me` |
| `KEIHI_MAIL_GOOGLE_AUTHORIZE_URL` | `[mail] google_authorize_url` | `https://accounts.google.com/o/oauth2/v2/auth` |
| `KEIHI_MAIL_GOOGLE_TOKEN_URL` | `[mail] google_token_url` | `https://oauth2.googleapis.com/token` |

Google の認可とトークンはホストが違うので、base にまとめずに 2 つ持つ。

### 実行環境

| 変数 | 既定 | 内容 |
|---|---|---|
| `KEIHI_DATA_DIR` | `/data` | データの場所（絶対パス） |
| `KEIHI_CONFIG_DIR` | `/config` | `config.toml`・`secrets.env` を探す場所（無くてよい） |
| `KEIHI_BIND_HOST` | `0.0.0.0` | 待ち受けるアドレス（`127.0.0.1` か `0.0.0.0`） |
| `KEIHI_WEB_PORT` | `8795` | 待ち受けるポート |
| `KEIHI_RUN_UID`・`KEIHI_RUN_GID` | `1000`・`1000` | root で起動したときに切り替える uid / gid（§2。`/data` の所有者もこれにそろう）。0 は不可。CT の uid の対応範囲（unprivileged の既定は 0〜65535）の中で指定する |
| `KEIHI_WORKER_MODE` | `spawn` | worker を子プロセスで動かす |
| `KEIHI_MIGRATE_ON_START` | `1` | 起動時に未適用のマイグレーションを適用する（§6） |
| `DATABASE_URL` | （未設定） | DB の場所を変えるときだけ。`sqlite:///data/keihi.db` の形（SQLite だけ。クエリは付けられない）。それ以外の値なら起動しない。`/data` の外に置くと、その場所の所有者は起動スクリプトがそろえない |
| `LOG_FORMAT` | `json` | `json` / `text` |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `APP_ENV` | `production` | ログの `env` |
| `SERVICE_NAME` | （未設定） | ログの `service`。未設定なら `keihi-web`・`keihi-worker` |
| `LOG_REQUESTS` | （JSON のとき有効） | `1` / `0` でアクセスログを強制 |

## 5. ヘルスチェック

| パス | 内容 |
|---|---|
| `GET /health` | 200 `{"status":"ok"}`。プロセスが応答できる（外形監視） |
| `GET /health/live` | 同上（liveness） |
| `GET /health/ready` | DB を読め、マイグレーションが全部当たっていれば 200 `{"status":"ok"}`。だめなら 503 `{"status":"unavailable","reason":"db"\|"migrations"}` |
| `GET /healthz` | 従来のもの（`{"ok":true}`。`Host` の検査を通る必要がある）。互換のために残してある |

- `/health*` は認証も `Host` の検査も通さない。返すのは上の固定の JSON だけ。待ち受けは DB のオープンとマイグレーションの後に始める。

Proxmox はイメージの `HEALTHCHECK` を使わない（`HEALTHCHECK` は Docker で動かすとき用）。確かめるときは:

```sh
curl -fsS http://<CT の IP>:<ポート>/health/ready                               # 外から（CT に届く場所で）
pct exec <CTID> -- curl -fsS http://127.0.0.1:<ポート>/health/ready             # Proxmox のホストで
```

監視するなら、基盤側の監視から上のどちらかを定期的に叩く。Access の裏の公開ホスト名で `/health` を監視する場合は、
監視側にサービストークンを持たせるか、Access で `/health` だけを Bypass にする（返すのは固定の JSON だけ）。

## 6. データベースと永続化

### `/data` の中身

| パス | 内容 | 失うと |
|---|---|---|
| `keihi.db`（`-wal`・`-shm`） | すべての記録と監査ログ | 全損 |
| `objects/` | 証憑の原本（画像・PDF。内容の sha256 が名前） | 電子帳簿保存法の原本を失う |
| `freee-token.json`・`gmail-token-*.json` | OAuth のトークン（0600） | 再認可が要る（§13 の 1） |
| `snapshots/` | DB のスナップショット（従来の構成で `keihi-backup.timer` を入れていれば毎日作る。**コンテナでは今は作られない**。§13 の 2） | バックアップの元を失う |
| `drill/` | リストア訓練の作業場所 | 困らない |

- 所有者は `KEIHI_RUN_UID`（起動のたびに、所有者が違うものを中まで見てそろえる）、`/data` のモードは 0700。
- コンテナの中の他の場所（`/tmp` など）には、残す必要のあるものを書かない。

### DB は SQLite のまま

- SQLite（`node:sqlite`。WAL、`busy_timeout = 5000`、`foreign_keys = ON`、`synchronous = FULL`）。場所は `/data/keihi.db`（`KEIHI_DATA_DIR` か `DATABASE_URL` で変えられる）。
- 外部 DB（PostgreSQL など）へは**今は移さない**: 全クエリ（同期 API の `node:sqlite` 前提）・マイグレーション・監査ログのハッシュチェーン・
  スナップショットとリストア訓練の書き直しが要るのに、利用者 1 人・数 MB の DB では性能・規模の利点が無い。
  代わりにレプリカは 1 つだけで、SQL をネットワーク越しに投げる調査はできない（エクスポートしたファイルで行う）。
- 起動時に DB を開けない（ディレクトリが無い・書けない・WAL にできない）ときは、エラーをログに出して終了コード 1。
  他のプロセスが書き込み中なら 5 秒まで待つ（越えたらそのリクエストは 500、ジョブは再試行に回る）。

### マイグレーション

- ファイルは `src/db/migrations/NNNN_*.sql`。適用済みかは DB の `schema_migrations`（内容の sha256 も記録し、適用後に書き換えられていたら止まる）。
- **既定は起動時に自動**（`KEIHI_MIGRATE_ON_START=1`）。当たり終わるまで待ち受けを始めない。
- 手で当てるとき（既存の DB に、足りない分だけを当てる場合に限る。空の DB は自動の方で作る）:
  1. `KEIHI_MIGRATE_ON_START=0` にして CT を起動する（未適用のものがあれば `/health/ready` は 503 `migrations`）。
  2. Proxmox のホストで:
     ```sh
     pct exec <CTID> -- /usr/local/bin/keihi-entrypoint node /app/src/db/migrate.ts
     ```
     起動スクリプトを通すので、`KEIHI_RUN_UID` で動き、DB のファイルの所有者がそろう。**root のまま `node src/db/migrate.ts` を実行しない**
     （root 所有の `-wal`・`-shm` ができ、アプリが開けなくなる）。
     `migrate.ts` は設定と同じ規則で DB の場所を決める（`DATABASE_URL` → `KEIHI_DATA_DIR`/`keihi.db`。起動スクリプトは `KEIHI_DATA_DIR` が無ければ `/data` にする）。
     `pct exec` に CT の環境変数（Options → Environment）が渡るかは**未確認**。`DATABASE_URL` などを変えている場合は
     `pct exec <CTID> -- env DATABASE_URL=… /usr/local/bin/keihi-entrypoint node /app/src/db/migrate.ts` のように渡す。
  3. `/health/ready` が 200 になるのを確かめる（再起動は要らない）。
- **巻き戻しのマイグレーションは無い。** スキーマを変える更新の前に、エクスポート（下）を取る。

### エクスポート・インポート・バックアップ

- **エクスポート**（動作中でも一貫したコピーが取れる）:
  ```sh
  pct exec <CTID> -- /usr/local/bin/keihi-entrypoint node -e "new (require('node:sqlite').DatabaseSync)('/data/keihi.db').exec(\"VACUUM INTO '/data/export.db'\")"
  ```
  これと `objects/`・トークンのファイルを合わせて持ち出す。**動作中の `keihi.db` を `cp` しない**（WAL の中身が欠ける）。
- **インポート**: CT を止めた状態で、`keihi.db`（`-wal`・`-shm` は置かない）・`objects/`・トークン（0600）を mount point に置く。
  所有者は起動時にそろう。起動すると、足りないマイグレーションが当たる。
  ファイルは CT の中から置く（または、ホスト側では CT の root に対応する uid で置く）。CT から nobody に見えるファイルがあると起動しない。
- **バックアップ**: **コンテナには、自動のバックアップがまだ無い**（§13 の 2）。Proxmox のバックアップ（vzdump）で mount point を取る場合も、
  動作中の `keihi.db` をそのまま写すより、上のエクスポートで作ったファイルと `objects/`・トークンを対象にする方が確実。
- **復旧**: インポートと同じ手順。確認は `/health/ready` が 200、画面の件数が合うこと。

## 7. ログ・停止

- 出力先は標準出力（info・debug）と標準エラー（warn・error）だけ。ファイルには書かない。
- `LOG_FORMAT=json` のとき 1 行 1 JSON（`ts`・`level`・`service`・`env`・`msg`、例外のとき `error`・`stack`、アクセスログは
  `method`・`path`（クエリなし）・`status`・`duration_ms`・`request_id`）。`/health*` はアクセスログに出さない。
- マスキング: 名前が `secret`・`token`・`password`・`authorization`・`api_key`・`cookie`・`assertion` に当たる項目の値、
  読み込んだシークレットの値そのもの、`Bearer …` は `***` に置き換えてから出す。worker のログも同じ形式で同じ出力に出る。
- **Proxmox はコンテナのログを集めない**（公開の資料から。実機では未確認）。 見る方法は `pct console <CTID>`（init の出力が見えるかは**未確認**）。
  保存・検索するなら、基盤側で集める仕組み（ログの収集エージェントなど）を用意する。アプリは送り先を持たない。
- 未処理の例外は `error` で 1 行出してから終了コード 1 で落ちる。CT を自動で起動し直すかは Proxmox 側の設定による（**未確認**）。

停止:

- イメージの StopSignal は `SIGTERM`。受けると新しい接続を止め、処理中のリクエスト（最大 8 秒）と worker の実行中のジョブ
  （最大 20 秒、止まらなければ SIGKILL してさらに最大 2 秒）を待ち、終了コード 0 で終わる。**30 秒以内に終わる。**
- `pct shutdown <CTID> --timeout 60` のように、猶予を 30 秒より長くする（短いと、ジョブの途中で強制停止になる。
  打ち切られたジョブは 15 分後に取り直される）。

## 8. 認証（Cloudflare Access・認証なし）

アプリは自前のログイン画面を持たない。

### Cloudflare Access（`KEIHI_WEB_AUTH=cloudflare_access`）

- リクエストごとに `Cf-Access-Jwt-Assertion` を検証する: 署名（RS256。公開鍵は `https://<team>/cdn-cgi/access/certs` から取って 1 時間キャッシュ）・
  `iss`・`aud`・`exp`・`nbf`。通った JWT の `email` が `KEIHI_WEB_ALLOWED_USERS` に無ければ 403。
- **ヘッダがあるだけでは通さない。** `Tailscale-User-Login` や `Cf-Access-Authenticated-User-Email` は読まない。
  Tunnel を通らずに CT へ直接届いたリクエストも、正しい署名の JWT が無ければ 401。
- 公開鍵を取れないとき（外向きの通信が切れている）は 503。キャッシュに鍵が残っていれば動き続ける。
- 前段のリバースプロキシは `Host` を書き換えない設定にする（`KEIHI_WEB_ALLOWED_HOSTS` と照合する）。HTTPS へのリダイレクトは前段で行う
  （アプリが出すリダイレクトは相対パスだけ）。変更系のリクエストは `Origin` も許可リストと照合する（CSRF）。

iOS ショートカット（ブラウザでログインできないクライアント）は **Access のサービストークン**を使う:

1. Zero Trust でサービストークンを作る（Client ID と Client Secret が出る）。
2. Access のアプリに、そのトークンを通すポリシー（Action = **Service Auth**）を足す。
3. `KEIHI_WEB_ACCESS_SERVICE_TOKENS` に **Client ID** を設定する（JWT の `common_name` と照合する。ここに無いトークンは 403）。
4. ショートカットのリクエストに `CF-Access-Client-Id` と `CF-Access-Client-Secret` のヘッダを足す。

監査ログの「だれが」は `service:<Client ID>` になる。Client Secret はアプリには届かない。

### 認証なし（`KEIHI_WEB_AUTH=none`）

VPN（Tailscale など）や LAN の内側からしか届かない構成向け。

- **アプリは利用者を確かめない。** 届く人は全員が、全データを読み書きできる。届く範囲はネットワーク側（VPN の ACL・ファイアウォール）で絞る。
- **外に公開する名前（Cloudflare Tunnel・公開 DNS など）では使わない。** 公開するなら `cloudflare_access` にする。
- `Host` の検査（400）と `Origin` の検査（403）は残る。`KEIHI_WEB_ALLOWED_USERS` はちょうど 1 件（監査ログの「だれが」）。

`KEIHI_INSECURE_HEADER_AUTH=1` は「ヘッダを信じるだけの認証（`tailscale`）のまま `0.0.0.0` で待ち受ける」のを許す、手元の検証専用の設定。**本番では使わない。**

## 9. 検証

```sh
tools/docker/smoke.sh                  # docker
DOCKER=podman tools/docker/smoke.sh    # podman
```

イメージをビルドし、使い捨てのボリュームで次を確かめる（ホストにポートを出さない・外部の API を呼ばない）:
起動と `/health*`、非 root（PID 1 の uid）、API と PWA、`Host` の検査、JSON のログ、SIGTERM での終了コード 0、
作り直してもデータが残る、認証の設定が無ければ起動しない、Access の方式で JWT 無しは 401、
**root で起動して root 所有の空の `/data`（Proxmox の再現）**、`KEIHI_RUN_UID` の変更で所有者がそろう、`--user` での起動と書けない `/data`、
`KEIHI_RUN_UID=0` の拒否、`KEIHI_WEB_PORT`、https でない接続先の URL の拒否、`/data` の中の root 所有のものもそろう、`KEIHI_DATA_DIR=/` の拒否。

GitHub Actions（`.github/workflows/container.yml`）が、PR と `main` への push で同じスクリプトを実行する。

- 本番の `/data`（のコピー）で試すときは、**`KEIHI_PROVIDER_KIND=fake` にし、シークレットとトークンのファイルを渡さない**
  （freee のリフレッシュトークンは使うたびに入れ替わる。コピーの側で更新すると、本番の側のトークンが失効する）。
- 本番と同じ DB ファイルを 2 か所から開かない。

## 10. イメージの更新

Proxmox には、動いている CT のイメージを入れ替える機能が無い（公開の資料から。実機では未確認）。新しい CT を作って、同じ `/data` を付け直す。

1. 新しいタグ（SHA）を「Pull from OCI registry」で取る。
2. スキーマが変わる更新なら、エクスポートを取る（§6）。
3. 今の CT を止める（`pct shutdown <CTID> --timeout 60`）。**止まったことを確かめてから次へ進む。**
4. 新しいタグから CT を作る（§3 の 2〜5。環境変数は今の CT と同じにする）。
5. 今の CT から `/data` の mount point を外し、新しい CT に付け直す（ボリュームを消さない・作り直さない）。
6. 新しい CT を起動し、`/health/ready` が 200 になることを確かめる。古い CT は、新しい方が安定するまで止めたまま残す。

**新旧の CT を同時に起動しない。** 同じ SQLite を 2 つのプロセスが書くことになり、freee のリフレッシュトークン（使うたびに入れ替わる）も
片方が失効する。新しい方が起動時にマイグレーションを当てると、古いコードが新しいスキーマを触ることにもなる。

## 11. 本番の切り替え

**この手順は、まだ実行していない。実行は別途、時間を決めて行う。** 旧環境 = 今動いているコンテナ（か systemd の構成）。

守ること: **旧環境と新環境の worker を同時に動かさない**（freee のリフレッシュトークンが片方で失効する。同じジョブを二重に処理する危険もある）。

1. **事前**（旧環境は動かしたまま）
   - §3 のとおり CT を作る。§4 の環境変数を入れる（シークレットはまだ入れず、`KEIHI_PROVIDER_KIND=fake`）。
   - Access のアプリ（AUD）とポリシー、iOS ショートカット用のサービストークン、前段からの経路を用意する。
   - **空の mount point** で一度起動し、`/health/ready` とログイン、ログが見えることを確かめる。確かめたら CT を止め、mount point を空に戻す。
2. **旧環境を止める**: 旧環境のアプリと worker を止め、止まったことを確かめる。
3. **データを取り出す**（旧環境）: `VACUUM INTO` でエクスポートした `keihi.db`、`objects/`、`freee-token.json`（と `gmail-token-*.json`）をまとめる（§6）。
4. **新環境に入れる**（CT は止めたまま）: まとめたものを mount point に展開する（トークンは 0600。所有者は起動時にそろう）。
5. **新環境を起動する**: `KEIHI_PROVIDER_KIND` とシークレットを本番の値にして起動する。
   `/health/ready` が 200、画面の件数が旧環境と同じ、`/api/status` の監査ログの検証が通ること、worker のログ（`keihi-worker`）が出ることを確かめる。
6. **クライアントを切り替える**: PWA を新しい URL で開き直す（ホーム画面のアイコンは作り直し）。iOS ショートカットの URL とヘッダを替える（§8）。
7. **旧環境は消さずに止めたまま残す**（自動で起動し直さない設定にする）。新環境が安定するまでデータも残す。

## 12. ロールバック

### 更新の巻き戻し（新環境の中で）

- 前のタグ（SHA）の CT を、§10 と同じ手順で作り直して `/data` を付け直す（止めたまま残した古い CT があれば、それに付け直す）。
- スキーマを変えた更新の後は、**古いコードが新しいスキーマを読むことになる**。巻き戻しのマイグレーションは無い。
  だめなら、更新前に取ったエクスポート（§6）から `keihi.db` を戻す（その後に入れたデータは失う）。

### 切り替えの巻き戻し（新環境 → 旧環境）

1. 新環境の CT を止める（`pct shutdown`）。
2. 新環境で本番の設定で動かした後なら、**新環境の `/data` を取り出して旧環境に戻す**（§11 の 3〜4 の逆）。
   旧環境に残っている `freee-token.json` は、新環境がトークンを更新した時点で失効している。必ず新環境のものを持ち帰る。
   持ち帰れなければ `node src/cli/keihi.ts freee auth` で再認可する。
3. 旧環境を起動する。iOS ショートカットと PWA の URL を戻す。

新環境を一度も本番の設定（シークレットあり）で起動していなければ、旧環境をそのまま起動し直すだけでよい。

## 13. 未解決の課題

| # | 課題 | 今の状態・案 |
|---|---|---|
| 1 | **OAuth の再認可**（freee・Gmail） | 認可コードを端末に貼る CLI（`node src/cli/keihi.ts freee auth`）しか無い。CT では `pct exec <CTID> -- /usr/local/bin/keihi-entrypoint node /app/src/cli/keihi.ts freee auth` で実行する想定（対話の入力が通るかは**未確認**）。画面から再認可できるようにするなら別の作業が要る |
| 2 | **バックアップ（切り替えの前に決める）** | コンテナには自動のバックアップが無い（スナップショットも restic も動かない）。案: (a) 毎日のジョブでローカルのスナップショットを作り、基盤側（Proxmox のバックアップなど）が mount point をオフサイトに写す (b) restic をイメージに入れて従来と同じにする。決めて実装するまで、PWA にバックアップが止まっている旨の帯が出る |
| 3 | **読み取り専用の調査経路** | SQLite なので SQL をネットワーク越しに投げられない。エクスポートしたファイルを持ち出す経路が要る |
| 4 | **Access のセッション切れ** | PWA を開いたままセッションが切れると、API の応答がログイン画面へのリダイレクトになり、画面にはエラーとして出る。開き直せば戻る。検知して再読み込みを促す表示は未実装 |
| 5 | **停止時のジョブ** | 停止のとき、20 秒待っても終わらないジョブは打ち切られる（更新のたびに起きうる）。15 分後に自動で取り直される |
| 6 | **実機での確認** | Proxmox の CT（OCI イメージの取得、Environment、mount point、`pct exec` に環境変数が渡るか、ログの見え方）と、前段・Cloudflare Access を通した確認は、基盤ができてから行う。smoke は Docker で Proxmox の起動のしかたを再現しているだけ |
| 7 | **Access の署名鍵のキャッシュ** | 鍵（JWKS）を取り直せない間は、最後に取れた鍵を期限なく使い続ける。ローテーションで外れた鍵も、その間は通る。上限は未実装 |
