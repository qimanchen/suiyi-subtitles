const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
function setup() {
  const stored = { libraryApiConfig: { enabled: false, token: 'test-read-token' } };
  let cleanupCalls = 0;
  const libraryCalls = [];
  const context = {
    URL,
    isSupported: sender => sender.url?.startsWith('https://video.example/'),
    chrome: {
      runtime: { getURL: path => 'chrome-extension://test/' + path },
      storage: { local: {
        get: async keys => {
          if (typeof keys === 'string') return { [keys]: stored[keys] };
          if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, stored[key]]));
          return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, stored[key] === undefined ? fallback : stored[key]]));
        },
        set: async values => Object.assign(stored, values)
      } }
    },
    SuiyiLibrary: {
      list: async () => ({ total: 1, videos: [{ id: 'v1', title: 'Demo' }] }),
      getByUrl: async url => {
        libraryCalls.push({ action: 'getByUrl', url });
        return { video: { id: 'v1' }, transcript: { translations: [
          { sourceText: 'Hello', text: '你好', targetLanguage: 'Chinese' },
          { sourceText: 'Hello', text: 'こんにちは', targetLanguage: 'Japanese' }
        ] } };
      },
      clearTranslations: async (url, targetLanguage) => {
        libraryCalls.push({ action: 'clearTranslations', url, targetLanguage });
        return { removed: 1 };
      },
      cleanup: async () => { cleanupCalls++; return { removed: 2, total: 4 }; }
    }
  };
  vm.runInNewContext(fs.readFileSync('extension/library-core.js', 'utf8'), context);
  vm.runInNewContext(fs.readFileSync('extension/library-api.js', 'utf8'), context);
  return { api: context.SuiyiLibraryApi, stored, cleanupCount: () => cleanupCalls, libraryCalls };
}
test('external API is closed by default and rejects wrong keys and remote origins', async () => {
  const { api, stored } = setup();
  const request = { jsonrpc: '2.0', id: 1, method: 'videos.list', params: { token: 'test-read-token' } };
  assert.ok((await api.external(request, { url: 'http://localhost:3000/' })).error);
  stored.libraryApiConfig.enabled = true;
  assert.ok((await api.external(request, { url: 'https://attacker.example/' })).error);
  assert.ok((await api.external({ ...request, params: { token: 'wrong' } }, { url: 'http://localhost/' })).error);
  assert.equal((await api.external(request, { url: 'http://localhost:3000/' })).result.total, 1);
});
test('external API cannot delete records or access model configuration', async () => {
  const { api, stored } = setup(); stored.libraryApiConfig.enabled = true;
  for (const method of ['library.remove', 'getSettings', 'translate']) {
    assert.equal((await api.external({ jsonrpc: '2.0', id: 2, method, params: { token: 'test-read-token' } }, { url: 'http://127.0.0.1/' })).error.code, -32601);
  }
});
test('video pages restore and clear translations only for the same origin and valid language', async () => {
  const { api, libraryCalls } = setup();
  const sender = { url: 'https://video.example/watch?v=1' };
  const restored = await api.handle({ action: 'translations', url: 'https://video.example/watch?v=1', targetLanguage: 'Chinese' }, sender);
  assert.deepEqual(JSON.parse(JSON.stringify(restored.translations)), [{ sourceText: 'Hello', text: '你好' }]);
  const cleared = await api.handle({ action: 'clearTranslations', url: 'https://video.example/watch?v=1', targetLanguage: 'Chinese' }, sender);
  assert.equal(cleared.removed, 1);
  assert.deepEqual(libraryCalls.map(call => call.action), ['getByUrl', 'clearTranslations']);
  await assert.rejects(api.handle({ action: 'translations', url: 'https://attacker.example/watch', targetLanguage: 'Chinese' }, sender), /不匹配/);
  await assert.rejects(api.handle({ action: 'clearTranslations', url: 'https://video.example/watch', targetLanguage: '' }, sender), /目标语言/);
});
test('daily cleanup is throttled by persisted check state and force bypasses it', async () => {
  const { api, stored, cleanupCount } = setup();
  const first = await api.checkCleanup(false);
  assert.equal(first.skipped, false);
  assert.equal(first.lastRemoved, 2);
  assert.equal(stored.libraryCleanupStatus.lastRemoved, 2);
  const second = await api.checkCleanup(false);
  assert.equal(second.skipped, true);
  assert.equal(cleanupCount(), 1);
  const forced = await api.checkCleanup(true);
  assert.equal(forced.skipped, false);
  assert.equal(cleanupCount(), 2);
  stored.libraryCleanupStatus.lastCheckedAt -= 24 * 60 * 60 * 1000 + 1;
  await api.checkCleanup(false);
  assert.equal(cleanupCount(), 3);
});
test('saving retention validates and immediately runs cleanup', async () => {
  const { api, cleanupCount } = setup();
  const sender = { url: 'chrome-extension://test/library.html' };
  const result = await api.handle({ action: 'setRetention', config: { enabled: true, maxVideos: 4000, cleanupBatchPercent: 20 } }, sender);
  assert.equal(result.retention.maxVideos, 4000);
  assert.equal(result.cleanupStatus.lastRemoved, 2);
  assert.equal(cleanupCount(), 1);
});
