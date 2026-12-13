import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgPath = path.resolve(__dirname, '../package.json');

const rawTag = String(process.argv[2] || process.env.GITHUB_REF_NAME || '').trim();
const version = rawTag.replace(/^(desktop-)?v/i, '');

if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.log(`[sync-version] Skip non-semver tag: "${rawTag}"`);
  process.exit(0);
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const prev = pkg.version;
pkg.version = version;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
console.log(`[sync-version] Synced desktop/package.json version: ${prev} -> ${version} (from tag "${rawTag}")`);
