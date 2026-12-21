const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const context = { URL, AbortSignal };
vm.runInNewContext(fs.readFileSync('extension/models.js', 'utf8'), context);
const models = context.SuiyiModels;
const base = { protocol: 'openai', baseUrl: 'https://vendor.example/v1/', apiKey: 'secret', model: 'custom-model', targetLanguage: 'Chinese' };
const plain = value => JSON.parse(JSON.stringify(value));

test('custom vendors use a standard chat request, no Qwen-specific parameters', () => {
  const call = models.request(base, 'Hello');
  assert.equal(call.url, 'https://vendor.example/v1/chat/completions');
  assert.equal(call.headers.Authorization, 'Bearer secret');
  assert.equal(call.body.model, 'custom-model');
  assert.equal(call.body.messages[1].content, 'Hello');
  assert.equal(call.body.translation_options, undefined);
  assert.equal(models.request({ ...base, baseUrl: call.url }, 'Hello').url, call.url);
});
test('Volcengine and Zhipu use thinking.type, defaulting to enabled', () => {
  for (const presetId of ['volcengine', 'zhipu']) {
    const preset = models.presets[presetId];
    const config = models.normalize({ ...base, ...preset, model: 'test-model', presetId });
    assert.equal(config.enableThinking, true);
    assert.equal(models.request(config, 'Hello').body.thinking.type, 'enabled');
    assert.equal(models.request({ ...config, enableThinking: false }, 'Hello').body.thinking.type, 'disabled');
  }
});
test('OpenAI-compatible vendors only send thinking controls when explicitly configured', () => {
  assert.equal(models.request(base, 'Hello').body.thinking, undefined);
  const config = { ...base, thinkingStyle: 'type' };
  assert.equal(models.request(config, 'Hello').body.thinking.type, 'enabled');
  assert.equal(models.request({ ...config, enableThinking: false }, 'Hello').body.thinking.type, 'disabled');
  assert.throws(() => models.normalize({ ...base, thinkingStyle: 'unknown' }), /思考参数格式/);
});
test('Claude and Gemini use their native authentication and response shapes', async () => {
  for (const [protocol, response, header, suffix] of [
    ['anthropic', { content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: '你好' }] }, 'x-api-key', '/messages'],
    ['gemini', { candidates: [{ content: { parts: [{ thought: true, text: 'private' }, { text: '你好' }] } }] }, 'x-goog-api-key', '/models/custom-model:generateContent']
  ]) {
    const config = { ...base, protocol };
    const translated = await models.translate(config, 'Hello', async (url, options) => {
      assert.ok(url.endsWith(suffix));
      assert.equal(options.headers[header], 'secret');
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.redirect, 'error');
      return { ok: true, json: async () => response };
    });
    assert.equal(translated, '你好');
  }
});
test('local compatible server can omit credentials and preserves its port', () => {
  const config = { ...base, baseUrl: 'http://localhost:11434/v1', apiKey: '', useApiKey: false };
  const call = models.request(config, 'Hello');
  assert.equal(call.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(call.headers.Authorization, undefined);
  assert.equal(models.permissionOrigin(config), 'http://localhost/*');
  assert.throws(() => models.normalize({ ...config, baseUrl: 'https://cloud.example/v1' }), /仅支持本机/);
});
test('old settings migrate without changing the original model or key', () => {
  const migrated = models.readConfig({ apiKey: 'old-key', model: 'qwen-mt-turbo' });
  assert.equal(migrated.protocol, 'qwen-mt');
  assert.equal(migrated.apiKey, 'old-key');
  assert.equal(models.request(migrated, 'Hello').body.translation_options.target_lang, 'Chinese');
});
test('invalid destinations and missing model credentials fail before networking', () => {
  for (const baseUrl of ['http://cloud.example/v1', 'https://name:password@cloud.example/v1', 'https://cloud.example/v1?key=secret', 'file:///tmp/key']) {
    assert.throws(() => models.normalize({ ...base, baseUrl }));
  }
  assert.throws(() => models.normalize({ ...base, apiKey: '' }), /API Key/);
  assert.throws(() => models.normalize({ ...base, model: '' }), /模型 ID/);
});
test('truncated output is never accepted as a successful subtitle', () => {
  assert.throws(() => models.parse(base, { choices: [{ finish_reason: 'length', message: { content: '半句' } }] }), /截断/);
  assert.throws(() => models.parse(base, { choices: [{ message: { reasoning_content: 'reasoning only' } }] }), /未返回译文/);
});
test('API failures produce actionable errors without echoing response secrets', async () => {
  await assert.rejects(models.translate(base, 'Hello', async () => ({ ok: false, status: 401, json: async () => ({ message: 'secret' }) })), /401.*API Key/);
});

test('RAG terminology reaches every protocol without changing the subtitle being translated', () => {
  const text = "There's lots more to learn about retrievers.";
  const context = { title: 'A conversation', path: '/courses/retrieval-augmented-generation/lesson/intro' };
  for (const protocol of ['openai', 'anthropic', 'gemini', 'qwen-mt']) {
    const { body } = models.request({ ...base, protocol }, text, context);
    if (protocol === 'qwen-mt') {
      assert.equal(body.messages.length, 1);
      assert.equal(body.messages[0].content, text);
      assert.match(body.translation_options.domains, /retrieval-augmented generation/);
      assert.equal(body.translation_options.terms.find(term => term.source === 'retrievers').target, '检索器');
    } else {
      const system = body.system || body.systemInstruction?.parts[0].text || body.messages[0].content;
      assert.match(system, /检索器/);
      assert.match(system, /Translate only the subtitle/);
    }
  }
});

test('terminology is domain and target-language scoped; cache separates domains and old translations', () => {
  const text = 'We love retrievers.';
  const dog = { title: 'Golden retrievers: dog training' };
  const rag = { title: 'RAG overview' };
  const config = { ...base, protocol: 'qwen-mt' };
  assert.equal(models.request(config, text, dog).body.translation_options.terms, undefined);
  assert.equal(models.request({ ...config, targetLanguage: 'Japanese' }, text, rag).body.translation_options.terms, undefined);
  assert.notEqual(models.cacheIdentity(base, text, dog), models.cacheIdentity(base, text, rag));
  assert.equal(JSON.parse(models.cacheIdentity(base, text, rag))[0], 4);
  assert.equal(models.request(config, text, { title: 'x'.repeat(10000) }).body.translation_options.domains.length < 1100, true);
});

test('thinking settings separate caches while missing and explicitly enabled share an identity', () => {
  const config = { ...base, thinkingStyle: 'type' };
  assert.equal(models.cacheIdentity(base, 'Hello'), models.cacheIdentity({ ...base, enableThinking: true }, 'Hello'));
  assert.notEqual(models.cacheIdentity(config, 'Hello'), models.cacheIdentity({ ...config, enableThinking: false }, 'Hello'));
});

test('provider usage is normalized across OpenAI, Claude and Gemini responses', () => {
  assert.deepEqual(plain(models.extractUsage('openai', { usage: { prompt_tokens: 12, completion_tokens: 3 } })), { inputTokens: 12, outputTokens: 3 });
  assert.deepEqual(plain(models.extractUsage('qwen-mt', { usage: { input_tokens: 8, output_tokens: 2 } })), { inputTokens: 8, outputTokens: 2 });
  assert.deepEqual(plain(models.extractUsage('anthropic', { usage: { input_tokens: 5, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 4 } })), { inputTokens: 55, outputTokens: 4 });
  assert.deepEqual(plain(models.extractUsage('gemini', { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 6, thoughtsTokenCount: 4, totalTokenCount: 20 } })), { inputTokens: 10, outputTokens: 10 });
  assert.deepEqual(plain(models.extractUsage('gemini', { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 6, thoughtsTokenCount: 4 } })), { inputTokens: 10, outputTokens: 10 });
  assert.equal(models.extractUsage('openai', {}), null);
  assert.equal(models.extractUsage('openai', { usage: { prompt_tokens: '12' } }), null);
});

test('successful translation reports provider usage once for billing aggregation', async () => {
  let reported;
  const result = await models.translate(base, 'Hello', async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '你好' } }], usage: { prompt_tokens: 11, completion_tokens: 7 } }) }), {}, async usage => { reported = usage; });
  assert.equal(result, '你好');
  assert.deepEqual(plain(reported), { inputTokens: 11, outputTokens: 7 });
});

test('source anchor alignment validates numbered JSON and uses the same model protocol', async () => {
  const anchors = ['First source clause,', 'second source clause.'];
  let requestBody;
  const result = await models.align(base, 'First source clause, second source clause.', ['第一段', '第二段'], async (url, options) => {
    requestBody = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '```json\n' + JSON.stringify({ anchors: anchors.map(source_part => ({ source_part })) }) + '\n```' } }] }) };
  });
  assert.deepEqual(plain(result), anchors);
  assert.match(requestBody.messages[0].content, /VERBATIM/);
  assert.match(requestBody.messages[1].content, /First source clause/);
  assert.deepEqual(plain(models.parseAlignmentResponse(JSON.stringify({ anchors: [{ source_part_1: 'A', source_part_2: 'B' }] }), 2)), ['A', 'B']);
  assert.throws(() => models.parseAlignmentResponse(JSON.stringify({ anchors: [{ source_part: 'A' }] }), 2), /片段数量/);
  assert.throws(() => models.parseAlignmentResponse('not json', 2));
  assert.notEqual(models.alignmentCacheIdentity(base, 'source', ['A', 'B']), models.alignmentCacheIdentity(base, 'source', ['A', 'C']));
  await assert.rejects(models.align({ ...base, protocol: 'qwen-mt' }, 'source', ['A', 'B'], async () => { throw new Error('must not fetch'); }), /专用接口/);
});

test('transient model failures are retryable but invalid configuration is not', async () => {
  for (const status of [401, 403, 404, 408, 429, 500, 503]) {
    await assert.rejects(models.translate(base, 'Hello', async () => ({ ok: false, status })), error => error.retryable === ([408, 429, 500, 503].includes(status)));
  }
  await assert.rejects(models.translate(base, 'Hello', async () => { throw new TypeError('network'); }), error => error.retryable === true);
  await assert.rejects(models.translate(base, 'Hello', async () => { throw Object.assign(new Error(), { name: 'TimeoutError' }); }), error => error.retryable === true);
  await assert.rejects(models.translate(base, 'Hello', async () => ({ ok: true, json: async () => { throw Object.assign(new Error(), { name: 'AbortError' }); } })), error => error.retryable === true);
});
