/**
 * 把「换成商务藏蓝」这句话解析成配色参数。
 *
 * 为什么不用模型：`recolorDialogState.ts` 里定了一条硬原则 —— 改配色是纯前端运算，
 * 不能绑在 API Key 上。没 Key、断网、余额不足时，「把 PPT 换成商务藏蓝」照样得能用。
 * 所以这里是**纯本地关键词匹配**，零依赖、零延迟、结果可预期。
 *
 * 它做的是「话 → 参数」，不是「话 → 改色」：真正改色的仍是 buildPaletteMapping，
 * 本模块只负责把 h 值算出来。所以解析错了最坏情况是「颜色不对」，不会改坏文件。
 *
 * 覆盖三件事：
 *   1. 说出色名（商务藏蓝 / 酒红 / 青绿…）→ 目标色相角
 *   2. 说出感受（更商务 / 更高档 / 不要那么俗气）→ 色相 + 饱和度倾向
 *   3. 说出要锁的东西（保留 logo 的红色）→ lockHexes 提示
 */

import { BUSINESS_TONE, PALETTE_PRESETS } from '../pptx/recolor.js'
import type { ToneAdjust } from '../pptx/recolor.js'

export type PaletteRequest = {
  /** 目标色相（0-360）；null 表示没解析出色相 */
  hue: number | null
  /** 要不要压饱和压明度（「更商务」「更高档」时为 true） */
  tone?: ToneAdjust
  /** 命中的原话片段，用于在界面上告诉她「我理解成了这个」 */
  matched: string
  /** 她说的是预设里的哪一个；没有就是自定义色相 */
  presetId?: string
}

/**
 * 色名 → 色相角。
 *
 * 顺序有意义：更具体的词必须排在更泛的词前面，否则「藏蓝」会被「蓝」抢先命中，
 * 「酒红」会被「红」抢先命中 —— 而它们的角度差 20~30 度，出来的效果肉眼可辨。
 */
const HUE_WORDS: { re: RegExp; hue: number; id?: string }[] = [
  // 蓝系
  { re: /藏蓝|藏青|海军蓝|navy/i, hue: 215, id: 'navy' },
  { re: /灰蓝|蓝灰|雾霾蓝|莫兰迪蓝/, hue: 205, id: 'slate' },
  { re: /天蓝|浅蓝|淡蓝|湖蓝/, hue: 200 },
  { re: /宝蓝|钴蓝|皇家蓝/, hue: 220 },
  { re: /深蓝|暗蓝|墨蓝/, hue: 225 },
  { re: /蓝/, hue: 215 },
  // 青 / 绿
  { re: /青绿|墨绿|tiffany|蒂芙尼/i, hue: 180, id: 'teal' },
  { re: /薄荷|青/, hue: 175 },
  { re: /橄榄|军绿/, hue: 80 },
  { re: /绿/, hue: 145 },
  // 红 / 粉 / 紫
  { re: /酒红|勃艮第|砖红|maroon|burgundy/i, hue: 350, id: 'wine' },
  { re: /玫红|玫瑰红|品红|洋红/, hue: 335 },
  { re: /桃红|粉红|浅粉/, hue: 345 },
  { re: /红/, hue: 0 },
  { re: /紫|薰衣草|丁香/, hue: 275 },
  // 暖色
  { re: /橙|橘/, hue: 28 },
  { re: /琥珀|金|香槟/, hue: 42 },
  { re: /黄/, hue: 50 },
  { re: /棕|咖|驼|褐/, hue: 25 },
  // 无彩色：走饱和度为 0 的特殊处理，见 resolveAchromatic
  { re: /黑|深灰|炭灰/, hue: 0 },
  { re: /灰|中性/, hue: 210 },
  { re: /白|素|干净|简洁/, hue: 210 },
]

/** 无彩色：保色相但把饱和度拉到很低，比「选个色相」更接近她们说的话 */
const ACHROMATIC = /黑|灰|白|素|干净|简洁|极简|无色/

/** 「更高档 / 更商务」这类：不换色相，只降饱和度、提明度感 */
const MUTE_WORDS = /商务|高档|高级|沉稳|稳重|低调|素雅|大气|专业|正式|不?要?那么?花|俗气|土/

/** 明确要鲜艳时不能降饱和 */
const VIVID_WORDS = /鲜艳|亮眼|活泼|鲜艳|强烈|高饱和/

/** 「保留 / 别动 / 锁定」后面的东西不参与换色 */
const LOCK_WORDS = /保留|别动|不要动|锁定|保持原来的?|不改/

/**
 * 从一句话里解析配色请求。
 *
 * 没解析出色相时返回 hue: null，调用方应提示「没说清要哪种颜色」而不是瞎猜 ——
 * 瞎猜会把她的 PPT 染成随机颜色，比不做更糟。
 */
export const parsePaletteRequest = (raw: string): PaletteRequest => {
  const text = raw.trim()
  if (!text) {
    return { hue: null, matched: '' }
  }
  const wantsBusiness = MUTE_WORDS.test(text) && !VIVID_WORDS.test(text)

  // 先试预设全名，命中就同时拿到 id 与它自带的调性
  for (const preset of PALETTE_PRESETS) {
    if (text.includes(preset.label)) {
      return {
        hue: preset.hue,
        presetId: preset.id,
        tone: preset.tone,
        matched: preset.label,
      }
    }
  }

  for (const { re, hue, id } of HUE_WORDS) {
    const hit = text.match(re)
    if (hit) {
      const achromatic = ACHROMATIC.test(hit[0])
      return {
        hue,
        presetId: id,
        // 说了「商务/高档」就压饱和压明度；但「黑色/灰色」本来就低饱和，再压会糊成一片
        tone: wantsBusiness && !achromatic ? BUSINESS_TONE : undefined,
        matched: hit[0],
      }
    }
  }

  // 只说了感受没说颜色：「弄商务一点」—— 色相不动，只调调性
  const mute = text.match(MUTE_WORDS)
  if (mute) {
    return { hue: null, tone: BUSINESS_TONE, matched: mute[0] }
  }
  return { hue: null, matched: '' }
}

/**
 * 这句话里有没有「保留某个颜色」的意图。
 *
 * 只做提示，不自动锁定：锁定哪个颜色需要看她的文件里有什么，
 * 那是 RecolorPanel 拿到 ColorInfo 之后才能判断的事。
 */
export const mentionsLock = (raw: string): boolean => LOCK_WORDS.test(raw)
