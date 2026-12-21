// Directory handles stay in IndexedDB because chrome.storage cannot persist them.
globalThis.SuiyiLibraryFolder = (() => {
  let database;
  function db() {
    if (!database) database = new Promise((resolve, reject) => {
      const request = indexedDB.open('suiyi-library-folder', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('settings');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { database = null; reject(new Error('文件夹设置无法读取')); };
    });
    return database;
  }
  async function operation(mode, action) {
    const store = (await db()).transaction('settings', mode).objectStore('settings');
    return new Promise((resolve, reject) => {
      const request = action(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('文件夹设置保存失败'));
    });
  }
  function get() { return operation('readonly', store => store.get('backupDirectory')); }
  function set(handle) { return operation('readwrite', store => store.put(handle, 'backupDirectory')); }
  function clear() { return operation('readwrite', store => store.delete('backupDirectory')); }
  async function authorize(handle) {
    if (!handle) return null;
    if (await handle.queryPermission({ mode: 'readwrite' }) !== 'granted' && await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') {
      throw new Error('没有写入所选文件夹的权限，请重新选择并允许编辑文件');
    }
    return handle;
  }
  async function write(handle, filename, content) {
    await authorize(handle);
    const file = await handle.getFileHandle(filename, { create: true });
    const writable = await file.createWritable();
    try {
      await writable.write(content);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
  }
  return { get, set, clear, authorize, write };
})();
