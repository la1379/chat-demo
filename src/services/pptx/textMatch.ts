/**
 * 把「截图里框住的文字」对到 pptx 里真正的那一段。
 *
 * 为什么需要这一步：
 *   批注台拿到的文字是**截图像素坐标框出来的字符串**，它是从浏览器 DOM /
 *   图片上读到的，和 pptx 里的 XML 是两份数据。要改文件就必须先找到
 *   「这段字在 slide6.xml 里是第几个 <a:p>」。
 *
 * 为什么用页号 + 文字双条件而不是纯文字：
 *   一份 20 页的汇报里「合计」「其中」这类词会重复出现，只按文字匹配会改错页。
 *   页号来自她截图时的页序，是最可靠的锚点。
 *
 * 为什么允许「包含」：
 *   框选时文字被截到 40 字，而原文可能更长（结论句经常有 50~60 字），
 *   完全相等就一条都匹配不上。但「包含」会带来误配，所以对长度设了闸门。
 */

import type { SlideText, TextSegment } from './textEdit.js'

/**
 * 归一化：只为了比较，绝不用于写回。
 * 全角/半角数字标点、各种引号破折号、空白，在 PowerPoint 里都可能混用。
 *
 * 全角 ASCII（U+FF01–U+FF5E）统一减 0xFEE0 转半角 —— 这一条覆盖了
 * 「（）：，％’」和「９７Ａ」两类，比一个个列举可靠。全角空格 U+3000 单独处理。
 */
export const normalize = (s: string): string =>
  s
    // 全角 ASCII → 半角（！到 ～，含数字、字母、括号、冒号、百分号、逗号）
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    // 全角空格与各种空白一律去掉（比较不关心空白）
    .replace(/[\s　]+/g, '')
    // 引号与破折号的多种写法收敛
    .replace(/[‘’‛＇]/g, "'")
    .replace(/[“”‟＂]/g, '"')
    .replace(/[－‐-―]/g, '-')

export type SegmentRef = { slide: number; segment: TextSegment }

/** 某一页的全部可编辑段落（页号不存在时返回空数组） */
export const segmentsOfSlide = (slides: SlideText[], slide: number): TextSegment[] =>
  slides.find((s) => s.slide === slide)?.segments ?? []

/**
 * 按视觉位置排出阅读顺序（仅供界面显示，写回仍用 index）。
 *
 * 为什么不能只按 y 排序：
 *   演示稿大量用左右两栏。纯按 y 排会把两栏的行交错成
 *   「左1 右1 左2 右2」—— 看着像乱码。实测她那份第 6 页就是这样。
 *
 * 做法：先按 x 粗分栏（同一列里的文本框 x 相近），栏内按 y 自上而下。
 * 分栏阈值取「页面宽度的 8%」而不是固定值 —— 16:9 与 4:3 的页宽差很大。
 */
export const readingOrder = (segments: TextSegment[]): TextSegment[] => {
  const located = segments.filter((s) => typeof s.x === 'number' && typeof s.y === 'number')
  const others = segments.filter((s) => typeof s.x !== 'number' || typeof s.y !== 'number')
  if (located.length === 0) {
    return segments
  }
  const maxRight = Math.max(...located.map((s) => (s.x ?? 0) + (s.cx ?? 0)))
  const colGap = Math.max(400_000, maxRight * 0.08) // EMU；1 英寸 = 914400

  const sorted = [...located].sort((a, b) => (a.x ?? 0) - (b.x ?? 0))
  // 把 x 相近的归成一栏：栏的基准取该栏第一个元素的 x
  const cols: { base: number; items: TextSegment[] }[] = []
  for (const seg of sorted) {
    const last = cols[cols.length - 1]
    if (last && Math.abs((seg.x ?? 0) - last.base) <= colGap) {
      last.items.push(seg)
    } else {
      cols.push({ base: seg.x ?? 0, items: [seg] })
    }
  }
  const out: TextSegment[] = []
  for (const col of cols) {
    out.push(...[...col.items].sort((a, b) => (a.y ?? 0) - (b.y ?? 0)))
  }
  // 没有坐标的（表格里的段落常见）排在最后，保持原有相对顺序
  return [...out, ...others]
}

/**
 * 在指定页里找她框住的那一段。
 *
 * 返回 null 而不是猜一个：猜错会把别的段落改掉，而改文字是不可见的破坏
 * （PPT 还能打开，只是内容错了），比「没匹配上」危险得多。
 */
export const matchSegment = (
  slides: SlideText[],
  slide: number,
  caught: string[] | undefined
): SegmentRef | null => {
  if (!caught || caught.length === 0) {
    return null
  }
  const segments = segmentsOfSlide(slides, slide)
  if (segments.length === 0) {
    return null
  }

  for (const raw of caught) {
    const needle = normalize(raw)
    // 一两个字的片段（「1」「%」）匹配谁都能中，直接放弃
    if (needle.length < 2) {
      continue
    }
    const exact = segments.find((s) => normalize(s.text) === needle)
    if (exact) {
      return { slide, segment: exact }
    }
    const contains = segments.find((s) => {
      const text = normalize(s.text)
      if (text.length < 2) {
        return false
      }
      if (text.includes(needle)) {
        return true
      }
      // 反向包含：框到的片段比原文长（同一行里拼了两段文字）
      // 要求被包含的原文至少占片段一半，避免「1」这种短段误配
      return needle.includes(text) && text.length >= needle.length * 0.5
    })
    if (contains) {
      return { slide, segment: contains }
    }
  }
  return null
}
