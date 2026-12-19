/**
 * Plugin Settings Panel Adapter — Model Gateway (SSOT)
 * Mounted by both System Settings (`settings-tab`) and Plugin Center (`customPanels`).
 */

import { ensureModelGatewayStyles, renderModelGatewayPanel } from '../model-gateway-panel.js';

export function renderSettingsPanel(hostEl, { ctx = {} } = {}) {
  ensureModelGatewayStyles();
  return renderModelGatewayPanel(hostEl, ctx);
}
