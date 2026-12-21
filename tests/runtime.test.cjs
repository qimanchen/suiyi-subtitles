const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(sendMessage) {
  const context = { chrome: { runtime: { sendMessage } } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/runtime.js', 'utf8'), context);
  let invalidations = 0;
  const runtime = context.SuiyiRuntime.connect(() => { invalidations++; });
  return { runtime, invalidations: () => invalidations };
}

test('synchronous extension context errors resolve once and stop later messages', async () => {
  let calls = 0;
  const { runtime, invalidations } = setup(() => {
    calls++;
    throw new Error('Extension context invalidated.');
  });
  const result = await runtime.sendMessage({ type: 'getSettings' });
  assert.equal(result.extensionInvalidated, true);
  assert.equal(invalidations(), 1);
  assert.equal(runtime.isInvalidated(), true);
  await runtime.sendMessage({ type: 'reportStatus' });
  assert.equal(calls, 1);
  assert.equal(invalidations(), 1);
});

test('asynchronous extension context errors also invalidate the connection', async () => {
  const { runtime, invalidations } = setup(async () => {
    throw new Error('Extension context invalidated.');
  });
  const result = await runtime.sendMessage({ type: 'translate' });
  assert.equal(result.extensionInvalidated, true);
  assert.equal(invalidations(), 1);
});

test('other runtime errors are rejected without invalidating the connection', async () => {
  const failure = new Error('Could not establish connection.');
  const { runtime, invalidations } = setup(() => { throw failure; });
  await assert.rejects(runtime.sendMessage({ type: 'getSettings' }), error => error === failure);
  assert.equal(runtime.isInvalidated(), false);
  assert.equal(invalidations(), 0);
});
