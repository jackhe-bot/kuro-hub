import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function post(msg) {
  if (process.parentPort) {
    process.parentPort.postMessage(msg);
  }
}

let hubApp = null;
let shuttingDown = false;

async function gracefulStop(reason = 'shutdown') {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    if (hubApp && typeof hubApp.stop === 'function') {
      await hubApp.stop();
    }
    post({ type: 'stopped', reason });
  } catch (err) {
    post({ type: 'error', stage: 'stop', message: err?.message || String(err) });
  } finally {
    process.exit(0);
  }
}

async function boot() {
  const startedAt = Date.now();
  const hubDir = process.env.KURO_HUB_DIR;
  const dataDir = process.env.DATA_DIR;
  const extensionsDir = process.env.KURO_EXTENSIONS_DIR;

  if (!hubDir || !fs.existsSync(path.join(hubDir, 'server', 'index.mjs'))) {
    throw new Error(`无效的 Kuro Hub 源码目录: ${hubDir || '(empty)'}`);
  }

  fs.mkdirSync(dataDir, { recursive: true });
  if (extensionsDir) {
    fs.mkdirSync(extensionsDir, { recursive: true });
  }

  // Verify built-in node:sqlite works in Electron's embedded Node 24 runtime
  const sqliteMod = await import('node:sqlite');
  const sqliteAvailable = typeof sqliteMod.DatabaseSync === 'function';
  if (!sqliteAvailable) {
    throw new Error('当前运行时缺少 node:sqlite DatabaseSync 支持');
  }

  // Verify external extensions directory dynamic ESM import capability if any test/user plugin exists
  const hubEntryUrl = pathToFileURL(path.join(hubDir, 'server', 'index.mjs')).href;
  const { createApp } = await import(hubEntryUrl);

  const port = Number.parseInt(process.env.PORT || '0', 10);
  hubApp = createApp({
    skipDotEnv: true,
    host: '127.0.0.1',
    port: Number.isFinite(port) ? port : 0,
    dataDir,
    env: {
      HOST: '127.0.0.1',
      PORT: String(Number.isFinite(port) ? port : 0),
      DATA_DIR: dataDir,
      KURO_EXTENSIONS_DIR: extensionsDir || '',
      DEMO_MODE: 'false',
    },
  });

  const addr = await hubApp.start();
  const actualPort = addr.port;
  const url = `http://127.0.0.1:${actualPort}`;

  post({
    type: 'ready',
    url,
    host: addr.host,
    port: actualPort,
    pid: process.pid,
    nodeVersion: process.versions.node,
    sqliteAvailable,
    bootMs: Date.now() - startedAt,
    version: hubApp.config?.version || '1.0.0',
    setupRequired: Boolean(hubApp.auth?.isSetupRequired?.()),
    dataDir,
    extensionsDir,
  });
}

if (process.parentPort) {
  process.parentPort.on('message', (event) => {
    const data = event?.data || {};
    if (data.type === 'stop') {
      gracefulStop('parent-request');
    }
  });
}

process.on('SIGTERM', () => gracefulStop('SIGTERM'));
process.on('SIGINT', () => gracefulStop('SIGINT'));
process.on('uncaughtException', (err) => {
  post({
    type: 'error',
    stage: 'uncaughtException',
    message: err?.stack || err?.message || String(err),
  });
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  post({
    type: 'error',
    stage: 'unhandledRejection',
    message: reason instanceof Error ? reason.stack || reason.message : String(reason),
  });
});

boot().catch((err) => {
  post({
    type: 'error',
    stage: 'boot',
    message: err?.stack || err?.message || String(err),
  });
  process.exit(1);
});
