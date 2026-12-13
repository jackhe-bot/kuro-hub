import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { BUILTIN_DSH_ROLES } from '../server/adapters/dsh.mjs';
import { createApp } from '../server/index.mjs';
import { defaultCircuitBreaker } from '../server/lib/model-router.mjs';
import {
  ASSISTANT_ROOM_ID,
  buildArchivedHistoryRecallBlock,
  buildConciseMissionTitle,
  buildConciseStepTitle,
  buildSegmentSummary,
  cleanupAgentChatTimers,
  detectActionableAgentRelayPlan,
  detectActionableAgentRelayTarget,
  evaluateAutoDivider,
  extractWorkflowHandoffSummary,
  parseAndStripWorkflowDirectives,
  resolveRouting,
  shouldUseFastGatewayStreaming,
  syncLiveRoomTasks,
} from '../server/routes/agent-chat.mjs';

function sendHttp(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { Connection: 'close', ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
      if (!reqHeaders['Content-Type'] && typeof body === 'object' && !Buffer.isBuffer(body)) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-json
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function loginSession(port, username = 'admin', password = 'TestPassword123!') {
  const res = await sendHttp(port, {
    method: 'POST',
    path: '/api/auth/login',
    body: { username, password },
  });
  assert.equal(res.status, 200);
  const cookies = Array.isArray(res.headers['set-cookie'])
    ? res.headers['set-cookie']
    : [res.headers['set-cookie']].filter(Boolean);
  const sess = cookies.find((c) => c.startsWith('homenet_session='));
  assert.ok(sess, 'expected session cookie');
  return sess.split(';')[0];
}

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 30 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function writeSseReply(res, { id, model, content, promptTokens = 100, completionTokens = 30 }) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(
    `data: ${JSON.stringify({
      id,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    })}\n\n`
  );
  res.write(
    `data: ${JSON.stringify({
      id,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    })}\n\n`
  );
  res.write('data: [DONE]\n\n');
  res.end();
}

async function createIsolatedGatewayHub({ onChatCompletion }) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      body = {};
    }

    if (req.url === '/model/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { model_name: 'antigravity/gemini-4-neon', litellm_params: { model: 'antigravity/gemini-4-neon' } },
            { model_name: 'antigravity/gemini-4-hydrogen', litellm_params: { model: 'antigravity/gemini-4-hydrogen' } },
          ],
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      await onChatCompletion(body, res);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const gwUrl = await new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-chief-seq-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: gwUrl,
    MODEL_GATEWAY_API_KEY: 'test-gw-key-seq',
  });
  const { port } = await app.start();
  const cookie = await loginSession(port);
  await sendHttp(port, {
    method: 'GET',
    path: '/api/agent-chat/bootstrap',
    headers: { Cookie: cookie },
  });
  app.dsh.saveConfig({
    enabled: false,
    modelGatewayUrl: gwUrl,
    modelGatewayKey: 'test-gw-key-seq',
    defaultAcpModel: 'antigravity/gemini-4-neon',
    demoMode: false,
  });

  return {
    app,
    port,
    cookie,
    gwUrl,
    async close() {
      defaultCircuitBreaker.reset();
      await cleanupAgentChatTimers();
      await app.stop();
      await new Promise((r) => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('Unit: parseAndStripWorkflowDirectives & extractWorkflowHandoffSummary strip markers and cap summary <= 350 chars', () => {
  const rawHandoff = [
    '已完成反代配置诊断，发现 upstream 端口配置错误，需要申请变更放行。',
    '[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"修改生产反代配置需安全评审","resumeAfter":true}]]',
  ].join('\n');
  const parsedH = parseAndStripWorkflowDirectives(rawHandoff);
  assert.equal(parsedH.cleanedText.includes('HANDOFF_REQUEST'), false);
  assert.equal(parsedH.handoffRequest?.kind, 'permission_review');
  assert.equal(parsedH.handoffRequest?.targetRole, 'guardian');
  assert.equal(parsedH.handoffRequest?.resumeAfter, true);

  const rawApproval = [
    '风险可控，批准仅重载单个站点。',
    '[[APPROVAL_DECISION:{"decision":"approved","conditions":"仅 reload 不删规则"}]]',
  ].join('\n');
  const parsedA = parseAndStripWorkflowDirectives(rawApproval);
  assert.equal(parsedA.cleanedText.includes('APPROVAL_DECISION'), false);
  assert.equal(parsedA.approvalDecision?.decision, 'approved');
  assert.equal(parsedA.approvalDecision?.conditions, '仅 reload 不删规则');

  const bloated = '这是一段很长的排查报告内容。'.repeat(60);
  const compact = extractWorkflowHandoffSummary(bloated, 350);
  assert.ok(compact.length > 0 && compact.length <= 350, `expected <= 350 chars, got ${compact.length}`);

  // Concise mission & step title sanitizers
  const m1 = buildConciseMissionTitle('@chief 帮我看看真故障这个 headscale 反代 502 异常排查与修复', 26);
  assert.ok(m1.length > 0 && m1.length <= 26, `expected missionTitle <= 26 chars, got ${m1}`);
  assert.equal(m1.includes('@chief'), false);
  assert.equal(m1.startsWith('帮我'), false);
  assert.equal(m1.startsWith('真故障这个'), false);
  assert.equal(buildConciseMissionTitle('', 26), '协同任务');

  const s1 = buildConciseStepTitle({
    roleId: 'operator',
    roleTitle: '运维专员',
    rawTitle: '围绕「请帮我排查家里所有反代域名的 502 异常」聚焦运维专员范围核查与执行',
    rawGoal: '排查反代 upstream 与源站健康状态',
  });
  assert.equal(s1.includes('围绕「'), false);
  assert.ok(s1.length <= 20, `expected concise operator title <= 20 chars, got ${s1}`);

  const s2 = buildConciseStepTitle({
    roleId: 'operator',
    roleTitle: '运维专员',
    rawTitle: '继续执行：继续执行：重载宿主机反代配置',
    rawGoal: '重载 Nginx 配置',
  });
  assert.equal(s2, '重载宿主机反代配置');
  assert.equal(s2.includes('继续执行：'), false);

  const s3 = buildConciseStepTitle({
    roleId: 'developer',
    roleTitle: '开发员',
    rawTitle: '',
    rawGoal: '一段超长的原始用户需求段落不应该被原样照抄作为步骤标题'.repeat(2),
  });
  assert.equal(s3, '定位配置与代码修复');
});

test('E2E 1: Sequential step progression + compact handoff summary + Todos + P0-2 active worker guide (no orphan plan)', async () => {
  const stepCalls = [];
  let planCalls = 0;
  const step1Started = createDeferred();
  const releaseStep1 = createDeferred();
  const step2Started = createDeferred();
  const releaseStep2 = createDeferred();
  const bloatedTail = '冗余日志细节行。'.repeat(180); // > 1400 chars to verify <= 900 compact handoff

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-sem',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '先运维诊断再开发修复',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
          planCalls += 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-plan',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: '按顺序先由运维采集故障现场，再由开发定位修复。',
                      steps: [
                        {
                          title: '采集反代故障现场',
                          roles: ['operator'],
                          goal: '检查反代节点状态与错误码',
                          boundary: '仅做基础设施诊断',
                        },
                        {
                          title: '修复后端接口异常',
                          roles: ['developer'],
                          goal: '依据运维定位结果修复服务配置并验证',
                          boundary: '仅改服务代码与配置',
                        },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'aux', model, choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] }));
        return;
      }

      if (userText.includes('管家小黑协同验收与最终汇总')) {
        stepCalls.push({ stage: 'synthesis', userText });
        writeSseReply(res, {
          id: 'chatcmpl-synth',
          model,
          content: '### 管家验收汇总\n已完成反代诊断与后端修复闭环。',
        });
        return;
      }

      if (userText.includes('检查反代节点状态与错误码')) {
        stepCalls.push({ stage: 'step1_operator', userText });
        step1Started.resolve();
        await releaseStep1.promise;
        writeSseReply(res, {
          id: 'chatcmpl-op',
          model,
          content: `核心结论：upstream 端口 8081 连接被拒，需切换 8082。\n${bloatedTail}`,
        });
        return;
      }

      stepCalls.push({ stage: 'step2_developer', userText });
      step2Started.resolve();
      await releaseStep2.promise;
      writeSseReply(res, {
        id: 'chatcmpl-dev',
        model,
        content: '开发修复完成：已将 upstream 切换至 8082 并通过健康检查。',
      });
    },
  });

  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '顺序协同验证频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    // 1. Trigger multi-role collab -> ONLY Step 1 launches
    const res1 = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '排查反代 502 并修复后端服务端口配置' },
    });
    assert.equal(res1.status, 201);
    assert.equal(planCalls, 1);

    const planMsg = res1.json.agentMessages.find((m) => m.routeMode === 'steward_plan');
    const step1Workers = res1.json.agentMessages.filter((m) => m.meta?.collabStage === 'worker');
    assert.ok(planMsg);
    assert.equal(step1Workers.length, 1, 'must NOT launch all steps simultaneously');
    assert.equal(step1Workers[0].roleId, 'operator');

    await step1Started.promise;
    assert.equal(stepCalls.length, 1);

    // P0-2 check: send a follow-up while Step 1 worker is running -> must GUIDE active worker, NOT create an orphan steward_plan!
    const guideRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '顺便把超时参数也确认一下' },
    });
    assert.equal(guideRes.status, 201);
    assert.equal(guideRes.json.inFlightAction, 'guide');
    assert.equal(planCalls, 1, 'P0-2: guiding an active worker must NOT invoke Chief planner or create an orphan steward_plan');

    // Check right-hand todos: Step 1 in_progress, Step 2 todo, Chief todo
    const t1Res = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/todos`,
      headers: { Cookie: hub.cookie },
    });
    const t1 = t1Res.json.todos;
    assert.equal(t1.length, 3);
    assert.equal(t1[0].status, 'in_progress');
    assert.equal(t1[1].status, 'todo');
    assert.equal(t1[2].status, 'todo');
    const batchId1 = planMsg.meta?.collabBatchId;
    for (const todo of t1) {
      assert.equal(todo.meta?.source, 'workflow');
      assert.equal(todo.meta?.batchId, batchId1);
      assert.ok(todo.meta?.groupTitle && todo.meta.groupTitle.length <= 28, `expected concise groupTitle, got ${todo.meta?.groupTitle}`);
      assert.equal(String(todo.title || '').includes('围绕「'), false, `step title must not dump raw prompt: ${todo.title}`);
      assert.ok(['planned', 'synthesis'].includes(todo.meta?.stepKind));
    }
    assert.equal(t1[0].meta?.stepKind, 'planned');
    assert.equal(t1[1].meta?.stepKind, 'planned');
    assert.equal(t1[2].meta?.stepKind, 'synthesis');
    assert.equal(t1[2].title, '管家验收与结论汇总');

    // 2. Release Step 1 -> Step 2 launches with compact handoff summary (<= 900 chars)
    releaseStep1.resolve();
    await step2Started.promise;
    const step2Call = stepCalls.find((c) => c.stage === 'step2_developer');
    assert.ok(step2Call, 'Step 2 developer must start automatically after Step 1 completes');
    assert.ok(step2Call.userText.includes('前序步骤已验证交接摘要'));
    assert.ok(step2Call.userText.includes('upstream 端口 8081 连接被拒'));
    // Verify handoff summary stored on planMsg is strictly capped <= 900 chars
    const midMsgsRes = await sendHttp(hub.port, {
      method: 'GET',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
    });
    const midPlan = midMsgsRes.json.messages.find((m) => m.id === planMsg.id);
    const savedSummary = String(midPlan?.meta?.workflow?.steps?.[0]?.handoffSummary || '');
    assert.ok(savedSummary.length > 0 && savedSummary.length <= 900, `expected compact handoff summary <= 900 chars, got ${savedSummary.length}`);

    // 3. Release Step 2 -> Chief synthesis completes & all todos done
    releaseStep2.resolve();
    const doneList = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const synth = (r.json?.messages || []).find((m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed');
      return synth ? r.json.messages : null;
    });
    assert.ok(doneList, 'expected Chief synthesis to complete');
    assert.equal(doneList.filter((m) => m.routeMode === 'steward_plan').length, 1, 'must have exactly 1 steward_plan (zero orphans)');

    const tFinal = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      })
    ).json.todos;
    assert.ok(tFinal.every((t) => t.status === 'done'), 'all workflow todos must finish done');
  } finally {
    releaseStep1.resolve();
    releaseStep2.resolve();
    await hub.close();
  }
});

test('E2E 2: Autonomous permission review handoff (operator -> guardian approved -> auto-resume operator -> Chief synthesis without bothering user)', async () => {
  const sequence = [];
  let operatorInvocation = 0;
  const guardianReviewStarted = createDeferred();
  const releaseGuardianReview = createDeferred();

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'sem-handoff',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '运维变更与开发联调',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'plan-handoff',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: '先由运维变更反代配置，再由开发回归接口。',
                      steps: [
                        {
                          title: '重载宿主机反代配置',
                          roles: ['operator'],
                          goal: '更新并重载宿主机 Nginx 反代配置',
                          boundary: '仅负责 Nginx 配置与重载',
                        },
                        {
                          title: '回归验证接口连通性',
                          roles: ['developer'],
                          goal: '回归验证后端接口 200 状态',
                          boundary: '仅做接口回归验证',
                        },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'aux', model, choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] }));
        return;
      }

      if (userText.includes('管家小黑协同验收与最终汇总')) {
        sequence.push('chief_synthesis');
        writeSseReply(res, {
          id: 'synth-handoff',
          model,
          content: '### 管家最终验收\n安全评审已放行，运维已重载反代，开发已回归验证通过。',
        });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「安全守卫」')) {
        sequence.push('guardian_review');
        assert.ok(userText.includes('APPROVAL_DECISION'), 'guardian review step must receive APPROVAL_DECISION protocol');
        guardianReviewStarted.resolve();
        await releaseGuardianReview.promise;
        writeSseReply(res, {
          id: 'guardian-approve',
          model,
          content:
            '安全守卫评审：Nginx 单站点配置热重载风险可控，准予放行。\n[[APPROVAL_DECISION:{"decision":"approved","conditions":"仅执行 nginx -s reload，禁止修改全局 WAF"}]]',
        });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「运维专员」')) {
        operatorInvocation += 1;
        if (operatorInvocation === 1) {
          sequence.push('operator_initial');
          writeSseReply(res, {
            id: 'op-1',
            model,
            content:
              '已准备好 Nginx 反代变更配置，涉及网关变更需先由安全卫士做权限与风险评审。\n[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"反代配置热重载权限与安全评估","resumeAfter":true}]]',
          });
          return;
        }
        sequence.push('operator_resumed');
        assert.ok(
          userText.includes('仅执行 nginx -s reload'),
          'resumed operator step must receive guardian approval conditions in handoff summary'
        );
        writeSseReply(res, {
          id: 'op-2',
          model,
          content: '已按安全卫士放行条件执行 nginx -s reload，反代生效正常。',
        });
        return;
      }

      sequence.push('developer_verify');
      writeSseReply(res, {
        id: 'dev-1',
        model,
        content: '接口回归验证全部返回 HTTP 200。',
      });
    },
  });

  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '自治权限交接测试频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '更新宿主机 Nginx 反代配置并完成接口回归验证' },
    });
    assert.equal(sendRes.status, 201);

    // Mid-flight coherence check: while guardian handoff_review is running, parent operator todo stays in_progress (NOT done!)
    await guardianReviewStarted.promise;
    const midReviewTodos = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      })
    ).json.todos;
    const midOpTodo = midReviewTodos.find((t) => t.assigneeRoleId === 'operator');
    const midGuardTodo = midReviewTodos.find((t) => t.assigneeRoleId === 'guardian');
    assert.equal(midOpTodo?.status, 'in_progress', 'parent operator todo must stay in_progress while handoff_review runs');
    assert.equal(midGuardTodo?.status, 'in_progress', 'guardian handoff_review todo must be in_progress');
    assert.equal(midGuardTodo?.meta?.stepKind, 'handoff_review');
    assert.equal(midGuardTodo?.meta?.parentTodoId, midOpTodo?.id);
    assert.equal(
      midReviewTodos.some((t) => String(t.title || '').includes('继续执行：')),
      false,
      'must never create `继续执行：` todo during handoff'
    );
    releaseGuardianReview.resolve();

    const finalMsgs = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const list = r.json?.messages || [];
      const synth = list.find((m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed');
      return synth ? list : null;
    });
    assert.ok(finalMsgs, 'workflow should complete end-to-end autonomously without bothering user');

    assert.deepEqual(sequence, [
      'operator_initial',
      'guardian_review',
      'operator_resumed',
      'developer_verify',
      'chief_synthesis',
    ]);

    // Verify zero raw directive markers leaked into visible message content
    for (const m of finalMsgs) {
      assert.equal(String(m.content || '').includes('[[HANDOFF_REQUEST:'), false, 'HANDOFF_REQUEST marker must be stripped');
      assert.equal(String(m.content || '').includes('[[APPROVAL_DECISION:'), false, 'APPROVAL_DECISION marker must be stripped');
    }

    // Verify zero user-interruption approval requests were posted
    assert.equal(
      finalMsgs.filter((m) => m.routeMode === 'steward_approval_request').length,
      0,
      'approved review must NOT interrupt user'
    );

    const todos = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      })
    ).json.todos;
    // 2 initial steps + 1 nested guardian handoff_review + 1 Chief synthesis = 4 todos (ZERO `继续执行：` flat cards!)
    assert.equal(todos.length, 4, `expected 4 todos (no flat resume card), got ${todos.length}: ${JSON.stringify(todos.map((t) => t.title))}`);
    assert.ok(todos.every((t) => t.status === 'done'), 'all 4 todos must be done');
    assert.equal(
      todos.some((t) => String(t.title || '').includes('继续执行：')),
      false,
      'must NEVER create a `继续执行：` flat todo card'
    );
    const opTodo = todos.find((t) => t.assigneeRoleId === 'operator');
    const reviewTodo = todos.find((t) => t.assigneeRoleId === 'guardian');
    const devTodo = todos.find((t) => t.assigneeRoleId === 'developer');
    const chiefTodo = todos.find((t) => t.assigneeRoleId === 'chief');
    assert.ok(opTodo && reviewTodo && devTodo && chiefTodo, 'expected operator, guardian, developer, chief todos');
    assert.equal(opTodo.title, '重载宿主机反代配置');
    assert.equal(opTodo.meta?.stepKind, 'planned');
    assert.equal(opTodo.meta?.resumedCount, 1, 'operator todo must record resumedCount=1 after auto-resume');
    assert.equal(reviewTodo.meta?.stepKind, 'handoff_review');
    assert.equal(reviewTodo.meta?.parentTodoId, opTodo.id, 'guardian review must nest under operator todo');
    assert.equal(reviewTodo.meta?.handoffKind, 'permission_review');
    assert.equal(reviewTodo.meta?.decision, 'approved', 'guardian review must record decision=approved');
    assert.ok(String(reviewTodo.meta?.detail || '').includes('nginx -s reload'));
    assert.ok(reviewTodo.title.length <= 24, `expected concise handoff title <= 24 chars, got ${reviewTodo.title}`);
    assert.equal(chiefTodo.meta?.stepKind, 'synthesis');
    assert.equal(chiefTodo.title, '管家验收与结论汇总');
    for (const t of todos) {
      assert.equal(t.meta?.source, 'workflow');
      assert.ok(t.meta?.batchId);
      assert.ok(t.meta?.groupTitle && t.meta.groupTitle.length <= 28);
      assert.equal(String(t.title || '').includes('围绕「'), false);
    }

    // Verify manual todo creation stores standardized manual meta
    const manualRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/todos`,
      headers: { Cookie: hub.cookie },
      body: { title: '人工复核告警订阅', status: 'todo' },
    });
    assert.equal(manualRes.status, 201);
    assert.equal(manualRes.json.todo?.meta?.source, 'manual');
    assert.equal(manualRes.json.todo?.meta?.stepKind, 'manual');
  } finally {
    releaseGuardianReview.resolve();
    await hub.close();
  }
});

test('E2E 3: Redline pause (guardian emits require_user_confirmation -> pauses as awaiting_user_approval & asks user)', async () => {
  const sequence = [];

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'sem-redline',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '高危数据库清理协同',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'plan-redline',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: '先由运维核查清理方案，再由开发验证数据。',
                      steps: [
                        {
                          title: '清理生产数据库旧表',
                          roles: ['operator'],
                          goal: '执行生产库旧表清理操作',
                          boundary: '仅负责数据库清理',
                        },
                        {
                          title: '校验业务表完整性',
                          roles: ['developer'],
                          goal: '核验清理后业务查询正常',
                          boundary: '仅做数据校验',
                        },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'aux', model, choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] }));
        return;
      }

      if (userText.includes('管家小黑协同验收与最终汇总')) {
        sequence.push('chief_synthesis');
        writeSseReply(res, { id: 's-red', model, content: '不应该触发汇总' });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「安全守卫」')) {
        sequence.push('guardian_redline');
        writeSseReply(res, {
          id: 'g-red',
          model,
          content:
            '检测到 DROP TABLE 涉及不可逆生产数据销毁，必须经由人工明确确认。\n[[APPROVAL_DECISION:{"decision":"require_user_confirmation","risk":"即将执行不可逆 DROP TABLE 删库操作，存在数据永久丢失风险"}]]',
        });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「运维专员」')) {
        sequence.push('operator_handoff');
        writeSseReply(res, {
          id: 'o-red',
          model,
          content:
            '该操作涉及生产表删除，提交安全卫士评审。\n[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"生产数据库 DROP TABLE 风险评审","resumeAfter":true}]]',
        });
        return;
      }

      sequence.push('developer_should_not_run');
      writeSseReply(res, { id: 'd-red', model, content: '不应该执行' });
    },
  });

  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '高危红线暂停测试频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '清理生产数据库过期大表并验证业务查询' },
    });
    assert.equal(sendRes.status, 201);
    const planMsg = sendRes.json.agentMessages.find((m) => m.routeMode === 'steward_plan');
    assert.ok(planMsg);

    const pausedMsgs = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const list = r.json?.messages || [];
      const reqMsg = list.find((m) => m.routeMode === 'steward_approval_request');
      return reqMsg ? list : null;
    });
    assert.ok(pausedMsgs, 'expected Chief to post steward_approval_request on redline');

    // Wait briefly to confirm no further steps or synthesis fire
    await new Promise((r) => setTimeout(r, 150));

    assert.deepEqual(sequence, ['operator_handoff', 'guardian_redline']);
    const updatedPlan = pausedMsgs.find((m) => m.id === planMsg.id);
    assert.equal(updatedPlan?.meta?.workflow?.status, 'awaiting_user_approval');
    assert.equal(
      pausedMsgs.filter((m) => m.meta?.collabStage === 'synthesis').length,
      0,
      'must NOT trigger Chief synthesis when paused for user approval'
    );
    const approvalReq = pausedMsgs.find((m) => m.routeMode === 'steward_approval_request');
    assert.ok(String(approvalReq?.content || '').includes('DROP TABLE'));

    const todos = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      })
    ).json.todos;
    assert.equal(
      todos.some((t) => String(t.title || '').includes('继续执行：')),
      false,
      'redline pause must NOT create a `继续执行：` flat todo card'
    );
    const redlineOpTodo = todos.find((t) => t.assigneeRoleId === 'operator');
    const redlineReviewTodo = todos.find((t) => t.assigneeRoleId === 'guardian');
    assert.ok(redlineOpTodo && redlineReviewTodo, 'expected operator parent todo and guardian review todo');
    assert.equal(redlineReviewTodo.meta?.stepKind, 'handoff_review');
    assert.equal(redlineReviewTodo.meta?.parentTodoId, redlineOpTodo.id);
    assert.equal(redlineReviewTodo.meta?.decision, 'require_user_confirmation');
    assert.equal(redlineReviewTodo.status, 'blocked', 'review todo must be blocked on require_user_confirmation');
    assert.equal(redlineOpTodo.status, 'blocked', 'parent operator todo must be blocked on require_user_confirmation');
  } finally {
    await hub.close();
  }
});

test('E2E 4: /stop cancellation mid-workflow prevents ghost Chief synthesis AND prevents in-flight DSH poll from resurrecting cancelled message', async () => {
  const step1Started = createDeferred();
  const releaseStep1 = createDeferred();
  const gwCalls = [];

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'sem-stop',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.95,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '多步排查',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'plan-stop',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: '两步排查',
                      steps: [
                        { title: '运维诊断', roles: ['operator'], goal: '诊断节点', boundary: '仅诊断' },
                        { title: '开发修复', roles: ['developer'], goal: '修复代码', boundary: '仅修复' },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'aux', model, choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] }));
        return;
      }

      gwCalls.push({ sysText, userText });
      if (sysText.startsWith('你是 Kuro Hub 中的「运维专员」')) {
        step1Started.resolve();
        await releaseStep1.promise;
        writeSseReply(res, { id: 'op-late', model, content: '迟到的运维结果，不应复活！' });
        return;
      }
      writeSseReply(res, { id: 'other-late', model, content: '不应触发的步骤或汇总！' });
    },
  });

  try {
    // Part A: Gateway sequential workflow /stop
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '停止防复活测试频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '诊断节点并修复代码' },
    });
    assert.equal(sendRes.status, 201);
    const planMsg = sendRes.json.agentMessages.find((m) => m.routeMode === 'steward_plan');
    const opWorker = sendRes.json.agentMessages.find((m) => m.meta?.collabStage === 'worker');
    assert.ok(planMsg && opWorker);

    await step1Started.promise;

    // Issue /stop while Step 1 is in-flight
    const stopRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/stop`,
      headers: { Cookie: hub.cookie },
    });
    assert.equal(stopRes.status, 200);
    assert.ok(stopRes.json.cancelledIds.includes(opWorker.id));

    // Release delayed gateway response and wait to ensure zero resurrection, zero Step 2, zero ghost synthesis
    releaseStep1.resolve();
    await new Promise((r) => setTimeout(r, 200));

    const msgsAfterStop = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages;

    const opAfter = msgsAfterStop.find((m) => m.id === opWorker.id);
    const planAfter = msgsAfterStop.find((m) => m.id === planMsg.id);
    assert.equal(opAfter?.status, 'cancelled', 'stopped worker must remain cancelled');
    assert.equal(planAfter?.meta?.workflow?.status, 'cancelled', 'workflow must be marked cancelled');
    assert.equal(
      msgsAfterStop.filter((m) => m.meta?.collabStage === 'synthesis').length,
      0,
      'must NOT spawn ghost Chief synthesis after /stop'
    );
    assert.equal(
      msgsAfterStop.filter((m) => m.meta?.collabStage === 'worker').length,
      1,
      'must NOT advance to Step 2 after /stop'
    );

    // Part B: In-flight DSH poll (syncLiveRoomTasks) racing with /stop must NEVER resurrect a cancelled message!
    const dshMsgId = 'msg-dsh-stop-race-1';
    const ts = new Date().toISOString();
    hub.app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'operator', '运维专员', 'operator', 1, '正在思考中…', 'running', '', 'null', 'steward', 'test', 'dsh-race-tid-1', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        dshMsgId,
        channelId,
        JSON.stringify({ executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' }),
        ts,
        ts
      );

    const pollEntered = createDeferred();
    const releasePoll = createDeferred();
    const racingDsh = {
      isLiveReady: () => true,
      cancelTask: async () => ({ status: 'cancelled' }),
      getTask: async (tid) => {
        pollEntered.resolve();
        await releasePoll.promise;
        return {
          id: tid,
          status: 'completed',
          result: { output: '远端迟到完成结果：绝不能覆盖已 /stop 取消的消息！' },
        };
      },
      getTaskEvents: async () => [],
      getTaskUsage: async () => null,
      getTaskArtifacts: async () => null,
    };

    const snapshotBeforeStop = [
      {
        id: dshMsgId,
        roomId: channelId,
        senderType: 'agent',
        roleId: 'operator',
        senderName: '运维专员',
        status: 'running',
        content: '正在思考中…',
        dshTaskId: 'dsh-race-tid-1',
        dshTeam: false,
        traces: [],
        approval: null,
        reviewCard: null,
        usage: null,
        meta: { executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' },
      },
    ];

    const syncPromise = syncLiveRoomTasks(hub.app.db, racingDsh, channelId, snapshotBeforeStop, { force: true });
    await pollEntered.promise;

    // While getTask() is in-flight, user hits /stop!
    const stopDshRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/stop`,
      headers: { Cookie: hub.cookie },
    });
    assert.equal(stopDshRes.status, 200);
    assert.ok(stopDshRes.json.cancelledIds.includes(dshMsgId));

    // Now release the in-flight getTask() returning 'completed'
    releasePoll.resolve();
    await syncPromise;

    const rowAfterRace = hub.app.db.db
      .prepare('SELECT status, content FROM agent_chat_messages WHERE id = ?')
      .get(dshMsgId);
    assert.equal(rowAfterRace?.status, 'cancelled', 'P0-1: in-flight DSH poll MUST NOT resurrect cancelled message');
    assert.equal(
      String(rowAfterRace?.content || '').includes('远端迟到完成结果'),
      false,
      'P0-1: cancelled message content must not be overwritten by late DSH poll'
    );
  } finally {
    releaseStep1.resolve();
    await hub.close();
  }
});

test('E2E 5: Audit P0-3 (assistant_spawn team_mode=0), P1-7 (no duplicated user message in DSH prompt), P1-5 (quota_limited CB) & P1-11 (no ghost updated_at bump)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-audit-checks-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    await sendHttp(port, {
      method: 'GET',
      path: '/api/agent-chat/bootstrap',
      headers: { Cookie: cookie },
    });

    const createdSpecs = [];
    let seq = 0;
    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => false;
    app.dsh.fetchModels = async () => [
      {
        id: 'antigravity/gemini-4-neon',
        available: true,
        isAcp: true,
        isDshSchedulable: true,
        efforts: [],
      },
    ];
    app.dsh.createTask = async (spec) => {
      seq += 1;
      const id = `dsh-audit-task-${seq}`;
      createdSpecs.push({ id, spec });
      return { id, status: 'queued' };
    };
    app.dsh.getTask = async (tid) => ({ id: tid, status: 'running' });
    app.dsh.getTaskEvents = async () => [];
    app.dsh.getTaskUsage = async () => null;
    app.dsh.getTaskArtifacts = async () => null;

    // 1. P0-3: assistant_spawn channel MUST have team_mode === 0
    const uniquePrompt = 'UNIQUE_USER_QUERY_TOKEN_987654 请排查线上反代与安全策略';
    const spawnRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${ASSISTANT_ROOM_ID}/messages`,
      headers: { Cookie: cookie },
      body: {
        content: uniquePrompt,
        forceSpawnChannel: true,
        explicitRoleIds: ['operator', 'guardian'],
      },
    });
    assert.equal(spawnRes.status, 201);
    const spawnedChannel = spawnRes.json?.spawnedChannel;
    assert.ok(spawnedChannel?.id, 'expected spawned channel');
    assert.equal(spawnedChannel.teamMode, false, 'P0-3: assistant_spawn channel must have teamMode=false');
    const rawRoomRow = app.db.db
      .prepare('SELECT team_mode FROM agent_chat_rooms WHERE id = ?')
      .get(spawnedChannel.id);
    assert.equal(Number(rawRoomRow?.team_mode), 0, 'P0-3: assistant_spawn SQLite team_mode column must be 0');

    // P1-4: assistant_spawn seeded todos must be relinked to dispatched specialist agentMsgIds (zero stuck chUserMsgId or duplicate single_task todos)
    const spawnedMsgs = (
      await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${spawnedChannel.id}/messages`,
        headers: { Cookie: cookie },
      })
    ).json.messages;
    const chUserMsg = spawnedMsgs.find((m) => m.senderType === 'user');
    const chSpecialists = spawnedMsgs.filter((m) => m.senderType === 'agent');
    const spawnedTodos = (
      await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${spawnedChannel.id}/todos`,
        headers: { Cookie: cookie },
      })
    ).json.todos;
    assert.equal(spawnedTodos.length, 2, 'P1-4: must have exactly 2 seeded todos (no duplicate single_task todos)');
    for (const spTodo of spawnedTodos) {
      assert.notEqual(spTodo.messageId, chUserMsg?.id, 'P1-4: seeded todo must be relinked off chUserMsgId');
      const matchedAgent = chSpecialists.find((m) => m.id === spTodo.messageId && m.roleId === spTodo.assigneeRoleId);
      assert.ok(matchedAgent, 'P1-4: seeded todo must link to matching specialist agentMsgId');
    }

    // 2. P1-7: DSH prompt MUST NOT duplicate the current user message
    assert.ok(createdSpecs.length >= 1, 'expected at least 1 DSH createTask call');
    for (const item of createdSpecs) {
      const promptText = String(item.spec?.prompt || '');
      const occurrences = promptText.split('UNIQUE_USER_QUERY_TOKEN_987654').length - 1;
      assert.equal(
        occurrences,
        1,
        `P1-7: current user message must appear ONCE in DSH prompt (not duplicated in history + user block), got ${occurrences}`
      );
    }

    // 3. P1-5: quota_limited replaces placeholder "正在思考中…" and trips circuit breaker
    defaultCircuitBreaker.reset();
    const qlMsgId = 'msg-dsh-ql-1';
    const qlTs = '2026-12-07T01:00:00.000Z';
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'operator', '运维专员', 'operator', 1, '正在思考中…', 'running', '', 'null', 'steward', 'test', 'dsh-ql-tid-1', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        qlMsgId,
        spawnedChannel.id,
        JSON.stringify({ executionMode: 'dsh_acp', acpModel: 'antigravity/gemini-4-neon', modelUsed: 'antigravity/gemini-4-neon' }),
        qlTs,
        qlTs
      );
    const qlDsh = {
      isLiveReady: () => true,
      getTask: async (tid) => ({ id: tid, status: 'quota_limited', error: 'rate limit exceeded' }),
      getTaskEvents: async () => [],
      getTaskUsage: async () => null,
      getTaskArtifacts: async () => null,
    };
    await syncLiveRoomTasks(
      app.db,
      qlDsh,
      spawnedChannel.id,
      [
        {
          id: qlMsgId,
          roomId: spawnedChannel.id,
          senderType: 'agent',
          roleId: 'operator',
          senderName: '运维专员',
          status: 'running',
          content: '正在思考中…',
          dshTaskId: 'dsh-ql-tid-1',
          dshTeam: false,
          traces: [],
          approval: null,
          reviewCard: null,
          usage: null,
          meta: { executionMode: 'dsh_acp', acpModel: 'antigravity/gemini-4-neon', modelUsed: 'antigravity/gemini-4-neon' },
        },
      ],
      { force: true }
    );
    const qlRow = app.db.db.prepare('SELECT status, content FROM agent_chat_messages WHERE id = ?').get(qlMsgId);
    assert.equal(qlRow?.status, 'quota_limited');
    assert.notEqual(qlRow?.content, '正在思考中…', 'P1-5: quota_limited must replace placeholder content');
    assert.ok(String(qlRow?.content || '').includes('rate limit exceeded'));
    const cbState = defaultCircuitBreaker.isCoolingDown('antigravity/gemini-4-neon');
    assert.equal(cbState.cooling, true, 'P1-5: quota_limited must trigger circuit breaker cooldown');
    assert.ok(cbState.failCount >= 1, 'P1-5: quota_limited must increment circuit breaker failCount');

    // 4. P1-11: Silent post-completion usage writeback must NOT bump updated_at
    const doneMsgId = 'msg-dsh-posthook-1';
    const doneTs = '2026-12-07T01:05:00.000Z';
    app.db.db
      .prepare(`
        INSERT INTO agent_chat_messages (
          id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
          content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
          dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
          usage_json, meta_json, created_at, updated_at
        ) VALUES (?, ?, 'agent', 'operator', '运维专员', 'operator', 1, '正在思考中…', 'running', '', 'null', 'steward', 'test', 'dsh-done-tid-1', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
      `)
      .run(
        doneMsgId,
        spawnedChannel.id,
        JSON.stringify({ executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' }),
        doneTs,
        doneTs
      );
    let capturedUpdatedAtBeforeUsage = '';
    const postHookDsh = {
      isLiveReady: () => true,
      getTask: async (tid) => ({ id: tid, status: 'completed', result: { output: '最终完成内容' } }),
      getTaskEvents: async () => [],
      getTaskUsage: async () => {
        capturedUpdatedAtBeforeUsage = app.db.db
          .prepare('SELECT updated_at FROM agent_chat_messages WHERE id = ?')
          .get(doneMsgId)?.updated_at;
        await new Promise((r) => setTimeout(r, 30));
        return { inputTokens: 120, outputTokens: 45, totalTokens: 165 };
      },
      getTaskArtifacts: async () => null,
    };
    await syncLiveRoomTasks(
      app.db,
      postHookDsh,
      spawnedChannel.id,
      [
        {
          id: doneMsgId,
          roomId: spawnedChannel.id,
          senderType: 'agent',
          roleId: 'operator',
          senderName: '运维专员',
          status: 'running',
          content: '正在思考中…',
          dshTaskId: 'dsh-done-tid-1',
          dshTeam: false,
          traces: [],
          approval: null,
          reviewCard: null,
          usage: null,
          meta: { executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' },
        },
      ],
      { force: true, awaitPostHooks: true }
    );
    const doneRowAfterPostHook = app.db.db
      .prepare('SELECT updated_at, usage_json FROM agent_chat_messages WHERE id = ?')
      .get(doneMsgId);
    assert.ok(capturedUpdatedAtBeforeUsage, 'expected completion updated_at before usage post-hook');
    assert.equal(
      doneRowAfterPostHook?.updated_at,
      capturedUpdatedAtBeforeUsage,
      'P1-11: post-completion usage writeback must NOT bump updated_at'
    );
    assert.ok(String(doneRowAfterPostHook?.usage_json || '').includes('165'));
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E2E 6 (P0-1): Redline pause -> natural chat "同意" resumes workflow to completion AND REST /workflow/decide handles approve, reject, and 409', async () => {
  // Helper to run a full redline-pause scenario and return hub + room + planMsg + sequence
  async function setupRedlinePausedHub() {
    const sequence = [];
    let operatorCount = 0;
    const resumedPrompts = [];

    const hub = await createIsolatedGatewayHub({
      onChatCompletion: async (body, res) => {
        const model = body?.model || 'antigravity/gemini-4-neon';
        const messages = Array.isArray(body?.messages) ? body.messages : [];
        const sysText = String(messages[0]?.content || '');
        const userText = messages
          .filter((m) => m.role === 'user')
          .map((m) => String(m.content || ''))
          .join('\n');

        if (!body?.stream) {
          if (sysText.includes('统一语义调度器')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                id: 'sem-p01',
                model,
                choices: [
                  {
                    index: 0,
                    message: {
                      role: 'assistant',
                      content: JSON.stringify({
                        executionTarget: 'direct_chat',
                        confidence: 0.96,
                        taskKind: 'debug_ops',
                        dispatchMode: 'collab_channel',
                        primaryRoleId: 'operator',
                        supportRoleIds: ['developer'],
                        needsPostReview: false,
                        modelTier: 'L3',
                        minTier: 'L3',
                        intent: 'debug_ops',
                        reason: '高危数据库清理协同',
                      }),
                    },
                    finish_reason: 'stop',
                  },
                ],
              })
            );
            return;
          }
          if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                id: 'plan-p01',
                model,
                choices: [
                  {
                    index: 0,
                    message: {
                      role: 'assistant',
                      content: JSON.stringify({
                        summary: '先由运维清理旧表，再由开发校验完整性。',
                        steps: [
                          {
                            title: '清理生产数据库旧表',
                            roles: ['operator'],
                            goal: '执行生产库旧表清理操作',
                            boundary: '仅负责数据库清理',
                          },
                          {
                            title: '校验业务表完整性',
                            roles: ['developer'],
                            goal: '核验清理后业务查询正常',
                            boundary: '仅做数据校验',
                          },
                        ],
                      }),
                    },
                    finish_reason: 'stop',
                  },
                ],
              })
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'aux', model, choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] }));
          return;
        }

        if (userText.includes('管家小黑协同验收与最终汇总')) {
          sequence.push('chief_synthesis');
          writeSseReply(res, { id: 'synth-p01', model, content: '### 管家验收\n用户放行后已完成清理与校验闭环。' });
          return;
        }

        if (sysText.startsWith('你是 Kuro Hub 中的「安全守卫」')) {
          sequence.push('guardian_redline');
          writeSseReply(res, {
            id: 'g-p01',
            model,
            content:
              '检测到不可逆 DROP TABLE 删库操作，需用户最终确认。\n[[APPROVAL_DECISION:{"decision":"require_user_confirmation","risk":"不可逆 DROP TABLE 删库风险"}]]',
          });
          return;
        }

        if (sysText.startsWith('你是 Kuro Hub 中的「运维专员」')) {
          operatorCount += 1;
          if (operatorCount === 1) {
            sequence.push('operator_handoff');
            writeSseReply(res, {
              id: 'o-p01-1',
              model,
              content:
                '涉及删表先交安全守卫评审。\n[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"生产库删表红线评审","resumeAfter":true}]]',
            });
            return;
          }
          sequence.push('operator_resumed');
          resumedPrompts.push(userText);
          writeSseReply(res, { id: 'o-p01-2', model, content: '已按用户确认执行删表并核查磁盘回收。' });
          return;
        }

        sequence.push('developer_verify');
        writeSseReply(res, { id: 'd-p01', model, content: '业务表完整性查询全部正常。' });
      },
    });

    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '红线恢复验证频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '清理生产数据库过期大表并验证业务查询' },
    });
    assert.equal(sendRes.status, 201);
    const planMsg = sendRes.json.agentMessages.find((m) => m.routeMode === 'steward_plan');
    assert.ok(planMsg);

    const pausedMsgs = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const list = r.json?.messages || [];
      return list.find((m) => m.routeMode === 'steward_approval_request') ? list : null;
    });
    assert.ok(pausedMsgs, 'expected workflow to pause with steward_approval_request');

    return { hub, channelId, planMsg, pausedMsgs, sequence, resumedPrompts };
  }

  // Case A: Natural chat reply "同意，已确认备份" resumes workflow to full completion
  const caseA = await setupRedlinePausedHub();
  try {
    // Verify evaluateAutoDivider never splits during awaiting_user_approval even after 60m idle
    const divCheck = evaluateAutoDivider({
      messages: caseA.pausedMsgs,
      newContent: '同意，已确认备份',
      nowMs: Date.now() + 60 * 60 * 1000,
      idleSplitMinutes: 30,
      roomKind: 'channel',
    });
    assert.equal(divCheck.shouldSplit, false);
    assert.equal(divCheck.reason, 'active_workflow');

    const approveReply = await sendHttp(caseA.hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${caseA.channelId}/messages`,
      headers: { Cookie: caseA.hub.cookie },
      body: { content: '同意，已确认备份' },
    });
    assert.equal(approveReply.status, 201);
    assert.equal(approveReply.json?.workflowDecision?.decision, 'approve');
    assert.equal(approveReply.json?.dividerMessage, null);

    const doneMsgs = await waitFor(async () => {
      const r = await sendHttp(caseA.hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${caseA.channelId}/messages`,
        headers: { Cookie: caseA.hub.cookie },
      });
      const list = r.json?.messages || [];
      return list.find((m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed') ? list : null;
    });
    assert.ok(doneMsgs, 'expected workflow to resume and complete synthesis after natural "同意"');
    assert.deepEqual(caseA.sequence, [
      'operator_handoff',
      'guardian_redline',
      'operator_resumed',
      'developer_verify',
      'chief_synthesis',
    ]);
    assert.ok(
      caseA.resumedPrompts.some((p) => p.includes('用户已确认放行')),
      'resumed step prompt must include user confirmation in handoff summary'
    );
    const approvalCardA = doneMsgs.find((m) => m.routeMode === 'steward_approval_request');
    assert.equal(approvalCardA?.meta?.pendingApproval?.resolved, 'approved');
    const todosA = (
      await sendHttp(caseA.hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${caseA.channelId}/todos`,
        headers: { Cookie: caseA.hub.cookie },
      })
    ).json.todos;
    assert.ok(todosA.every((t) => t.status === 'done'), `all todos must be done after approval resume, got ${JSON.stringify(todosA.map((t) => [t.title, t.status]))}`);
  } finally {
    await caseA.hub.close();
  }

  // Case B: REST POST /workflow/decide with decision='approve' resumes cleanly
  const caseB = await setupRedlinePausedHub();
  try {
    const decideApprove = await sendHttp(caseB.hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${caseB.channelId}/workflow/decide`,
      headers: { Cookie: caseB.hub.cookie },
      body: { decision: 'approve', note: '按钮确认放行' },
    });
    assert.equal(decideApprove.status, 200);
    assert.equal(decideApprove.json?.ok, true);
    assert.equal(decideApprove.json?.decision, 'approve');
    assert.equal(decideApprove.json?.workflowStatus, 'running');
    assert.ok(decideApprove.json?.batchId);

    const doneMsgsB = await waitFor(async () => {
      const r = await sendHttp(caseB.hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${caseB.channelId}/messages`,
        headers: { Cookie: caseB.hub.cookie },
      });
      const list = r.json?.messages || [];
      return list.find((m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed') ? list : null;
    });
    assert.ok(doneMsgsB, 'expected REST approve to complete workflow');
    assert.deepEqual(caseB.sequence, [
      'operator_handoff',
      'guardian_redline',
      'operator_resumed',
      'developer_verify',
      'chief_synthesis',
    ]);
  } finally {
    await caseB.hub.close();
  }

  // Case C: REST POST /workflow/decide with decision='reject' cancels workflow, posts Chief confirmation, and subsequent decide returns 409
  const caseC = await setupRedlinePausedHub();
  try {
    const decideReject = await sendHttp(caseC.hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${caseC.channelId}/workflow/decide`,
      headers: { Cookie: caseC.hub.cookie },
      body: { decision: 'reject', note: '先保留生产表' },
    });
    assert.equal(decideReject.status, 200);
    assert.equal(decideReject.json?.ok, true);
    assert.equal(decideReject.json?.decision, 'reject');
    assert.equal(decideReject.json?.workflowStatus, 'cancelled');

    await new Promise((r) => setTimeout(r, 120));
    assert.deepEqual(caseC.sequence, ['operator_handoff', 'guardian_redline'], 'rejected workflow must NOT execute remaining steps');

    const msgsC = (
      await sendHttp(caseC.hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${caseC.channelId}/messages`,
        headers: { Cookie: caseC.hub.cookie },
      })
    ).json.messages;
    const planC = msgsC.find((m) => m.id === caseC.planMsg.id);
    assert.equal(planC?.meta?.workflow?.status, 'cancelled');
    const approvalCardC = msgsC.find((m) => m.routeMode === 'steward_approval_request');
    assert.equal(approvalCardC?.meta?.pendingApproval?.resolved, 'rejected');
    const cancelSynth = msgsC.find((m) => m.routeMode === 'steward_synthesis' && m.status === 'completed');
    assert.ok(cancelSynth, 'reject must post concise Chief steward_synthesis confirmation');
    assert.ok(String(cancelSynth.content || '').includes('取消'));

    const todosC = (
      await sendHttp(caseC.hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${caseC.channelId}/todos`,
        headers: { Cookie: caseC.hub.cookie },
      })
    ).json.todos;
    assert.ok(todosC.every((t) => t.status === 'blocked'), 'all unfinished todos must be marked blocked on reject');

    // Calling decide again when no awaiting workflow exists returns 409
    const secondDecide = await sendHttp(caseC.hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${caseC.channelId}/workflow/decide`,
      headers: { Cookie: caseC.hub.cookie },
      body: { decision: 'approve' },
    });
    assert.equal(secondDecide.status, 409);
    assert.equal(secondDecide.json?.error, '当前没有等待确认的红线任务');
  } finally {
    await caseC.hub.close();
  }
});

test('E2E 7 (P0-2): APPROVAL_DECISION rejected blocks guardian, parent & resume step, NEVER executes rejected action, and triggers Chief synthesis', async () => {
  const sequence = [];
  let operatorCalls = 0;

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'sem-rej',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '防火墙放行与验证',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'plan-rej',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: '先由运维放行端口，再由开发验证连接。',
                      steps: [
                        { title: '放行生产防火墙端口', roles: ['operator'], goal: '放行 0.0.0.0/0 端口', boundary: '仅防火墙变更' },
                        { title: '验证外部连通性', roles: ['developer'], goal: '验证端口可达', boundary: '仅验证连通性' },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'aux', model, choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }] }));
        return;
      }

      if (userText.includes('管家小黑协同验收与最终汇总')) {
        sequence.push('chief_synthesis');
        assert.ok(userText.includes('驳回'), 'Chief synthesis must receive rejection context');
        writeSseReply(res, {
          id: 'synth-rej',
          model,
          content: '### 管家汇总\n安全守卫已驳回 0.0.0.0/0 放行，未执行变更，建议改为仅放行 Headscale 内网网段。',
        });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「安全守卫」')) {
        sequence.push('guardian_rejected');
        writeSseReply(res, {
          id: 'g-rej',
          model,
          content:
            '严重违反最小权限原则，明确驳回公网全开放。\n[[APPROVAL_DECISION:{"decision":"rejected","risk":"禁止向 0.0.0.0/0 开放数据库端口"}]]',
        });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「运维专员」')) {
        operatorCalls += 1;
        sequence.push(`operator_${operatorCalls}`);
        writeSseReply(res, {
          id: `o-rej-${operatorCalls}`,
          model,
          content:
            '涉及公网端口放行，提交安全守卫审批。\n[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"公网放行安全评审","resumeAfter":true}]]',
        });
        return;
      }

      sequence.push('developer_should_not_run');
      writeSseReply(res, { id: 'd-rej', model, content: '不应执行' });
    },
  });

  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '审批驳回阻断验证频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '把生产数据库端口对 0.0.0.0/0 开放并验证连通性' },
    });
    assert.equal(sendRes.status, 201);
    const planMsg = sendRes.json.agentMessages.find((m) => m.routeMode === 'steward_plan');

    const finalMsgs = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const list = r.json?.messages || [];
      return list.find((m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed') ? list : null;
    });
    assert.ok(finalMsgs, 'expected Chief synthesis after rejection');
    assert.equal(operatorCalls, 1, 'rejected operator resume step MUST NEVER execute');
    assert.deepEqual(sequence, ['operator_1', 'guardian_rejected', 'chief_synthesis']);

    const updatedPlan = finalMsgs.find((m) => m.id === planMsg.id);
    const wfSteps = updatedPlan?.meta?.workflow?.steps || [];
    const guardStep = wfSteps.find((s) => s.kind === 'handoff_review');
    const resumeStep = wfSteps.find((s) => s.kind === 'resume');
    assert.equal(guardStep?.status, 'blocked', 'rejected review step must be blocked (NOT done)');
    assert.equal(resumeStep?.status, 'blocked', 'dependent resume step must be blocked');

    const todos = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      })
    ).json.todos;
    const opTodo = todos.find((t) => t.assigneeRoleId === 'operator');
    const guardTodo = todos.find((t) => t.assigneeRoleId === 'guardian');
    const devTodo = todos.find((t) => t.assigneeRoleId === 'developer');
    assert.equal(guardTodo?.status, 'blocked');
    assert.equal(guardTodo?.meta?.decision, 'rejected');
    assert.equal(opTodo?.status, 'blocked', 'parent operator todo must be blocked on rejection');
    assert.equal(devTodo?.status, 'blocked', 'dependent developer todo must be blocked on rejection');
  } finally {
    await hub.close();
  }
});

test('E2E 8 (P0-4): DSH timeout / quota_limited / executor_unavailable mark todo blocked and advance sequential workflow without deadlock', async () => {
  for (const degradedStatus of ['timeout', 'quota_limited', 'executor_unavailable']) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `kuro-p04-${degradedStatus}-`));
    const app = createApp({
      skipDotEnv: true,
      HOST: '127.0.0.1',
      PORT: 0,
      DATA_DIR: tmpDir,
      DEMO_MODE: 'false',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'TestPassword123!',
      ENABLE_SCHEDULER: 'false',
      DSH_API_TOKEN: '',
      MODEL_GATEWAY_URL: '',
      MODEL_GATEWAY_API_KEY: '',
    });
    const { port } = await app.start();
    try {
      const cookie = await loginSession(port);
      await sendHttp(port, { method: 'GET', path: '/api/agent-chat/bootstrap', headers: { Cookie: cookie } });

      const chRes = await sendHttp(port, {
        method: 'POST',
        path: '/api/agent-chat/rooms',
        headers: { Cookie: cookie },
        body: {
          name: `降级终态防死锁-${degradedStatus}`,
          kind: 'channel',
          defaultRoleId: 'chief',
          memberRoleIds: ['chief', 'operator', 'developer'],
        },
      });
      const channelId = chRes.json.room.id;

      const dispatchedRoles = [];
      let taskSeq = 0;
      app.dsh.isLiveReady = () => true;
      app.dsh.isModelGatewayChatReady = () => false;
      app.dsh.fetchModels = async () => [
        { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
      ];
      app.dsh.createTask = async (spec) => {
        taskSeq += 1;
        dispatchedRoles.push(spec.role || 'unknown');
        return { id: `dsh-p04-${degradedStatus}-${taskSeq}`, status: 'queued' };
      };
      app.dsh.getTask = async (tid) => {
        if (tid === `dsh-p04-${degradedStatus}-1`) {
          return { id: tid, status: degradedStatus, error: `simulated ${degradedStatus}` };
        }
        return { id: tid, status: 'completed', result: { output: '第 2 步完成' } };
      };
      app.dsh.getTaskEvents = async () => [];
      app.dsh.getTaskUsage = async () => null;
      app.dsh.getTaskArtifacts = async () => null;

      // Seed a 2-step sequential workflow directly at Step 1 (operator) running on DSH
      const ts = new Date().toISOString();
      const batchId = `collab_p04_${degradedStatus}`;
      const planMsgId = `msg-plan-${degradedStatus}`;
      const worker1MsgId = `msg-w1-${degradedStatus}`;
      const todo1Id = `todo-1-${degradedStatus}`;
      const todo2Id = `todo-2-${degradedStatus}`;
      const workflow = {
        batchId,
        missionTitle: '降级测试任务',
        mode: 'sequential',
        maxSteps: 6,
        status: 'running',
        triggerMessageId: '',
        originalGoal: '排查并修复服务异常',
        currentStepIndex: 0,
        hopsExecuted: 0,
        planMsgId,
        steps: [
          {
            stepIndex: 0,
            stepId: 'step-1',
            title: '运维诊断',
            roles: ['operator'],
            goal: '诊断节点',
            boundary: '仅诊断',
            status: 'in_progress',
            autoRetryCount: 1,
            workerMsgIds: [worker1MsgId],
            todoIds: [todo1Id],
            originTodoId: todo1Id,
            handoffSummary: '',
          },
          {
            stepIndex: 1,
            stepId: 'step-2',
            title: '开发兜底',
            roles: ['developer'],
            goal: '继续兜底排查',
            boundary: '仅开发侧排查',
            status: 'todo',
            workerMsgIds: [],
            todoIds: [todo2Id],
            originTodoId: todo2Id,
            handoffSummary: '',
          },
        ],
        createdAt: ts,
        updatedAt: ts,
      };
      app.db.db
        .prepare(`
          INSERT INTO agent_chat_messages (
            id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
            content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
            dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
            usage_json, meta_json, created_at, updated_at
          ) VALUES (?, ?, 'agent', 'chief', '群管家', 'chief', 1, '计划中', 'completed', '', 'null', 'steward_plan', 'test', '', 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
        `)
        .run(planMsgId, channelId, JSON.stringify({ collabBatchId: batchId, collabStage: 'plan', workflow }), ts, ts);
      app.db.db
        .prepare(`
          INSERT INTO agent_chat_messages (
            id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
            content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
            dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
            usage_json, meta_json, created_at, updated_at
          ) VALUES (?, ?, 'agent', 'operator', '运维专员', 'operator', 1, '正在思考中…', 'running', '', 'null', 'steward', 'test', ?, 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
        `)
        .run(
          worker1MsgId,
          channelId,
          `dsh-p04-${degradedStatus}-1`,
          JSON.stringify({ executionMode: 'dsh_acp', collabBatchId: batchId, collabStage: 'worker', collabStepId: 'step-1' }),
          ts,
          ts
        );
      app.db.db
        .prepare(`
          INSERT INTO agent_chat_todos (id, room_id, message_id, title, status, assignee_role_id, assignee_name, sort_order, meta_json, created_at, updated_at)
          VALUES (?, ?, ?, '运维诊断', 'in_progress', 'operator', '运维专员', 0, '{}', ?, ?),
                 (?, ?, ?, '开发兜底', 'todo', 'developer', '开发员', 1, '{}', ?, ?)
        `)
        .run(todo1Id, channelId, worker1MsgId, ts, ts, todo2Id, channelId, `${planMsgId}#step-2`, ts, ts);

      const curMsgs = (
        await sendHttp(port, {
          method: 'GET',
          path: `/api/agent-chat/rooms/${channelId}/messages`,
          headers: { Cookie: cookie },
        })
      ).json.messages;
      assert.ok(curMsgs.length >= 2);

      // Wait for async advanceSequentialWorkflow to dispatch Step 2 (developer)
      const step2Dispatched = await waitFor(async () => {
        const planRow = app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(planMsgId);
        const parsed = JSON.parse(planRow.meta_json);
        return parsed.workflow?.currentStepIndex === 1 ? parsed.workflow : null;
      });
      assert.ok(step2Dispatched, `P0-4: ${degradedStatus} must advance workflow to Step 2 without deadlocking`);
      assert.equal(step2Dispatched.steps[0].status, 'blocked');
      assert.ok(dispatchedRoles.length >= 1, `P0-4: Step 2 must be dispatched after ${degradedStatus}`);

      const todo1Row = app.db.db.prepare('SELECT status FROM agent_chat_todos WHERE id = ?').get(todo1Id);
      assert.equal(todo1Row?.status, 'blocked', `P0-4: ${degradedStatus} must mark linked todo as blocked`);
    } finally {
      defaultCircuitBreaker.reset();
      await cleanupAgentChatTimers();
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('Unit (P0-5): continuous_window after chief L1 chat does NOT trap "为什么连不上 gitlab，帮我排查下反代和容器日志" into single-speaker chief', () => {
  const baseMs = Date.parse('2026-12-07T06:00:00.000Z');
  const room = {
    id: 'room-channel-p05',
    kind: 'channel',
    name: '运维协作频道',
    defaultRoleId: 'chief',
    lastActiveRoleId: 'chief',
    lastUserMsgAt: new Date(baseMs - 20_000).toISOString(),
    continuousWindowSec: 180,
    memberRoleIds: BUILTIN_DSH_ROLES.map((r) => r.id),
  };
  const prevMsgs = [
    { id: 'u1', senderType: 'user', content: '你现在用的是什么模型', createdAt: new Date(baseMs - 25_000).toISOString() },
    { id: 'a1', senderType: 'agent', roleId: 'chief', content: '我当前是群管家小黑，随时待命。', status: 'completed', createdAt: new Date(baseMs - 20_000).toISOString() },
  ];
  const opsQuery = '为什么连不上 gitlab，帮我排查下反代和容器日志';

  // 1) With semanticDecision targeting operator on DSH -> must route to operator, NOT chief continuous_window
  const rWithSem = resolveRouting({
    room,
    content: opsQuery,
    roles: BUILTIN_DSH_ROLES,
    messages: prevMsgs,
    semanticDecision: {
      source: 'llm',
      executionTarget: 'dsh_agent',
      dispatchMode: 'single_role',
      primaryRoleId: 'operator',
      supportRoleIds: [],
      taskKind: 'debug_ops',
      reason: '排查 gitlab 反代与容器日志',
    },
    nowMs: baseMs,
  });
  assert.equal(rWithSem.primaryRoleId, 'operator');
  assert.notEqual(rWithSem.reason, 'continuous_window');

  // 2) Even WITHOUT semanticDecision (fallback path) -> chief yields stickiness over strong specialist keywords
  const rNoSem = resolveRouting({
    room,
    content: opsQuery,
    roles: BUILTIN_DSH_ROLES,
    messages: prevMsgs,
    semanticDecision: null,
    nowMs: baseMs,
  });
  assert.notEqual(rNoSem.primaryRoleId, 'chief', 'chief must yield stickiness on strong specialist ops query');
  assert.notEqual(rNoSem.reason, 'continuous_window');

  // 3) "连不上" must bypass fast text-only gateway streaming so DSH execution can run
  assert.equal(
    shouldUseFastGatewayStreaming({
      content: '为什么连不上 gitlab',
      liveReady: true,
      gatewayAvailable: true,
    }),
    false
  );
});

test('Unit (P1-2): idle_timeout does NOT wipe context on natural anaphoric follow-ups and auto-recalls pre-idle segment when needed', () => {
  const baseMs = Date.parse('2026-12-07T04:00:00.000Z');
  const prevMsgs = [
    { id: 'u1', senderType: 'user', content: '排查 gitlab 502 报错', createdAt: new Date(baseMs).toISOString() },
    { id: 'a1', senderType: 'agent', roleId: 'operator', senderName: '运维专员', status: 'completed', content: '发现 gitlab 容器内存溢出 OOM，需要调大限制。', createdAt: new Date(baseMs + 5000).toISOString() },
  ];

  // After 50 minutes idle, continuation follow-ups must NOT trigger idle_timeout split
  for (const followUp of ['为什么不能解决', '刚才那个怎么样了', '上面那个报错怎么修']) {
    const dec = evaluateAutoDivider({
      messages: prevMsgs,
      newContent: followUp,
      nowMs: baseMs + 50 * 60 * 1000,
      idleSplitMinutes: 30,
      roomKind: 'channel',
    });
    assert.equal(dec.shouldSplit, false, `P1-2: "${followUp}" must NOT trigger idle_timeout split`);
  }

  // Default idleSplitMinutes = 0 disables time-based auto clear completely even after 24 hours
  const nextDayDefaultOff = evaluateAutoDivider({
    messages: prevMsgs,
    newContent: '现在还有什么问题没有修复',
    nowMs: baseMs + 24 * 60 * 60 * 1000,
    roomKind: 'channel',
  });
  assert.equal(nextDayDefaultOff.shouldSplit, false, 'default idleSplitMinutes=0 must NEVER auto-split overnight');

  // Explicit idleSplitMinutes: 0 also disables time-based split even on unrelated topic
  const explicitZeroOff = evaluateAutoDivider({
    messages: prevMsgs,
    newContent: '今天晚上吃什么菜谱',
    nowMs: baseMs + 24 * 60 * 60 * 1000,
    idleSplitMinutes: 0,
    roomKind: 'channel',
  });
  assert.equal(explicitZeroOff.shouldSplit, false);

  // Genuinely unrelated new topic after 50 minutes still triggers idle_timeout when explicitly enabled (30m)
  const unrelated = evaluateAutoDivider({
    messages: prevMsgs,
    newContent: '今天晚上吃什么菜谱',
    nowMs: baseMs + 50 * 60 * 1000,
    idleSplitMinutes: 30,
    roomKind: 'channel',
  });
  assert.equal(unrelated.shouldSplit, true);
  assert.equal(unrelated.reason, 'idle_timeout');

  // Auto-recall retrieves latest 1 pre-idle segment if an idle_timeout divider already exists and user asks "为什么不能解决"
  const afterIdleDivider = [
    ...prevMsgs,
    {
      id: 'div-idle-1',
      senderType: 'divider',
      routeReason: 'idle_timeout',
      content: '上下文管家已自动切分新话题（静默 45 分钟）',
      meta: { reason: 'idle_timeout', summary: '上段要点：排查 gitlab 502 报错' },
    },
  ];
  const autoRecalled = buildArchivedHistoryRecallBlock({
    messages: afterIdleDivider,
    explicitDividerId: 'div-idle-1',
    query: '为什么不能解决',
  });
  assert.ok(autoRecalled?.hasArchived, 'P1-2: must auto-recall pre-idle segment on continuation/why query');
  assert.ok(autoRecalled.text.includes('gitlab'), 'recalled text must include pre-idle topic');

  // Manual /clear divider still enforces zero-pollution for "为什么不能解决"
  const afterManualClear = [
    ...prevMsgs,
    {
      id: 'div-clear-1',
      senderType: 'divider',
      routeReason: 'manual_clear',
      content: '已清空上下文',
      meta: { reason: 'manual_clear', summary: '手动清空' },
    },
  ];
  const manualRecall = buildArchivedHistoryRecallBlock({
    messages: afterManualClear,
    explicitDividerId: 'div-clear-1',
    query: '为什么不能解决',
  });
  assert.equal(manualRecall, null, 'manual /clear must still NOT auto-recall on generic follow-up');
});

test('Unit: detectActionableAgentRelayTarget & detectActionableAgentRelayPlan handle single delegation, conditional rejection, self-mention, and multi-role DAG/parallel inference', () => {
  const allowed = BUILTIN_DSH_ROLES.map((r) => r.id);

  // 1. Exact real screenshot text -> must detect operator
  const screenshotText =
    '所以真正缺的是 OpenLucky 公网规则没把 X-Forwarded-For / X-Real-IP 传给 WAF。下一步交给 @运维专员 ：\n1. 确认这几行配置并补上转发头\n2. 重载服务后验证真实客户端 IP';
  const hit = detectActionableAgentRelayTarget(screenshotText, {
    senderRoleId: 'chief',
    roles: BUILTIN_DSH_ROLES,
    allowedRoleIds: allowed,
  });
  assert.ok(hit, 'must detect @运维专员 from exact screenshot text');
  assert.equal(hit.targetRoleId, 'operator');
  assert.equal(hit.source, 'mention');

  // 2. Conditional / user-gated clause -> MUST return null
  const conditionalText = '你确认后我可以让 @安全守卫 来执行 WAF 规则变更';
  assert.equal(
    detectActionableAgentRelayTarget(conditionalText, {
      senderRoleId: 'chief',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: allowed,
    }),
    null,
    'conditional user-gated delegation must be rejected'
  );

  // 3. Plain prose without @ -> MUST return null
  const plainProse = '运维专员、开发员、安全守卫都在 12 号机运行';
  assert.equal(
    detectActionableAgentRelayTarget(plainProse, {
      senderRoleId: 'chief',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: allowed,
    }),
    null,
    'prose without @mention must return null'
  );

  // 4. Self-mention -> MUST return null
  assert.equal(
    detectActionableAgentRelayTarget('下一步交给 @群管家 复核确认', {
      senderRoleId: 'chief',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: allowed,
    }),
    null,
    'self-mention must be excluded'
  );

  // 5. Code-block / inline-code mention -> MUST return null
  assert.equal(
    detectActionableAgentRelayTarget('示例模板如下：\n```text\n下一步交给 @运维专员 ：重启服务\n```\n以及行内 `请 @开发员 修复`。', {
      senderRoleId: 'chief',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: allowed,
    }),
    null,
    'mentions inside code blocks or inline code must be ignored'
  );

  // 6. Structured handoffRequest directive takes priority
  const directiveHit = detectActionableAgentRelayTarget('请等待评审结果', {
    senderRoleId: 'operator',
    roles: BUILTIN_DSH_ROLES,
    allowedRoleIds: allowed,
    handoffRequest: { targetRole: 'guardian', reason: 'WAF 规则修改需安全审核' },
  });
  assert.equal(directiveHit?.targetRoleId, 'guardian');
  assert.equal(directiveHit?.source, 'directive');
  assert.equal(directiveHit?.reason, 'WAF 规则修改需安全审核');

  // 7. Multi-role ordered delegation -> chained DAG dependsOn
  const orderedMulti = '1. 先请 @运维专员 配置转发头；2. 完成后交由 @安全守卫 复核 WAF 日志';
  const orderedPlan = detectActionableAgentRelayPlan(orderedMulti, {
    senderRoleId: 'chief',
    roles: BUILTIN_DSH_ROLES,
    allowedRoleIds: allowed,
  });
  assert.ok(orderedPlan);
  assert.equal(orderedPlan.mode, 'dag');
  assert.equal(orderedPlan.targets.length, 2);
  assert.equal(orderedPlan.targets[0].targetRoleId, 'operator');
  assert.deepEqual(orderedPlan.targets[0].dependsOn, []);
  assert.equal(orderedPlan.targets[1].targetRoleId, 'guardian');
  assert.deepEqual(orderedPlan.targets[1].dependsOn, ['step-1']);

  // 8. Multi-role parallel delegation -> independent dependsOn: []
  const parallelMulti = '同时请 @运维专员 查反代、@开发员 查 CI';
  const parallelPlan = detectActionableAgentRelayPlan(parallelMulti, {
    senderRoleId: 'chief',
    roles: BUILTIN_DSH_ROLES,
    allowedRoleIds: allowed,
  });
  assert.ok(parallelPlan);
  assert.equal(parallelPlan.mode, 'parallel');
  assert.equal(parallelPlan.targets.length, 2);
  assert.equal(parallelPlan.targets[0].targetRoleId, 'operator');
  assert.deepEqual(parallelPlan.targets[0].dependsOn, []);
  assert.equal(parallelPlan.targets[1].targetRoleId, 'developer');
  assert.deepEqual(parallelPlan.targets[1].dependsOn, []);
});

test('E2E 9 (DAG): Parallel independent steps (Step 1 + Step 2) fan-in join to Step 3 (dependsOn: [step-1, step-2]) then single Chief synthesis', async () => {
  const step1Started = createDeferred();
  const releaseStep1 = createDeferred();
  const step2Started = createDeferred();
  const releaseStep2 = createDeferred();
  const step3Started = createDeferred();
  const releaseStep3 = createDeferred();
  let step3PromptText = '';
  const startedOrder = [];

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-dag-sem',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer', 'guardian'],
                      needsPostReview: false,
                      modelTier: 'L2',
                      reason: '需要并行排查反代与代码后由安全守卫汇总复核',
                    }),
                  },
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-dag-plan',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      missionTitle: '并行排查反代与CI后安全复核',
                      summary: '先并行排查反代配置与 CI 构建，两者完成后统一交由安全守卫复核。',
                      steps: [
                        {
                          stepId: 'step-1',
                          title: '排查反代转发配置',
                          roles: ['operator'],
                          goal: '检查 OpenLucky 反代转发头',
                          boundary: '仅查反代配置',
                          dependsOn: [],
                        },
                        {
                          stepId: 'step-2',
                          title: '排查后端代码与CI',
                          roles: ['developer'],
                          goal: '检查后端真实 IP 解析逻辑',
                          boundary: '仅查代码与构建',
                          dependsOn: [],
                        },
                        {
                          stepId: 'step-3',
                          title: '综合复核WAF规则',
                          roles: ['guardian'],
                          goal: '结合前两步结果复核 WAF 放行策略',
                          boundary: '仅做安全复核',
                          dependsOn: ['step-1', 'step-2'],
                        },
                      ],
                    }),
                  },
                },
              ],
            })
          );
          return;
        }
      }

      if (userText.includes('第 1/3 步')) {
        startedOrder.push('step-1');
        step1Started.resolve();
        await releaseStep1.promise;
        writeSseReply(res, { id: 'chatcmpl-dag-s1', model, content: 'STEP1_OP_RESULT：OpenLucky 反代已补齐 X-Forwarded-For。' });
        return;
      }
      if (userText.includes('第 2/3 步')) {
        startedOrder.push('step-2');
        step2Started.resolve();
        await releaseStep2.promise;
        writeSseReply(res, { id: 'chatcmpl-dag-s2', model, content: 'STEP2_DEV_RESULT：后端 trust proxy 已开启并测试通过。' });
        return;
      }
      if (userText.includes('第 3/3 步')) {
        startedOrder.push('step-3');
        step3PromptText = userText;
        step3Started.resolve();
        await releaseStep3.promise;
        writeSseReply(res, { id: 'chatcmpl-dag-s3', model, content: 'STEP3_GUARDIAN_RESULT：WAF 真实 IP 拦截策略验证通过。' });
        return;
      }
      if (userText.includes('协同验收与最终汇总')) {
        writeSseReply(res, { id: 'chatcmpl-dag-synth', model, content: '【最终验收汇总】并行排查与安全复核均已闭环完成。' });
        return;
      }

      writeSseReply(res, { id: 'chatcmpl-dag-default', model, content: '已收到。' });
    },
  });

  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: 'DAG 并行汇聚测试',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '并行排查反代和代码问题，最后由安全守卫复核' },
    });
    assert.equal(sendRes.status, 201);

    // Step 1 and Step 2 must BOTH launch immediately in parallel!
    await Promise.all([step1Started.promise, step2Started.promise]);
    assert.ok(startedOrder.includes('step-1') && startedOrder.includes('step-2'), 'Step 1 and Step 2 must run in parallel');
    assert.equal(startedOrder.includes('step-3'), false, 'Step 3 must NOT start before Step 1 & Step 2 finish');

    // Verify Todos carry dependsOn & dependsOnLabel for Step 3
    const initTodos = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      })
    ).json.todos;
    const step3Todo = initTodos.find((t) => t.assigneeRoleId === 'guardian');
    assert.ok(step3Todo, 'expected guardian todo for Step 3');
    assert.equal(step3Todo.status, 'todo');
    assert.deepEqual(step3Todo.meta?.dependsOn, ['step-1', 'step-2']);
    assert.equal(step3Todo.meta?.dependsOnLabel, '依赖 #1,#2');

    // Finish ONLY Step 1 -> Step 3 MUST stay todo while Step 2 is still running!
    releaseStep1.resolve();
    const step1Done = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find((m) => m.meta?.collabStepId === 'step-1' && m.status === 'completed');
    });
    assert.ok(step1Done, 'Step 1 should complete');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(startedOrder.includes('step-3'), false, 'Step 3 MUST stay todo while Step 2 is still running');

    // Now finish Step 2 -> Step 3 must automatically unlock and receive BOTH summaries!
    releaseStep2.resolve();
    await step3Started.promise;
    assert.ok(step3PromptText.includes('STEP1_OP_RESULT'), 'Step 3 prompt must include Step 1 handoff summary');
    assert.ok(step3PromptText.includes('STEP2_DEV_RESULT'), 'Step 3 prompt must include Step 2 handoff summary');

    // Finish Step 3 -> single Chief synthesis completes!
    releaseStep3.resolve();
    const synthMsg = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find(
        (m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed'
      );
    });
    assert.ok(synthMsg, 'expected single Chief synthesis after DAG fan-in join');
    const finalMsgs = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages;
    assert.equal(
      finalMsgs.filter((m) => m.meta?.collabStage === 'synthesis').length,
      1,
      'must emit exactly 1 synthesis message'
    );
  } finally {
    releaseStep1.resolve();
    releaseStep2.resolve();
    releaseStep3.resolve();
    await hub.close();
  }
});

test('E2E 10 (DAG): Upstream rejection blocks dependent Step 2 (never executed) while independent Step 3 completes cleanly', async () => {
  const step1Started = createDeferred();
  const releaseStep1 = createDeferred();
  const step3Started = createDeferred();
  const releaseStep3 = createDeferred();
  let step2Executed = false;

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-dag-rej-sem',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'guardian',
                      supportRoleIds: ['operator', 'developer'],
                      needsPostReview: false,
                      modelTier: 'L2',
                      reason: '安全评审放行后执行高危变更，同时独立排查代码',
                    }),
                  },
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'chatcmpl-dag-rej-plan',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      missionTitle: '高危变更评审与代码独立排查',
                      summary: '安全守卫评审后运维执行变更，开发员独立排查日志。',
                      steps: [
                        {
                          stepId: 'step-1',
                          title: '安全前置评审',
                          roles: ['guardian'],
                          goal: '评估生产路由删除风险',
                          boundary: '仅做评审',
                          dependsOn: [],
                        },
                        {
                          stepId: 'step-2',
                          title: '执行高危路由变更',
                          roles: ['operator'],
                          goal: '按评审结果执行路由变更',
                          boundary: '仅执行变更',
                          dependsOn: ['step-1'],
                        },
                        {
                          stepId: 'step-3',
                          title: '独立排查应用日志',
                          roles: ['developer'],
                          goal: '只读排查应用异常日志',
                          boundary: '独立只读排查',
                          dependsOn: [],
                        },
                      ],
                    }),
                  },
                },
              ],
            })
          );
          return;
        }
      }

      if (userText.includes('第 1/3 步')) {
        step1Started.resolve();
        await releaseStep1.promise;
        writeSseReply(res, {
          id: 'chatcmpl-dag-rej-s1',
          model,
          content:
            '变更影响生产主路由，评审驳回。\n[[APPROVAL_DECISION:{"decision":"rejected","risk":"会导致核心业务断网"}]]',
        });
        return;
      }
      if (userText.includes('第 2/3 步')) {
        step2Executed = true;
        writeSseReply(res, { id: 'chatcmpl-dag-rej-s2', model, content: '不应该执行第 2 步' });
        return;
      }
      if (userText.includes('第 3/3 步')) {
        step3Started.resolve();
        await releaseStep3.promise;
        writeSseReply(res, { id: 'chatcmpl-dag-rej-s3', model, content: 'STEP3_INDEPENDENT_DONE：已完成应用日志只读排查。' });
        return;
      }
      if (userText.includes('协同验收与最终汇总')) {
        writeSseReply(res, { id: 'chatcmpl-dag-rej-synth', model, content: '【最终汇总】高危变更已阻断，独立排查已完成。' });
        return;
      }

      writeSseReply(res, { id: 'chatcmpl-dag-rej-default', model, content: '已收到。' });
    },
  });

  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: 'DAG 驳回传播测试',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'guardian', 'operator', 'developer'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '评审通过后改生产路由，同时独立查一下应用日志' },
    });
    assert.equal(sendRes.status, 201);

    await Promise.all([step1Started.promise, step3Started.promise]);

    // Reject Step 1 while Step 3 is still running!
    releaseStep1.resolve();
    const step2BlockedTodo = await waitFor(async () => {
      const tRes = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      });
      return (tRes.json?.todos || []).find((t) => t.assigneeRoleId === 'operator' && t.status === 'blocked');
    });
    assert.ok(step2BlockedTodo, 'Step 2 (dependsOn step-1) todo MUST be automatically marked blocked');
    assert.equal(step2Executed, false, 'Step 2 MUST NEVER be executed after Step 1 rejection');

    // Synthesis must NOT fire before independent Step 3 finishes
    await new Promise((r) => setTimeout(r, 100));
    const midMsgs = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      })
    ).json.messages;
    assert.equal(
      midMsgs.filter((m) => m.meta?.collabStage === 'synthesis').length,
      0,
      'synthesis must wait for unrelated independent Step 3 to finish'
    );

    // Complete independent Step 3 -> workflow finishes with Chief synthesis
    releaseStep3.resolve();
    const synthMsg = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      return (r.json?.messages || []).find(
        (m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed'
      );
    });
    assert.ok(synthMsg, 'Chief synthesis must run once independent Step 3 finishes');
    assert.equal(step2Executed, false, 'Step 2 must remain unexecuted through completion');

    const finalTodos = (
      await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: hub.cookie },
      })
    ).json.todos;
    const step3Todo = finalTodos.find((t) => t.assigneeRoleId === 'developer');
    assert.equal(step3Todo?.status, 'done', 'independent Step 3 todo must finish as done');
  } finally {
    releaseStep1.resolve();
    releaseStep3.resolve();
    await hub.close();
  }
});

test('E2E 11 (Auto-Relay): Single-role @mention auto-dispatches on DSH with routeMode=agent_relay, marks agentRelayTriggered (no duplicate on re-poll), and enforces 3-hop cap', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-agent-relay-single-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    await sendHttp(port, { method: 'GET', path: '/api/agent-chat/bootstrap', headers: { Cookie: cookie } });

    const chRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie },
      body: {
        name: '接力频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const createdTasks = [];
    const taskOutputs = new Map();
    let seq = 0;
    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => false;
    app.dsh.fetchModels = async () => [
      { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
    ];
    app.dsh.createTask = async (spec) => {
      seq += 1;
      const id = `dsh-relay-task-${seq}`;
      createdTasks.push({ id, spec });
      return { id, status: 'queued' };
    };
    app.dsh.getTask = async (tid) => {
      if (taskOutputs.has(tid)) {
        return { id: tid, status: 'completed', result: { output: taskOutputs.get(tid) } };
      }
      return { id: tid, status: 'running' };
    };
    app.dsh.getTaskEvents = async () => [];
    app.dsh.getTaskUsage = async () => null;
    app.dsh.getTaskArtifacts = async () => null;

    // 1. User mentions @群管家 in #channel
    const userRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: cookie },
      body: { content: '@群管家 排查 OpenLucky 反代没把真实 IP 传给 WAF 的原因' },
    });
    assert.equal(userRes.status, 201);
    const chiefMsg = userRes.json.agentMessages.find((m) => m.roleId === 'chief');
    assert.ok(chiefMsg?.dshTaskId, 'chief should be dispatched on DSH');

    // 2. Chief finishes with exact screenshot delegation text -> auto-relays to @运维专员 (hop 1)
    taskOutputs.set(
      chiefMsg.dshTaskId,
      '所以真正缺的是 OpenLucky 公网规则没把 X-Forwarded-For / X-Real-IP 传给 WAF。下一步交给 @运维专员 ：\n1. 配置转发头并重载\n2. 验证 WAF 拿到真实客户端 IP'
    );
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [chiefMsg], { force: true });

    const hop1Msg = await waitFor(async () => {
      const r = await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'operator' && m.routeMode === 'agent_relay');
    });
    assert.ok(hop1Msg, 'operator MUST be automatically dispatched via agent_relay');
    assert.equal(hop1Msg.routeMode, 'agent_relay');
    assert.equal(hop1Msg.meta?.agentRelayHop, 1);
    assert.equal(hop1Msg.meta?.agentRelayFromMsgId, chiefMsg.id);
    assert.equal(hop1Msg.meta?.agentRelayFromRoleId, 'chief');
    assert.ok(hop1Msg.dshTaskId, 'operator relay MUST execute on DSH when liveReady=true');
    const opTaskSpec = createdTasks.find((t) => t.id === hop1Msg.dshTaskId)?.spec;
    assert.equal(opTaskSpec?.role, 'operator');
    assert.ok(String(opTaskSpec?.prompt || '').includes('配置转发头并重载'), 'relay prompt must include delegated steps');

    // Verify chief message is marked agentRelayTriggered: true and re-poll does NOT duplicate dispatch
    const chiefRow = app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(chiefMsg.id);
    const chiefMeta = JSON.parse(chiefRow.meta_json);
    assert.equal(chiefMeta.agentRelayTriggered, true);
    assert.equal(chiefMeta.agentRelayTargetRoleId, 'operator');

    const countBeforeRepoll = createdTasks.length;
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [{ ...chiefMsg, status: 'running' }], { force: true });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(createdTasks.length, countBeforeRepoll, 're-poll must NOT trigger duplicate relay dispatch');

    // 3. Chain hop 1 -> hop 2 (developer) -> hop 3 (guardian) -> hop 4 MUST be blocked by 3-hop cap!
    taskOutputs.set(hop1Msg.dshTaskId, '转发头已补齐，下一步请 @开发员 检查后端 trust proxy 配置。');
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [hop1Msg], { force: true });

    const hop2Msg = await waitFor(async () => {
      const r = await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'developer' && m.meta?.agentRelayHop === 2);
    });
    assert.ok(hop2Msg, 'hop 2 (developer) must auto-dispatch');

    taskOutputs.set(hop2Msg.dshTaskId, '后端配置已修复，下一步交由 @安全守卫 复核 WAF 日志。');
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [hop2Msg], { force: true });

    const hop3Msg = await waitFor(async () => {
      const r = await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'guardian' && m.meta?.agentRelayHop === 3);
    });
    assert.ok(hop3Msg, 'hop 3 (guardian) must auto-dispatch');

    // Hop 3 tries to delegate again -> MUST NOT dispatch hop 4 (cap = 3)
    const countAtHop3 = createdTasks.length;
    taskOutputs.set(hop3Msg.dshTaskId, '复核完毕，下一步请 @运维专员 再核对一次。');
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [hop3Msg], { force: true });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(createdTasks.length, countAtHop3, 'hard 3-hop cap must prevent hop 4 dispatch');
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E2E 12 (Auto-Relay DAG): Multi-role ordered @mention delegation dispatches Step 1 first, holds Step 2 (dependsOn: [step-1]), then auto-dispatches Step 2 on completion', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-agent-relay-dag-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    await sendHttp(port, { method: 'GET', path: '/api/agent-chat/bootstrap', headers: { Cookie: cookie } });

    const chRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie },
      body: {
        name: '多角色依赖接力频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const createdTasks = [];
    const taskOutputs = new Map();
    let seq = 0;
    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => false;
    app.dsh.fetchModels = async () => [
      { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
    ];
    app.dsh.createTask = async (spec) => {
      seq += 1;
      const id = `dsh-relay-dag-${seq}`;
      createdTasks.push({ id, spec });
      return { id, status: 'queued' };
    };
    app.dsh.getTask = async (tid) => {
      if (taskOutputs.has(tid)) {
        return { id: tid, status: 'completed', result: { output: taskOutputs.get(tid) } };
      }
      return { id: tid, status: 'running' };
    };
    app.dsh.getTaskEvents = async () => [];
    app.dsh.getTaskUsage = async () => null;
    app.dsh.getTaskArtifacts = async () => null;

    const userRes = await sendHttp(port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: cookie },
      body: { content: '@群管家 安排一下 OpenLucky 转发头修复和 WAF 日志复核' },
    });
    assert.equal(userRes.status, 201);
    const chiefMsg = userRes.json.agentMessages.find((m) => m.roleId === 'chief');
    assert.ok(chiefMsg?.dshTaskId);

    // Chief delegates ordered 2-role sequence
    taskOutputs.set(
      chiefMsg.dshTaskId,
      '根因已定位。1. 先请 @运维专员 配置转发头；2. 完成后交由 @安全守卫 复核 WAF 日志。'
    );
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [chiefMsg], { force: true });

    // Only operator (step-1) must be dispatched initially!
    const opWorker = await waitFor(async () => {
      const r = await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'operator' && m.meta?.collabStepId === 'step-1');
    });
    assert.ok(opWorker, 'Step 1 (operator) must be dispatched immediately');
    assert.equal(opWorker.routeMode, 'agent_relay');

    await new Promise((r) => setTimeout(r, 120));
    const midMsgs = (
      await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      })
    ).json.messages;
    assert.equal(
      midMsgs.some((m) => m.roleId === 'guardian'),
      false,
      'Step 2 (guardian) MUST wait while Step 1 (operator) is still running'
    );

    // Verify Step 2 todo is held as todo with dependsOn: ['step-1'] and dependsOnLabel: '依赖 #1'
    const midTodos = (
      await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/todos`,
        headers: { Cookie: cookie },
      })
    ).json.todos;
    const guardTodo = midTodos.find((t) => t.assigneeRoleId === 'guardian');
    assert.ok(guardTodo, 'expected queued guardian todo');
    assert.equal(guardTodo.status, 'todo');
    assert.deepEqual(guardTodo.meta?.dependsOn, ['step-1']);
    assert.equal(guardTodo.meta?.dependsOnLabel, '依赖 #1');

    // Complete Step 1 -> Step 2 (guardian) must automatically dispatch with operator's summary!
    taskOutputs.set(opWorker.dshTaskId, 'OP_HEADER_DONE：已添加 X-Forwarded-For 并完成 reload。');
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [opWorker], { force: true });

    const guardWorker = await waitFor(async () => {
      const r = await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'guardian' && m.meta?.collabStepId === 'step-2');
    });
    assert.ok(guardWorker, 'Step 2 (guardian) MUST auto-dispatch after Step 1 completes');
    assert.equal(guardWorker.routeMode, 'agent_relay');
    const guardSpec = createdTasks.find((t) => t.id === guardWorker.dshTaskId)?.spec;
    assert.ok(
      String(guardSpec?.prompt || '').includes('OP_HEADER_DONE'),
      'Step 2 prompt must include Step 1 handoff summary'
    );

    // Complete Step 2 -> relay DAG workflow status reaches completed
    taskOutputs.set(guardWorker.dshTaskId, 'WAF 日志已复核，真实客户端 IP 透传正常。');
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [guardWorker], { force: true });

    const completedWf = await waitFor(async () => {
      const row = app.db.db.prepare('SELECT meta_json FROM agent_chat_messages WHERE id = ?').get(chiefMsg.id);
      const parsed = JSON.parse(row.meta_json);
      return parsed.workflow?.status === 'completed' ? parsed.workflow : null;
    });
    assert.ok(completedWf, 'relay DAG workflow must transition to completed after all steps finish');
    assert.equal(completedWf.mode, 'dag');
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Unit (High #2): buildSegmentSummary & extractWorkflowHandoffSummary redact plaintext credentials (e.g. root ExamplePass#2026 -> root [REDACTED])', () => {
  const segSummary = buildSegmentSummary([
    {
      senderType: 'user',
      content: '请登录 192.168.1.10 使用 root ExamplePass#2026 查一下磁盘',
    },
    {
      senderType: 'agent',
      roleId: 'operator',
      content: '好的，我来检查',
    },
  ]);
  assert.ok(!segSummary.includes('ExamplePass#2026'), `divider summary must NOT leak password: ${segSummary}`);
  assert.ok(segSummary.includes('root [REDACTED]'), `expected root [REDACTED] in divider summary: ${segSummary}`);

  const handoff = extractWorkflowHandoffSummary(
    '已完成服务器排查，使用 root ExamplePass#2026 登录并校验，Authorization: Bearer secret_token_1234567890abcd 已确认失效。'
  );
  assert.ok(!handoff.includes('ExamplePass#2026'), `workflow handoff must NOT leak password: ${handoff}`);
  assert.ok(!handoff.includes('secret_token_1234567890abcd'), `workflow handoff must NOT leak bearer token: ${handoff}`);
  assert.ok(handoff.includes('root [REDACTED]'), `expected root [REDACTED] in workflow handoff: ${handoff}`);
});

test('Unit (High #5): Relay false-trigger protection blocks negations, past-tense reports, and bulleted roster descriptions while keeping valid delegation working', () => {
  const allowed = BUILTIN_DSH_ROLES.map((r) => r.id);

  // Negation -> MUST return null
  assert.equal(
    detectActionableAgentRelayPlan('不需要 @安全守卫 检查', {
      senderRoleId: 'chief',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: allowed,
    }),
    null,
    'negated @mention must NOT trigger relay'
  );

  // Past-tense report -> MUST return null
  assert.equal(
    detectActionableAgentRelayPlan('刚才已由 @运维专员 完成处理', {
      senderRoleId: 'chief',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: allowed,
    }),
    null,
    'past-tense report @mention must NOT trigger relay'
  );

  // Bulleted roster description with bare colon & no explicit forward-delegation before-cue -> MUST return null
  assert.equal(
    detectActionableAgentRelayPlan('- @运维专员：负责排查\n- @开发员：负责修复', {
      senderRoleId: 'chief',
      roles: BUILTIN_DSH_ROLES,
      allowedRoleIds: allowed,
    }),
    null,
    'bulleted roster description must NOT trigger relay'
  );

  // Explicit forward-delegation before-cue with colon -> MUST STILL trigger operator!
  const validPlan = detectActionableAgentRelayPlan('下一步交给 @运维专员 ：\n1. 配置转发头', {
    senderRoleId: 'chief',
    roles: BUILTIN_DSH_ROLES,
    allowedRoleIds: allowed,
  });
  assert.ok(validPlan, 'explicit forward delegation with colon must still trigger');
  assert.equal(validPlan.mode, 'single');
  assert.equal(validPlan.targets[0]?.targetRoleId, 'operator');
});

test('E2E 13 (High #4): Concurrent double-click on POST /workflow/decide atomically claims approval (1x 200, 1x 409) and dispatches resumed step ONLY ONCE', async () => {
  let operatorDispatchCount = 0;
  let resumedDispatchCount = 0;
  const resumedCompleted = createDeferred();

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'sem-dbl',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['developer'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '双点防重审批验证',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'plan-dbl',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: '运维清理后开发核验',
                      steps: [
                        {
                          stepId: 'step-1',
                          title: '清理过期表',
                          roles: ['operator'],
                          goal: '执行过期表清理',
                          boundary: '仅清理',
                          dependsOn: [],
                        },
                        {
                          stepId: 'step-2',
                          title: '校验业务正常',
                          roles: ['developer'],
                          goal: '验证查询正常',
                          boundary: '仅校验',
                          dependsOn: ['step-1'],
                        },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'aux-dbl',
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
          })
        );
        return;
      }

      if (userText.includes('管家小黑协同验收与最终汇总')) {
        writeSseReply(res, { id: 'synth-dbl', model, content: '### 管家汇总\n单次放行执行完毕。' });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「安全守卫」')) {
        writeSseReply(res, {
          id: 'g-dbl',
          model,
          content:
            '高危删表操作需用户确认。\n[[APPROVAL_DECISION:{"decision":"require_user_confirmation","risk":"不可逆删表风险"}]]',
        });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「运维专员」')) {
        operatorDispatchCount += 1;
        if (operatorDispatchCount === 1) {
          writeSseReply(res, {
            id: 'op-dbl-1',
            model,
            content:
              '需安全守卫审批。\n[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"删表权限评审","resumeAfter":true}]]',
          });
          return;
        }
        resumedDispatchCount += 1;
        writeSseReply(res, { id: `op-dbl-resume-${resumedDispatchCount}`, model, content: '已按单次确认完成删表。' });
        resumedCompleted.resolve();
        return;
      }

      writeSseReply(res, { id: 'dev-dbl', model, content: '开发核验通过。' });
    },
  });

  try {
    // Slow down fetchRoles slightly to widen the async window and prove CAS claims BEFORE any await!
    const origFetchRoles = hub.app.dsh.fetchRoles.bind(hub.app.dsh);
    hub.app.dsh.fetchRoles = async (...args) => {
      await new Promise((r) => setTimeout(r, 40));
      return origFetchRoles(...args);
    };

    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '审批双点防重频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '清理生产过期表并核验业务' },
    });
    assert.equal(sendRes.status, 201);
    const planMsg = sendRes.json.agentMessages.find((m) => m.routeMode === 'steward_plan');
    assert.ok(planMsg);

    const paused = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const pm = (r.json?.messages || []).find((m) => m.id === planMsg.id);
      return pm?.meta?.workflow?.status === 'awaiting_user_approval' ? pm : null;
    });
    assert.ok(paused, 'workflow must reach awaiting_user_approval before concurrent decide');

    // Fire TWO concurrent POST /workflow/decide approve requests!
    const [r1, r2] = await Promise.all([
      sendHttp(hub.port, {
        method: 'POST',
        path: `/api/agent-chat/rooms/${channelId}/workflow/decide`,
        headers: { Cookie: hub.cookie },
        body: { decision: 'approve', batchId: paused.meta.collabBatchId, note: '放行A' },
      }),
      sendHttp(hub.port, {
        method: 'POST',
        path: `/api/agent-chat/rooms/${channelId}/workflow/decide`,
        headers: { Cookie: hub.cookie },
        body: { decision: 'approve', batchId: paused.meta.collabBatchId, note: '放行B' },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `expected exactly one 200 and one 409, got [${r1.status}, ${r2.status}]`);

    await resumedCompleted.promise;
    const completed = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const pm = (r.json?.messages || []).find((m) => m.id === planMsg.id);
      return pm?.meta?.workflow?.status === 'completed' ? r.json.messages : null;
    });
    assert.ok(completed, 'workflow must complete cleanly after single winning approval');
    assert.equal(resumedDispatchCount, 1, 'resumed operator step must be dispatched ONLY ONCE');
  } finally {
    await hub.close();
  }
});

test('E2E 14 (High #4): Parallel DAG + Redline pause deadlock fix — Step 2 finishes while Step 1 is paused on require_user_confirmation; approving resumes Step 1, runs fan-in Step 3, and completes Chief synthesis', async () => {
  const step2Started = createDeferred();
  const releaseStep2 = createDeferred();
  let operatorRuns = 0;
  let step3Prompt = '';
  const executionOrder = [];

  const hub = await createIsolatedGatewayHub({
    onChatCompletion: async (body, res) => {
      const model = body?.model || 'antigravity/gemini-4-neon';
      const messages = Array.isArray(body?.messages) ? body.messages : [];
      const sysText = String(messages[0]?.content || '');
      const userText = messages
        .filter((m) => m.role === 'user')
        .map((m) => String(m.content || ''))
        .join('\n');

      if (!body?.stream) {
        if (sysText.includes('统一语义调度器')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'sem-par-redline',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      executionTarget: 'direct_chat',
                      confidence: 0.96,
                      taskKind: 'debug_ops',
                      dispatchMode: 'collab_channel',
                      primaryRoleId: 'operator',
                      supportRoleIds: ['researcher', 'developer'],
                      needsPostReview: false,
                      modelTier: 'L3',
                      minTier: 'L3',
                      intent: 'debug_ops',
                      reason: '并行红线防死锁协同',
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        if (sysText.includes('群管家小黑') && sysText.includes('互不重叠')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'plan-par-redline',
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: JSON.stringify({
                      summary: 'Step 1 与 Step 2 并行，汇聚到 Step 3',
                      steps: [
                        {
                          stepId: 'step-1',
                          title: '运维高危清理',
                          roles: ['operator'],
                          goal: '执行清理操作',
                          boundary: '仅负责清理',
                          dependsOn: [],
                        },
                        {
                          stepId: 'step-2',
                          title: '调研备份基线',
                          roles: ['researcher'],
                          goal: '整理历史备份基线',
                          boundary: '仅负责调研',
                          dependsOn: [],
                        },
                        {
                          stepId: 'step-3',
                          title: '开发回归校验',
                          roles: ['developer'],
                          goal: '汇总清理与基线完成回归验证',
                          boundary: '仅负责最终校验',
                          dependsOn: ['step-1', 'step-2'],
                        },
                      ],
                    }),
                  },
                  finish_reason: 'stop',
                },
              ],
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'aux-par-redline',
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: '{}' }, finish_reason: 'stop' }],
          })
        );
        return;
      }

      if (userText.includes('管家小黑协同验收与最终汇总')) {
        executionOrder.push('chief_synthesis');
        writeSseReply(res, { id: 'synth-par-redline', model, content: '### 管家汇总\n并行红线与汇聚步骤全部闭环。' });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「安全守卫」')) {
        executionOrder.push('guardian_redline');
        writeSseReply(res, {
          id: 'g-par-redline',
          model,
          content:
            '检测到高危清理操作，请用户确认。\n[[APPROVAL_DECISION:{"decision":"require_user_confirmation","risk":"高危生产清理红线"}]]',
        });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「运维专员」')) {
        operatorRuns += 1;
        if (operatorRuns === 1) {
          executionOrder.push('step1_handoff');
          writeSseReply(res, {
            id: 'op-par-1',
            model,
            content:
              '需安全守卫审批后再执行。\n[[HANDOFF_REQUEST:{"kind":"permission_review","targetRole":"guardian","reason":"并行场景红线审批","resumeAfter":true}]]',
          });
          return;
        }
        executionOrder.push('step1_resumed');
        writeSseReply(res, { id: 'op-par-2', model, content: 'STEP1_RESUMED_OK：已按放行结论完成清理。' });
        return;
      }

      if (sysText.startsWith('你是 Kuro Hub 中的「调研员」')) {
        executionOrder.push('step2_started');
        step2Started.resolve();
        await releaseStep2.promise;
        executionOrder.push('step2_finished');
        writeSseReply(res, { id: 'res-par-2', model, content: 'STEP2_BASELINE_OK：备份基线已核对完毕。' });
        return;
      }

      executionOrder.push('step3_fanin');
      step3Prompt = userText;
      writeSseReply(res, { id: 'dev-par-3', model, content: 'STEP3_DONE：结合清理与基线完成回归验证。' });
    },
  });

  try {
    const chRes = await sendHttp(hub.port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: hub.cookie },
      body: {
        name: '并行DAG红线防死锁频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'researcher', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const sendRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/messages`,
      headers: { Cookie: hub.cookie },
      body: { content: '并行做运维清理与备份调研，最后由开发做回归校验' },
    });
    assert.equal(sendRes.status, 201);
    const planMsg = sendRes.json.agentMessages.find((m) => m.routeMode === 'steward_plan');
    assert.ok(planMsg);

    // 1. Wait for BOTH Step 2 to have started AND workflow to pause on awaiting_user_approval
    await step2Started.promise;
    const pausedPlan = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const pm = (r.json?.messages || []).find((m) => m.id === planMsg.id);
      return pm?.meta?.workflow?.status === 'awaiting_user_approval' ? pm : null;
    });
    assert.ok(pausedPlan, 'workflow must pause as awaiting_user_approval while Step 2 is still running');

    // 2. Release Step 2 WHILE workflow is paused in awaiting_user_approval!
    releaseStep2.resolve();
    const step2RecordedWhilePaused = await waitFor(async () => {
      const r = await sendHttp(hub.port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: hub.cookie },
      });
      const pm = (r.json?.messages || []).find((m) => m.id === planMsg.id);
      const wf = pm?.meta?.workflow;
      const s2 = wf?.steps?.find((s) => s.stepId === 'step-2');
      return wf?.status === 'awaiting_user_approval' && s2?.status === 'done' ? wf : null;
    });
    assert.ok(
      step2RecordedWhilePaused,
      'Step 2 completion MUST be recorded as done while workflow stays awaiting_user_approval'
    );
    assert.ok(
      String(step2RecordedWhilePaused.steps.find((s) => s.stepId === 'step-2')?.handoffSummary || '').includes(
        'STEP2_BASELINE_OK'
      ),
      'Step 2 handoffSummary must be persisted during pause'
    );
    assert.equal(
      executionOrder.includes('step3_fanin'),
      false,
      'Step 3 must NOT launch before user approves the redline'
    );

    // 3. User approves -> Step 1 resumes, Step 3 fan-in runs with BOTH summaries, and Chief synthesis completes!
    const decideRes = await sendHttp(hub.port, {
      method: 'POST',
      path: `/api/agent-chat/rooms/${channelId}/workflow/decide`,
      headers: { Cookie: hub.cookie },
      body: { decision: 'approve', batchId: pausedPlan.meta.collabBatchId, note: '允许继续' },
    });
    assert.equal(decideRes.status, 200);

    const finalMsgs = await waitFor(
      async () => {
        const r = await sendHttp(hub.port, {
          method: 'GET',
          path: `/api/agent-chat/rooms/${channelId}/messages`,
          headers: { Cookie: hub.cookie },
        });
        const pm = (r.json?.messages || []).find((m) => m.id === planMsg.id);
        const synth = (r.json?.messages || []).find(
          (m) => m.meta?.collabStage === 'synthesis' && m.status === 'completed'
        );
        return pm?.meta?.workflow?.status === 'completed' && synth ? r.json.messages : null;
      },
      { timeoutMs: 8000 }
    );
    assert.ok(finalMsgs, 'workflow MUST complete without deadlock after approving paused parallel DAG');
    assert.ok(executionOrder.includes('step1_resumed'), 'Step 1 resume must execute after approval');
    assert.ok(executionOrder.includes('step3_fanin'), 'Fan-in Step 3 must execute once Step 1 resume + Step 2 are done');
    assert.ok(executionOrder.includes('chief_synthesis'), 'Chief synthesis must complete at the end');
    assert.ok(step3Prompt.includes('STEP1_RESUMED_OK'), 'Step 3 prompt must include resumed Step 1 summary');
    assert.ok(step3Prompt.includes('STEP2_BASELINE_OK'), 'Step 3 prompt must include paused-time Step 2 summary');
  } finally {
    releaseStep2.resolve();
    await hub.close();
  }
});

test('E2E 15 (High #5): Parallel agent completion defers @mention relay into per-room queue instead of dropping, and drains once sibling completes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-agent-relay-defer-'));
  const app = createApp({
    skipDotEnv: true,
    HOST: '127.0.0.1',
    PORT: 0,
    DATA_DIR: tmpDir,
    DEMO_MODE: 'false',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'TestPassword123!',
    ENABLE_SCHEDULER: 'false',
    DSH_API_TOKEN: '',
    MODEL_GATEWAY_URL: '',
    MODEL_GATEWAY_API_KEY: '',
  });
  const { port } = await app.start();

  try {
    const cookie = await loginSession(port);
    await sendHttp(port, { method: 'GET', path: '/api/agent-chat/bootstrap', headers: { Cookie: cookie } });

    const chRes = await sendHttp(port, {
      method: 'POST',
      path: '/api/agent-chat/rooms',
      headers: { Cookie: cookie },
      body: {
        name: '并行接力防丢频道',
        kind: 'channel',
        defaultRoleId: 'chief',
        memberRoleIds: ['chief', 'operator', 'developer', 'guardian'],
      },
    });
    const channelId = chRes.json.room.id;

    const createdTasks = [];
    const taskOutputs = new Map();
    let seq = 0;
    app.dsh.isLiveReady = () => true;
    app.dsh.isModelGatewayChatReady = () => false;
    app.dsh.fetchModels = async () => [
      { id: 'antigravity/gemini-4-neon', available: true, isAcp: true, isDshSchedulable: true, efforts: [] },
    ];
    app.dsh.createTask = async (spec) => {
      seq += 1;
      const id = `dsh-defer-${seq}`;
      createdTasks.push({ id, spec });
      return { id, status: 'queued' };
    };
    app.dsh.getTask = async (tid) => {
      if (taskOutputs.has(tid)) {
        return { id: tid, status: 'completed', result: { output: taskOutputs.get(tid) } };
      }
      return { id: tid, status: 'running' };
    };
    app.dsh.getTaskEvents = async () => [];
    app.dsh.getTaskUsage = async () => null;
    app.dsh.getTaskArtifacts = async () => null;

    // Insert two parallel running non-collab agent messages in the same room (operator + guardian)
    const ts = new Date().toISOString();
    const opMsgId = 'msg-par-defer-op';
    const guardMsgId = 'msg-par-defer-guard';
    const insertStmt = app.db.db.prepare(`
      INSERT INTO agent_chat_messages (
        id, room_id, sender_type, sender_id, sender_name, role_id, subagent_seq,
        content, status, reply_to_msg_id, reply_quote_json, route_mode, route_reason,
        dsh_task_id, dsh_team, review_mode, traces_json, approval_json, review_card_json,
        usage_json, meta_json, created_at, updated_at
      ) VALUES (?, ?, 'agent', ?, ?, ?, 1, '正在思考中…', 'running', '', 'null', 'mention', 'test', ?, 0, '', '[]', 'null', 'null', 'null', ?, ?, ?)
    `);
    insertStmt.run(
      opMsgId,
      channelId,
      'operator',
      '运维专员',
      'operator',
      'tid-op-defer',
      JSON.stringify({ executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' }),
      ts,
      ts
    );
    insertStmt.run(
      guardMsgId,
      channelId,
      'guardian',
      '安全守卫',
      'guardian',
      'tid-guard-defer',
      JSON.stringify({ executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' }),
      ts,
      ts
    );

    // 1. Operator completes first with an @开发员 relay WHILE guardian is still running -> must be deferred (not dropped!)
    taskOutputs.set('tid-op-defer', '反代日志已定位完毕，下一步交给 @开发员 修复 trust proxy 配置。');
    const opSnapshot = {
      id: opMsgId,
      roomId: channelId,
      senderType: 'agent',
      roleId: 'operator',
      senderName: '运维专员',
      status: 'running',
      content: '正在思考中…',
      dshTaskId: 'tid-op-defer',
      dshTeam: false,
      traces: [],
      approval: null,
      reviewCard: null,
      usage: null,
      meta: { executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' },
    };
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [opSnapshot], { force: true });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(createdTasks.length, 0, 'relay must wait while sibling guardian is still running');

    // 2. Guardian finishes without any @mention -> deferred operator relay MUST automatically drain and dispatch @开发员!
    taskOutputs.set('tid-guard-defer', '安全基线检查通过，无风险。');
    const guardSnapshot = {
      id: guardMsgId,
      roomId: channelId,
      senderType: 'agent',
      roleId: 'guardian',
      senderName: '安全守卫',
      status: 'running',
      content: '正在思考中…',
      dshTaskId: 'tid-guard-defer',
      dshTeam: false,
      traces: [],
      approval: null,
      reviewCard: null,
      usage: null,
      meta: { executionMode: 'dsh_acp', modelUsed: 'antigravity/gemini-4-neon' },
    };
    await syncLiveRoomTasks(app.db, app.dsh, channelId, [guardSnapshot], { force: true });

    const devRelayMsg = await waitFor(async () => {
      const r = await sendHttp(port, {
        method: 'GET',
        path: `/api/agent-chat/rooms/${channelId}/messages`,
        headers: { Cookie: cookie },
      });
      return (r.json?.messages || []).find((m) => m.roleId === 'developer' && m.routeMode === 'agent_relay');
    });
    assert.ok(devRelayMsg, 'deferred @开发员 relay MUST drain and auto-dispatch once sibling completes');
    assert.equal(devRelayMsg.meta?.agentRelayFromMsgId, opMsgId);
  } finally {
    defaultCircuitBreaker.reset();
    await cleanupAgentChatTimers();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
