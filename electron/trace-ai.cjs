'use strict';

const path = require('node:path');
const { createAIProvider } = require('./trace-ai-api.cjs');
const { buildAIPreview } = require('./trace-ai-evidence.cjs');

function createAI(store, profile, safeStorage) {
  const provider = createAIProvider({ settingsFile: path.join(profile, 'ai-settings.json'), safeStorage });
  let selection = null;

  function requireEnabled() {
    if (!provider.state().enabled) throw Error('请在监控设置中配置并启用 AI。');
  }

  function matches(ref) {
    return selection && selection.type === ref?.type && selection.id === ref?.id;
  }

  function reset() {
    selection = null;
    provider.cancel();
  }

  return {
    state: provider.state,
    save(settings) {
      const state = provider.save(settings);
      reset();
      return state;
    },
    clear() {
      const state = provider.clear();
      reset();
      return state;
    },
    async preview(ref) {
      requireEnabled();
      if (!['version', 'mail'].includes(ref?.type) || !Number.isSafeInteger(ref.id) || ref.id < 1)
        throw Error('请选择要查看的来稿或历史版本。');
      reset();
      const request = { type: ref.type, id: ref.id };
      if (ref.baseVersionId != null) {
        if (ref.type !== 'mail' || !Number.isSafeInteger(ref.baseVersionId) || ref.baseVersionId < 1)
          throw Error('请选择有效的工作稿版本作为比对基准。');
        request.baseVersionId = ref.baseVersionId;
      }
      selection = request;
      const prepared = await buildAIPreview(store, request);
      if (selection !== request) throw Error('已关闭这次预览。');
      request.preview = prepared;
      return prepared;
    },
    async generate(ref) {
      requireEnabled();
      if (!matches(ref) || selection.baseVersionId !== (ref.baseVersionId ?? undefined) ||
          !selection.preview || selection.preview.evidence !== ref.evidence)
        throw Error('请重新打开预览并核对要发送的摘录。');
      // 网络请求只使用主进程中已经预览的摘录。文件更新或页面提供额外文本均不会扩大发送范围。
      const selected = selection;
      const result = await provider.generate(selected.preview);
      if (selection !== selected) throw Error('已关闭这次分析。');
      return result;
    },
    cancel(ref) {
      if (matches(ref)) reset();
    },
    close() {
      selection = null;
      provider.close();
    },
  };
}

module.exports = { createAI };
