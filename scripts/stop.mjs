import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const PIDS_FILE = path.join(DATA_DIR, 'vtt.pids.json');

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killTree(pid, label) {
  if (!pid || typeof pid !== 'number') return false;
  try {
    if (process.platform === 'win32') {
      // Attempt graceful shutdown first so SQLite can flush and checkpoint WAL
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T'], {
          stdio: 'ignore',
        });
      } catch {
        // fall through to forced termination
      }
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline && isPidAlive(pid)) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
      if (isPidAlive(pid)) {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
        });
      }
    } else {
      process.kill(-pid, 'SIGTERM');
    }
    console.log(`Stopped ${label} (PID ${pid})`);
    return true;
  } catch {
    return false;
  }
}

if (!fs.existsSync(PIDS_FILE)) {
  console.log('No PID file found (data/vtt.pids.json). Nothing to stop.');
  process.exit(0);
}

try {
  const pids = JSON.parse(fs.readFileSync(PIDS_FILE, 'utf8'));
  const stoppedServer = killTree(pids.serverPid, 'SQLite + WS Server');
  const stoppedVite = killTree(pids.vitePid, 'Vite Dev Server');
  if (!stoppedServer && !stoppedVite) {
    console.log('Processes were not running.');
  }
} catch (err) {
  console.warn('Could not parse PID file:', err);
} finally {
  fs.rmSync(PIDS_FILE, { force: true });
}
