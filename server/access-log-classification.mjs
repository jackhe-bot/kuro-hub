// Keep optional-resource misses and normal protocol-upgrade disconnects out of anomalies;
// the original access log stays intact.

export const BENIGN_404_PATHS = new Set([
  '/favicon.ico',
  '/robots.txt',
  '/sitemap.xml',
  '/-/metrics',
  '/machine/ping-response',
]);

// OpenWrt / iStoreOS LuCI network UI probes optional modem protocol scripts and ignores 404s.
export const BENIGN_404_PATH_PATTERNS = [
  /^\/luci-static\/resources\/protocol\/[a-z0-9_-]+\.js$/i,
];

export function isNormalUpgradeDisconnect(item = {}) {
  return Number(item.statusCode) === 101;
}

export function isBenignProbe404(item = {}) {
  if (Number(item.statusCode) !== 404 || item.viaWaf) return false;
  const method = String(item.method || 'GET').trim().toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const pathname = String(item.path || '').split('?')[0].trim().toLowerCase();
  const isBenignPath =
    BENIGN_404_PATHS.has(pathname) || BENIGN_404_PATH_PATTERNS.some((re) => re.test(pathname));
  if (!isBenignPath) return false;
  const error = String(item.error || '').trim();
  return !error || /^(?:上游返回\s*)?(?:HTTP\s*)?404(?:\s+Not Found)?$/i.test(error);
}

// Native embedded admin SPA & fnOS Web UI session probes legitimately return 401 before login / on token refresh.
export const BENIGN_NATIVE_AUTH_PROBE_401_PATHS = new Set([
  '/native/openlucky/api/v1/auth/me',
  '/app/token',
]);

export function isBenignNativeAuthProbe401(item = {}) {
  if (Number(item.statusCode) !== 401 || item.viaWaf) return false;
  const method = String(item.method || 'GET').trim().toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const pathname = String(item.path || '').split('?')[0].trim().toLowerCase();
  return BENIGN_NATIVE_AUTH_PROBE_401_PATHS.has(pathname);
}

export function isExpectedMissingFavicon(item = {}) {
  return isBenignProbe404(item);
}

export function isIgnorableAccessLogAnomaly(item = {}) {
  return isNormalUpgradeDisconnect(item) || isBenignProbe404(item) || isBenignNativeAuthProbe401(item);
}
