import { apiGet, apiPost } from './api.js';
import { esc, copyText, toast, confirmAction, badgeHtml } from './components.js';

const statusText = {
  unadvertised: '待设备发布',
  unapproved: '未批准',
  offline: '设备离线',
  distributed: '已发布 · 已批准',
};

const domainStatusText = {
  applied: '域名 DNS 已应用',
  pending: '域名 DNS 待应用',
  disabled: '域名规则未启用',
  unavailable: 'DNS 服务未连接',
  none: '未配置域名',
};

function isConflictError(err) {
  if (!err) return false;
  if (Number(err.status) === 409) return true;
  return /\b409\b|conflict|冲突|revision|版本已|过时/i.test(String(err.message || ''));
}

function normalizeMode(options) {
  const mode = typeof options === 'string' ? options : options?.mode;
  if (mode === 'rules' || mode === 'preview') return mode;
  return 'full';
}

function rulesExplainDetailsHtml() {
  return `<details class="mr-help-toggle">
      <summary>查看分流与 DNS 生效说明</summary>
      <div class="mr-flow" aria-label="选路方式">
        <div><span class="mr-flow-dot"></span><span>命中已发布、已批准的网段</span><strong>经组网网关访问</strong></div>
        <div><span class="mr-flow-dot is-default"></span><span>其他目标地址</span><strong>沿用客户端原有网络</strong></div>
      </div>
      <p class="mr-help">域名先解析为 IP，再匹配网段；更具体的网段优先。未命中网段的地址沿用原有网络，默认出口节点需在下方高级审批中另行勾选。</p>
      <p class="mr-help">保存后将域名及其子域名的 Split DNS 下发至组网客户端。取消“批准”会同时撤销该规则的域名 DNS；仅涉及 DNS 变更时会短暂重启 Headscale 控制端并自动重连。</p>
    </details>`;
}

function previewPanelInnerHtml() {
  return `<form id="mr-preview-form" class="mr-preview-form">
        <label for="mr-target">输入 IP 或完整域名进行实时路由诊断</label>
        <div class="mr-input-action">
          <input id="mr-target" placeholder="git.example.com 或 10.0.3.222" required maxlength="253" />
          <button class="btn btn-primary" type="submit">预览选路</button>
        </div>
      </form>
      <div class="mr-examples">
        <span>快捷诊断</span>
        ${['10.0.3.222', 'git.example.com', '1.1.1.1']
          .map((v) => `<button type="button" class="btn btn-ghost btn-sm mono" data-mr-example="${esc(v)}">${esc(v)}</button>`)
          .join('')}
      </div>
      <details class="mr-help-toggle">
        <summary>查看选路诊断说明</summary>
        <p class="mr-help">命中已应用的域名规则时，预览使用该规则指定的 DNS；其余域名使用管理服务器 DNS。客户端需开启接收 DNS 与子网路由，且网关可到达目标；预览结果不代表端到端连通性测试。</p>
      </details>
      <div id="mr-preview-result" aria-live="polite"></div>`;
}

export function routingPanelHtml(options = {}) {
  const mode = normalizeMode(options);

  if (mode === 'rules') {
    return `<section class="mesh-routing mr-mode-rules" aria-label="分流规则管理">
      <header class="mr-heading">
        <div>
          <span class="mr-eyebrow">SUBNET ROUTING &amp; SPLIT DNS</span>
          <h3>分流规则与 Split DNS</h3>
        </div>
        <div class="mr-heading-badges">
          <span class="badge badge-warn" id="mr-dirty-badge" hidden>未保存修改</span>
          <span class="badge badge-accent">按目标 IP 选路</span>
        </div>
      </header>
      ${rulesExplainDetailsHtml()}
      <div id="mr-rules" role="region" aria-label="子网分流规则">
        <div id="mr-conflict-host" hidden></div>
        <p class="muted" id="mr-loading">正在读取控制端规则…</p>
        <div id="mr-editor" hidden></div>
      </div>
      <p id="mr-message" class="mr-message" aria-live="polite"></p>
    </section>`;
  }

  if (mode === 'preview') {
    return `<section class="mesh-routing mr-mode-preview" aria-label="选路诊断">
      <header class="mr-heading">
        <div>
          <span class="mr-eyebrow">ROUTING DIAGNOSTICS</span>
          <h3>选路预览与诊断</h3>
        </div>
        <div class="mr-heading-badges">
          <span class="badge badge-accent">实时匹配已保存规则</span>
        </div>
      </header>
      <div id="mr-preview" role="region" aria-label="选路预览诊断">
        ${previewPanelInnerHtml()}
      </div>
    </section>`;
  }

  return `<section class="mesh-routing" aria-label="分流规则与路由诊断">
    <header class="mr-heading">
      <div>
        <span class="mr-eyebrow">SUBNET ROUTING &amp; SPLIT DNS</span>
        <h3>分流规则与路由诊断</h3>
      </div>
      <div class="mr-heading-badges">
        <span class="badge badge-warn" id="mr-dirty-badge" hidden>未保存修改</span>
        <span class="badge badge-accent">按目标 IP 选路</span>
      </div>
    </header>
    ${rulesExplainDetailsHtml()}
    <div class="mr-tabs" role="tablist" aria-label="分流诊断工具">
      <button type="button" role="tab" id="mr-rules-tab" aria-controls="mr-rules" aria-selected="true">
        规则管理 <span class="badge badge-neutral mono" id="mr-tab-rules-count">0</span>
      </button>
      <button type="button" role="tab" id="mr-preview-tab" aria-controls="mr-preview" aria-selected="false" tabindex="-1">
        选路预览 · 诊断
      </button>
    </div>
    <div id="mr-rules" role="tabpanel" aria-labelledby="mr-rules-tab">
      <div id="mr-conflict-host" hidden></div>
      <p class="muted" id="mr-loading">正在读取控制端规则…</p>
      <div id="mr-editor" hidden></div>
    </div>
    <div id="mr-preview" role="tabpanel" aria-labelledby="mr-preview-tab" hidden>
      ${previewPanelInnerHtml()}
    </div>
    <p id="mr-message" class="mr-message" aria-live="polite"></p>
  </section>`;
}

export async function mountRoutingPanel(root, node, onSaved, options = {}) {
  const mode = normalizeMode(options);
  const enableRules = mode === 'full' || mode === 'rules';
  const enablePreview = mode === 'full' || mode === 'preview';

  const editor = root.querySelector('#mr-editor');
  const message = root.querySelector('#mr-message');
  const conflictHost = root.querySelector('#mr-conflict-host');
  const dirtyBadge = root.querySelector('#mr-dirty-badge');
  const rulesCountEl = root.querySelector('#mr-tab-rules-count');

  let state = null;
  let rows = [];
  let dirty = false;
  let busy = false;
  const endpoint = `/api/mesh/nodes/${encodeURIComponent(node.id)}/routing-rules`;

  const syncHeaderMeta = () => {
    if (dirtyBadge) dirtyBadge.hidden = !dirty;
    if (rulesCountEl) rulesCountEl.textContent = String(rows.length);
    if (typeof options?.onDirtyChange === 'function') {
      options.onDirtyChange(dirty);
    }
  };

  const say = (text, error = false) => {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle('is-error', error);
  };

  const clearConflict = () => {
    if (!conflictHost) return;
    conflictHost.hidden = true;
    conflictHost.innerHTML = '';
  };

  const showConflictBanner = (detailText) => {
    if (!conflictHost) return;
    conflictHost.hidden = false;
    conflictHost.innerHTML = `
      <div class="mr-conflict-banner" role="alert">
        <div class="mr-conflict-body">
          <div class="mr-conflict-title">
            <span>⚠ 规则版本发生冲突（HTTP 409）</span>
            ${badgeHtml('需重新同步', 'warn')}
          </div>
          <div class="mr-conflict-desc">
            控制端规则或 Split DNS 版本已在其他位置更新，本次提交已被拦截以防止覆盖最新配置。
            ${detailText ? `<span class="mono muted">（${esc(detailText)}）</span>` : ''}
          </div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="mr-conflict-reload">
          ↻ 重新加载最新规则
        </button>
      </div>
    `;
    conflictHost.querySelector('#mr-conflict-reload')?.addEventListener('click', async () => {
      const btn = conflictHost.querySelector('#mr-conflict-reload');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '重新加载中…';
      }
      await load({ notifySuccess: true });
    });
  };

  const markDirty = () => {
    dirty = true;
    syncHeaderMeta();
    say('有未应用的修改。点击“保存并应用规则”后生效。');
  };

  const confirmDiscard = async (actionLabel = '继续操作') => {
    if (!dirty) return true;
    return confirmAction({
      title: '丢弃未保存的分流规则修改？',
      message: `当前有尚未保存的分流规则修改，${actionLabel}将丢失这些本地改动，确定继续吗？`,
      confirmLabel: '放弃修改',
      danger: true,
    });
  };

  if (mode === 'full') {
    const tabs = [...root.querySelectorAll('.mr-tabs [role="tab"]')];
    const selectTab = (tab) => {
      tabs.forEach((t) => {
        const active = t === tab;
        t.setAttribute('aria-selected', String(active));
        t.tabIndex = active ? 0 : -1;
        const panel = root.querySelector(`#${t.getAttribute('aria-controls')}`);
        if (panel) panel.hidden = !active;
      });
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => selectTab(tab));
      tab.addEventListener('keydown', (e) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
          e.preventDefault();
          const t =
            tabs[
              e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? tabs.length - 1
                  : (index + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length
            ];
          selectTab(t);
          t.focus();
        }
      });
    });
  }

  function command() {
    const advertised = Array.isArray(state?.advertisedRoutes) ? state.advertisedRoutes : [];
    const routes = [...new Set([...advertised, ...rows.filter((r) => r.enabled).map((r) => r.cidr)])];
    const suffix = `set --advertise-routes=${routes.length ? routes.join(',') : '""'}`;
    return `# 在此网关的管理员 PowerShell 中执行\n& "$env:ProgramFiles\\Tailscale\\tailscale.exe" ${suffix}\n\n# Linux / macOS\nsudo tailscale ${suffix}`;
  }

  function renderCommand() {
    const cmdEl = root.querySelector('#mr-command');
    if (cmdEl) cmdEl.textContent = command();
  }

  function render() {
    if (!editor || !state) return;
    editor.hidden = false;
    syncHeaderMeta();

    editor.innerHTML = `<div class="mr-list-head">
        <span>${esc(state.nodeName)} · <strong class="mono">${rows.length}</strong> 条子网规则</span>
        <button type="button" class="btn btn-ghost btn-sm" id="mr-reload">↻ 刷新规则</button>
      </div>
      <div class="mr-dns-state ${state.dns?.configured ? 'is-ok' : 'is-error'}">
        ${
          state.dns?.configured
            ? '✓ 已连接 Headscale DNS 配置服务 · Split DNS 规则将下发至整个组网'
            : `⚠ ${esc(state.dns?.error || 'DNS 配置服务未连接，不能应用域名规则')}`
        }
      </div>
      <div class="mr-rule-list">${
        rows.length
          ? rows
              .map(
                (r, i) => `<article class="mr-rule" data-mr-row="${i}">
        <div class="mr-rule-head">
          <code>${esc(r.cidr)}</code>
          <span class="badge ${r.status === 'distributed' ? 'badge-ok' : r.status === 'unapproved' ? 'badge-warn' : 'badge-neutral'}">${esc(statusText[r.status] || '待保存')}</span>
          <label class="mr-enable"><input type="checkbox" data-mr-field="enabled" ${r.enabled ? 'checked' : ''} aria-label="批准 ${esc(r.cidr)}">批准</label>
          ${!r.advertised ? '<button type="button" class="btn btn-ghost btn-sm" data-mr-remove>移除</button>' : ''}
        </div>
        <div class="mr-rule-fields">
          <label>规则名称<input data-mr-field="label" value="${esc(r.label)}" maxlength="60" placeholder="例如：公司内网" /></label>
          <label>生效域名（含子域名）<input data-mr-field="domains" value="${esc((r.domains || []).join(', '))}" placeholder="例如：example.com" maxlength="3100" /></label>
        </div>
        <div class="mr-domain-policy">
          <label>此域名使用的 DNS 服务器<input data-mr-field="nameservers" value="${esc((r.nameservers || ['1.1.1.1', '1.0.0.1']).join(', '))}" placeholder="1.1.1.1, 1.0.0.1" maxlength="200" /></label>
          <span class="badge ${r.domainStatus === 'applied' ? 'badge-ok' : r.domainStatus === 'unavailable' ? 'badge-danger' : 'badge-neutral'}">${esc(domainStatusText[r.domainStatus] || '待保存应用')}</span>
        </div>
        ${r.status === 'unadvertised' ? '<p class="mr-help">需在此网关发布该网段；仅批准不会使路由生效。</p>' : ''}
      </article>`
              )
              .join('')
          : '<p class="mr-help">还没有子网规则。添加网段后，在此设备上发布即可将它作为网关。</p>'
      }</div>
      <form id="mr-add-form" class="mr-add-form">
        <strong>添加子网规则</strong>
        <div class="mr-input-action">
          <label class="sr-only" for="mr-new-cidr">子网 CIDR</label>
          <input id="mr-new-cidr" placeholder="网段 CIDR，例如 10.8.0.0/16（支持 IPv4 / IPv6）" required maxlength="64" />
          <button class="btn btn-tonal" type="submit">＋ 添加网段</button>
        </div>
      </form>
      <div class="mr-save-row">
        <span class="mr-help">应用域名 Split DNS 与子网审批</span>
        <button type="button" class="btn btn-primary" id="mr-save">保存并应用规则</button>
      </div>
      <details class="mr-command-details">
        <summary>设备发布命令与接入说明</summary>
        <p class="mr-help">页面不能直接修改远端设备。命令保留设备目前发布的网段，并添加已勾选的网段；发布列表会整体替换，请核对后执行。Linux 网关还需开启 IP 转发。</p>
        <pre id="mr-command"></pre>
        <button type="button" class="btn btn-tonal btn-sm" id="mr-copy-command">复制命令</button>
        <p class="mr-help">Windows / Linux 客户端需启用接收 DNS 与子网路由：<code>tailscale set --accept-dns=true --accept-routes=true</code>。iPad / iPhone 需开启 Use Tailscale DNS 和子网路由。</p>
      </details>`;

    renderCommand();

    editor.querySelectorAll('[data-mr-row]').forEach((el) => {
      const index = Number(el.dataset.mrRow);
      el.querySelectorAll('[data-mr-field]').forEach((input) =>
        input.addEventListener('input', () => {
          const key = input.dataset.mrField;
          rows[index][key] =
            key === 'enabled'
              ? input.checked
              : ['domains', 'nameservers'].includes(key)
                ? input.value.split(/[,，\s]+/).filter(Boolean)
                : input.value;
          if (['domains', 'nameservers', 'enabled'].includes(key)) {
            const badge = el.querySelector('.mr-domain-policy .badge');
            if (badge) {
              badge.textContent = '修改未应用';
              badge.className = 'badge badge-warn';
            }
          }
          markDirty();
          renderCommand();
        })
      );
      el.querySelector('[data-mr-remove]')?.addEventListener('click', () => {
        rows.splice(index, 1);
        markDirty();
        render();
      });
    });

    editor.querySelector('#mr-reload')?.addEventListener('click', async () => {
      if (dirty) {
        const ok = await confirmDiscard('刷新规则');
        if (!ok) return;
      }
      await load({ notifySuccess: true });
    });

    editor.querySelector('#mr-copy-command')?.addEventListener('click', () => copyText(command(), '已复制设备发布命令'));

    editor.querySelector('#mr-add-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = editor.querySelector('#mr-new-cidr');
      try {
        // Server validation and normalization, without persisting or changing approvals.
        const result = await apiPost('/api/mesh/validate-routing-rule', { cidr: input.value });
        if (rows.some((r) => r.cidr === result.cidr)) throw new Error('该网段已在规则列表中');
        if (rows.length >= 64) throw new Error('最多配置 64 条子网规则');
        rows.push({
          cidr: result.cidr,
          label: '',
          domains: [],
          nameservers: ['1.1.1.1', '1.0.0.1'],
          enabled: true,
          advertised: false,
          status: 'draft',
        });
        markDirty();
        render();
        editor.querySelector('.mr-rule:last-child input[data-mr-field="label"]')?.focus();
      } catch (err) {
        say(err.message, true);
      }
    });

    editor.querySelector('#mr-save')?.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      clearConflict();
      const button = editor.querySelector('#mr-save');
      button.disabled = true;
      button.textContent = '正在保存…';
      // Freeze inputs while the exact displayed revision is being submitted.
      editor.querySelectorAll('input,button').forEach((el) => {
        el.disabled = true;
      });
      try {
        state = await apiPost(endpoint, {
          revision: state.revision,
          dnsRevision: state.dns?.revision,
          rules: rows.map(({ cidr, label, domains, nameservers, enabled }) => ({
            cidr,
            label,
            domains,
            nameservers,
            enabled,
          })),
        });
        rows = structuredClone(state.rules);
        dirty = false;
        clearConflict();
        render();
        say('规则已应用至控制端。客户端需接收 DNS 和子网路由；新网段仍需设备发布。');
        toast('已应用域名 DNS 与子网审批', 'ok');
        await onSaved?.();
      } catch (err) {
        editor.querySelectorAll('input,button').forEach((el) => {
          el.disabled = false;
        });
        button.textContent = '保存并应用规则';
        if (isConflictError(err)) {
          say('');
          showConflictBanner(err?.message || '');
          toast('规则版本冲突（409），请重新加载最新规则', 'warn');
        } else {
          say(err?.message || '保存规则失败', true);
        }
      } finally {
        busy = false;
      }
    });
  }

  async function load({ notifySuccess = false } = {}) {
    if (!enableRules) return;
    try {
      state = await apiGet(endpoint);
      if (!root.isConnected) return;
      rows = structuredClone(state.rules);
      dirty = false;
      clearConflict();
      const loadingEl = root.querySelector('#mr-loading');
      if (loadingEl) loadingEl.hidden = true;
      render();
      say('');
      if (notifySuccess) {
        toast('已加载控制端最新分流规则', 'ok');
      }
    } catch (err) {
      say(err?.message || '读取控制端规则失败', true);
      const loadingEl = root.querySelector('#mr-loading');
      if (loadingEl) {
        loadingEl.hidden = false;
        loadingEl.innerHTML = '<button type="button" class="btn btn-tonal btn-sm" id="mr-retry-load">重试加载规则</button>';
        loadingEl.querySelector('#mr-retry-load')?.addEventListener('click', () => load({ notifySuccess: false }));
      }
    }
  }

  if (enablePreview) {
    const previewForm = root.querySelector('#mr-preview-form');
    if (previewForm) {
      previewForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const button = previewForm.querySelector('button');
        if (button) button.disabled = true;
        const output = root.querySelector('#mr-preview-result');
        if (output) {
          output.innerHTML = '<div class="muted mr-preview-loading">正在解析并匹配已保存的控制端路由…</div>';
        }
        try {
          const result = await apiPost('/api/mesh/routing-preview', { target: root.querySelector('#mr-target').value });
          const sourceBadge =
            result.source === 'ip'
              ? badgeHtml('直接匹配 IP', 'accent')
              : result.source === 'policy-dns'
                ? badgeHtml(`Split DNS: ${result.matchedDomain}`, 'ok')
                : badgeHtml('管理服务器 DNS', 'neutral');
          const sourceDetail =
            result.source === 'policy-dns'
              ? `DNS ${(result.nameservers || []).join(', ')} · 使用已保存规则`
              : '使用已保存的控制端路由规则';
          const answers = Array.isArray(result.answers) ? result.answers : [];
          if (output) {
            output.innerHTML = `
              <div class="mr-preview-meta">
                ${sourceBadge}
                <span class="muted">${esc(sourceDetail)}</span>
              </div>
              ${
                answers.length
                  ? answers
                      .map((a) => {
                        const destBadge =
                          a.kind === 'mesh'
                            ? badgeHtml('→ 组网子网路由', 'accent')
                            : a.kind === 'peer'
                              ? badgeHtml('→ 组网设备直连', 'ok')
                              : badgeHtml('→ 客户端原有网络', 'neutral');
                        const matchesHtml = (a.matches || [])
                          .map(
                            (m) => `
                              <small class="mr-result-match">
                                <code class="mono">${esc(m.cidr)}</code>
                                <span>经 ${esc(m.nodeName)}</span>
                                ${m.online ? badgeHtml('网关在线', 'ok') : badgeHtml('设备离线 · 当前不可用', 'danger')}
                              </small>
                            `
                          )
                          .join('');
                        return `
                          <div class="mr-result ${a.kind !== 'default' ? 'is-mesh' : ''}">
                            <div class="mr-result-head">
                              <strong class="mono">${esc(a.ip)}</strong>
                              ${destBadge}
                            </div>
                            ${matchesHtml}
                            ${a.pending?.length ? `<small>${badgeHtml('待发布', 'warn')} 存在未发布的审批，网关宣告后才会生效</small>` : ''}
                          </div>
                        `;
                      })
                      .join('')
                  : '<div class="muted mr-preview-empty">未返回解析地址。</div>'
              }
            `;
          }
        } catch (err) {
          if (output) {
            output.innerHTML = `<div class="text-danger mr-preview-error">${esc(err?.message || '诊断失败')}</div>`;
          }
        } finally {
          if (button) button.disabled = false;
        }
      });

      root.querySelectorAll('[data-mr-example]').forEach((button) =>
        button.addEventListener('click', () => {
          const targetInput = root.querySelector('#mr-target');
          if (targetInput) targetInput.value = button.dataset.mrExample;
          previewForm.requestSubmit();
        })
      );
    }
  }

  if (enableRules) {
    await load();
  }

  return {
    isDirty: () => dirty,
    reload: (opts) => load(opts),
    confirmDiscard,
  };
}
