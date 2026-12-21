const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const context = { URL, AbortController };
vm.runInNewContext(fs.readFileSync('extension/captions.js', 'utf8'), context);
vm.runInNewContext(fs.readFileSync('extension/adapters.js', 'utf8'), context);
const adapter = context.LightSubtitleAdapters;
const fixture = JSON.parse(fs.readFileSync('tests/fixtures/deeplearning-lesson.json', 'utf8'));
const url = 'https://learn.deeplearning.ai/courses/retrieval-augmented-generation/lesson/rrngb/a-conversation-with-andrew-ng';

test('reads real lesson hydration and respects gaps and cue end boundaries', () => {
  const cues = adapter.extractLesson(fixture, url);
  assert.equal(cues.length, 3);
  assert.match(adapter.captionAt(cues, 1), /^Welcome to/);
  assert.equal(adapter.captionAt(cues, 3), '');
  assert.match(adapter.captionAt(cues, 4), /^Retrieval Augmented/);
  assert.equal(adapter.captionAt(cues, 15), '');
});
test('previous lesson metadata is rejected after SPA navigation', () => {
  assert.equal(adapter.extractLesson(fixture, url.replace('/rrngb/', '/another/')).length, 0);
  assert.equal(adapter.extractLesson(fixture, url.replace('/retrieval-augmented-generation/', '/another-course/')).length, 0);
});
test('reads the current lesson captions from the App Router flight payload', () => {
  const flight = `"queryKey":[["course","bySlug"],{"input":{"slug":"retrieval-augmented-generation"}}],` +
    `"lessons":{"oo48h":{"index":3,"slug":"oo48h","name":"Introduction to RAG","type":"video","videoId":10171653}},` +
    `"captions":[{"startInSeconds":0,"endInSeconds":9,"text":"First caption."},{"startInSeconds":9,"endInSeconds":18,"text":"Second caption."}],` +
    `"dataUpdateCount":1,"queryKey":[["video","captionById"],{"input":{"videoId":10171653},"type":"query"}]`;
  const nextUrl = url.replace('learn.deeplearning.ai', 'www.deeplearning.ai').replace('/rrngb/a-conversation-with-andrew-ng', '/oo48h/introduction-to-rag');
  const cues = adapter.extractFlightLesson(flight, nextUrl);
  assert.equal(cues.length, 2);
  assert.equal(cues[1].text, 'Second caption.');
  assert.equal(adapter.extractFlightLesson(flight, nextUrl.replace('/oo48h/', '/other/')).length, 0);
  assert.equal(adapter.extractFlightLesson(flight, nextUrl.replace('retrieval-augmented-generation', 'other-course')).length, 0);
});
test('metadata and chapters are never mistaken for dialogue subtitles', () => {
  const video = { textTracks: [
    { kind: 'metadata', mode: 'showing', activeCues: [{ text: 'not dialogue' }] },
    { kind: 'subtitles', mode: 'hidden', activeCues: [{ text: 'hidden subtitle' }] },
    { kind: 'captions', mode: 'showing', activeCues: [{ text: '字幕' }] }
  ] };
  assert.equal(adapter.nativeCaption(video), '字幕');
});
test('translation reads through a split power-of phrase to the end of the sentence', () => {
  const grouped = adapter.groupSentences([
    { start: 0, end: 4, text: 'This gives us a simple way to focus the power of' },
    { start: 4, end: 8, text: 'language models on our own documents.' },
    { start: 8, end: 10, text: 'Now we can start.' }
  ]);
  assert.equal(grouped.length, 2);
  assert.equal(adapter.captionAt(grouped, 1), 'This gives us a simple way to focus the power of language models on our own documents.');
  assert.equal(adapter.captionAt(grouped, 6), adapter.captionAt(grouped, 1));
  assert.equal(adapter.captionAt(grouped, 8), 'Now we can start.');
});
test('abbreviations do not prematurely terminate a subtitle sentence', () => {
  const grouped = adapter.groupSentences([{ start: 0, end: 2, text: 'We met Dr.' }, { start: 2, end: 5, text: 'Lee at the lab.' }]);
  assert.equal(grouped.length, 1);
});
test('sentence boundaries inside a cue do not accumulate a whole paragraph', () => {
  const cues = adapter.groupSentences([
    { start: 0, end: 5, text: 'First short sentence. A second sentence begins' },
    { start: 5, end: 10, text: 'here. A third sentence is complete.' }
  ]);
  assert.equal(cues.length, 3);
  assert.equal(cues[0].text, 'First short sentence.');
  assert.equal(cues[1].text, 'A second sentence begins here.');
  assert.ok(cues[1].start > 0 && cues[1].end < 10);
});
test('translation context is split into short timed display units instead of a paragraph', () => {
  const text = '大型企业利用系统回答产品问题，并帮助员工查询内部政策。研究人员也在探索新的应用，例如教育和医疗。';
  const core = context.SuiyiCaptions;
  const chunks = core.splitTranslation(text);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every(chunk => chunk.length <= 38));
  assert.equal(core.displayTranslation(text, { start: 0, end: 12 }, 0), chunks[0]);
  const last = core.displayTranslation(text, { start: 0, end: 12 }, 11.99);
  assert.equal(last, chunks.at(-1));
  assert.match(last, /例如教育和医疗。$/);
  assert.doesNotMatch(last, /研究人员也在探索新的应用/);
  assert.doesNotMatch(last, /并帮助员工查询内部政策/);
  assert.notEqual(core.displayTranslation(text, { start: 0, end: 12 }, 0), text);
});
test('original subtitles overlap only short or connected endings and trim the retained context', () => {
  const core = context.SuiyiCaptions;
  const raw = [
    { start: 0, end: 4, text: 'First clause' },
    { start: 4, end: 8, text: 'second clause' },
    { start: 8, end: 9, text: 'third.' },
    { start: 9, end: 12, text: 'Next sentence.' }
  ];
  const sentences = core.groupSentences(raw);
  assert.equal(core.displayOriginal(raw, sentences, 8.5), 'second clause third.');
  assert.equal(core.displayOriginal(raw, sentences, 9.5), 'Next sentence.');
  const ordinary = [
    { start: 0, end: 4, text: 'Short prefix' },
    { start: 4, end: 8, text: 'The sufficiently long current subtitle continues without a connector.' }
  ];
  assert.equal(core.displayOriginal(ordinary, core.groupSentences(ordinary), 6), ordinary[1].text);
  const longRaw = [
    { start: 0, end: 6, text: 'word '.repeat(40).trim() },
    { start: 6, end: 7, text: 'end.' }
  ];
  const shown = core.displayOriginal(longRaw, core.groupSentences(longRaw), 6.5);
  assert.match(shown, /end\.$/);
  assert.ok(shown.length < 100);
});
test('translation chunks keep parentheticals intact without repeating the previous chunk', () => {
  const core = context.SuiyiCaptions;
  const text = '在构建了像这样的用于响应客户订单查询的智能体工作流（agentic workflow）之后，事实证明，很难提前预知哪些环节可能会出错。';
  const chunks = core.splitTranslation(text);
  assert.equal(chunks.length, 3);
  assert.ok(chunks.every(chunk => !/^[\p{Pe}，。！？；、,.!?;:：]/u.test(chunk)));
  assert.ok(chunks.every(chunk => !/[（(\[]$/.test(chunk)));
  assert.ok(chunks.some(chunk => chunk.includes('（agentic workflow）')));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const secondTime = 37 + 11 * chunks[0].length / total + .01;
  const shown = core.displayTranslation(text, { start: 37, end: 48 }, secondTime);
  assert.equal(shown, chunks[1]);
  const last = core.displayTranslation(text, { start: 37, end: 48 }, 47.99);
  assert.equal(last, chunks.at(-1));
});
test('short or connected translation fragments never repeat the previous clause', () => {
  const core = context.SuiyiCaptions;
  const text = '我们称之为错误分析，即逐一查看每个步骤的中间输出，以发现改进机会。';
  const chunks = core.splitTranslation(text);
  assert.deepEqual(Array.from(chunks), ['我们称之为错误分析，即逐一查看每个步骤的中间输出，', '以发现改进机会。']);
  assert.equal(core.displayTranslation(text, { start: 310, end: 317 }, 316.15), '以发现改进机会。');
  const connector = '如果已经完成了初稿并核对了所有实验数据，那么接下来需要检查最终结果。';
  const connectorChunks = core.splitTranslation(connector);
  assert.ok(connectorChunks.length >= 2);
  const shown = core.displayTranslation(connector, { start: 0, end: 10 }, 9.99);
  assert.equal(shown, connectorChunks.at(-1));
});
test('source anchors time translated chunks without trusting model timestamps', () => {
  const core = context.SuiyiCaptions;
  const source = 'After building an agentic workflow like this one for responding to customer order inquiries, it turns out that it is difficult to know what could go wrong.';
  const translation = '在构建了像这样的用于响应客户订单查询的智能体工作流（agentic workflow）之后，事实证明，很难提前预知哪些环节可能会出错。';
  const window = { start: 37, end: 48, text: source };
  const chunks = core.splitTranslation(translation);
  assert.equal(chunks.length, 3);
  const anchors = [
    'After building an agentic workflow like this one',
    'for responding to customer order inquiries,',
    'it turns out that it is difficult to know what could go wrong.'
  ];
  const ranges = core.alignmentRanges(translation, window, anchors);
  assert.equal(ranges.length, 3);
  assert.ok(ranges[1].end > 42 && ranges[1].end < 44);
  assert.equal(core.displayTranslation(translation, window, ranges[1].end + .01, anchors), chunks[2]);
  assert.equal(core.alignmentRanges(translation, window, [...anchors].reverse()), null);
  assert.equal(core.alignmentRanges(translation, window, anchors.slice(0, 2)), null);
  assert.equal(core.alignmentRanges(translation, window, [anchors[0], anchors[1], anchors[2].slice(0, 20)]), null);
});
test('a standard video on a new site reuses sentence grouping and lookahead without an adapter', async () => {
  const raw = [{ startTime: 0, endTime: 3, text: 'We can focus the power of' }, { startTime: 3, endTime: 6, text: 'models on this task.' }];
  const video = { currentTime: 1, clientWidth: 640, clientHeight: 360, closest: () => null, parentElement: {}, textTracks: [{ kind: 'subtitles', mode: 'showing', cues: raw, activeCues: [raw[0]] }] };
  const doc = { querySelectorAll: selector => selector === 'video' ? [video] : [], fullscreenElement: null };
  const site = adapter.create(doc, new URL('https://another-video.example/watch'), () => { throw new Error('native video should not fetch a page'); });
  await site.load('https://another-video.example/watch');
  assert.equal(site.id, 'native');
  assert.equal(site.hasTimeline(video), true);
  assert.equal(site.caption(video), 'We can focus the power of models on this task.');
  assert.equal(site.displayCaption(video), 'We can focus the power of');
  video.currentTime = 4;
  assert.equal(site.displayCaption(video), 'We can focus the power of models on this task.');
  assert.equal(site.upcoming(video)[0], site.caption(video));
});
