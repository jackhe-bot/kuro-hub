#!/usr/bin/env node
/**
 * HomeNet Hub — Zero-Dependency Stdio <-> Streamable HTTP MCP Bridge
 *
 * Specifically engineered for Machine 12 DSH (@deepseek-ai/dsh-mcp-client),
 * Hermes Agent, Codex CLI, and self-signed LAN TLS deployments:
 *   1. Defeats `scrubbedParentEnv` (/KEY|PASSWORD|SECRET|TOKEN/i) via
 *      `HOMENET_MCP_CRED` / `HOMENET_BEARER` / `--cred` / `--cred-file`.
 *   2. Dedicated per-bridge `https.Agent({ rejectUnauthorized })` for LAN self-signed certs.
 *   3. Sequential FIFO JSON-RPC forwarding preserving `Mcp-Session-Id` & stdout framing.
 */

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const SAFE_ROLE_ID_RE = /^[a-z0-9_-]{1,32}$/;

function parseCliArgs(argv) {
  const out = {
    url: '',
    cred: '',
    credFile: '',
    role: '',
    tlsInsecure: undefined,
    timeoutMs: undefined,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '');
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else if (arg === '--insecure' || arg === '--tls-insecure' || arg === '-k') {
      out.tlsInsecure = true;
    } else if (arg === '--strict-tls') {
      out.tlsInsecure = false;
    } else if (arg === '--url' && i + 1 < argv.length) {
      out.url = String(argv[++i] || '').trim();
    } else if (arg.startsWith('--url=')) {
      out.url = arg.slice(6).trim();
    } else if ((arg === '--cred' || arg === '--bearer') && i + 1 < argv.length) {
      out.cred = String(argv[++i] || '').trim();
    } else if (arg.startsWith('--cred=')) {
      out.cred = arg.slice(7).trim();
    } else if (arg.startsWith('--bearer=')) {
      out.cred = arg.slice(9).trim();
    } else if (arg === '--cred-file' && i + 1 < argv.length) {
      out.credFile = String(argv[++i] || '').trim();
    } else if (arg.startsWith('--cred-file=')) {
      out.credFile = arg.slice(12).trim();
    } else if (arg === '--role' && i + 1 < argv.length) {
      out.role = String(argv[++i] || '').trim();
    } else if (arg.startsWith('--role=')) {
      out.role = arg.slice(7).trim();
    } else if (arg === '--timeout-ms' && i + 1 < argv.length) {
      out.timeoutMs = Number.parseInt(String(argv[++i] || ''), 10);
    } else if (arg.startsWith('--timeout-ms=')) {
      out.timeoutMs = Number.parseInt(arg.slice(13), 10);
    }
  }
  return out;
}

function parseBoolEnv(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function resolveBridgeConfig() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    process.stderr.write(
      [
        'Usage: node homenet-mcp-stdio.mjs [options]',
        'Options:',
        '  --url <https://hub/api/mcp>   Target HomeNet Hub MCP endpoint (or env HOMENET_MCP_URL)',
        '  --cred <hm_mcp_...>           MCP credential (or scrub-safe env HOMENET_MCP_CRED / HOMENET_BEARER)',
        '  --cred-file <path>            Read MCP credential from file (or env HOMENET_CRED_FILE)',
        '  --role <roleId>               Role ID for X-Homenet-Role (or env HOMENET_MCP_ROLE / DSH_TASK_ROLE / DSH_ROLE)',
        '  --insecure / --strict-tls     Allow or reject self-signed TLS certificates (default: insecure=true)',
        '  --timeout-ms <ms>             Per-request HTTP timeout in milliseconds (default: 30000)',
        '',
      ].join('\n')
    );
    process.exit(0);
  }

  const rawUrl = (
    cli.url ||
    process.env.HOMENET_MCP_URL ||
    process.env.HOMENET_URL ||
    'http://127.0.0.1:8787/api/mcp'
  ).trim();

  let targetUrl;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    process.stderr.write(`[homenet-mcp-stdio] Invalid MCP URL: ${rawUrl}\n`);
    process.exit(2);
  }

  const credFilePath = (cli.credFile || process.env.HOMENET_CRED_FILE || '').trim();
  let fileCred = '';
  if (credFilePath) {
    try {
      fileCred = fs.readFileSync(credFilePath, 'utf8').trim();
    } catch (err) {
      process.stderr.write(`[homenet-mcp-stdio] Failed to read --cred-file "${credFilePath}": ${err.message}\n`);
      process.exit(2);
    }
  }

  const cred = (
    cli.cred ||
    fileCred ||
    process.env.HOMENET_MCP_CRED ||
    process.env.HOMENET_BEARER ||
    process.env.HOMENET_MCP_TOKEN ||
    ''
  ).trim();

  const rawRole = (
    cli.role ||
    process.env.HOMENET_MCP_ROLE ||
    process.env.DSH_TASK_ROLE ||
    process.env.DSH_ROLE ||
    ''
  )
    .trim()
    .toLowerCase();
  const role = SAFE_ROLE_ID_RE.test(rawRole) ? rawRole : '';

  const tlsInsecure =
    cli.tlsInsecure !== undefined
      ? cli.tlsInsecure
      : parseBoolEnv(process.env.HOMENET_TLS_INSECURE, true);

  const rawTimeout =
    cli.timeoutMs !== undefined
      ? cli.timeoutMs
      : Number.parseInt(String(process.env.HOMENET_MCP_TIMEOUT_MS || '30000'), 10);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(300_000, Math.max(1000, rawTimeout))
    : 30_000;

  return { targetUrl, cred, role, tlsInsecure, timeoutMs };
}

const bridgeCfg = resolveBridgeConfig();
const httpsAgent = new https.Agent({
  rejectUnauthorized: !bridgeCfg.tlsInsecure,
  keepAlive: true,
});
const httpAgent = new http.Agent({ keepAlive: true });

let mcpSessionId = '';
let outputFraming = 'newline'; // 'newline' | 'content-length'

function writeStdoutMessage(obj) {
  const json = JSON.stringify(obj);
  if (outputFraming === 'content-length') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function parseSsePayloads(sseText) {
  const results = [];
  const blocks = String(sseText || '').split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      const joined = dataLines.join('\n').trim();
      if (!joined) continue;
      try {
        results.push(JSON.parse(joined));
      } catch {
        // ignore non-JSON keepalive comments
      }
    }
  }
  return results;
}

function forwardJsonRpcToHttp(rpcPayload) {
  return new Promise((resolve) => {
    const bodyStr = JSON.stringify(rpcPayload);
    const isHttps = bridgeCfg.targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(bodyStr, 'utf8'),
      Accept: 'application/json, text/event-stream',
    };
    if (bridgeCfg.cred) {
      headers.Authorization = `Bearer ${bridgeCfg.cred}`;
      headers['X-Mcp-Token'] = bridgeCfg.cred;
    }
    if (bridgeCfg.role) {
      headers['X-Homenet-Role'] = bridgeCfg.role;
    }
    if (mcpSessionId) {
      headers['Mcp-Session-Id'] = mcpSessionId;
    }

    const req = transport.request(
      {
        protocol: bridgeCfg.targetUrl.protocol,
        hostname: bridgeCfg.targetUrl.hostname,
        port: bridgeCfg.targetUrl.port || (isHttps ? 443 : 80),
        path: `${bridgeCfg.targetUrl.pathname}${bridgeCfg.targetUrl.search}`,
        method: 'POST',
        headers,
        agent: isHttps ? httpsAgent : httpAgent,
      },
      (res) => {
        const sid = res.headers['mcp-session-id'];
        if (typeof sid === 'string' && sid.trim()) {
          mcpSessionId = sid.trim();
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const status = Number(res.statusCode || 500);
          const rawBody = Buffer.concat(chunks).toString('utf8').trim();
          const ctype = String(res.headers['content-type'] || '').toLowerCase();

          // 202 Accepted / 204 No Content (notifications) produce no stdout message
          if (status === 202 || status === 204 || !rawBody) {
            resolve();
            return;
          }

          if (status >= 200 && status < 300) {
            if (ctype.includes('text/event-stream')) {
              const events = parseSsePayloads(rawBody);
              for (const ev of events) {
                writeStdoutMessage(ev);
              }
              resolve();
              return;
            }

            try {
              const parsed = JSON.parse(rawBody);
              writeStdoutMessage(parsed);
            } catch {
              if (!Array.isArray(rpcPayload) && rpcPayload?.id !== undefined) {
                writeStdoutMessage({
                  jsonrpc: '2.0',
                  id: rpcPayload.id,
                  error: {
                    code: -32700,
                    message: 'Invalid JSON response from upstream MCP server',
                  },
                });
              }
            }
            resolve();
            return;
          }

          // Non-2xx HTTP status (e.g., 401/403/500): synthesize JSON-RPC error for request IDs
          let errDetail = rawBody.slice(0, 300);
          try {
            const parsedErr = JSON.parse(rawBody);
            if (parsedErr?.error) {
              if (parsedErr.jsonrpc === '2.0' && parsedErr.id !== undefined) {
                writeStdoutMessage(parsedErr);
                resolve();
                return;
              }
              errDetail =
                typeof parsedErr.error === 'string'
                  ? parsedErr.error
                  : parsedErr.error.message || JSON.stringify(parsedErr.error);
            }
          } catch {
            // keep raw excerpt
          }

          const emitErrFor = (msg) => {
            if (msg && typeof msg === 'object' && msg.id !== undefined) {
              writeStdoutMessage({
                jsonrpc: '2.0',
                id: msg.id,
                error: {
                  code: status === 401 || status === 403 ? -32001 : -32000,
                  message: `HomeNet MCP HTTP ${status}: ${errDetail || 'upstream error'}`,
                },
              });
            }
          };

          if (Array.isArray(rpcPayload)) {
            for (const item of rpcPayload) emitErrFor(item);
          } else {
            emitErrFor(rpcPayload);
          }
          resolve();
        });
      }
    );

    req.setTimeout(bridgeCfg.timeoutMs, () => {
      req.destroy(new Error(`Request timed out after ${bridgeCfg.timeoutMs}ms`));
    });

    req.on('error', (err) => {
      const emitNetErr = (msg) => {
        if (msg && typeof msg === 'object' && msg.id !== undefined) {
          writeStdoutMessage({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32002,
              message: `HomeNet MCP bridge network error: ${err?.message || 'connection failed'}`,
            },
          });
        }
      };
      if (Array.isArray(rpcPayload)) {
        for (const item of rpcPayload) emitNetErr(item);
      } else {
        emitNetErr(rpcPayload);
      }
      resolve();
    });

    req.write(bodyStr);
    req.end();
  });
}

// Sequential FIFO queue so initialize -> Mcp-Session-Id completes before subsequent calls
const messageQueue = [];
let processing = false;
let stdinEnded = false;

async function drainQueue() {
  if (processing) return;
  processing = true;
  while (messageQueue.length > 0) {
    const rawJsonText = messageQueue.shift();
    let parsed;
    try {
      parsed = JSON.parse(rawJsonText);
    } catch {
      writeStdoutMessage({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON on stdio' },
      });
      continue;
    }
    await forwardJsonRpcToHttp(parsed);
  }
  processing = false;
  if (stdinEnded && messageQueue.length === 0) {
    httpsAgent.destroy();
    httpAgent.destroy();
    process.exit(0);
  }
}

let rawBuffer = Buffer.alloc(0);

function consumeStdinBuffer() {
  while (rawBuffer.length > 0) {
    // Detect optional Content-Length header framing
    const asciiHead = rawBuffer.subarray(0, Math.min(rawBuffer.length, 64)).toString('utf8');
    if (/^Content-Length:\s*\d+/i.test(asciiHead)) {
      outputFraming = 'content-length';
      let sepIdx = rawBuffer.indexOf('\r\n\r\n');
      let sepLen = 4;
      if (sepIdx === -1) {
        sepIdx = rawBuffer.indexOf('\n\n');
        sepLen = 2;
      }
      if (sepIdx === -1) return; // wait for complete header
      const headerStr = rawBuffer.subarray(0, sepIdx).toString('utf8');
      const m = headerStr.match(/Content-Length:\s*(\d+)/i);
      const byteLen = m ? Number.parseInt(m[1], 10) : 0;
      const totalNeeded = sepIdx + sepLen + byteLen;
      if (rawBuffer.length < totalNeeded) return; // wait for full body
      const bodyText = rawBuffer.subarray(sepIdx + sepLen, totalNeeded).toString('utf8').trim();
      rawBuffer = rawBuffer.subarray(totalNeeded);
      if (bodyText) {
        messageQueue.push(bodyText);
      }
      continue;
    }

    // Standard MCP stdio newline-delimited JSON
    const nlIdx = rawBuffer.indexOf(0x0a); // '\n'
    if (nlIdx === -1) return;
    const line = rawBuffer.subarray(0, nlIdx).toString('utf8').replace(/\r$/, '').trim();
    rawBuffer = rawBuffer.subarray(nlIdx + 1);
    if (line) {
      messageQueue.push(line);
    }
  }
}

process.stdin.on('data', (chunk) => {
  rawBuffer = Buffer.concat([rawBuffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
  consumeStdinBuffer();
  drainQueue();
});

process.stdin.on('end', () => {
  if (rawBuffer.length > 0) {
    const trailing = rawBuffer.toString('utf8').trim();
    rawBuffer = Buffer.alloc(0);
    if (trailing) {
      messageQueue.push(trailing);
    }
  }
  stdinEnded = true;
  if (!processing && messageQueue.length === 0) {
    httpsAgent.destroy();
    httpAgent.destroy();
    process.exit(0);
  } else {
    drainQueue();
  }
});
