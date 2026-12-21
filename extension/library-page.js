const byId = id => document.getElementById(id);
let selected, offset = 0, total = 0, requestVersion = 0, backupDirectory = null;
const api = async (action, values = {}) => {
  const response = await chrome.runtime.sendMessage({ type: 'library', action, ...values });
  if (response.error) throw new Error(response.error);
  return response.result;
};
const feedback = message => { byId('feedback').textContent = message; };
function saveFile(content, filename, mime = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type: mime })), link = document.createElement('a');
  link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function render() {
  if (!selected) { byId('title').textContent = '选择一条观看记录'; byId('transcript').value = ''; byId('source').hidden = true; return; }
  byId('title').textContent = selected.video.title;
  byId('meta').textContent = `${selected.transcript.completeness === 'full' ? '完整原文（网站提供）' : '部分原文（仅已取得内容）'} · ${selected.transcript.cues.length} 条 · 最近观看 ${new Date(selected.video.lastViewedAt).toLocaleString()} · 译文 ${selected.transcript.translations.length} 条（可能不完整）`;
  byId('source').href = selected.video.url; byId('source').hidden = false;
  byId('transcript').value = SuiyiLibraryCore.format(selected, byId('format').value);
}
async function list(append = false) {
  const version = ++requestVersion;
  try {
    if (!append) { offset = 0; byId('videos').replaceChildren(); }
    const result = await api('list', { options: { query: byId('query').value, offset, limit: 50 } });
    if (version !== requestVersion) return;
    total = result.total; offset += result.videos.length;
    byId('count').textContent = `${total} 个视频`; byId('more').hidden = offset >= total;
    for (const video of result.videos) {
      const button = document.createElement('button'); button.className = 'video';
      const title = document.createElement('strong'); title.textContent = video.title;
      const info = document.createElement('small'); info.textContent = `${video.site} · ${video.completeness === 'full' ? '完整字幕' : '部分字幕'} · ${video.cueCount} 条`;
      button.append(title, info);
      button.onclick = async () => {
        try {
          selected = await api('get', { id: video.id }); render(); feedback('');
          for (const entry of byId('videos').children) entry.classList.remove('selected');
          button.classList.add('selected');
        } catch (error) { feedback(error.message); }
      };
      byId('videos').append(button);
    }
  } catch (error) { feedback(error.message); }
}
function showApi(value) {
  byId('apiEnabled').checked = value.libraryApiConfig.enabled;
  byId('token').value = value.libraryApiConfig.token;
}
function updateRetentionHint() {
  const enabled = byId('retentionEnabled').checked;
  for (const id of ['maxVideos', 'cleanupBatchPercent']) byId(id).disabled = !enabled;
  const max = byId('maxVideos').valueAsNumber, percent = byId('cleanupBatchPercent').valueAsNumber;
  const valid = Number.isInteger(max) && max >= 1 && max <= 100000 && Number.isInteger(percent) && percent >= 1 && percent <= 50;
  byId('retentionHint').textContent = !enabled ? '自动清理已关闭，手动保存仍会记录配置。' : valid ? `视频数超过 ${max} 个时，本次将删除 ${Math.max(1, Math.floor(max * percent / 100))} 个最旧记录（上限的 ${percent}%，向下取整且至少 1 个）。` : '请输入有效整数：数量上限 1–100000，删除比例 1–50。';
}
function showRetention({ retention, cleanupStatus: status }) {
  byId('retentionEnabled').checked = retention.enabled;
  byId('maxVideos').value = retention.maxVideos;
  byId('cleanupBatchPercent').value = retention.cleanupBatchPercent;
  updateRetentionHint();
  if (!status?.lastCheckedAt) { byId('cleanupStatus').textContent = '尚未执行自动检查。'; return; }
  const checked = new Date(status.lastCheckedAt).toLocaleString();
  const cleaned = status.lastCleanedAt ? `最近实际清理：${new Date(status.lastCleanedAt).toLocaleString()}，当时删除 ${status.lastCleanedRemoved || 0} 条` : '尚未删除过记录';
  byId('cleanupStatus').textContent = `上次检查：${checked} · 本次检查删除 ${status.lastRemoved || 0} 条${Number.isFinite(status.lastTotal) ? ` · 上次统计 ${status.lastTotal} 个视频` : ''}\n${cleaned}${status.lastError ? `\n最近错误：${status.lastError}` : ''}`;
}
const tokenFormatter = new Intl.NumberFormat('zh-CN');
const averageFormatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatTokens = value => tokenFormatter.format(value);
const formatAverage = value => Number.isFinite(value) ? averageFormatter.format(value) : '—';
function renderUsage(stats) {
  const rows = SuiyiUsage.rows(stats), totals = SuiyiUsage.totals(stats);
  for (const [id, value] of [
    ['usageInput', totals.inputTokens], ['usageOutput', totals.outputTokens], ['usageTotal', totals.totalTokens], ['usageWords', totals.sourceWords],
    ['usageFootInput', totals.inputTokens], ['usageFootOutput', totals.outputTokens], ['usageFootTotal', totals.totalTokens], ['usageFootWords', totals.sourceWords]
  ]) byId(id).textContent = formatTokens(value);
  for (const [id, value] of [['usageAverage', totals.averageTokensPerWord], ['usageFootAverage', totals.averageTokensPerWord]]) byId(id).textContent = formatAverage(value);
  const body = byId('usageBody');
  body.replaceChildren();
  if (!rows.length) {
    const row = document.createElement('tr'), cell = document.createElement('td');
    cell.colSpan = 8; cell.className = 'muted'; cell.textContent = '暂无用量记录；功能上线后完成一次实际模型请求，这里会按模型累计。';
    row.append(cell); body.append(row);
  }
  for (const item of rows) {
    const row = document.createElement('tr');
    const values = [item.model, item.endpoint || '未知主机', formatTokens(item.inputTokens), formatTokens(item.outputTokens), formatTokens(item.totalTokens), formatTokens(item.sourceWords), formatAverage(item.averageTokensPerWord), item.updatedAt ? new Date(item.updatedAt).toLocaleString() : ''];
    values.forEach((value, index) => {
      const cell = document.createElement('td');
      cell.textContent = value;
      if (index === 0) cell.className = 'model';
      if (index === 1) cell.className = 'endpoint';
      row.append(cell);
    });
    body.append(row);
  }
  byId('usageUpdated').textContent = stats?.updatedAt ? `最近一次计量：${new Date(stats.updatedAt).toLocaleString()}。数据保存在本机，不包含 API Key 或字幕内容。` : '数据保存在本机，不包含 API Key 或字幕内容。';
}
async function loadUsage() {
  renderUsage(await api('usage'));
}
byId('refreshUsage').onclick = async () => {
  try { await loadUsage(); } catch (error) { feedback(error.message); }
};
byId('format').onchange = render;
let searchTimer;
byId('query').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => list(), 200); };
byId('more').onclick = () => list(true);
byId('historyEnabled').onchange = async () => {
  try { await api('setHistory', { enabled: byId('historyEnabled').checked }); feedback('观看记录设置已保存'); }
  catch (error) { feedback(error.message); }
};
byId('retentionEnabled').onchange = updateRetentionHint;
byId('maxVideos').oninput = updateRetentionHint;
byId('cleanupBatchPercent').oninput = updateRetentionHint;
byId('saveRetention').onclick = async () => {
  if (!byId('maxVideos').reportValidity() || !byId('cleanupBatchPercent').reportValidity()) return;
  const button = byId('saveRetention');
  button.disabled = true;
  try {
    const result = await api('setRetention', { config: { enabled: byId('retentionEnabled').checked, maxVideos: byId('maxVideos').valueAsNumber, cleanupBatchPercent: byId('cleanupBatchPercent').valueAsNumber } });
    showRetention(result);
    if (result.cleanupStatus?.lastRemoved) { selected = null; render(); }
    await list();
    feedback(result.cleanupError ? `设置已保存，但立即清理失败：${result.cleanupError}` : result.cleanupStatus?.lastRemoved ? `设置已保存，本次删除 ${result.cleanupStatus.lastRemoved} 条最旧记录` : '设置已保存并立即检查：当前未超过数量上限，无需删除');
  } catch (error) { feedback(error.message); }
  finally { button.disabled = false; }
};
byId('copy').onclick = async () => {
  try { if (!selected) throw new Error('请先选择视频'); await navigator.clipboard.writeText(byId('transcript').value); feedback('已复制'); }
  catch (error) { feedback(error.message); }
};
byId('download').onclick = () => {
  if (!selected) { feedback('请先选择视频'); return; }
  const format = byId('format').value;
  saveFile(byId('transcript').value, 'suiyi-transcript.' + (format === 'markdown' ? 'md' : format));
};
byId('chooseFolder').onclick = async () => {
  try {
    if (typeof window.showDirectoryPicker !== 'function') throw new Error('当前浏览器不支持选择本地文件夹，请使用新版 Chrome 或 Edge');
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await SuiyiLibraryFolder.set(handle);
    backupDirectory = handle;
    byId('folderName').textContent = handle.name;
    byId('clearFolder').hidden = false;
    feedback(`已设置备份文件夹：${handle.name}；点击“导出资料库 JSON”即可写入`);
  } catch (error) {
    if (error.name !== 'AbortError') feedback(error.message);
  }
};
byId('clearFolder').onclick = async () => {
  try {
    await SuiyiLibraryFolder.clear();
    backupDirectory = null;
    byId('folderName').textContent = '未设置；导出时使用浏览器默认下载位置';
    byId('clearFolder').hidden = true;
    feedback('已清除备份文件夹位置，已有备份文件未删除');
  } catch (error) { feedback(error.message); }
};
byId('exportAll').onclick = async () => {
  try {
    // Request permission before awaiting the export so the click activation is still valid.
    const handle = backupDirectory ? await SuiyiLibraryFolder.authorize(backupDirectory) : null;
    const content = JSON.stringify(await api('export'), null, 2);
    if (handle) {
      await SuiyiLibraryFolder.write(handle, 'suiyi-library.json', content);
      feedback(`已备份到 ${handle.name}/suiyi-library.json，可交给 AI 或 MCP 工具读取`);
    } else {
      saveFile(content, 'suiyi-library.json', 'application/json');
      feedback('资料库 JSON 已导出，可交给 AI 或 MCP 工具读取');
    }
  } catch (error) { feedback(error.message); }
};
byId('remove').onclick = async () => {
  if (!selected || !confirm('删除这条视频的本地观看记录和字幕？')) return;
  try { await api('remove', { id: selected.video.id }); selected = null; render(); await list(); feedback('已删除'); }
  catch (error) { feedback(error.message); }
};
byId('apiEnabled').onchange = async () => {
  try { showApi(await api('setApi', { enabled: byId('apiEnabled').checked })); feedback('本机只读接口设置已保存'); }
  catch (error) { feedback(error.message); }
};
byId('rotateToken').onclick = async () => {
  if (!byId('apiEnabled').checked) { feedback('请先开启本机只读接口'); return; }
  try { showApi(await api('setApi', { enabled: true })); feedback('访问密钥已更换，旧密钥已失效'); }
  catch (error) { feedback(error.message); }
};
byId('copyToken').onclick = async () => {
  try { if (!byId('token').value) throw new Error('请先开启本机只读接口'); await navigator.clipboard.writeText(byId('token').value); feedback('已复制接口访问密钥，请勿公开分享'); }
  catch (error) { feedback(error.message); }
};
byId('extensionId').textContent = chrome.runtime.id;
byId('apiExample').textContent = `chrome.runtime.sendMessage("${chrome.runtime.id}", {\n  jsonrpc: "2.0", id: 1, method: "videos.list",\n  params: { token: "你的资料库访问密钥", limit: 20 }\n}, console.log);`;
(async () => {
  try {
    const settings = await api('settings');
    byId('historyEnabled').checked = settings.historyEnabled;
    showRetention(settings);
    showApi(await api('apiSettings'));
    await loadUsage().catch(error => feedback(`Token 用量读取失败：${error.message}`));
    try { showRetention(await api('cleanup')); }
    catch (error) { feedback(`自动清理检查失败：${error.message}`); }
    await list();
    backupDirectory = await SuiyiLibraryFolder.get();
    if (backupDirectory) {
      const permission = await backupDirectory.queryPermission?.({ mode: 'readwrite' });
      byId('folderName').textContent = backupDirectory.name + (permission === 'granted' ? '' : '（导出时需重新授权）');
      byId('clearFolder').hidden = false;
    }
  } catch (error) { feedback(error.message); }
})();
