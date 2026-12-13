#!/usr/bin/env node
/**
 * Kuro Hub — Zero-Dependency Static Asset Manifest Builder
 *
 * Scans `public/` for `.js`, `.mjs`, `.css`, `.svg`, and `.webmanifest` files,
 * computes deterministic 8-char SHA-256 content hashes, and writes
 * `public/asset-manifest.json`.
 *
 * Usage:
 *   node scripts/build-assets.mjs
 *   node scripts/build-assets.mjs --public-dir ./public --out ./public/asset-manifest.json
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ASSET_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.svg', '.webmanifest']);
export const HASH_LENGTH = 8;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');

/**
 * Computes deterministic 8-char lowercase hex SHA-256 hash for a buffer or string.
 * @param {Buffer | string} content
 * @returns {string}
 */
export function computeContentHash(content) {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, HASH_LENGTH);
}

/**
 * Recursively scans `publicDir` and returns deterministic manifest entries and stats.
 * @param {string} publicDir
 * @returns {{ entries: Array<[string, string]>, bytesHashed: number, byExtension: Record<string, number> }}
 */
export function scanPublicAssets(publicDir) {
  const resolvedRoot = path.resolve(publicDir);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`Public directory does not exist: ${resolvedRoot}`);
  }

  const realRoot = fs.realpathSync(resolvedRoot);
  const entries = [];
  const byExtension = Object.create(null);
  let bytesHashed = 0;

  function walk(dirPath) {
    const dirEntries = fs.readdirSync(dirPath, { withFileTypes: true });
    dirEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of dirEntries) {
      if (entry.name.startsWith('.')) continue;

      const absPath = path.join(dirPath, entry.name);
      let realPath;
      try {
        realPath = fs.realpathSync(absPath);
      } catch {
        continue;
      }

      if (realPath !== realRoot && !realPath.startsWith(realRoot + path.sep)) {
        continue;
      }

      if (entry.isDirectory()) {
        walk(absPath);
        continue;
      }

      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (!ASSET_EXTENSIONS.has(ext)) continue;

      const relPosix = '/' + path.relative(resolvedRoot, absPath).split(path.sep).join('/');
      const buf = fs.readFileSync(absPath);
      bytesHashed += buf.length;
      byExtension[ext] = (byExtension[ext] || 0) + 1;
      entries.push([relPosix, computeContentHash(buf)]);
    }
  }

  walk(resolvedRoot);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  return { entries, bytesHashed, byExtension };
}

/**
 * Builds and optionally writes `asset-manifest.json`.
 *
 * @param {{ publicDir?: string, outFile?: string, write?: boolean, generatedAt?: string }} [options]
 */
export function buildAssetManifest(options = {}) {
  const startedAt = performance.now();
  const publicDir = path.resolve(options.publicDir || DEFAULT_PUBLIC_DIR);
  const outFile = path.resolve(options.outFile || path.join(publicDir, 'asset-manifest.json'));
  const shouldWrite = options.write !== false;

  const { entries, bytesHashed, byExtension } = scanPublicAssets(publicDir);
  const assets = Object.fromEntries(entries);
  const manifest = {
    generatedAt: options.generatedAt || new Date().toISOString(),
    totalFiles: entries.length,
    assets,
  };

  if (shouldWrite) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  return {
    manifest,
    outFile,
    bytesHashed,
    byExtension: { ...byExtension },
    durationMs,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--public-dir' && argv[i + 1]) {
      opts.publicDir = argv[++i];
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outFile = argv[++i];
    }
  }
  return opts;
}

const isDirectMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = buildAssetManifest(opts);
  const extSummary = Object.entries(result.byExtension)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ext, count]) => `${ext}:${count}`)
    .join(', ');
  const kb = (result.bytesHashed / 1024).toFixed(1);
  console.log(
    `[build-assets] Generated ${path.relative(process.cwd(), result.outFile) || result.outFile} — ${result.manifest.totalFiles} files (${extSummary || 'none'}), ${kb} KB hashed in ${result.durationMs}ms`
  );
}
