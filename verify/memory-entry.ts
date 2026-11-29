/**
 * 跨会话记忆验证页（不进构建产物）。
 *
 * 记忆的硬要求只能在真实浏览器里验：存储是 IndexedDB，Node 里没有；
 * 也不能用 file:// 打开（Chromium 对 file:// 的 IndexedDB 行为不稳定），
 * 所以 verify/run_memory_check.py 会自己起一个 http 静态服务。
 *
 * 这里导出的是被测模块本身，不做任何替身：
 * - analyze：规则匹配（是否触发、提炼出什么、是否命中敏感/一次性内容）
 * - capture：完整写入路径（含按 key 覆盖、推进 history）
 * - restore：把某条历史值恢复成当前值（同样推进 history）
 * - list / remove / clear：读取、删除、清空
 * - factsBlock / prompt：拼出来的记忆段与完整系统提示词
 */
import {
  analyzeMemoryCandidate,
  formatFacts,
  loadFacts,
  rememberFromText,
  restoreMemory,
} from '../src/services/chat/memory.js'
import { buildSystemPrompt } from '../src/services/chat/systemPrompt.js'
import * as db from '../src/services/chat/db.js'

declare global {
  interface Window {
    __memory: {
      analyze: (text: string) => unknown
      capture: (text: string, sessionId: string) => Promise<unknown>
      restore: (id: string) => Promise<unknown>
      list: () => Promise<unknown>
      remove: (id: string) => Promise<void>
      clear: () => Promise<void>
      factsBlock: () => Promise<string>
      prompt: () => Promise<string>
      ready: true
    }
  }
}

window.__memory = {
  analyze: (text) => analyzeMemoryCandidate(text),
  capture: (text, sessionId) => rememberFromText(sessionId, text),
  restore: (id) => restoreMemory(id),
  list: () => loadFacts(),
  remove: (id) => db.deleteMemory(id),
  clear: () => db.clearMemories(),
  factsBlock: async () => formatFacts(await loadFacts()),
  prompt: async () => buildSystemPrompt(formatFacts(await loadFacts())),
  ready: true,
}

document.title = 'memory-probe-ready'
