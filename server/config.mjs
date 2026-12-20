import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');

function parseDotEnvFile(envPath) {
  const result = {};
  if (!fs.existsSync(envPath)) return result;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) result[key] = val;
  }
  return result;
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseIntSafe(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseCsv(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseIntList(value, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const seen = new Set();
  const out = [];
  for (const item of parseCsv(value)) {
    if (!/^\d+$/.test(item)) continue;
    const n = Number.parseInt(item, 10);
    if (Number.isInteger(n) && n >= min && n <= max && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function parseVmIpHints(value) {
  const out = {};
  for (const pair of parseCsv(value)) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const rawId = pair.slice(0, eq).trim();
    const rawIp = pair.slice(eq + 1).trim();
    if (!/^\d+$/.test(rawId) || !rawIp || /[\x00-\x1f\x7f\s]/.test(rawIp)) continue;
    const vmid = Number.parseInt(rawId, 10);
    if (vmid >= 100 && vmid <= 999999999) {
      out[String(vmid)] = rawIp.slice(0, 64);
    }
  }
  return out;
}

function readSecretFromFile(filePath) {
  if (!filePath) return '';
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8').trim();
    }
  } catch {
    return '';
  }
  return '';
}

const COOKIE_DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function normalizeCookieDomain(raw) {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return '';
  if (/[\x00-\x1f\x7f\s/:;@]/.test(trimmed)) return '';
  const hasLeadingDot = trimmed.startsWith('.');
  const bare = hasLeadingDot ? trimmed.slice(1) : trimmed;
  if (!bare || bare.startsWith('.') || bare.endsWith('.') || !bare.includes('.')) return '';
  if (/^\d+(?:\.\d+)+$/.test(bare)) return '';
  const labels = bare.split('.');
  if (labels.some((label) => !COOKIE_DOMAIN_LABEL_RE.test(label))) return '';
  return hasLeadingDot ? `.${bare}` : bare;
}

function normalizeGatewayUrl(raw) {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || /[\x00-\x1f\x7f\s]/.test(trimmed)) return '';
  try {
    const u = new URL(trimmed);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return '';
    return trimmed;
  } catch {
    return '';
  }
}

export function loadConfig(overrides = {}) {
  const envFileVars = overrides.skipDotEnv ? {} : parseDotEnvFile(path.join(ROOT_DIR, '.env'));
  const merged = {
    ...envFileVars,
    ...process.env,
    ...(overrides.env || {}),
  };

  const get = (key, fallback = '') => {
    if (overrides[key] !== undefined) return overrides[key];
    return merged[key] !== undefined ? merged[key] : fallback;
  };

  const host = String(get('HOST', '0.0.0.0')).trim() || '0.0.0.0';
  const port = parseIntSafe(get('PORT', '8787'), 8787);
  const rawDataDir = String(get('DATA_DIR', './data')).trim() || './data';
  const dataDir = path.isAbsolute(rawDataDir)
    ? rawDataDir
    : path.resolve(ROOT_DIR, rawDataDir);
  const rawAgentArtifactsRoot = String(get('AGENT_ARTIFACTS_ROOT', '')).trim();
  const agentArtifactsRoot = rawAgentArtifactsRoot
    ? path.isAbsolute(rawAgentArtifactsRoot)
      ? rawAgentArtifactsRoot
      : path.resolve(ROOT_DIR, rawAgentArtifactsRoot)
    : '';
  const agentArtifactsDisplayPath = String(get('AGENT_ARTIFACTS_DISPLAY_PATH', '')).trim();

  const headscaleApiKeyFile = String(get('HEADSCALE_API_KEY_FILE', '')).trim();
  const headscaleApiKey =
    readSecretFromFile(headscaleApiKeyFile) ||
    String(get('HEADSCALE_API_KEY', '')).trim();

  const pveApiTokenFile = String(get('PVE_API_TOKEN_FILE', '')).trim();
  const pveApiToken =
    readSecretFromFile(pveApiTokenFile) ||
    String(get('PVE_API_TOKEN', '')).trim();
  const pveProtectedVmids = parseIntList(get('PVE_PROTECTED_VMIDS', ''), {
    min: 100,
    max: 999999999,
  });
  const pveVmIpHints = parseVmIpHints(get('PVE_VM_IP_HINTS', ''));

  const dshApiTokenFile = String(get('DSH_API_TOKEN_FILE', '')).trim();
  const dshApiToken =
    readSecretFromFile(dshApiTokenFile) ||
    String(get('DSH_API_TOKEN', '')).trim();
  const dshUrl = String(get('DSH_URL', '')).trim().replace(/\/+$/, '');
  const dshTlsInsecure = parseBool(get('DSH_TLS_INSECURE', 'false'), false);
  const dshTimeoutMs = Math.max(1000, parseIntSafe(get('DSH_TIMEOUT_MS', '15000'), 15000));
  const modelGatewayUrl = String(get('MODEL_GATEWAY_URL', '')).trim().replace(/\/+$/, '');
  const modelGatewayKeyFile = String(get('MODEL_GATEWAY_API_KEY_FILE', '')).trim();
  const modelGatewayKey =
    readSecretFromFile(modelGatewayKeyFile) ||
    String(get('MODEL_GATEWAY_API_KEY', '')).trim();
  const deepseekApiKeyFile = String(get('DEEPSEEK_API_KEY_FILE', '')).trim();
  const deepseekApiKey =
    readSecretFromFile(deepseekApiKeyFile) ||
    String(get('DEEPSEEK_API_KEY', '')).trim();

  const iconhubEngineUrl = String(get('ICONHUB_ENGINE_URL', '')).trim().replace(/\/+$/, '');
  const iconhubEngineToken =
    readSecretFromFile(String(get('ICONHUB_ENGINE_TOKEN_FILE', '')).trim()) ||
    String(get('ICONHUB_ENGINE_TOKEN', '')).trim();

  const cliUpdaterUrl = String(get('CLI_UPDATER_URL', '')).trim().replace(/\/+$/, '');
  const cliUpdaterTokenFile = String(get('CLI_UPDATER_TOKEN_FILE', '')).trim();
  const cliUpdaterToken =
    readSecretFromFile(cliUpdaterTokenFile) ||
    String(get('CLI_UPDATER_TOKEN', '')).trim();

  const gmailControlPlaneUrl = String(get('GMAIL_CONTROL_PLANE_URL', '')).trim().replace(/\/+$/, '');
  const timezone = String(get('TZ', '')).trim() || 'UTC';

  const oidcIssuer = String(get('OIDC_ISSUER', '') || get('OIDC_ISSUER_URL', ''))
    .trim()
    .replace(/\/+$/, '');
  const oidcClientId = String(get('OIDC_CLIENT_ID', '')).trim();
  const oidcClientSecret = String(get('OIDC_CLIENT_SECRET', '')).trim();
  const oidcRedirectUri = String(get('OIDC_REDIRECT_URI', '')).trim();
  const oidcEnabledRaw = get('OIDC_ENABLED', '');
  const demoMode = parseBool(get('DEMO_MODE', 'false'), false);
  const oidcEnabled =
    oidcEnabledRaw !== ''
      ? parseBool(oidcEnabledRaw, false) && (Boolean(oidcIssuer && oidcClientId) || demoMode)
      : Boolean(oidcIssuer && oidcClientId);

  const rawWafRoutesFile = String(get('WAF_ROUTES_FILE', '')).trim();
  const wafRoutesFile = rawWafRoutesFile
    ? path.isAbsolute(rawWafRoutesFile)
      ? rawWafRoutesFile
      : path.resolve(ROOT_DIR, rawWafRoutesFile)
    : '';

  const modelGatewayCompatPort = Math.max(0, parseIntSafe(get('MODEL_GATEWAY_COMPAT_PORT', '0'), 0));
  const modelGatewayCompatHost = String(get('MODEL_GATEWAY_COMPAT_HOST', '0.0.0.0')).trim() || '0.0.0.0';
  const modelGatewayCompatTlsCert = String(get('MODEL_GATEWAY_COMPAT_TLS_CERT', '')).trim();
  const modelGatewayCompatTlsKey = String(get('MODEL_GATEWAY_COMPAT_TLS_KEY', '')).trim();
  const modelGatewayCompatApiKeyFile = String(get('MODEL_GATEWAY_COMPAT_API_KEY_FILE', '')).trim();
  const modelGatewayCompatApiKey =
    readSecretFromFile(modelGatewayCompatApiKeyFile) ||
    String(get('MODEL_GATEWAY_COMPAT_API_KEY', '')).trim();
  const modelGatewayCompatAllowUnauth = parseBool(
    get('MODEL_GATEWAY_COMPAT_ALLOW_UNAUTHENTICATED', 'false'),
    false
  );

  return {
    appName: 'Kuro Hub',
    version: '1.0.0',
    rootDir: ROOT_DIR,
    publicDir: path.join(ROOT_DIR, 'public'),
    webDistDir: overrides.webDistDir !== undefined ? overrides.webDistDir : path.join(ROOT_DIR, 'web', 'dist'),
    host,
    port,
    dataDir,
    agentArtifactsRoot,
    agentArtifactsDisplayPath,
    dbPath: path.join(dataDir, 'homenet-hub.sqlite'),
    baseUrl: String(get('BASE_URL', '')).trim().replace(/\/+$/, ''),
    demoMode,

    adminUsername: String(get('ADMIN_USERNAME', '')).trim(),
    adminPassword: String(get('ADMIN_PASSWORD', '')),
    adminToken: String(get('ADMIN_TOKEN', '')).trim(),
    sessionTtlHours: Math.max(1, parseIntSafe(get('SESSION_TTL_HOURS', '168'), 168)),

    auth: {
      cookieDomain: normalizeCookieDomain(get('SESSION_COOKIE_DOMAIN', '')),
    },

    gateway: {
      upstreamUrl: normalizeGatewayUrl(get('GATEWAY_UPSTREAM_URL', '')),
      lanAutologinUrl: normalizeGatewayUrl(get('LAN_AUTOLOGIN_URL', '')),
    },

    oidc: {
      enabled: oidcEnabled,
      issuer: oidcIssuer,
      clientId: oidcClientId,
      clientSecret: oidcClientSecret,
      redirectUri: oidcRedirectUri,
      providerName: String(get('OIDC_PROVIDER_NAME', 'SSO')).trim() || 'SSO',
      scopes: String(get('OIDC_SCOPES', 'openid profile email')).trim() || 'openid profile email',
      allowedUsers: parseCsv(get('OIDC_ALLOWED_USERS', '')).map((s) => s.toLowerCase()),
    },

    trustedProxy: {
      header: String(get('TRUSTED_PROXY_HEADER', '')).trim().toLowerCase(),
      ips: parseCsv(get('TRUSTED_PROXY_IPS', '')),
    },

    headscaleDns: {
      host: String(get('HEADSCALE_DNS_HOST', '')).trim(),
      keyFile: String(get('HEADSCALE_DNS_KEY_FILE', '')).trim(),
      knownHostsFile: String(get('HEADSCALE_DNS_KNOWN_HOSTS_FILE', '')).trim(),
    },
    headscale: {
      url: String(get('HEADSCALE_URL', '')).trim().replace(/\/+$/, ''),
      controlUrl: String(get('HEADSCALE_CONTROL_URL', '')).trim().replace(/\/+$/, ''),
      apiKey: headscaleApiKey,
      apiKeyFile: headscaleApiKeyFile,
      headplanePublicUrl: String(get('HEADPLANE_PUBLIC_URL', '')).trim().replace(/\/+$/, ''),
    },

    openlucky: {
      url: String(get('OPENLUCKY_URL', '')).trim().replace(/\/+$/, ''),
      username: String(get('OPENLUCKY_USERNAME', '')).trim(),
      password: String(get('OPENLUCKY_PASSWORD', '')),
      publicUrl: String(get('OPENLUCKY_PUBLIC_URL', '')).trim().replace(/\/+$/, ''),
      lanAuthHeader:
        String(get('OPENLUCKY_LAN_AUTH_HEADER', 'X-Lan-Auth-Bypass')).trim() ||
        'X-Lan-Auth-Bypass',
    },

    waf: {
      healthUrl: String(get('WAF_HEALTH_URL', '')).trim(),
      publicUrl: String(get('WAF_PUBLIC_URL', '')).trim().replace(/\/+$/, ''),
      routesFile: wafRoutesFile,
      defaultUpstream:
        String(get('WAF_DEFAULT_UPSTREAM', 'http://127.0.0.1:25810'))
          .trim()
          .replace(/\/+$/, '') || 'http://127.0.0.1:25810',
      homeUpstream:
        String(get('WAF_HOME_UPSTREAM', 'http://127.0.0.1:25811'))
          .trim()
          .replace(/\/+$/, '') || 'http://127.0.0.1:25811',
      syncUrl: String(get('WAF_SYNC_URL', '')).trim(),
      syncToken: String(get('WAF_SYNC_TOKEN', '')).trim(),
    },

    pve: {
      url: String(get('PVE_URL', '')).trim().replace(/\/+$/, ''),
      apiToken: pveApiToken,
      apiTokenFile: pveApiTokenFile,
      tlsInsecure: parseBool(get('PVE_TLS_INSECURE', 'false'), false),
      publicUrl: String(get('PVE_PUBLIC_URL', '')).trim().replace(/\/+$/, ''),
      protectedVmids: pveProtectedVmids,
      vmIpHints: pveVmIpHints,
    },

    dsh: {
      url: dshUrl,
      apiToken: dshApiToken,
      apiTokenFile: dshApiTokenFile,
      tlsInsecure: dshTlsInsecure,
      timeoutMs: dshTimeoutMs,
      modelGatewayUrl,
      modelGatewayKey,
      deepseekApiKey,
    },

    modelGatewayCompat: {
      port: modelGatewayCompatPort,
      host: modelGatewayCompatHost,
      tlsCertPath: modelGatewayCompatTlsCert,
      tlsKeyPath: modelGatewayCompatTlsKey,
      apiKey: modelGatewayCompatApiKey,
      apiKeyFile: modelGatewayCompatApiKeyFile,
      allowUnauthenticated: modelGatewayCompatAllowUnauth,
    },

    iconhub: {
      engineUrl: iconhubEngineUrl,
      engineToken: iconhubEngineToken,
    },

    cliUpdater: {
      url: cliUpdaterUrl,
      token: cliUpdaterToken,
      tokenFile: cliUpdaterTokenFile,
    },

    gmailControlPlane: {
      url: gmailControlPlaneUrl,
    },

    vault: {
      leaseDir: String(get('VAULT_LEASE_DIR', '')).trim(),
      leaseHostDir: String(get('VAULT_LEASE_HOST_DIR', '')).trim(),
      leaseGroupReadable: parseBool(get('VAULT_LEASE_GROUP_READABLE', 'false'), false),
    },

    timezone,

    extensionsDir: String(get('KURO_EXTENSIONS_DIR', '') || get('EXTENSIONS_DIR', '')).trim(),
    enabledPlugins: String(get('KURO_ENABLED_PLUGINS', '')).trim(),

    webhookSecret: String(get('WEBHOOK_SECRET', '')).trim(),
    probeIntervalMin: Math.max(0, parseIntSafe(get('PROBE_INTERVAL_MIN', '15'), 15)),
    enableScheduler: parseBool(get('ENABLE_SCHEDULER', 'true'), true),
  };
}
