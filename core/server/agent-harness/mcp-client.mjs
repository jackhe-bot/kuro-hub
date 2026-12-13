/**
 * Kuro Hub Core Agent Harness — Zero-Dependency Native MCP Client Manager
 *
 * Connects the first-class Built-in Agent Loop directly to external MCP Servers
 * via both:
 *   1. `stdio` transport (child_process spawn, JSON-RPC 2.0 NDJSON & Content-Length framing)
 *   2. `http` transport (Streamable HTTP / SSE over native Node 24 fetch)
 *
 * Namespaces every remote tool as `<serverId>__<toolName>` so multiple MCP servers
 * coexist cleanly without collisions.
 */

import { spawn } from 'node:child_process';

const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_CALL_TIMEOUT_MS = 30_000;

function sanitizeServerId(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export function qualifyMcpToolName(serverId, toolName) {
  const sid = sanitizeServerId(serverId) || 'mcp';
  const tname = String(toolName || '').trim();
  return `${sid}__${tname}`;
}

export function parseQualifiedMcpToolName(qualifiedName) {
  const str = String(qualifiedName || '').trim();
  const idx = str.indexOf('__');
  if (idx <= 0 || idx === str.length - 2) return null;
  return {
    serverId: str.slice(0, idx),
    toolName: str.slice(idx + 2),
  };
}

class StdioMcpConnection {
  constructor(cfg) {
    this.cfg = cfg;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.connected = false;
    this.lastError = '';
    this.stderrTail = [];
  }

  async connect() {
    if (this.connected && this.proc && !this.proc.killed) return;
    this.close();

    const env = {
      ...process.env,
      ...(this.cfg.env && typeof this.cfg.env === 'object' ? this.cfg.env : {}),
    };

    const child = spawn(this.cfg.command, Array.isArray(this.cfg.args) ? this.cfg.args : [], {
      cwd: this.cfg.cwd || process.cwd(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = child;
    this.buffer = Buffer.alloc(0);
    this.lastError = '';

    child.stdout.on('data', (chunk) => this._onStdoutChunk(chunk));
    child.stderr.on('data', (chunk) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      this.stderrTail.push(...lines);
      if (this.stderrTail.length > 30) {
        this.stderrTail.splice(0, this.stderrTail.length - 30);
      }
    });

    child.on('error', (err) => {
      this.lastError = err?.message || String(err);
      this._rejectAllPending(new Error(`MCP stdio error (${this.cfg.id}): ${this.lastError}`));
    });

    child.on('exit', (code, signal) => {
      this.connected = false;
      this.proc = null;
      this._rejectAllPending(
        new Error(`MCP stdio process exited (${this.cfg.id}, code=${code}, signal=${signal || 'none'})`)
      );
    });

    await this.request('initialize', {
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      clientInfo: { name: 'kuro-hub-harness', version: '1.0.0' },
    });

    this.notify('notifications/initialized', {});
    this.connected = true;
  }

  _rejectAllPending(err) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  _onStdoutChunk(chunk) {
    this.buffer = Buffer.concat([this.buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    while (this.buffer.length > 0) {
      // Support both LSP/MCP Content-Length framing and newline-delimited JSON-RPC
      const headStr = this.buffer.subarray(0, Math.min(64, this.buffer.length)).toString('utf8');
      if (/^Content-Length:/i.test(headStr)) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) break;
        const headerText = this.buffer.subarray(0, headerEnd).toString('utf8');
        const match = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          this.buffer = this.buffer.subarray(headerEnd + 4);
          continue;
        }
        const len = Number.parseInt(match[1], 10);
        const bodyStart = headerEnd + 4;
        if (this.buffer.length < bodyStart + len) break;
        const bodyStr = this.buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
        this.buffer = this.buffer.subarray(bodyStart + len);
        this._handleJsonLine(bodyStr);
      } else {
        const nlIdx = this.buffer.indexOf(0x0a);
        if (nlIdx === -1) break;
        const line = this.buffer.subarray(0, nlIdx).toString('utf8').trim();
        this.buffer = this.buffer.subarray(nlIdx + 1);
        if (line) this._handleJsonLine(line);
      }
    }
  }

  _handleJsonLine(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || JSON.stringify(msg.error));
        err.code = msg.error.code;
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  _writeFrame(obj) {
    if (!this.proc?.stdin?.writable) {
      throw new Error(`MCP stdio stdin not writable (${this.cfg.id})`);
    }
    const payload = JSON.stringify(obj);
    if (this.cfg.framing === 'content-length') {
      const bytes = Buffer.byteLength(payload, 'utf8');
      this.proc.stdin.write(`Content-Length: ${bytes}\r\n\r\n${payload}`);
    } else {
      this.proc.stdin.write(`${payload}\n`);
    }
  }

  notify(method, params = {}) {
    this._writeFrame({ jsonrpc: '2.0', method, params });
  }

  request(method, params = {}, { timeoutMs = DEFAULT_CALL_TIMEOUT_MS, signal = null } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('MCP request aborted'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP stdio timeout (${this.cfg.id}/${method}, ${timeoutMs}ms)`));
      }, timeoutMs);
      timer.unref?.();

      const onAbort = () => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(new Error('MCP request aborted'));
        }
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      this.pending.set(id, {
        timer,
        resolve: (val) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      });

      try {
        this._writeFrame({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    });
  }

  close() {
    this.connected = false;
    this._rejectAllPending(new Error(`MCP stdio connection closed (${this.cfg.id})`));
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }
}

class HttpMcpConnection {
  constructor(cfg) {
    this.cfg = cfg;
    this.nextId = 1;
    this.sessionId = '';
    this.connected = false;
    this.lastError = '';
  }

  async connect() {
    if (this.connected) return;
    await this.request('initialize', {
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      clientInfo: { name: 'kuro-hub-harness', version: '1.0.0' },
    });
    this.connected = true;
  }

  async request(method, params = {}, { timeoutMs = DEFAULT_CALL_TIMEOUT_MS, signal = null } = {}) {
    const id = this.nextId++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    timer.unref?.();

    const onExtAbort = () => controller.abort(new Error('aborted'));
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw new Error('MCP HTTP request aborted');
      }
      signal.addEventListener('abort', onExtAbort, { once: true });
    }

    try {
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.cfg.headers && typeof this.cfg.headers === 'object' ? this.cfg.headers : {}),
      };
      if (this.sessionId) {
        headers['Mcp-Session-Id'] = this.sessionId;
      }

      const res = await fetch(this.cfg.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: controller.signal,
      });

      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 200)}`);
      }

      const ctype = String(res.headers.get('content-type') || '').toLowerCase();
      if (ctype.includes('text/event-stream')) {
        const rawSse = await res.text();
        const dataLines = rawSse
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        let matched = null;
        for (const dl of dataLines) {
          try {
            const parsed = JSON.parse(dl);
            if (parsed && (parsed.id === id || parsed.result !== undefined || parsed.error)) {
              matched = parsed;
            }
          } catch {
            // ignore non-json SSE keepalive
          }
        }
        if (!matched) {
          throw new Error('MCP SSE response contained no JSON-RPC payload');
        }
        if (matched.error) {
          throw new Error(matched.error.message || JSON.stringify(matched.error));
        }
        return matched.result;
      }

      const data = await res.json();
      if (data?.error) {
        throw new Error(data.error.message || JSON.stringify(data.error));
      }
      return data?.result;
    } catch (err) {
      this.lastError = err?.message || String(err);
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExtAbort);
    }
  }

  close() {
    this.connected = false;
    this.sessionId = '';
  }
}

export function createMcpClientManager() {
  const servers = new Map(); // serverId -> { cfg, conn, toolsCache }

  function registerServer(rawCfg) {
    const id = sanitizeServerId(rawCfg?.id || rawCfg?.name);
    if (!id) throw new Error('MCP server requires a valid id');
    const transport = String(rawCfg?.transport || (rawCfg?.command ? 'stdio' : 'http')).toLowerCase();
    if (transport !== 'stdio' && transport !== 'http') {
      throw new Error(`Unsupported MCP transport: ${transport}`);
    }
    if (transport === 'stdio' && !rawCfg?.command) {
      throw new Error(`MCP stdio server "${id}" requires a command`);
    }
    if (transport === 'http' && !rawCfg?.url) {
      throw new Error(`MCP http server "${id}" requires a url`);
    }

    if (servers.has(id)) {
      servers.get(id).conn.close();
    }

    const cfg = { ...rawCfg, id, transport };
    const conn = transport === 'stdio' ? new StdioMcpConnection(cfg) : new HttpMcpConnection(cfg);
    servers.set(id, { cfg, conn, toolsCache: null });
    return cfg;
  }

  function unregisterServer(serverId) {
    const id = sanitizeServerId(serverId);
    const entry = servers.get(id);
    if (!entry) return false;
    entry.conn.close();
    servers.delete(id);
    return true;
  }

  async function listServerTools(serverId, { forceRefresh = false } = {}) {
    const id = sanitizeServerId(serverId);
    const entry = servers.get(id);
    if (!entry) throw new Error(`Unknown MCP server: ${serverId}`);
    if (!forceRefresh && Array.isArray(entry.toolsCache)) {
      return entry.toolsCache;
    }
    await entry.conn.connect();
    const res = await entry.conn.request('tools/list', {});
    const rawTools = Array.isArray(res?.tools) ? res.tools : [];
    const normalized = rawTools.map((t) => ({
      serverId: id,
      rawName: String(t.name || ''),
      qualifiedName: qualifyMcpToolName(id, t.name),
      description: String(t.description || ''),
      inputSchema: t.inputSchema || { type: 'object', properties: {} },
      openaiDef: {
        type: 'function',
        function: {
          name: qualifyMcpToolName(id, t.name),
          description: `[MCP:${id}] ${String(t.description || t.name || '')}`.slice(0, 500),
          parameters: t.inputSchema || { type: 'object', properties: {} },
        },
      },
    }));
    entry.toolsCache = normalized;
    return normalized;
  }

  async function listAllTools({ forceRefresh = false } = {}) {
    const results = [];
    for (const id of servers.keys()) {
      try {
        const list = await listServerTools(id, { forceRefresh });
        results.push(...list);
      } catch {
        // Isolate unreachable external MCP servers so other servers stay operational
      }
    }
    return results;
  }

  async function callTool(qualifiedName, args = {}, { timeoutMs, signal } = {}) {
    const parsed = parseQualifiedMcpToolName(qualifiedName);
    if (!parsed) {
      return { ok: false, error: `无效的外部 MCP 工具名: ${qualifiedName}` };
    }
    const entry = servers.get(parsed.serverId);
    if (!entry) {
      return { ok: false, error: `未注册的外部 MCP 服务器: ${parsed.serverId}` };
    }
    try {
      await entry.conn.connect();
      const res = await entry.conn.request(
        'tools/call',
        { name: parsed.toolName, arguments: args || {} },
        { timeoutMs, signal }
      );
      const isErr = Boolean(res?.isError);
      const textParts = Array.isArray(res?.content)
        ? res.content
            .map((c) => (c?.type === 'text' ? String(c.text || '') : JSON.stringify(c)))
            .filter(Boolean)
        : [];
      return {
        ok: !isErr,
        serverId: parsed.serverId,
        toolName: parsed.toolName,
        content: textParts.join('\n') || JSON.stringify(res ?? {}),
        raw: res,
        ...(isErr ? { error: textParts.join('\n') || 'MCP tool returned isError=true' } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        serverId: parsed.serverId,
        toolName: parsed.toolName,
        error: err?.message || String(err),
      };
    }
  }

  function getStatus() {
    return Array.from(servers.values()).map(({ cfg, conn, toolsCache }) => ({
      id: cfg.id,
      transport: cfg.transport,
      connected: Boolean(conn.connected),
      cachedToolCount: Array.isArray(toolsCache) ? toolsCache.length : 0,
      lastError: conn.lastError || '',
    }));
  }

  function closeAll() {
    for (const { conn } of servers.values()) {
      conn.close();
    }
  }

  return {
    registerServer,
    unregisterServer,
    listServerTools,
    listAllTools,
    callTool,
    getStatus,
    closeAll,
  };
}
