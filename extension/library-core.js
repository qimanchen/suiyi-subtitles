// 字幕资料的公开数据格式与导出逻辑；可由扩展和本地 AI 工具共同复用。
globalThis.SuiyiLibraryCore = (() => {
  const retentionDefaults = { enabled: true, maxVideos: 5000, cleanupBatchPercent: 10 };
  function normalizeRetention(input = {}) {
    const config = { ...retentionDefaults, ...input, enabled: input.enabled !== false };
    for (const [key, min, max] of [['maxVideos', 1, 100000], ['cleanupBatchPercent', 1, 50]]) {
      if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) throw new Error(key === 'maxVideos' ? '视频数量上限必须是 1 到 100000 之间的整数' : '删除比例必须是 1 到 50 之间的整数');
    }
    return config;
  }
  function planCleanup(videos, input = {}) {
    const config = normalizeRetention(input);
    if (!config.enabled || videos.length <= config.maxVideos) return { removeIds: [], batchSize: 0 };
    const batchSize = Math.max(1, Math.floor(config.maxVideos * config.cleanupBatchPercent / 100));
    const oldest = [...videos].sort((a, b) => a.lastViewedAt - b.lastViewedAt || a.firstViewedAt - b.firstViewedAt || a.id.localeCompare(b.id));
    return { removeIds: oldest.slice(0, batchSize).map(video => video.id), batchSize };
  }
  function canonicalUrl(value) {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('视频地址无效');
    url.username = ''; url.password = '';
    if (/^#(?:t=|start=|access_token=|id_token=|token=|code=)/i.test(url.hash)) url.hash = '';
    for (const key of [...url.searchParams.keys()]) if (/^(?:utm_.*|fbclid|gclid|si|t|start|access_?token|api_?key|auth|authorization|session(?:id)?|signature|code|token|key)$/i.test(key)) url.searchParams.delete(key);
    url.searchParams.sort();
    return url.href;
  }
  function normalizeCues(cues) {
    const result = []; let characters = 0;
    for (const cue of Array.isArray(cues) ? cues : []) {
      if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end <= cue.start || typeof cue.text !== 'string') continue;
      const text = cue.text.trim().slice(0, 10000);
      if (!text) continue;
      characters += text.length;
      if (result.length >= 20000 || characters > 2000000) break;
      result.push({ start: cue.start, end: cue.end, text });
    }
    return result.sort((a, b) => a.start - b.start);
  }
  function mergeTranscript(previous, incoming) {
    const next = normalizeCues(incoming?.cues);
    let cues;
    const incomingFull = incoming?.completeness === 'full' && next.length > 0 && next.length === incoming?.cues?.length;
    const complete = previous?.completeness === 'full' || incomingFull;
    if (incomingFull) cues = next;
    else if (previous?.completeness === 'full') cues = previous.cues;
    else {
      const unique = new Map();
      for (const cue of [...(previous?.cues || []), ...next]) unique.set(JSON.stringify([cue.start, cue.end, cue.text]), cue);
      cues = normalizeCues([...unique.values()]);
    }
    const translations = new Map();
    for (const item of [...(previous?.translations || []), ...(incoming?.translations || [])]) {
      if (!Number.isFinite(item.start) || !Number.isFinite(item.end) || item.end <= item.start || typeof item.text !== 'string') continue;
      const anchors = Array.isArray(item.anchors) ? item.anchors.filter(anchor => typeof anchor === 'string' && anchor.trim()).slice(0, 20).map(anchor => anchor.slice(0, 10000)) : [];
      const translation = { start: item.start, end: item.end, text: item.text.slice(0, 10000), sourceText: String(item.sourceText || '').slice(0, 10000), targetLanguage: String(item.targetLanguage || '').slice(0, 40), ...(anchors.length ? { anchors } : {}) };
      translations.set(JSON.stringify([translation.start, translation.end, translation.sourceText, translation.targetLanguage]), translation);
    }
    return { language: incoming?.language || previous?.language || 'und', completeness: complete && cues.length ? 'full' : 'partial', cues, translations: [...translations.values()].slice(-20000).sort((a, b) => a.start - b.start), updatedAt: Date.now() };
  }
  function translationsForLanguage(translations, targetLanguage) {
    const bySource = new Map();
    for (const item of Array.isArray(translations) ? translations : []) {
      if (item?.targetLanguage !== targetLanguage || typeof item.sourceText !== 'string' || !item.sourceText || typeof item.text !== 'string' || !item.text.trim()) continue;
      bySource.set(item.sourceText, { text: item.text, ...(Array.isArray(item.anchors) && item.anchors.length ? { anchors: item.anchors } : {}) });
    }
    return [...bySource].map(([sourceText, result]) => ({ sourceText, ...result }));
  }
  function withoutTranslations(transcript, targetLanguage) {
    return { ...transcript, translations: (transcript?.translations || []).filter(item => item.targetLanguage !== targetLanguage), updatedAt: Date.now() };
  }
  function timestamp(seconds, separator = '.') {
    const milliseconds = Math.max(0, Math.round(seconds * 1000));
    return `${String(Math.floor(milliseconds / 3600000)).padStart(2, '0')}:${String(Math.floor(milliseconds / 60000) % 60).padStart(2, '0')}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0')}${separator}${String(milliseconds % 1000).padStart(3, '0')}`;
  }
  function format(record, type = 'markdown') {
    if (!['json', 'text', 'markdown', 'srt', 'vtt'].includes(type)) throw new Error('不支持此导出格式');
    if (type === 'json') return JSON.stringify(record, null, 2);
    const cues = record.transcript?.cues || [];
    if (type === 'srt' || type === 'vtt') {
      const separator = type === 'srt' ? ',' : '.';
      return (type === 'vtt' ? 'WEBVTT\n\n' : '') + cues.map((cue, index) => `${type === 'srt' ? index + 1 + '\n' : ''}${timestamp(cue.start, separator)} --> ${timestamp(cue.end, separator)}\n${cue.text}`).join('\n\n') + '\n';
    }
    const title = record.video?.title || '视频字幕';
    const header = `${type === 'markdown' ? '# ' : ''}${title}\n${record.video?.url || ''}\n原文字幕：${record.transcript?.completeness === 'full' ? '完整（网站提供）' : '部分（仅已取得内容）'}\n`;
    return header + '\n' + cues.map(cue => `[${timestamp(cue.start).slice(0, 8)}] ${cue.text}`).join('\n') + (record.transcript?.translations?.length ? '\n\n已生成的译文（可能不完整）\n' + record.transcript.translations.map(cue => `[${timestamp(cue.start).slice(0, 8)}] ${cue.text}`).join('\n') : '');
  }
  function search(records, query, limit = 50) {
    limit = Math.min(100, Math.max(1, Number(limit) || 50));
    const needle = String(query || '').trim().toLocaleLowerCase();
    if (!needle) return [];
    const matches = [];
    for (const record of records) for (const cue of record.transcript?.cues || []) {
      if (cue.text.toLocaleLowerCase().includes(needle)) matches.push({ videoId: record.video.id, title: record.video.title, start: cue.start, end: cue.end, text: cue.text });
      if (matches.length >= limit) return matches;
    }
    return matches;
  }
  return { canonicalUrl, normalizeCues, mergeTranscript, translationsForLanguage, withoutTranslations, retentionDefaults, normalizeRetention, planCleanup, timestamp, format, search };
})();
