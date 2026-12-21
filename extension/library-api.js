globalThis.SuiyiLibraryApi = (() => {
  const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
  let cleanupTask = null;
  const trustedPage = sender => ['library.html', 'popup.html'].some(page => sender.url === chrome.runtime.getURL(page) || sender.url?.startsWith(chrome.runtime.getURL(page) + '?'));
  async function retentionState() {
    const values = await chrome.storage.local.get(['libraryRetention', 'libraryCleanupStatus']);
    return { retention: SuiyiLibraryCore.normalizeRetention(values.libraryRetention), cleanupStatus: values.libraryCleanupStatus || null };
  }
  async function performCleanup(force) {
    const { retention, cleanupStatus: previous } = await retentionState();
    const now = Date.now();
    if (!force && previous?.lastCheckedAt && now - previous.lastCheckedAt < CHECK_INTERVAL) return { skipped: true, ...previous };
    let status;
    try {
      const result = retention.enabled ? await SuiyiLibrary.cleanup(retention) : { removed: 0, total: previous?.lastTotal };
      status = {
        lastCheckedAt: now,
        lastCleanedAt: result.removed ? now : previous?.lastCleanedAt || 0,
        lastCleanedRemoved: result.removed ? result.removed : previous?.lastCleanedRemoved || 0,
        lastRemoved: result.removed || 0,
        lastTotal: result.total ?? previous?.lastTotal,
        lastError: ''
      };
    } catch (error) {
      status = { ...previous, lastCheckedAt: now, lastError: error.message };
      await chrome.storage.local.set({ libraryCleanupStatus: status });
      throw error;
    }
    await chrome.storage.local.set({ libraryCleanupStatus: status });
    return { skipped: false, ...status };
  }
  function checkCleanup(force = false) {
    const job = (cleanupTask || Promise.resolve()).catch(() => {}).then(() => performCleanup(force));
    cleanupTask = job.catch(() => {});
    return job;
  }
  function videoUrlFromSender(value, sender) {
    const url = new URL(value), origin = new URL(sender.url || sender.tab.url);
    if (url.origin !== origin.origin) throw new Error('视频地址与页面不匹配');
    return url.href;
  }
  function translationLanguage(value) {
    if (typeof value !== 'string' || !value || value.length > 40) throw new Error('目标语言无效');
    return value;
  }
  async function handle(message, sender) {
    if (!trustedPage(sender) && !isSupported(sender)) throw new Error('不支持的调用来源');
    const { action } = message;
    if (action === 'record') {
      if (!isSupported(sender)) throw new Error('只允许视频页面记录播放');
      const { historyEnabled = true } = await chrome.storage.local.get('historyEnabled');
      if (!historyEnabled) return { skipped: true };
      videoUrlFromSender(message.snapshot?.url, sender);
      const saved = await SuiyiLibrary.save(message.snapshot);
      await checkCleanup(false).catch(() => {});
      return saved;
    }
    if (action === 'translations' || action === 'clearTranslations') {
      if (!isSupported(sender)) throw new Error('只允许视频页面操作本视频译文');
      const url = videoUrlFromSender(message.url, sender), targetLanguage = translationLanguage(message.targetLanguage);
      if (action === 'translations') {
        const record = await SuiyiLibrary.getByUrl(url);
        return { translations: SuiyiLibraryCore.translationsForLanguage(record?.transcript?.translations, targetLanguage) };
      }
      return SuiyiLibrary.clearTranslations(url, targetLanguage);
    }
    if (action === 'list') return SuiyiLibrary.list(message.options);
    if (action === 'get') return SuiyiLibrary.get(message.id);
    if (action === 'export') return SuiyiLibrary.exportAll();
    if (action === 'settings') {
      const values = await chrome.storage.local.get('historyEnabled');
      return { historyEnabled: values.historyEnabled !== false, ...await retentionState() };
    }
    if (action === 'setHistory') {
      await chrome.storage.local.set({ historyEnabled: message.enabled === true });
      return { ok: true };
    }
    if (!trustedPage(sender)) throw new Error('请在字幕资料库中进行此操作');
    if (action === 'remove') return SuiyiLibrary.remove(message.id);
    if (action === 'usage') return (await chrome.storage.local.get('tokenUsage')).tokenUsage || null;
    if (action === 'cleanup') {
      await checkCleanup(false);
      return retentionState();
    }
    if (action === 'setRetention') {
      const retention = SuiyiLibraryCore.normalizeRetention(message.config);
      await chrome.storage.local.set({ libraryRetention: retention });
      const cleanupError = await checkCleanup(true).then(() => '').catch(error => error.message);
      return { ...await retentionState(), cleanupError };
    }
    if (action === 'apiSettings') return chrome.storage.local.get({ libraryApiConfig: { enabled: false, token: '' } });
    if (action === 'setApi') {
      const config = { enabled: message.enabled === true, token: message.enabled === true ? crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '') : '' };
      await chrome.storage.local.set({ libraryApiConfig: config });
      return { libraryApiConfig: config };
    }
    throw new Error('未知资料库操作');
  }
  async function external(request, sender) {
    const failure = (code, message) => ({ jsonrpc: '2.0', id: request?.id ?? null, error: { code, message } });
    try {
      const url = new URL(sender.url);
      if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1'].includes(url.hostname)) return failure(-32001, '只允许本机网页调用');
      const { libraryApiConfig } = await chrome.storage.local.get('libraryApiConfig');
      if (!libraryApiConfig?.enabled || !libraryApiConfig.token || request?.params?.token !== libraryApiConfig.token) return failure(-32001, '接口未开启或访问密钥无效');
      if (request.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof request.id)) return failure(-32600, 'JSON-RPC 请求格式无效');
      let result;
      if (request.method === 'videos.list') result = await SuiyiLibrary.list(request.params);
      else if (request.method === 'videos.get') {
        const record = await SuiyiLibrary.get(request.params.videoId);
        result = request.params.format && request.params.format !== 'json' ? SuiyiLibraryCore.format(record, request.params.format) : record;
      } else if (request.method === 'subtitles.search') result = SuiyiLibraryCore.search((await SuiyiLibrary.exportAll()).videos, request.params.query, request.params.limit);
      else return failure(-32601, '只读接口不支持此方法');
      return { jsonrpc: '2.0', id: request.id, result };
    } catch (error) { return failure(-32000, error.message); }
  }
  return { handle, external, trustedPage, checkCleanup, retentionState };
})();
