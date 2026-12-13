import test from 'node:test';
import assert from 'node:assert/strict';

import {
  shouldRenderDigestCard,
  parseStructuredReplyDigest,
  extractSafeHttpUrls,
  detectInlineCodePrompt,
  inferDigestConfirmActions,
  renderStructuredDigestCardHtml,
} from '../public/js/views/agent-digest.js';

const GOLDEN_OPS_REPLY = `我先查一下目前 PVE 上各台虚拟机的状态和 IP。
Waiting for the boot check to finish.

结论
VM104 和 VM100 已按要求完成完整关机再开机，重启后 PVE 均正常读到网卡信息且 ping 畅通；其余三台按建议留着未动。

已执行
- **VM104(ubuntu,192.168.31.13)**
- 先关机,再开机,用的是 PVE 的完整关机再开机,不是 reboot。
- 重启后 PVE 读到了 ens18 的 IPv4 和 IPv6,以及 docker 网桥。
- 192.168.31.13 重启后 ping 通。
- **VM100(istoreos,192.168.31.2)**
- 这是受保护机器,我带着 \`confirmVmName=istoreos\` 和 \`forceProtected\` 才执行。
- 开机约 50 秒后,PVE 读到了 br-lan、tailscale0、eth0 等接口。
- 192.168.31.2 重启后 ping 通。

需要注意
- 这次只验证了 PVE 网卡读数和 ICMP ping，没有验证机器内部业务容器状态。
- VM100 重启期间局域网网关短暂中断约 50 秒。
- VM104 的 Docker 网桥已起，但个别需要手动解锁的服务建议你回看一次。
- PVE 宿主机日志里有一条 guest agent 延迟告警，属开机初期正常现象。

按建议留着没动的
- **VM103(windows,192.168.31.30)**：未安装 guest agent，且不确定当前是否有远程会话。
- **VM105(fnos,192.168.31.50)**：挂载了家庭 NAS 存储，重启会影响局域网共享。
- **VM106(work,192.168.31.60)**：正在跑长时间构建任务，暂未触碰。

这三台要你确认维护窗口。VM103 请给我账号密码，我顺便帮你把 guest agent 也装好。`;

test('1. Golden test: 运维专员 structured reply parses & renders executive digest card', () => {
  assert.equal(shouldRenderDigestCard(GOLDEN_OPS_REPLY), true);

  const digest = parseStructuredReplyDigest(GOLDEN_OPS_REPLY);

  // Leading process narration stripped
  assert.equal(digest.omittedPreambleCount, 2);
  assert.ok(!digest.conclusion.includes('我先查一下'));
  assert.ok(!digest.conclusion.includes('Waiting for'));

  // Hero conclusion extracted
  assert.ok(digest.conclusion.includes('VM104 和 VM100'));
  assert.ok(digest.conclusion.includes('ping 畅通'));

  // Sections: done (已执行), warn (需要注意), action (按建议留着没动的)
  assert.equal(digest.sections.length, 3);
  const [doneSec, warnSec, actionSec] = digest.sections;

  assert.equal(doneSec.kind, 'done');
  assert.equal(doneSec.title, '已执行');
  assert.equal(doneSec.totalCount, 2);
  assert.equal(doneSec.items.length, 2);
  assert.equal(doneSec.items[0].title, 'VM104 (ubuntu, 192.168.31.13)');
  assert.ok(doneSec.items[0].detail.includes('完整关机再开机'));
  assert.ok(doneSec.items[0].detail.includes('ping 通'));
  assert.ok(doneSec.items[0].detail.length <= 112);

  assert.equal(doneSec.items[1].title, 'VM100 (istoreos, 192.168.31.2)');
  assert.ok(doneSec.items[1].detail.includes('confirmVmName=istoreos'));
  assert.ok(doneSec.items[1].detail.length <= 112);

  assert.equal(warnSec.kind, 'warn');
  assert.equal(warnSec.title, '需要注意');
  assert.equal(warnSec.totalCount, 4);
  assert.equal(warnSec.hiddenCount, 0);

  assert.equal(actionSec.kind, 'action');
  assert.equal(actionSec.title, '按建议留着没动的');
  assert.equal(actionSec.totalCount, 3);
  assert.equal(actionSec.items[0].title, 'VM103 (windows, 192.168.31.30)');
  assert.ok(actionSec.items[0].detail.includes('guest agent'));

  // Trailing decision prompt lifted into actionCallout
  assert.ok(digest.actionCallout.includes('这三台要你确认维护窗口'));
  assert.ok(digest.actionCallout.includes('VM103 请给我账号密码'));

  // Chips extracted cleanly (<= 5, each <= 16 chars)
  assert.ok(digest.chips.length >= 4 && digest.chips.length <= 5);
  for (const chip of digest.chips) {
    assert.ok(chip.label.length <= 16, `chip too long: ${chip.label}`);
  }
  assert.ok(digest.chips.some((c) => c.kind === 'done' && c.label.includes('VM104')));
  assert.ok(digest.chips.some((c) => c.kind === 'done' && c.label.includes('VM100')));
  assert.ok(digest.chips.some((c) => c.kind === 'warn' && c.label.includes('4')));
  assert.ok(digest.chips.some((c) => c.kind === 'action' && c.label.includes('3')));

  // Rendered HTML matches exact DOM class & attribute contract
  const html = renderStructuredDigestCardHtml(GOLDEN_OPS_REPLY, {
    msgId: 'msg-ops-1',
    hasRightDetail: true,
    toolCount: 6,
  });

  assert.ok(html.includes('<div class="ac-digest-card" data-digest-msg-id="msg-ops-1">'));
  assert.ok(html.includes('<span class="ac-digest-hero-badge">重点摘要</span>'));
  assert.ok(html.includes('<span class="ac-digest-hero-muted">已过滤过程播报</span>'));
  assert.ok(html.includes('<section class="ac-digest-sec is-done">'));
  assert.ok(html.includes('<section class="ac-digest-sec is-warn">'));
  assert.ok(html.includes('<section class="ac-digest-sec is-action">'));
  assert.ok(html.includes('<div class="ac-digest-action-box has-quick-actions">'));
  assert.ok(html.includes('<div class="ac-digest-action-head"><span class="ac-digest-action-tag">待确认</span>'));
  assert.ok(html.includes('<div class="ac-digest-quick-actions" data-digest-msg-id="msg-ops-1">'));
  assert.ok(html.includes('data-toggle-digest-raw="msg-ops-1" aria-expanded="false"'));
  assert.ok(html.includes('data-ac-digest-inspect="msg-ops-1">右侧看详情（6 次工具）→</button>'));
  assert.ok(html.includes('<code class="ac-inline-code">confirmVmName=istoreos</code>'));
  assert.ok(!html.includes('<script'));
});

test('2. Markdown ## / ### structured report parses headings, nested bullets, and section caps', () => {
  const mdReply = `## 核心结论
已完成 HomeNet Hub 的路由模板性能优化与日志分页修复，接口 P95 延迟从 420ms 降至 65ms。

### 已完成变更
- **路由模板缓存**
  - 引入 30 秒内存 TTL 缓存，避免每次请求重读 SQLite。
  - 更新写接口后自动失效缓存，保证强一致性。
- **日志分页查询**
  - 为 \`created_at\` 补建复合索引。
  - 前端切换为游标分页，大表翻页耗时下降 85%。
- **单元测试补充**
  - 新增 14 条边界用例，全部通过。

### 风险与限制
- 内存缓存在多进程部署时不会跨进程共享，当前单实例模式下无影响。
- 旧版浏览器可能不支持 \`AbortSignal.timeout\`，已加降级保护。
- 历史日志超过 50 万行时首次建索引约耗时 2 秒。
- 备份恢复期间缓存会短暂回源。
- 极端高并发下建议后续接入外部缓存。

### 下一步建议
- **灰度观察**：观察 24 小时错误日志与内存水位。
- **索引巡检**：一周后复查 SQLite WAL 文件大小。

是否需要我现在把这次变更打包发布到测试环境？`;

  assert.equal(shouldRenderDigestCard(mdReply), true);
  const digest = parseStructuredReplyDigest(mdReply);

  assert.equal(digest.omittedPreambleCount, 0);
  assert.ok(digest.conclusion.includes('P95 延迟'));
  assert.equal(digest.sections.length, 3);

  const [doneSec, warnSec, actionSec] = digest.sections;
  assert.equal(doneSec.kind, 'done');
  assert.equal(doneSec.totalCount, 3);
  assert.equal(doneSec.items[0].title, '路由模板缓存');
  assert.ok(doneSec.items[0].detail.includes('TTL 缓存'));

  // 5 items in warnSec -> capped to 4 visible, hiddenCount === 1
  assert.equal(warnSec.kind, 'warn');
  assert.equal(warnSec.totalCount, 5);
  assert.equal(warnSec.items.length, 4);
  assert.equal(warnSec.hiddenCount, 1);

  assert.equal(actionSec.kind, 'action');
  assert.equal(actionSec.totalCount, 2);
  assert.ok(digest.actionCallout.includes('打包发布到测试环境'));

  const html = renderStructuredDigestCardHtml(mdReply, {
    msgId: 'msg-md-2',
    charLabel: '520 字',
    hasRightDetail: true,
    toolCount: 0,
  });

  assert.ok(html.includes('另有 1 条细节，展开原文查看'));
  assert.ok(html.includes('查看完整原文（520 字）'));
  assert.ok(html.includes('ac-chevron-icon'));
  assert.ok(html.includes('右侧看详情 →'));
  assert.ok(!html.includes('已过滤过程播报'));
});

test('3. Short 2-line casual reply returns shouldRenderDigestCard === false', () => {
  const shortReply = '好的，已经帮你记下来了。\n稍后有更新我第一时间告诉你。';
  assert.equal(shouldRenderDigestCard(shortReply), false);
  assert.equal(shouldRenderDigestCard(''), false);
  assert.equal(shouldRenderDigestCard(null), false);
  assert.equal(shouldRenderDigestCard(GOLDEN_OPS_REPLY, { isStreaming: true }), false);
  assert.equal(shouldRenderDigestCard(GOLDEN_OPS_REPLY, { isBriefCard: true }), false);
  assert.equal(shouldRenderDigestCard(GOLDEN_OPS_REPLY, { isErrorTone: true }), false);
  assert.equal(
    shouldRenderDigestCard(`${GOLDEN_OPS_REPLY}\n<div class="ac-digest-card">already</div>`),
    false
  );
  assert.equal(
    shouldRenderDigestCard(`${GOLDEN_OPS_REPLY}\n<div data-html-preview="1"></div>`),
    false
  );
});

test('4. Pure fenced code block reply returns shouldRenderDigestCard === false', () => {
  const codeReply = `下面是可以运行的脚本：

\`\`\`javascript
import fs from 'node:fs';
import path from 'node:path';

export function scanDirectory(rootDir) {
  const results = [];
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...scanDirectory(fullPath));
    } else {
      results.push(fullPath);
    }
  }
  return results;
}
\`\`\``;

  assert.equal(shouldRenderDigestCard(codeReply), false);
});

test('5. XSS safety: raw HTML / event handlers are escaped in every rendered slot', () => {
  const xssPayload = '<img src=x onerror=alert(1)>';
  const xssReply = `我先查一下 ${xssPayload}

## 核心结论
本次扫描发现 ${xssPayload} 以及 **${xssPayload}** 和 \`${xssPayload}\` 异常输入。

## 已执行 ${xssPayload}
- **主机 ${xssPayload}**
- 已拦截 <script>alert("xss")</script> 注入尝试。
- 已校验参数 \`<svg onload=alert(1)>\`。

## 需要注意
- 发现未转义字段：${xssPayload} 可能导致脚本执行。
- 请检查回调参数 ${xssPayload}。

请确认是否立即屏蔽 ${xssPayload} 来源 IP？`;

  assert.equal(shouldRenderDigestCard(xssReply), true);

  const html = renderStructuredDigestCardHtml(xssReply, {
    msgId: 'msg-" onclick="alert(1)',
    charLabel: `${xssPayload} 字`,
    hasRightDetail: true,
    toolCount: 2,
  });

  // No unescaped dangerous tags or injected attributes anywhere in HTML
  assert.ok(!html.includes('<img '), 'raw <img> tag leaked');
  assert.ok(!html.includes('<script'), 'raw <script> tag leaked');
  assert.ok(!html.includes('<svg'), 'raw <svg> tag leaked');
  assert.ok(!html.includes('onclick="alert(1)"'), 'attribute breakout leaked');

  // Escaped content IS preserved faithfully
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('<code class="ac-inline-code">&lt;svg onload=alert(1)&gt;</code>'));
  assert.ok(html.includes('<strong>&lt;img src=x onerror=alert(1)&gt;</strong>'));
  assert.ok(html.includes('data-digest-msg-id="msg-&quot; onclick=&quot;alert(1)"'));
});

test('6. Section cap prioritizes done > warn > action > info when > 4 sections exist', () => {
  const manySections = `## 结论
本次巡检覆盖全部 6 个子系统，核心链路均运行正常。

## 背景说明
- 巡检窗口：凌晨 02:00 - 02:30。
- 触发方式：定时自动巡检任务。

## 已执行
- 完成主库健康检查与主从延迟采样。
- 完成核心网关 TLS 证书有效期校对。

## 补充记录
- 归档了上一周期的慢查询统计报告。
- 更新了巡检快照版本标签。

## 需要注意
- 备用节点磁盘使用率达到 82%，建议本周内清理旧镜像。

## 下一步
- 确认是否开启自动镜像 GC 定时清理任务。`;

  assert.equal(shouldRenderDigestCard(manySections), true);
  const digest = parseStructuredReplyDigest(manySections);

  assert.equal(digest.sections.length, 4);
  const kinds = digest.sections.map((s) => s.kind);
  assert.ok(kinds.includes('done'));
  assert.ok(kinds.includes('warn'));
  assert.ok(kinds.includes('action'));
});

test('7. Colon inside bold (**桌面：** value) parses cleanly without raw ** leakage', () => {
  const tvReply = `## 结论
推荐基于 \`aerial-tv\` 搭配 \`cleanyourtv\` 去广告，不改原生设置，可随时还原。

## 建议方案
- **桌面：** 用 \`aerial-tv\`，它是 tvOS 风格，而且针对小米适配。
- **去广告：** 参考 \`cleanyourtv\` 的流程。先备份包列表，再逐个 \`pm disable-user\` 停用。
- **装应用：** 飞牛 TV、网易云音乐、Moonlight、SmartTube，用 \`adb install\` 安装。
- **设置页：** \`com.xiaomi.mitv.settings\` 不动，原生设置照常可用。`;

  const digest = parseStructuredReplyDigest(tvReply);
  const actionSec = digest.sections.find((s) => s.title.includes('建议方案'));
  assert.ok(actionSec);
  assert.equal(actionSec.items[0].title, '桌面');
  assert.ok(!actionSec.items[0].detail.includes('**'));
  assert.equal(actionSec.items[1].title, '去广告');
  assert.ok(!actionSec.items[1].detail.includes('**'));

  const html = renderStructuredDigestCardHtml(tvReply, { msgId: 'msg-tv' });
  assert.ok(!html.includes('**'), 'must not leak raw ** markers');
  assert.ok(html.includes('>桌面</span>'));
  assert.ok(html.includes('<code class="ac-inline-code">aerial-tv</code>'));
});

test('8. inferDigestConfirmActions classifies external-action wait, plan choice, and generic confirm', () => {
  // 8a. External-action wait with auth/popup cue
  const authActions = inferDigestConfirmActions('你点完授权后回复我，我就继续');
  assert.deepEqual(
    authActions.map((a) => ({ label: a.label, kind: a.kind, tone: a.tone })),
    [
      { label: '✓ 我已完成，继续执行', kind: 'send', tone: 'primary' },
      { label: '没弹出提示，帮我排查', kind: 'send', tone: 'secondary' },
      { label: '补充说明', kind: 'fill', tone: 'fill' },
      { label: '暂不继续', kind: 'send', tone: 'ghost' },
    ]
  );

  // 8b. External-action wait without popup/auth cue
  const restartActions = inferDigestConfirmActions('设备重启完成后告诉我继续');
  assert.equal(restartActions[0].label, '✓ 我已完成，继续执行');
  assert.equal(restartActions[1].label, '遇到问题，帮我排查');
  assert.equal(restartActions[2].kind, 'fill');
  assert.equal(restartActions[3].label, '暂不继续');

  // 8c. Explicit plan/option choice extracts up to 2 short option buttons
  const choiceActions = inferDigestConfirmActions(
    '请确认你要走方案 A 还是方案 B？',
    '- 方案 A：原地平滑升级\n- 方案 B：新建容器迁移\n- 方案 C：仅保留备份'
  );
  assert.equal(choiceActions[0].label, '按你推荐的来');
  assert.equal(choiceActions[0].tone, 'primary');
  assert.ok(choiceActions.some((a) => a.label === '选择方案 A' && a.kind === 'send'));
  assert.ok(choiceActions.some((a) => a.label === '选择方案 B' && a.kind === 'send'));
  assert.ok(choiceActions.some((a) => a.label === '补充说明' && a.kind === 'fill'));
  assert.ok(choiceActions.some((a) => a.label === '暂不执行' && a.tone === 'ghost'));

  // 8d. Generic confirmation
  const genericActions = inferDigestConfirmActions('请确认是否立即应用这批变更？');
  assert.deepEqual(
    genericActions.map((a) => ({ label: a.label, kind: a.kind, tone: a.tone })),
    [
      { label: '✓ 确认继续', kind: 'send', tone: 'primary' },
      { label: '按你推荐的来', kind: 'send', tone: 'secondary' },
      { label: '补充说明', kind: 'fill', tone: 'fill' },
      { label: '暂不继续', kind: 'send', tone: 'ghost' },
    ]
  );

  // 8e. Empty text yields empty actions
  assert.deepEqual(inferDigestConfirmActions(''), []);
});

test('9. renderStructuredDigestCardHtml fallback buttons respect hasInteractiveGenUi, stale/acted state, and XSS safety', () => {
  const authDigestReply = `## 核心结论
已准备好电视端 ADB 调试连接，当前等待你在电视屏幕上点击允许 USB 调试授权。

## 已执行
- 已定位小米电视局域网 IP \`192.168.31.88\` 并探测 5555 端口开放。
- 已发起初次 ADB 配对握手请求。

## 下一步
- 完成电视弹窗授权后即可继续备份原生包列表并安装桌面。

你点完授权后回复我，我就继续。`;

  // 9a. Default (no GenUI): renders quick-action buttons
  const htmlActive = renderStructuredDigestCardHtml(authDigestReply, {
    msgId: 'msg-auth-1',
    hasInteractiveGenUi: false,
  });
  assert.ok(htmlActive.includes('<div class="ac-digest-quick-actions" data-digest-msg-id="msg-auth-1">'));
  assert.ok(htmlActive.includes('data-digest-action="send"'));
  assert.ok(htmlActive.includes('data-digest-action="fill"'));
  assert.ok(htmlActive.includes('>✓ 我已完成，继续执行</button>'));
  assert.ok(htmlActive.includes('>没弹出提示，帮我排查</button>'));
  assert.ok(!htmlActive.includes('is-acted'));
  assert.ok(!htmlActive.includes('disabled'));

  // 9b. With interactive GenUI: omits fallback quick-action buttons
  const htmlWithGenUi = renderStructuredDigestCardHtml(authDigestReply, {
    msgId: 'msg-auth-1',
    hasInteractiveGenUi: true,
  });
  assert.ok(htmlWithGenUi.includes('<div class="ac-digest-action-head"><span class="ac-digest-action-tag">待确认</span>'));
  assert.ok(!htmlWithGenUi.includes('ac-digest-quick-actions'));
  assert.ok(!htmlWithGenUi.includes('data-digest-action='));

  // 9c. Stale (historical, not explicitly acted): disabled + 已响应
  const htmlStale = renderStructuredDigestCardHtml(authDigestReply, {
    msgId: 'msg-auth-1',
    isStaleConfirm: true,
    confirmActed: false,
  });
  assert.ok(htmlStale.includes('ac-digest-quick-actions is-acted'));
  assert.ok(htmlStale.includes('disabled aria-disabled="true"'));
  assert.ok(htmlStale.includes('<span class="ac-digest-action-status">已响应</span>'));

  // 9d. Explicitly acted in current session: disabled + 已操作
  const htmlActed = renderStructuredDigestCardHtml(authDigestReply, {
    msgId: 'msg-auth-1',
    isStaleConfirm: true,
    confirmActed: true,
  });
  assert.ok(htmlActed.includes('ac-digest-quick-actions is-acted'));
  assert.ok(htmlActed.includes('disabled aria-disabled="true"'));
  assert.ok(htmlActed.includes('<span class="ac-digest-action-status">已操作</span>'));

  // 9e. XSS safety in quick-action attributes & msgId
  const htmlXss = renderStructuredDigestCardHtml(authDigestReply, {
    msgId: 'id-" onmouseover="alert(1)',
  });
  assert.ok(!htmlXss.includes('onmouseover="alert(1)"'), 'attribute breakout leaked into fallback buttons');
  assert.ok(htmlXss.includes('data-digest-msg-id="id-&quot; onmouseover=&quot;alert(1)"'));
});

test('10. Production fnos-cli OAuth reply preserves full 416-char URL, action buttons, and inline code input even with GenUI', () => {
  const oauthUrl =
    'https://192.168.31.100:5667/signin?client_id=YJNMPJUGA9&response_type=code&scope=openid+profile+trim.system+trim.files+trim.download+trim.docker+trim.network+trim.storage+trim.appcenter+trim.backup&redirect_uri=urn%3Aietf%3Awg%3Aoauth%3A2.0%3Aoob&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=fnos_cli_auth_20261212_9f8a7b6c5&device_name=ubuntu-operator&device_model=CLI';
  assert.equal(oauthUrl.length, 416, `expected exact 416-char OAuth URL, got ${oauthUrl.length}`);

  const fnosOAuthReply = `## 核心结论
已为 \`ubuntu-operator\` 准备好 \`fnos-cli\` OAuth 授权流程，等待你在浏览器完成登录授权并回传一次性 code。

### 已执行
- 已确认飞牛节点 \`192.168.31.100:5667\` HTTPS 端口可达。
- 已生成 PKCE S256 挑战参数与授权链接。

### 需要你操作
1. 在浏览器打开下面这个授权链接并确认登录：${oauthUrl}
2. 授权后页面会给你一个一次性 code。把 code 发给我,我执行 \`fnos-cli login --code <code>\` 完成登录。`;

  assert.equal(shouldRenderDigestCard(fnosOAuthReply), true);

  const digest = parseStructuredReplyDigest(fnosOAuthReply);
  const actionSec = digest.sections.find((s) => s.kind === 'action');
  assert.ok(actionSec, 'action section must be parsed');
  assert.equal(actionSec.actionUrls.length, 1);
  assert.equal(actionSec.actionUrls[0].url, oauthUrl);
  assert.equal(actionSec.actionUrls[0].hostPath, '192.168.31.100:5667/signin');
  assert.equal(actionSec.actionUrls[0].isAuthLike, true);
  assert.equal(actionSec.inlineCodePrompt.matched, true);
  assert.equal(actionSec.inlineCodePrompt.submitLabel, '提交 code');

  // Verify detectInlineCodePrompt variants (验证码 & token)
  const smsPrompt = detectInlineCodePrompt('请把收到的验证码发给我，我继续登录');
  assert.equal(smsPrompt.matched, true);
  assert.equal(smsPrompt.submitLabel, '提交验证码');
  assert.equal(smsPrompt.prefix, '验证码是：');

  const tokenPrompt = detectInlineCodePrompt('授权后把 token 发给我完成配置');
  assert.equal(tokenPrompt.matched, true);
  assert.equal(tokenPrompt.submitLabel, '提交 Token');
  assert.equal(tokenPrompt.prefix, 'Token 是：');

  // Render WITH hasInteractiveGenUi: true — URL bar and inline code form MUST still render!
  const htmlActive = renderStructuredDigestCardHtml(fnosOAuthReply, {
    msgId: 'msg_f41638113f1f',
    hasInteractiveGenUi: true,
  });

  const escapedOAuthUrl = oauthUrl.replace(/&/g, '&amp;');
  assert.ok(
    htmlActive.includes(`href="${escapedOAuthUrl}"`),
    'full 416-char OAuth URL must be preserved untruncated in href'
  );
  assert.ok(
    htmlActive.includes(`data-digest-copy="${escapedOAuthUrl}"`),
    'full 416-char OAuth URL must be preserved untruncated in data-digest-copy'
  );
  assert.ok(htmlActive.includes('device_model=CLI'), 'tail query param device_model=CLI must be intact');
  assert.ok(!htmlActive.includes('download…'), 'URL must never be truncated at download…');
  assert.ok(!htmlActive.includes('download....'), 'URL must never be truncated at download....');
  assert.ok(htmlActive.includes('>↗ 打开授权链接</a>'));
  assert.ok(htmlActive.includes('>复制完整链接</button>'));
  assert.ok(htmlActive.includes('data-digest-code-input="1"'));
  assert.ok(htmlActive.includes('data-digest-action="submit-code"'));
  assert.ok(htmlActive.includes('data-digest-prefix="我已完成授权，code 是："'));
  assert.ok(!htmlActive.includes('disabled aria-disabled="true"'));

  // Stale confirm state disables code input & submit button, while keeping open/copy URL buttons accessible
  const htmlStale = renderStructuredDigestCardHtml(fnosOAuthReply, {
    msgId: 'msg_f41638113f1f',
    hasInteractiveGenUi: true,
    isStaleConfirm: true,
    confirmActed: false,
  });
  assert.ok(htmlStale.includes('class="ac-digest-inline-reply is-acted"'));
  assert.ok(
    /<input[^>]*data-digest-code-input="1"[^>]*disabled aria-disabled="true"/.test(htmlStale),
    'code input must be disabled when stale'
  );
  assert.ok(
    /<button[^>]*data-digest-action="submit-code"[^>]*disabled aria-disabled="true"/.test(htmlStale),
    'submit-code button must be disabled when stale'
  );
  assert.ok(htmlStale.includes('<span class="ac-digest-action-status">已响应</span>'));

  // URL open link and copy button MUST remain enabled & accessible when stale
  const openLinkMatch = htmlStale.match(/<a[^>]*>↗ 打开授权链接<\/a>/);
  assert.ok(openLinkMatch, 'open auth link must still be rendered when stale');
  assert.ok(!openLinkMatch[0].includes('disabled'), 'open auth link must remain accessible when stale');

  const copyBtnMatch = htmlStale.match(/<button[^>]*data-digest-action="copy"[^>]*>复制完整链接<\/button>/);
  assert.ok(copyBtnMatch, 'copy button must still be rendered when stale');
  assert.ok(!copyBtnMatch[0].includes('disabled'), 'copy button must remain accessible when stale');
});

test('11. Action section fallback confirm buttons without actionCallout & strict XSS URL blocking', () => {
  const actionOnlyReply = `## 核心结论
已完成设备连通性检测，当前等待你在设备端完成弹窗授权后继续。

### 已执行
- 已扫描局域网并定位目标设备 \`192.168.31.88\`。
- 已完成前置环境校验，无需额外安装依赖。

### 需要你操作
1. 在设备屏幕上点击「允许调试」完成授权弹窗。
2. 授权完成后通知我，我会继续执行下一步配置。`;

  const digest = parseStructuredReplyDigest(actionOnlyReply);
  assert.equal(digest.actionCallout, '');
  const actionSec = digest.sections.find((s) => s.kind === 'action');
  assert.ok(actionSec);
  assert.equal(actionSec.inlineCodePrompt.matched, false);

  // Without GenUI and without actionCallout -> fallback confirm buttons render inside action section
  const html = renderStructuredDigestCardHtml(actionOnlyReply, {
    msgId: 'msg-fallback-11',
    hasInteractiveGenUi: false,
  });
  assert.ok(html.includes('<section class="ac-digest-sec is-action">'));
  assert.ok(html.includes('<div class="ac-digest-quick-actions" data-digest-msg-id="msg-fallback-11">'));
  assert.ok(html.includes('>✓ 我已完成，继续执行</button>'));
  assert.ok(html.includes('>没弹出提示，帮我排查</button>'));

  // Stale state disables fallback buttons inside action section
  const htmlStale = renderStructuredDigestCardHtml(actionOnlyReply, {
    msgId: 'msg-fallback-11',
    hasInteractiveGenUi: false,
    isStaleConfirm: true,
  });
  assert.ok(htmlStale.includes('ac-digest-quick-actions is-acted'));
  assert.ok(htmlStale.includes('disabled aria-disabled="true"'));

  // XSS URL safety: javascript:, file:, data:, and attribute-breakout payloads are strictly blocked/escaped
  const unsafeUrls = extractSafeHttpUrls(
    'javascript:alert(1) file:///etc/passwd data:text/html,<script>alert(1)</script> https://safe.example.com/login" onclick="alert(1)'
  );
  assert.equal(unsafeUrls.length, 1);
  assert.equal(unsafeUrls[0].url, 'https://safe.example.com/login');

  const xssActionReply = `## 核心结论
请核对以下异常链接样本并验证全部危险协议已被拦截。

### 需要你操作
1. 拦截恶意脚本：[点击这里](javascript:alert(1)) 以及 javascript:alert(1)
2. 拦截本地文件：[读取密码](file:///etc/passwd) 以及 file:///etc/passwd
3. 拦截属性逃逸：https://192.168.31.100:5667/signin?x=1" onclick="alert(1)
4. 授权后把 code 发给我，我执行 \`fnos-cli login --code <code>\`。`;

  const xssHtml = renderStructuredDigestCardHtml(xssActionReply, {
    msgId: 'msg-" onclick="alert(1)',
    hasInteractiveGenUi: false,
  });
  assert.ok(!xssHtml.includes('href="javascript:'), 'javascript: href must never be rendered');
  assert.ok(!xssHtml.includes('href="file:'), 'file: href must never be rendered');
  assert.ok(!xssHtml.includes('onclick="alert(1)"'), 'unescaped onclick attribute breakout must never appear');
  assert.ok(
    xssHtml.includes('href="https://192.168.31.100:5667/signin?x=1"'),
    'safe prefix of http URL must be cleanly extracted without attribute breakout'
  );
  assert.ok(xssHtml.includes('data-digest-msg-id="msg-&quot; onclick=&quot;alert(1)"'));
});
