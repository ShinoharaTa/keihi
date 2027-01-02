#!/usr/bin/env bash
# コンテナの動作確認（DEPLOYMENT.md §9）。イメージをビルドし、使い捨てのボリュームで起動して確かめる。
#   - ポートをホストに公開しない（確認はコンテナの中の curl）。外部の API は呼ばない（provider.kind = fake・シークレット無し）。
#   - Proxmox の CT（root で起動し、/data は root 所有の空の mount point）の再現も確かめる（9〜16）。
#   - 使い方: tools/docker/smoke.sh            （docker。podman なら DOCKER=podman tools/docker/smoke.sh）
#            SKIP_BUILD=1 IMAGE=keihi:dev tools/docker/smoke.sh   （ビルド済みのイメージで）
set -euo pipefail

DOCKER="${DOCKER:-docker}"
IMAGE="${IMAGE:-keihi:smoke}"
BASE_NAME="keihi-smoke-$$"
NAME="$BASE_NAME"
VOLUME="keihi-smoke-data-$$"
VOL_ROOT="keihi-smoke-root-$$"
VOL_USER="keihi-smoke-user-$$"
VOL_FIX="keihi-smoke-fix-$$"
USER_HDR='Tailscale-User-Login: you@example.com'
BASE='http://127.0.0.1:8795'

pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1" >&2; "$DOCKER" logs "$NAME" 2>&1 | tail -n 40 >&2 || true; exit 1; }
cleanup() {
  for n in "" -neg -access -none -root -uid -user -user-ng -uid0 -port -url -fix -dd; do "$DOCKER" rm -f "$BASE_NAME$n" >/dev/null 2>&1 || true; done
  "$DOCKER" volume rm -f "$VOLUME" "$VOL_ROOT" "$VOL_USER" "$VOL_FIX" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# コンテナの中から叩く（リバースプロキシも Cloudflare Access も通らない経路 = Docker の HEALTHCHECK・pct exec の curl と同じ）
cx() { "$DOCKER" exec "$NAME" curl -sS -o /dev/null -w '%{http_code}' "$@"; }
body() { "$DOCKER" exec "$NAME" curl -sS "$@"; }

# /data に付けるもの（既定は名前付きボリューム $VOLUME。初回はイメージの /data の所有者 1000 を引き継ぐ）
MOUNT="type=volume,src=$VOLUME,dst=/data"
run_app() { # $1 = コンテナ名、残り = 追加の引数
  local name="$1"; shift
  "$DOCKER" run -d --name "$name" --mount "$MOUNT" \
    -e KEIHI_PROVIDER_KIND=fake \
    -e KEIHI_WEB_ALLOWED_USERS=you@example.com \
    "$@" "$IMAGE" >/dev/null
}

# PID 1 の実 uid（docker exec は root で入るので id -u では見ない）
pid1_uid() { "$DOCKER" exec "$NAME" sh -c 'while read -r k v _; do [ "$k" = Uid: ] && echo "$v"; done </proc/1/status'; }

# 起動を拒否されて止まるのを待ち、終了コードを返す（20 秒で止まらなければ失敗）
wait_exit() {
  for _ in $(seq 1 20); do
    [ "$("$DOCKER" inspect -f '{{.State.Running}}' "$1")" = "false" ] && break
    sleep 1
  done
  [ "$("$DOCKER" inspect -f '{{.State.Running}}' "$1")" = "false" ] || fail "$1 が止まらない（起動を拒否しなかった）"
  "$DOCKER" inspect -f '{{.State.ExitCode}}' "$1"
}

wait_ready() {
  for _ in $(seq 1 60); do
    if [ "$("$DOCKER" inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then fail "コンテナが起動直後に終了した"; fi
    if [ "$(cx "$BASE/health/ready" 2>/dev/null || true)" = "200" ]; then return 0; fi
    sleep 1
  done
  fail "/health/ready が 60 秒以内に 200 にならない"
}

if [ -z "${SKIP_BUILD:-}" ]; then
  "$DOCKER" build -t "$IMAGE" .
  pass "ビルド"
fi

"$DOCKER" volume create "$VOLUME" >/dev/null

# 1. 起動とヘルスチェック
run_app "$NAME" -e KEIHI_INSECURE_HEADER_AUTH=1
wait_ready
pass "起動（/health/ready = 200）"
[ "$(body "$BASE/health")" = '{"status":"ok"}' ] || fail '/health の本文が {"status":"ok"} でない'
[ "$(cx "$BASE/health/live")" = "200" ] || fail "/health/live"
pass '/health・/health/live・/health/ready'

# 設定の無い状態で両 CLI が DB と restic を見つけ、外部通信前に止まること。
for task in run drill; do
  code=0
  output=$("$DOCKER" exec -w / -e HOME=/root "$NAME" setpriv --reuid=1000 --regid=1000 --init-groups env HOME=/tmp node "/app/tools/backup/$task.ts" 2>&1) || code=$?
  [[ "$code" == 1 && "$output" == *保存先が無い* ]] || fail "backup/$task.ts の起動"
done
pass 'uid 1000 で backup/run.ts・drill.ts を実行'

# 2. 非 root・PID 1 が node（起動スクリプトは exec で置き換わる）
[ "$(pid1_uid)" = "1000" ] || fail "PID 1 の uid が $(pid1_uid)（1000 のはず）"
"$DOCKER" exec "$NAME" sh -c 'tr "\0" " " </proc/1/cmdline' | grep -q '^node src/web/main.ts' || fail "PID 1 が node でない"
pass "非 root（PID 1 の uid = 1000）・PID 1 = node"

# 3. HTTP API と認証
[ "$(cx "$BASE/api/status")" = "401" ] || fail "利用者のヘッダ無しで 401 にならない"
[ "$(cx -H "$USER_HDR" "$BASE/api/status")" = "200" ] || fail "/api/status"
[ "$(cx -H "$USER_HDR" "$BASE/")" = "200" ] || fail "PWA の index.html"
[ "$(cx -H "$USER_HDR" -H 'Host: evil.example.com' "$BASE/api/status")" = "400" ] || fail "許可していない Host を拒否しない"
pass "API・PWA・Host の検査"

# 4. 書き込み → 停止（SIGTERM）→ 同じボリュームで作り直し → 読める
LABEL="smoke-$$"
[ "$(cx -X POST -H "$USER_HDR" -H 'Content-Type: application/json' -d "{\"label\":\"$LABEL\",\"color\":0}" "$BASE/api/categories")" = "201" ] || fail "カテゴリの作成"
t0=$(date +%s)
"$DOCKER" stop -t 30 "$NAME" >/dev/null
t1=$(date +%s)
code="$("$DOCKER" inspect -f '{{.State.ExitCode}}' "$NAME")"
[ "$code" = "0" ] || fail "SIGTERM での終了コードが $code（0 のはず）"
[ $((t1 - t0)) -lt 25 ] || fail "停止に $((t1 - t0)) 秒かかった（SIGKILL を待った疑い）"
pass "SIGTERM で正常終了（終了コード 0、$((t1 - t0)) 秒）"

# 5. ログ: 標準出力・標準エラーが 1 行 1 JSON で、必須の項目がある
LOGF="$(mktemp)"; "$DOCKER" logs "$NAME" >"$LOGF" 2>&1
python3 - "$LOGF" <<'PY' || fail "ログが JSON でない・項目が足りない"
import json, sys
lines = [l for l in open(sys.argv[1]).read().splitlines() if l.strip()]
assert lines, 'ログが 1 行も無い'
for l in lines:
    o = json.loads(l)
    for k in ('ts', 'level', 'service', 'env', 'msg'):
        assert k in o, f'{k} が無い: {l}'
    assert o['env'] == 'production', l
assert any(o.get('msg') == 'request' for o in map(json.loads, lines)), 'アクセスログが無い'
assert not any('/health' in json.loads(l).get('path', '') for l in lines), 'ヘルスチェックがアクセスログに出ている'
PY
rm -f "$LOGF"
pass "JSON のログ（ts・level・service・env・msg、アクセスログ）"

"$DOCKER" rm "$NAME" >/dev/null
run_app "$NAME" -e KEIHI_INSECURE_HEADER_AUTH=1
wait_ready
body -H "$USER_HDR" "$BASE/api/categories" | grep -q "\"$LABEL\"" || fail "作り直したコンテナで、書いたデータが読めない"
pass "コンテナを作り直してもデータが残る（/data のボリューム）"
"$DOCKER" rm -f "$NAME" >/dev/null

# 6. ヘッダだけの認証のまま 0.0.0.0 で公開する設定は、起動を拒否する
run_app "$BASE_NAME-neg"
for _ in $(seq 1 20); do
  [ "$("$DOCKER" inspect -f '{{.State.Running}}' "$BASE_NAME-neg")" = "false" ] && break
  sleep 1
done
[ "$("$DOCKER" inspect -f '{{.State.Running}}' "$BASE_NAME-neg")" = "false" ] || fail "認証の設定が無いのに起動した"
[ "$("$DOCKER" inspect -f '{{.State.ExitCode}}' "$BASE_NAME-neg")" != "0" ] || fail "起動の拒否なのに終了コードが 0"
pass "認証の設定が無ければ起動しない（終了コード ≠ 0）"
"$DOCKER" rm -f "$BASE_NAME-neg" >/dev/null

# 7. Cloudflare Access の方式: /health は通り、JWT の無いリクエストはヘッダを付けても通らない
NAME="$BASE_NAME-access"
run_app "$NAME" -e KEIHI_WEB_AUTH=cloudflare_access \
  -e KEIHI_WEB_ACCESS_TEAM_DOMAIN=example.cloudflareaccess.com -e KEIHI_WEB_ACCESS_AUD=smoke-aud
wait_ready
[ "$(cx -H "$USER_HDR" "$BASE/api/status")" = "401" ] || fail "Access の方式で、JWT が無いのに通った"
[ "$(cx -H 'Cf-Access-Jwt-Assertion: a.b.c' "$BASE/api/status")" = "401" ] || fail "壊れた JWT が通った"
pass "Access の方式: JWT が無ければ 401（Tailscale のヘッダは無視）"
"$DOCKER" rm -f "$NAME" >/dev/null

# 8. 認証なしの方式: ヘッダ無しで通り、Host の検査は残る
NAME="$BASE_NAME-none"
run_app "$NAME" -e KEIHI_WEB_AUTH=none
wait_ready
[ "$(cx "$BASE/api/status")" = "200" ] || fail "認証なしの方式で、ヘッダ無しの /api/status が 200 にならない"
[ "$(cx -H 'Host: evil.example.com' "$BASE/api/status")" = "400" ] || fail "認証なしの方式で、許可していない Host を拒否しない"
pass "認証なしの方式: ヘッダ無しで 200、許可していない Host は 400"
"$DOCKER" rm -f "$NAME" >/dev/null

# 9. Proxmox の再現: root で起動し、/data は root 所有の空のボリューム（イメージの /data をコピーしない）
"$DOCKER" volume create "$VOL_ROOT" >/dev/null
"$DOCKER" run --rm --entrypoint sh --mount "type=volume,src=$VOL_ROOT,dst=/data,volume-nocopy" "$IMAGE" \
  -c 'chown 0:0 /data && chmod 755 /data && [ -z "$(ls -A /data)" ]' || fail "root 所有の空のボリュームを用意できない"
MOUNT="type=volume,src=$VOL_ROOT,dst=/data,volume-nocopy"
NAME="$BASE_NAME-root"
run_app "$NAME" -e KEIHI_WEB_AUTH=none
wait_ready
[ "$(pid1_uid)" = "1000" ] || fail "root 所有の /data で、PID 1 の uid が $(pid1_uid)（1000 のはず）"
[ "$("$DOCKER" exec "$NAME" stat -c '%u' /data/keihi.db)" = "1000" ] || fail "/data/keihi.db の所有者が 1000 でない"
[ "$("$DOCKER" exec "$NAME" stat -c '%u:%a' /data)" = "1000:700" ] || fail "/data の所有者・モードが 1000:700 でない（$("$DOCKER" exec "$NAME" stat -c '%u:%a' /data)）"
LABEL2="smoke-root-$$"
[ "$(cx -X POST -H 'Content-Type: application/json' -d "{\"label\":\"$LABEL2\",\"color\":0}" "$BASE/api/categories")" = "201" ] || fail "root 所有の /data で、カテゴリの作成"
pass "root で起動・root 所有の空の /data: PID 1 の uid = 1000、keihi.db の所有者 = 1000、/data = 700"
"$DOCKER" stop -t 30 "$NAME" >/dev/null
"$DOCKER" rm "$NAME" >/dev/null

# 10. KEIHI_RUN_UID / KEIHI_RUN_GID を変えて同じボリュームで起動し直すと、所有者がそろい、データが残る
NAME="$BASE_NAME-uid"
run_app "$NAME" -e KEIHI_WEB_AUTH=none -e KEIHI_RUN_UID=1234 -e KEIHI_RUN_GID=1234
wait_ready
[ "$(pid1_uid)" = "1234" ] || fail "KEIHI_RUN_UID=1234 で、PID 1 の uid が $(pid1_uid)"
[ "$("$DOCKER" exec "$NAME" stat -c '%u:%g' /data)" = "1234:1234" ] || fail "/data の所有者が 1234:1234 にならない"
[ "$("$DOCKER" exec "$NAME" stat -c '%u:%g' /data/keihi.db)" = "1234:1234" ] || fail "/data/keihi.db の所有者が 1234:1234 にならない"
body "$BASE/api/categories" | grep -q "\"$LABEL2\"" || fail "uid を変えて起動し直したら、書いたデータが読めない"
pass "KEIHI_RUN_UID=1234: /data の所有者が 1234 に変わり、データが残る"
"$DOCKER" stop -t 30 "$NAME" >/dev/null
"$DOCKER" rm "$NAME" >/dev/null

# 11. root 以外で起動（docker run --user）: 書ける /data なら動く。書けない /data なら 1 行のエラーで終了コード 1
"$DOCKER" volume create "$VOL_USER" >/dev/null
MOUNT="type=volume,src=$VOL_USER,dst=/data"
NAME="$BASE_NAME-user"
run_app "$NAME" -e KEIHI_WEB_AUTH=none --user 1000:1000
wait_ready
[ "$(pid1_uid)" = "1000" ] || fail "--user 1000:1000 で、PID 1 の uid が $(pid1_uid)"
pass "--user 1000:1000 で起動（root 以外の経路）"
"$DOCKER" rm -f "$NAME" >/dev/null
MOUNT="type=volume,src=$VOL_ROOT,dst=/data,volume-nocopy"
NAME="$BASE_NAME-user-ng"
run_app "$NAME" -e KEIHI_WEB_AUTH=none --user 1000:1000
[ "$(wait_exit "$NAME")" = "1" ] || fail "書けない /data で --user 起動したのに、終了コードが 1 でない"
out="$("$DOCKER" logs "$NAME" 2>&1)"
[ "$(printf '%s\n' "$out" | wc -l)" = "1" ] && printf '%s' "$out" | grep -q '/data に書けない（uid=1000）' || fail "書けない /data のエラーが 1 行でない: $out"
pass "書けない /data で --user 起動: 終了コード 1、エラー 1 行"

# 12. KEIHI_RUN_UID=0 は起動を拒否する
NAME="$BASE_NAME-uid0"
run_app "$NAME" -e KEIHI_WEB_AUTH=none -e KEIHI_RUN_UID=0
[ "$(wait_exit "$NAME")" = "1" ] || fail "KEIHI_RUN_UID=0 で、終了コードが 1 でない"
"$DOCKER" logs "$NAME" 2>&1 | grep -q 'KEIHI_RUN_UID に 0' || fail "KEIHI_RUN_UID=0 のエラーが出ない"
pass "KEIHI_RUN_UID=0 は起動しない（終了コード 1）"

# 13. KEIHI_WEB_PORT で待ち受けるポートを変えられる
NAME="$BASE_NAME-port"
run_app "$NAME" -e KEIHI_WEB_AUTH=none -e KEIHI_WEB_PORT=9001
BASE='http://127.0.0.1:9001'
wait_ready
[ "$(cx "$BASE/api/status")" = "200" ] || fail "KEIHI_WEB_PORT=9001 で /api/status"
pass "KEIHI_WEB_PORT=9001 で待ち受ける"
BASE='http://127.0.0.1:8795'
"$DOCKER" rm -f "$NAME" >/dev/null

# 14. 接続先の URL が https でなければ起動を拒否する
NAME="$BASE_NAME-url"
run_app "$NAME" -e KEIHI_WEB_AUTH=none -e KEIHI_GEMINI_BASE_URL=http://example.com
[ "$(wait_exit "$NAME")" != "0" ] || fail "KEIHI_GEMINI_BASE_URL=http://example.com で、終了コードが 0"
"$DOCKER" logs "$NAME" 2>&1 | grep -q 'KEIHI_GEMINI_BASE_URL は https://' || fail "接続先の URL のエラーが出ない"
pass "接続先の URL が http://example.com なら起動しない"

# 15. 1000 所有の /data の中に root が後から置いたもの（0600 のトークンの代わりのファイルとディレクトリ）も、起動時に 1000 にそろう
"$DOCKER" volume create "$VOL_FIX" >/dev/null
MOUNT="type=volume,src=$VOL_FIX,dst=/data"
"$DOCKER" run --rm --entrypoint sh --mount "$MOUNT" "$IMAGE" \
  -c '[ "$(stat -c %u /data)" = 1000 ] && mkdir /data/root-dir && touch /data/root-token.json && chmod 600 /data/root-token.json' ||
  fail "root 所有のファイルを置いた /data を用意できない"
NAME="$BASE_NAME-fix"
run_app "$NAME" -e KEIHI_WEB_AUTH=none
wait_ready
[ "$("$DOCKER" exec "$NAME" stat -c '%u:%g:%a' /data/root-token.json)" = "1000:1000:600" ] || fail "root が置いたファイルの所有者が 1000 にならない"
[ "$("$DOCKER" exec "$NAME" stat -c '%u:%g' /data/root-dir)" = "1000:1000" ] || fail "root が置いたディレクトリの所有者が 1000 にならない"
pass "/data の中の root 所有のファイル・ディレクトリも 1000 にそろう"
"$DOCKER" rm -f "$NAME" >/dev/null

# 16. KEIHI_DATA_DIR=/ は起動を拒否する
NAME="$BASE_NAME-dd"
run_app "$NAME" -e KEIHI_WEB_AUTH=none -e KEIHI_DATA_DIR=/
[ "$(wait_exit "$NAME")" = "1" ] || fail "KEIHI_DATA_DIR=/ で、終了コードが 1 でない"
"$DOCKER" logs "$NAME" 2>&1 | grep -q 'KEIHI_DATA_DIR に / は指定できない' || fail "KEIHI_DATA_DIR=/ のエラーが出ない"
pass "KEIHI_DATA_DIR=/ は起動しない（終了コード 1）"

echo "smoke: すべて通った"
