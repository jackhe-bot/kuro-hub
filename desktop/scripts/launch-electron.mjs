import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBin = require('electron');

const env = { ...process.env };
// Prevent nested Electron host terminals (VS Code / T3 Code / Cursor) from forcing Node-only mode
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBin, ['.', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
