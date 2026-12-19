/**
 * Plugin Settings Panel Adapter — Snapshot Backup & Safe Restore (SSOT)
 * Mounted by both System Settings (`settings-tab`) and Plugin Center (`customPanels`).
 */

import { renderBackupPanel } from '../backup-panel.js';

export function renderSettingsPanel(hostEl, { ctx = {}, onCloseHost = null, pluginsList = null } = {}) {
  return renderBackupPanel(hostEl, ctx, { onCloseHost, pluginsList });
}
