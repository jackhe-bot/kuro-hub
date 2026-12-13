import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const stagedDir = path.join(projectRoot, 'staged-hub');

const sourceCandidates = [
  process.env.KURO_HUB_SOURCE_DIR,
  path.resolve(projectRoot, '..'),
  path.resolve(projectRoot, '../../20261128-032210-homenet-hub-9a4b/homenet-hub'),
].filter(Boolean);

const sourceDir = sourceCandidates.find((d) => fs.existsSync(path.join(d, 'server', 'index.mjs')));
if (!sourceDir) {
  console.error('[stage-hub] 无法找到 Kuro Hub 源码目录，请通过 KURO_HUB_SOURCE_DIR 指定。');
  process.exit(1);
}

// Refresh asset-manifest.json if build-assets.mjs exists in source repo
const assetBuilder = path.join(sourceDir, 'scripts', 'build-assets.mjs');
if (fs.existsSync(assetBuilder)) {
  try {
    execFileSync(process.execPath, [assetBuilder], { cwd: sourceDir, stdio: 'inherit' });
  } catch (err) {
    console.warn('[stage-hub] build-assets.mjs 执行失败，继续使用现有静态资源:', err.message);
  }
}

const INCLUDE_ENTRIES = ['package.json', 'core', 'server', 'plugins', 'public', 'scripts'];
const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'tests', 'desktop', 'dist', 'staged-hub', '.smoke-userdata']);

fs.rmSync(stagedDir, { recursive: true, force: true });
fs.mkdirSync(stagedDir, { recursive: true });

let fileCount = 0;
let totalBytes = 0;

function copyRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      copyRecursive(path.join(src, entry.name), path.join(dst, entry.name));
    }
  } else {
    fs.copyFileSync(src, dst);
    fileCount += 1;
    totalBytes += stat.size;
  }
}

for (const entry of INCLUDE_ENTRIES) {
  const srcPath = path.join(sourceDir, entry);
  if (fs.existsSync(srcPath)) {
    copyRecursive(srcPath, path.join(stagedDir, entry));
  }
}

console.log(
  `[stage-hub] 已将 Kuro Hub 打包暂存至 ${stagedDir}（来源：${sourceDir}，共 ${fileCount} 个文件，${(totalBytes / 1024 / 1024).toFixed(2)} MB）`
);
