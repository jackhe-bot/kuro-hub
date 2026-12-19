/**
 * Plugin Settings Panel — Agent Chat Infrastructure & CLI Ops (SSOT)
 * Houses DSH connection config, CLI version & auto-upgrade patrol, and quick links to
 * Agent Settings (roles/skills/collab/proactive) and Model Gateway.
 */

import { apiGet, apiPost, apiPut } from '../api.js';
import { badgeHtml, esc, fmtDate, fmtRelative, toast } from '../components.js';

export function renderSettingsPanel(hostEl, { ctx = {} } = {}) {
  if (!hostEl) return () => {};
  let destroyed = false;

  let loading = true;
  let error = '';
  let config = null;
  let connection = null;
  let cliData = null;

  let dshUrlDraft = '';
  let dshExecModeDraft = 'dsh_role';
  let dshTlsDraft = false;
  let dshTokenDraft = '';
  let dshClearToken = false;
  let savingDsh = false;
  let testingDsh = false;
  let dshProbeResult = null;

  let cliBusy = '';
  let cliAutoCheckEnabled = false;
  let cliFrequency = 'daily';
  let cliHour = 4;

  function navigateTo(view, params = null) {
    if (typeof ctx?.navigate === 'function') {
      ctx.navigate(view, params);
    } else if (typeof ctx?.store?.navigate === 'function') {
      ctx.store.navigate(view, params);
    } else {
      window.location.hash = `#/${view}`;
    }
  }

  function syncDrafts() {
    dshUrlDraft = String(config?.dshUrl || '');
    dshExecModeDraft = String(config?.executionMode || 'dsh_role');
    dshTlsDraft = Boolean(config?.tlsInsecure);
    dshTokenDraft = '';
    dshClearToken = false;

    const pol = cliData?.policy || {};
    cliAutoCheckEnabled = pol.enabled !== false && String(pol.scheduleMode || 'daily') !== 'manual';
    cliFrequency = String(pol.scheduleMode || 'daily') === 'weekly' ? 'weekly' : 'daily';
    cliHour = Number.isFinite(Number(pol.scheduleHour))
      ? Math.min(23, Math.max(0, Math.floor(Number(pol.scheduleHour))))
      : 4;
  }

  async function loadAll({ silent = false } = {}) {
    if (!silent) {
      loading = true;
      error = '';
      render();
    }
    try {
      const [bootRes, cliRes] = await Promise.allSettled([
        apiGet('/api/agent-chat/bootstrap'),
        apiGet('/api/cli-updater/status'),
      ]);
      if (destroyed) return;
      if (bootRes.status === 'fulfilled' && bootRes.value) {
        config = bootRes.value.config || {};
        connection = bootRes.value.connection || {};
      } else if (!config) {
        throw bootRes.reason || new Error('无法读取 Agent Chat 配置');
      }
      if (cliRes.status === 'fulfilled' && cliRes.value) {
        cliData = cliRes.value;
      }
      syncDrafts();
      loading = false;
      error = '';
      render();
    } catch (err) {
      if (destroyed) return;
      loading = false;
      error = err?.message || '无法加载引擎与 CLI 运维状态';
      render();
    }
  }

  async function handleSaveDsh(e) {
    e?.preventDefault();
    if (savingDsh) return;
    savingDsh = true;
    render();
    try {
      const payload = {
        dshUrl: String(dshUrlDraft || '').trim(),
        executionMode: dshExecModeDraft || 'dsh_role',
        tlsInsecure: Boolean(dshTlsDraft),
      };
      if (dshClearToken) payload.clearToken = true;
      else if (dshTokenDraft.trim()) payload.apiToken = dshTokenDraft.trim();

      const res = await apiPut('/api/agent-chat/config', payload);
      if (destroyed) return;
      if (res?.config) config = res.config;
      dshTokenDraft = '';
      dshClearToken = false;
      toast('12 号主机 DSH 连接配置已保存', 'ok');
      await loadAll({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存 DSH 配置失败', 'danger');
    } finally {
      savingDsh = false;
      if (!destroyed) render();
    }
  }

  async function handleTestDsh() {
    if (testingDsh) return;
    testingDsh = true;
    dshProbeResult = null;
    render();
    try {
      const res = await apiPost('/api/agent-chat/test-connection', {
        dshUrl: String(dshUrlDraft || '').trim() || undefined,
        apiToken: dshTokenDraft.trim() || undefined,
        tlsInsecure: Boolean(dshTlsDraft),
      });
      if (destroyed) return;
      dshProbeResult = res || { ok: true };
      toast(res?.connected || res?.ok ? `DSH 连通正常（${res?.latencyMs ?? 0}ms）` : (res?.error || 'DSH 连接异常'), res?.connected || res?.ok ? 'ok' : 'danger');
      await loadAll({ silent: true });
    } catch (err) {
      if (!destroyed) {
        dshProbeResult = { ok: false, error: err?.message || '探测失败' };
        toast(dshProbeResult.error, 'danger');
      }
    } finally {
      testingDsh = false;
      if (!destroyed) render();
    }
  }

  async function handleCliCheck(cliId = '') {
    if (cliBusy) return;
    cliBusy = cliId ? `check:${cliId}` : 'check:all';
    render();
    try {
      await apiPost('/api/cli-updater/check', cliId ? { cliId } : {});
      if (destroyed) return;
      toast(cliId ? `已刷新 ${cliId} 版本检测` : '已刷新全部 CLI 版本状态', 'ok');
      await loadAll({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || '检查 CLI 版本失败', 'danger');
    } finally {
      cliBusy = '';
      if (!destroyed) render();
    }
  }

  async function handleCliUpgrade(cliId, force = false) {
    if (!cliId || cliBusy) return;
    cliBusy = `upgrade:${cliId}`;
    render();
    try {
      await apiPost('/api/cli-updater/upgrade', { cliId, force });
      if (destroyed) return;
      toast(`CLI「${cliId}」升级任务已执行`, 'ok');
      await loadAll({ silent: true });
    } catch (err) {
      if (!destroyed) toast(err?.message || `升级 ${cliId} 失败`, 'danger');
    } finally {
      cliBusy = '';
      if (!destroyed) render();
    }
  }

  async function handleSaveCliPolicy(e) {
    e?.preventDefault();
    if (cliBusy) return;
    cliBusy = 'policy';
    render();
    try {
      const curPol = cliData?.policy || {};
      const nextPol = {
        ...curPol,
        enabled: Boolean(cliAutoCheckEnabled),
        scheduleMode: cliAutoCheckEnabled ? (cliFrequency === 'weekly' ? 'weekly' : 'daily') : 'manual',
        scheduleHour: Math.min(23, Math.max(0, Math.floor(Number(cliHour) || 0))),
      };
      const res = await apiPut('/api/cli-updater/policy', nextPol);
      if (destroyed) return;
      if (cliData && res?.policy) {
        cliData.policy = res.policy;
        if (res.nextRunAt !== undefined) cliData.nextRunAt = res.nextRunAt;
      }
      toast(cliAutoCheckEnabled ? 'CLI 定时巡检策略已保存' : 'CLI 定时巡检已关闭', 'ok');
    } catch (err) {
      if (!destroyed) toast(err?.message || '保存 CLI 巡检策略失败', 'danger');
    } finally {
      cliBusy = '';
      if (!destroyed) render();
    }
  }

  function render() {
    if (destroyed) return;
    if (loading && !config) {
      hostEl.innerHTML = `
        <div class="codex-settings-loading">
          <div class="skeleton-row" style="height:120px;border-radius:14px;"></div>
          <div class="skeleton-row" style="height:160px;margin-top:12px;border-radius:14px;"></div>
        </div>
      `;
      return;
    }
    if (error && !config) {
      hostEl.innerHTML = `
        <div class="codex-settings-list" style="padding:16px;">
          <div class="codex-settings-row-title">加载运维面板失败</div>
          <div class="codex-settings-row-desc" style="margin:6px 0 12px;">${esc(error)}</div>
          <button type="button" class="btn btn-primary btn-sm" id="btnRetryAgentOps">重试</button>
        </div>
      `;
      hostEl.querySelector('#btnRetryAgentOps')?.addEventListener('click', () => loadAll());
      return;
    }

    const isDshLive = connection?.mode === 'live' && connection?.connected;
    const dshBadge = isDshLive
      ? badgeHtml(`在线 · ${connection.latencyMs ?? 0}ms`, 'ok')
      : config?.hasToken
        ? badgeHtml('连接异常', 'danger')
        : badgeHtml('未配置 / 演示', 'warn');

    const clis = Array.isArray(cliData?.clis) ? cliData.clis : [];
    const cliAgentOnline = cliData?.agentOnline !== false;

    hostEl.innerHTML = `
      <div class="pm-agent-ops-wrap" style="display:flex;flex-direction:column;gap:18px;">
        <section class="codex-settings-section">
          <div class="codex-settings-section-head">
            <h3 class="codex-settings-section-title">12 号主机 DSH 执行引擎</h3>
            <div style="display:flex;align-items:center;gap:8px;">
              ${dshBadge}
              <button type="button" class="btn btn-ghost btn-sm" id="btnOpsTestDsh" ${testingDsh ? 'disabled' : ''}>
                ${testingDsh ? '探测中…' : '测试连通'}
              </button>
            </div>
          </div>

          <form id="opsDshForm" class="codex-settings-list" style="padding:14px 16px;display:flex;flex-direction:column;gap:12px;">
            <div style="display:grid;grid-template-columns:1fr 180px;gap:10px;">
              <div>
                <label class="bk-field-label" for="opsDshUrl">DSH 服务地址</label>
                <input class="codex-input mono" id="opsDshUrl" type="url" value="${esc(dshUrlDraft)}" placeholder="http://192.168.31.12:8765" />
              </div>
              <div>
                <label class="bk-field-label" for="opsDshExecMode">执行协议模式</label>
                <select class="codex-select" id="opsDshExecMode">
                  <option value="dsh_role" ${dshExecModeDraft === 'dsh_role' ? 'selected' : ''}>DSH Role（推荐）</option>
                  <option value="dsh_acp" ${dshExecModeDraft === 'dsh_acp' ? 'selected' : ''}>DSH ACP 直通</option>
                  <option value="local_acp" ${dshExecModeDraft === 'local_acp' ? 'selected' : ''}>本地 ACP 池</option>
                </select>
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr auto;gap:10px;align-items:end;">
              <div>
                <label class="bk-field-label" for="opsDshToken">
                  DSH 访问令牌（${config?.hasToken ? `当前：${esc(config.tokenMask || '已保存')}，留空保持不变` : '未配置'}）
                </label>
                <input class="codex-input mono" id="opsDshToken" type="password" autocomplete="new-password" value="${esc(dshTokenDraft)}" placeholder="输入新令牌或留空" />
              </div>
              <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;padding-bottom:6px;cursor:pointer;">
                <input type="checkbox" id="opsDshTls" ${dshTlsDraft ? 'checked' : ''} />
                <span>跳过自签 TLS 校验</span>
              </label>
            </div>

            ${
              config?.hasToken
                ? `<label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--text-muted);cursor:pointer;">
                    <input type="checkbox" id="opsDshClearToken" ${dshClearToken ? 'checked' : ''} />
                    <span>保存时清空已托管的 DSH 令牌</span>
                  </label>`
                : ''
            }

            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:4px;border-top:1px solid var(--border-subtle, rgba(148,163,184,0.16));">
              <span style="font-size:12px;color:var(--text-muted);">
                ${dshProbeResult ? (dshProbeResult.connected || dshProbeResult.ok ? `最近探测：连通正常（${dshProbeResult.latencyMs ?? 0}ms）` : `最近探测失败：${esc(dshProbeResult.error || '未知错误')}`) : '负责主机运维、MCP 工具执行与多角色协同工作流'}
              </span>
              <button type="submit" class="btn btn-primary btn-sm" id="btnOpsSaveDsh" ${savingDsh ? 'disabled' : ''}>
                ${savingDsh ? '保存中…' : '保存连接配置'}
              </button>
            </div>
          </form>
        </section>

        <section class="codex-settings-section">
          <div class="codex-settings-section-head">
            <h3 class="codex-settings-section-title">CLI 版本与自动升级巡检</h3>
            <div style="display:flex;align-items:center;gap:8px;">
              ${cliAgentOnline ? badgeHtml('巡检探针在线', 'ok') : badgeHtml('探针离线', 'warn')}
              <button type="button" class="btn btn-ghost btn-sm" id="btnOpsCliCheckAll" ${cliBusy ? 'disabled' : ''}>
                ${cliBusy === 'check:all' ? '检测中…' : '检查全部版本'}
              </button>
            </div>
          </div>

          <div class="codex-settings-list">
            ${
              clis.length === 0
                ? `<div class="codex-settings-row"><div class="codex-settings-row-info"><div class="codex-settings-row-desc">暂无可管理的 CLI 工具记录（请确认 12 号机巡检服务在线）</div></div></div>`
                : clis
                    .map((c) => {
                      const hasUpdate = Boolean(c.hasUpdate || c.updateAvailable);
                      const isUpgrading = cliBusy === `upgrade:${c.id}`;
                      const isChecking = cliBusy === `check:${c.id}`;
                      return `
                        <div class="codex-settings-row">
                          <div class="codex-settings-row-info">
                            <div class="codex-settings-row-title">
                              <span>${esc(c.name || c.id)}</span>
                              <span class="badge badge-neutral mono">${esc(c.currentVersion || '未知')}</span>
                              ${hasUpdate ? badgeHtml(`可升级 → ${c.latestVersion || '新版'}`, 'accent') : badgeHtml('最新', 'ok')}
                              ${c.busy ? badgeHtml('任务执行中', 'indigo') : ''}
                            </div>
                            <div class="codex-settings-row-desc mono">
                              ${cliData?.checkedAt ? `上次检查：${esc(fmtDate(cliData.checkedAt))}` : '尚未检查'}${c.binaryPath ? ` · ${esc(c.binaryPath)}` : ''}
                            </div>
                          </div>
                          <div class="codex-settings-row-ctrl" style="display:flex;align-items:center;gap:6px;">
                            <button type="button" class="btn btn-ghost btn-sm" data-ops-cli-check="${esc(c.id)}" ${cliBusy ? 'disabled' : ''}>
                              ${isChecking ? '检测中…' : '检查'}
                            </button>
                            ${
                              hasUpdate
                                ? `<button type="button" class="btn btn-primary btn-sm" data-ops-cli-upgrade="${esc(c.id)}" data-ops-cli-busy="${c.busy ? '1' : '0'}" ${cliBusy ? 'disabled' : ''}>
                                    ${isUpgrading ? '升级中…' : '立即升级'}
                                  </button>`
                                : ''
                            }
                          </div>
                        </div>
                      `;
                    })
                    .join('')
            }

            <form id="opsCliPolicyForm" class="codex-settings-row" style="flex-wrap:wrap;gap:10px;justify-content:space-between;">
              <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                <label style="display:flex;align-items:center;gap:6px;font-size:13px;font-weight:500;cursor:pointer;">
                  <input type="checkbox" id="opsCliPolicyEnabled" ${cliAutoCheckEnabled ? 'checked' : ''} />
                  <span>定时自动巡检</span>
                </label>
                <select class="codex-select" id="opsCliPolicyFreq" style="width:auto;min-width:92px;">
                  <option value="daily" ${cliFrequency === 'daily' ? 'selected' : ''}>每天</option>
                  <option value="weekly" ${cliFrequency === 'weekly' ? 'selected' : ''}>每周</option>
                </select>
                <select class="codex-select mono" id="opsCliPolicyHour" style="width:auto;min-width:86px;">
                  ${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${cliHour === h ? 'selected' : ''}>${String(h).padStart(2, '0')}:00</option>`).join('')}
                </select>
                ${
                  cliData?.nextRunAt
                    ? `<span style="font-size:12px;color:var(--text-muted);">下次：${esc(fmtRelative(cliData.nextRunAt))}</span>`
                    : ''
                }
              </div>
              <button type="submit" class="btn btn-tonal btn-sm" id="btnOpsSaveCliPolicy" ${cliBusy === 'policy' ? 'disabled' : ''}>
                ${cliBusy === 'policy' ? '保存中…' : '保存巡检策略'}
              </button>
            </form>
          </div>
        </section>

        <section class="codex-settings-section">
          <h3 class="codex-settings-section-title">关联配置入口（按职责分层）</h3>
          <div class="codex-settings-list">
            <div class="codex-settings-row">
              <div class="codex-settings-row-info">
                <div class="codex-settings-row-title">角色、Skill、协作规则与主动中枢</div>
                <div class="codex-settings-row-desc">管理 AI 角色档案、Skill 技能装配、免 @ 窗口、后台边角料模型与小黑主动感知</div>
              </div>
              <div class="codex-settings-row-ctrl">
                <button type="button" class="btn btn-tonal btn-sm" id="btnOpsGoAgentSettings">前往智能体设置 ↗</button>
              </div>
            </div>
            <div class="codex-settings-row">
              <div class="codex-settings-row-info">
                <div class="codex-settings-row-title">多协议模型网关与额度路由</div>
                <div class="codex-settings-row-desc">管理多厂商 API Key、模型槽位与实时额度墙</div>
              </div>
              <div class="codex-settings-row-ctrl">
                <button type="button" class="btn btn-tonal btn-sm" id="btnOpsGoModelGateway">打开模型网关 ↗</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    `;

    hostEl.querySelector('#opsDshUrl')?.addEventListener('input', (e) => { dshUrlDraft = e.target.value; });
    hostEl.querySelector('#opsDshExecMode')?.addEventListener('change', (e) => { dshExecModeDraft = e.target.value; });
    hostEl.querySelector('#opsDshToken')?.addEventListener('input', (e) => { dshTokenDraft = e.target.value; });
    hostEl.querySelector('#opsDshTls')?.addEventListener('change', (e) => { dshTlsDraft = Boolean(e.target.checked); });
    hostEl.querySelector('#opsDshClearToken')?.addEventListener('change', (e) => { dshClearToken = Boolean(e.target.checked); });
    hostEl.querySelector('#opsDshForm')?.addEventListener('submit', handleSaveDsh);
    hostEl.querySelector('#btnOpsTestDsh')?.addEventListener('click', handleTestDsh);

    hostEl.querySelector('#btnOpsCliCheckAll')?.addEventListener('click', () => handleCliCheck(''));
    hostEl.querySelectorAll('[data-ops-cli-check]').forEach((btn) => {
      btn.addEventListener('click', () => handleCliCheck(btn.getAttribute('data-ops-cli-check') || ''));
    });
    hostEl.querySelectorAll('[data-ops-cli-upgrade]').forEach((btn) => {
      btn.addEventListener('click', () =>
        handleCliUpgrade(btn.getAttribute('data-ops-cli-upgrade') || '', btn.getAttribute('data-ops-cli-busy') === '1')
      );
    });

    hostEl.querySelector('#opsCliPolicyEnabled')?.addEventListener('change', (e) => { cliAutoCheckEnabled = Boolean(e.target.checked); });
    hostEl.querySelector('#opsCliPolicyFreq')?.addEventListener('change', (e) => { cliFrequency = e.target.value; });
    hostEl.querySelector('#opsCliPolicyHour')?.addEventListener('change', (e) => { cliHour = Number(e.target.value); });
    hostEl.querySelector('#opsCliPolicyForm')?.addEventListener('submit', handleSaveCliPolicy);

    hostEl.querySelector('#btnOpsGoAgentSettings')?.addEventListener('click', () => navigateTo('agent-settings'));
    hostEl.querySelector('#btnOpsGoModelGateway')?.addEventListener('click', () => navigateTo('plugins', { pluginId: 'model-gateway' }));
  }

  loadAll();

  return () => {
    destroyed = true;
  };
}
