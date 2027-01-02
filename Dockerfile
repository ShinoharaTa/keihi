# syntax=docker/dockerfile:1
# keihi のコンテナイメージ（手順は DEPLOYMENT.md）。
# サーバーと worker は Node の型ストリップで .ts をそのまま実行するので、ビルドするのは PWA だけ。
ARG NODE_IMAGE=node:24.20.0-bookworm-slim

# --- PWA のビルド（dev 依存込み） ---
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY tools/dev ./tools/dev
# PWA は src/ の一部（税率の表など）を import する
COPY src ./src
COPY pwa ./pwa
RUN npm run build

# --- 実行時の依存だけ（sharp のネイティブバイナリを含む） ---
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# --- 実行イメージ ---
FROM ${NODE_IMAGE} AS runtime
# curl はヘルスチェック用（Docker の HEALTHCHECK と、Proxmox の pct exec から叩くとき）。
# setpriv（util-linux）は起動スクリプトが root から KEIHI_RUN_UID に切り替えるのに使う。無ければビルドを止める。
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates restic \
 && rm -rf /var/lib/apt/lists/* \
 && command -v setpriv >/dev/null
WORKDIR /app
ENV NODE_ENV=production \
    APP_ENV=production \
    LOG_FORMAT=json \
    LOG_LEVEL=info \
    KEIHI_CONFIG_DIR=/config \
    KEIHI_DATA_DIR=/data \
    KEIHI_BIND_HOST=0.0.0.0 \
    KEIHI_WORKER_MODE=spawn \
    KEIHI_BACKUP_SCHEDULE=03:30 \
    KEIHI_MIGRATE_ON_START=1
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY tools/backup ./tools/backup
COPY src ./src
COPY --from=build /app/pwa/dist ./pwa/dist
COPY --chmod=0755 deploy/container/entrypoint.sh /usr/local/bin/keihi-entrypoint
# /data が永続化の対象（SQLite・原本・OAuth のトークン）。所有者とモードは起動スクリプトがそろえる（root で起動したとき）。
# ここでの chown は docker run --user 1000:1000 で名前付きボリュームを初めて付けるとき用（Proxmox の mount point には効かない）。
RUN mkdir -p /data /config && chown node:node /data
# USER は置かない。root で起動し、起動スクリプトが KEIHI_RUN_UID（既定 1000 = node）に切り替える（Proxmox は User を使わないので、Docker でも同じ経路にする）。
VOLUME ["/data"]
EXPOSE 8795
# Docker で動かすとき用。Proxmox は使わない。
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${KEIHI_WEB_PORT:-8795}/health/ready" || exit 1
STOPSIGNAL SIGTERM
# 起動スクリプトも node も exec で置き換わる（node が PID 1 で SIGTERM を受ける）
ENTRYPOINT ["/usr/local/bin/keihi-entrypoint"]
CMD ["node", "src/web/main.ts"]
