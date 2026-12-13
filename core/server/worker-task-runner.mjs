/**
 * Kuro Hub Core Microkernel — Worker Thread Task Runner
 *
 * Executed inside `node:worker_threads` workers managed by `worker-pool.mjs`.
 * Supports built-in CPU/IO offload tasks with zero external dependencies:
 *   - `sha256`
 *   - `gzip`
 *   - `gunzip`
 *   - `json_parse_summary`
 *   - `sqlite_readonly_query`
 */

import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { parentPort } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';

const READONLY_SQL_START_RE = /^(?:SELECT|WITH|PRAGMA|EXPLAIN)\b/i;

function toBuffer(input, encoding = 'utf8') {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return Buffer.from(input);
  }
  if (typeof input === 'string') {
    return Buffer.from(input, encoding);
  }
  throw new TypeError('Expected string, Buffer, Uint8Array, or ArrayBuffer payload');
}

function unwrapBinaryPayload(payload) {
  if (
    typeof payload === 'string' ||
    Buffer.isBuffer(payload) ||
    payload instanceof Uint8Array ||
    payload instanceof ArrayBuffer
  ) {
    return { raw: payload, opts: {} };
  }
  if (payload && typeof payload === 'object') {
    const raw = payload.data !== undefined ? payload.data : payload.input;
    return { raw, opts: payload };
  }
  throw new TypeError('Invalid task payload');
}

function stripLeadingSqlComments(sql) {
  let s = String(sql || '').trim();
  while (s.length > 0) {
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl === -1 ? '' : s.slice(nl + 1).trim();
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/');
      s = end === -1 ? '' : s.slice(end + 2).trim();
    } else {
      break;
    }
  }
  return s;
}

function analyzeJsonTree(root, maxNodes = 50000) {
  let maxDepth = 0;
  let nodeCount = 0;
  let truncated = false;

  const stack = [{ value: root, depth: 1 }];
  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    nodeCount += 1;
    if (depth > maxDepth) maxDepth = depth;
    if (nodeCount >= maxNodes) {
      truncated = true;
      break;
    }
    if (value && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          stack.push({ value: value[i], depth: depth + 1 });
        }
      } else {
        const vals = Object.values(value);
        for (let i = 0; i < vals.length; i += 1) {
          stack.push({ value: vals[i], depth: depth + 1 });
        }
      }
    }
  }

  return { maxDepth, nodeCount, truncated };
}

function normalizeSqliteRow(row) {
  if (!row || typeof row !== 'object') return row;
  return { ...row };
}

export const WORKER_TASKS = {
  sha256(payload) {
    const { raw, opts } = unwrapBinaryPayload(payload);
    const encoding = typeof opts.encoding === 'string' ? opts.encoding : 'utf8';
    const outputEncoding = typeof opts.outputEncoding === 'string' ? opts.outputEncoding : 'hex';
    const buf = toBuffer(raw, encoding);
    const hash = crypto.createHash('sha256').update(buf).digest(outputEncoding);
    return {
      hash,
      algorithm: 'sha256',
      byteLength: buf.byteLength,
    };
  },

  gzip(payload) {
    const { raw, opts } = unwrapBinaryPayload(payload);
    const encoding = typeof opts.encoding === 'string' ? opts.encoding : 'utf8';
    const buf = toBuffer(raw, encoding);
    const zlibOpts = {};
    if (Number.isInteger(opts.level) && opts.level >= 0 && opts.level <= 9) {
      zlibOpts.level = opts.level;
    }
    const compressed = zlib.gzipSync(buf, zlibOpts);
    return {
      data: new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength),
      originalBytes: buf.byteLength,
      compressedBytes: compressed.byteLength,
    };
  },

  gunzip(payload) {
    const { raw, opts } = unwrapBinaryPayload(payload);
    const encoding = typeof opts.encoding === 'string' ? opts.encoding : 'base64';
    const buf = toBuffer(raw, encoding);
    const decompressed = zlib.gunzipSync(buf);
    const out = {
      data: new Uint8Array(decompressed.buffer, decompressed.byteOffset, decompressed.byteLength),
      byteLength: decompressed.byteLength,
    };
    if (opts.asText) {
      out.text = decompressed.toString(typeof opts.textEncoding === 'string' ? opts.textEncoding : 'utf8');
    }
    return out;
  },

  json_parse_summary(payload) {
    let text = '';
    let maxKeys = 50;
    if (typeof payload === 'string') {
      text = payload;
    } else if (Buffer.isBuffer(payload) || payload instanceof Uint8Array || payload instanceof ArrayBuffer) {
      text = toBuffer(payload).toString('utf8');
    } else if (payload && typeof payload === 'object') {
      const raw = payload.text ?? payload.data ?? payload.input;
      text = typeof raw === 'string' ? raw : toBuffer(raw).toString('utf8');
      if (Number.isInteger(payload.maxKeys) && payload.maxKeys > 0) {
        maxKeys = payload.maxKeys;
      }
    } else {
      throw new TypeError('json_parse_summary requires a JSON string, binary buffer, or { text }');
    }

    const sizeBytes = Buffer.byteLength(text, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return {
        valid: false,
        sizeBytes,
        error: String(err?.message || err),
      };
    }

    const rootType = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
    const isPlainObject = rootType === 'object';
    const allKeys = isPlainObject ? Object.keys(parsed) : [];
    const { maxDepth, nodeCount, truncated } = analyzeJsonTree(parsed);

    return {
      valid: true,
      rootType,
      sizeBytes,
      topLevelKeys: allKeys.slice(0, maxKeys),
      keyCount: isPlainObject ? allKeys.length : 0,
      arrayLength: rootType === 'array' ? parsed.length : null,
      maxDepth,
      nodeCount,
      truncated,
    };
  },

  sqlite_readonly_query(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new TypeError('sqlite_readonly_query requires an options object { dbPath, sql, params? }');
    }
    const dbPath = String(payload.dbPath ?? '').trim();
    const sql = String(payload.sql ?? '').trim();
    if (!dbPath) {
      throw new Error('sqlite_readonly_query requires a non-empty dbPath');
    }
    if (!sql) {
      throw new Error('sqlite_readonly_query requires a non-empty sql query');
    }

    const leading = stripLeadingSqlComments(sql);
    if (!READONLY_SQL_START_RE.test(leading)) {
      throw new Error('sqlite_readonly_query only permits read-only SQL (SELECT/WITH/PRAGMA/EXPLAIN)');
    }

    const mode = payload.mode === 'get' ? 'get' : 'all';
    const maxRows = Number.isInteger(payload.maxRows) && payload.maxRows > 0 ? payload.maxRows : 5000;
    const timeout = Math.max(100, Number(payload.timeoutMs) || 5000);
    const params = payload.params;

    const startedAt = Date.now();
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout });
    try {
      const stmt = db.prepare(sql);
      if (mode === 'get') {
        let row;
        if (Array.isArray(params)) {
          row = stmt.get(...params);
        } else if (params && typeof params === 'object') {
          row = stmt.get(params);
        } else {
          row = stmt.get();
        }
        const normalized = row ? normalizeSqliteRow(row) : null;
        return {
          row: normalized,
          rows: normalized ? [normalized] : [],
          rowCount: normalized ? 1 : 0,
          truncated: false,
          durationMs: Math.max(0, Date.now() - startedAt),
        };
      }

      let rawRows;
      if (Array.isArray(params)) {
        rawRows = stmt.all(...params);
      } else if (params && typeof params === 'object') {
        rawRows = stmt.all(params);
      } else {
        rawRows = stmt.all();
      }

      const truncated = rawRows.length > maxRows;
      const sliced = truncated ? rawRows.slice(0, maxRows) : rawRows;
      const rows = sliced.map(normalizeSqliteRow);

      return {
        rows,
        rowCount: rows.length,
        truncated,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    } finally {
      try {
        db.close();
      } catch {
        // ignore close error
      }
    }
  },
};

export async function runWorkerTask(taskType, payload) {
  const handler = WORKER_TASKS[taskType];
  if (typeof handler !== 'function') {
    const err = new Error(`Unknown worker task type: "${taskType}"`);
    err.code = 'ERR_UNKNOWN_TASK';
    throw err;
  }
  return handler(payload);
}

if (parentPort) {
  parentPort.on('message', async (msg) => {
    const { id, taskType, payload } = msg || {};
    try {
      const result = await runWorkerTask(taskType, payload);
      parentPort.postMessage({ id, ok: true, result });
    } catch (err) {
      parentPort.postMessage({
        id,
        ok: false,
        error: {
          name: err?.name || 'Error',
          message: String(err?.message || err),
          code: err?.code || undefined,
        },
      });
    }
  });
}
