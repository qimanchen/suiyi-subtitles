const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const context = { URL };
vm.runInNewContext(fs.readFileSync('extension/usage.js', 'utf8'), context);
const usage = context.SuiyiUsage;
const plain = value => JSON.parse(JSON.stringify(value));
const config = (model, host = 'https://vendor.example/v1', apiKey = 'secret') => ({ model, baseUrl: host, apiKey });

test('usage is aggregated by endpoint and model without retaining credentials', () => {
  let stats = usage.add(null, config('model-a'), { inputTokens: 10, outputTokens: 4 }, 100);
  stats = usage.add(stats, config('model-a'), { inputTokens: 5, outputTokens: 2 }, 200);
  stats = usage.add(stats, config('model-b'), { inputTokens: 7, outputTokens: 3 }, 300);
  stats = usage.add(stats, config('model-a', 'https://other.example/v1'), { inputTokens: 1, outputTokens: 1 }, 400);
  const rows = usage.rows(stats);
  assert.equal(rows.length, 3);
  assert.deepEqual(plain(rows.find(row => row.model === 'model-a' && row.endpoint === 'vendor.example')), {
    model: 'model-a', endpoint: 'vendor.example', inputTokens: 15, outputTokens: 6, updatedAt: 200, totalTokens: 21
  });
  assert.deepEqual(plain(usage.totals(stats)), { inputTokens: 23, outputTokens: 10, totalTokens: 33 });
  assert.doesNotMatch(JSON.stringify(stats), /secret/);
});

test('zero or missing usage does not change totals and malformed stored data resets safely', () => {
  const empty = usage.add(null, config('model-a'), null);
  assert.deepEqual(plain(usage.totals(empty)), { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  const stats = usage.add(empty, config('model-a'), { inputTokens: 0, outputTokens: 0 });
  assert.equal(Object.keys(stats.models).length, 0);
  assert.deepEqual(plain(usage.rows({ version: 99, models: { bad: {} } })), []);
  assert.deepEqual(usage.rows({ version: 1, models: { bad: { model: 'ok', inputTokens: -5, outputTokens: 2 } } })[0].inputTokens, 0);
});
