/**
 * HomeNet Hub — 💬 Chat · 定时任务 (#/agent-schedules)
 * 轻量入口模块：全宽承载 12 号机 DSH 原生计划双向同步与本地 5 段 Cron / 分钟级自动入房巡检
 */

import { renderAgentHubView } from './agent-chat.js?v=20261213v159';

export async function renderView(hostEl, ctx) {
  return renderAgentHubView(hostEl, ctx, { mode: 'schedules' });
}
