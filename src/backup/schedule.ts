// 常駐する web からコンテナの CLI を起動する。短命の worker にはタイマーを置かない。
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Db } from '../db/index.ts';
import type { Logger } from '../log.ts';
import { readResticSecrets } from './settings.ts';

const DAY = 86_400_000;
const JST = 9 * 3_600_000;

export function scheduleMinute(value = '03:30'): number | null {
  if (value === 'off') return null;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('KEIHI_BACKUP_SCHEDULE は HH:MM または off');
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

export function nextBackup(now: number, minute: number): number {
  const today = Math.floor((now + JST) / DAY) * DAY - JST + minute * 60_000;
  return today > now ? today : today + DAY;
}

export function drillDue(db: Db, now = Date.now()): boolean {
  const local = new Date(now + JST);
  const start = Date.UTC(local.getUTCFullYear(), Math.floor(local.getUTCMonth() / 3) * 3, 1) - JST;
  return !db.prepare(`SELECT 1 FROM audit_log WHERE action = 'backup.drill'
    AND ts >= ? AND json_extract(payload_json, '$.ok') = 1 LIMIT 1`).get(new Date(start).toISOString());
}

type Task = 'run' | 'drill';

export function backupCycle(run: (task: Task) => Promise<boolean>, due: () => boolean, log: Pick<Logger, 'info' | 'error'>) {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    let task: Task = 'run';
    try {
      if (!(await run(task))) return log.error('backup: 失敗', { task });
      log.info('backup: 成功', { task });
      task = 'drill';
      if (due()) {
        if (!(await run(task))) return log.error('backup: 失敗', { task });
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
    if (env.KEIHI_BACKUP_SCHEDULE === 'off' || !readResticSecrets(path.join(cfg.configDir, 'secrets.env'), env).RESTIC_REPOSITORY) return stop;
    const minute = scheduleMinute(env.KEIHI_BACKUP_SCHEDULE);
    if (minute === null) return stop;
    const cycle = backupCycle((task) => new Promise<boolean>((resolve, reject) => {
      const script = path.resolve(import.meta.dirname, '../../tools/backup', task + '.ts');
      const child = spawn(process.execPath, [script, '--config-dir', cfg.configDir, '--data-dir', cfg.dataDir], {
        env, detached: true, stdio: 'ignore',
      });
      pid = child.pid;
      child.once('error', reject);
      child.once('close', (code) => {
        pid = undefined;
        resolve(code === 0);
      });
    }), () => !stopped && drillDue(db), log);
    const arm = () => {
      const now = Date.now();
      timer = setTimeout(() => {
        arm();
        void cycle();
      }, nextBackup(now, minute) - now);
      timer.unref();
    };
    arm();
  } catch {
    log.error('backup: 定期実行を開始できない。secrets.env と KEIHI_BACKUP_SCHEDULE を確認');
  }
  return stop;
}
