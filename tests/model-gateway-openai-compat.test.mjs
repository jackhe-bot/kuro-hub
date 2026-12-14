import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  createOpenAiCompatGatewayHandler,
  createStandaloneOpenAiCompatServer,
} from '../server/lib/model-gateway/openai-compat-server.mjs';

function createMockModelGateway(overrides = {}) {
  const calls = {
    listProviders: [],
    chatCompletion: [],
    streamCompletion: [],
  };

  const defaultProviders = [
    {
      id: 'prov_openai_primary',
      name: 'OpenAI Primary',
      presetId: 'openai',
      enabled: true,
      protocol: 'openai-chat',
      createdAt: '2026-01-01T00:00:00.000Z',
      models: [
        {
          id: 'mdl_1',
          modelId: 'gpt-4o',
          enabled: true,
          contextWindow: 128000,
          createdAt: '2026-01-02T00:00:00.000Z',
        },
        {
          id: 'mdl_2',
          modelId: 'gpt-4o-disabled',
          enabled: false,
          contextWindow: 128000,
        },
      ],
    },
    {
      id: 'prov_disabled',
      name: 'Disabled Provider',
      presetId: 'anthropic',
      enabled: false,
      protocol: 'anthropic-messages',
      models: [
        {
          id: 'mdl_3',
          modelId: 'claude-disabled',
          enabled: true,
          contextWindow: 200000,
        },
      ],
    },
    {
      id: 'prov_anthropic_secondary',
      name: 'Anthropic Secondary',
      presetId: 'anthropic',
      enabled: true,
      protocol: 'anthropic-messages',
      createdAt: '2026-01-03T00:00:00.000Z',
      models: [
        // Duplicate modelId should be deduplicated in favor of higher-priority prov_openai_primary
        {
          id: 'mdl_4',
          modelId: 'gpt-4o',
          enabled: true,
          contextWindow: 64000,
        },
        {
          id: 'mdl_5',
          modelId: 'claude-sonnet-4-5',
          enabled: true,
          contextWindow: 200000,
        },
      ],
    },
  ];

  const gateway = {
    calls,
    listProviders(opts) {
      calls.listProviders.push(opts);
      if (overrides.listProviders) return overrides.listProviders(opts);
      return opts?.includeDisabled === false
        ? defaultProviders.filter((p) => p.enabled)
        : defaultProviders;
    },
    async chatCompletion(req) {
      calls.chatCompletion.push(req);
      if (overrides.chatCompletion) return overrides.chatCompletion(req);
      return {
        content: 'Hello from Kuro Hub!',
        reasoning: 'Analyzed prompt carefully.',
        toolCalls: [],
        finishReason: 'stop',
        model: req.model,
        usage: {
          promptTokens: 18,
          completionTokens: 7,
          totalTokens: 25,
        },
      };
    },
    async streamCompletion(req, onChunk) {
      calls.streamCompletion.push(req);
      if (overrides.streamCompletion) return overrides.streamCompletion(req, onChunk);
      onChunk({ type: 'reasoning', delta: 'Thinking... ' });
      onChunk({ type: 'content', delta: 'Hello ' });
      onChunk({ type: 'content', delta: 'stream!' });
      onChunk({
        type: 'usage',
        usage: { promptTokens: 11, completionTokens: 4, totalTokens: 15 },
      });
      return {
        content: 'Hello stream!',
        reasoning: 'Thinking... ',
        toolCalls: [],
        finishReason: 'stop',
        model: req.model,
        usage: {
          promptTokens: 11,
          completionTokens: 4,
          totalTokens: 15,
        },
      };
    },
  };

  return gateway;
}

async function startEphemeralHandler(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    });
  return { baseUrl, close };
}

function parseSseFrames(rawText) {
  const frames = [];
  const blocks = rawText.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = null;
    const dataLines = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    const rawData = dataLines.join('\n');
    let json = null;
    if (rawData && rawData !== '[DONE]') {
      json = JSON.parse(rawData);
    }
    frames.push({ event, rawData, json });
  }
  return frames;
}

test('Auth rejection (401 on missing/wrong key), x-api-key support, and public health probes', async () => {
  const mockGateway = createMockModelGateway();
  const handler = createOpenAiCompatGatewayHandler({
    modelGateway: mockGateway,
    getApiKeys: () => ['sk-kuro-secret-1', 'sk-kuro-secret-2'],
    allowUnauthenticated: false,
  });
  const { baseUrl, close } = await startEphemeralHandler(handler);

  try {
    // Public /health/liveliness (LiteLLM drop-in)
    const liveRes = await fetch(`${baseUrl}/health/liveliness`);
    assert.equal(liveRes.status, 200);
    assert.equal(await liveRes.text(), "I'm alive!");

    // Public /health
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, service: 'kuro-model-gateway' });

    // Missing Authorization -> 401 OpenAI format
    const noAuthRes = await fetch(`${baseUrl}/v1/models`);
    assert.equal(noAuthRes.status, 401);
    assert.deepEqual(await noAuthRes.json(), {
      error: {
        message: 'Invalid API key',
        type: 'authentication_error',
        code: 'invalid_api_key',
      },
    });

    // Wrong Bearer token -> 401
    const badAuthRes = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: 'Bearer sk-wrong-key' },
    });
    assert.equal(badAuthRes.status, 401);
    const badJson = await badAuthRes.json();
    assert.equal(badJson.error.type, 'authentication_error');
    assert.equal(badJson.error.code, 'invalid_api_key');

    // Valid Bearer token -> 200
    const okBearerRes = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: 'Bearer sk-kuro-secret-1' },
    });
    assert.equal(okBearerRes.status, 200);

    // Valid x-api-key header -> 200
    const okHeaderRes = await fetch(`${baseUrl}/v1/models`, {
      headers: { 'x-api-key': 'sk-kuro-secret-2' },
    });
    assert.equal(okHeaderRes.status, 200);
  } finally {
    await close();
  }
});

test('GET /v1/models and GET /models return enabled, deduplicated OpenAI model list', async () => {
  const mockGateway = createMockModelGateway();
  const handler = createOpenAiCompatGatewayHandler({
    modelGateway: mockGateway,
    getApiKeys: () => ['sk-valid'],
  });
  const { baseUrl, close } = await startEphemeralHandler(handler);

  try {
    const res = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: 'Bearer sk-valid' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.object, 'list');
    assert.equal(body.data.length, 2);

    // Priority order preserved and duplicate gpt-4o kept from prov_openai_primary
    assert.equal(body.data[0].id, 'gpt-4o');
    assert.equal(body.data[0].object, 'model');
    assert.equal(body.data[0].owned_by, 'openai');
    assert.equal(body.data[0].provider_id, 'prov_openai_primary');
    assert.equal(body.data[0].protocol, 'openai-chat');
    assert.equal(body.data[0].context_window, 128000);
    assert.equal(typeof body.data[0].created, 'number');

    assert.equal(body.data[1].id, 'claude-sonnet-4-5');
    assert.equal(body.data[1].owned_by, 'anthropic');
    assert.equal(body.data[1].provider_id, 'prov_anthropic_secondary');
    assert.equal(body.data[1].protocol, 'anthropic-messages');
    assert.equal(body.data[1].context_window, 200000);

    // /models alias returns same data
    const aliasRes = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: 'Bearer sk-valid' },
    });
    assert.equal(aliasRes.status, 200);
    const aliasBody = await aliasRes.json();
    assert.deepEqual(
      aliasBody.data.map((m) => m.id),
      ['gpt-4o', 'claude-sonnet-4-5']
    );
  } finally {
    await close();
  }
});

test('POST /v1/chat/completions non-streaming JSON (content, reasoning, tool_calls, params forwarding)', async () => {
  const mockGateway = createMockModelGateway({
    async chatCompletion(req) {
      return {
        content: 'Checking weather now.',
        reasoning: 'User asked for weather.',
        toolCalls: [
          {
            id: 'call_weather_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Tokyo"}' },
          },
        ],
        finishReason: 'tool_calls',
        model: req.model,
        usage: { promptTokens: 21, completionTokens: 9, totalTokens: 30 },
      };
    },
  });

  const handler = createOpenAiCompatGatewayHandler({
    modelGateway: mockGateway,
    allowUnauthenticated: true,
  });
  const { baseUrl, close } = await startEphemeralHandler(handler);

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Weather in Tokyo?' }],
        temperature: 0.3,
        max_completion_tokens: 512,
        reasoning_effort: 'medium',
        stop: ['END'],
        tools: [{ type: 'function', function: { name: 'get_weather', parameters: {} } }],
        tool_choice: 'auto',
      }),
    });

    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.id.startsWith('chatcmpl-'));
    assert.equal(json.object, 'chat.completion');
    assert.equal(json.model, 'gpt-4o');
    assert.equal(json.choices.length, 1);
    assert.equal(json.choices[0].index, 0);
    assert.equal(json.choices[0].finish_reason, 'tool_calls');
    assert.equal(json.choices[0].message.role, 'assistant');
    assert.equal(json.choices[0].message.content, 'Checking weather now.');
    assert.equal(json.choices[0].message.reasoning_content, 'User asked for weather.');
    assert.equal(json.choices[0].message.tool_calls.length, 1);
    assert.equal(json.choices[0].message.tool_calls[0].id, 'call_weather_1');
    assert.deepEqual(json.usage, {
      prompt_tokens: 21,
      completion_tokens: 9,
      total_tokens: 30,
    });

    // Verify forwarded parameters
    assert.equal(mockGateway.calls.chatCompletion.length, 1);
    const forwarded = mockGateway.calls.chatCompletion[0];
    assert.equal(forwarded.model, 'gpt-4o');
    assert.equal(forwarded.temperature, 0.3);
    assert.equal(forwarded.maxTokens, 512);
    assert.equal(forwarded.reasoningEffort, 'medium');
    assert.deepEqual(forwarded.stop, ['END']);
    assert.equal(forwarded.toolChoice, 'auto');
    assert.ok(forwarded.signal instanceof AbortSignal);
  } finally {
    await close();
  }
});

test('POST /v1/chat/completions streaming SSE emits chat.completion.chunk frames, usage, and [DONE]', async () => {
  const mockGateway = createMockModelGateway({
    async streamCompletion(req, onChunk) {
      onChunk({ type: 'reasoning', delta: 'Step 1. ' });
      onChunk({ type: 'content', delta: 'Hello ' });
      onChunk({ type: 'content', delta: 'world!' });
      onChunk({
        type: 'tool_call',
        index: 0,
        id: 'call_abc',
        name: 'ping',
        arguments: '{"host":"1.1.1.1"}',
      });
      onChunk({
        type: 'usage',
        usage: { promptTokens: 14, completionTokens: 6, totalTokens: 20 },
      });
      return {
        content: 'Hello world!',
        reasoning: 'Step 1. ',
        toolCalls: [],
        finishReason: 'tool_calls',
        model: req.model,
        usage: { promptTokens: 14, completionTokens: 6, totalTokens: 20 },
      };
    },
  });

  const handler = createOpenAiCompatGatewayHandler({
    modelGateway: mockGateway,
    allowUnauthenticated: true,
  });
  const { baseUrl, close } = await startEphemeralHandler(handler);

  try {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Hi' }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/i);
    const raw = await res.text();
    const frames = parseSseFrames(raw);

    assert.equal(frames[frames.length - 1].rawData, '[DONE]');

    const jsonFrames = frames.filter((f) => f.json).map((f) => f.json);
    assert.ok(jsonFrames.every((f) => f.object === 'chat.completion.chunk'));

    const reasoningText = jsonFrames
      .map((f) => f.choices?.[0]?.delta?.reasoning_content || '')
      .join('');
    const contentText = jsonFrames
      .map((f) => f.choices?.[0]?.delta?.content || '')
      .join('');
    assert.equal(reasoningText, 'Step 1. ');
    assert.equal(contentText, 'Hello world!');

    const toolChunk = jsonFrames.find((f) => f.choices?.[0]?.delta?.tool_calls?.length);
    assert.ok(toolChunk);
    assert.equal(toolChunk.choices[0].delta.tool_calls[0].id, 'call_abc');
    assert.equal(toolChunk.choices[0].delta.tool_calls[0].function.name, 'ping');

    const finishChunk = jsonFrames.find((f) => f.choices?.[0]?.finish_reason === 'tool_calls');
    assert.ok(finishChunk);

    const usageChunk = jsonFrames.find((f) => f.usage);
    assert.ok(usageChunk);
    assert.deepEqual(usageChunk.usage, {
      prompt_tokens: 14,
      completion_tokens: 6,
      total_tokens: 20,
    });
  } finally {
    await close();
  }
});

test('POST /v1/responses non-streaming JSON normalizes instructions + input items and returns response format', async () => {
  const mockGateway = createMockModelGateway();
  const handler = createOpenAiCompatGatewayHandler({
    modelGateway: mockGateway,
    allowUnauthenticated: true,
  });
  const { baseUrl, close } = await startEphemeralHandler(handler);

  try {
    // 1) Array input with instructions + reasoning effort
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o',
        instructions: 'Be concise.',
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'What is 2+2?' }] },
          { role: 'assistant', content: '4' },
          { role: 'user', content: 'And +1?' },
        ],
        reasoning: { effort: 'high' },
        max_output_tokens: 256,
        temperature: 0.2,
      }),
    });

    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(json.id.startsWith('resp_'));
    assert.equal(json.object, 'response');
    assert.equal(json.status, 'completed');
    assert.equal(json.model, 'gpt-4o');
    assert.equal(json.output_text, 'Hello from Kuro Hub!');
    const msgOutput = json.output.find((item) => item.type === 'message');
    assert.ok(msgOutput);
    assert.equal(msgOutput.role, 'assistant');
    assert.equal(msgOutput.status, 'completed');
    assert.deepEqual(msgOutput.content, [{ type: 'output_text', text: 'Hello from Kuro Hub!' }]);
    assert.deepEqual(json.usage, {
      input_tokens: 18,
      output_tokens: 7,
      total_tokens: 25,
    });

    // Verify normalized messages passed to modelGateway
    const forwarded = mockGateway.calls.chatCompletion[0];
    assert.equal(forwarded.reasoningEffort, 'high');
    assert.equal(forwarded.maxTokens, 256);
    assert.equal(forwarded.temperature, 0.2);
    assert.deepEqual(forwarded.messages, [
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'What is 2+2?' },
      { role: 'assistant', content: '4' },
      { role: 'user', content: 'And +1?' },
    ]);

    // 2) Plain string input
    const res2 = await fetch(`${baseUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o',
        input: 'Quick hello',
      }),
    });
    assert.equal(res2.status, 200);
    assert.deepEqual(mockGateway.calls.chatCompletion[1].messages, [
      { role: 'user', content: 'Quick hello' },
    ]);
  } finally {
    await close();
  }
});

test('POST /v1/responses streaming SSE emits response.created, deltas, output_text.done, and response.completed', async () => {
  const mockGateway = createMockModelGateway();
  const handler = createOpenAiCompatGatewayHandler({
    modelGateway: mockGateway,
    allowUnauthenticated: true,
  });
  const { baseUrl, close } = await startEphemeralHandler(handler);

  try {
    const res = await fetch(`${baseUrl}/v1/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o',
        instructions: 'Stream politely.',
        input: 'Say hi',
        stream: true,
      }),
    });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/i);
    const frames = parseSseFrames(await res.text());
    const events = frames.map((f) => f.event);

    assert.equal(events[0], 'response.created');
    assert.ok(events.includes('response.reasoning_summary_text.delta'));
    assert.ok(events.includes('response.output_text.delta'));
    assert.ok(events.includes('response.output_text.done'));
    assert.equal(events[events.length - 1], 'response.completed');

    const deltaText = frames
      .filter((f) => f.event === 'response.output_text.delta')
      .map((f) => f.json.delta)
      .join('');
    assert.equal(deltaText, 'Hello stream!');

    const reasoningDelta = frames
      .filter((f) => f.event === 'response.reasoning_summary_text.delta')
      .map((f) => f.json.delta)
      .join('');
    assert.equal(reasoningDelta, 'Thinking... ');

    const doneFrame = frames.find((f) => f.event === 'response.output_text.done');
    assert.equal(doneFrame.json.text, 'Hello stream!');

    const completedFrame = frames.find((f) => f.event === 'response.completed');
    assert.equal(completedFrame.json.response.object, 'response');
    assert.equal(completedFrame.json.response.status, 'completed');
    assert.equal(completedFrame.json.response.output_text, 'Hello stream!');
    assert.deepEqual(completedFrame.json.response.usage, {
      input_tokens: 11,
      output_tokens: 4,
      total_tokens: 15,
    });
  } finally {
    await close();
  }
});

test('OpenAI-compatible error formatting on 400, 404, 429, 503', async () => {
  const mockGateway = createMockModelGateway({
    async chatCompletion(req) {
      if (req.model === 'rate-limited') {
        const err = new Error('Too many requests');
        err.statusCode = 429;
        throw err;
      }
      if (req.model === 'unavailable') {
        const err = new Error('No enabled providers');
        err.statusCode = 503;
        throw err;
      }
      return { content: 'ok', model: req.model, usage: {} };
    },
  });

  const handler = createOpenAiCompatGatewayHandler({
    modelGateway: mockGateway,
    allowUnauthenticated: true,
  });
  const { baseUrl, close } = await startEphemeralHandler(handler);

  try {
    // 400 invalid JSON
    const badJsonRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    assert.equal(badJsonRes.status, 400);
    const badJson = await badJsonRes.json();
    assert.equal(badJson.error.type, 'invalid_request_error');
    assert.equal(badJson.error.code, 'invalid_json');

    // 404 unknown route
    const notFoundRes = await fetch(`${baseUrl}/v1/unknown`);
    assert.equal(notFoundRes.status, 404);
    const notFound = await notFoundRes.json();
    assert.equal(notFound.error.type, 'not_found_error');

    // 429 upstream rate limit
    const rateRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'rate-limited', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(rateRes.status, 429);
    const rateJson = await rateRes.json();
    assert.equal(rateJson.error.type, 'rate_limit_error');
    assert.equal(rateJson.error.message, 'Too many requests');

    // 503 service unavailable
    const unavailRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'unavailable', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(unavailRes.status, 503);
    const unavailJson = await unavailRes.json();
    assert.equal(unavailJson.error.type, 'service_unavailable_error');
  } finally {
    await close();
  }
});

test('createStandaloneOpenAiCompatServer lifecycle (start, live HTTP requests, status, stop)', async () => {
  const mockGateway = createMockModelGateway();
  const standalone = createStandaloneOpenAiCompatServer({
    modelGateway: mockGateway,
    host: '127.0.0.1',
    port: 0,
    tlsCertPath: '/nonexistent/cert.pem',
    tlsKeyPath: '/nonexistent/key.pem',
    getApiKeys: () => ['sk-standalone-test'],
    allowUnauthenticated: false,
  });

  assert.deepEqual(standalone.getStatus(), {
    running: false,
    protocol: 'http',
    host: '127.0.0.1',
    port: 0,
    tls: false,
  });

  const started = await standalone.start();
  try {
    assert.equal(started.running, true);
    assert.equal(started.protocol, 'http');
    assert.equal(started.tls, false);
    assert.ok(started.port > 0);
    assert.deepEqual(standalone.getStatus(), started);

    const baseUrl = `http://127.0.0.1:${started.port}`;

    // Health check works without auth
    const healthRes = await fetch(`${baseUrl}/health/liveliness`);
    assert.equal(healthRes.status, 200);
    assert.equal(await healthRes.text(), "I'm alive!");

    // Models endpoint works with Bearer key
    const modelsRes = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: 'Bearer sk-standalone-test' },
    });
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    assert.equal(modelsJson.object, 'list');
    assert.equal(modelsJson.data.length, 2);

    // Chat completion works end-to-end
    const chatRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer sk-standalone-test',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Ping' }],
      }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.choices[0].message.content, 'Hello from Kuro Hub!');
  } finally {
    const stopped = await standalone.stop();
    assert.equal(stopped.running, false);
    assert.equal(standalone.getStatus().running, false);
  }
});

test('Registry transport priority (OAuth > Direct > Gateway > Local > ACP) & upstreamModelId alias mapping', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createModelGatewayManager } = await import('../server/lib/model-gateway/registry.mjs');

  const sqlite = new DatabaseSync(':memory:');
  const gw = createModelGatewayManager({ db: sqlite });

  // Register ACP bridge first (lower sort_order) and OAuth second — OAuth MUST still win!
  const acp = gw.upsertProvider({
    id: 'prov_acp',
    name: 'CLI ACP Bridge',
    presetId: 'cli-acp-bridge',
    protocol: 'openai-chat',
    baseUrl: 'http://127.0.0.1:4419/v1',
    apiKey: 'sk-acp-key',
    sortOrder: 1,
    seedPresetModels: false,
  });
  gw.upsertCatalogModel(acp.id, {
    modelId: 'antigravity/gemini-4-hydrogen',
    upstreamModelId: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
  });
  gw.upsertCatalogModel(acp.id, {
    modelId: 'shared-model',
    upstreamModelId: 'acp-shared',
  });

  const direct = gw.upsertProvider({
    id: 'prov_direct',
    name: 'DeepSeek Direct',
    presetId: 'deepseek',
    protocol: 'openai-chat',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-direct-key',
    sortOrder: 50,
    seedPresetModels: false,
  });
  gw.upsertCatalogModel(direct.id, { modelId: 'shared-model', upstreamModelId: 'ds-shared' });

  // Fake valid-shaped Codex OAuth bundle
  const fakePayload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 3600,
      'https://api.openai.com/auth': { chatgpt_account_id: 'acc_test_1234', chatgpt_plan_type: 'plus' },
    })
  ).toString('base64url');
  const fakeJwt = `eyJhbGciOiJSUzI1NiJ9.${fakePayload}.sig`;
  const oauth = gw.upsertProvider({
    id: 'prov_oauth',
    name: 'Codex OAuth',
    presetId: 'openai-codex-oauth',
    protocol: 'openai-codex-oauth',
    baseUrl: 'https://chatgpt.com/backend-api/codex/responses',
    authBundle: {
      access_token: fakeJwt,
      refresh_token: 'rt_test_token',
      account_id: 'acc_test_1234',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    },
    sortOrder: 100,
    seedPresetModels: false,
  });
  gw.upsertCatalogModel(oauth.id, { modelId: 'shared-model', upstreamModelId: 'codex-shared' });

  // Verify transport priority order: OAuth > Direct > ACP
  const resolvedShared = gw.resolveTarget({ modelId: 'shared-model' });
  assert.deepEqual(
    resolvedShared.candidates.map((c) => c.provider.id),
    ['prov_oauth', 'prov_direct', 'prov_acp']
  );
  assert.equal(resolvedShared.candidates[0].upstreamModelId, 'codex-shared');

  // Verify upstreamModelId alias mapping for ACP model
  const resolvedAgy = gw.resolveTarget({ modelId: 'antigravity/gemini-4-hydrogen' });
  assert.equal(resolvedAgy.candidates[0].provider.id, 'prov_acp');
  assert.equal(resolvedAgy.candidates[0].modelId, 'antigravity/gemini-4-hydrogen');
  assert.equal(resolvedAgy.candidates[0].upstreamModelId, 'gemini-4-hydrogen');

  // Verify compat key rotation & retrieval
  assert.equal(gw.getCompatKeyInfo().configured, false);
  const rotated = gw.rotateCompatApiKey();
  assert.match(rotated.apiKey, /^sk-kuro-[0-9a-f]{40}$/);
  assert.equal(gw.getCompatKeyInfo().configured, true);
  assert.ok(gw.getCompatApiKeys().includes(rotated.apiKey));

  sqlite.close();
});
