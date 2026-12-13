import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
const { app, utilityProcess } = electron;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MAX_LOGS = 250;
const BOOT_TIMEOUT_MS = 18_000;
const MAX_AUTO_RESTARTS = 3;

function resolveLoginShellPath() {
  if (process.platform === 'win32') return process.env.PATH || '';
  const shell = process.env.SHELL || '/bin/zsh';
  try {
    const out = execFileSync(shell, ['-lc', 'printf %s "$PATH"'], {
      encoding: 'utf8',
      timeout: 2500,
    });
    if (out && out.trim()) return out.trim();
  } catch {
    // Fallback to inherited PATH
  }
  return process.env.PATH || '';
}

export function resolveHubSourceDir() {
  const candidates = [
    process.env.KURO_HUB_SOURCE_DIR,
    process.resourcesPath ? path.join(process.resourcesPath, 'hub') : '',
    path.resolve(__dirname, '../../staged-hub'),
    path.resolve(__dirname, '../../..'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'server', 'index.mjs'))) {
      return dir;
    }
  }
  return '';
}

function resolveWorkerScriptPath() {
  const raw = path.resolve(__dirname, '../worker/hub-worker.mjs');
  if (raw.includes('app.asar')) {
    const unpacked = raw.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) return unpacked;
  }
  return raw;
}

export class LocalServerManager extends EventEmitter {
  constructor({ userDataDir }) {
    super();
    this.userDataDir = userDataDir;
    this.dataDir = path.join(userDataDir, 'data');
    this.extensionsDir = path.join(userDataDir, 'extensions');
    this.workerScript = resolveWorkerScriptPath();
    this.proc = null;
    this.status = 'stopped'; // stopped | starting | running | crashed | error
    this.info = null;
    this.lastError = '';
    this.logs = [];
    this.restartCount = 0;
    this.intentionalStop = false;
    this._startPromise = null;
    this._loginPath = null;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.extensionsDir, { recursive: true });
  }

  _pushLog(level, text) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);
    for (const line of lines) {
      this.logs.push({
        at: new Date().toISOString(),
        level,
        text: line.slice(0, 600),
      });
    }
    if (this.logs.length > MAX_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_LOGS);
    }
    this.emit('log', this.logs[this.logs.length - 1]);
  }

  getState() {
    return {
      status: this.status,
      info: this.info ? { ...this.info } : null,
      lastError: this.lastError,
      restartCount: this.restartCount,
      dataDir: this.dataDir,
      extensionsDir: this.extensionsDir,
      hubSourceDir: resolveHubSourceDir(),
      logs: this.logs.slice(-80),
    };
  }

  async ensureStarted({ forceRestart = false } = {}) {
    if (forceRestart) {
      await this.stop();
      this.restartCount = 0;
    }
    if (this.status === 'running' && this.info?.url) {
      return this.info;
    }
    if (this._startPromise) {
      return this._startPromise;
    }
    this._startPromise = this._spawnWorker().finally(() => {
      this._startPromise = null;
    });
    return this._startPromise;
  }

  _spawnWorker() {
    return new Promise((resolve, reject) => {
      const hubSourceDir = resolveHubSourceDir();
      if (!hubSourceDir) {
        const msg =
          '未找到 Kuro Hub 服务端源码目录。请设置环境变量 KURO_HUB_SOURCE_DIR 或运行 npm run stage:hub。';
        this.status = 'error';
        this.lastError = msg;
        this._pushLog('error', msg);
        this.emit('state', this.getState());
        reject(new Error(msg));
        return;
      }

      if (this._loginPath === null) {
        this._loginPath = resolveLoginShellPath();
      }

      this.intentionalStop = false;
      this.status = 'starting';
      this.lastError = '';
      this._pushLog('info', `正在通过 Electron 内置 Node ${process.versions.node} 启动本地 Kuro Hub…`);
      this.emit('state', this.getState());

      let settled = false;
      const env = {
        ...process.env,
        PATH: this._loginPath || process.env.PATH || '',
        KURO_HUB_DIR: hubSourceDir,
        DATA_DIR: this.dataDir,
        KURO_EXTENSIONS_DIR: this.extensionsDir,
        HOST: '127.0.0.1',
        PORT: '0',
        DEMO_MODE: 'false',
      };

      const child = utilityProcess.fork(this.workerScript, [], {
        serviceName: 'Kuro Hub Local Backend',
        stdio: 'pipe',
        env,
      });
      this.proc = child;

      const bootTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const msg = `本地 Kuro Hub 启动超时（>${BOOT_TIMEOUT_MS / 1000}s）`;
        this.status = 'error';
        this.lastError = msg;
        this._pushLog('error', msg);
        try {
          child.kill();
        } catch {
          // ignore
        }
        this.emit('state', this.getState());
        reject(new Error(msg));
      }, BOOT_TIMEOUT_MS);

      child.stdout?.on('data', (chunk) => this._pushLog('stdout', chunk.toString('utf8')));
      child.stderr?.on('data', (chunk) => this._pushLog('stderr', chunk.toString('utf8')));

      child.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          clearTimeout(bootTimer);
          this.status = 'running';
          this.info = msg;
          this.lastError = '';
          this.restartCount = 0;
          this._pushLog(
            'info',
            `本地后端已就绪：${msg.url} (Node ${msg.nodeVersion}, sqlite=${msg.sqliteAvailable}, ${msg.bootMs}ms)`
          );
          this.emit('state', this.getState());
          if (!settled) {
            settled = true;
            resolve(msg);
          }
        } else if (msg.type === 'error') {
          this.lastError = msg.message || '本地后端报错';
          this._pushLog('error', `[${msg.stage || 'worker'}] ${this.lastError}`);
          if (!settled) {
            clearTimeout(bootTimer);
            settled = true;
            this.status = 'error';
            this.emit('state', this.getState());
            reject(new Error(this.lastError));
          }
        }
      });

      child.on('exit', (code) => {
        clearTimeout(bootTimer);
        if (this.proc === child) {
          this.proc = null;
        }
        const wasRunning = this.status === 'running';
        if (this.intentionalStop) {
          this.status = 'stopped';
          this.info = null;
          this._pushLog('info', `本地后端已优雅停止 (code=${code})`);
          this.emit('state', this.getState());
          return;
        }

        const msg = this.lastError || `本地后端进程异常退出 (exitCode=${code})`;
        this.lastError = msg;
        this.info = null;
        this.status = 'crashed';
        this._pushLog('error', msg);
        this.emit('state', this.getState());

        if (!settled) {
          settled = true;
          reject(new Error(msg));
          return;
        }

        if (wasRunning && this.restartCount < MAX_AUTO_RESTARTS && !app.isQuitting) {
          this.restartCount += 1;
          const delayMs = 1200 * this.restartCount;
          this._pushLog(
            'warn',
            `检测到本地后端崩溃，将在 ${Math.round(delayMs / 1000)}s 后第 ${this.restartCount}/${MAX_AUTO_RESTARTS} 次自动拉起…`
          );
          this.emit('crashed', { message: msg, willRetry: true, restartCount: this.restartCount });
          setTimeout(() => {
            if (this.intentionalStop || app.isQuitting) return;
            this.ensureStarted().catch(() => {});
          }, delayMs);
        } else {
          this.emit('crashed', { message: msg, willRetry: false, restartCount: this.restartCount });
        }
      });
    });
  }

  async stop() {
    this.intentionalStop = true;
    const child = this.proc;
    if (!child) {
      this.status = 'stopped';
      this.info = null;
      this.emit('state', this.getState());
      return;
    }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        this.proc = null;
        this.status = 'stopped';
        this.info = null;
        this.emit('state', this.getState());
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish();
      }, 4000);
      child.once('exit', finish);
      try {
        child.postMessage({ type: 'stop' });
      } catch {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish();
      }
    });
  }
}
