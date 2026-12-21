// 所有网站共用的字幕时间轴、句子边界和短字幕显示规则。
globalThis.SuiyiCaptions = (() => {
  const cjkPattern = /[㐀-鿿぀-ヿ가-힯]/;
  function sentenceEnded(text) {
    return /[.!?。！？]["'”’\)\]]*\s*$/.test(text) &&
      !/(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc)|\be\.g|\bi\.e|\b[A-Z])\.$/i.test(text) && !/\b(?:[A-Z]\.){2,}$/.test(text);
  }
  function normalize(raw) {
    return raw.filter(cue => typeof cue.text === 'string' && Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.start >= 0 && cue.end > cue.start)
      .map(cue => ({ start: cue.start, end: cue.end, text: cue.text.replace(/\s+/g, ' ').trim() })).filter(cue => cue.text)
      .sort((a, b) => a.start - b.start);
  }
  function groupSentences(raw) {
    const result = [];
    let group;
    const flush = () => { if (group) result.push(group); group = undefined; };
    for (const cue of normalize(raw)) {
      // 字幕的一条 cue 可能包含上一句结尾与下一句开头，不能只检查 cue 的最后一个字符。
      const pieces = [];
      let offset = 0;
      for (const match of cue.text.matchAll(/[.!?。！？]["'”’\)\]]*(?:\s+|$)/g)) {
        const end = match.index + match[0].length;
        if (sentenceEnded(cue.text.slice(offset, end).trim())) { pieces.push([offset, end]); offset = end; }
      }
      if (offset < cue.text.length) pieces.push([offset, cue.text.length]);
      for (const [from, to] of pieces) {
        const part = { start: cue.start + (cue.end - cue.start) * from / cue.text.length, end: cue.start + (cue.end - cue.start) * to / cue.text.length, text: cue.text.slice(from, to).trim() };
        if (!part.text) continue;
        if (group && part.start - group.end > 5) flush();
        if (!group) group = { ...part }; else { group.text += ' ' + part.text; group.end = part.end; }
        const clause = (group.text.length >= 250 || group.end - group.start >= 15) && /[,;，；:]\s*$/.test(part.text);
        if (sentenceEnded(part.text) || clause || group.text.length >= 600 || group.end - group.start >= 30) flush();
      }
    }
    flush();
    return result;
  }
  function at(cues, time) { return cues.filter(cue => cue.start <= time && time < cue.end); }
  function textAt(cues, time) { return at(cues, time).map(cue => cue.text).join(' ').trim(); }
  function needsPreviousContext(text, cjk) {
    return /^[\p{Ps}\p{Pe}”’」』】〕，。！？；、,.!?;:：]/u.test(text) ||
      /^(?:接下来|然后|那么|现在|首先|其次|最后|因此|所以|但是|不过|而且|并且|以及|或者|例如|也就是说|换句话说|随后|接着|其中|于是)/.test(text) ||
      /^(?:next|then|so|now|first|finally|however|therefore|but|and|or|which|that|this|these|those|it|they|instead|also|for example)\b/i.test(text) ||
      text.length <= (cjk ? 12 : 35);
  }
  function trailingSentenceFragment(text) {
    let start = 0;
    for (const match of text.matchAll(/[.!?。！？]["'”’\)\]]*/g)) {
      const end = match.index + match[0].length;
      if (sentenceEnded(text.slice(0, end))) start = end;
    }
    return text.slice(start).trim();
  }
  function tailContext(text, limit) {
    const sentence = trailingSentenceFragment(text);
    let start = 0;
    for (const match of sentence.matchAll(/[，,；;：:]/g)) {
      if (match.index + match[0].length < sentence.length) start = match.index + match[0].length;
    }
    const clause = sentence.slice(start).trim();
    if (clause.length <= limit) return clause;
    const tokens = Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(clause));
    let result = '';
    for (let i = tokens.length - 1; i >= 0; i--) {
      const segment = tokens[i].segment;
      if (result.length + segment.length > limit) break;
      result = segment + result;
    }
    return result.trim() || clause.slice(-limit);
  }
  function displayOriginal(raw, sentences, time) {
    const active = at(raw, time), current = active.map(cue => cue.text).join(' ').trim();
    if (active.length !== 1) return current;
    const cjk = cjkPattern.test(current);
    if (!needsPreviousContext(current, cjk)) return current;
    const index = raw.indexOf(active[0]), previous = raw[index - 1];
    if (!previous || active[0].start - previous.end > .25) return current;
    const sentence = at(sentences, time)[0];
    if (!sentence || previous.start < sentence.start - .01 || previous.end > sentence.end + .01) return current;
    const context = tailContext(previous.text, cjk ? 32 : 48);
    if (!context || context.length + current.length > (cjk ? 72 : 180)) return current;
    return joinDisplayParts([context, current], cjk);
  }
  function unclosedOpeningIndex(text) {
    const openings = new Set(['(', '（', '[', '【', '{']), pairs = { ')': '(', '）': '（', ']': '[', '】': '【', '}': '{' }, stack = [];
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (openings.has(char)) stack.push(index);
      else if (pairs[char] && stack.length && text[stack.at(-1)] === pairs[char]) stack.pop();
    }
    return stack[0] ?? -1;
  }
  function splitTranslation(text) {
    const cjk = cjkPattern.test(text);
    const limit = cjk ? 38 : 90;
    const parts = [], tokens = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text);
    let current = '';
    for (const { segment } of tokens) {
      if (current && current.length + segment.length > limit && !/^[\p{Pe}”’，。！？；、,.!?;:：]/u.test(segment.trimStart())) {
        const opening = unclosedOpeningIndex(current);
        if (opening > 0) {
          const prefix = current.slice(0, opening).trim();
          if (prefix) parts.push(prefix);
          current = current.slice(opening);
        } else if (opening < 0 || current.length >= limit * 2) {
          parts.push(current.trim());
          current = '';
        }
      }
      current += segment;
      if (current.trim().length >= (cjk ? 14 : 35) && /[，。！？；,.!?;:：]$/.test(segment)) { parts.push(current.trim()); current = ''; }
    }
    if (current.trim()) parts.push(current.trim());
    return parts.filter(Boolean);
  }
  function joinDisplayParts(parts, cjk) {
    return parts.reduce((result, part) => {
      if (!result) return part;
      const space = (!cjk || (/[A-Za-z0-9)]$/.test(result) && /^[A-Za-z0-9(]/.test(part))) ? ' ' : '';
      return result + space + part;
    }, '');
  }
  function displayTranslation(text, window, time) {
    if (!window || !(window.end > window.start)) return text;
    const parts = splitTranslation(text);
    if (parts.length < 2) return text;
    const progress = Math.max(0, Math.min(.999999, (time - window.start) / (window.end - window.start)));
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    let used = 0, index = parts.length - 1;
    for (let i = 0; i < parts.length; i++) {
      used += parts[i].length;
      if (used / total > progress) { index = i; break; }
    }
    const cjk = cjkPattern.test(text), current = parts[index];
    if (!index || !needsPreviousContext(current, cjk)) return current;
    const previous = tailContext(parts[index - 1], cjk ? 32 : 48);
    if (!previous || previous.length + current.length > (cjk ? 76 : 180)) return current;
    return joinDisplayParts([previous, current], cjk);
  }
  return { normalize, groupSentences, at, textAt, displayOriginal, splitTranslation, displayTranslation };
})();
