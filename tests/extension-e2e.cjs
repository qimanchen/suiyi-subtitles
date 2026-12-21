// 使用临时无头 Chrome、私有调试管道加载真正的扩展，不接触用户 profile。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('./helpers/browser.cjs');
const fixture = JSON.parse(fs.readFileSync('tests/fixtures/deeplearning-lesson.json', 'utf8'));
const courseUrl = 'https://learn.deeplearning.ai/courses/retrieval-augmented-generation/lesson/rrngb/a-conversation-with-andrew-ng';
(async () => {
  const context = await chromium.launchPersistentContext('', { channel: 'chrome', headless: true, args: ['--enable-unsafe-extension-debugging'], ignoreDefaultArgs: ['--disable-extensions'] });
  const browser = context.browser();
  try {
    const devtools = await browser.newBrowserCDPSession();
    const installed = await devtools.send('Extensions.loadUnpacked', { path: path.resolve('extension') });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') console.log('BROWSER_ERROR', message.text()); });
    await context.route('https://learn.deeplearning.ai/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>.lesson-video-player{width:800px;height:450px;background:#223}</style><div class="lesson-video-player"><div><video></video></div></div><script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(fixture) + '</script>' }));
    await page.goto(courseUrl);
    await page.locator('[data-suiyi-status]').waitFor({ timeout: 10000 });
    // 功能按钮应打开页内弹窗，而不是跳转离开视频。
    let pageDevtools = await context.newCDPSession(page);
    async function clickShadowButton(hostSelector, label) {
      const { root } = await pageDevtools.send('DOM.getDocument', { depth: -1, pierce: true });
      const all = [];
      function visit(node) { all.push(node); for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) visit(child); }
      visit(root);
      const host = all.find(node => (node.attributes || []).includes(hostSelector));
      if (!host) throw new Error('Missing shadow host: ' + hostSelector);
      const nodes = []; function collect(node) { nodes.push(node); for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) collect(child); } collect(host);
      const button = nodes.find(node => node.nodeName === 'BUTTON' && (!label || (node.children || []).some(child => child.nodeValue?.includes(label))));
      const { model } = await pageDevtools.send('DOM.getBoxModel', { nodeId: button.nodeId });
      const points = model.border;
      await page.mouse.click((points[0] + points[2]) / 2, (points[1] + points[5]) / 2);
    }
    await clickShadowButton('data-suiyi-status');
    await page.locator('[data-suiyi-panel]').waitFor();
    assert.equal(page.url(), courseUrl);
    const popup = await context.newPage();
    await popup.goto('chrome-extension://' + installed.id + '/popup.html');
    await popup.evaluate(async () => {
      await chrome.storage.local.set({ enabled: true, mode: 'direct' });
    });
    await page.evaluate(() => { document.querySelector('video').currentTime = 1; });
    await page.waitForFunction(() => {
      const host = document.querySelector('[data-light-subtitle]');
      return host && host.getBoundingClientRect().height > 0;
    });
    assert.deepEqual(errors, []);
    let modelRequests = 0;
    await context.route('https://dashscope.aliyuncs.com/**', route => {
      modelRequests++;
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: '欢迎使用随译。' } }], usage: { prompt_tokens: 120, completion_tokens: 30 } }) });
    });
    await popup.evaluate(async () => {
      await chrome.storage.local.set({ enabled: true, mode: 'translate', providerConfig: { protocol: 'qwen-mt', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'fake-e2e-key', model: 'qwen-mt-plus', targetLanguage: 'Chinese' } });
    });
    let phase;
    for (let attempt = 0; attempt < 50; attempt++) {
      phase = await popup.evaluate(async () => (await chrome.storage.local.get('lastRuntimeStatus')).lastRuntimeStatus?.phase);
      if (phase === 'translated') break;
      await page.waitForTimeout(200);
    }
    assert.equal(phase, 'translated');
    assert.ok(modelRequests > 0);
    await page.bringToFront();
    await page.evaluate(async () => {
      const video = document.querySelector('video'), canvas = document.createElement('canvas');
      canvas.width = 32; canvas.height = 32;
      const stream = canvas.captureStream(5), painter = canvas.getContext('2d');
      window.paintTimer = setInterval(() => { painter.fillStyle = 'blue'; painter.fillRect(0, 0, 32, 32); }, 100);
      video.srcObject = stream; video.muted = true; await video.play();
    });
    let videos;
    for (let attempt = 0; attempt < 50; attempt++) {
      const response = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'library', action: 'list' }));
      videos = response.result?.videos;
      if (videos?.length) break;
      await page.waitForTimeout(200);
    }
    assert.equal(videos?.length, 1);
    assert.equal(videos[0].completeness, 'full');
    let record;
    for (let attempt = 0; attempt < 50; attempt++) {
      record = await popup.evaluate(id => chrome.runtime.sendMessage({ type: 'library', action: 'get', id }), videos[0].id);
      if (record.result.transcript.translations.length >= 2) break;
      await page.waitForTimeout(200);
    }
    assert.equal(record.result.transcript.cues.length, 3);
    assert.equal(record.result.transcript.translations.length >= 2, true);
    const runtimeStatus = () => popup.evaluate(async () => (await chrome.storage.local.get('lastRuntimeStatus')).lastRuntimeStatus);
    // 换模型后刷新仍应复用该视频已保存的译文；模型缓存因 model 不同不会命中。
    const requestsBeforeReuse = modelRequests, statusBeforeReload = await runtimeStatus();
    await popup.evaluate(async () => {
      const { providerConfig } = await chrome.storage.local.get('providerConfig');
      await chrome.storage.local.set({ mode: 'direct', providerConfig: { ...providerConfig, model: 'different-model' } });
    });
    await page.reload();
    await page.locator('[data-suiyi-status]').waitFor({ timeout: 10000 });
    pageDevtools = await context.newCDPSession(page);
    await page.evaluate(() => { const video = document.querySelector('video'); if (video) video.currentTime = 1; });
    await popup.evaluate(async () => {
      const { providerConfig } = await chrome.storage.local.get('providerConfig');
      await chrome.storage.local.set({ mode: 'translate', providerConfig });
    });
    let status;
    for (let attempt = 0; attempt < 50; attempt++) {
      status = await runtimeStatus();
      if (status?.updatedAt > statusBeforeReload.updatedAt && status.phase === 'translated') break;
      await page.waitForTimeout(200);
    }
    assert.equal(status?.phase, 'translated');
    assert.equal(modelRequests, requestsBeforeReuse, 'saved video translations must avoid model requests after reload and model change');
    // 手动重译会清除当前语言的旧译文，并强制绕过模型缓存。
    const requestsBeforeRetranslate = modelRequests, statusBeforeRetranslate = await runtimeStatus();
    page.once('dialog', dialog => dialog.accept());
    await clickShadowButton('data-suiyi-status');
    await page.locator('[data-suiyi-panel]').waitFor();
    await clickShadowButton('data-suiyi-panel', '重新翻译本视频');
    for (let attempt = 0; attempt < 50; attempt++) {
      status = await runtimeStatus();
      if (modelRequests > requestsBeforeRetranslate && status?.updatedAt > statusBeforeRetranslate.updatedAt && status.phase === 'translated') break;
      await page.waitForTimeout(200);
    }
    assert.ok(modelRequests > requestsBeforeRetranslate, 'retranslate must force a model request');
    assert.equal(status?.phase, 'translated');
    const library = await context.newPage();
    await library.goto('chrome-extension://' + installed.id + '/library.html');
    await library.locator('#usageBody tr').first().waitFor();
    assert.match(await library.locator('#usageBody').innerText(), /qwen-mt-plus/);
    const expectedUsage = await library.evaluate(async () => {
      const { tokenUsage } = await chrome.storage.local.get('tokenUsage');
      return Object.values(tokenUsage.models).reduce((sum, row) => ({ input: sum.input + row.inputTokens, output: sum.output + row.outputTokens, words: sum.words + (row.sourceWords || 0), wordTokens: sum.wordTokens + (row.wordTokens || 0) }), { input: 0, output: 0, words: 0, wordTokens: 0 });
    });
    const number = value => value.toLocaleString('zh-CN');
    assert.equal(await library.locator('#usageInput').innerText(), number(expectedUsage.input));
    assert.equal(await library.locator('#usageOutput').innerText(), number(expectedUsage.output));
    assert.equal(await library.locator('#usageTotal').innerText(), number(expectedUsage.input + expectedUsage.output));
    assert.equal(await library.locator('#usageWords').innerText(), number(expectedUsage.words));
    const expectedAverage = expectedUsage.words ? (expectedUsage.wordTokens / expectedUsage.words).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
    assert.equal(await library.locator('#usageAverage').innerText(), expectedAverage);
    assert.equal(await library.locator('#usageFootWords').innerText(), number(expectedUsage.words));
    assert.equal(await library.locator('#usageFootAverage').innerText(), expectedAverage);
    await library.click('#refreshUsage');
    assert.equal(await library.locator('#usageInput').innerText(), number(expectedUsage.input));
    await library.locator('.video').first().waitFor();
    await library.locator('.video').first().click();
    assert.match(await library.locator('#transcript').inputValue(), /Welcome to/);
    fs.mkdirSync('tests/output', { recursive: true });
    const usageCard = library.locator('section.card').filter({ has: library.locator('#usageBody') });
    await usageCard.screenshot({ path: 'tests/output/usage-desktop.png' });
    await library.screenshot({ path: 'tests/output/library-page.png', fullPage: true });
    await library.setViewportSize({ width: 390, height: 844 });
    assert.equal(await library.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await usageCard.screenshot({ path: 'tests/output/usage-mobile.png' });
    await library.screenshot({ path: 'tests/output/library-page-mobile.png', fullPage: true });
    await library.setViewportSize({ width: 1440, height: 1000 });
    const downloadEvent = library.waitForEvent('download');
    await library.click('#exportAll');
    assert.equal((await downloadEvent).suggestedFilename(), 'suiyi-library.json');
    assert.equal(await library.locator('#clearFolder').isHidden(), true);
    assert.equal(await library.evaluate(() => typeof window.showDirectoryPicker), 'function');
    await library.evaluate(() => { window.showDirectoryPicker = async () => navigator.storage.getDirectory(); });
    await library.click('#chooseFolder');
    await library.locator('#clearFolder').waitFor({ state: 'visible' });
    await library.click('#exportAll');
    await library.locator('#feedback').filter({ hasText: '已备份到' }).waitFor();
    const backup = await library.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      const handle = await directory.getFileHandle('suiyi-library.json');
      return JSON.parse(await (await handle.getFile()).text());
    });
    assert.equal(backup.videos.length, 1);
    await library.reload();
    await library.locator('.video').first().waitFor();
    assert.equal(await library.locator('#clearFolder').isVisible(), true);
    // 本机外部调用默认拒绝；测试中显式开启后才可通过只读 JSON-RPC 读取。
    const apiPage = await context.newPage();
    await context.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Local API test</title>' }));
    await apiPage.goto('http://localhost/suiyi-test');
    const external = token => apiPage.evaluate(({ extensionId, token }) => new Promise(resolve => chrome.runtime.sendMessage(extensionId, { jsonrpc: '2.0', id: 1, method: 'videos.list', params: { token } }, resolve)), { extensionId: installed.id, token });
    assert.ok((await external('fake-read-key')).error);
    await library.bringToFront();
    await library.locator('summary').click();
    await library.check('#apiEnabled');
    let token = '';
    for (let attempt = 0; attempt < 20; attempt++) { token = await library.locator('#token').inputValue(); if (token) break; await library.waitForTimeout(100); }
    assert.equal(token.length, 64);
    assert.equal((await external(token)).result.total, 1);
    await library.uncheck('#apiEnabled');
    await library.waitForTimeout(100);
    assert.ok((await external(token)).error);
    await library.evaluate(() => new Promise((resolve, reject) => {
      const opening = indexedDB.open('suiyi-video-library', 1);
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const transaction = opening.result.transaction(['videos', 'transcripts'], 'readwrite');
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        for (let i = 0; i < 5; i++) {
          const id = `old-${i}`;
          transaction.objectStore('videos').put({ id, url: `https://www.youtube.com/watch?v=old${i}`, site: 'www.youtube.com', title: `Old ${i}`, firstViewedAt: 1000 + i, lastViewedAt: 1000 + i });
          transaction.objectStore('transcripts').put({ id, language: 'en', completeness: 'partial', cues: [], translations: [] });
        }
      };
    }));
    await library.reload();
    await library.locator('.video').first().waitFor();
    await library.locator('#maxVideos').fill('4');
    await library.locator('#cleanupBatchPercent').fill('50');
    await library.click('#saveRetention');
    await library.locator('#feedback').filter({ hasText: '本次删除 2 条最旧记录' }).waitFor();
    await library.locator('#count').filter({ hasText: '4 个视频' }).waitFor();
    const remaining = await library.evaluate(() => new Promise((resolve, reject) => {
      const opening = indexedDB.open('suiyi-video-library', 1);
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        const db = opening.result, transaction = db.transaction(['videos', 'transcripts'], 'readonly');
        const videos = transaction.objectStore('videos').getAll(), transcripts = transaction.objectStore('transcripts').getAll();
        transaction.oncomplete = () => resolve({ videos: videos.result, transcripts: transcripts.result });
        transaction.onerror = () => reject(transaction.error);
      };
    }));
    assert.equal(remaining.videos.length, 4);
    assert.equal(remaining.transcripts.length, 4);
    assert.equal(remaining.videos.some(video => video.id === 'old-0'), false);
    assert.equal(remaining.videos.some(video => video.id === 'old-1'), false);
    console.log('PASS: real extension injection, translation, cross-model reload reuse, forced retranslation, token usage totals, in-page menu, played-video capture, full transcript persistence, library folder, retention cleanup and gated localhost API');
  } finally { await context.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
