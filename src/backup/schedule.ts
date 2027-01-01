// 常駐する web からコンテナの CLI を起動する。短命の worker にはタイマーを置かない。
import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/index.ts';
import type { Logger } from '../log.ts';
import { readResticSecrets } from './settings.ts';

const DAY = 86_400_000;
const JST = 9 * 3_600_000;

export function scheduleMinute(value = '03:30'): number | null {
  if (value === 'off') return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('KEIHI_BACKUP_SCHEDULE は HH:MM または off で指定する');
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

export function nextBackup(now: number, minute: number): number {
  const today = Math.floor((now + JST) / DAY) * DAY - JST + minute * 60_000;
  return today > now ? today : today + DAY;
}

export function drillDue(db: Db, now = Date.now(), log?: Pick<Logger, 'warn'>): boolean {
  const local = new Date(now + JST);
  const start = Date.UTC(local.getUTCFullYear(), Math.floor(local.getUTCMonth() / 3) * 3, 1) - JST;
  if (db.prepare(`SELECT 1 FROM audit_log WHERE action = 'backup.drill'
    AND ts >= ? AND json_extract(payload_json, '$.ok') = 1 LIMIT 1`).get(new Date(start).toISOString())) return false;

  // 前四半期の残存分も対象。調査用の復元先は自動削除しない。
  const last = db.prepare(`SELECT json_extract(payload_json, '$.kept_target') AS target
    FROM audit_log WHERE action = 'backup.drill' AND json_extract(payload_json, '$.ok') = 0
    AND json_extract(payload_json, '$.kept_target') IS NOT NULL ORDER BY seq DESC LIMIT 1`).get();
  if (typeof last?.target === 'string' && lstatSync(last.target, { throwIfNoEntry: false })) {
    log?.warn('backup: 前回の復元先が残っているためリストア訓練を見送る。audit_log の kept_target を確認する');
    return false;
  }
  return true;
}

type Task = 'run' | 'drill';

type Exit = { code: number | null; signal: NodeJS.Signals | null };

export function backupCycle(run: (task: Task) => Promise<Exit>, due: () => boolean, log: Pick<Logger, 'info' | 'error'>) {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    let task: Task = 'run';
    try {
      for (task of ['run', 'drill'] as const) {
        if (task === 'drill' && !due()) break;
        const { code, signal } = await run(task);
        if (code !== 0) return log.error('backup: 失敗', { task, code, signal });
        log.info('backup: 成功', { task });
      }
    } catch {
      log.error('backup: 実行エラー', { task });
    } finally {
      busy = false;
    }
  };
}

export function startBackupSchedule(db: Db, cfg: { configDir: string; dataDir: string }, log: Logger, env = process.env) {
  let timer: NodeJS.Timeout | undefined;
  let pid: number | undefined;
  let stopped = false;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    if (pid) {
      try {
        process.kill(-pid, 'SIGTERM'); // CLI とその配下の restic
      } catch {
        // 終了済み
      }
    }
  };
  try {
    const minute = scheduleMinute(env.KEIHI_BACKUP_SCHEDULE);
    if (minute === null) {
      log.info('backup: 定期実行は無効（KEIHI_BACKUP_SCHEDULE=off）');
      return stop;
    }
    if (!readResticSecrets(path.join(cfg.configDir, 'secrets.env'), env).RESTIC_REPOSITORY) {
      if (env.RESTIC_REPOSITORY) {
        log.warn('backup: 定期実行は無効。環境変数より優先される secrets.env に RESTIC_REPOSITORY がない');
      } else {
        log.info('backup: 定期実行は無効（RESTIC_REPOSITORY 未設定）');
      }
      return stop;
    }
    const cycle = backupCycle((task) => new Promise<Exit>((resolve, reject) => {
      const script = path.resolve(import.meta.dirname, '../../tools/backup', task + '.ts');
      const child = spawn(process.execPath, [script, '--config-dir', cfg.configDir, '--data-dir', cfg.dataDir], {
        env, detached: true, stdio: 'ignore',
      });
      pid = child.pid;
      child.once('error', reject);
      child.once('close', (code, signal) => {
        pid = undefined;
        resolve({ code, signal });
      });
    }), () => !stopped && drillDue(db, Date.now(), log), log);
    const arm = () => {
      const now = Date.now();
      const next = nextBackup(now, minute);
      timer = setTimeout(() => {
        arm();
        void cycle();
      }, next - now);
      timer.unref();
      return new Date(next).toISOString();
    };
    log.info('backup: 定期実行は有効', { nextRunAt: arm() });
  } catch {
    log.error('backup: 定期実行を開始できない。secrets.env と KEIHI_BACKUP_SCHEDULE を確認する');
  }
  return stop;
}
