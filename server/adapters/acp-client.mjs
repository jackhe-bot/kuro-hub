/**
 * HomeNet Hub — Zero-Dependency ACP Client Engine
 * Ported & distilled from WSL Hermes `antigravity-t3` optimizations:
 * 1. Slim profile + `--include-default-customizations=false --disable-telemetry`
 * 2. Dual-tier warm process pool: sessionPool (LRU max 8, TTL 900s) + proactive warmPool (max 4, pre-initialized + pre-created session, auto-replenishing)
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
const DEFAULT_IDLE_TTL_MS = 900_000;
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

/**
 * Zero-output transient failure whitelist (Vercel AI SDK 7.1-style safe retry).
 * Returns a short reason tag when `err` is a transient transport/upstream failure
 * that is safe to replay **only if** the turn produced no text/thought/tool output.
 * Timeouts are deliberately excluded: the upstream may still be executing.
 */
export function classifyAcpTransientError(err) {
  if (!err) return '';
  const msg = String(err?.message || err || '');
  const code = err?.code;
  if (/RPC 超时|timed? ?out|ETIMEDOUT/i.test(msg) || code === 'ETIMEDOUT') return '';
  if (err?.name === 'AcpProcessCrashedError' || err instanceof AcpProcessCrashedError) return 'process_crashed';
  if (code === 'ECONNRESET' || /ECONNRESET|socket hang up/i.test(msg)) return 'econnreset';
  if (code === 'EPIPE' || /\bEPIPE\b/.test(msg)) return 'epipe';
  if (code === 429 || /\b429\b|too many requests|rate[ _-]?limit/i.test(msg)) return 'rate_limited';
  if (/overload/i.test(msg)) return 'overloaded';
  if (code === 502 || code === 503 || /\b50[23]\b|service unavailable|bad gateway/i.test(msg)) return 'upstream_5xx';
  return '';
}

export const DEFAULT_ZERO_OUTPUT_RETRY = Object.freeze({ maxRetries: 2, backoffMs: [1000, 3000] });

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
    this.currentSessionCwd = null;
    this._sessionUsed = false;
    this.currentModel = null;
    this.currentThoughtLevel = null;
    this.lastConfigOptions = [];
    this.healthy = false;
    this.exited = false;
    this.exitCode = null;
    this.updateHandler = null;
    this.permissionHandler = null;
    this._stopPromise = null;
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

    // Server -> client RPC request: delegate permission hook if provided, else reply cleanly so subprocess never stalls
    if (msg.id !== undefined && msg.method) {
      try {
        if (msg.method === 'session/request_permission') {
          if (typeof this.permissionHandler === 'function') {
            const handler = this.permissionHandler;
            const reqId = msg.id;
            const params = msg.params || {};
            Promise.resolve()
              .then(() => handler(params))
              .then((res) => {
                let result;
                if (res && typeof res === 'object') {
                  if (res.outcome && typeof res.outcome === 'object') {
                    result = res;
                  } else if (typeof res.outcome === 'string') {
                    result = { outcome: res };
                  } else {
                    result = { outcome: { outcome: 'cancelled' } };
                  }
                } else {
                  result = { outcome: { outcome: 'cancelled' } };
                }
                try {
                  this._sendRaw({ jsonrpc: '2.0', id: reqId, result });
                } catch {
                  // ignore write failure during teardown
                }
              })
              .catch(() => {
                try {
                  this._sendRaw({
                    jsonrpc: '2.0',
                    id: reqId,
                    result: { outcome: { outcome: 'cancelled' } },
                  });
                } catch {
                  // ignore write failure during teardown
                }
              });
          } else {
            this._sendRaw({
              jsonrpc: '2.0',
              id: msg.id,
              result: { outcome: { outcome: 'cancelled' } },
            });
          }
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
   * Ensure session via 3-step recovery (`in_memory` -> `session/resume` -> `session/load`)
   * with zero-RTT reuse of pre-created warm session before falling back to `session/new`.
   */
  async ensureSession({ nativeSessionId = null, cwd = this.cwd, deadlineMs }) {
    const caps = this.agentCapabilities?.sessionCapabilities || {};
    if (nativeSessionId && this.currentSessionId === nativeSessionId) {
      return {
        sessionId: nativeSessionId,
        resumed: true,
        prewarmedSession: false,
        recoveryMethod: 'in_memory',
        configOptions: this.lastConfigOptions,
      };
    }

    if (nativeSessionId) {
      const methods = [];
      if (caps.resume) methods.push({ rpc: 'session/resume', tag: 'resume' });
      if (caps.load || this.agentCapabilities?.loadSession) methods.push({ rpc: 'session/load', tag: 'load' });
      for (const { rpc, tag } of methods) {
        try {
          const res = await this.request(rpc, { sessionId: nativeSessionId, cwd, mcpServers: [] }, deadlineMs);
          this.currentSessionId = res?.sessionId || nativeSessionId;
          this.currentSessionCwd = cwd;
          this._sessionUsed = true;
          if (Array.isArray(res?.configOptions) && res.configOptions.length > 0) {
            this.lastConfigOptions = res.configOptions;
          } else if (res?.configOptions) {
            this.lastConfigOptions = res.configOptions;
          }
          return {
            sessionId: this.currentSessionId,
            resumed: true,
            prewarmedSession: false,
            recoveryMethod: tag,
            configOptions: this.lastConfigOptions,
          };
        } catch (err) {
          if (this.exited || err instanceof AcpProcessCrashedError) {
            throw err;
          }
          // Try next recovery method before falling through to prewarmed / session/new
        }
      }
    }

    if (this.currentSessionId && this.currentSessionCwd === cwd && !this._sessionUsed) {
      return {
        sessionId: this.currentSessionId,
        resumed: false,
        prewarmedSession: true,
        recoveryMethod: 'prewarmed',
        configOptions: this.lastConfigOptions,
      };
    }

    const res = await this.request('session/new', { cwd, mcpServers: [] }, deadlineMs);
    this.currentSessionId = res?.sessionId || res?.id || crypto.randomUUID();
    this.currentSessionCwd = cwd;
    this._sessionUsed = false;
    this.currentModel = null;
    this.currentThoughtLevel = null;
    this.lastConfigOptions = res?.configOptions || [];
    return {
      sessionId: this.currentSessionId,
      resumed: false,
      prewarmedSession: false,
      recoveryMethod: 'new',
      configOptions: this.lastConfigOptions,
    };
  }

  /**
   * Apply model & thought_level only when different from currentValue (saves 1-2 RTTs).
   * Refreshes activeConfigOptions after `model` change before checking `thought_level`.
   * Auto-downgrades `xhigh` -> `high` when model does not support `xhigh`.
   */
  async ensureConfigOptions({ sessionId, model, thoughtLevel, configOptions = [], deadlineMs }) {
    let activeConfigOptions = Array.isArray(configOptions) ? configOptions : [];
    const findOpt = (id) => (Array.isArray(activeConfigOptions) ? activeConfigOptions.find((o) => o?.id === id) : null);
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
        activeConfigOptions =
          Array.isArray(res?.configOptions) && res.configOptions.length > 0
            ? res.configOptions
            : activeConfigOptions;
        this.lastConfigOptions = activeConfigOptions;
        const updated = findOpt('model');
        confirmedModel = updated?.currentValue || model;
      } else {
        confirmedModel = curVal;
      }
      this.currentModel = confirmedModel;
    }

    if (thoughtLevel) {
      const opt = findOpt('thought_level');
      const curVal = opt?.currentValue ?? this.currentThoughtLevel;
      const availableValues = Array.isArray(opt?.options)
        ? opt.options.map((x) => (typeof x === 'string' ? x : x?.value ?? x?.id ?? x))
        : null;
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
          activeConfigOptions =
            Array.isArray(res?.configOptions) && res.configOptions.length > 0
              ? res.configOptions
              : activeConfigOptions;
          this.lastConfigOptions = activeConfigOptions;
          const updated = findOpt('thought_level');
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
   * Escalating graceful teardown: stdin.end (450ms) -> SIGTERM (450ms) -> SIGKILL
   */
  async stop() {
    this.healthy = false;
    this.updateHandler = null;
    this.permissionHandler = null;
    if (this._stopPromise) return this._stopPromise;
    this._stopPromise = (async () => {
      try {
        this.rl?.close();
      } catch {
        // ignore
      }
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
    })();
    return this._stopPromise;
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
    enableAutoReplenish = true,
    zeroOutputRetry = DEFAULT_ZERO_OUTPUT_RETRY,
  } = {}) {
    const zr = zeroOutputRetry || {};
    this.zeroOutputRetry = {
      maxRetries: Math.max(0, Math.min(3, Number.isFinite(Number(zr.maxRetries)) ? Number(zr.maxRetries) : 2)),
      backoffMs: Array.isArray(zr.backoffMs) && zr.backoffMs.length ? zr.backoffMs.map((n) => Math.max(0, Number(n) || 0)) : [1000, 3000],
    };
    this.retryWaits = new Map(); // runId -> { cancel(): void } while sleeping between retries
    this.sessionPoolMax = sessionPoolMax;
    this.warmPoolMax = warmPoolMax;
    this.idleTtlMs = idleTtlMs;
    this.enableAutoReplenish = enableAutoReplenish;

    this.sessionPool = new Map(); // sessionKey -> { wire, timer }
    this.warmPool = new Map(); // bucketKey -> Array<{ wire, timer }>
    this.warmSpecs = new Map(); // bucketKey -> { command, args, cwd, env, slim, targetCount, precreateSession, timeoutMs }
    this._prewarmInFlight = new Map(); // bucketKey -> Promise<{ warmed, failed, poolSize }>
    this._replenishPending = new Set(); // bucketKeys needing another fill pass after current in-flight completes
    this._inFlightWires = new Set(); // wires currently spawning/prewarming
    this._stoppingWires = new Set(); // background teardown promises awaited by shutdown()
    this._generation = 0;

    this.sessionState = new Map(); // sessionKey -> { nativeSessionId, prefixHash, lastMessageCount }
    this.sessionLocks = new Map(); // sessionKey -> Promise tail (per-session mutex)
    this.activeRuns = new Map(); // runId -> { wire, sessionId, cancelRequested }

    this._stats = {
      hits: {
        sessionPool: 0,
        warmPoolSession: 0,
        warmPool: 0,
        fresh: 0,
      },
      recovery: {
        inMemory: 0,
        resume: 0,
        load: 0,
        prewarmed: 0,
        created: 0,
      },
      deltaHits: 0,
    };
  }

  _bucketKey({ command, args = [], cwd = '' }) {
    return sha256Hex(JSON.stringify([command, args, cwd]));
  }

  _stopDetached(wire) {
    if (!wire) return;
    const p = Promise.resolve()
      .then(() => wire.stop())
      .catch(() => {})
      .finally(() => {
        this._stoppingWires.delete(p);
      });
    this._stoppingWires.add(p);
  }

  _liveWarmCount(bucketKey) {
    const list = this.warmPool.get(bucketKey);
    if (!list || !list.length) return 0;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const entry = list[i];
      if (!entry?.wire || entry.wire.exited || !entry.wire.healthy) {
        clearTimeout(entry?.timer);
        list.splice(i, 1);
      }
    }
    if (list.length === 0) {
      this.warmPool.delete(bucketKey);
    }
    return list.length;
  }

  _recordHit(wireSource) {
    if (wireSource === 'session_pool') this._stats.hits.sessionPool += 1;
    else if (wireSource === 'warm_pool_session') this._stats.hits.warmPoolSession += 1;
    else if (wireSource === 'warm_pool') this._stats.hits.warmPool += 1;
    else this._stats.hits.fresh += 1;
  }

  _recordRecovery(method) {
    if (method === 'in_memory') this._stats.recovery.inMemory += 1;
    else if (method === 'resume') this._stats.recovery.resume += 1;
    else if (method === 'load') this._stats.recovery.load += 1;
    else if (method === 'prewarmed') this._stats.recovery.prewarmed += 1;
    else if (method === 'new') this._stats.recovery.created += 1;
  }

  /**
   * Proactively warm a bucket of ACP subprocesses (optionally pre-creating a ready `session/new`).
   * Deduplicates concurrent fills and never throws unhandled rejections.
   */
  async prewarm({
    command,
    args = [],
    cwd = process.cwd(),
    env = {},
    slim = true,
    count = 1,
    precreateSession = true,
    timeoutMs = 15_000,
  } = {}) {
    if (!command || this.warmPoolMax <= 0) {
      return { warmed: 0, failed: 0, poolSize: 0 };
    }
    const bucketKey = this._bucketKey({ command, args, cwd });
    const targetCount = Math.min(this.warmPoolMax, Math.max(1, Number(count) || 1));
    this.warmSpecs.set(bucketKey, {
      command,
      args: Array.isArray(args) ? [...args] : [],
      cwd,
      env: env && typeof env === 'object' ? { ...env } : {},
      slim: Boolean(slim),
      targetCount,
      precreateSession: Boolean(precreateSession),
      timeoutMs,
    });
    const first = await this._fillBucket(bucketKey);
    if (first.failed === 0 && this._liveWarmCount(bucketKey) < targetCount) {
      const second = await this._fillBucket(bucketKey);
      return {
        warmed: first.warmed + second.warmed,
        failed: first.failed + second.failed,
        poolSize: second.poolSize,
      };
    }
    return first;
  }

  async _fillBucket(bucketKey) {
    const existing = this._prewarmInFlight.get(bucketKey);
    if (existing) return existing;

    let hadFailure = false;
    const gen = this._generation;
    const run = (async () => {
      const spec = this.warmSpecs.get(bucketKey);
      if (!spec || this.warmPoolMax <= 0) {
        return { warmed: 0, failed: 0, poolSize: this._liveWarmCount(bucketKey) };
      }
      const target = Math.min(this.warmPoolMax, Math.max(1, spec.targetCount || 1));
      const liveNow = this._liveWarmCount(bucketKey);
      const needed = Math.max(0, target - liveNow);
      if (needed === 0) {
        return { warmed: 0, failed: 0, poolSize: liveNow };
      }

      let warmed = 0;
      let failed = 0;

      const spawnOne = async () => {
        if (gen !== this._generation) return;
        const deadlineMs = Date.now() + Math.max(2000, spec.timeoutMs || 15_000);
        const wire = new AcpWire({
          command: spec.command,
          args: spec.args,
          cwd: spec.cwd,
          env: spec.env,
          slim: spec.slim,
        });
        this._inFlightWires.add(wire);
        try {
          await wire.spawnAndInitialize(deadlineMs);
          if (gen !== this._generation || wire.exited || !wire.healthy) {
            this._stopDetached(wire);
            return;
          }
          if (spec.precreateSession) {
            await wire.ensureSession({ cwd: spec.cwd, deadlineMs });
          }
          if (gen !== this._generation || wire.exited || !wire.healthy) {
            this._stopDetached(wire);
            return;
          }
          this._returnWarmWire(bucketKey, wire);
          warmed += 1;
        } catch {
          failed += 1;
          hadFailure = true;
          wire.healthy = false;
          this._stopDetached(wire);
        } finally {
          this._inFlightWires.delete(wire);
        }
      };

      await Promise.all(Array.from({ length: needed }, () => spawnOne()));
      return { warmed, failed, poolSize: this._liveWarmCount(bucketKey) };
    })().finally(() => {
      if (this._prewarmInFlight.get(bucketKey) === run) {
        this._prewarmInFlight.delete(bucketKey);
      }
      if (this._replenishPending.delete(bucketKey) && !hadFailure && gen === this._generation) {
        this._scheduleReplenish(bucketKey);
      }
    });

    this._prewarmInFlight.set(bucketKey, run);
    return run;
  }

  _scheduleReplenish(bucketKey) {
    if (!this.enableAutoReplenish) return;
    const spec = this.warmSpecs.get(bucketKey);
    if (!spec || this.warmPoolMax <= 0) return;
    if (this._prewarmInFlight.has(bucketKey)) {
      this._replenishPending.add(bucketKey);
      return;
    }
    const target = Math.min(this.warmPoolMax, Math.max(1, spec.targetCount || 1));
    if (this._liveWarmCount(bucketKey) >= target) return;
    const gen = this._generation;
    setImmediate(() => {
      if (gen !== this._generation) return;
      if (!this.enableAutoReplenish || !this.warmSpecs.has(bucketKey)) return;
      void this._fillBucket(bucketKey).catch(() => {});
    });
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
      this._stopDetached(wire);
      return;
    }
    const existing = this.sessionPool.get(sessionKey);
    if (existing) {
      clearTimeout(existing.timer);
      this._stopDetached(existing.wire);
      this.sessionPool.delete(sessionKey);
    }
    while (this.sessionPool.size >= this.sessionPoolMax) {
      const oldestKey = this.sessionPool.keys().next().value;
      const oldest = this.sessionPool.get(oldestKey);
      this.sessionPool.delete(oldestKey);
      clearTimeout(oldest.timer);
      this._stopDetached(oldest.wire);
    }
    const timer = setTimeout(() => {
      const cur = this.sessionPool.get(sessionKey);
      if (cur && cur.wire === wire) {
        this.sessionPool.delete(sessionKey);
        this._stopDetached(wire);
      }
    }, this.idleTtlMs);
    timer.unref?.();
    this.sessionPool.set(sessionKey, { wire, timer });
  }

  _takeWarmWire(bucketKey) {
    const list = this.warmPool.get(bucketKey);
    if (!list || !list.length) return null;
    let picked = null;
    // Prefer a healthy wire that already has an unused pre-created session
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const entry = list[i];
      if (!entry?.wire || entry.wire.exited || !entry.wire.healthy) {
        clearTimeout(entry?.timer);
        list.splice(i, 1);
        continue;
      }
      if (entry.wire.currentSessionId && !entry.wire._sessionUsed) {
        clearTimeout(entry.timer);
        list.splice(i, 1);
        picked = entry.wire;
        break;
      }
    }
    if (!picked) {
      while (list.length) {
        const entry = list.pop();
        clearTimeout(entry.timer);
        if (entry?.wire && !entry.wire.exited && entry.wire.healthy) {
          picked = entry.wire;
          break;
        }
      }
    }
    if (list.length === 0) {
      this.warmPool.delete(bucketKey);
    }
    if (picked) {
      this._scheduleReplenish(bucketKey);
    }
    return picked;
  }

  _returnWarmWire(bucketKey, wire) {
    if (!wire || wire.exited || !wire.healthy || this.warmPoolMax <= 0) {
      this._stopDetached(wire);
      return;
    }
    const list = this.warmPool.get(bucketKey) || [];
    // Prune dead wires first
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (!list[i]?.wire || list[i].wire.exited || !list[i].wire.healthy) {
        clearTimeout(list[i]?.timer);
        list.splice(i, 1);
      }
    }
    if (list.length >= this.warmPoolMax) {
      const incomingHasPrewarmed = Boolean(wire.currentSessionId && !wire._sessionUsed);
      if (!incomingHasPrewarmed) {
        const usedIdx = list.findIndex((x) => !x.wire.currentSessionId || x.wire._sessionUsed);
        if (usedIdx < 0) {
          // Pool is already full of fresh pre-created warm wires; don't evict one for a used wire
          this._stopDetached(wire);
          this.warmPool.set(bucketKey, list);
          return;
        }
        const [evicted] = list.splice(usedIdx, 1);
        clearTimeout(evicted.timer);
        this._stopDetached(evicted.wire);
      } else {
        while (list.length >= this.warmPoolMax) {
          const usedIdx = list.findIndex((x) => !x.wire.currentSessionId || x.wire._sessionUsed);
          const evictIdx = usedIdx >= 0 ? usedIdx : 0;
          const [oldest] = list.splice(evictIdx, 1);
          clearTimeout(oldest.timer);
          this._stopDetached(oldest.wire);
        }
      }
    }
    const timer = setTimeout(() => {
      const arr = this.warmPool.get(bucketKey) || [];
      const idx = arr.findIndex((x) => x.wire === wire);
      if (idx >= 0) {
        arr.splice(idx, 1);
        if (arr.length === 0) this.warmPool.delete(bucketKey);
        this._stopDetached(wire);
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
    nativeSessionId = null,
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
    onPermissionRequest = null,
  }) {
    const execute = async () => {
      const runStart = performance.now();
      const deadlineMs = Date.now() + Math.max(2000, timeoutMs);
      const bucketKey = this._bucketKey({ command, args, cwd });
      const saved = sessionKey ? this.sessionState.get(sessionKey) : null;
      const targetNativeSessionId = saved?.nativeSessionId || nativeSessionId || null;

      let wire = sessionKey ? this._takeSessionWire(sessionKey) : null;
      let wireSource = wire ? 'session_pool' : 'fresh';
      if (!wire) {
        wire = this._takeWarmWire(bucketKey);
        if (wire) wireSource = 'warm_pool';
      }
      if (!wire) {
        wire = new AcpWire({ command, args, cwd, env, slim });
        if (this.warmSpecs.has(bucketKey)) {
          this._scheduleReplenish(bucketKey);
        }
      }

      let phase = 'preparing';
      let sessionId = null;
      let resumed = false;
      let recoveryMethod = 'new';
      let usedIncrementalDelta = false;
      let confirmedModel = model;
      let confirmedThoughtLevel = thoughtLevel;

      const textChunks = [];
      const thoughtChunks = [];
      const openTools = new Map();
      const toolTraces = [];

      let promptStart = 0;
      let ttftMs = null;
      const markFirstToken = () => {
        if (ttftMs === null && promptStart > 0) {
          ttftMs = Math.max(0, Math.round(performance.now() - promptStart));
        }
      };

      try {
        wire.permissionHandler = typeof onPermissionRequest === 'function' ? onPermissionRequest : null;

        const spawnStart = performance.now();
        await wire.spawnAndInitialize(deadlineMs);
        const spawnInitMs = Math.max(0, Math.round(performance.now() - spawnStart));

        const sessionStart = performance.now();
        const sess = await wire.ensureSession({
          nativeSessionId: targetNativeSessionId,
          cwd,
          deadlineMs,
        });
        const sessionMs = Math.max(0, Math.round(performance.now() - sessionStart));

        sessionId = sess.sessionId;
        resumed = sess.resumed;
        recoveryMethod = sess.recoveryMethod || (resumed ? 'resume' : 'new');
        if (wireSource === 'warm_pool' && sess.prewarmedSession) {
          wireSource = 'warm_pool_session';
        }
        this._recordHit(wireSource);
        this._recordRecovery(recoveryMethod);

        const configStart = performance.now();
        const cfg = await wire.ensureConfigOptions({
          sessionId,
          model,
          thoughtLevel,
          configOptions: sess.configOptions,
          deadlineMs,
        });
        const configMs = Math.max(0, Math.round(performance.now() - configStart));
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
        if (usedIncrementalDelta) {
          this._stats.deltaHits += 1;
        }

        wire.updateHandler = (params) => {
          const update = params?.update || params || {};
          const kind = update.sessionUpdate || update.type || '';
          if (kind === 'agent_message_chunk') {
            const txt = update.content?.text ?? update.text ?? '';
            if (txt) {
              markFirstToken();
              textChunks.push(txt);
              onChunk?.(txt);
            }
          } else if (kind === 'agent_thought_chunk') {
            const txt = update.content?.text ?? update.text ?? '';
            if (txt) {
              markFirstToken();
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
        wire._sessionUsed = true;
        promptStart = performance.now();
        this.activeRuns.set(runId, { wire, sessionId, cancelRequested: false });

        const result = await wire.request(
          'session/prompt',
          {
            sessionId,
            prompt: [{ type: 'text', text: promptToSend }],
          },
          deadlineMs
        );
        const promptMs = Math.max(0, Math.round(performance.now() - promptStart));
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

        const totalMs = Math.max(0, Math.round(performance.now() - runStart));

        return {
          text: finalText,
          thinkingText: thoughtChunks.join(''),
          traces: toolTraces,
          stopReason,
          sessionId,
          wireSource,
          recoveryMethod,
          usedIncrementalDelta,
          nextPrefixHash: computedNextPrefixHash,
          confirmedModel,
          confirmedThoughtLevel,
          timings: {
            totalMs,
            spawnInitMs,
            sessionMs,
            configMs,
            ttftMs,
            promptMs,
          },
        };
      } catch (err) {
        const cancelRequested = Boolean(this.activeRuns.get(runId)?.cancelRequested);
        wire.healthy = false;
        this._stopDetached(wire);
        if (phase === 'dispatched') {
          const uncertain = new AcpDispatchUncertainError(
            `ACP 提示已派发但结果未确认: ${err?.message || err}`,
            err
          );
          uncertain.zeroOutput =
            textChunks.length === 0 && thoughtChunks.length === 0 && toolTraces.length === 0;
          uncertain.transientReason = classifyAcpTransientError(err);
          uncertain.cancelRequested = cancelRequested;
          uncertain.retryAttempts = 0;
          throw uncertain;
        }
        throw err;
      } finally {
        wire.updateHandler = null;
        wire.permissionHandler = null;
        this.activeRuns.delete(runId);
      }
    };

    // Zero-output safe retry: only replay when the dispatched turn produced NO
    // text/thought/tool output AND the failure is whitelisted-transient AND the user
    // did not cancel. Each retry drops native-session/delta state so the FULL prompt
    // is re-sent on a fresh wire (the failed wire was already stopped above).
    const executeWithRetry = async () => {
      const { maxRetries, backoffMs } = this.zeroOutputRetry;
      const overallDeadline = Date.now() + Math.max(2000, timeoutMs);
      const retries = [];
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await execute();
          if (retries.length) {
            res.retries = retries;
            res.traces = [
              ...retries.map((r) => ({
                id: `acp-retry-${r.attempt}`,
                kind: 'retry',
                name: 'acp_retry',
                status: 'ok',
                startedAt: r.at,
                durationMs: r.backoffMs,
                args: JSON.stringify({ attempt: r.attempt, reason: r.reason }),
                output: `零输出瞬态失败(${r.reason})，已退避 ${r.backoffMs}ms 后以完整提示词在新连接重试`,
              })),
              ...(res.traces || []),
            ];
          } else {
            res.retries = [];
          }
          return res;
        } catch (err) {
          if (!(err instanceof AcpDispatchUncertainError)) throw err;
          err.retryAttempts = retries.length;
          err.retries = retries;
          const wait = backoffMs[Math.min(attempt, backoffMs.length - 1)] ?? 0;
          const retryable =
            attempt < maxRetries &&
            err.zeroOutput === true &&
            Boolean(err.transientReason) &&
            !err.cancelRequested &&
            Date.now() + wait < overallDeadline;
          if (!retryable) throw err;

          retries.push({ attempt: attempt + 1, reason: err.transientReason, backoffMs: wait, at: Date.now() });
          if (sessionKey) this.sessionState.delete(sessionKey);
          const cancelled = await new Promise((resolve) => {
            const t = setTimeout(() => resolve(false), wait);
            this.retryWaits.set(runId, {
              cancel: () => {
                clearTimeout(t);
                resolve(true);
              },
            });
          });
          this.retryWaits.delete(runId);
          if (cancelled) {
            err.retryCancelled = true;
            err.retryAttempts = retries.length - 1;
            throw err;
          }
        }
      }
    };

    return this._withSessionLock(sessionKey, executeWithRetry);
  }

  /**
   * Graceful `session/cancel` first (keeps wire & session alive in pool!),
   * escalating to process teardown only if grace period expires.
   */
  async cancelRun(runId, graceMs = DEFAULT_CANCEL_GRACE_MS) {
    const waiting = this.retryWaits.get(runId);
    if (waiting) {
      this.retryWaits.delete(runId);
      waiting.cancel();
      return { cancelled: true, method: 'retry_backoff_cancelled' };
    }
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
    for (const bucketKey of [...this.warmPool.keys()]) {
      warmCount += this._liveWarmCount(bucketKey);
    }
    return {
      sessionPoolSize: this.sessionPool.size,
      warmPoolSize: warmCount,
      activeRuns: this.activeRuns.size,
      hits: { ...this._stats.hits },
      recovery: { ...this._stats.recovery },
      deltaHits: this._stats.deltaHits,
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
    this._generation += 1;
    this.warmSpecs.clear();
    this._replenishPending.clear();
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
    for (const wire of this._inFlightWires) {
      stops.push(wire.stop());
    }
    this._inFlightWires.clear();
    for (const p of this._stoppingWires) {
      stops.push(p);
    }
    await Promise.allSettled(stops);
  }
}
