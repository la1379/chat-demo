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
  rejected?: {
    reason: 'secret' | 'client' | 'money' | 'oneshot' | 'storage'
    matched: string
  }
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

/**
 * 只在明确说「记住」时才可能记的触发词以外的判断都不变；
 * 这里定义「偏好类词」——「我们公司…」这一支必须有它才记。
 *
 * 为什么：「我们公司是做辅料采购的」是背景介绍，不是偏好；
 * 「我们公司的PPT模板是蓝灰的」才是可复用的偏好。少了这道闸门，
 * 任何一句以「我们公司」开头的话都会被当成长期设定。
 */
const PREFERENCE_WORDS = /配色|颜色|色调|色系|色卡|字体|字号|模板|版式|称呼|叫我|报表|表格|excel|邮件/i

/**
 * 一次性指令的指向词：出现这些，说明她说的是「这一份文件」的具体要求，
 * 而不是长期做法。
 *
 * 判据的形态很重要 —— 最初的规则只看句首是不是「以后」，于是
 * 「以后把第2页改成蓝色」被判成偏好，存进去之后模型每轮都往那个方向靠。
 * 「以后」只说明她预期下次也这样，不说明她说的是一个可复用的规则。
 *
 * 这些词一旦出现就**判为不记**，而不是「记了再标注」：存进去就会污染提示词。
 */
const ONESHOT_PATTERN =
  /第\s*[0-9一二三四五六七八九十百]+\s*页|这一?页|那页|这页|这一?份|那份|这一?次|那次|这个文件|那个文件|改成|换成|改一下|换一下|删除|删掉|加个|去掉|插入/

/** 标记 AUTO 里哪一条是「我们公司…」分支（程序判断，不靠猜正则文字） */
const COMPANY_TRIGGER = /公司/

/** 「我们公司」这一支剥离触发词后可能残留一个「的」，它不是事实的一部分 */
const LEADING_DE = /^的\s*/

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

/**
 * 归并到有限的主题键，同主题覆盖而不是越记越多。
 *
 * 判据是「这句话说的是哪个**对象**」，不是「出现了哪个词」。两者经常不一致：
 * - 「标题都用红色」出现了颜色词，但对象是标题 —— 归进配色就会冲掉整体配色；
 * - 「PPT模板是蓝灰的」出现了颜色词，但对象是模板 —— 同理，冲掉的是配色那条。
 * - 「用深海蓝」没有命中任何颜色词表，但对象就是配色本身 —— 漏判会让它新建一条，
 *   于是「商务藏蓝」和「深海蓝」并存，提示词里自相矛盾。
 *
 * 所以顺序是：**对象词（部位 / 载体）优先，颜色词兜底**。
 */
const SUBJECT_RULES: { key: string; re: RegExp }[] = [
  { key: '称呼', re: /叫我|称呼|姓|名字/ },
  { key: '排版偏好', re: /标题|页脚|页眉|正文|字号/ },
  { key: '字体偏好', re: /字体/ },
  { key: '模板偏好', re: /模板|版式|母版/ },
  { key: '报表偏好', re: /报表|表格|excel/i },
  { key: '邮件偏好', re: /邮件/ },
]

/**
 * 颜色词：只在上面所有对象词都没命中时才用它定性。
 *
 * 不用「穷举颜色名」的写法 —— 实测「深海蓝」不在词表里，于是它新建了一条
 * 而不是覆盖「商务藏蓝」，两条并存、提示词自相矛盾。改用「色系字 + 可选『色』」
 * 兜底：商务藏蓝、深海蓝、蓝灰、雾霾蓝、莫兰迪灰全都能落进来。
 * 「商务风 / 高级感 / 素雅」这类没有色字的描述词另列。
 */
const COLOR_WORDS =
  /配色|颜色|色调|色系|色卡|[蓝红绿黄橙紫灰黑粉棕青褐金白银](?:色)?|商务风?|高级感|素雅|复古|清新|莫兰迪|马卡龙/

/**
 * 剥离触发词后常残留的填充字：「以后**都**用商务藏蓝」剥掉「以后都」还剩「用商务藏蓝」。
 * 这些字不承载语义，留着会让拼进提示词的那一行读起来像半句话。
 * 刻意不收「按」：「按公司规定办」要靠 VAGUE 判成空话，收了就会被误记。
 */
const LEADING_FILLER = /^(?:都|也|就|要|用|把)+/

const subjectKey = (value: string): string => {
  for (const { key, re } of SUBJECT_RULES) {
    if (re.test(value)) {
      return key
    }
  }
  return COLOR_WORDS.test(value) ? '配色偏好' : '其他偏好'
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
  let companyTrigger = false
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
        companyTrigger = COMPANY_TRIGGER.test(re.source)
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
      companyTrigger ||= COMPANY_TRIGGER.test(re.source)
      body = body.replace(re, '')
      break
    }
  }
  // 「我们公司的PPT模板…」剥掉「我们公司」后剩下「的PPT模板…」，那个「的」不是事实的一部分
  if (companyTrigger) {
    body = body.replace(LEADING_DE, '')
  }
  body = body.trim()

  // 长度闸门量整句而不是第一个分句：一整段话几乎总是任务描述
  if (body.length < MIN_FACT_LENGTH || body.length > MAX_FACT_LENGTH) {
    return { facts: [] }
  }
  // 一次性指令：指向「第 2 页 / 这一份 / 换成蓝色」这类具体对象，说明是一次操作而不是长期做法。
  // 必须**判为不记**，不是「记了再标注」—— 存进库就会污染之后每一轮的提示词。
  if (ONESHOT_PATTERN.test(body)) {
    return { facts: [], rejected: { reason: 'oneshot', matched: body }, trigger }
  }
  // 「我们公司…」这一支必须带偏好类词才记，否则背景介绍（「我们公司是做辅料采购的」）会被当设定
  if (companyTrigger && !PREFERENCE_WORDS.test(body)) {
    return { facts: [] }
  }
  if (CLIENT_PATTERN.test(body)) {
    return { facts: [], rejected: { reason: 'client', matched: body }, trigger }
  }
  if (trigger === 'auto' && MONEY_PATTERN.test(body)) {
    return { facts: [], rejected: { reason: 'money', matched: body }, trigger }
  }

  // 短句整句保留（「我姓王，叫我王姐」）；长句只取第一个分句，那才是事实本体
  let fact = (body.length <= WHOLE_CLAUSE_LIMIT ? body : firstClause(body)).trim()
  // 再剥一层开头的填充字（「都/也/就/要/用/把」），让存下来的是「商务藏蓝」而不是「用商务藏蓝」
  fact = fact.replace(LEADING_FILLER, '').trim()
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
 * 把被覆盖掉的上一版恢复成当前值。
 *
 * 走和覆盖同一条路（当前值也推进 history），所以恢复本身还能被恢复，
 * 形成一条能来回的反悔链，而不是单向撤销。
 */
export const restoreMemory = (id: string): Promise<MemoryFact | undefined> =>
  db.restoreMemoryValue(id)

/**
 * 把事实拼成提示词的一段。
 *
 * 放在 OFFICE_GUIDE 之前而不是之后：OFFICE_GUIDE 是一大段格式说明，
 * 模型对结尾更敏感；她的个人偏好比输出格式更重要，放前面更稳。
 *
 * 措辞上刻意**不写**「按这些来、不要重新问她」：
 * 记忆是从口语里规则提炼出来的，难免混进一次性的具体要求；
 * 若提示词要求模型无条件照做，一条过时的记录就会在之后每一次对话里
 * 被当成硬约束。所以把这层判断交给模型 —— 相关性由它在当前任务里判。
 */
export const formatFacts = (facts: MemoryFact[]): string => {
  if (!facts.length) {
    return ''
  }
  const lines = facts.map((fact) => `- ${fact.value}`)
  return [
    '## 她之前提过的（跨会话记下的）',
    '',
    '下面这些是她在过去对话里提过的做法或偏好。与当前任务相关就照着做；',
    '如果是针对别的文件或场合的具体要求，不要套用到这次。',
    '（她可以随时在「记住的这些」里删掉）',
    '',
    ...lines,
    '',
  ].join('\n')
}
