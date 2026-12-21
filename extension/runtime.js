globalThis.SuiyiRuntime = (() => {
  const invalidatedResult = { error: '插件已更新，请刷新页面', extensionInvalidated: true };

  function isContextInvalidated(error) {
    return /Extension context invalidated/i.test(error?.message || String(error));
  }

  function connect(onInvalidated = () => {}) {
    let invalidated = false;

    function invalidate() {
      if (invalidated) return;
      invalidated = true;
      onInvalidated();
    }

    function fail(error) {
      if (isContextInvalidated(error)) {
        invalidate();
        return Promise.resolve(invalidatedResult);
      }
      return Promise.reject(error);
    }

    function sendMessage(message) {
      if (invalidated) return Promise.resolve(invalidatedResult);
      try {
        return Promise.resolve(chrome.runtime.sendMessage(message)).catch(fail);
      } catch (error) {
        return fail(error);
      }
    }

    function onMessage(listener) {
      if (invalidated) return;
      try {
        chrome.runtime.onMessage.addListener(listener);
      } catch (error) {
        fail(error).catch(() => {});
      }
    }

    return { sendMessage, onMessage, isInvalidated: () => invalidated };
  }

  return { connect, isContextInvalidated };
})();
