import crypto from 'node:crypto';

function sanitizePreAuthKey(raw) {
  // Strictly strip plaintext `key` from list responses
  const expiration = raw.expiration || raw.expiresAt || '';
  const expired = expiration ? Date.parse(expiration) <= Date.now() : false;
  return {
    id: String(raw.id || ''),
    user: typeof raw.user === 'object' ? String(raw.user?.name || raw.user?.id || '') : String(raw.user || ''),
    reusable: Boolean(raw.reusable),
    ephemeral: Boolean(raw.ephemeral),
    used: Boolean(raw.used),
    expired,
    expiration,
    createdAt: raw.createdAt || '',
    aclTags: Array.isArray(raw.aclTags) ? raw.aclTags.map(String) : [],
  };
}

function sanitizeNode(raw) {
  const rawIps = Array.isArray(raw.ipAddresses) ? raw.ipAddresses : [];
  const ipAddresses = Array.from(
    new Set(
      [...rawIps, raw.ipv4, raw.ipv6]
        .map((ip) => String(ip || '').trim())
        .filter(Boolean)
    )
  );
  const ipv4 = ipAddresses.find((ip) => !ip.includes(':')) || '';
  const ipv6 = ipAddresses.find((ip) => ip.includes(':')) || '';

  // Compatible with Headscale v0.23 ~ v0.29.7
  const availableRoutes = Array.from(
    new Set([
      ...(Array.isArray(raw.availableRoutes) ? raw.availableRoutes : []),
      ...(Array.isArray(raw.subnetRoutes) ? raw.subnetRoutes : []),
    ])
  ).map(String);

  const approvedRoutes = Array.from(
    new Set(Array.isArray(raw.approvedRoutes) ? raw.approvedRoutes : [])
  ).map(String);

  const approvedSet = new Set(approvedRoutes);
  const pendingRoutes = availableRoutes.filter((r) => !approvedSet.has(r));

  const exitRoutes = ['0.0.0.0/0', '::/0'];
  const hasExitNode = availableRoutes.some((r) => exitRoutes.includes(r));
  const exitNodeApproved = approvedRoutes.some((r) => exitRoutes.includes(r));

  const tags = Array.from(
    new Set([
      ...(Array.isArray(raw.tags) ? raw.tags : []),
      ...(Array.isArray(raw.forcedTags) ? raw.forcedTags : []),
      ...(Array.isArray(raw.validTags) ? raw.validTags : []),
    ])
  ).map(String);

  const rawOs =
    raw.os ||
    raw.hostinfo?.os ||
    raw.hostInfo?.os ||
    raw.hostinfo?.OS ||
    raw.hostInfo?.OS ||
    '';
  const clientVersion = String(
    raw.clientVersion || raw.hostinfo?.version || raw.hostInfo?.version || ''
  ).trim();
  const os = String(rawOs || '').trim();

  return {
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    givenName: String(raw.givenName || raw.name || ''),
    user: typeof raw.user === 'object' ? String(raw.user?.name || raw.user?.id || '') : String(raw.user || ''),
    os,
    ...(clientVersion ? { clientVersion } : {}),
    ipAddresses,
    ipv4,
    ipv6,
    online: Boolean(raw.online),
    lastSeen: raw.lastSeen || '',
    createdAt: raw.createdAt || '',
    expiry: raw.expiry || null,
    registerMethod: String(raw.registerMethod || 'REGISTER_METHOD_AUTH_KEY'),
    availableRoutes,
    approvedRoutes,
    pendingRoutes,
    hasExitNode,
    exitNodeApproved,
    tags,
  };
}

export function buildJoinCommands(controlUrl, authKey, tags = []) {
  const url = controlUrl || 'https://hs.example.com';
  const tagFlag = Array.isArray(tags) && tags.length > 0 ? ` --advertise-tags=${tags.join(',')}` : '';
  return {
    linux: `sudo tailscale up --login-server=${url} --authkey=${authKey}${tagFlag}`,
    macos: `tailscale up --login-server=${url} --authkey=${authKey}${tagFlag}`,
    windows: `tailscale up --login-server=${url} --authkey=${authKey}${tagFlag} --unattended`,
    docker: `docker run -d --name tailscale --cap-add=NET_ADMIN --device=/dev/net/tun -e TS_AUTHKEY=${authKey} -e TS_EXTRA_ARGS="--login-server=${url}${tagFlag}" tailscale/tailscale:latest`,
    subnetRouter: `sudo tailscale up --login-server=${url} --authkey=${authKey} --advertise-routes=10.0.0.0/24${tagFlag}`,
    exitNode: `sudo tailscale up --login-server=${url} --authkey=${authKey} --advertise-exit-node${tagFlag}`,
  };
}

export class HeadscaleAdapter {
  constructor(config) {
    this.config = config;
    this.url = config.headscale.url;
    this.apiKey = config.headscale.apiKey;
    this.isDemo = Boolean(config.demoMode);
    this.isUnconfigured = !this.isDemo && !this.url;
    this.controlUrl =
      config.headscale.controlUrl || config.headscale.url || (this.isDemo ? 'https://hs.example.com' : '');
    this.headplanePublicUrl = config.headscale.headplanePublicUrl || '';
    this._initDemoState();
  }

  _initDemoState() {
    const now = new Date();
    const iso = (offsetMs = 0) => new Date(now.getTime() + offsetMs).toISOString();
    this._demoUsers = [
      { id: '1', name: 'homelab', displayName: 'HomeLab Owner', email: 'admin@example.com' },
      { id: '2', name: 'servers', displayName: 'Infrastructure Nodes', email: 'ops@example.com' },
    ];
    this._demoNodes = [
      {
        id: '101',
        name: 'synology-ds923',
        givenName: 'nas-gateway',
        user: { id: '1', name: 'homelab' },
        ipAddresses: ['100.64.0.1', 'fd7a:115c:a1e0::1'],
        online: true,
        lastSeen: iso(-12000),
        createdAt: iso(-86400000 * 30),
        expiry: null,
        registerMethod: 'REGISTER_METHOD_AUTH_KEY',
        availableRoutes: ['10.0.0.0/24', '0.0.0.0/0'],
        approvedRoutes: ['10.0.0.0/24'],
        tags: ['tag:lan-gateway'],
      },
      {
        id: '102',
        name: 'macbook-pro-m3',
        givenName: 'workstation-dev',
        user: { id: '1', name: 'homelab' },
        ipAddresses: ['100.64.0.2', 'fd7a:115c:a1e0::2'],
        online: true,
        lastSeen: iso(-5000),
        createdAt: iso(-86400000 * 21),
        expiry: null,
        registerMethod: 'REGISTER_METHOD_OIDC',
        availableRoutes: [],
        approvedRoutes: [],
        tags: ['tag:client'],
      },
      {
        id: '103',
        name: 'debian-us-lax01',
        givenName: 'us-edge-vps',
        user: { id: '2', name: 'servers' },
        ipAddresses: ['100.64.0.10', 'fd7a:115c:a1e0::10'],
        online: true,
        lastSeen: iso(-8000),
        createdAt: iso(-86400000 * 15),
        expiry: null,
        registerMethod: 'REGISTER_METHOD_AUTH_KEY',
        availableRoutes: ['198.51.100.0/24'],
        approvedRoutes: [],
        tags: ['tag:vps'],
      },
      {
        id: '104',
        name: 'ubuntu-hk-edge02',
        givenName: 'hk-edge-vps',
        user: { id: '2', name: 'servers' },
        ipAddresses: ['100.64.0.11', 'fd7a:115c:a1e0::11'],
        online: true,
        lastSeen: iso(-3000),
        createdAt: iso(-86400000 * 12),
        expiry: null,
        registerMethod: 'REGISTER_METHOD_AUTH_KEY',
        availableRoutes: [],
        approvedRoutes: [],
        tags: ['tag:vps'],
      },
      {
        id: '105',
        name: 'iphone-16-pro',
        givenName: 'mobile-phone',
        user: { id: '1', name: 'homelab' },
        ipAddresses: ['100.64.0.20'],
        online: false,
        lastSeen: iso(-3600000 * 6),
        createdAt: iso(-86400000 * 7),
        expiry: null,
        registerMethod: 'REGISTER_METHOD_AUTH_KEY',
        availableRoutes: [],
        approvedRoutes: [],
        tags: ['tag:mobile'],
      },
    ];
    this._demoKeys = [
      {
        id: '201',
        user: 'homelab',
        key: 'demo-secret-key-must-never-leak-in-list',
        reusable: true,
        ephemeral: false,
        used: true,
        expiration: iso(86400000 * 30),
        createdAt: iso(-86400000 * 5),
        aclTags: ['tag:client'],
      },
    ];
    this._demoSeq = 300;
  }

  _assertConfigured() {
    if (this.isUnconfigured) {
      const err = new Error('Headscale is not configured (set HEADSCALE_URL)');
      err.statusCode = 503;
      throw err;
    }
  }

  async _api(pathname, options = {}) {
    if (!this.apiKey) {
      throw new Error('HEADSCALE_API_KEY or HEADSCALE_API_KEY_FILE is not configured');
    }
    const res = await fetch(`${this.url}${pathname}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Headscale API ${pathname} failed (HTTP ${res.status}): ${errText.slice(0, 160)}`);
    }
    if (res.status === 204) return {};
    return res.json();
  }

  _buildOverviewPayload({ mode, status, users, nodes, preAuthKeys, message = '' }) {
    const online = nodes.filter((n) => n.online).length;
    const approvedRoutes = nodes.reduce((acc, n) => acc + n.approvedRoutes.length, 0);
    const pendingRoutes = nodes.reduce((acc, n) => acc + n.pendingRoutes.length, 0);
    const activeKeys = preAuthKeys.filter((k) => !k.expired && (!k.used || k.reusable)).length;

    return {
      mode,
      status,
      message,
      controlUrl: this.controlUrl,
      headplanePublicUrl: this.headplanePublicUrl,
      users,
      nodes,
      preAuthKeys,
      summary: {
        total: nodes.length,
        online,
        offline: nodes.length - online,
        approvedRoutes,
        pendingRoutes,
        activeKeys,
      },
    };
  }

  async getOverview() {
    if (this.isUnconfigured) {
      return {
        status: 'unconfigured',
        mode: 'unconfigured',
        configured: false,
        message: 'Headscale is not configured',
        controlUrl: this.controlUrl,
        headplanePublicUrl: this.headplanePublicUrl,
        users: [],
        nodes: [],
        routes: [],
        preAuthKeys: [],
        summary: {
          totalNodes: 0,
          onlineNodes: 0,
          total: 0,
          online: 0,
          offline: 0,
          approvedRoutes: 0,
          pendingRoutes: 0,
          activeKeys: 0,
        },
      };
    }

    if (this.isDemo) {
      const nodes = this._demoNodes.map(sanitizeNode);
      const preAuthKeys = this._demoKeys.map(sanitizePreAuthKey);
      return this._buildOverviewPayload({
        mode: 'demo',
        status: 'demo',
        users: this._demoUsers,
        nodes,
        preAuthKeys,
      });
    }

    try {
      const [usersRes, nodesRes] = await Promise.all([
        this._api('/api/v1/user'),
        this._api('/api/v1/node'),
      ]);

      const rawUsers = Array.isArray(usersRes.users) ? usersRes.users : [];
      const users = rawUsers.map((u) => ({
        id: String(u.id || ''),
        name: String(u.name || ''),
        displayName: String(u.displayName || u.name || ''),
        email: String(u.email || ''),
      }));

      const rawNodes = Array.isArray(nodesRes.nodes) ? nodesRes.nodes : [];
      const nodes = rawNodes.map(sanitizeNode);

      // Fetch preauthkeys per user (compatible across Headscale 0.23 - 0.29.7)
      const keyLists = await Promise.all(
        users.map(async (u) => {
          try {
            const q = u.id ? `?user=${encodeURIComponent(u.id)}` : `?user=${encodeURIComponent(u.name)}`;
            const res = await this._api(`/api/v1/preauthkey${q}`);
            return Array.isArray(res.preAuthKeys) ? res.preAuthKeys : [];
          } catch {
            try {
              const res = await this._api(`/api/v1/preauthkey?user=${encodeURIComponent(u.name)}`);
              return Array.isArray(res.preAuthKeys) ? res.preAuthKeys : [];
            } catch {
              return [];
            }
          }
        })
      );

      const seenKeyIds = new Set();
      const preAuthKeys = [];
      for (const list of keyLists) {
        for (const raw of list) {
          const item = sanitizePreAuthKey(raw);
          if (item.id && seenKeyIds.has(item.id)) continue;
          if (item.id) seenKeyIds.add(item.id);
          preAuthKeys.push(item);
        }
      }

      return this._buildOverviewPayload({
        mode: 'live',
        status: 'connected',
        users,
        nodes,
        preAuthKeys,
      });
    } catch (err) {
      return this._buildOverviewPayload({
        mode: 'live',
        status: 'error',
        message: err.message,
        users: [],
        nodes: [],
        preAuthKeys: [],
      });
    }
  }

  async createPreAuthKey({ user = 'homelab', reusable = false, ephemeral = false, expirationHours = 24, aclTags = [] } = {}) {
    this._assertConfigured();
    const cleanTags = Array.isArray(aclTags)
      ? aclTags.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const expIso = new Date(
      Date.now() + Math.max(1, Number(expirationHours || 24)) * 3600 * 1000
    ).toISOString();

    if (this.isDemo) {
      this._demoSeq += 1;
      const keyPlain = `hskey-demo-${crypto.randomBytes(16).toString('hex')}`;
      const record = {
        id: String(this._demoSeq),
        user: String(user || 'homelab'),
        key: keyPlain,
        reusable: Boolean(reusable),
        ephemeral: Boolean(ephemeral),
        used: false,
        expiration: expIso,
        createdAt: new Date().toISOString(),
        aclTags: cleanTags,
      };
      this._demoKeys.unshift(record);
      return {
        preAuthKey: {
          id: record.id,
          user: record.user,
          key: keyPlain, // Returned once on creation only
          reusable: record.reusable,
          ephemeral: record.ephemeral,
          expiration: record.expiration,
          aclTags: record.aclTags,
        },
        commands: buildJoinCommands(this.controlUrl, keyPlain, cleanTags),
        controlUrl: this.controlUrl,
      };
    }

    const res = await this._api('/api/v1/preauthkey', {
      method: 'POST',
      body: JSON.stringify({
        user: String(user),
        reusable: Boolean(reusable),
        ephemeral: Boolean(ephemeral),
        expiration: expIso,
        aclTags: cleanTags,
      }),
    });

    const created = res.preAuthKey || res;
    const keyPlain = String(created.key || '');
    return {
      preAuthKey: {
        id: String(created.id || ''),
        user: typeof created.user === 'object' ? String(created.user?.name || user) : String(created.user || user),
        key: keyPlain,
        reusable: Boolean(created.reusable),
        ephemeral: Boolean(created.ephemeral),
        expiration: created.expiration || expIso,
        aclTags: Array.isArray(created.aclTags) ? created.aclTags : cleanTags,
      },
      commands: buildJoinCommands(this.controlUrl, keyPlain, cleanTags),
      controlUrl: this.controlUrl,
    };
  }

  async expirePreAuthKey({ user = '', keyId = '', key = '' } = {}) {
    this._assertConfigured();
    if (this.isDemo) {
      const target = this._demoKeys.find(
        (k) => (keyId && k.id === String(keyId)) || (key && k.key === String(key))
      );
      if (!target) {
        const err = new Error('Pre-auth key not found');
        err.statusCode = 404;
        throw err;
      }
      target.expiration = new Date(Date.now() - 1000).toISOString();
      return { ok: true };
    }

    await this._api('/api/v1/preauthkey/expire', {
      method: 'POST',
      body: JSON.stringify({
        user: String(user || ''),
        ...(keyId ? { id: String(keyId) } : {}),
        ...(key ? { key: String(key) } : {}),
      }),
    });
    return { ok: true };
  }

  async approveRoutes(nodeId, routes = []) {
    this._assertConfigured();
    const cleanRoutes = Array.isArray(routes)
      ? routes.map((r) => String(r).trim()).filter(Boolean)
      : [];

    if (this.isDemo) {
      const target = this._demoNodes.find((n) => n.id === String(nodeId));
      if (!target) {
        const err = new Error('Mesh node not found');
        err.statusCode = 404;
        throw err;
      }
      target.approvedRoutes = cleanRoutes;
      return { ok: true, node: sanitizeNode(target) };
    }

    const res = await this._api(`/api/v1/node/${encodeURIComponent(nodeId)}/approve_routes`, {
      method: 'POST',
      body: JSON.stringify({ routes: cleanRoutes }),
    });
    return { ok: true, node: sanitizeNode(res.node || res) };
  }

  async renameNode(nodeId, newName) {
    this._assertConfigured();
    const cleanName = String(newName || '').trim();
    if (!cleanName) {
      const err = new Error('New node name is required');
      err.statusCode = 400;
      throw err;
    }

    if (this.isDemo) {
      const target = this._demoNodes.find((n) => n.id === String(nodeId));
      if (!target) {
        const err = new Error('Mesh node not found');
        err.statusCode = 404;
        throw err;
      }
      target.givenName = cleanName;
      return { ok: true, node: sanitizeNode(target) };
    }

    const res = await this._api(
      `/api/v1/node/${encodeURIComponent(nodeId)}/rename/${encodeURIComponent(cleanName)}`,
      { method: 'POST' }
    );
    return { ok: true, node: sanitizeNode(res.node || res) };
  }

  async deleteNode(nodeId) {
    this._assertConfigured();
    if (this.isDemo) {
      const idx = this._demoNodes.findIndex((n) => n.id === String(nodeId));
      if (idx === -1) {
        const err = new Error('Mesh node not found');
        err.statusCode = 404;
        throw err;
      }
      this._demoNodes.splice(idx, 1);
      return { ok: true };
    }

    await this._api(`/api/v1/node/${encodeURIComponent(nodeId)}`, {
      method: 'DELETE',
    });
    return { ok: true };
  }
}
