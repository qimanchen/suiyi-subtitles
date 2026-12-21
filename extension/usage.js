// Aggregate only provider-reported usage; never store prompt or translation content here.
globalThis.SuiyiUsage = (() => {
  const version = 1;
  const storageKey = 'tokenUsage';
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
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
    stats.models[key] = {
      model: config.model,
      endpoint,
      inputTokens: (previous?.inputTokens || 0) + count(usage.inputTokens),
      outputTokens: (previous?.outputTokens || 0) + count(usage.outputTokens),
      updatedAt: now
    };
    stats.updatedAt = now;
    return stats;
  }
  function rows(stored) {
    return Object.values(normalize(stored).models).map(row => ({ ...row, totalTokens: row.inputTokens + row.outputTokens })).sort((a, b) => b.totalTokens - a.totalTokens || b.updatedAt - a.updatedAt || a.model.localeCompare(b.model));
  }
  function totals(stored) {
    return rows(stored).reduce((total, row) => ({ inputTokens: total.inputTokens + row.inputTokens, outputTokens: total.outputTokens + row.outputTokens, totalTokens: total.totalTokens + row.totalTokens }), { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  }
  return { version, storageKey, empty, normalize, add, rows, totals };
})();
