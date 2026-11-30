/**
 * 版面预览：把 `layout.ts` 算出的矩形照原样画成缩略图。
 *
 * 为什么不是「页标题清单」：那种预览只告诉她「有几页、每页有几个模块」，
 * 看不到版面长什么样 —— 而「这页下半页是不是空的」「图和表哪边宽」正是
 * 她要判断的东西。
 *
 * 为什么能画准：`layout.ts` 已经把每页每个模块的 x/y/w/h、字号、颜色都定了，
 * 这里只是按同一套数字换单位（英寸 → px）。所以预览里的留白、比例、层次
 * 与下载下来的 pptx 是一致的，差别只在字体渲染。
 *
 * 这么做不必后端：PPTX 是二进制，浏览器里没有 PowerPoint 导不了图；
 * 但版面本来就是自己算的，直接画出来就是最准的那份。
 */
import type { Theme } from './theme.js'
import { getTheme } from './theme.js'
import { textWidthIn, wrapLines } from './measure.js'
import type { ParsedPage, PlacedModule } from './layout.js'
import type { BlockSpec, ModuleSpec } from './spec.js'

/** 缩略图里 1 英寸 = 多少 px。13.333 in 宽的版面 → 800 px 宽 */
export const PREVIEW_SCALE = 60

const inch = (v: number): number => v * PREVIEW_SCALE

type El = {
  type: 'rect' | 'text'
  x: number
  y: number
  w: number
  h: number
  fill?: string
  stroke?: string
  radius?: number
  text?: string
  size?: number
  color?: string
  bold?: boolean
  align?: 'left' | 'center' | 'right'
  valign?: 'top' | 'middle' | 'bottom'
  lineHeight?: number
}

const WARN_MARK = '（图）'

/** 把一页画成一组绝对定位的 div 规格 */
const pageToElements = (page: ParsedPage, T: Theme): El[] => {
  const c = T.colors
  const g = T.geo
  const els: El[] = []

  // 底色
  els.push({ type: 'rect', x: 0, y: 0, w: g.sw, h: g.sh, fill: c.bg })

  if (page.type === 'cover') {
    /*
     * 封面：左侧标题区。**不画右侧图片占位框** —— 很多封面本来就没有配图，
     * 凭空画一个灰框会让人以为「这里缺了东西」，反而显得没做完。
     * 只有真的指定了 image 时才画（由调用方在 page 上带 image 字段）。
     */
    const lines = page.titleLines ?? (page.title ? [page.title] : [])
    let cy = 1.9
    /*
     * 字号必须按**最宽那行**算：固定 40pt 时「三仓库存周转汇报」8 个字
     * 在 5.3 in 宽里放不下，会被裁成「三仓库存周转汇」（实测少了一个字）。
     * 与 deck.ts 的 drawCover 用同一套规则：逐档降到能放下为止。
     */
    /*
     * 字号按最宽那行降到能放下为止；降完还要用 wrapLines **实际算行数** ——
     * 早期只按「一行一行摆」推进 cy，但字数多时缩完仍会折成两行，
     * 于是 claim 的 y 坐标停在第一行底部，两段文字叠在一起
     * （实测「三仓库存周转汇报」折行后，claim 压在「报」字上）。
     */
    let nsize = lines.length > 1 ? 40 : 44
    const longest = lines.reduce((a, b) => (textWidthIn(a, nsize) >= textWidthIn(b, nsize) ? a : b), '')
    while (nsize > 26 && textWidthIn(longest, nsize) > 5.3) {
      nsize -= 2
    }
    const lineH = (nsize * 1.30) / 72
    for (const ln of lines) {
      // 每行真实占几行，按实际高度推进，不假定 1 行
      const wrapped = wrapLines(ln, nsize, 5.3 - 0.04)
      const h = wrapped * lineH
      els.push({ type: 'text', x: 0.95, y: cy, w: 5.3, h, text: ln, size: nsize, color: c.ink, bold: true })
      cy += h
    }
    cy += 0.2
    els.push({ type: 'rect', x: 0.97, y: cy, w: 0.86, h: 0.028, fill: c.accent })
    cy += 0.22
    if (page.claim) {
      /*
       * claim 常折成两三行。高度必须按**实际行数**算 —— 早期固定给 0.9 in，
       * 两行就装不下，与下面的 subtitle 叠在一起（实测封面两行字压在一处）。
       * 宽度 5.2 in、字号 27pt 下每行约 11 个汉字，按字宽估行数。
       */
      // 用与 pptx 同一套字体度量算行数。按字符数估算会低估中英混排的宽度
      // （「67.6 万元，环比下降 9.6%」里数字窄、汉字宽），实测会把第二行裁掉一半。
      /*
       * 行高系数取 1.5 而 1.22：preview 元素用 minHeight + overflow:visible，
       * 浏览器实际行距比 measure 估的松（CSS line-height: 1.3 + flex 布局）。
       * 系数偏小会让 subtitle 贴在 claim 最后一行上（实测「采购部 · 2026 年 12 月」
       * 被第二行 claim 压住）。宁可多留一点，也不要重叠。
       */
      const csize = 27
      const claimLines = wrapLines(page.claim, csize, 5.2 - 0.04)
      const claimH = (claimLines * csize * 1.5) / 72
      els.push({ type: 'text', x: 0.95, y: cy, w: 5.2, h: claimH, text: page.claim, size: csize, color: c.ink, bold: true })
      cy += claimH + 0.12
    }
    if (page.subtitle) {
      const ssize = 19
      const subLines = wrapLines(page.subtitle, ssize, 5.15 - 0.04)
      els.push({
        type: 'text', x: 0.95, y: cy, w: 5.15,
        h: (subLines * ssize * 1.45) / 72,
        text: page.subtitle, size: ssize, color: c.muted,
      })
    }
    return els
  }
  if (page.type === 'section') {
    els.push({ type: 'rect', x: 0, y: 0, w: 0.22, h: g.sh, fill: c.accent })
    els.push({ type: 'text', x: 1.1, y: g.sh / 2 - 0.8, w: g.contentW - 1, h: 1, text: page.title, size: 32, color: c.ink, bold: true, valign: 'middle' })
    return els
  }

  // ---- 内容页 ----
  // 页眉
  els.push({ type: 'text', x: g.margin, y: g.headerY, w: g.contentW - 3.2, h: g.headerH, text: page.title, size: 26, color: c.ink, bold: true, valign: 'middle' })
  if (page.section) {
    els.push({ type: 'text', x: g.sw - g.margin - 3.1, y: g.headerY + 0.08, w: 3.1, h: 0.36, text: page.section, size: 14, color: c.muted, align: 'right', valign: 'middle' })
  }
  els.push({ type: 'rect', x: g.margin, y: g.ruleY, w: g.contentW, h: 0.012, fill: c.hair })
  els.push({ type: 'rect', x: g.margin, y: g.ruleY - 0.02, w: 0.95, h: 0.04, fill: c.accent })

  for (const mo of page.modules) {
    els.push(...moduleToElements(mo, T))
  }

  if (page.strip && page.stripY !== null) {
    els.push({ type: 'rect', x: g.margin, y: page.stripY, w: g.contentW, h: g.stripH, fill: c.card, stroke: c.hair, radius: 0.06 })
    els.push({ type: 'rect', x: g.margin, y: page.stripY + 0.13, w: 0.045, h: g.stripH - 0.26, fill: c.accent })
    const label = page.strip.label ? `${page.strip.label}　` : ''
    els.push({
      type: 'text', x: g.margin + 0.3, y: page.stripY, w: g.contentW - 0.58, h: g.stripH,
      text: label + page.strip.text, size: 14, color: c.ink2, valign: 'middle',
    })
  }

  // 页脚
  els.push({ type: 'text', x: g.margin, y: g.footerY, w: 6.6, h: 0.3, text: String(page.page), size: 12, color: c.muted, valign: 'middle' })
  return els
}

const moduleTitleEls = (mod: ModuleSpec, mo: PlacedModule, T: Theme): El[] => {
  if (!mod.title) {
    return []
  }
  return [{
    type: 'text', x: mo.x, y: mo.y, w: mo.w, h: 0.42,
    text: mod.title, size: 16, color: T.colors.ink, bold: true,
  }]
}

const moduleToElements = (mo: PlacedModule, T: Theme): El[] => {
  const mod = mo.spec
  const c = T.colors
  const out: El[] = [...moduleTitleEls(mod, mo, T)]
  const top = mo.y + (mod.title ? 0.42 : 0)

  switch (mod.layout ?? 'text') {
    case 'data_cards': {
      const items = mod.items ?? []
      const perRow = items.length > 4 ? 4 : Math.max(1, items.length)
      const gap = T.geo.cardPad
      const cw = (mo.w - gap * (perRow - 1)) / perRow
      const ch = Math.min(mo.h - (top - mo.y), 1.5)
      items.forEach((it, i) => {
        const x = mo.x + (i % perRow) * (cw + gap)
        const y = top + Math.floor(i / perRow) * (ch + 0.18)
        out.push({ type: 'rect', x, y, w: cw, h: ch, fill: c.card, stroke: c.hair, radius: T.geo.cardRadius })
        out.push({
          type: 'text', x: x + 0.17, y: y + 0.16, w: cw - 0.3, h: 0.45,
          text: `${it.value ?? ''}${it.unit ?? ''}`, size: 26, color: c.accent, bold: true,
        })
        out.push({
          type: 'text', x: x + 0.17, y: y + 0.62, w: cw - 0.32, h: 0.3,
          text: it.name ?? '', size: 12, color: c.muted,
        })
        if (it.note) {
          out.push({
            type: 'text', x: x + 0.17, y: y + ch - 0.36, w: cw - 0.32, h: 0.28,
            text: it.note, size: 11, color: c.muted,
          })
        }
      })
      break
    }

    case 'table': {
      const headers = mod.headers ?? []
      const rows = mod.rows ?? []
      const rowH = 0.34
      out.push({ type: 'rect', x: mo.x, y: top, w: mo.w, h: rowH, fill: c.chip })
      headers.forEach((h, i) => {
        const cw = mo.w / Math.max(1, headers.length)
        out.push({
          type: 'text', x: mo.x + i * cw + 0.1, y: top, w: cw - 0.2, h: rowH,
          text: h, size: 12, color: c.ink, bold: true, valign: 'middle',
        })
      })
      rows.forEach((r, ri) => {
        const y = top + rowH * (ri + 1)
        out.push({ type: 'rect', x: mo.x, y, w: mo.w, h: rowH, fill: ri % 2 ? c.chip : c.card })
        headers.forEach((_, ci) => {
          const cw = mo.w / Math.max(1, headers.length)
          out.push({
            type: 'text', x: mo.x + ci * cw + 0.1, y, w: cw - 0.2, h: rowH,
            text: String(r[ci] ?? ''), size: 12, color: c.ink2, valign: 'middle',
          })
        })
      })
      break
    }

    case 'image': {
      const capH = mod.caption ? 0.36 : 0
      const boxH = mo.h - (top - mo.y) - capH
      out.push({ type: 'rect', x: mo.x, y: top, w: mo.w, h: boxH, fill: c.card, stroke: c.hair, radius: T.geo.cardRadius })
      out.push({
        type: 'text', x: mo.x + 0.14, y: top + 0.14, w: mo.w - 0.28, h: Math.max(0.4, boxH - 0.28),
        text: WARN_MARK, size: 12, color: c.muted, align: 'center', valign: 'middle',
      })
      if (mod.caption) {
        out.push({ type: 'text', x: mo.x, y: top + boxH, w: mo.w, h: capH, text: mod.caption, size: 11, color: c.muted, valign: 'middle' })
      }
      break
    }

    case 'signal_chain': {
      const items = mod.chain ?? []
      const n = Math.max(1, items.length)
      const gap = 0.22
      const bh = Math.max(0.5, (mo.h - (top - mo.y) - gap * (n - 1)) / n)
      items.forEach((it, i) => {
        const y = top + i * (bh + gap)
        out.push({ type: 'rect', x: mo.x, y, w: mo.w, h: bh, fill: c.chip })
        out.push({ type: 'rect', x: mo.x, y, w: 0.048, h: bh, fill: c.accent })
        out.push({ type: 'text', x: mo.x + 0.22, y, w: mo.w - 0.4, h: bh, text: it, size: 13, color: c.ink2, valign: 'middle' })
      })
      break
    }

    default: {
      // text 模块：按 blocks 顺序往下排，与 deck.ts 的绘制顺序一致
      let cy = top
      const blocks: BlockSpec[] = mod.blocks ?? []
      const tags = blocks.filter((b) => b.kind === 'tag')
      const bodies = blocks.filter((b) => b.kind !== 'tag')
      let prev: BlockSpec | null = null
      for (const b of bodies) {
        if (prev) {
          cy += prev.kind === 'para_title' ? 0.1 : b.kind === 'para_title' ? 0.2 : 0.12
        }
        const text = b.text ?? ''
        if (b.kind === 'para_title') {
          out.push({ type: 'text', x: mo.x, y: cy, w: mo.w, h: 0.34, text, size: 16, color: c.ink, bold: true })
          cy += 0.34
        } else if (b.kind === 'key') {
          out.push({ type: 'rect', x: mo.x, y: cy, w: mo.w, h: 0.52, fill: c.chip })
          out.push({ type: 'rect', x: mo.x, y: cy, w: 0.048, h: 0.52, fill: c.accent })
          out.push({ type: 'text', x: mo.x + 0.24, y: cy, w: mo.w - 0.38, h: 0.52, text, size: 13, color: c.ink, bold: true, valign: 'middle' })
          cy += 0.52
        } else if (b.kind === 'desc') {
          out.push({ type: 'text', x: mo.x, y: cy, w: mo.w, h: 0.32, text, size: 11, color: c.muted })
          cy += 0.32
        } else {
          out.push({ type: 'text', x: mo.x, y: cy, w: mo.w, h: 0.32, text, size: 13, color: c.ink2 })
          cy += 0.32
        }
        prev = b
      }
      if (tags.length > 0) {
        let cx = mo.x
        let ty = cy + 0.14
        const rowH = 0.34
        for (const t of tags) {
          const tw = Math.max(0.8, (t.text?.length ?? 0) * 0.16 + 0.3)
          if (cx + tw > mo.x + mo.w && cx > mo.x) {
            cx = mo.x
            ty += rowH + 0.1
          }
          out.push({ type: 'rect', x: cx, y: ty, w: tw, h: rowH, fill: c.chip, radius: 0.3 })
          out.push({ type: 'text', x: cx, y: ty, w: tw, h: rowH, text: t.text ?? '', size: 11, color: c.ink2, align: 'center', valign: 'middle' })
          cx += tw + 0.1
        }
      }
    }
  }
  return out
}

export type PagePreview = {
  els: El[]
  width: number
  height: number
  page: number
  title: string
  type: ParsedPage['type']
}

/**
 * 生成一整册的预览：每页一组元素 + 画布尺寸。
 *
 * 同时把 planDeck 的结果原样带出来，让预览与下载用**同一份排版结果** ——
 * 两处各算一遍的话，改了一处另一处不会跟着变，预览迟早说谎。
 */
export const buildPreview = (pages: ParsedPage[], themeName?: string): PagePreview[] => {
  const T = getTheme(themeName)
  return pages.map((page) => ({
    els: pageToElements(page, T),
    width: Math.round(inch(T.geo.sw)),
    height: Math.round(inch(T.geo.sh)),
    page: page.page,
    title: page.title,
    type: page.type,
  }))
}

export { pageToElements }
export type { El }
