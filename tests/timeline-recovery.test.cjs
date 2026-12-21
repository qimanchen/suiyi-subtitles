const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup() {
  const source = fs.readFileSync('extension/content.js', 'utf8');
  const start = source.indexOf('  function requestTimeline(');
  const end = source.indexOf('  function prepareRestore()');
  let now = 1;
  const loads = [];
  const context = {
    Date: { now: () => now },
    location: { href: 'https://learn.deeplearning.ai/lesson/one' },
    document: { hidden: false },
    adapter: {
      state: 'idle',
      load(url) {
        loads.push(url);
        this.state = 'loading';
        return Promise.resolve().then(() => { this.state = this.failNext ? 'error' : 'ready'; });
      }
    },
    recordVideo() {}
  };
  vm.createContext(context);
  vm.runInContext('let loadedUrl = "", loadAttempts = 0, lastLoadAt = 0;\n' + source.slice(start, end) + '\nglobalThis.api = { requestTimeline, retryTimeline, setUrl: url => { location.href = url; }, state: () => ({ loadedUrl, loadAttempts, adapterState: adapter.state }) };', context);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return {
    loads, flush,
    request: () => context.api.requestTimeline(),
    resume: () => context.api.retryTimeline(),
    setUrl: url => context.api.setUrl(url),
    advance: ms => { now += ms; },
    failNext: value => { context.adapter.failNext = value; },
    state: context.api.state
  };
}

test('a timeline URL is loaded once and successful loads are not repeated', async () => {
  const app = setup();
  app.request(); app.request();
  assert.equal(app.loads.length, 1);
  await app.flush();
  app.request(); app.resume();
  assert.equal(app.loads.length, 1);
});

test('failed timeline loads back off and a visible page resume retries immediately', async () => {
  const app = setup();
  app.failNext(true); app.request(); await app.flush();
  app.request();
  assert.equal(app.loads.length, 1);
  app.advance(3000); app.request(); await app.flush();
  assert.equal(app.loads.length, 2);
  app.advance(8000); app.request(); await app.flush();
  assert.equal(app.loads.length, 3);
  app.request();
  assert.equal(app.loads.length, 3);
  app.failNext(false); app.resume(); await app.flush();
  assert.equal(app.loads.length, 4);
  assert.equal(app.state().adapterState, 'ready');
});

test('SPA navigation resets retry state for the new lesson', async () => {
  const app = setup();
  app.failNext(true); app.request(); await app.flush();
  app.advance(3000); app.request(); await app.flush();
  app.advance(8000); app.request(); await app.flush();
  assert.equal(app.loads.length, 3);
  app.setUrl('https://learn.deeplearning.ai/lesson/two');
  app.failNext(false); app.request(); await app.flush();
  assert.equal(app.loads.length, 4);
  assert.equal(app.state().loadedUrl.endsWith('/two'), true);
});
