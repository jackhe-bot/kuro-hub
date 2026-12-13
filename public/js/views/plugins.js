/**
 * Kuro Hub — First-Class Full-Page Plugin Configuration Center (`#/plugins`)
 *
 * Mounts `renderPluginManagerPanel` inside a full-page Panel shell and supports
 * deep-linking directly to a specific plugin's config drawer via `#/plugins?plugin=<id>`
 * or `ctx.routeParams.pluginId` / `ctx.routeParams.plugin`.
 */

function resolvePluginManagerImportUrl() {
  const absPath = '/js/components/plugin-manager.js';
  const manifest = typeof window !== 'undefined' ? window.__KURO_ASSET_MANIFEST__ : null;
  const manifestMap =
    manifest && typeof manifest === 'object'
      ? manifest.assets && typeof manifest.assets === 'object'
        ? manifest.assets
        : manifest
      : null;
  const ver =
    manifestMap && typeof manifestMap[absPath] === 'string' && manifestMap[absPath].trim()
      ? manifestMap[absPath].trim()
      : '20261214v162';
  return `../components/plugin-manager.js?v=${encodeURIComponent(ver)}`;
}

function resolveInitialPluginId(ctx = {}) {
  try {
    const hash = String(window.location.hash || '');
    const qIdx = hash.indexOf('?');
    if (qIdx >= 0) {
      const sp = new URLSearchParams(hash.slice(qIdx + 1));
      const fromHash = String(sp.get('plugin') || sp.get('pluginId') || '').trim();
      if (fromHash) return fromHash;
    }
  } catch {
    // ignore hash parsing errors
  }

  const direct = String(ctx?.routeParams?.pluginId || ctx?.routeParams?.plugin || '').trim();
  if (direct) return direct;

  if (typeof ctx?.consumeRouteParams === 'function') {
    try {
      const consumed = ctx.consumeRouteParams();
      const fromConsumed = String(consumed?.pluginId || consumed?.plugin || '').trim();
      if (fromConsumed) return fromConsumed;
    } catch {
      // ignore route params errors
    }
  }

  return '';
}

export async function renderView(hostEl, ctx = {}) {
  let destroyed = false;
  let panelCleanup = null;

  const initialPluginId = resolveInitialPluginId(ctx);

  hostEl.innerHTML = `
    <div class="plugins-center-page" style="display:flex;flex-direction:column;gap:14px;width:100%;max-width:1380px;margin:0 auto;">
      <header class="bento-card" style="padding:16px 20px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;">
        <div style="min-width:0;">
          <h1 style="margin:0;font-size:18px;font-weight:750;letter-spacing:-0.015em;display:flex;align-items:center;gap:8px;">
            <span aria-hidden="true">🧩</span>
            <span>插件配置中心</span>
          </h1>
          <p class="muted" style="margin:4px 0 0;font-size:12.5px;line-height:1.5;">
            统一管理内置插件与自定义扩展、参数与 Vault 凭据、Panel 导航编排、AI / MCP 工具授权及物理隔离存储
          </p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
          <button type="button" class="btn btn-ghost btn-sm" id="btnPluginsGoSystemSettings">系统设置</button>
        </div>
      </header>

      <section class="bento-card" style="padding:18px 20px;">
        <div id="pluginsCenterMount">
          <div style="display:flex;flex-direction:column;gap:10px;padding:8px 0;">
            <div class="skeleton-row" style="width:32%;height:16px;border-radius:8px;"></div>
            <div class="skeleton-row" style="width:100%;height:110px;border-radius:16px;"></div>
            <div class="skeleton-row" style="width:100%;height:110px;border-radius:16px;"></div>
          </div>
        </div>
      </section>
    </div>
  `;

  hostEl.querySelector('#btnPluginsGoSystemSettings')?.addEventListener('click', () => {
    if (typeof ctx?.openSettings === 'function') {
      ctx.openSettings();
    } else {
      window.dispatchEvent(new CustomEvent('homenet:open-settings'));
    }
  });

  const innerEl = hostEl.querySelector('#pluginsCenterMount');
  try {
    const mod = await import(resolvePluginManagerImportUrl());
    if (destroyed || !innerEl) return () => {};
    if (typeof mod.ensurePluginManagerStyles === 'function') {
      mod.ensurePluginManagerStyles();
    }
    if (typeof mod.renderPluginManagerPanel === 'function') {
      panelCleanup = mod.renderPluginManagerPanel(innerEl, ctx, {
        initialPluginId,
        initialTab: 'config',
      });
    }
  } catch (err) {
    if (!destroyed && innerEl) {
      innerEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-title">插件配置中心加载失败</div>
          <div class="empty-state-desc">${String(err?.message || '无法加载插件管理模块').replace(/[<>&"]/g, '')}</div>
        </div>
      `;
    }
  }

  return () => {
    destroyed = true;
    if (typeof panelCleanup === 'function') {
      try {
        panelCleanup();
      } catch {
        // ignore cleanup errors
      }
      panelCleanup = null;
    }
  };
}
