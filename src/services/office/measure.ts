/**
 * 版面度量：把 Python 侧 `measure.py` 的判决搬进浏览器。
 *
 * 为什么必须在浏览器里量：生成 pptx 时没有 PowerPoint COM，也拿不到 msyh.ttf。
 * 但**排版决策不能边画边量**——一次生成要几百次「这段字在 18pt 下多宽」，
 * 每次都问 canvas 会非常慢，而且 PptxGenJS 的矩形一旦落了就不能回头改。
 *
 * 做法：用 canvas 在模块加载时把字符宽度缓存成表。每个字号只建一次
 * canvas context，同一字符第二次出现直接查表。
 *
 * 与 Python 侧的差异（必须知道）：
 *   · Python 用 msyh.ttc 精确度量，这里用浏览器的 'Microsoft YaHei' 字体族
 *   · 同一台 Windows 上两者都是 msyh，误差在 1% 量级
 *   · 非 Windows 环境会回退到 sans-serif，此时只能保证「中文 1 em、西文 0.55 em」
 *     的粗估——所以服务端那边仍要跑 self_check.py 复核
 */

const PT_TO_PX = 96 / 72

/** 中/日/韩 + 全角标点 */
const isCjk = (code: number): boolean =>
  (code >= 0x2e80 && code <= 0x9fff) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xff00 && code <= 0xffef)

type Cache = Map<string, number>

const caches = new Map<number, Cache>()
let ctx: CanvasRenderingContext2D | null = null
let measureBlocked = false

const getCtx = (): CanvasRenderingContext2D | null => {
  if (ctx || measureBlocked) {
    return ctx
  }
  try {
    const canvas = document.createElement('canvas')
    const got = canvas.getContext('2d')
    if (!got) {
      measureBlocked = true
      return null
    }
    ctx = got
  } catch {
    measureBlocked = true
  }
  return ctx
}

/** 粗估：中文按 1 em，西文按 0.55 em。canvas 不可用或字体未装载时的兜底 */
const estimatePx = (text: string, sizePt: number): number => {
  let em = 0
  for (const ch of text) {
    em += isCjk(ch.codePointAt(0) ?? 0) ? 1.0 : 0.55
  }
  return em * sizePt * PT_TO_PX
}

/**
 * 这段文字在指定字号下的宽度（英寸）。
 * 结果按 (字号, 字体) 缓存，同一页里重复的短词不会重复测量。
 */
export const textWidthIn = (text: string, sizePt: number, latin = 'Arial'): number => {
  if (!text) {
    return 0
  }
  const px = sizePt * PT_TO_PX
  let cache = caches.get(px)
  if (!cache) {
    cache = new Map()
    caches.set(px, cache)
  }
  const key = latin + '\u0000' + text
  const hit = cache.get(key)
  if (hit !== undefined) {
    return hit / 96
  }
  const c = getCtx()
  let widthPx: number
  if (!c) {
    widthPx = estimatePx(text, sizePt)
  } else {
    c.font = `${px}px "Microsoft YaHei", ${latin}, sans-serif`
    widthPx = c.measureText(text).width
  }
  cache.set(key, widthPx)
  return widthPx / 96
}

/** 在给定框宽下这段文字折成几行（中文逐字断行，与 PowerPoint 行为一致） */
export const wrapLines = (text: string, sizePt: number, boxWidthIn: number): number => {
  if (!text) {
    return 1
  }
  const limit = boxWidthIn
  let lines = 1
  let used = 0
  for (const ch of text) {
    if (ch === '\n') {
      lines += 1
      used = 0
      continue
    }
    const w = textWidthIn(ch, sizePt)
    if (used + w > limit && used > 0) {
      lines += 1
      used = w
    } else {
      used += w
    }
  }
  return lines
}

/** 这段文字在框宽下需要的高度（英寸） */
export const textHeightIn = (
  text: string,
  sizePt: number,
  boxWidthIn: number,
  lineFactor = 1.3
): number => wrapLines(text, sizePt, boxWidthIn) * sizePt * lineFactor / 72

/** 一列的最小可读宽度：最长那个值一行放得下的宽度 + 左右内边距 */
export const minColWidthIn = (
  values: (string | number | null)[],
  sizePt: number,
  padIn = 0.22
): number => {
  let widest = 0
  for (const v of values) {
    if (v === null || v === undefined) {
      continue
    }
    widest = Math.max(widest, textWidthIn(String(v), sizePt))
  }
  return widest + padIn
}
