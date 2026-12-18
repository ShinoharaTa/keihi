#!/bin/sh
# コンテナの起動スクリプト（イメージの /usr/local/bin/keihi-entrypoint。DEPLOYMENT.md §2）。
# - root で起動したとき（Proxmox の CT はイメージの User を使わず root で起動する）:
#   KEIHI_DATA_DIR を作り、その下で所有者が KEIHI_RUN_UID:KEIHI_RUN_GID でないものだけを毎回 chown し、
#   ディレクトリ自体のモードを 0700 にしてから、その uid / gid に切り替えて実行する（setpriv）。
# - root 以外で起動したとき（docker run --user など）: 何も変えず、KEIHI_DATA_DIR に書けることだけ確かめて実行する。
# - どちらも exec で置き換える（プロセスは 1 つ。node が PID 1 のまま SIGTERM を受ける）。
set -eu

die() {
  printf 'keihi-entrypoint: %s\n' "$1" >&2
  exit 1
}

# イメージの ENV と同じ値。ENV が渡らない環境のための保険。
: "${KEIHI_DATA_DIR:=/data}"
: "${KEIHI_BIND_HOST:=0.0.0.0}"

[ "$#" -gt 0 ] || die '実行するコマンドが無い（例: keihi-entrypoint node src/web/main.ts）'

# KEIHI_DATA_DIR は絶対パスで、システムやアプリの場所ではないこと（chown・chmod の対象になる）。以後は正規化したパスを使う。
case "$KEIHI_DATA_DIR" in /*) ;; *) die "KEIHI_DATA_DIR は絶対パスで指定する（$KEIHI_DATA_DIR）" ;; esac
data_dir=$(realpath -m -- "$KEIHI_DATA_DIR") || die "KEIHI_DATA_DIR を解釈できない（$KEIHI_DATA_DIR）"
case "$data_dir" in
  / | /app | /app/* | /usr | /etc | /bin | /sbin | /lib | /lib64 | /var | /home | /root | /tmp | /proc | /sys | /dev | /run | /boot)
    die "KEIHI_DATA_DIR に $data_dir は指定できない（/data などの専用のディレクトリにする）" ;;
esac
KEIHI_DATA_DIR="$data_dir"
export KEIHI_DATA_DIR KEIHI_BIND_HOST

if [ "$(id -u)" -ne 0 ]; then
  [ -d "$KEIHI_DATA_DIR" ] && [ -w "$KEIHI_DATA_DIR" ] || die "$KEIHI_DATA_DIR に書けない（uid=$(id -u)）"
  exec "$@"
fi

run_uid="${KEIHI_RUN_UID:-1000}"
run_gid="${KEIHI_RUN_GID:-1000}"
case "$run_uid" in '' | *[!0-9]*) die "KEIHI_RUN_UID は 1 以上の整数で指定する（$run_uid）" ;; esac
case "$run_gid" in '' | *[!0-9]*) die "KEIHI_RUN_GID は 1 以上の整数で指定する（$run_gid）" ;; esac
# 先頭の 0 を取る（stat の出力と比べるため。算術式に通すと 8 進数になる）
run_uid=$(printf '%s' "$run_uid" | sed 's/^0*//')
run_gid=$(printf '%s' "$run_gid" | sed 's/^0*//')
[ -n "$run_uid" ] || die 'KEIHI_RUN_UID に 0（root）は指定できない'
[ -n "$run_gid" ] || die 'KEIHI_RUN_GID に 0（root）は指定できない'

mkdir -p "$KEIHI_DATA_DIR"
# 所有者が違うものだけを毎回直す（root が後から置いたトークンなども直る）。-xdev で下の別のマウントを越えず、-h でリンクを辿らない。
# 直せない（unprivileged の CT で、対応の無い uid の nobody に見えるファイルなど）なら起動しない。
find "$KEIHI_DATA_DIR" -xdev \( ! -user "$run_uid" -o ! -group "$run_gid" \) -exec chown -h "$run_uid:$run_gid" {} + 2>/dev/null ||
  die "$KEIHI_DATA_DIR の中の所有者を $run_uid:$run_gid にそろえられない（CT から nobody に見えるファイルが無いか確かめる）"
chmod 0700 "$KEIHI_DATA_DIR"

if [ -z "${HOME:-}" ] || [ "$HOME" = /root ]; then
  HOME=/tmp
  export HOME
fi

exec setpriv --reuid="$run_uid" --regid="$run_gid" --clear-groups --no-new-privs -- "$@"
