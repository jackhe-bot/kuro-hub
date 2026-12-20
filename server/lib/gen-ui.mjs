export const MAX_UI_BLOCKS = 4;

export const GEN_UI_BLOCK_TYPES = Object.freeze([
  'metrics',
  'chart',
  'table',
  'comparison',
  'steps',
  'kv',
  'actions',
  'checklist',
  'choices',
  'media_cards',
  'web_media',
]);

const VALID_WEB_VIDEO_PLATFORMS = new Set(['bilibili', 'youtube', 'direct', 'web']);
const SAFE_ASPECT_RATIO_RE = /^\d+(?:\.\d+)?(?:\s*[:/]\s*\d+(?:\.\d+)?)?$/;

const VALID_TONES = new Set(['blue', 'indigo', 'teal', 'ok', 'warn', 'danger', 'neutral']);
const VALID_CHART_TYPES = new Set(['bar', 'line', 'donut']);
const VALID_STEP_STATUSES = new Set(['done', 'in_progress', 'todo', 'warn']);
const VALID_ACTION_KINDS = new Set(['navigate', 'prompt', 'fill', 'copy', 'client_action']);
const VALID_ALIGN = new Set(['left', 'center', 'right']);
const VALID_CHECKLIST_LAYOUTS = new Set(['compact', 'cards']);
const CHECKLIST_TYPE_ALIASES = new Set(['checklist', 'multi_select', 'upgrade_review']);
const CHOICES_TYPE_ALIASES = new Set(['choice', 'choices', 'poll', 'questions', 'decision']);
const MEDIA_CARDS_TYPE_ALIASES = new Set(['media_cards', 'media_gallery']);
const VALID_MEDIA_CARD_LAYOUTS = new Set(['grid', 'list']);
const VALID_MEDIA_TYPES = new Set(['movie', 'tv', 'other']);
const VALID_MEDIA_INVENTORY_STATES = new Set([
  'owned_best',
  'owned_upgradeable',
  'downloading',
  'subscribed',
  'cloud_ready',
  'missing',
]);
const VALID_PVE_GUEST_TYPES = new Set(['qemu', 'lxc']);
const VALID_PVE_TERMINAL_TYPES = new Set(['node', 'lxc', 'qemu']);
const VALID_PVE_POWER_ACTIONS = new Set(['start', 'shutdown', 'reboot', 'stop', 'reset']);
const PVE_POWER_ACTION_LABELS = Object.freeze({
  start: '开机',
  shutdown: '关机',
  reboot: '重启',
  stop: '强制停止',
  reset: '强制复位',
});
const SAFE_VIEW_RE = /^[a-z0-9_-]{1,40}$/i;
const SAFE_COL_KEY_RE = /^[a-zA-Z0-9_.-]{1,32}$/;
const SAFE_IDENT_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SAFE_QUERY_KEY_RE = /^[a-zA-Z0-9._-]{1,32}$/;
const MAX_QUERY_KEYS = 6;
const MAX_VMID = 999999999;

export const CLIENT_ACTION_REGISTRY = Object.freeze({
  'pve.open_vnc': Object.freeze({
    id: 'pve.open_vnc',
    title: '打开 PVE VNC 控制台',
    description: '在前端直接打开指定 PVE 虚拟机/容器的 noVNC 控制台窗口',
    riskLevel: 'low',
    allowAutoRun: true,
    requiresConfirm: false,
    defaultConfirmText: '',
  }),
  'pve.open_terminal': Object.freeze({
    id: 'pve.open_terminal',
    title: '打开 PVE 终端',
    description: '在前端直接打开指定 PVE 节点或容器的终端会话',
    riskLevel: 'low',
    allowAutoRun: true,
    requiresConfirm: false,
    defaultConfirmText: '',
  }),
  'view.navigate_target': Object.freeze({
    id: 'view.navigate_target',
    title: '跳转站内目标页面',
    description: '切换到 Kuro Hub 内的指定视图、子标签或目标对象',
    riskLevel: 'low',
    allowAutoRun: false,
    requiresConfirm: false,
    defaultConfirmText: '',
  }),
  'pve.guest_power': Object.freeze({
    id: 'pve.guest_power',
    title: 'PVE 实例电源操作',
    description: '对指定 PVE 虚拟机/容器执行开机、关机、重启、停止或复位操作（需二次确认）',
    riskLevel: 'high',
    allowAutoRun: false,
    requiresConfirm: true,
    defaultConfirmText: '该电源操作将直接影响虚拟机/容器运行状态，请确认后继续执行。',
  }),
});

export function listClientActionRegistry() {
  return Object.values(CLIENT_ACTION_REGISTRY);
}

export const GEN_UI_INTERACTIVE_PROMPT = [
  '[互动确认 UI 规范]',
  '当你的回复需要用户确认、完成外部操作后继续（如点击授权/登录/重启/弹窗确认）、在 2~4 个方案中选型或回答 1~3 个快速问题时，必须在精炼中文结论后附加 1 个 ```genui JSON 块供一键点选（禁止只用纯文本提问）：',
  '1) actions: {"type":"actions","title":"","items":[{"label":"","kind":"prompt|fill","prompt":"","tone":"blue|ok|warn|danger|neutral"}]}（kind:"prompt" 一键发送如“✓ 我已完成，继续执行”/“按你推荐的来”/“暂不继续”；kind:"fill" 预填输入框供编辑）',
  '2) choices: {"type":"choices","title":"","subtitle":"","submitLabel":"确认提交","allowNote":true,"questions":[{"id":"q1","question":"","multi":false,"options":[{"label":"","value":"","description":"","recommended":true}]}]}（单/多题选项卡，推荐项标 recommended:true）',
  '3) comparison: {"type":"comparison","title":"","options":[{"name":"","recommended":true,"tag":"","summary":"","pros":[],"cons":[],"prompt":""}]}（点击方案卡片直接选定）',
  '4) checklist: 分组多选确认清单（批量升级/多项运维确认）',
  '普通短寒暄（你好/谢谢）或无需确认/选择的纯信息回答不输出 ```genui；字段仅限纯文本或数字，禁止 HTML/脚本。',
].join('\n');

export const GEN_UI_SYSTEM_PROMPT = [
  '[Generative UI 声明式视图规范]',
  '当你的回复涉及系统指标/状态、方案对比、趋势/分布图表、结构化明细表格、分组多选确认清单、单/多题选择确认、影视海报卡、推荐后续操作或需要直接驱动前端操作时，请无需用户手动要求，自动在精炼中文结论后输出 1~2 个 ```genui 代码块作为主要可视化呈现（JSON 对象或数组，支持以下 9 种组件 type）：',
  '1) metrics: {"type":"metrics","title":"","badge":"","tone":"blue|indigo|teal|ok|warn|danger|neutral","items":[{"label":"","value":"","sub":"","delta":"","tone":""}],"action":{"label":"","view":"","prompt":""}}',
  '2) chart: {"type":"chart","chartType":"bar|line|donut","title":"","subtitle":"","unit":"","data":[{"label":"","value":0,"tone":""}]}',
  '3) table: {"type":"table","title":"","columns":[{"key":"","label":"","align":"left|center|right"}],"rows":[{}],"statusCol":""}',
  '4) comparison: {"type":"comparison","title":"","options":[{"name":"","recommended":true,"tag":"","summary":"","pros":[],"cons":[],"metrics":[{"label":"","value":""}],"prompt":""}]}（用户可直接点击方案卡片选定并发送对应 prompt）',
  '5) kv: {"type":"kv","title":"","badge":"","items":[{"label":"","value":"","tone":"","mono":false}]}',
  '6) actions: {"type":"actions","title":"","items":[{"label":"","kind":"navigate|prompt|fill|copy|client_action","view":"","query":{},"prompt":"","value":"","actionId":"","params":{},"autoRun":false,"confirmText":"","tone":""}]}（kind:"prompt" 一键发送确认/继续指令如“✓ 我已完成，继续执行”/“按你推荐的来”/“暂不继续”；kind:"fill" 预填输入框供用户补充编辑）',
  '7) checklist（分组多选确认清单，支持批量勾选安全项与逐项单独确认风险项，一键交由 Agent 执行；别名 multi_select / upgrade_review）：{"type":"checklist","title":"","subtitle":"","submitLabel":"交由 Agent 升级已选服务","promptPrefix":"请由运维/开发 Agent 协助升级我勾选的以下服务（严格执行安全升级 SOP：1. 升级前先做好完整备份/快照并记录原版本镜像；2. 逐项执行升级，未勾选的服务保持原版本不变；3. 升级后必须执行真实可用性自测，含健康检查与核心功能验证；4. 若自测不通过或服务异常，立即自动回滚到升级前版本并验证恢复可用）：","groups":[{"id":"safe","title":"无明显兼容性风险（可批量勾选）","tone":"ok","layout":"compact","allowSelectAll":true,"items":[{"id":"","label":"","meta":"v1.0 → v1.1","description":"","badge":"兼容","tone":"ok","checked":false,"value":""}]},{"id":"risky","title":"存在潜在兼容性风险（逐项单独确认）","tone":"warn","layout":"cards","allowSelectAll":false,"items":[{"id":"","label":"","meta":"v2.0 → v3.0","description":"","risk":"破坏性变更说明","badge":"有风险","tone":"warn","checked":false,"value":""}]}]}',
  '8) choices（单题/多题互动选项卡，别名 choice / poll / questions / decision）：{"type":"choices","title":"","subtitle":"","submitLabel":"确认提交","allowNote":true,"notePlaceholder":"补充说明（可选）","questions":[{"id":"q1","question":"","multi":false,"options":[{"label":"","value":"","description":"","recommended":true,"prompt":"","tone":""}]}]}（推荐项标 "recommended":true）',
  '9) media_cards（影视海报卡画廊，别名 media_gallery；影视搜片、全屋库存定位、选片推荐时使用）：{"type":"media_cards","title":"","subtitle":"","badge":"","tone":"blue","layout":"grid|list","items":[{"id":"","tmdbId":12345,"mediaType":"movie|tv|other","title":"","originalTitle":"","year":2024,"posterUrl":"/api/media-hub/poster?src=...","ratings":[{"source":"豆瓣","score":"8.6","tone":"ok"},{"source":"TMDB","score":"8.1","tone":"blue"}],"specs":["4K UHD","DoVi"],"inventory":[{"source":"Emby","label":"4K 原盘已入库","state":"owned_best"}],"verdict":"","actions":[{"label":"","kind":"prompt|fill|navigate|copy|client_action","prompt":"","tone":"blue"}]}]}（posterUrl 必须直接填工具返回的 /api/media-hub/poster?... 或 /i/... 站内同源路径，严禁自行编造外链）',
  '强约束：只要你的回复需要用户确认、完成外部操作后继续（如点击授权/登录/重启/弹窗确认）、在 2~4 个方案中选型或回答 1~3 个快速问题，必须在精炼中文结论后附加对应的 actions / choices / comparison / checklist 类型的 ```genui 块供一键点选，禁止只用纯文本提问。',
  '任务分工与实时执行进度由右侧「任务清单」面板由管家统一实时托管，禁止在对话正文输出 type:"steps" 或静态进度清单卡片。',
  '当需要用户对多项候选进行分组多选确认（例如家庭重要服务周检升级：无明显兼容性风险归组并允许批量全选，存在潜在兼容性风险用 layout:"cards" 逐项独立展示并写明 risk 原因）时，必须输出 type:"checklist"，并在升级场景的 promptPrefix 中明确要求 Agent 严格遵循“升级前完整备份/快照并记录原版本镜像 → 逐项升级 → 升级后真实可用性自测（健康检查 + 核心功能验证）→ 若自测不通过或异常立即自动回滚并验证恢复可用”的 SOP。',
  '[前端直达动作 Client Action Bridge 规范]',
  '你已具备通过 actions 块中的 kind:"client_action" 直接驱动 Kuro Hub 前端界面的能力（仅限白名单 actionId）：',
  '- pve.open_vnc：params={"vmid":101,"node":"pve","type":"qemu|lxc","name":"...","hostId":""}，支持 "autoRun":true。当用户要求“打开某某虚拟机的 VNC / 控制台”且已查到 vmid（及 node/hostId/type）时，必须直接输出 pve.open_vnc 的 client_action（带 "autoRun":true），并简洁说明“已为你打开 … 的 VNC 控制台”；不要再回复“我无法替你操作浏览器或打开 VNC”。',
  '- pve.open_terminal：params={"node":"pve","type":"node|lxc|qemu","vmid":102,"name":"...","hostId":""}，支持 "autoRun":true；用户要求打开容器或节点终端时直接输出并附简洁确认。',
  '- view.navigate_target：params={"view":"pve|logs|...","tab":"","targetId":"","query":{}}（不自动执行，供用户一键直达目标页）。',
  '- pve.guest_power（高危电源操作，前端自动弹二次确认卡，不自动执行）：params={"vmid":101,"action":"start|shutdown|reboot|stop|reset","node":"pve","type":"qemu|lxc","name":"...","hostId":""}，可附 confirmText 说明影响。',
  '注意：普通短寒暄（如“你好”“在吗”“谢谢”）或无需确认/选择的纯信息回答直接用自然中文回复，不要输出 ```genui 块；所有字段只填纯文本或数字，禁止嵌入 HTML/脚本。',
].join('\n');

function stripHtmlAndControl(raw) {
  return String(raw ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/<\s*script[\s\S]*?<\s*\/\s*script\s*>/gi, '')
    .replace(/<\s*style[\s\S]*?<\s*\/\s*style\s*>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\b(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanStr(raw, maxLen = 120) {
  const s = stripHtmlAndControl(raw);
  if (!s) return '';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function cleanTone(raw, fallback = 'neutral') {
  const t = String(raw ?? '').trim().toLowerCase();
  if (VALID_TONES.has(t)) return t;
  if (t === 'success' || t === 'green') return 'ok';
  if (t === 'warning' || t === 'amber' || t === 'yellow') return 'warn';
  if (t === 'error' || t === 'red' || t === 'rose') return 'danger';
  return fallback;
}

function cleanFiniteNumber(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.round(raw * 100) / 100 : null;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim());
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
  }
  return null;
}

function cleanView(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  return SAFE_VIEW_RE.test(v) ? v : '';
}

function parsePositiveVmid(raw) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= MAX_VMID ? raw : null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!/^\d{1,9}$/.test(s)) return null;
    const n = Number.parseInt(s, 10);
    return Number.isInteger(n) && n >= 1 && n <= MAX_VMID ? n : null;
  }
  return null;
}

function parseOptionalSafeIdent(raw) {
  if (raw === undefined || raw === null) {
    return { present: false, valid: true, value: '' };
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return { present: true, valid: false, value: '' };
  }
  const s = String(raw).trim();
  if (!s) {
    return { present: false, valid: true, value: '' };
  }
  if (!SAFE_IDENT_RE.test(s) || s.includes('..')) {
    return { present: true, valid: false, value: '' };
  }
  return { present: true, valid: true, value: s };
}

function sanitizeSafeQuery(rawQuery) {
  if (!rawQuery || typeof rawQuery !== 'object' || Array.isArray(rawQuery)) return null;
  const out = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(rawQuery)) {
    if (count >= MAX_QUERY_KEYS) break;
    const key = String(rawKey ?? '').trim();
    if (!SAFE_QUERY_KEY_RE.test(key) || key.includes('..')) continue;
    if (
      typeof rawVal !== 'string' &&
      !(typeof rawVal === 'number' && Number.isFinite(rawVal)) &&
      typeof rawVal !== 'boolean'
    ) {
      continue;
    }
    const val = cleanStr(String(rawVal), 120);
    if (!val) continue;
    out[key] = val;
    count += 1;
  }
  return count > 0 ? out : null;
}

export function sanitizeClientActionParams(actionId, rawParams) {
  if (typeof actionId !== 'string' || !Object.prototype.hasOwnProperty.call(CLIENT_ACTION_REGISTRY, actionId)) {
    return null;
  }
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return null;
  }

  if (actionId === 'pve.open_vnc') {
    const vmid = parsePositiveVmid(rawParams.vmid);
    if (vmid === null) return null;

    const nodeRes = parseOptionalSafeIdent(rawParams.node);
    if (!nodeRes.valid) return null;

    const hostIdRes = parseOptionalSafeIdent(rawParams.hostId);
    if (!hostIdRes.valid) return null;

    const rawType = rawParams.type === undefined || rawParams.type === null ? '' : String(rawParams.type).trim().toLowerCase();
    const type = rawType === '' ? 'qemu' : rawType;
    if (!VALID_PVE_GUEST_TYPES.has(type)) return null;

    const name = rawParams.name === undefined || rawParams.name === null ? '' : cleanStr(rawParams.name, 80);

    return {
      vmid,
      ...(nodeRes.present ? { node: nodeRes.value } : {}),
      type,
      ...(name ? { name } : {}),
      ...(hostIdRes.present ? { hostId: hostIdRes.value } : {}),
    };
  }

  if (actionId === 'pve.open_terminal') {
    const nodeRes = parseOptionalSafeIdent(rawParams.node);
    if (!nodeRes.valid) return null;

    const hostIdRes = parseOptionalSafeIdent(rawParams.hostId);
    if (!hostIdRes.valid) return null;

    const rawType = rawParams.type === undefined || rawParams.type === null ? '' : String(rawParams.type).trim().toLowerCase();
    const type = rawType === '' ? 'lxc' : rawType;
    if (!VALID_PVE_TERMINAL_TYPES.has(type)) return null;

    const hasVmidInput =
      rawParams.vmid !== undefined && rawParams.vmid !== null && String(rawParams.vmid).trim() !== '';
    const vmid = hasVmidInput ? parsePositiveVmid(rawParams.vmid) : null;
    if (hasVmidInput && vmid === null) return null;
    if (type === 'node' && !nodeRes.present) return null;
    if (!nodeRes.present && vmid === null) return null;

    const name = rawParams.name === undefined || rawParams.name === null ? '' : cleanStr(rawParams.name, 80);

    return {
      ...(nodeRes.present ? { node: nodeRes.value } : {}),
      type,
      ...(vmid !== null ? { vmid } : {}),
      ...(name ? { name } : {}),
      ...(hostIdRes.present ? { hostId: hostIdRes.value } : {}),
    };
  }

  if (actionId === 'view.navigate_target') {
    const view = cleanView(rawParams.view);
    if (!view) return null;

    const tabRes = parseOptionalSafeIdent(rawParams.tab);
    if (!tabRes.valid) return null;

    const targetId =
      rawParams.targetId === undefined || rawParams.targetId === null
        ? ''
        : cleanStr(rawParams.targetId, 80);
    const query = sanitizeSafeQuery(rawParams.query);

    return {
      view,
      ...(tabRes.present ? { tab: tabRes.value } : {}),
      ...(targetId ? { targetId } : {}),
      ...(query ? { query } : {}),
    };
  }

  if (actionId === 'pve.guest_power') {
    const vmid = parsePositiveVmid(rawParams.vmid);
    if (vmid === null) return null;

    const action = String(rawParams.action ?? '').trim().toLowerCase();
    if (!VALID_PVE_POWER_ACTIONS.has(action)) return null;

    const nodeRes = parseOptionalSafeIdent(rawParams.node);
    if (!nodeRes.valid) return null;

    const hostIdRes = parseOptionalSafeIdent(rawParams.hostId);
    if (!hostIdRes.valid) return null;

    const rawType = rawParams.type === undefined || rawParams.type === null ? '' : String(rawParams.type).trim().toLowerCase();
    const type = rawType === '' ? 'qemu' : rawType;
    if (!VALID_PVE_GUEST_TYPES.has(type)) return null;

    const name = rawParams.name === undefined || rawParams.name === null ? '' : cleanStr(rawParams.name, 80);

    return {
      vmid,
      action,
      ...(nodeRes.present ? { node: nodeRes.value } : {}),
      type,
      ...(name ? { name } : {}),
      ...(hostIdRes.present ? { hostId: hostIdRes.value } : {}),
    };
  }

  return null;
}

function buildDefaultConfirmText(actionId, reg, params) {
  if (actionId === 'pve.guest_power' && params) {
    const targetDesc = params.name ? `${params.name} (VMID ${params.vmid})` : `VMID ${params.vmid}`;
    const opLabel = PVE_POWER_ACTION_LABELS[params.action] || params.action;
    return cleanStr(`确认对 ${targetDesc} 执行${opLabel}操作？该操作会立即影响实例运行状态。`, 160);
  }
  return cleanStr(reg?.defaultConfirmText || '该操作存在风险，请确认后再执行。', 160);
}

function sanitizeMetricsBlock(raw) {
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = [];
  for (const it of rawItems.slice(0, 8)) {
    if (!it || typeof it !== 'object') continue;
    const label = cleanStr(it.label, 48);
    const value = cleanStr(it.value, 48);
    if (!label || !value) continue;
    const sub = cleanStr(it.sub, 64);
    const delta = cleanStr(it.delta, 32);
    items.push({
      label,
      value,
      ...(sub ? { sub } : {}),
      ...(delta ? { delta } : {}),
      tone: cleanTone(it.tone, 'neutral'),
    });
  }
  if (items.length === 0) return null;

  const title = cleanStr(raw.title, 80);
  const badge = cleanStr(raw.badge, 40);
  const block = {
    type: 'metrics',
    ...(title ? { title } : {}),
    ...(badge ? { badge } : {}),
    tone: cleanTone(raw.tone, 'neutral'),
    items,
  };

  if (raw.action && typeof raw.action === 'object') {
    const aLabel = cleanStr(raw.action.label, 40);
    const aView = cleanView(raw.action.view);
    const aPrompt = cleanStr(raw.action.prompt, 240);
    if (aLabel && (aView || aPrompt)) {
      block.action = {
        label: aLabel,
        ...(aView ? { view: aView } : {}),
        ...(aPrompt ? { prompt: aPrompt } : {}),
      };
    }
  }
  return block;
}

function sanitizeChartBlock(raw) {
  const chartType = VALID_CHART_TYPES.has(String(raw.chartType || '').toLowerCase())
    ? String(raw.chartType).toLowerCase()
    : 'bar';
  const rawData = Array.isArray(raw.data) ? raw.data : [];
  const data = [];
  for (const pt of rawData.slice(0, 24)) {
    if (!pt || typeof pt !== 'object') continue;
    const label = cleanStr(pt.label, 40);
    const value = cleanFiniteNumber(pt.value);
    if (!label || value === null) continue;
    data.push({
      label,
      value,
      tone: cleanTone(pt.tone, 'blue'),
    });
  }
  if (data.length === 0) return null;
  const title = cleanStr(raw.title, 80);
  const subtitle = cleanStr(raw.subtitle, 100);
  const unit = cleanStr(raw.unit, 16);
  return {
    type: 'chart',
    chartType,
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(unit ? { unit } : {}),
    data,
  };
}

function sanitizeTableBlock(raw) {
  const rawCols = Array.isArray(raw.columns) ? raw.columns : [];
  const columns = [];
  const seenKeys = new Set();
  for (const col of rawCols.slice(0, 8)) {
    if (!col || typeof col !== 'object') continue;
    const key = String(col.key ?? '').trim();
    const label = cleanStr(col.label, 40);
    if (!SAFE_COL_KEY_RE.test(key) || !label || seenKeys.has(key)) continue;
    seenKeys.add(key);
    const align = VALID_ALIGN.has(String(col.align || '').toLowerCase())
      ? String(col.align).toLowerCase()
      : 'left';
    columns.push({ key, label, align });
  }
  if (columns.length === 0) return null;

  const rawRows = Array.isArray(raw.rows) ? raw.rows : [];
  const rows = [];
  for (const row of rawRows.slice(0, 30)) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const cleanRow = {};
    for (const col of columns) {
      const val = row[col.key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        cleanRow[col.key] = Math.round(val * 100) / 100;
      } else {
        cleanRow[col.key] = cleanStr(val ?? '', 120);
      }
    }
    rows.push(cleanRow);
  }
  if (rows.length === 0) return null;

  const title = cleanStr(raw.title, 80);
  const statusCol = seenKeys.has(String(raw.statusCol || '').trim())
    ? String(raw.statusCol).trim()
    : '';
  return {
    type: 'table',
    ...(title ? { title } : {}),
    columns,
    rows,
    ...(statusCol ? { statusCol } : {}),
  };
}

function sanitizeComparisonBlock(raw) {
  const rawOpts = Array.isArray(raw.options) ? raw.options : [];
  const options = [];
  for (const opt of rawOpts.slice(0, 5)) {
    if (!opt || typeof opt !== 'object') continue;
    const name = cleanStr(opt.name, 60);
    if (!name) continue;
    const tag = cleanStr(opt.tag, 32);
    const summary = cleanStr(opt.summary, 180);
    const pros = (Array.isArray(opt.pros) ? opt.pros : [])
      .map((x) => cleanStr(x, 100))
      .filter(Boolean)
      .slice(0, 6);
    const cons = (Array.isArray(opt.cons) ? opt.cons : [])
      .map((x) => cleanStr(x, 100))
      .filter(Boolean)
      .slice(0, 6);
    const metrics = (Array.isArray(opt.metrics) ? opt.metrics : [])
      .map((m) => {
        if (!m || typeof m !== 'object') return null;
        const label = cleanStr(m.label, 36);
        const value = cleanStr(m.value, 48);
        return label && value ? { label, value } : null;
      })
      .filter(Boolean)
      .slice(0, 6);
    const prompt = cleanStr(opt.prompt, 240);
    options.push({
      name,
      recommended: Boolean(opt.recommended),
      ...(tag ? { tag } : {}),
      ...(summary ? { summary } : {}),
      pros,
      cons,
      metrics,
      ...(prompt ? { prompt } : {}),
    });
  }
  if (options.length === 0) return null;
  const title = cleanStr(raw.title, 80);
  return {
    type: 'comparison',
    ...(title ? { title } : {}),
    options,
  };
}

function sanitizeStepsBlock(raw) {
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = [];
  for (const it of rawItems.slice(0, 12)) {
    if (!it || typeof it !== 'object') continue;
    const title = cleanStr(it.title, 96);
    if (!title) continue;
    const detail = cleanStr(it.detail, 200);
    const status = VALID_STEP_STATUSES.has(String(it.status || '').toLowerCase())
      ? String(it.status).toLowerCase()
      : 'todo';
    const owner = cleanStr(it.owner, 40);
    items.push({
      title,
      ...(detail ? { detail } : {}),
      status,
      ...(owner ? { owner } : {}),
    });
  }
  if (items.length === 0) return null;
  const title = cleanStr(raw.title, 80);
  return {
    type: 'steps',
    ...(title ? { title } : {}),
    items,
  };
}

function sanitizeKvBlock(raw) {
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = [];
  for (const it of rawItems.slice(0, 16)) {
    if (!it || typeof it !== 'object') continue;
    const label = cleanStr(it.label, 48);
    const value = cleanStr(it.value, 160);
    if (!label || !value) continue;
    items.push({
      label,
      value,
      tone: cleanTone(it.tone, 'neutral'),
      mono: Boolean(it.mono),
    });
  }
  if (items.length === 0) return null;
  const title = cleanStr(raw.title, 80);
  const badge = cleanStr(raw.badge, 40);
  return {
    type: 'kv',
    ...(title ? { title } : {}),
    ...(badge ? { badge } : {}),
    items,
  };
}

function sanitizeActionItem(it, state = { autoRunUsed: false }) {
  if (!it || typeof it !== 'object') return null;
  const label = cleanStr(it.label, 48);
  if (!label) return null;
  const rawKindToken = String(it.kind ?? it.type ?? '').trim().toLowerCase();
  const normalizedKind =
    rawKindToken === 'fill' || rawKindToken === 'prefill'
      ? 'fill'
      : rawKindToken;
  const kind = VALID_ACTION_KINDS.has(normalizedKind)
    ? normalizedKind
    : it.actionId
      ? 'client_action'
      : it.view
        ? 'navigate'
        : it.prompt
          ? 'prompt'
          : it.value
            ? 'copy'
            : '';
  if (!kind) return null;

  if (kind === 'fill') {
    const prompt = cleanStr(it.prompt ?? it.value ?? '', 240);
    return {
      label,
      kind: 'fill',
      prompt,
      tone: cleanTone(it.tone, 'neutral'),
    };
  }

  if (kind === 'client_action') {
    const actionId = String(it.actionId ?? '').trim();
    if (!Object.prototype.hasOwnProperty.call(CLIENT_ACTION_REGISTRY, actionId)) return null;
    const reg = CLIENT_ACTION_REGISTRY[actionId];
    const params = sanitizeClientActionParams(actionId, it.params);
    if (!params) return null;

    let autoRun = false;
    if (reg.allowAutoRun === true && it.autoRun === true && !state.autoRunUsed) {
      autoRun = true;
      state.autoRunUsed = true;
    }

    const rawConfirmText = cleanStr(it.confirmText, 160);
    const needsDefaultConfirm =
      reg.requiresConfirm === true || reg.riskLevel === 'high' || reg.riskLevel === 'medium';
    const confirmText = rawConfirmText || (needsDefaultConfirm ? buildDefaultConfirmText(actionId, reg, params) : '');

    return {
      label,
      kind: 'client_action',
      actionId,
      params,
      autoRun,
      riskLevel: reg.riskLevel,
      requiresConfirm: reg.requiresConfirm,
      ...(confirmText ? { confirmText } : {}),
      tone: cleanTone(it.tone, reg.riskLevel === 'high' ? 'danger' : 'blue'),
    };
  }

  const view = kind === 'navigate' ? cleanView(it.view) : '';
  const query = kind === 'navigate' ? sanitizeSafeQuery(it.query) : null;
  const prompt = kind === 'prompt' ? cleanStr(it.prompt, 240) : '';
  const value = kind === 'copy' ? cleanStr(it.value, 300) : '';
  if (kind === 'navigate' && !view) return null;
  if (kind === 'prompt' && !prompt) return null;
  if (kind === 'copy' && !value) return null;
  return {
    label,
    kind,
    ...(view ? { view } : {}),
    ...(query ? { query } : {}),
    ...(prompt ? { prompt } : {}),
    ...(value ? { value } : {}),
    tone: cleanTone(it.tone, 'blue'),
  };
}

function sanitizeActionsBlock(raw, state = { autoRunUsed: false }) {
  const rawItems = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.actions)
      ? raw.actions
      : Array.isArray(raw.buttons)
        ? raw.buttons
        : [];
  const items = [];
  for (const it of rawItems.slice(0, 6)) {
    const cleaned = sanitizeActionItem(it, state);
    if (cleaned) items.push(cleaned);
  }
  if (items.length === 0) return null;
  const title = cleanStr(raw.title, 80);
  return {
    type: 'actions',
    ...(title ? { title } : {}),
    items,
  };
}

function sanitizeMediaPosterUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > 512) return '';
  if (/[\s"'<>\\]/.test(s) || s.includes('..')) return '';
  if (
    s.startsWith('/api/media-hub/poster?') ||
    s.startsWith('/api/plugins/media-hub/poster?') ||
    (s.startsWith('/i/') && s.length > 3)
  ) {
    return s;
  }
  return '';
}

function parseOptionalPositiveInt(raw, max = 999999999) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= max ? raw : null;
  }
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!/^\d{1,9}$/.test(s)) return null;
    const n = Number.parseInt(s, 10);
    return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
  }
  return null;
}

function sanitizeMediaYear(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1800 && raw <= 2200 ? raw : undefined;
  }
  const s = cleanStr(raw, 16);
  return s || undefined;
}

function sanitizeMediaCardsBlock(raw, state = { autoRunUsed: false }) {
  const rawItems = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.cards)
      ? raw.cards
      : Array.isArray(raw.results)
        ? raw.results
        : [];
  const items = [];
  for (const it of rawItems) {
    if (items.length >= 8) break;
    if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
    const title = cleanStr(it.title ?? it.name, 120);
    if (!title) continue;

    const id = cleanStr(it.id, 64) || `media-${items.length + 1}`;
    const tmdbId = parseOptionalPositiveInt(it.tmdbId ?? it.tmdb_id);
    const rawMediaType = String(it.mediaType ?? it.media_type ?? '').trim().toLowerCase();
    const mediaType = VALID_MEDIA_TYPES.has(rawMediaType) ? rawMediaType : 'other';
    const originalTitle = cleanStr(it.originalTitle ?? it.original_title, 120);
    const year = sanitizeMediaYear(it.year);
    const posterUrl = sanitizeMediaPosterUrl(it.posterUrl ?? it.poster_url ?? it.poster);

    const ratings = [];
    if (Array.isArray(it.ratings)) {
      for (const r of it.ratings) {
        if (ratings.length >= 3) break;
        if (!r || typeof r !== 'object') continue;
        const source = cleanStr(r.source ?? r.name ?? r.label, 24);
        const score = cleanStr(r.score ?? r.value, 16);
        if (!source || !score) continue;
        ratings.push({
          source,
          score,
          tone: cleanTone(r.tone, 'neutral'),
        });
      }
    }

    const specs = (Array.isArray(it.specs) ? it.specs : [])
      .map((s) => cleanStr(s, 32))
      .filter(Boolean)
      .slice(0, 6);

    const inventory = [];
    if (Array.isArray(it.inventory)) {
      for (const inv of it.inventory) {
        if (inventory.length >= 5) break;
        if (!inv || typeof inv !== 'object') continue;
        const source = cleanStr(inv.source ?? inv.name, 32);
        const label = cleanStr(inv.label ?? inv.text ?? inv.status, 64);
        if (!source || !label) continue;
        const rawState = String(inv.state ?? '').trim().toLowerCase();
        const invState = VALID_MEDIA_INVENTORY_STATES.has(rawState) ? rawState : 'missing';
        inventory.push({
          source,
          label,
          state: invState,
        });
      }
    }

    const verdict = cleanStr(it.verdict ?? it.summary ?? it.comment, 220);

    const actions = [];
    if (Array.isArray(it.actions)) {
      for (const act of it.actions) {
        if (actions.length >= 3) break;
        const cleaned = sanitizeActionItem(act, state);
        if (cleaned) actions.push(cleaned);
      }
    }

    items.push({
      id,
      ...(tmdbId !== null ? { tmdbId } : {}),
      mediaType,
      title,
      ...(originalTitle ? { originalTitle } : {}),
      ...(year !== undefined ? { year } : {}),
      posterUrl,
      ratings,
      specs,
      inventory,
      ...(verdict ? { verdict } : {}),
      actions,
    });
  }

  if (items.length === 0) return null;

  const title = cleanStr(raw.title ?? raw.heading, 100);
  const subtitle = cleanStr(raw.subtitle ?? raw.description ?? raw.desc, 200);
  const badge = cleanStr(raw.badge ?? raw.tag, 40);
  const rawLayout = String(raw.layout || '').trim().toLowerCase();
  const layout = VALID_MEDIA_CARD_LAYOUTS.has(rawLayout) ? rawLayout : 'grid';

  return {
    type: 'media_cards',
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(badge ? { badge } : {}),
    tone: cleanTone(raw.tone, 'blue'),
    layout,
    items,
  };
}

function sanitizeWebMediaUrl(raw, { allowRelativeApi = true, maxLen = 1024 } = {}) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > maxLen) return '';
  if (/[\s"'<>\\]/.test(s)) return '';
  if (allowRelativeApi && s.startsWith('/api/') && !s.includes('..')) {
    return s;
  }
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (parsed.username || parsed.password) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function sanitizeWebVideoEmbedUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > 1024 || /[\s"'<>\\]/.test(s)) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    const href = parsed.toString();
    if (
      href.startsWith('https://player.bilibili.com/') ||
      href.startsWith('https://www.youtube-nocookie.com/embed/') ||
      href.startsWith('https://www.youtube.com/embed/')
    ) {
      return href;
    }
    if (/\.(?:mp4|webm)$/i.test(parsed.pathname)) {
      return href;
    }
    return '';
  } catch {
    return '';
  }
}

function sanitizeWebMediaBlock(raw) {
  const rawImages = Array.isArray(raw.images) ? raw.images : [];
  const images = [];
  for (const img of rawImages) {
    if (images.length >= 10) break;
    if (!img || typeof img !== 'object' || Array.isArray(img)) continue;
    const rawUrl = sanitizeWebMediaUrl(img.url ?? img.src, { allowRelativeApi: true });
    const proxyUrl = sanitizeWebMediaUrl(img.proxyUrl ?? img.proxy_url, { allowRelativeApi: true });
    const url = rawUrl || proxyUrl;
    if (!url) continue;
    const title = cleanStr(img.title ?? img.alt ?? img.caption, 100);
    const source = cleanStr(img.source ?? img.engine ?? img.site, 48);
    const sourceUrl = sanitizeWebMediaUrl(img.sourceUrl ?? img.source_url ?? img.pageUrl, {
      allowRelativeApi: false,
    });
    const rawAspect = String(img.aspectRatio ?? img.aspect_ratio ?? '').trim();
    const aspectRatio =
      rawAspect && rawAspect.length <= 16 && SAFE_ASPECT_RATIO_RE.test(rawAspect) ? rawAspect : '';

    images.push({
      url,
      ...(proxyUrl ? { proxyUrl } : {}),
      title,
      source,
      sourceUrl,
      ...(aspectRatio ? { aspectRatio } : {}),
    });
  }

  const rawVideos = Array.isArray(raw.videos) ? raw.videos : [];
  const videos = [];
  for (const vid of rawVideos) {
    if (videos.length >= 6) break;
    if (!vid || typeof vid !== 'object' || Array.isArray(vid)) continue;
    const url = sanitizeWebMediaUrl(vid.url, { allowRelativeApi: false });
    const embedUrl = sanitizeWebVideoEmbedUrl(vid.embedUrl ?? vid.embed_url);
    if (!url && !embedUrl) continue;
    const rawPlatform = String(vid.platform || '').trim().toLowerCase();
    const platform = VALID_WEB_VIDEO_PLATFORMS.has(rawPlatform) ? rawPlatform : 'web';
    const videoId = cleanStr(vid.videoId ?? vid.video_id, 64);
    const title = cleanStr(vid.title, 120);
    const thumbnail = sanitizeWebMediaUrl(vid.proxyUrl ?? vid.thumbnail ?? vid.poster, {
      allowRelativeApi: true,
    });
    const duration = cleanStr(vid.duration, 32);
    const author = cleanStr(vid.author ?? vid.uploader, 64);
    const source = cleanStr(vid.source ?? vid.engine ?? platform, 48);
    const sourceUrl = sanitizeWebMediaUrl(vid.sourceUrl ?? vid.source_url ?? vid.url, {
      allowRelativeApi: false,
    });

    videos.push({
      url: url || embedUrl,
      ...(embedUrl ? { embedUrl } : {}),
      platform,
      ...(videoId ? { videoId } : {}),
      title,
      thumbnail,
      ...(duration ? { duration } : {}),
      ...(author ? { author } : {}),
      source,
      sourceUrl,
    });
  }

  if (images.length === 0 && videos.length === 0) return null;

  const title = cleanStr(raw.title ?? raw.heading, 80);
  const subtitle = cleanStr(raw.subtitle ?? raw.description, 160);
  return {
    type: 'web_media',
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    images,
    videos,
  };
}

function sanitizeChecklistItem(it, fallbackId, groupTone) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
  const label = cleanStr(it.label ?? it.name ?? it.title, 80);
  if (!label) return null;
  const id = cleanStr(it.id, 64) || fallbackId;
  const meta = cleanStr(it.meta ?? it.version ?? it.diff, 80);
  const description = cleanStr(it.description ?? it.desc ?? it.detail ?? it.summary, 240);
  const risk = cleanStr(it.risk ?? it.riskNote ?? it.warning, 240);
  const badge = cleanStr(it.badge ?? it.tag, 32);
  const defaultTone = risk ? 'warn' : groupTone || 'neutral';
  const tone = cleanTone(it.tone ?? it.status, defaultTone);
  const checked = Boolean(it.checked ?? it.selected);
  const value = cleanStr(it.value, 160);
  return {
    id,
    label,
    ...(meta ? { meta } : {}),
    ...(description ? { description } : {}),
    ...(risk ? { risk } : {}),
    ...(badge ? { badge } : {}),
    tone,
    checked,
    ...(value ? { value } : {}),
  };
}

const DEFAULT_UPGRADE_REVIEW_PROMPT_PREFIX =
  '请由运维/开发 Agent 协助升级我勾选的以下服务（严格执行安全升级 SOP：1. 升级前先做好完整备份/快照并记录原版本镜像；2. 逐项执行升级，未勾选的服务保持原版本不变；3. 升级后必须执行真实可用性自测，含健康检查与核心功能验证；4. 若自测不通过或服务异常，立即自动回滚到升级前版本并验证恢复可用）：';

function sanitizeChecklistBlock(raw, rawType = 'checklist') {
  let rawGroups = [];
  if (Array.isArray(raw.groups) && raw.groups.length > 0) {
    rawGroups = raw.groups;
  } else if (Array.isArray(raw.items) && raw.items.length > 0) {
    rawGroups = [
      {
        id: 'default',
        title: raw.groupTitle ?? '',
        tone: raw.groupTone ?? raw.tone,
        layout: raw.layout,
        allowSelectAll: raw.allowSelectAll,
        items: raw.items,
      },
    ];
  } else {
    return null;
  }

  const groups = [];
  let totalItems = 0;
  const MAX_TOTAL_ITEMS = 40;

  for (const g of rawGroups.slice(0, 8)) {
    if (totalItems >= MAX_TOTAL_ITEMS) break;
    if (!g || typeof g !== 'object' || Array.isArray(g)) continue;
    const rawItems = Array.isArray(g.items) ? g.items : [];
    const hasExplicitGroupTone =
      g.tone !== undefined && g.tone !== null && String(g.tone).trim() !== '';
    const explicitGroupTone = hasExplicitGroupTone ? cleanTone(g.tone, 'neutral') : '';

    const items = [];
    for (const it of rawItems.slice(0, 24)) {
      if (totalItems >= MAX_TOTAL_ITEMS) break;
      const sanitizedItem = sanitizeChecklistItem(
        it,
        `item-${groups.length + 1}-${items.length + 1}`,
        explicitGroupTone || 'neutral'
      );
      if (!sanitizedItem) continue;
      items.push(sanitizedItem);
      totalItems += 1;
    }
    if (items.length === 0) continue;

    const hasRiskyItem = items.some(
      (it) => Boolean(it.risk) || it.tone === 'warn' || it.tone === 'danger'
    );
    const tone = explicitGroupTone || (hasRiskyItem ? 'warn' : 'neutral');
    const isRiskyGroup = tone === 'warn' || tone === 'danger' || hasRiskyItem;
    const rawLayout = String(g.layout || '').trim().toLowerCase();
    const layout = VALID_CHECKLIST_LAYOUTS.has(rawLayout)
      ? rawLayout
      : isRiskyGroup
        ? 'cards'
        : 'compact';
    const allowSelectAll =
      g.allowSelectAll !== undefined && g.allowSelectAll !== null
        ? Boolean(g.allowSelectAll)
        : !(tone === 'warn' || tone === 'danger' || layout === 'cards');

    const id = cleanStr(g.id, 64) || `group-${groups.length + 1}`;
    const title = cleanStr(g.title ?? g.label ?? g.name, 100);
    groups.push({
      id,
      ...(title ? { title } : {}),
      tone,
      layout,
      allowSelectAll,
      items,
    });
  }

  if (groups.length === 0) return null;

  const title = cleanStr(raw.title ?? raw.heading, 100);
  const subtitle = cleanStr(raw.subtitle ?? raw.description ?? raw.desc, 200);
  const badge = cleanStr(raw.badge ?? raw.tag, 40);
  const submitLabel = cleanStr(raw.submitLabel ?? raw.actionLabel, 60);
  const cleanedPromptPrefix = cleanStr(raw.promptPrefix, 600);
  const promptPrefix =
    cleanedPromptPrefix ||
    (rawType === 'upgrade_review' ? DEFAULT_UPGRADE_REVIEW_PROMPT_PREFIX : '');

  return {
    type: 'checklist',
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(badge ? { badge } : {}),
    tone: cleanTone(raw.tone, 'blue'),
    ...(submitLabel ? { submitLabel } : {}),
    ...(promptPrefix ? { promptPrefix } : {}),
    groups,
  };
}

function sanitizeChoicesBlock(raw) {
  const blockTitle = cleanStr(raw.title ?? raw.heading, 100);
  let rawQuestions = [];
  if (Array.isArray(raw.questions) && raw.questions.length > 0) {
    rawQuestions = raw.questions;
  } else if (Array.isArray(raw.options) && raw.options.length > 0) {
    rawQuestions = [
      {
        id: raw.id ?? 'q1',
        question: raw.question ?? raw.prompt ?? raw.title ?? '',
        multi: raw.multi ?? raw.multiple ?? false,
        options: raw.options,
      },
    ];
  } else if (Array.isArray(raw.items) && raw.items.length > 0) {
    rawQuestions = [
      {
        id: raw.id ?? 'q1',
        question: raw.question ?? raw.prompt ?? raw.title ?? '',
        multi: raw.multi ?? raw.multiple ?? false,
        options: raw.items,
      },
    ];
  } else {
    return null;
  }

  const questions = [];
  for (const q of rawQuestions.slice(0, 6)) {
    if (!q || typeof q !== 'object' || Array.isArray(q)) continue;
    const rawOpts = Array.isArray(q.options)
      ? q.options
      : Array.isArray(q.items)
        ? q.items
        : [];
    const options = [];
    for (const opt of rawOpts.slice(0, 8)) {
      if (typeof opt === 'string') {
        const label = cleanStr(opt, 80);
        if (!label) continue;
        options.push({
          label,
          value: label,
          recommended: false,
          tone: 'neutral',
        });
        continue;
      }
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
      const label = cleanStr(opt.label ?? opt.name ?? opt.title ?? opt.value, 80);
      if (!label) continue;
      const value = cleanStr(opt.value ?? opt.id ?? label, 120) || label;
      const description = cleanStr(opt.description ?? opt.desc ?? opt.sub ?? opt.detail, 200);
      const recommended = Boolean(opt.recommended ?? opt.default);
      const prompt = cleanStr(opt.prompt, 240);
      const tone = cleanTone(opt.tone, recommended ? 'blue' : 'neutral');
      options.push({
        label,
        value,
        ...(description ? { description } : {}),
        recommended,
        ...(prompt ? { prompt } : {}),
        tone,
      });
    }
    if (options.length === 0) continue;

    const id = cleanStr(q.id, 64) || `q${questions.length + 1}`;
    const question = cleanStr(q.question ?? q.title ?? q.label, 160);
    const multi = Boolean(q.multi ?? q.multiple);
    questions.push({
      id,
      ...(question ? { question } : {}),
      multi,
      options,
    });
  }

  if (questions.length === 0) return null;

  const subtitle = cleanStr(raw.subtitle ?? raw.description ?? raw.desc, 200);
  const submitLabel = cleanStr(raw.submitLabel ?? raw.actionLabel, 60) || '确认提交';
  const allowNote =
    raw.allowNote !== undefined && raw.allowNote !== null ? Boolean(raw.allowNote) : true;
  const notePlaceholder = cleanStr(raw.notePlaceholder, 100) || '补充说明（可选）';
  const promptPrefix = cleanStr(raw.promptPrefix, 240);

  return {
    type: 'choices',
    ...(blockTitle ? { title: blockTitle } : {}),
    ...(subtitle ? { subtitle } : {}),
    submitLabel,
    allowNote,
    notePlaceholder,
    ...(promptPrefix ? { promptPrefix } : {}),
    questions,
  };
}

export function hasDeliveredClientAction(blocks) {
  const list = Array.isArray(blocks) ? blocks : blocks && typeof blocks === 'object' ? [blocks] : [];
  for (const block of list) {
    if (!block || typeof block !== 'object' || String(block.type || '').trim().toLowerCase() !== 'actions') {
      continue;
    }
    const items = Array.isArray(block.items) ? block.items : [];
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      if (String(it.kind || '').trim().toLowerCase() !== 'client_action') continue;
      const actionId = String(it.actionId ?? '').trim();
      if (!Object.prototype.hasOwnProperty.call(CLIENT_ACTION_REGISTRY, actionId)) continue;
      if (sanitizeClientActionParams(actionId, it.params) !== null) {
        return true;
      }
    }
  }
  return false;
}

export function sanitizeGenUiBlocks(blocks) {
  const list = Array.isArray(blocks) ? blocks : blocks && typeof blocks === 'object' ? [blocks] : [];
  const out = [];
  const state = { autoRunUsed: false };
  for (const raw of list) {
    if (out.length >= MAX_UI_BLOCKS) break;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const type = String(raw.type || '').trim().toLowerCase();
    let sanitized = null;
    if (type === 'metrics') sanitized = sanitizeMetricsBlock(raw);
    else if (type === 'chart') sanitized = sanitizeChartBlock(raw);
    else if (type === 'table') sanitized = sanitizeTableBlock(raw);
    else if (type === 'comparison') sanitized = sanitizeComparisonBlock(raw);
    else if (type === 'steps') sanitized = sanitizeStepsBlock(raw);
    else if (type === 'kv') sanitized = sanitizeKvBlock(raw);
    else if (type === 'actions') sanitized = sanitizeActionsBlock(raw, state);
    else if (CHECKLIST_TYPE_ALIASES.has(type)) sanitized = sanitizeChecklistBlock(raw, type);
    else if (CHOICES_TYPE_ALIASES.has(type)) sanitized = sanitizeChoicesBlock(raw);
    else if (MEDIA_CARDS_TYPE_ALIASES.has(type)) sanitized = sanitizeMediaCardsBlock(raw, state);
    else if (type === 'web_media') sanitized = sanitizeWebMediaBlock(raw);
    if (sanitized) out.push(sanitized);
  }
  return out;
}

function tryParseGenUiJson(rawJson) {
  const trimmed = String(rawJson || '').trim();
  if (!trimmed) return [];
  const attempts = [
    trimmed,
    // Mild tolerance for trailing commas before ] or }
    trimmed.replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const cand of attempts) {
    try {
      const parsed = JSON.parse(cand);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.uiBlocks)) return parsed.uiBlocks;
        if (Array.isArray(parsed.blocks)) return parsed.blocks;
        return [parsed];
      }
    } catch {
      // Try next tolerant attempt
    }
  }
  return [];
}

export function extractGenUiFromText(rawText) {
  const text = String(rawText ?? '');
  if (!text) return { cleanedContent: '', uiBlocks: [] };

  const fenceRe = /```(?:json:)?genui[^\r\n]*\r?\n([\s\S]*?)```/gi;
  const rawBlocks = [];
  let hadFence = false;

  let stripped = text.replace(fenceRe, (_match, inner) => {
    hadFence = true;
    rawBlocks.push(...tryParseGenUiJson(inner));
    return '';
  });

  // Also rescue LLMs (e.g. DeepSeek) that emit valid Gen-UI payloads inside ```json ... ``` fences
  const jsonFenceRe = /```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi;
  stripped = stripped.replace(jsonFenceRe, (match, inner) => {
    const parsed = tryParseGenUiJson(inner);
    if (!parsed.length) return match;
    const valid = sanitizeGenUiBlocks(parsed);
    if (!valid.length) return match;
    hadFence = true;
    rawBlocks.push(...parsed);
    return '';
  });

  if (!hadFence) {
    return { cleanedContent: text.trim(), uiBlocks: [] };
  }

  const uiBlocks = sanitizeGenUiBlocks(rawBlocks);
  let cleanedContent = stripped
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (uiBlocks.length > 0 && !cleanedContent) {
    cleanedContent = '已为你生成结构化视图如下：';
  }
  return { cleanedContent, uiBlocks };
}

function deriveChartFromPanelCard(card) {
  if (!card || typeof card !== 'object') return null;

  // Explicit chartData attached by snapshot collector (e.g. PVE VM memory / node CPU)
  if (Array.isArray(card.chartData) && card.chartData.length > 0) {
    return {
      type: 'chart',
      chartType: card.chartType || 'bar',
      title: card.chartTitle || `${card.title || '节点'} 指标对比`,
      subtitle: card.chartSubtitle || '',
      unit: card.chartUnit || '%',
      data: card.chartData,
    };
  }

  // Auto-derive mini chart from numeric items when available (e.g. SSL cert days left, VPS latency ms)
  const items = Array.isArray(card.items) ? card.items : [];
  if (card.view === 'openlucky' && items.length > 0) {
    const data = [];
    for (const it of items.slice(0, 6)) {
      const m = String(it.status || '').match(/(\d+)\s*天/);
      if (m) {
        data.push({ label: it.name, value: Number(m[1]), tone: it.tone || 'ok' });
      }
    }
    if (data.length >= 2) {
      return {
        type: 'chart',
        chartType: 'bar',
        title: 'SSL 证书剩余有效期',
        subtitle: '按到期紧迫度排序',
        unit: '天',
        data,
      };
    }
  }

  if (card.view === 'vps-sub' && items.length > 0) {
    const data = [];
    for (const it of items.slice(0, 6)) {
      const m = String(it.status || '').match(/(\d+)\s*ms/i);
      if (m) {
        data.push({ label: it.name, value: Number(m[1]), tone: it.tone || 'blue' });
      }
    }
    if (data.length >= 2) {
      return {
        type: 'chart',
        chartType: 'bar',
        title: 'VPS 节点探测延迟',
        subtitle: '实时 TCP 延迟对比',
        unit: 'ms',
        data,
      };
    }
  }

  return null;
}

export function panelCardsToGenUiBlocks(panelCards = []) {
  const cards = (Array.isArray(panelCards) ? panelCards : []).filter((c) => c && typeof c === 'object');
  if (cards.length === 0) return [];

  const blocks = [];
  const actionItems = [];

  for (const card of cards.slice(0, 2)) {
    const kpis = Array.isArray(card.kpis) ? card.kpis : [];
    if (kpis.length > 0) {
      blocks.push({
        type: 'metrics',
        title: card.title || '实时运行指标',
        badge: card.badge || '',
        tone: card.tone || 'blue',
        items: kpis.slice(0, 6).map((k) => ({
          label: k.label,
          value: k.value,
          sub: k.sub || '',
          tone: k.tone || 'neutral',
        })),
        ...(card.actionView
          ? {
              action: {
                label: String(card.actionLabel || '查看面板').replace(/\s*↗$/, ''),
                view: card.actionView,
              },
            }
          : {}),
      });
    }

    const chart = deriveChartFromPanelCard(card);
    if (chart) {
      blocks.push(chart);
    }

    const items = Array.isArray(card.items) ? card.items : [];
    if (items.length > 0 && blocks.length < MAX_UI_BLOCKS - 1) {
      blocks.push({
        type: 'table',
        title: `${card.title || '资源'}明细`,
        columns: [
          { key: 'name', label: '名称', align: 'left' },
          { key: 'meta', label: '详情', align: 'left' },
          { key: 'status', label: '状态', align: 'right' },
        ],
        rows: items.slice(0, 8).map((it) => ({
          name: it.name || '',
          meta: it.meta || '',
          status: it.status || '',
        })),
        statusCol: 'status',
      });
    }

    if (card.actionView) {
      actionItems.push({
        label: String(card.actionLabel || `打开 ${card.title || card.actionView}`).replace(/\s*↗$/, ''),
        kind: 'navigate',
        view: card.actionView,
        tone: 'blue',
      });
    }
  }

  if (actionItems.length > 0 && blocks.length < MAX_UI_BLOCKS) {
    actionItems.push({
      label: '继续深度巡检异常项',
      kind: 'prompt',
      prompt: '基于以上实时状态，请给出按优先级排序的优化与风险排查步骤',
      tone: 'teal',
    });
    blocks.push({
      type: 'actions',
      title: '快捷操作',
      items: actionItems.slice(0, 4),
    });
  }

  return sanitizeGenUiBlocks(blocks);
}

const DEMO_COMPARISON_RE = /(?:对比|选型|方案对比|评测|哪个更好|优缺点)/i;
const DEMO_STEPS_RE = /(?:排查步骤|排障步骤|实施步骤|执行计划|加固方案|重构方案|迁移方案|怎么做|分步)/i;
const DEMO_METRICS_RE = /(?:巡检|状态|概览|分析|监控|趋势|图表|指标|性能|报告|健康|负载|内存|磁盘|日志|流量)/i;

export function buildDemoGenUiBlocks({
  userContent = '',
  role = {},
  panelCards = [],
  isChitchat = false,
} = {}) {
  if (isChitchat) return [];
  if (Array.isArray(panelCards) && panelCards.length > 0) {
    return panelCardsToGenUiBlocks(panelCards);
  }

  const text = String(userContent || '').trim();
  if (!text) return [];
  const roleName = role?.name || role?.id || '助手';

  if (DEMO_COMPARISON_RE.test(text)) {
    return sanitizeGenUiBlocks([
      {
        type: 'comparison',
        title: `${roleName} · 方案对比评估`,
        options: [
          {
            name: '方案 A：轻量原生集成',
            recommended: true,
            tag: '推荐',
            summary: '零外部重依赖、维护成本低，适合家庭网络长期稳定运行',
            pros: ['启动耗时 < 1 秒，内存占用极低', '配置与数据完全本地可控'],
            cons: ['极大规模分布式场景需后续扩展'],
            metrics: [
              { label: '实施周期', value: '短 (1 天)' },
              { label: '运维成本', value: '低' },
            ],
          },
          {
            name: '方案 B：外部独立中间件',
            recommended: false,
            tag: '备选',
            summary: '扩展能力强，但引入额外容器与运维复杂度',
            pros: ['生态插件丰富', '支持多节点横向扩展'],
            cons: ['增加内存与端口暴露面', '故障排查链路变长'],
            metrics: [
              { label: '实施周期', value: '中 (3 天)' },
              { label: '运维成本', value: '中高' },
            ],
          },
        ],
      },
      {
        type: 'actions',
        title: '下一步动作',
        items: [
          { label: '按推荐方案生成实施步骤', kind: 'prompt', prompt: '请按推荐方案给出分步实施清单与验收项', tone: 'blue' },
          { label: '查看系统概览', kind: 'navigate', view: 'home', tone: 'neutral' },
        ],
      },
    ]);
  }

  if (DEMO_STEPS_RE.test(text)) {
    return sanitizeGenUiBlocks([
      {
        type: 'steps',
        title: `${roleName} · 执行与排查步骤`,
        items: [
          { title: '采集当前基线与异常日志', detail: '确认核心服务连通性与近 24h 错误分布', status: 'done', owner: roleName },
          { title: '定位根因并验证最小改动', detail: '对比配置变更与上游超时阈值', status: 'in_progress', owner: roleName },
          { title: '执行回归校验与产物归档', detail: '保留变更前后快照并确认零告警', status: 'todo', owner: '审核员' },
        ],
      },
      {
        type: 'actions',
        title: '快捷操作',
        items: [
          { label: '查看异常与日志', kind: 'navigate', view: 'logs', tone: 'blue' },
          { label: '生成详细巡检报告', kind: 'prompt', prompt: '请输出一份完整的 Markdown 巡检报告并归档到产物库', tone: 'teal' },
        ],
      },
    ]);
  }

  if (DEMO_METRICS_RE.test(text)) {
    return sanitizeGenUiBlocks([
      {
        type: 'metrics',
        title: `${roleName} · 实时健康概览`,
        badge: '运行健康',
        tone: 'ok',
        items: [
          { label: '核心服务可用率', value: '99.8%', sub: '近 24 小时', tone: 'ok' },
          { label: '平均响应延迟', value: '24ms', sub: '内网直连', tone: 'blue' },
          { label: '待处理风险', value: '0 项', sub: '安全护栏就绪', tone: 'teal' },
        ],
        action: { label: '打开首页概览', view: 'home' },
      },
      {
        type: 'chart',
        chartType: 'bar',
        title: '核心资源占用分布',
        subtitle: '实时采样占比',
        unit: '%',
        data: [
          { label: 'CPU 负载', value: 28, tone: 'blue' },
          { label: '内存占用', value: 62, tone: 'indigo' },
          { label: '磁盘使用', value: 41, tone: 'teal' },
          { label: '缓存命中', value: 78, tone: 'ok' },
        ],
      },
      {
        type: 'actions',
        title: '一键操作',
        items: [
          { label: '打开虚拟机 PVE', kind: 'navigate', view: 'pve', tone: 'blue' },
          { label: '打开安全日志', kind: 'navigate', view: 'logs', tone: 'neutral' },
          { label: '深入分析内存热点', kind: 'prompt', prompt: '请按实例明细排查内存占用最高的服务并给出优化建议', tone: 'teal' },
        ],
      },
    ]);
  }

  return [];
}
