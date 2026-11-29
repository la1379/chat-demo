/**
 * 跨会话记忆：从对话里提炼「以后都这样」的事实，下次对话自动带上。
 *
 * 为什么不用模型总结历史：一来每轮都总结既费钱又会编（模型很容易把客套话
 * 当成偏好），二来她的会话是本地 IndexedDB，没有后端，一次全量总结要重读整段历史。
 * 所以这里走**规则触发**：只有她说出「以后都…」「记住…」「我们公司…」这类话时才提炼，
 * 提炼过程纯字符串运算、零 token、结果可预期。
 *
 * 提炼不出来或可疑的内容一律不记，宁可少记也不记错 —— 记错的偏好会在之后
 * 每一次对话里持续误导模型，比不记更糟。
 */
import { createId } from '../../utils/id.js'
import * as db from './db.js'
import type { MemoryFact } from './types.js'

/** 提炼结果；rejected 表示命中了敏感/不可记内容，界面据此提示「这条没记」 */
export type MemoryAnalysis = {
  facts: Pick<MemoryFact, 'key' | 'value'>[]
  /** 被拦下的原因；只有一条，因为一句话通常只触发一种拦截 */
  rejected?: { reason: 'secret' | 'client' | 'money' | 'storage'; matched: string }
  /** 触发方式：explicit 是「记住…」这类明确要求，auto 是「以后都…」这类规则推断 */
  trigger?: 'explicit' | 'auto'
}

/** 一句事实最多这么长；超过说明是任务描述而不是可复用事实 */
const MAX_FACT_LENGTH = 30
/** 剥离触发词后至少要有这么多字，否则是「以后按公司规定办」这种空话 */
const MIN_FACT_LENGTH = 3
/** 整句在这个长度内就整句保留（「我姓王，叫我王姐」），超过则只取第一个分句 */
const WHOLE_CLAUSE_LIMIT = 18

/**
 * 明确要求记住 —— 她说了「记住」两个字，等于给了一个人可以当面确认的许可。
 * 只有这种触发方式下的金额才允许记录。
 */
const EXPLICIT = [
  /^(?:请|麻烦你?)?帮我记住[，,:：\s]*/,
  /^(?:请|麻烦你?)?记一下[，,:：\s]*/,
  /^(?:请|麻烦你?)?记住[，,:：\s]*(?:这个|这点|这条)?[：:，,]?\s*/,
]

/** 规则推断：语气上像在陈述长期做法，但没有明确说「记住」 */
const AUTO = [
  /^(?:以后|今后|下次)(?:都|一直|一律|全都|全部|永远)?/,
  /^(?:我们|我)(?:公司|这边|厂|单位)/,
]

/** 空话：剥离触发词后只剩这些，说明没有可复用的事实 */
const VAGUE = /^(?:按|照|听|看)[^。！？\n]{0,6}(?:规定|要求|流程|情况|安排|办|来)$|看着办|再说吧?$/

/** 无论她说什么都不能自动记的内容 */
const SECRET_PATTERNS: { reason: 'secret'; re: RegExp }[] = [
  { reason: 'secret', re: /\bsk-[A-Za-z0-9_-]{12,}/ },
  { reason: 'secret', re: /(?:api[\s_-]?key|密钥|口令|密码)\s*(?:是|为|[:：=])\s*\S+/i },
  { reason: 'secret', re: /\bBearer\s+[A-Za-z0-9._-]{12,}/i },
]

/** 客户名单：出现在名单语境里时整句不记 */
const CLIENT_PATTERN =
  /(?:客户|甲方|乙方|供应商)(?:名单|列表|是|为|有)[^。！？\n]{0,40}(?:[,，、；;]|等)/

/** 金额：弱触发（不是明确说「记住」）时拦下 */
const MONEY_PATTERN = /\d+(?:\.\d+)?\s*(?:元|万|块|千|亿|美元|人民币)|[¥￥]\s*\d/

/**
 * 取第一个分句。整段话往往夹着一堆操作要求（「以后都用这个模板…数字也照抄」），
 * 那是任务不是事实；只取最前面那一段，长度闸门再兜一次底。
 */
const firstClause = (text: string): string => (text.split(/[。！？\n!?]/)[0] ?? '').split(/[，,；;]/)[0] ?? ''

/** 归并到有限的主题键，同主题覆盖而不是越记越多 */
const subjectKey = (value: string): string => {
  if (/配色|颜色|色调|色系|色卡|藏蓝|深蓝|浅蓝|蓝灰|灰蓝|橙色|红色|绿色|紫色|灰色/.test(value)) {
    return '配色偏好'
  }
  if (/字体|字号/.test(value)) {
    return '字体偏好'
  }
  if (/模板|版式/.test(value)) {
    return '模板偏好'
  }
  if (/叫我|称呼|姓|名字/.test(value)) {
    return '称呼'
  }
  if (/报表|表格|excel/i.test(value)) {
    return '报表偏好'
  }
  if (/邮件/.test(value)) {
    return '邮件偏好'
  }
  return '其他偏好'
}

/**
 * 判一句话能不能变成事实。纯函数，不发请求、不写库，验证与界面都直接调它。
 */
export const analyzeMemoryCandidate = (raw: string): MemoryAnalysis => {
  const text = raw.trim()
  if (!text) {
    return { facts: [] }
  }
  for (const { reason, re } of SECRET_PATTERNS) {
    const matched = text.match(re)?.[0]
    if (matched) {
      return { facts: [], rejected: { reason, matched } }
    }
  }

  // 先从原文剥掉触发词；「记住，以后不要…」这种两层触发的要把两层都剥掉
  let body = text
  let trigger: MemoryAnalysis['trigger']
  for (const re of EXPLICIT) {
    if (re.test(body)) {
      body = body.replace(re, '')
      trigger = 'explicit'
      break
    }
  }
  if (!trigger) {
    for (const re of AUTO) {
      if (re.test(body)) {
        body = body.replace(re, '')
        trigger = 'auto'
        break
      }
    }
  }
  if (!trigger) {
    return { facts: [] }
  }
  // 「记住，以后不要…」是两层触发，第二层的「以后」也要剥掉，否则存下来的事实
  // 会以「以后」开头，拼进提示词时变成「- 以后不要用橙色」这种口语残留
  for (const re of AUTO) {
    if (re.test(body)) {
      body = body.replace(re, '')
      break
    }
  }
  body = body.trim()

  // 长度闸门量整句而不是第一个分句：一整段话几乎总是任务描述
  if (body.length < MIN_FACT_LENGTH || body.length > MAX_FACT_LENGTH) {
    return { facts: [] }
  }
  if (CLIENT_PATTERN.test(body)) {
    return { facts: [], rejected: { reason: 'client', matched: body }, trigger }
  }
  if (trigger === 'auto' && MONEY_PATTERN.test(body)) {
    return { facts: [], rejected: { reason: 'money', matched: body }, trigger }
  }

  // 短句整句保留（「我姓王，叫我王姐」）；长句只取第一个分句，那才是事实本体
  const fact = (body.length <= WHOLE_CLAUSE_LIMIT ? body : firstClause(body)).trim()
  if (fact.length < MIN_FACT_LENGTH || VAGUE.test(fact)) {
    return { facts: [] }
  }
  return { facts: [{ key: subjectKey(fact), value: fact }], trigger }
}

type Listener = (result: { rejected: MemoryAnalysis['rejected']; added: MemoryFact[] }) => void
const listeners = new Set<Listener>()

/** 订阅提炼结果；界面用它提示「记下了 / 这条没记，因为…」 */
export const onMemoryCapture = (listener: Listener) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 从她说的一句话里提炼并落库。没有命中触发词时静默返回空，
 * 命中但被拦下时通知界面（记忆不能静默失败 —— 她得知道为什么没记）。
 *
 * 调用点只有一个：store 里读完成提示词快照之后、发请求之前。
 * 这样「本轮说的话」永远不会进「本轮请求」，只从下一轮开始生效。
 */
export const rememberFromText = async (
  sessionId: string,
  text: string
): Promise<{ facts: MemoryFact[]; rejected?: MemoryAnalysis['rejected'] }> => {
  const analysis = analyzeMemoryCandidate(text)
  if (!analysis.facts.length) {
    if (analysis.rejected) {
      listeners.forEach((listener) => listener({ rejected: analysis.rejected, added: [] }))
    }
    return { facts: [], rejected: analysis.rejected }
  }
  const added: MemoryFact[] = []
  try {
    for (const fact of analysis.facts) {
      added.push(
        await db.saveMemory({
          id: createId(),
          key: fact.key,
          value: fact.value,
          sourceSessionId: sessionId,
          updatedAt: Date.now(),
        })
      )
    }
  } catch (error) {
    // 写库失败不打断对话，但必须让她知道这条没记住 —— 否则她会以为记住了
    db.reportStorageError('save memory')(error)
    listeners.forEach((listener) => listener({ rejected: { reason: 'storage', matched: '' }, added: [] }))
    return { facts: [], rejected: { reason: 'storage', matched: '' } }
  }
  listeners.forEach((listener) => listener({ added, rejected: undefined }))
  return { facts: added }
}

export const loadFacts = (): Promise<MemoryFact[]> => db.loadMemories()

export const forgetFact = (id: string): Promise<void> => db.deleteMemory(id)

/** 清空全部；返回条数供界面确认 */
export const forgetAll = (): Promise<number> => db.clearMemories()

/**
 * 把事实拼成提示词的一段。
 *
 * 放在 OFFICE_GUIDE 之前而不是之后：OFFICE_GUIDE 是一大段格式说明，
 * 模型对结尾更敏感；她的个人偏好比输出格式更重要，放前面更稳。
 */
export const formatFacts = (facts: MemoryFact[]): string => {
  if (!facts.length) {
    return ''
  }
  const lines = facts.map((fact) => `- ${fact.value}`)
  return [
    '## 她之前说过的（跨会话记住的事）',
    '',
    '下面这些是她在过去的对话里明确要求记住的，回答时按这些来，不要重新问她：',
    '',
    ...lines,
    '',
  ].join('\n')
}
