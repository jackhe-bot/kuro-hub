/**
 * Kuro Hub — Reusable Plugin-Level Steward Investigation Handoff
 * Creates a dedicated collaborative `# 频道` for 群管家 (chief) + 运维专员 (operator),
 * dispatches a structured Chinese diagnostic prompt, syncs store state, and navigates
 * directly into the live investigation channel.
 *
 * Node-safe at import time (no top-level DOM/window/store side effects) so modules like
 * `audit-format.js` remain cleanly testable under `node --test`.
 */

import { apiPost } from './api.js';
import { toast } from './components.js';

export const STEWARD_SPARKLE_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="flex-shrink:0;vertical-align:-1.5px;"><path d="M12 2l2.15 6.35L20.5 10.5l-6.35 2.15L12 19l-2.15-6.35L3.5 10.5l6.35-2.15L12 2zm7.2 13.3l1 2.9 2.9 1-2.9 1-1 2.9-1-2.9-2.9-1 2.9-1 1-2.9z"/></svg>';

const SOURCE_PLUGIN_LABELS = {
  pve: 'PVE 虚拟机',
  logs: '安全与日志',
  audit: '审计日志',
  openlucky: '反向代理',
  gateway: '服务反代',
  waf: 'WAF 防护',
  mesh: '内网组网',
  vps: '节点监控',
  'vps-sub': '节点与订阅',
  sub: '订阅管理',
  auth: '认证安全',
  schedule: '定时任务',
  scheduler: '定时任务',
  cli_updater: 'CLI 升级',
  proactive: '主动管家',
  proactive_assistant: '主动中枢',
  backup: '备份恢复',
  mcp: 'MCP 工具',
  vault: '密钥库',
  iconhub: '图标库',
  portal: '首页门户',
  personal: '个人空间',
  agent_chat: '协同聊天',
  model_gateway: '模型网关',
  plugins: '插件中心',
  settings: '系统设置',
  system: '系统运维',
};

const MAX_CHANNEL_TITLE_CHARS = 56;
const MAX_ERROR_CHARS = 1400;
const MAX_LOG_EXCERPT_CHARS = 3500;

function resolvePluginLabel(sourcePlugin) {
  const key = String(sourcePlugin || '').trim();
  if (!key) return '系统运维';
  return SOURCE_PLUGIN_LABELS[key] || SOURCE_PLUGIN_LABELS[key.toLowerCase()] || key;
}

function cleanSingleLine(val, maxLen = 240) {
  const text = String(val ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > maxLen ? `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : text;
}

function sanitizeChannelTitle(rawTitle, sourcePluginLabel, target) {
  const base = cleanSingleLine(rawTitle || target || `${sourcePluginLabel}异常`, 80)
    .replace(/[#<>`]/g, '')
    .trim();
  const prefixed = !base
    ? `排查 · ${sourcePluginLabel}异常`
    : /^排查\s*[·:：-]/.test(base)
      ? base
      : `排查 · ${base}`;
  if (prefixed.length <= MAX_CHANNEL_TITLE_CHARS) return prefixed;
  return `${prefixed.slice(0, MAX_CHANNEL_TITLE_CHARS - 1).trimEnd()}…`;
}

function truncateBlock(text, maxChars) {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  if (raw.length <= maxChars) return { text: raw, truncated: false, total: raw.length };
  return {
    text: raw.slice(raw.length - maxChars),
    truncated: true,
    total: raw.length,
  };
}

function composeDiagnosticPrompt({
  sourcePluginLabel,
  title,
  summary,
  target,
  errorText,
  logExcerpt,
  metadata,
}) {
  const lines = [
    `请群管家协助排查以下来自「**${sourcePluginLabel}**」插件的异常记录：`,
    '',
    `- **来源插件**：${sourcePluginLabel}`,
  ];

  const cleanTitle = cleanSingleLine(title, 180);
  if (cleanTitle) lines.push(`- **异常标题**：${cleanTitle}`);

  const cleanTarget = cleanSingleLine(target, 220);
  if (cleanTarget) lines.push(`- **目标对象**：\`${cleanTarget}\``);

  const cleanSummary = cleanSingleLine(summary, 400);
  if (cleanSummary && cleanSummary !== cleanTitle) {
    lines.push(`- **异常摘要**：${cleanSummary}`);
  }

  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    for (const [k, v] of Object.entries(metadata)) {
      const label = cleanSingleLine(k, 40);
      const val = cleanSingleLine(v, 260);
      if (!label || !val || val === '—') continue;
      lines.push(`- **${label}**：${val}`);
    }
  }

  const errRaw = String(errorText ?? '').trim();
  if (errRaw) {
    const errClip =
      errRaw.length > MAX_ERROR_CHARS
        ? `${errRaw.slice(0, MAX_ERROR_CHARS)}\n…（报错原文已截断，共 ${errRaw.length} 字）`
        : errRaw;
    lines.push('', '### 报错原文', '', '```text', errClip.replace(/```/g, "'''"), '```');
  }

  const logInfo = truncateBlock(logExcerpt, MAX_LOG_EXCERPT_CHARS);
  if (logInfo && logInfo.text) {
    lines.push('', '### 关联日志片段');
    if (logInfo.truncated) {
      lines.push(
        `> （日志较长，以下保留末尾 ${MAX_LOG_EXCERPT_CHARS} 字，原文共 ${logInfo.total} 字）`
      );
    }
    lines.push('', '```text', logInfo.text.replace(/```/g, "'''"), '```');
  }

  lines.push(
    '',
    '### 排查要求',
    '1. 请先结合上述上下文与可用只读工具定位根本原因、触发条件及影响范围；',
    '2. 给出清晰、可执行的安全排查步骤与处理建议（如需修复配置或命令请说明风险）；',
    '3. **安全红线**：未经杰明确确认，严禁直接执行重启、关机、删除、销毁或覆盖配置等高危写操作。'
  );

  return lines.join('\n');
}

async function resolveLiveStore(ctx) {
  if (ctx?.store && typeof ctx.store.navigate === 'function') return ctx.store;
  if (globalThis.__HOMENET_STORE_SINGLETON__?.store) {
    return globalThis.__HOMENET_STORE_SINGLETON__.store;
  }
  if (typeof window !== 'undefined') {
    try {
      const mod = await import('./state.js');
      if (mod?.store) return mod.store;
    } catch {
      // ignore dynamic import fallback error
    }
  }
  return null;
}

/**
 * Launch a collaborative `# 频道` investigation with 群管家 (chief).
 *
 * @param {object} options
 * @param {string} [options.sourcePlugin] - Source plugin key or display name (e.g. 'pve', 'logs', 'audit')
 * @param {string} [options.title] - Short incident title
 * @param {string} [options.summary] - Human-readable summary of the failure/anomaly
 * @param {string} [options.target] - Affected node / VMID / host / resource
 * @param {string} [options.errorText] - Raw error message or exit status
 * @param {string} [options.logExcerpt] - Related log tail / JSON excerpt (auto-truncated to 3500 chars)
 * @param {Record<string, any>} [options.metadata] - Key-value metadata (time, duration, actor, status code, etc.)
 * @param {string[]} [options.memberRoleIds] - Optional custom member role IDs (defaults to ['chief', 'operator'])
 * @param {object} [options.ctx] - Optional view context ({ store, navigate })
 * @returns {Promise<{ ok: boolean, roomId?: string, room?: object, error?: Error }>}
 */
export async function launchStewardInvestigation({
  sourcePlugin = 'system',
  title = '',
  summary = '',
  target = '',
  errorText = '',
  logExcerpt = '',
  metadata = null,
  memberRoleIds = null,
  ctx = null,
} = {}) {
  const sourcePluginLabel = resolvePluginLabel(sourcePlugin);
  const channelName = sanitizeChannelTitle(title, sourcePluginLabel, target);
  const cleanTarget = cleanSingleLine(target, 120);
  const description = cleanSingleLine(
    `由 ${sourcePluginLabel} 插件发起的异常日志排查会话${cleanTarget ? `（对象：${cleanTarget}）` : ''}`,
    280
  );
  const members =
    Array.isArray(memberRoleIds) && memberRoleIds.length > 0
      ? memberRoleIds.map((id) => String(id).trim()).filter(Boolean)
      : ['chief', 'operator'];

  try {
    const createRes = await apiPost('/api/agent-chat/rooms', {
      name: channelName,
      kind: 'channel',
      origin: 'assistant_spawn',
      defaultRoleId: 'chief',
      memberRoleIds: members.length > 0 ? members : ['chief', 'operator'],
      description,
    });

    const newRoom = createRes?.room || null;
    const roomId = String(newRoom?.id || '').trim();
    if (!roomId) {
      throw new Error('创建排查频道失败：服务未返回频道 ID');
    }

    const promptContent = composeDiagnosticPrompt({
      sourcePluginLabel,
      title: title || channelName,
      summary,
      target,
      errorText,
      logExcerpt,
      metadata,
    });

    await apiPost(`/api/agent-chat/rooms/${encodeURIComponent(roomId)}/messages`, {
      content: promptContent,
      inFlightPolicy: 'auto',
    });

    const targetStore = await resolveLiveStore(ctx);
    if (targetStore) {
      const curState = targetStore.get?.() || {};
      const existingChannels = Array.isArray(curState.channelsList) ? curState.channelsList : [];
      const nextChannels = newRoom
        ? existingChannels.some((r) => r?.id === roomId)
          ? existingChannels.map((r) => (r?.id === roomId ? { ...r, ...newRoom } : r))
          : [...existingChannels, newRoom]
        : existingChannels;

      targetStore.set?.({
        channelsList: nextChannels,
        activeChannelId: roomId,
        navSpace: 'ai',
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('homenet:channels-sync', {
            detail: {
              rooms: nextChannels,
              activeRoomId: roomId,
              source: 'steward-handoff',
            },
          })
        );
      }

      if (typeof targetStore.navigate === 'function') {
        targetStore.navigate('agent-chat', { roomId, room: roomId, focusComposer: true });
      }
    } else if (typeof ctx?.navigate === 'function') {
      ctx.navigate('agent-chat', { roomId, room: roomId, focusComposer: true });
    } else if (typeof window !== 'undefined') {
      window.location.hash = '#/agent-chat';
    }

    toast('已交由群管家开启排查频道', 'ok');
    return { ok: true, roomId, room: newRoom };
  } catch (err) {
    toast(err?.message || '交由群管家排查失败，请稍后重试', 'danger');
    return { ok: false, error: err };
  }
}

if (typeof window !== 'undefined') {
  window.__KURO_STEWARD_HANDOFF__ = {
    launchStewardInvestigation,
    STEWARD_SPARKLE_SVG,
  };
}
