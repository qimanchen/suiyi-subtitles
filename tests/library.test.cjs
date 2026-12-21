const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const context = { URL };
vm.runInNewContext(fs.readFileSync('extension/library-core.js', 'utf8'), context);
const core = context.SuiyiLibraryCore;
const cues = [{ start: 0, end: 3, text: 'A searchable subtitle.' }, { start: 3, end: 8, text: 'Second sentence.' }];
test('canonical video URL removes tracking and credential parameters but preserves identity', () => {
  const url = core.canonicalUrl('https://www.youtube.com/watch?v=video123&t=42&utm_source=mail&token=private#t=42');
  assert.equal(url, 'https://www.youtube.com/watch?v=video123');
});
test('generic video identity preserves hash routes and non-secret video identifiers', () => {
  assert.equal(core.canonicalUrl('https://video.example/app?videoCode=123#/watch/456'), 'https://video.example/app?videoCode=123#/watch/456');
});
test('partial observations never overwrite a complete website transcript', () => {
  const full = core.mergeTranscript(null, { cues, completeness: 'full', language: 'en' });
  const merged = core.mergeTranscript(full, { cues: [{ start: 50, end: 51, text: 'live' }], completeness: 'partial' });
  assert.equal(merged.completeness, 'full'); assert.equal(merged.cues.length, 2);
});
test('partial transcript accumulates without duplicates and translations remain separate', () => {
  const first = core.mergeTranscript(null, { cues: [cues[0]], completeness: 'partial' });
  const merged = core.mergeTranscript(first, { cues, translations: [{ start: 0, end: 3, text: '一条可搜索的字幕。', sourceText: cues[0].text, targetLanguage: 'Chinese' }] });
  assert.equal(merged.cues.length, 2); assert.equal(merged.translations.length, 1); assert.equal(merged.completeness, 'partial');
});
test('saved translations restore by exact source text and target language', () => {
  const translations = [
    { start: 0, end: 1, sourceText: 'Hello', text: '你好', targetLanguage: 'Chinese' },
    { start: 1, end: 2, sourceText: 'Hello', text: 'こんにちは', targetLanguage: 'Japanese' },
    { start: 2, end: 3, sourceText: '', text: 'empty', targetLanguage: 'Chinese' },
    { start: 3, end: 4, sourceText: 'World', text: '世界', targetLanguage: 'Chinese' }
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(core.translationsForLanguage(translations, 'Chinese'))), [
    { sourceText: 'Hello', text: '你好' },
    { sourceText: 'World', text: '世界' }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(core.translationsForLanguage(translations, 'Korean'))), []);
});
test('saved translations preserve source anchors for timeline alignment', () => {
  const anchors = ['A searchable', 'subtitle.'];
  const transcript = core.mergeTranscript(null, { cues, translations: [{ start: 0, end: 3, text: '一条可搜索的字幕。', sourceText: cues[0].text, targetLanguage: 'Chinese', anchors }] });
  assert.deepEqual(transcript.translations[0].anchors, anchors);
  assert.deepEqual(core.translationsForLanguage(transcript.translations, 'Chinese')[0].anchors, anchors);
});
test('retranslation clears only the selected target language without changing source cues', () => {
  const transcript = { cues, translations: [
    { sourceText: cues[0].text, text: '你好', targetLanguage: 'Chinese' },
    { sourceText: cues[1].text, text: 'こんにちは', targetLanguage: 'Japanese' }
  ] };
  const next = core.withoutTranslations(transcript, 'Chinese');
  assert.equal(next.translations.length, 1);
  assert.equal(next.translations[0].targetLanguage, 'Japanese');
  assert.deepEqual(next.cues, cues);
  assert.equal(transcript.translations.length, 2);
});
test('exports contain transcript data and explicit completeness', () => {
  const record = { video: { id: 'v1', title: 'Demo', url: 'https://video.example/watch' }, transcript: core.mergeTranscript(null, { cues, completeness: 'partial' }) };
  assert.match(core.format(record, 'srt'), /00:00:00,000 --> 00:00:03,000/);
  assert.match(core.format(record, 'vtt'), /^WEBVTT/);
  assert.match(core.format(record), /部分/);
  assert.equal(core.search([record], 'searchable')[0].videoId, 'v1');
  assert.throws(() => core.format(record, 'execute'), /不支持/);
});
test('invalid cues cannot be advertised as complete', () => {
  const data = core.mergeTranscript(null, { completeness: 'full', cues: [{ start: -1, end: 2, text: 'invalid' }] });
  assert.equal(data.completeness, 'partial'); assert.equal(data.cues.length, 0);
});
test('automatic cleanup removes a batch only after exceeding the newest-record limit', () => {
  const videos = count => Array.from({ length: count }, (_, index) => ({ id: `video-${String(index).padStart(5, '0')}`, firstViewedAt: index, lastViewedAt: index }));
  assert.equal(core.planCleanup(videos(5000)).removeIds.length, 0);
  const plan = core.planCleanup(videos(5001));
  assert.equal(plan.batchSize, 500);
  assert.equal(plan.removeIds.length, 500);
  assert.equal(plan.removeIds[0], 'video-00000');
  assert.equal(plan.removeIds.at(-1), 'video-00499');
  assert.equal(core.planCleanup(videos(5001), { enabled: false }).removeIds.length, 0);
  assert.equal(core.planCleanup(videos(1001), { maxVideos: 1000, cleanupBatchPercent: 50 }).removeIds.length, 500);
  assert.equal(core.planCleanup(videos(2), { maxVideos: 1, cleanupBatchPercent: 1 }).removeIds.length, 1);
});
test('retention settings reject unsafe or non-integer bounds', () => {
  assert.equal(core.normalizeRetention({ maxVideos: 100000 }).maxVideos, 100000);
  assert.equal(core.normalizeRetention({ cleanupBatchPercent: 50 }).cleanupBatchPercent, 50);
  for (const config of [{ maxVideos: 0 }, { maxVideos: 100001 }, { maxVideos: 1.5 }, { cleanupBatchPercent: 0 }, { cleanupBatchPercent: 51 }, { cleanupBatchPercent: 10.5 }]) {
    assert.throws(() => core.normalizeRetention(config));
  }
});
test('library folder writes request permission and replace the JSON snapshot', async () => {
  const folderContext = {};
  vm.runInNewContext(fs.readFileSync('extension/library-folder.js', 'utf8'), folderContext);
  let content = '', permissionRequests = 0;
  const writable = { write: async value => { content = value; }, close: async () => {}, abort: async () => {} };
  const handle = {
    name: 'Backups',
    queryPermission: async () => 'prompt',
    requestPermission: async () => { permissionRequests++; return 'granted'; },
    getFileHandle: async (filename, options) => { assert.equal(filename, 'suiyi-library.json'); assert.equal(options.create, true); return { createWritable: async () => writable }; }
  };
  await folderContext.SuiyiLibraryFolder.write(handle, 'suiyi-library.json', '{"videos":[]}');
  assert.equal(content, '{"videos":[]}');
  assert.equal(permissionRequests, 1);
  await assert.rejects(folderContext.SuiyiLibraryFolder.write({ ...handle, requestPermission: async () => 'denied' }, 'suiyi-library.json', '{}'), /权限/);
});
