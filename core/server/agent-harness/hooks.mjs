/**
 * Kuro Hub Core Agent Harness — PreToolUse / PostToolUse Lifecycle Hook Pipeline
 *
 * Allows security policies, secret redaction, audit logging, and plugins to
 * intercept or enrich tool calls cleanly without hardcoding branches into the core loop.
 */

const DANGEROUS_SHELL_PATTERNS = [
  /\brm\s+-rf\s+\/(?:[\s"'`;|&]|$)/i,
  /\bmkfs\.[a-z0-9]+\b/i,
  /\bdd\s+if=.*\bof=\/dev\/(?:sd|nvme|vd)/i,
  /:\(\)\s*\{\s*:\|\s*:\s*&\s*\}\s*;\s*:/,
  /\bshutdown\s+-h\s+now\b/i,
];

const DEFAULT_SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/g,
  /ghp_[A-Za-z0-9]{20,}/g,
  /glpat-[A-Za-z0-9_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._-]{20,}/gi,
];

function redactStringSecrets(str, extraPatterns = []) {
  let out = String(str ?? '');
  for (const re of [...DEFAULT_SECRET_PATTERNS, ...extraPatterns]) {
    out = out.replace(re, '[REDACTED_SECRET]');
  }
  return out;
}

function redactDeep(val, extraPatterns = [], depth = 0) {
  if (depth > 8 || val === null || val === undefined) return val;
  if (typeof val === 'string') return redactStringSecrets(val, extraPatterns);
  if (Array.isArray(val)) return val.map((item) => redactDeep(item, extraPatterns, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (/(?:password|secret|api[_-]?key|token|private[_-]?key)/i.test(k) && typeof v === 'string' && v.length > 6) {
        out[k] = '[REDACTED_SECRET]';
      } else {
        out[k] = redactDeep(v, extraPatterns, depth + 1);
      }
    }
    return out;
  }
  return val;
}

export function createHookPipeline() {
  const preHooks = [];
  const postHooks = [];

  return {
    addPreToolUse(hook) {
      if (typeof hook?.handler === 'function') {
        preHooks.push({ name: hook.name || 'pre_hook', handler: hook.handler });
      }
      return this;
    },
    addPostToolUse(hook) {
      if (typeof hook?.handler === 'function') {
        postHooks.push({ name: hook.name || 'post_hook', handler: hook.handler });
      }
      return this;
    },
    async runPreToolUse(ctx) {
      let currentArgs = ctx.args && typeof ctx.args === 'object' ? { ...ctx.args } : ctx.args;
      let requiresApproval = Boolean(ctx.requiresApproval);
      let approvalSummary = ctx.approvalSummary || '';
      let approvalRisk = ctx.approvalRisk || '';

      for (const hook of preHooks) {
        const res = await hook.handler({
          ...ctx,
          args: currentArgs,
        });
        if (!res || typeof res !== 'object') continue;
        if (res.action === 'deny') {
          return {
            allowed: false,
            deniedBy: hook.name,
            reason: String(res.reason || `Blocked by PreToolUse hook (${hook.name})`),
            args: currentArgs,
          };
        }
        if (res.args && typeof res.args === 'object') {
          currentArgs = res.args;
        }
        if (res.action === 'require_approval' || res.requiresApproval) {
          requiresApproval = true;
          if (res.summary) approvalSummary = String(res.summary);
          if (res.risk) approvalRisk = String(res.risk);
        }
      }

      return {
        allowed: true,
        args: currentArgs,
        requiresApproval,
        approvalSummary,
        approvalRisk,
      };
    },
    async runPostToolUse(ctx) {
      let currentResult = ctx.result;
      for (const hook of postHooks) {
        const res = await hook.handler({
          ...ctx,
          result: currentResult,
        });
        if (res && typeof res === 'object' && 'result' in res) {
          currentResult = res.result;
        }
      }
      return currentResult;
    },
    getRegisteredHooks() {
      return {
        preToolUse: preHooks.map((h) => h.name),
        postToolUse: postHooks.map((h) => h.name),
      };
    },
  };
}

/**
 * Built-in defense-in-depth hook: blocks catastrophic destructive shell/command arguments.
 */
export function createDangerousCommandGuardHook({ extraPatterns = [] } = {}) {
  const patterns = [...DANGEROUS_SHELL_PATTERNS, ...extraPatterns];
  return {
    name: 'dangerous_command_guard',
    handler({ toolName, args }) {
      const serialized = typeof args === 'string' ? args : JSON.stringify(args ?? {});
      for (const re of patterns) {
        if (re.test(serialized)) {
          return {
            action: 'deny',
            reason: `安全护栏拦截：工具 ${toolName} 参数命中高危破坏性命令模式 (${re.source})`,
          };
        }
      }
      return { action: 'allow' };
    },
  };
}

/**
 * Built-in PostToolUse hook: redacts leaked API keys / Bearer tokens before feeding tool results back to the LLM.
 */
export function createSecretRedactionHook({ extraPatterns = [] } = {}) {
  return {
    name: 'secret_redaction',
    handler({ result }) {
      return {
        result: redactDeep(result, extraPatterns),
      };
    },
  };
}
