-- freee 側の口座の自動連携の状態を sync_status に足す（issue #106）。銀行の同期（src/bank/sync.ts）が walletables の応答から毎回書く。
-- remote_sync_status は walletables?with_sync_status=true の sync_status（success / disabled / syncing / token_refresh_error /
-- unsupported / other_error。それ以外の値も入りうる）、remote_last_synced_at は with_last_synced_at=true の last_synced_at
-- （freee が口座を最後に取得できた日時、ISO 8601）。freee が返さなければ NULL で上書きする。
-- remote_checked_at はこの 2 つを最後に書いた時刻。walletable と対応しない口座（CSV の口座など）は 3 列とも NULL のまま。
ALTER TABLE sync_status ADD COLUMN remote_sync_status TEXT;
ALTER TABLE sync_status ADD COLUMN remote_last_synced_at TEXT;
ALTER TABLE sync_status ADD COLUMN remote_checked_at TEXT;
