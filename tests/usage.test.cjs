const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const context = { URL };
vm.runInNewContext(fs.readFileSync('extension/usage.js', 'utf8'), context);
const usage = context.SuiyiUsage;
const plain = value => JSON.parse(JSON.stringify(value));
const config = (model, host = 'https://vendor.example/v1', apiKey = 'secret') => ({ model, baseUrl: host, apiKey });

test('English source words are counted without prompt metadata or numbers', () => {
  assert.equal(usage.countEnglishWords('Hello, welcome to the RAG course! 你好，世界 42'), 6);
  assert.equal(usage.countEnglishWords("It's retrieval-augmented generation."), 3);
  assert.equal(usage.countEnglishWords('你好，世界 123'), 0);
  assert.equal(usage.countEnglishWords(null), 0);
});

test('usage is aggregated by endpoint and model without retaining credentials', () => {
  let stats = usage.add(null, config('model-a'), { inputTokens: 10, outputTokens: 4, sourceWords: 4 }, 100);
  stats = usage.add(stats, config('model-a'), { inputTokens: 5, outputTokens: 2, sourceWords: 2 }, 200);
  stats = usage.add(stats, config('model-b'), { inputTokens: 7, outputTokens: 3, sourceWords: 5 }, 300);
  stats = usage.add(stats, config('model-a', 'https://other.example/v1'), { inputTokens: 1, outputTokens: 1, sourceWords: 1 }, 400);
  const rows = usage.rows(stats);
  assert.equal(rows.length, 3);
  assert.deepEqual(plain(rows.find(row => row.model === 'model-a' && row.endpoint === 'vendor.example')), {
    model: 'model-a', endpoint: 'vendor.example', inputTokens: 15, outputTokens: 6, sourceWords: 6, wordTokens: 21, updatedAt: 200, totalTokens: 21, averageTokensPerWord: 3.5
  });
  assert.deepEqual(plain(usage.totals(stats)), { inputTokens: 23, outputTokens: 10, totalTokens: 33, sourceWords: 12, wordTokens: 33, averageTokensPerWord: 2.75 });
  assert.doesNotMatch(JSON.stringify(stats), /secret/);
});

test('average tokens per word excludes historical token usage without word counts', () => {
  let stats = usage.add(null, config('model-a'), { inputTokens: 100, outputTokens: 20 }, 100);
  stats = usage.add(stats, config('model-a'), { inputTokens: 10, outputTokens: 2, sourceWords: 6 }, 200);
  const row = usage.rows(stats)[0];
  assert.equal(row.totalTokens, 132);
  assert.equal(row.sourceWords, 6);
  assert.equal(row.wordTokens, 12);
  assert.equal(row.averageTokensPerWord, 2);
  assert.equal(usage.totals(stats).averageTokensPerWord, 2);
  assert.equal(usage.rows(usage.add(null, config('model-a'), { inputTokens: 5, outputTokens: 1 }))[0].averageTokensPerWord, null);
});

test('zero or missing usage does not change totals and malformed stored data resets safely', () => {
  const empty = usage.add(null, config('model-a'), null);
  assert.deepEqual(plain(usage.totals(empty)), { inputTokens: 0, outputTokens: 0, totalTokens: 0, sourceWords: 0, wordTokens: 0, averageTokensPerWord: null });
  const stats = usage.add(empty, config('model-a'), { inputTokens: 0, outputTokens: 0 });
  assert.equal(Object.keys(stats.models).length, 0);
  assert.deepEqual(plain(usage.rows({ version: 99, models: { bad: {} } })), []);
  assert.deepEqual(usage.rows({ version: 1, models: { bad: { model: 'ok', inputTokens: -5, outputTokens: 2 } } })[0].inputTokens, 0);
});
