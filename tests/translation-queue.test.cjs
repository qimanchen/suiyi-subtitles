const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function setup(options = {}) {
  const source = fs.readFileSync('extension/content.js', 'utf8');
  let now = 0;
  const calls = [], libraryCalls = [];
  const settings = { targetLanguage: 'Chinese' }, location = { href: 'https://video.example/watch?v=1' };
  const context = {
    Date: { now: () => now }, adapter: { metadata: () => ({}) }, recordVideo() {}, settings, location, clear() {},
    SuiyiCaptions: {
      splitTranslation: text => text.split('|'),
      alignmentRanges: (text, window, anchors) => Array.isArray(anchors) && anchors.length === text.split('|').length ? [{}] : null
    },
    chrome: { runtime: { sendMessage: message => {
      if (message.type === 'library') {
        libraryCalls.push(message);
        return Promise.resolve({ result: { translations: options.restored || [] } });
      }
      return new Promise(resolve => calls.push({ ...message, resolve }));
    } } }
  };
  const script = source.match(/  const newSession = .*;/)[0] + '\nlet session = newSession();\n' +
    source.slice(source.indexOf('  function prepareRestore()'), source.indexOf('  function poll()')) +
    '\nglobalThis.api = { schedule, prefetch, prepareRestore, retranslateVideo, ensureAlignment, pump: () => pump(session), state: () => session, reset: (force = false) => { session = newSession(force); } };';
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/runtime.js', 'utf8'), context);
  vm.runInContext('globalThis.extension = SuiyiRuntime.connect(); globalThis.sendMessage = extension.sendMessage;', context);
  vm.runInContext(script, context);
  return { ...context.api, calls, libraryCalls, advance: ms => { now += ms; }, restore: async () => { await new Promise(resolve => setImmediate(resolve)); }, settle: async (index, result) => { calls[index].resolve(result); await new Promise(resolve => setImmediate(resolve)); } };
}
test('prefetch leaves a free slot for current subtitles and promotes queued work', async () => {
  const app = setup();
  app.schedule('future1'); app.schedule('future2'); app.schedule('future3');
  assert.equal(app.calls.length, 1);
  app.schedule('future3', true);
  assert.deepEqual(app.calls.map(call => call.text), ['future1', 'future3']);
  assert.equal(app.state().active, 2);
  await app.settle(1, { text: '译文' });
  assert.equal(app.calls.length, 2);
  await app.settle(0, { text: '译文' });
  assert.equal(app.calls[2].text, 'future2');
});
test('transient failures back off twice, never retry as prefetch, and then stop', async () => {
  const app = setup(); app.schedule('current', true);
  await app.settle(0, { error: 'busy', retryable: true });
  app.schedule('current', true); assert.equal(app.calls.length, 1);
  app.advance(2000); app.schedule('current'); assert.equal(app.calls.length, 1);
  app.schedule('current', true); assert.equal(app.calls.length, 2);
  await app.settle(1, { error: 'busy', retryable: true });
  app.advance(3999); app.schedule('current', true); assert.equal(app.calls.length, 2);
  app.advance(1); app.schedule('current', true); assert.equal(app.calls.length, 3);
  await app.settle(2, { error: 'busy', retryable: true });
  app.advance(60000); app.schedule('current', true); assert.equal(app.calls.length, 3);
});
test('configuration failures and successful translations do not retry', async () => {
  for (const result of [{ error: 'invalid key', retryable: false }, { text: '译文' }]) {
    const app = setup(); app.schedule('current', true); await app.settle(0, result);
    app.advance(60000); app.schedule('current', true); assert.equal(app.calls.length, 1);
  }
});
test('an old session cannot launch queued work or contaminate the new session', async () => {
  const app = setup(); app.schedule('old'); app.schedule('queued'); app.reset();
  app.schedule('new', true); await app.settle(0, { text: '旧译文' });
  assert.deepEqual(app.calls.map(call => call.text), ['old', 'new']);
  assert.equal(app.state().results.has('old'), false);
});

test('saved video translations are applied before queued subtitles reach the model', async () => {
  const app = setup({ restored: [{ sourceText: 'saved', text: '旧译文' }] });
  app.prepareRestore();
  app.schedule('saved', true);
  app.schedule('next');
  assert.equal(app.calls.length, 0);
  await app.restore();
  assert.equal(app.state().saved.get('saved').text, '旧译文');
  assert.deepEqual(app.calls.map(call => call.text), ['next']);
});
test('retranslation clears stored translations and marks later requests as forced', async () => {
  const app = setup();
  await app.retranslateVideo();
  assert.equal(app.libraryCalls[0].action, 'clearTranslations');
  assert.equal(app.state().force, true);
  app.schedule('current', true);
  assert.equal(app.calls[0].force, true);
});

test('long translations request source anchors once and reject incomplete alignment', async () => {
  const app = setup();
  const result = { text: 'first|second' };
  const frame = { window: { text: 'source', start: 0, end: 10 } };
  app.ensureAlignment('source', result, frame);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].type, 'align');
  assert.deepEqual(app.calls[0].parts, ['first', 'second']);
  await app.settle(0, { anchors: ['A', 'B'] });
  assert.deepEqual(result.anchors, ['A', 'B']);
  app.ensureAlignment('source', result, frame);
  assert.equal(app.calls.length, 1);

  const rejected = setup();
  const failed = { text: 'first|second' };
  rejected.ensureAlignment('source', failed, frame);
  await rejected.settle(0, { anchors: ['only one'] });
  assert.equal(failed.alignmentUnavailable, true);
  rejected.ensureAlignment('source', failed, frame);
  assert.equal(rejected.calls.length, 1);
});

test('timeline gaps prefetch upcoming subtitles without a current subtitle', async () => {
  const app = setup();
  app.prefetch({ hasTimeline: true, text: '', upcoming: ['next', 'later'] });
  assert.equal(app.calls[0].text, 'next');
  assert.equal(app.state().current, null);
  await app.settle(0, { text: '下一句' });
  assert.equal(app.calls[1].text, 'later');
  app.prefetch({ hasTimeline: true, text: 'next', upcoming: ['next', 'later'] });
  assert.equal(app.calls.length, 2);
});
test('a paused frame can warm its upcoming window, but live captions do not invent future subtitles', () => {
  const app = setup();
  app.prefetch({ hasTimeline: false, text: 'live', upcoming: ['unknown'] });
  assert.equal(app.calls.length, 0);
  app.prefetch({ hasTimeline: true, text: 'current', upcoming: ['next', 'later'] });
  assert.deepEqual(app.calls.map(call => call.text), ['current', 'next']);
  assert.equal(app.state().queue[0], 'later');
});
