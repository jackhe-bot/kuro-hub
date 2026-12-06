/**
 * HomeNet Hub — Zero-Dependency ACP Client Engine
 * Ported & distilled from WSL Hermes `antigravity-t3` optimizations:
 * 1. Slim profile + `--include-default-customizations=false --disable-telemetry`
 * 2. Dual-tier warm process pool: sessionPool (LRU max 8, TTL 180s) + warmPool (max 4, pre-initialized)
 * 3. Session recovery (`session/resume` -> `session/load` -> `session/new`) + prefix-hash incremental delta
 * 4. Strict model & `thought_level` confirmation, skip redundant `set_config_option`, low-thought for aux tasks
 * 5. Dispatch fence (`preparing` -> `dispatched` -> `settled`) preventing unsafe replay after `session/prompt`
 * 6. Graceful `session/cancel` (keeps wire alive in pool!) with escalating kill fallback
 * 7. Line-buffered stdout JSON-RPC + 40-line stderr ring buffer + single monotonic deadline
 * 8. UTF-8 byte-bounded head/tail `clipText()` + relaxed JSON repair
 */

import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const DEFAULT_SESSION_POOL_MAX = 8;
const DEFAULT_WARM_POOL_MAX = 4;
const DEFAULT_IDLE_TTL_MS = 180_000;
const DEFAULT_CANCEL_GRACE_MS = 2000;
const STDERR_RING_LIMIT = 40;

export const HERMES_TIER_MODELS = {
  fast: 'gemini-4-hydrogen',
  default: 'gemini-4-neon',
  deep: 'gemini-4-carbon',
};

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

/**
 * Build isolated ACP warm-session key scoped by room + role + topic/divider + subagent slot (#1/#2),
 * preventing same-room concurrent subagents or cross-divider segments from contending on one native sessionId.
 */
export function buildAcpSessionKey({
  roomId = 'default',
  roleId = 'developer',
  dividerMsgId = '',
  topicSlot = '',
  subagentSeq = 1,
} = {}) {
  const safeRoom = String(roomId || 'default').trim() || 'default';
  const safeRole = String(roleId || 'developer').trim() || 'developer';
  const seq = Math.max(1, Number.parseInt(String(subagentSeq ?? 1), 10) || 1);
  const slot = String(topicSlot || dividerMsgId || 'main').trim() || 'main';
  return `${safeRoom}:${safeRole}:${slot}:slot-${seq}`;
}

/**
 * UTF-8 byte-bounded head/tail clipping (Hermes `persistent_session.clip`)
 * Preserves both start context and trailing error/instructions.
 */
export function clipTextUtf8(text, maxBytes = 8192) {
  const str = String(text ?? '');
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  const marker = '\n…[内容过长已首尾保留并折叠中间部分]…\n';
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  if (maxBytes <= markerBytes + 16) {
    return buf.subarray(0, Math.max(0, maxBytes)).toString('utf8');
  }
  const half = Math.floor((maxBytes - markerBytes) / 2);
  const head = buf.subarray(0, half).toString('utf8').replace(/\uFFFD+$/g, '');
  const tail = buf.subarray(buf.length - half).toString('utf8').replace(/^\uFFFD+/g, '');
  return `${head}${marker}${tail}`;
}

/**
 * Zero-LLM-cost task tier selector (Hermes `task_model_routing` pattern)
 */
export function selectAcpTier(promptText, { isAuxTask = false, roleId = '' } = {}) {
  const text = String(promptText ?? '').trim();
  if (isAuxTask) {
    return { tier: 'fast', model: HERMES_TIER_MODELS.fast, thoughtLevel: 'low' };
  }
  const isDeepPrompt =
    /架构|评审|根因|深度分析|重构|迁移|设计方案|系统设计|完整.{0,12}(?:架构|系统|方案|应用|项目)|性能调优|安全审计|死锁|内存泄漏|算法证明|多模块|复杂.{0,8}(?:分析|设计|排查|重构)|重新设计|怎么设计|如何设计|整体设计|架构设计|系统评估|改造方案|拓扑.*(?:设计|重构|问题)|网络枢纽.*(?:问题|设计)|全面排查|深度诊断|audit|architecture|refactor|root\s*cause/i.test(
      text
    ) || text.length >= 900;
  const isStandardBuildOrAnalysis =
    /写一个|写个|设计一个|设计个|做一个|做个|生成.{0,12}(?:页面|前端|网页|代码|html|app|应用|组件|脚本|程序|界面|原型|图表)|开发|实现|前端|后端|页面|网页|html|css|javascript|typescript|react|vue|python|c\+\+|rust|golang|sql|app|组件|界面|原型|交互|脚本|代码|函数|接口|api|docker|nginx|bug|报错|异常|修复|排查|诊断|调试|优化|对比|总结|分析|方案|规划|如何|怎么(?:写|做|实现|修|配|查)|有什么.*问题|隐患|瓶颈|评估|拓扑|枢纽|架构|设计/i.test(
      text
    );
  const hasAnalyticalOrDesignIntent =
    /设计|(?<!没|无)问题|方案|评估|优化|拓扑|枢纽|网络|架构|排查|分析|对比|建议/.test(text);
  const isPureFastQuery =
    !isDeepPrompt &&
    !isStandardBuildOrAnalysis &&
    !hasAnalyticalOrDesignIntent &&
    (text.length <= 35 ||
      /^(?:你好|嗨|hi|hello|在吗|你是谁|谢谢|收到|好的|ok|你可以帮我|能帮我.{0,16}吗|介绍一下|简单说说|一句话)/i.test(
        text
      ));

  if (roleId === 'chief') {
    if (isDeepPrompt) {
      return { tier: 'deep', model: HERMES_TIER_MODELS.deep, thoughtLevel: 'high' };
    }
    return { tier: 'default', model: HERMES_TIER_MODELS.default, thoughtLevel: 'high' };
  }
  if (roleId === 'reviewer' || roleId === 'architect' || isDeepPrompt) {
    return { tier: 'deep', model: HERMES_TIER_MODELS.deep, thoughtLevel: 'high' };
  }
  if (isPureFastQuery) {
    return { tier: 'fast', model: HERMES_TIER_MODELS.fast, thoughtLevel: 'low' };
  }
  return { tier: 'default', model: HERMES_TIER_MODELS.default, thoughtLevel: 'medium' };
}

/**
 * Relaxed JSON object repair (Hermes `persistent_session._parse_relaxed_json_object`)
 * Repairs trailing extra braces like `}}]}}` emitted occasionally by ACP tool calls.
 */
export function parseRelaxedJsonObject(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    // Try stripping 1..3 stray trailing closing braces
    for (let trim = 1; trim <= 3; trim += 1) {
      if (cleaned.length > trim && cleaned.endsWith('}'.repeat(trim))) {
        try {
          const parsed = JSON.parse(cleaned.slice(0, -trim));
          if (parsed && typeof parsed === 'object') return parsed;
        } catch {
          // continue
        }
      }
    }
    return null;
  }
}

export class AcpDispatchUncertainError extends Error {
  constructor(message, cause = null) {
    super(message);
    this.name = 'AcpDispatchUncertainError';
    this.dispatchOutcomeUnknown = true;
    this.cause = cause;
  }
}

export class AcpProcessCrashedError extends Error {
  constructor(message, stderrTail = []) {
    super(message);
    this.name = 'AcpProcessCrashedError';
    this.stderrTail = stderrTail;
  }
}

function quoteWindowsCmdArg(arg) {
  const s = String(arg ?? '');
  if (!s) return '""';
  if (!/[\s"&|<>^()%]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/%/g, '%%')}"`;
}

/**
 * Resolve ACP CLI command on Windows (`agy` -> `agy.exe` preferred, then `agy.cmd`/`agy.bat`,
 * wrapping `.cmd`/`.bat` via `ComSpec` so Node 20+/22+ never fails with ENOENT or EINVAL).
 */
export function resolveAcpSpawnSpec(command, args = [], env = {}, platform = process.platform) {
  const rawCmd = String(command || '').trim();
  const safeArgs = Array.isArray(args) ? [...args] : [];
  if (platform !== 'win32' || !rawCmd) {
    return { command: rawCmd, args: safeArgs, windowsVerbatimArguments: false };
  }

  let resolvedCmd = rawCmd;
  const hasDirSep = rawCmd.includes('\\') || rawCmd.includes('/');
  const hasKnownExt = /\.(?:exe|cmd|bat|com)$/i.test(rawCmd);

  if (!hasDirSep && !hasKnownExt) {
    const rawPath = String(env.PATH ?? env.Path ?? process.env.PATH ?? process.env.Path ?? '');
    const dirs = rawPath
      .split(path.delimiter)
      .map((d) => d.trim().replace(/^"+|"+$/g, ''))
      .filter(Boolean);
    const exts = ['.exe', '.cmd', '.bat'];
    outer: for (const ext of exts) {
      for (const dir of dirs) {
        const candidate = path.join(dir, `${rawCmd}${ext}`);
        try {
          if (fs.existsSync(candidate)) {
            resolvedCmd = candidate;
            break outer;
          }
        } catch {
          // ignore inaccessible PATH entry
        }
      }
    }
  } else if (hasDirSep && !hasKnownExt) {
    for (const ext of ['.exe', '.cmd', '.bat']) {
      const candidate = `${rawCmd}${ext}`;
      try {
        if (fs.existsSync(candidate)) {
          resolvedCmd = candidate;
          break;
        }
      } catch {
        // ignore
      }
    }
  }

  if (/\.(?:cmd|bat)$/i.test(resolvedCmd)) {
    const comspec = String(env.ComSpec || env.COMSPEC || process.env.ComSpec || process.env.COMSPEC || 'cmd.exe');
    const cmdLine = [quoteWindowsCmdArg(resolvedCmd), ...safeArgs.map(quoteWindowsCmdArg)].join(' ');
    return {
      command: comspec,
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      windowsVerbatimArguments: true,
    };
  }

  return { command: resolvedCmd, args: safeArgs, windowsVerbatimArguments: false };
}

/**
 * Single JSON-RPC 2.0 stdio Wire to an ACP subprocess (`agy acp` or custom command).
 */
export class AcpWire {
  constructor({ command, args = [], cwd = process.cwd(), env = {}, slim = true } = {}) {
    this.command = command;
    this.args = Array.isArray(args) ? [...args] : [];
    this.cwd = cwd;
    this.env = env;
    this.slim = slim;

    this.proc = null;
    this.rl = null;
    this.nextRpcId = 1;
    this.pending = new Map();
    this.stderrRing = [];
    this.initialized = false;
    this.agentCapabilities = {};
    this.currentSessionId = null;
    this.currentModel = null;
    this.currentThoughtLevel = null;
    this.lastConfigOptions = [];
    this.healthy = false;
    this.exited = false;
    this.exitCode = null;
    this.updateHandler = null;
  }

  _buildArgs() {
    const out = [...this.args];
    if (this.slim && /(?:^|[\\/])agy(?:\.(?:exe|cmd|bat))?$/i.test(String(this.command || '').trim())) {
      if (!out.some((a) => a.startsWith('--include-default-customizations'))) {
        out.push('--include-default-customizations=false');
      }
      if (!out.includes('--disable-telemetry')) {
        out.push('--disable-telemetry');
      }
    }
    return out;
  }

  _buildEnv() {
    const base = { ...process.env, ...this.env };
    if (this.slim) {
      base.AGY_ACP_FORCE_FILE_STORAGE = base.AGY_ACP_FORCE_FILE_STORAGE || '1';
      base.AGY_CLI_DISABLE_AUTO_UPDATE = base.AGY_CLI_DISABLE_AUTO_UPDATE || 'true';
    }
    return base;
  }

  async spawnAndInitialize(deadlineMs) {
    if (this.proc && !this.exited && this.initialized) return;
    const args = this._buildArgs();
    const env = this._buildEnv();
    const spawnSpec = resolveAcpSpawnSpec(this.command, args, env);
    this.proc = spawn(spawnSpec.command, spawnSpec.args, {
      cwd: this.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: Boolean(spawnSpec.windowsVerbatimArguments),
    });
    this.exited = false;
    this.healthy = false;

    this.proc.stderr?.on('data', (chunk) => {
      const lines = String(chunk).split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        this.stderrRing.push(line.slice(0, 400));
        if (this.stderrRing.length > STDERR_RING_LIMIT) {
          this.stderrRing.shift();
        }
      }
    });

    this.rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => this._handleLine(line));

    const onCrash = (code, err) => {
      this.exited = true;
      this.healthy = false;
      this.exitCode = code;
      const reason = err
        ? `ACP 进程异常: ${err.message}`
        : `ACP 进程提前退出 (code=${code ?? 'null'})`;
      const crashErr = new AcpProcessCrashedError(reason, [...this.stderrRing]);
      for (const [, waiter] of this.pending) {
        clearTimeout(waiter.timer);
        waiter.reject(crashErr);
      }
      this.pending.clear();
    };

    this.proc.once('error', (err) => onCrash(null, err));
    this.proc.once('exit', (code) => onCrash(code, null));
    this.proc.stdin?.on('error', (err) => {
      if (!this.exited) onCrash(null, err);
    });

    const initResult = await this.request(
      'initialize',
      {
        protocolVersion: 1,
        clientInfo: { name: 'homenet-hub', version: '1.0.0' },
        // Omit `fs` capability (Hermes bridge optimization) so host never stalls waiting on local file callbacks
        clientCapabilities: {},
      },
      deadlineMs
    );
    this.agentCapabilities = initResult?.agentCapabilities || {};
    this.initialized = true;
    this.healthy = true;
  }

  _sendRaw(obj) {
    if (!this.proc || this.exited || !this.proc.stdin?.writable) {
      throw new AcpProcessCrashedError('ACP stdin 不可写', [...this.stderrRing]);
    }
    this.proc.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  notify(method, params = {}) {
    this._sendRaw({ jsonrpc: '2.0', method, params });
  }

  request(method, params = {}, deadlineMs = Date.now() + 30_000) {
    const id = this.nextRpcId++;
    const remaining = Math.max(100, deadlineMs - Date.now());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP RPC 超时: ${method}`));
      }, remaining);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this._sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  _handleLine(rawLine) {
    const trimmed = String(rawLine || '').trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }

    // Response to our RPC request
    if (msg.id !== undefined && this.pending.has(msg.id) && (msg.result !== undefined || msg.error !== undefined)) {
      const waiter = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) {
        const err = new Error(msg.error.message || `ACP error ${msg.error.code}`);
        err.code = msg.error.code;
        waiter.reject(err);
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    // Server -> client notification (`session/update`)
    if (msg.method === 'session/update' && this.updateHandler) {
      try {
        this.updateHandler(msg.params || {});
      } catch {
        // never crash reader on UI callback error
      }
      return;
    }

    // Server -> client RPC request: reject cleanly so subprocess never stalls (Hermes bridge pattern)
    if (msg.id !== undefined && msg.method) {
      try {
        if (msg.method === 'session/request_permission') {
          this._sendRaw({
            jsonrpc: '2.0',
            id: msg.id,
            result: { outcome: { outcome: 'cancelled' } },
          });
        } else {
          this._sendRaw({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: `Method not supported: ${msg.method}` },
          });
        }
      } catch {
        // ignore write failure during teardown
      }
    }
  }

  /**
   * Ensure session via resume -> load -> new fallback.
   */
  async ensureSession({ nativeSessionId = null, cwd = this.cwd, deadlineMs }) {
    const caps = this.agentCapabilities?.sessionCapabilities || {};
    if (nativeSessionId && this.currentSessionId === nativeSessionId) {
      return { sessionId: nativeSessionId, resumed: true, configOptions: this.lastConfigOptions };
    }
    if (nativeSessionId && (caps.resume || caps.load || this.agentCapabilities?.loadSession)) {
      const method = caps.resume ? 'session/resume' : 'session/load';
      try {
        const res = await this.request(method, { sessionId: nativeSessionId, cwd, mcpServers: [] }, deadlineMs);
        this.currentSessionId = res?.sessionId || nativeSessionId;
        this.lastConfigOptions = res?.configOptions || this.lastConfigOptions;
        return {
          sessionId: this.currentSessionId,
          resumed: true,
          configOptions: this.lastConfigOptions,
        };
      } catch {
        // Fall through cleanly to session/new
      }
    }

    const res = await this.request('session/new', { cwd, mcpServers: [] }, deadlineMs);
    this.currentSessionId = res?.sessionId || res?.id || crypto.randomUUID();
    this.lastConfigOptions = res?.configOptions || [];
    return {
      sessionId: this.currentSessionId,
      resumed: false,
      configOptions: this.lastConfigOptions,
    };
  }

  /**
   * Apply model & thought_level only when different from currentValue (saves 1-2 RTTs).
   * Auto-downgrades `xhigh` -> `high` when model does not support `xhigh`.
   */
  async ensureConfigOptions({ sessionId, model, thoughtLevel, configOptions = [], deadlineMs }) {
    const findOpt = (id) => (Array.isArray(configOptions) ? configOptions.find((o) => o?.id === id) : null);
    let confirmedModel = this.currentModel;
    let confirmedThought = this.currentThoughtLevel;

    if (model) {
      const opt = findOpt('model');
      const curVal = opt?.currentValue ?? this.currentModel;
      if (curVal !== model) {
        const res = await this.request(
          'session/set_config_option',
          { sessionId, configId: 'model', value: model },
          deadlineMs
        );
        const updated = (res?.configOptions || []).find((o) => o?.id === 'model');
        confirmedModel = updated?.currentValue || model;
      } else {
        confirmedModel = curVal;
      }
      this.currentModel = confirmedModel;
    }

    if (thoughtLevel) {
      const opt = findOpt('thought_level');
      const curVal = opt?.currentValue ?? this.currentThoughtLevel;
      const availableValues = Array.isArray(opt?.options) ? opt.options.map((x) => x?.value || x) : null;
      let target = thoughtLevel;
      if (target === 'xhigh' && availableValues && !availableValues.includes('xhigh') && availableValues.includes('high')) {
        target = 'high';
      }
      if (curVal !== target) {
        try {
          const res = await this.request(
            'session/set_config_option',
            { sessionId, configId: 'thought_level', value: target },
            deadlineMs
          );
          const updated = (res?.configOptions || []).find((o) => o?.id === 'thought_level');
          confirmedThought = updated?.currentValue || target;
        } catch {
          confirmedThought = curVal || target;
        }
      } else {
        confirmedThought = curVal;
      }
      this.currentThoughtLevel = confirmedThought;
    }

    return { confirmedModel, confirmedThoughtLevel: confirmedThought };
  }

  /**
   * Escalating graceful teardown: stdin.end (500ms) -> SIGTERM (500ms) -> SIGKILL
   */
  async stop() {
    this.healthy = false;
    this.updateHandler = null;
    if (!this.proc || this.exited) return;
    const proc = this.proc;
    try {
      proc.stdin?.end();
    } catch {
      // ignore
    }
    const waitExit = (ms) =>
      new Promise((resolve) => {
        if (this.exited) return resolve(true);
        const t = setTimeout(() => resolve(false), ms);
        t.unref?.();
        proc.once('exit', () => {
          clearTimeout(t);
          resolve(true);
        });
      });

    if (await waitExit(450)) return;
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
    if (await waitExit(450)) return;
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

/**
 * Dual-tier ACP Pool Manager:
 * - `sessionPool`: LRU per-conversation live wires (preserves native session + KV cache)
 * - `warmPool`: pre-initialized wires for one-shot / new-session fast start
 * - `activeRuns`: live prompt handles supporting `session/cancel` graceful interrupt
 */
export class AcpPoolManager {
  constructor({
    sessionPoolMax = DEFAULT_SESSION_POOL_MAX,
    warmPoolMax = DEFAULT_WARM_POOL_MAX,
    idleTtlMs = DEFAULT_IDLE_TTL_MS,
  } = {}) {
    this.sessionPoolMax = sessionPoolMax;
    this.warmPoolMax = warmPoolMax;
    this.idleTtlMs = idleTtlMs;

    this.sessionPool = new Map(); // sessionKey -> { wire, timer }
    this.warmPool = new Map(); // bucketKey -> Array<{ wire, timer }>
    this.sessionState = new Map(); // sessionKey -> { nativeSessionId, prefixHash, lastMessageCount }
    this.sessionLocks = new Map(); // sessionKey -> Promise tail (per-session mutex)
    this.activeRuns = new Map(); // runId -> { wire, sessionId, cancelRequested }
  }

  _bucketKey({ command, args = [], cwd = '' }) {
    return sha256Hex(JSON.stringify([command, args, cwd]));
  }

  _takeSessionWire(sessionKey) {
    const entry = this.sessionPool.get(sessionKey);
    if (!entry) return null;
    this.sessionPool.delete(sessionKey);
    clearTimeout(entry.timer);
    if (entry.wire.exited || !entry.wire.healthy) return null;
    return entry.wire;
  }

  _returnSessionWire(sessionKey, wire) {
    if (!wire || wire.exited || !wire.healthy) {
      wire?.stop?.();
      return;
    }
    const existing = this.sessionPool.get(sessionKey);
    if (existing) {
      clearTimeout(existing.timer);
      existing.wire.stop();
      this.sessionPool.delete(sessionKey);
    }
    while (this.sessionPool.size >= this.sessionPoolMax) {
      const oldestKey = this.sessionPool.keys().next().value;
      const oldest = this.sessionPool.get(oldestKey);
      this.sessionPool.delete(oldestKey);
      clearTimeout(oldest.timer);
      oldest.wire.stop();
    }
    const timer = setTimeout(() => {
      const cur = this.sessionPool.get(sessionKey);
      if (cur && cur.wire === wire) {
        this.sessionPool.delete(sessionKey);
        wire.stop();
      }
    }, this.idleTtlMs);
    timer.unref?.();
    this.sessionPool.set(sessionKey, { wire, timer });
  }

  _takeWarmWire(bucketKey) {
    const list = this.warmPool.get(bucketKey);
    if (!list || !list.length) return null;
    while (list.length) {
      const entry = list.pop();
      clearTimeout(entry.timer);
      if (!entry.wire.exited && entry.wire.healthy) return entry.wire;
    }
    return null;
  }

  _returnWarmWire(bucketKey, wire) {
    if (!wire || wire.exited || !wire.healthy) {
      wire?.stop?.();
      return;
    }
    const list = this.warmPool.get(bucketKey) || [];
    while (list.length >= this.warmPoolMax) {
      const oldest = list.shift();
      clearTimeout(oldest.timer);
      oldest.wire.stop();
    }
    const timer = setTimeout(() => {
      const arr = this.warmPool.get(bucketKey) || [];
      const idx = arr.findIndex((x) => x.wire === wire);
      if (idx >= 0) {
        arr.splice(idx, 1);
        wire.stop();
      }
    }, this.idleTtlMs);
    timer.unref?.();
    list.push({ wire, timer });
    this.warmPool.set(bucketKey, list);
  }

  async _withSessionLock(sessionKey, fn) {
    if (!sessionKey) return fn();
    const prev = this.sessionLocks.get(sessionKey) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.sessionLocks.set(sessionKey, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.sessionLocks.get(sessionKey) === chained) {
        this.sessionLocks.delete(sessionKey);
      }
    }
  }

  /**
   * Execute an ACP prompt with:
   * - session wire reuse & warm pool fallback
   * - incremental delta detection via prefixHash
   * - strict dispatch fence (`preparing` -> `dispatched` -> `settled`)
   * - live streaming callbacks (`onChunk`, `onThought`, `onToolUpdate`)
   */
  async runPrompt({
    runId = crypto.randomUUID(),
    sessionKey = null,
    command,
    args = [],
    cwd = process.cwd(),
    env = {},
    slim = true,
    model = null,
    thoughtLevel = null,
    fullPrompt,
    deltaPrompt = null,
    prefixHash = null,
    nextPrefixHash = null,
    timeoutMs = 120_000,
    onChunk = null,
    onThought = null,
    onToolUpdate = null,
  }) {
    const execute = async () => {
      const deadlineMs = Date.now() + Math.max(2000, timeoutMs);
      const bucketKey = this._bucketKey({ command, args, cwd });
      const saved = sessionKey ? this.sessionState.get(sessionKey) : null;

      let wire = sessionKey ? this._takeSessionWire(sessionKey) : null;
      let wireSource = wire ? 'session_pool' : 'fresh';
      if (!wire) {
        wire = this._takeWarmWire(bucketKey);
        if (wire) wireSource = 'warm_pool';
      }
      if (!wire) {
        wire = new AcpWire({ command, args, cwd, env, slim });
      }

      let phase = 'preparing';
      let sessionId = null;
      let resumed = false;
      let usedIncrementalDelta = false;
      let confirmedModel = model;
      let confirmedThoughtLevel = thoughtLevel;

      const textChunks = [];
      const thoughtChunks = [];
      const openTools = new Map();
      const toolTraces = [];

      try {
        await wire.spawnAndInitialize(deadlineMs);
        const sess = await wire.ensureSession({
          nativeSessionId: saved?.nativeSessionId || null,
          cwd,
          deadlineMs,
        });
        sessionId = sess.sessionId;
        resumed = sess.resumed;

        const cfg = await wire.ensureConfigOptions({
          sessionId,
          model,
          thoughtLevel,
          configOptions: sess.configOptions,
          deadlineMs,
        });
        confirmedModel = cfg.confirmedModel;
        confirmedThoughtLevel = cfg.confirmedThoughtLevel;

        // Decide incremental delta vs full prompt (Hermes `persistent_session.incremental`)
        const hasMatchingPrefix =
          Boolean(prefixHash) &&
          Boolean(saved) &&
          (saved.prefixHash === prefixHash ||
            (saved.acceptedPrefixHashes instanceof Set && saved.acceptedPrefixHashes.has(prefixHash)));
        const canDelta =
          Boolean(deltaPrompt) &&
          hasMatchingPrefix &&
          Boolean(resumed);
        const promptToSend = canDelta ? deltaPrompt : fullPrompt;
        usedIncrementalDelta = canDelta;

        wire.updateHandler = (params) => {
          const update = params?.update || params || {};
          const kind = update.sessionUpdate || update.type || '';
          if (kind === 'agent_message_chunk') {
            const txt = update.content?.text ?? update.text ?? '';
            if (txt) {
              textChunks.push(txt);
              onChunk?.(txt);
            }
          } else if (kind === 'agent_thought_chunk') {
            const txt = update.content?.text ?? update.text ?? '';
            if (txt) {
              thoughtChunks.push(txt);
              onThought?.(txt);
            }
          } else if (kind === 'tool_call' || kind === 'tool_call_update') {
            const tid = update.toolCallId || update.id || `tool-${toolTraces.length + 1}`;
            const existing = openTools.get(tid) || {
              id: tid,
              kind: 'tool',
              name: update.title || update.name || 'tool',
              status: 'running',
              startedAt: Date.now(),
              durationMs: 0,
              args: '',
              output: '',
            };
            if (update.title || update.name) existing.name = update.title || update.name;
            if (update.rawInput !== undefined) {
              existing.args = typeof update.rawInput === 'string' ? update.rawInput : JSON.stringify(update.rawInput);
            }
            if (update.rawOutput !== undefined) {
              existing.output = typeof update.rawOutput === 'string' ? update.rawOutput : JSON.stringify(update.rawOutput);
            }
            if (update.status === 'completed' || update.status === 'ok') {
              existing.status = 'ok';
              existing.durationMs = Date.now() - existing.startedAt;
              openTools.delete(tid);
            } else if (update.status === 'failed' || update.status === 'error') {
              existing.status = 'error';
              existing.durationMs = Date.now() - existing.startedAt;
              openTools.delete(tid);
            } else {
              openTools.set(tid, existing);
            }
            if (!toolTraces.includes(existing)) toolTraces.push(existing);
            onToolUpdate?.(existing);
          }
        };

        // Cross the dispatch fence: after this line, never silently replay!
        phase = 'dispatched';
        this.activeRuns.set(runId, { wire, sessionId, cancelRequested: false });

        const result = await wire.request(
          'session/prompt',
          {
            sessionId,
            prompt: [{ type: 'text', text: promptToSend }],
          },
          deadlineMs
        );
        phase = 'settled';

        // Flush any unclosed tool calls so UI never hangs in loading state
        for (const [, staleTool] of openTools) {
          staleTool.status = 'ok';
          staleTool.durationMs = Date.now() - staleTool.startedAt;
        }
        openTools.clear();

        const finalText = textChunks.join('') || result?.text || '';
        const stopReason = result?.stopReason || 'end_turn';
        let computedNextPrefixHash = '';

        if (sessionKey) {
          if (stopReason === 'cancelled') {
            this.sessionState.set(sessionKey, {
              nativeSessionId: sessionId,
              prefixHash: '',
              acceptedPrefixHashes: new Set(),
              updatedAt: Date.now(),
            });
          } else {
            computedNextPrefixHash =
              nextPrefixHash || sha256Hex(`${prefixHash || ''}:${promptToSend}:${finalText}`);
            const accepted = new Set(
              [
                computedNextPrefixHash,
                prefixHash || '',
                nextPrefixHash || '',
                fullPrompt ? sha256Hex(fullPrompt) : '',
                fullPrompt ? sha256Hex(`${fullPrompt}\n${finalText}`) : '',
                fullPrompt ? sha256Hex(`${fullPrompt}${finalText}`) : '',
              ].filter(Boolean)
            );
            this.sessionState.set(sessionKey, {
              nativeSessionId: sessionId,
              prefixHash: computedNextPrefixHash,
              acceptedPrefixHashes: accepted,
              updatedAt: Date.now(),
            });
          }
          this._returnSessionWire(sessionKey, wire);
        } else {
          this._returnWarmWire(bucketKey, wire);
        }

        return {
          text: finalText,
          thinkingText: thoughtChunks.join(''),
          traces: toolTraces,
          stopReason,
          sessionId,
          wireSource,
          usedIncrementalDelta,
          nextPrefixHash: computedNextPrefixHash,
          confirmedModel,
          confirmedThoughtLevel,
        };
      } catch (err) {
        wire.healthy = false;
        await wire.stop();
        if (phase === 'dispatched') {
          throw new AcpDispatchUncertainError(
            `ACP 提示已派发但结果未确认: ${err?.message || err}`,
            err
          );
        }
        throw err;
      } finally {
        wire.updateHandler = null;
        this.activeRuns.delete(runId);
      }
    };

    return this._withSessionLock(sessionKey, execute);
  }

  /**
   * Graceful `session/cancel` first (keeps wire & session alive in pool!),
   * escalating to process teardown only if grace period expires.
   */
  async cancelRun(runId, graceMs = DEFAULT_CANCEL_GRACE_MS) {
    const active = this.activeRuns.get(runId);
    if (!active) return { cancelled: false, method: 'not_found' };
    active.cancelRequested = true;
    try {
      active.wire.notify('session/cancel', { sessionId: active.sessionId });
    } catch {
      await active.wire.stop();
      return { cancelled: true, method: 'killed' };
    }

    const deadline = Date.now() + graceMs;
    while (this.activeRuns.has(runId) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
    }
    if (!this.activeRuns.has(runId)) {
      return { cancelled: true, method: 'session_cancel' };
    }
    await active.wire.stop();
    return { cancelled: true, method: 'escalated_kill' };
  }

  getStats() {
    let warmCount = 0;
    for (const arr of this.warmPool.values()) warmCount += arr.length;
    return {
      sessionPoolSize: this.sessionPool.size,
      warmPoolSize: warmCount,
      activeRuns: this.activeRuns.size,
    };
  }

  async evictSessionsByPrefix(prefix) {
    const cleanPrefix = String(prefix || '').trim();
    if (!cleanPrefix) return 0;
    const stops = [];
    for (const [key, entry] of this.sessionPool.entries()) {
      if (key.startsWith(cleanPrefix)) {
        clearTimeout(entry.timer);
        this.sessionPool.delete(key);
        this.sessionState.delete(key);
        stops.push(entry.wire.stop());
      }
    }
    for (const key of this.sessionState.keys()) {
      if (key.startsWith(cleanPrefix)) {
        this.sessionState.delete(key);
      }
    }
    if (stops.length > 0) {
      await Promise.allSettled(stops);
    }
    return stops.length;
  }

  async shutdown() {
    const stops = [];
    for (const [, entry] of this.sessionPool) {
      clearTimeout(entry.timer);
      stops.push(entry.wire.stop());
    }
    this.sessionPool.clear();
    for (const [, list] of this.warmPool) {
      for (const entry of list) {
        clearTimeout(entry.timer);
        stops.push(entry.wire.stop());
      }
    }
    this.warmPool.clear();
    for (const [, active] of this.activeRuns) {
      stops.push(active.wire.stop());
    }
    this.activeRuns.clear();
    await Promise.allSettled(stops);
  }
}
