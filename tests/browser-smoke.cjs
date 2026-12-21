// 在隔离的无头浏览器中验证真实页面结构，不连接或更改用户 Chrome profile。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('./helpers/browser.cjs');
const fixture = JSON.parse(fs.readFileSync('tests/fixtures/deeplearning-lesson.json', 'utf8'));
const url = 'https://learn.deeplearning.ai/courses/retrieval-augmented-generation/lesson/rrngb/a-conversation-with-andrew-ng';

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    let failNextLessonFetch = false;
    await page.route('https://learn.deeplearning.ai/**', async route => {
      const data = structuredClone(fixture);
      if (route.request().url().includes('/qq2xz/')) {
        if (failNextLessonFetch) {
          failNextLessonFetch = false;
          await route.abort('failed');
          return;
        }
        data.props.pageProps.lessonId = 'qq2xz';
        data.props.pageProps.trpcState.json.queries[0].state.data.captions = [{ startInSeconds: 0, endInSeconds: 10, text: 'Next lesson subtitle.' }];
      }
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>.lesson-video-player{width:640px;height:360px}</style><div class="lesson-video-player"><div><video></video></div></div><script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(data) + '</script>' });
    });
    await page.goto(url);
    await page.evaluate(() => {
      window.requests = [];
      window.settingsListener = null;
      window.chrome = { runtime: {
        onMessage: { addListener(fn) { window.settingsListener = message => { if (message.type === 'settings') window.liveSettings = message.settings; fn(message); }; } },
        sendMessage: async message => {
          if (message.type === 'getSettings') return window.liveSettings || { enabled: false, mode: 'direct' };
          if (message.type === 'openSettings') return { ok: true };
          if (message.type === 'reportStatus') return { ok: true };
          if (message.type === 'library') return { result: message.action === 'translations' ? { translations: [] } : { removed: 0 } };
          if (message.type === 'saveSubtitlePosition') {
            window.savedPosition = message.position;
            return { ok: true };
          }
          if (message.type === 'align') {
            window.alignRequests = (window.alignRequests || 0) + 1;
            const words = message.text.split(' '), count = message.parts.length;
            const anchors = message.parts.map((_, index) => words.slice(Math.floor(index * words.length / count), Math.floor((index + 1) * words.length / count)).join(' '));
            return { anchors };
          }
          window.requests.push(message.text);
          if (window.translationDelay) await new Promise(resolve => setTimeout(resolve, window.translationDelay));
          if (window.longTranslation) return { text: window.longTranslation };
          return { text: '测试译文：' + (message.text.startsWith('Welcome') ? '欢迎学习字幕测试。' : '检索增强生成是本课主题。') };
        }
      } };
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(options) { return attach.call(this, { ...options, mode: 'open' }); };
      document.querySelector('video').currentTime = 1;
    });
    for (const script of JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8')).content_scripts.find(entry => entry.world !== 'MAIN').js) await page.addScriptTag({ path: 'extension/' + script });
    await page.waitForTimeout(300);
    await page.locator('[data-light-subtitle] .box').waitFor({ state: 'hidden' });
    await page.locator('[data-suiyi-status] button').filter({ hasText: '未开启' }).waitFor();
    await page.evaluate(() => window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'direct' } }));
    const target = page.locator('[data-light-subtitle] .target');
    await target.filter({ hasText: 'Welcome to' }).waitFor();
    assert.equal(await page.evaluate(() => window.requests.length), 0);
    const subtitleBox = page.locator('[data-light-subtitle] .box');
    await page.evaluate(() => window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'direct', subtitleBackgroundOpacity: 0 } }));
    assert.equal(await subtitleBox.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await page.evaluate(() => window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'direct', subtitleBackgroundOpacity: 45 } }));
    assert.equal(await subtitleBox.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0.45)');
    assert.equal(await page.evaluate(() => window.requests.length), 0);
    await page.evaluate(() => window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'direct', subtitleBackgroundOpacity: 82 } }));
    await page.evaluate(() => {
      window.playerClicks = 0;
      document.querySelector('.lesson-video-player').addEventListener('click', () => window.playerClicks++);
    });
    const beforeDrag = await subtitleBox.boundingBox();
    await page.mouse.move(beforeDrag.x + beforeDrag.width / 2, beforeDrag.y + beforeDrag.height / 2);
    await page.mouse.down();
    await page.mouse.move(beforeDrag.x + beforeDrag.width / 2 + 20, beforeDrag.y + beforeDrag.height / 2 - 100, { steps: 8 });
    await page.mouse.up();
    const afterDrag = await subtitleBox.boundingBox();
    assert.ok(afterDrag.y < beforeDrag.y - 70);
    assert.equal(await page.evaluate(() => window.playerClicks), 0);
    const savedPosition = await page.evaluate(() => window.savedPosition);
    assert.ok(savedPosition.y < .82);
    await page.evaluate(position => window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'direct', subtitlePositions: { 'learn.deeplearning.ai': position } } }), savedPosition);
    await page.locator('.lesson-video-player').evaluate(el => { el.style.width = '480px'; el.style.height = '270px'; });
    await page.waitForTimeout(150);
    const resized = await subtitleBox.boundingBox(), resizedPlayer = await page.locator('.lesson-video-player').boundingBox();
    assert.ok(resized.x >= resizedPlayer.x && resized.y >= resizedPlayer.y);
    assert.ok(resized.x + resized.width <= resizedPlayer.x + resizedPlayer.width + 1);
    await subtitleBox.dblclick();
    assert.equal(await page.evaluate(() => window.savedPosition.y), .82);
    await page.locator('.lesson-video-player').evaluate(el => { el.style.width = '640px'; el.style.height = '360px'; });
    await page.evaluate(() => { document.querySelector('video').currentTime = 3.5; });
    await page.locator('[data-light-subtitle] .box').waitFor({ state: 'hidden' });
    await page.evaluate(() => { document.querySelector('video').currentTime = 4; });
    await target.filter({ hasText: 'Retrieval Augmented Generation, or RAG' }).waitFor();
    await page.evaluate(() => window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'translate' } }));
    await target.filter({ hasText: '测试译文：' }).waitFor();
    // 暂停在字幕间隙时，也应预热下一句，而不是等播放到这一句才发请求。
    await page.evaluate(() => {
      window.translationDelay = 800;
      window.requests = [];
      document.querySelector('video').currentTime = 3.5;
      window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'translate', testRevision: 'paused-gap' } });
    });
    await page.waitForFunction(() => window.requests.some(text => text.startsWith('Retrieval Augmented')));
    await page.waitForTimeout(1000);
    await page.evaluate(() => { document.querySelector('video').currentTime = 4; });
    await target.filter({ hasText: '测试译文：检索增强生成是本课主题。' }).waitFor({ timeout: 700 });
    // 模型有延迟时，下一条课节字幕提前翻译，切换后能立即显示而非反复丢弃结果。
    await page.evaluate(() => {
      window.translationDelay = 800;
      Object.defineProperty(document.querySelector('video'), 'paused', { configurable: true, get: () => false });
      document.querySelector('video').currentTime = 1;
      window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'translate', configurationError: '' } });
    });
    await target.filter({ hasText: '测试译文：欢迎学习字幕测试。' }).waitFor();
    await page.evaluate(() => { document.querySelector('video').currentTime = 4; });
    await target.filter({ hasText: '测试译文：检索增强生成是本课主题。' }).waitFor({ timeout: 700 });
    await page.evaluate(() => {
      window.translationDelay = 0;
      window.longTranslation = '大型企业利用系统回答产品问题，并帮助员工查询内部政策。研究人员也在探索新的应用，例如教育和医疗。这里还有一些不应该提前全部显示的后续内容。';
      window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'translate', testRevision: 'long-response' } });
    });
    await target.filter({ hasText: '大型企业' }).waitFor();
    await page.waitForFunction(() => window.alignRequests === 1);
    assert.ok((await target.textContent()).length <= 38);
    assert.ok((await target.boundingBox()).height <= 90);
    failNextLessonFetch = true;
    await page.evaluate(() => {
      window.settingsListener({ type: 'settings', settings: { enabled: true, mode: 'direct' } });
      history.pushState({}, '', '/courses/retrieval-augmented-generation/lesson/qq2xz/module-1-introduction');
      document.querySelector('video').currentTime = 1;
    });
    await target.filter({ hasText: '字幕加载失败' }).waitFor();
    await target.filter({ hasText: 'Next lesson subtitle.' }).waitFor({ timeout: 10000 });
    await page.evaluate(() => window.settingsListener({ type: 'settings', settings: { enabled: false, mode: 'direct' } }));
    await page.locator('[data-light-subtitle] .box').waitFor({ state: 'hidden' });
    const invalidationErrors = [];
    page.on('pageerror', error => invalidationErrors.push(error.message));
    await page.locator('[data-suiyi-status] button').click();
    const toggleButton = page.locator('[data-suiyi-panel] #toggle');
    await toggleButton.waitFor();
    await page.evaluate(() => {
      window.invalidatedRuntimeCalls = 0;
      chrome.runtime.sendMessage = () => {
        window.invalidatedRuntimeCalls++;
        throw new Error('Extension context invalidated.');
      };
    });
    await toggleButton.click();
    await page.locator('[data-suiyi-status] button').filter({ hasText: '插件已更新，请刷新页面' }).waitFor();
    await page.waitForTimeout(5200);
    assert.equal(await page.evaluate(() => window.invalidatedRuntimeCalls), 1);
    assert.deepEqual(invalidationErrors, []);
    console.log('PASS: background opacity, drag, saved position, resize bounds, double-click reset, no player click, disabled status, cue gaps, translation, slow-model lookahead, SPA switch, invalidated extension cleanup');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
