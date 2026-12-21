// Store only aggregate usage and word counts; never retain prompt or translation content here.
globalThis.SuiyiUsage = (() => {
  const version = 1;
  const storageKey = 'tokenUsage';
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  function countEnglishWords(text) {
    if (typeof text !== 'string') return 0;
    return (text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length;
  }
  function empty() { return { version, updatedAt: 0, models: {} }; }
  function normalize(stored) {
    const stats = empty();
    if (!stored || stored.version !== version || !stored.models || typeof stored.models !== 'object') return stats;
    stats.updatedAt = count(stored.updatedAt);
    for (const [key, row] of Object.entries(stored.models)) {
      if (!row || typeof row.model !== 'string' || !row.model.trim()) continue;
      stats.models[key.slice(0, 500)] = {
        model: row.model.slice(0, 200),
        endpoint: String(row.endpoint || '').slice(0, 200),
        inputTokens: count(row.inputTokens),
        outputTokens: count(row.outputTokens),
        sourceWords: count(row.sourceWords),
        wordTokens: count(row.wordTokens),
        updatedAt: count(row.updatedAt)
      };
    }
    return stats;
  }
  function identity(config) {
    let endpoint = '';
    try { endpoint = new URL(config.baseUrl).host; } catch { /* The model config is normalized before this point. */ }
    return { endpoint, key: JSON.stringify([endpoint, config.model]) };
  }
  function add(stored, config, usage, now = Date.now()) {
    const stats = normalize(stored);
    if (!usage || (!count(usage.inputTokens) && !count(usage.outputTokens))) return stats;
    const { endpoint, key } = identity(config);
    const previous = stats.models[key];
    const inputTokens = count(usage.inputTokens), outputTokens = count(usage.outputTokens);
    const sourceWords = count(usage.sourceWords);
    stats.models[key] = {
      model: config.model,
      endpoint,
      inputTokens: (previous?.inputTokens || 0) + inputTokens,
      outputTokens: (previous?.outputTokens || 0) + outputTokens,
      sourceWords: (previous?.sourceWords || 0) + sourceWords,
      wordTokens: (previous?.wordTokens || 0) + (sourceWords ? inputTokens + outputTokens : 0),
      updatedAt: now
    };
    stats.updatedAt = now;
    return stats;
  }
  function withRates(row) {
    const total = { ...row, totalTokens: row.inputTokens + row.outputTokens };
    return { ...total, averageTokensPerWord: row.sourceWords ? row.wordTokens / row.sourceWords : null };
  }
  function rows(stored) {
    return Object.values(normalize(stored).models).map(withRates).sort((a, b) => b.totalTokens - a.totalTokens || b.updatedAt - a.updatedAt || a.model.localeCompare(b.model));
  }
  function totals(stored) {
    const total = rows(stored).reduce((sum, row) => ({
      inputTokens: sum.inputTokens + row.inputTokens,
      outputTokens: sum.outputTokens + row.outputTokens,
      totalTokens: sum.totalTokens + row.totalTokens,
      sourceWords: sum.sourceWords + row.sourceWords,
      wordTokens: sum.wordTokens + row.wordTokens
    }), { inputTokens: 0, outputTokens: 0, totalTokens: 0, sourceWords: 0, wordTokens: 0 });
    return { ...total, averageTokensPerWord: total.sourceWords ? total.wordTokens / total.sourceWords : null };
  }
  return { version, storageKey, empty, normalize, countEnglishWords, add, rows, totals };
})();
