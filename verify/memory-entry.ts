/**
 * 跨会话记忆（M8）验证页（不进构建产物）。
 *
 * 记忆的第一条硬要求是「存进去 → 刷新 → 还在」。这条只能在真实浏览器里验：
 * 存储是 IndexedDB，Node 里没有；也不能用 file:// 打开（Chromium 对 file:// 的
 * IndexedDB 行为不稳定），所以 verify/run_memory_check.py 会自己起一个 http 静态服务。
 *
 * 这里导出的是被测模块本身，不做任何替身：
 * - analyze：规则匹配（是否触发、提炼出什么、是否命中敏感内容）
 * - capture：完整写入路径（含按 key 覆盖）
 * - list / remove：读取与删除
 * - prompt：拼出来的系统提示词（用来断言事实出现在 OFFICE_GUIDE 之前）
 */
import {
  analyzeMemoryCandidate,
  formatFacts,
  rememberFromText,
} from '../src/services/chat/memory.js'
import { buildSystemPrompt } from '../src/services/chat/systemPrompt.js'
import * as db from '../src/services/chat/db.js'

declare global {
  interface Window {
    __memory: {
      analyze: (text: string) => unknown
      capture: (text: string, sessionId: string) => Promise<unknown>
      list: () => Promise<unknown>
      remove: (id: string) => Promise<void>
      clear: () => Promise<void>
      prompt: () => Promise<string>
      ready: true
    }
  }
}

window.__memory = {
  analyze: (text) => analyzeMemoryCandidate(text),
  capture: (text, sessionId) => rememberFromText(sessionId, text),
  list: () => db.loadMemories(),
  remove: (id) => db.deleteMemory(id),
  clear: () => db.clearMemories(),
  prompt: async () => buildSystemPrompt(formatFacts(await db.loadMemories())),
  ready: true,
}

document.title = 'memory-probe-ready'
