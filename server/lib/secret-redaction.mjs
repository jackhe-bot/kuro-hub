/**
 * Kuro Hub 统一凭据与密钥检测/脱敏模块
 *
 * 用于拦截和脱敏明文密码、口令、Token、私钥、Basic Auth URL 等敏感信息，
 * 防止其落入长期记忆（assistant_memories）、分割线摘要、角色压缩摘要、
 * 跨角色工作流/接力交接摘要及交付物预览。
 */

const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const PRIVATE_KEY_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;

const KNOWN_API_KEY_RE =
  /\b(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g;

const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;

const BEARER_AUTH_RE =
  /(\b(?:Authorization\s*[:=]\s*)?(?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{12,})/gi;

const URL_CREDENTIALS_RE =
  /(\bhttps?:\/\/)([^:@/\s]{1,64}):([^@/\s]{2,128})(@)/gi;

const SSHPASS_RE = /(\bsshpass\s+(?:-[a-zA-Z]+\s+)*-p\s*)(['"]?)([^\s'"]+)\2/gi;

const ENV_SECRET_ASSIGN_RE =
  /(\b(?:[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|APIKEY|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|CLIENT_SECRET)|password|passwd|pwd|secret|api_key|apikey|access_token|auth_token|token)\s*[:=]\s*)(['"]?)([^\s'",;，。；)）\]}]{3,128})\2/gi;

// 中文：密码/口令/登录凭据/账号密码是 xxx（或 账号 root 密码 xxx）
const CJK_PASSWORD_KV_RE =
  /((?:登录|主机|系统|管理|管理员|数据库|邮箱|服务器|机器|节点|root|admin)?(?:密码|口令|密钥|秘钥|凭据|通行证)\s*(?:是|为|：|:|=)?\s*)(['"`]?)([^\s'"`，。；、,;！？!?()（）[\]【】]{3,64})\2/gi;

// 中文“账号密码是 root ExamplePass#2026”或“账号密码：root / ExamplePass#2026”
const CJK_ACCOUNT_PASS_PAIR_RE =
  /((?:账号(?:与|和|\/)?密码|账密|用户名(?:与|和|\/)?密码)\s*(?:是|为|：|:|=)?\s*[A-Za-z0-9._-]{2,32}\s*(?:[/,，\s]+))([^\s'"`，。；、,;！？!?()（）[\]【】]{4,64})/gi;

// 常见特权账号 + 空格分隔明文密码（如 "root ExamplePass#2026"、"admin Pass@123"）
// 严格要求密码段含数字或特殊字符，且排除 IP、日期、路径、纯数字、常见命令参数与纯词
const PRIVILEGED_USER_SPACE_PASS_RE =
  /(\b(?:root|administrator)\s+)(?!\/|\.|~|-|\d{1,3}(?:\.\d{1,3}){3}\b|\d{4}-\d{2}-\d{2}\b|\d+(?:\.\d+)?(?:ms|s|m|h|kb|mb|gb|%|px)?\b)(?=[A-Za-z0-9._!@#$%^&*+=?-]*[A-Za-z])(?=[A-Za-z0-9._!@#$%^&*+=?-]*[0-9.!@#$%^&*+=?-])([A-Za-z0-9._!@#$%^&*+=?-]{5,40})\b/gi;

// 避免误脱敏正常自然语言占位词或普通技术术语
const SAFE_PASSWORD_PLACEHOLDER_RE =
  /^(?:已脱敏|已隐藏|已配置|未配置|为空|未知|不变|一致|正确|错误|失败|成功|过期|无效|登录|认证|校验|验证|开关|模式|策略|保护|加密|泄露|泄漏|修改|重置|更新|管理|配置|设置|文件|路径|工具|权限|状态|信息|列表|提示|说明|警告|问题|风险|安全|强度|弱口令|复杂|规则|长度|\[REDACTED(?:[:_][A-Z0-9_-]+)?\]?|\*{3,}|x{3,}|<[^>]+>|none|null|true|false|yes|no|enabled|disabled|required|optional|ssh|key|rsa|ed25519)$/i;

const HOSTNAME_OR_DOMAIN_RE =
  /^(?:localhost|(?:[a-z0-9-]+\.)+(?:cn|com|net|org|io|dev|app|local|lan|internal|yml|yaml|json|mjs|js|ts|sh|conf|cfg|pub|pem|log|txt|db|sqlite|bak|md))$/i;

let dynamicSecretValues = [];

/**
 * 动态注册密钥库中的现役密钥值（长度 >= 8，按长度降序缓存），
 * 确保任意自定义密码/Token 均会被 redactSecrets 精确替换为 [REDACTED:VAULT]。
 */
export function setDynamicSecretValues(values = []) {
  if (!Array.isArray(values)) {
    dynamicSecretValues = [];
    return 0;
  }
  const unique = new Set();
  for (const item of values) {
    if (typeof item !== 'string') continue;
    if (item.length < 8) continue;
    unique.add(item);
  }
  dynamicSecretValues = [...unique].sort((a, b) => b.length - a.length);
  return dynamicSecretValues.length;
}

export function getDynamicSecretCount() {
  return dynamicSecretValues.length;
}

function shouldRedactCandidate(val = '') {
  const s = String(val || '').trim();
  if (!s || s.length < 3) return false;
  if (SAFE_PASSWORD_PLACEHOLDER_RE.test(s)) return false;
  if (HOSTNAME_OR_DOMAIN_RE.test(s)) return false;
  if (/^\*+$/.test(s)) return false;
  // 纯中文词（无数字/ASCII字母/符号）通常是普通说明语如“密码修改”
  if (/^[\u4e00-\u9fa5]+$/.test(s)) return false;
  return true;
}

/**
 * 将文本中的明文密码、口令、Token、私钥、带账密 URL 及密钥库现役密钥统一替换为脱敏占位符。
 */
export function redactSecrets(input = '') {
  if (input === null || input === undefined) return '';
  let text = String(input);
  if (!text) return '';

  if (dynamicSecretValues.length > 0) {
    for (const secret of dynamicSecretValues) {
      if (text.includes(secret)) {
        text = text.replaceAll(secret, '[REDACTED:VAULT]');
      }
    }
  }

  text = text.replace(PRIVATE_KEY_BLOCK_RE, '[REDACTED_PRIVATE_KEY]');
  text = text.replace(KNOWN_API_KEY_RE, '[REDACTED_KEY]');
  text = text.replace(JWT_TOKEN_RE, '[REDACTED_JWT]');
  text = text.replace(BEARER_AUTH_RE, (_, prefix) => `${prefix}[REDACTED]`);
  text = text.replace(URL_CREDENTIALS_RE, (_, proto, user, _pass, at) => `${proto}${user}:[REDACTED]${at}`);
  text = text.replace(SSHPASS_RE, (_, prefix, quote) => `${prefix}${quote}[REDACTED]${quote}`);

  text = text.replace(ENV_SECRET_ASSIGN_RE, (full, prefix, quote, val) => {
    if (!shouldRedactCandidate(val)) return full;
    return `${prefix}${quote}[REDACTED]${quote}`;
  });

  text = text.replace(CJK_ACCOUNT_PASS_PAIR_RE, (full, prefix, passVal) => {
    if (!shouldRedactCandidate(passVal)) return full;
    return `${prefix}[REDACTED]`;
  });

  text = text.replace(CJK_PASSWORD_KV_RE, (full, prefix, quote, val) => {
    if (!shouldRedactCandidate(val)) return full;
    return `${prefix}${quote}[REDACTED]${quote}`;
  });

  text = text.replace(PRIVILEGED_USER_SPACE_PASS_RE, (full, prefix, val) => {
    if (!shouldRedactCandidate(val)) return full;
    return `${prefix}[REDACTED]`;
  });

  return text;
}

/**
 * 判断文本是否包含明文敏感凭据或显式敏感标记（#密钥 / 密钥 / 私钥 / 密码对 / API Key 等）。
 */
export function containsSensitiveSecret(input = '') {
  const text = String(input || '');
  if (!text.trim()) return false;
  if (PRIVATE_KEY_HEADER_RE.test(text)) return true;
  if (/#(?:密钥|秘钥|密码|凭据)\b/i.test(text)) return true;
  if (/(?:密钥|秘钥)\s*[：:=]/.test(text)) return true;
  return redactSecrets(text) !== text;
}
