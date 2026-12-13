/**
 * HomeNet Hub — 💬 Chat · 角色池与 MCP (#/agent-settings)
 * 轻量入口模块：集中管理 12 号机 DSH 连接、角色池（动漫头像）与全站 42 项 MCP 分级授权令牌 & 在线调试台
 */

import { renderAgentHubView } from './agent-chat.js?v=20261213v159';

export async function renderView(hostEl, ctx) {
  return renderAgentHubView(hostEl, ctx, { mode: 'settings' });
}
