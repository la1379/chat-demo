/**
 * 生成 .pptx（原子字段版）。
 *
 * 与 ppt-architect skill 的 `render_json.py` 是同一套排版语义：
 *   · 五个 layout（text / data_cards / table / image / signal_chain）
 *   · 七个 kind（para_title / body / key / desc / tag / num / num_label）
 *   · filler 吃余量、strip 结论条、双栏 width_frac
 *
 * 分层：`layout.ts` 算出每个模块的矩形，本文件只按矩形画，不做任何尺寸判断。
 * 这条边界很重要——一旦绘制层开始「按内容微调位置」，服务端和浏览器就会排出
 * 两种版式，而同一份 JSON 必须两端一致。
 *
 * 为什么用 PptxGenJS 而不是手写 OOXML：theme / slideMaster / slideLayout 是
 * 三份互相引用的 XML，手写极易产出 PowerPoint 打不开的文件。
 */
import PptxGenJS from 'pptxgenjs'
import type { BlockSpec, DeckSpec, ModuleSpec, PageSpec } from './spec.js'
import { toFileName } from './spec.js'
import { getTheme, type Theme } from './theme.js'
import { FitError, planDeck, tableColumns, TAG_PAD_X, TAG_PAD_Y, type ParsedPage } from './layout.js'
import { textWidthIn, wrapLines, textHeightIn } from './measure.js'

const FONT = 'Microsoft YaHei'

/** PptxGenJS 不吃 "#"，与 python-pptx 一致：统一去掉前缀再转大写 */
const hex = (value: string): string => value.replace(/^#/, '').toUpperCase()

/** 关掉默认投影。不关的话每个 shape 都会拖一层灰影 */
const NO_SHADOW = { type: 'none' as const, color: 'FFFFFF', opacity: 0, blur: 0, angle: 0, offset: 0 }

type Ctx = {
  pptx: PptxGenJS
  T: Theme
  deckTitle: string
  total: number
}

// ---------------------------------------------------------------- 图元

const rect = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: { fill?: string; line?: string; lineW?: number; radius?: number } = {}
): void => {
  void ctx
  slide.addShape(ctx.pptx.ShapeType.roundRect, {
    x,
    y,
    w,
    h,
    fill: opts.fill ? { color: hex(opts.fill) } : { color: 'FFFFFF', transparency: 100 },
    line: opts.line
      ? { color: hex(opts.line), width: opts.lineW ?? 0.75 }
      : { color: 'FFFFFF', width: 0, transparency: 100 },
    ...(opts.radius !== undefined ? { rectRadius: opts.radius } : {}),
    shadow: NO_SHADOW,
  })
}

/** 无内边距文本框 */
const textBox = (
  _ctx: Ctx,
  slide: PptxGenJS.Slide,
  x: number,
  y: number,
  w: number,
  h: number,
  runs: PptxGenJS.TextProps[],
  opts: { align?: 'left' | 'center' | 'right'; valign?: 'top' | 'middle' | 'bottom'; lineSpacing?: number } = {}
): void => {
  slide.addText(runs, {
    x,
    y,
    w,
    h,
    margin: 0,
    fontFace: FONT,
    align: opts.align ?? 'left',
    valign: opts.valign ?? 'top',
    ...(opts.lineSpacing ? { lineSpacingMultiple: opts.lineSpacing / 100 } : {}),
    shadow: NO_SHADOW,
  })
}

type RunOpts = { size: number; color: string; bold?: boolean }

const run = (text: string, o: RunOpts): PptxGenJS.TextProps => ({
  text,
  options: {
    fontSize: o.size,
    color: hex(o.color),
    bold: o.bold ?? false,
    fontFace: FONT,
  },
})

// ---------------------------------------------------------------- 页眉 / 页脚

const drawHeader = (ctx: Ctx, slide: PptxGenJS.Slide, pl: ParsedPage): void => {
  const c = ctx.T.colors
  const g = ctx.T.geo
  // 标题太长就缩字号，但最低到 module 字号；仍超两行由 planPage 之外这里兜底
  let size = ctx.T.font.title
  while (size > ctx.T.font.module && textWidthIn(pl.title, size) > g.contentW - 3.2) {
    size -= 2
  }
  const lines = wrapLines(pl.title, size, g.contentW - 3.2)
  const titleH = Math.max(g.headerH, (lines * size * 1.04) / 72)
  textBox(
    ctx,
    slide,
    g.margin,
    g.headerY,
    g.contentW - 3.2,
    titleH,
    [run(pl.title, { size, color: c.ink, bold: true })],
    { valign: 'middle', lineSpacing: 104 }
  )
  if (pl.section) {
    textBox(
      ctx,
      slide,
      g.sw - g.margin - 3.1,
      g.headerY + 0.08,
      3.1,
      0.36,
      [run(pl.section, { size: ctx.T.font.desc, color: c.muted })],
      { align: 'right', valign: 'middle' }
    )
  }
  slide.addShape(ctx.pptx.ShapeType.line, {
    x: g.margin,
    y: g.ruleY,
    w: g.contentW,
    h: 0,
    line: { color: hex(c.hair), width: 1 },
    shadow: NO_SHADOW,
  })
  rect(ctx, slide, g.margin, g.ruleY - 0.02, 0.95, 0.04, { fill: c.accent })
  if (ctx.deckTitle) {
    textBox(
      ctx,
      slide,
      g.margin,
      g.footerY,
      6.6,
      0.3,
      [run(ctx.deckTitle, { size: ctx.T.font.desc, color: c.muted })],
      { valign: 'middle' }
    )
  }
  textBox(
    ctx,
    slide,
    g.sw - g.margin - 2,
    g.footerY,
    2,
    0.3,
    [run(`${pl.page} / ${ctx.total}`, { size: ctx.T.font.desc, color: c.muted })],
    { align: 'right', valign: 'middle' }
  )
}

const drawModuleTitle = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  mod: ModuleSpec,
  x: number,
  y: number,
  w: number
): number => {
  if (!mod.title) {
    return 0
  }
  const h = textHeightIn(mod.title, ctx.T.font.module, w, 1.14)
  textBox(
    ctx,
    slide,
    x,
    y,
    w,
    h + 0.06,
    [run(mod.title, { size: ctx.T.font.module, color: ctx.T.colors.ink, bold: true })],
    { lineSpacing: 114 }
  )
  return h + 0.16
}

// ---------------------------------------------------------------- block 排版

const gapBetween = (prev: BlockSpec | null, cur: BlockSpec): number => {
  if (!prev) {
    return 0
  }
  if (prev.kind === 'para_title') {
    return 0.1
  }
  if (cur.kind === 'para_title') {
    return 0.2
  }
  if (prev.kind === 'key' || cur.kind === 'key') {
    return 0.14
  }
  if (prev.kind === 'desc') {
    return 0.08
  }
  return 0.12
}

const blockH = (b: BlockSpec, w: number, T: Theme): number => {
  const text = b.text ?? ''
  switch (b.kind) {
    case 'para_title': return textHeightIn(text, T.font.module, w, 1.16)
    case 'key': return textHeightIn(text, T.font.body, w - 0.34, 1.24) + 0.2
    case 'desc': return textHeightIn(text, T.font.desc, w, 1.26)
    case 'num': return (T.font.num * 1.1) / 72
    case 'num_label': return (T.font.numLabel * 1.3) / 72
    default: return textHeightIn(text, T.font.body, w, 1.28)
  }
}

const tagRowH = (T: Theme): number => (T.font.tag * 1.24) / 72 + TAG_PAD_Y * 2

const tagBlockH = (tags: BlockSpec[], width: number, T: Theme): number => {
  const rowH = tagRowH(T)
  let rows = 1
  let used = 0
  for (const t of tags) {
    const w = textWidthIn(t.text ?? '', T.font.tag) + TAG_PAD_X * 2 + 0.1
    if (used + w > width && used > 0) {
      rows += 1
      used = w
    } else {
      used += w
    }
  }
  return rows * rowH + (rows - 1) * 0.1
}

/** 文字模块的自然高度（不含被 filler 撑出来的余量） */
const naturalTextH = (mod: ModuleSpec, width: number, T: Theme): number => {
  let h = mod.title ? textHeightIn(mod.title, T.font.module, width, 1.14) + 0.16 : 0
  let prev: BlockSpec | null = null
  const blocks = mod.blocks ?? []
  for (const b of blocks.filter((x) => x.kind !== 'tag')) {
    h += gapBetween(prev, b) + blockH(b, width, T)
    prev = b
  }
  const tags = blocks.filter((b) => b.kind === 'tag')
  if (tags.length > 0) {
    if (prev) {
      h += 0.14
    }
    h += tagBlockH(tags, width, T)
  }
  return h
}

const drawTags = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  texts: string[],
  x: number,
  y: number,
  w: number
): number => {
  const T = ctx.T
  const c = T.colors
  const size = T.font.tag
  const rowH = tagRowH(T)
  let cx = x
  let cy = y
  for (const t of texts) {
    const tw = textWidthIn(t, size) + TAG_PAD_X * 2
    if (cx + tw > x + w && cx > x) {
      cx = x
      cy += rowH + 0.1
    }
    rect(ctx, slide, cx, cy, tw, rowH, { fill: c.chip, radius: 0.3 })
    textBox(ctx, slide, cx, cy, tw, rowH, [run(t, { size, color: c.ink2 })], {
      align: 'center',
      valign: 'middle',
    })
    cx += tw + 0.1
  }
  return cy + rowH
}

const drawTextModule = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  mod: ModuleSpec,
  x0: number,
  y0: number,
  w0: number,
  boxH: number
): void => {
  const c = ctx.T.colors
  const T = ctx.T
  let x = x0
  let y = y0
  let w = w0

  // 只有给的高度比自然高度大 0.30 in 以上才铺卡片底——否则纯文字更省地方
  const natural = naturalTextH(mod, w0, T)
  if (boxH - natural > 0.3) {
    rect(ctx, slide, x0, y0, w0, boxH, {
      fill: c.card,
      line: c.hair,
      lineW: 0.75,
      radius: T.geo.cardRadius,
    })
    const pad = 0.3
    // 余量一半放上面：卡片内文字视觉居中，而不是全贴顶
    y = y0 + Math.max(pad, (boxH - natural) / 2)
    x = x0 + pad
    w = w0 - pad * 2
  }

  let cy = y + drawModuleTitle(ctx, slide, mod, x, y, w)
  const blocks = mod.blocks ?? []
  const tags = blocks.filter((b) => b.kind === 'tag')
  const bodyBlocks = blocks.filter((b) => b.kind !== 'tag')
  let prev: BlockSpec | null = null

  for (const b of bodyBlocks) {
    cy += gapBetween(prev, b)
    const text = b.text ?? ''
    const h = blockH(b, w, T)
    if (b.kind === 'para_title') {
      textBox(ctx, slide, x, cy, w, h + 0.04,
        [run(text, { size: T.font.module, color: c.ink, bold: true })], { lineSpacing: 116 })
    } else if (b.kind === 'key') {
      rect(ctx, slide, x, cy, w, h, { fill: c.chip })
      rect(ctx, slide, x, cy, 0.048, h, { fill: c.accent })
      textBox(ctx, slide, x + 0.24, cy, w - 0.38, h,
        [run(text, { size: T.font.body, color: c.ink, bold: true })],
        { valign: 'middle', lineSpacing: 124 })
    } else if (b.kind === 'desc') {
      textBox(ctx, slide, x, cy, w, h + 0.04,
        [run(text, { size: T.font.desc, color: c.muted })], { lineSpacing: 126 })
    } else if (b.kind === 'num') {
      textBox(ctx, slide, x, cy, w, h,
        [run(text, { size: T.font.num, color: c.accent, bold: true })], { lineSpacing: 110 })
    } else if (b.kind === 'num_label') {
      textBox(ctx, slide, x, cy, w, h,
        [run(text, { size: T.font.numLabel, color: c.muted })], { lineSpacing: 130 })
    } else {
      textBox(ctx, slide, x, cy, w, h + 0.04,
        [run(text, { size: T.font.body, color: c.ink2 })], { lineSpacing: 128 })
    }
    cy += h
    prev = b
  }

  if (tags.length > 0) {
    cy += 0.14
    drawTags(ctx, slide, tags.map((t) => t.text ?? ''), x, cy, w)
  }
}

// ---------------------------------------------------------------- data_cards

const cardNaturalH = (
  items: { name?: string; value?: string | number; unit?: string; note?: string }[],
  cw: number,
  T: Theme
): number => {
  let tallest = 0.86
  for (const it of items) {
    const val = String(it.value ?? '')
    const unit = String(it.unit ?? '')
    const numW = textWidthIn(val + unit, T.font.num)
    const factor = numW < cw - 0.3 ? 1 : 0.8
    let h = (T.font.num * factor * 1.16) / 72
    h += 0.1 + textHeightIn(String(it.name ?? ''), T.font.numLabel, cw - 0.3, 1.26)
    if (it.note) {
      h += 0.06 + textHeightIn(it.note, T.font.desc, cw - 0.3, 1.24)
    }
    tallest = Math.max(tallest, h + 0.42)
  }
  return tallest
}

const drawDataCards = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  mod: ModuleSpec,
  x: number,
  y: number,
  w: number,
  rowH: number
): void => {
  const T = ctx.T
  const c = T.colors
  const g = T.geo
  const cy0 = y + drawModuleTitle(ctx, slide, mod, x, y, w)
  const items = mod.items ?? []
  const perRow = items.length > 4 ? 4 : Math.max(1, items.length)
  const cw = (w - g.cardPad * (perRow - 1)) / perRow
  let cardH = cardNaturalH(items, cw, T)
  if (rowH) {
    const avail = rowH - (cy0 - y)
    if (avail > cardH) {
      cardH = avail
    }
  }
  items.forEach((it, i) => {
    const cx = x + (i % perRow) * (cw + g.cardPad)
    const yy = cy0 + Math.floor(i / perRow) * (cardH + 0.18)
    rect(ctx, slide, cx, yy, cw, cardH, {
      fill: c.card,
      line: c.hair,
      lineW: 0.75,
      radius: g.cardRadius,
    })
    const val = String(it.value ?? '')
    const unit = String(it.unit ?? '')
    let nsize = T.font.num
    while (nsize > T.font.num * 0.6 && textWidthIn(val + unit, nsize) > cw - 0.34) {
      nsize -= 2
    }
    const numH = (nsize * 1.2) / 72
    const runs: PptxGenJS.TextProps[] = [run(val, { size: nsize, color: c.accent, bold: true })]
    if (unit) {
      runs.push(run(unit, { size: Math.max(T.font.body, nsize * 0.55), color: c.accent, bold: true }))
    }
    textBox(ctx, slide, cx + 0.17, yy + 0.16, cw - 0.3, numH + 0.04, runs, { lineSpacing: 110 })
    textBox(ctx, slide, cx + 0.17, yy + 0.16 + numH + 0.1, cw - 0.32, 0.42,
      [run(String(it.name ?? ''), { size: T.font.numLabel, color: c.muted })],
      { lineSpacing: 124 })
    if (it.note) {
      textBox(ctx, slide, cx + 0.17, yy + cardH - 0.44, cw - 0.32, 0.38,
        [run(String(it.note), { size: T.font.desc, color: c.muted })], { lineSpacing: 120 })
    }
  })
}

// ---------------------------------------------------------------- table

const drawTable = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  mod: ModuleSpec,
  x: number,
  y: number,
  w: number,
  boxH?: number
): void => {
  const T = ctx.T
  const c = T.colors
  const cy = y + drawModuleTitle(ctx, slide, mod, x, y, w)
  const widths = tableColumns(mod, w, T)
  const headers = mod.headers ?? []
  const rows = mod.rows ?? []
  const size = T.font.body
  const headH = Math.max(...headers.map((h, i) => textHeightIn(h, size, widths[i] - 0.2, 1.2))) + 0.18
  let bodyHs = rows.map(
    (r) =>
      Math.max(...widths.map((_, i) => textHeightIn(String(r[i] ?? ''), size, widths[i] - 0.2, 1.22))) +
      0.26
  )
  // 只有低于最小可读行高时才允许长高。为填空白而撑松行距，看起来就是行距失控
  if (boxH && bodyHs.length > 0) {
    const sum = bodyHs.reduce((a, b) => a + b, 0)
    const avail = boxH - (cy - y) - headH
    const cap = Math.max(0, 0.46 * bodyHs.length - sum)
    if (avail > sum + 0.02 && cap > 0) {
      const extra = Math.min(avail - sum, cap) / bodyHs.length
      bodyHs = bodyHs.map((h) => h + extra)
    }
  }
  const totalH = headH + bodyHs.reduce((a, b) => a + b, 0)

  const border = (color: string) => ({ type: 'solid' as const, pt: 0.75, color: hex(color) })
  const tableRows: PptxGenJS.TableRow[] = [
    headers.map((h) => ({
      text: h,
      options: {
        fill: { color: hex(c.chip) },
        color: hex(c.ink),
        bold: true,
        fontSize: size,
        fontFace: FONT,
        align: 'left' as const,
        valign: 'middle' as const,
        border: border(c.hair),
        margin: 4,
      },
    })),
    ...rows.map((r, ri) => {
      const fill = ri % 2 === 1 ? c.chip : c.card
      return widths.map((_, ci) => ({
        text: String(r[ci] ?? ''),
        options: {
          fill: { color: hex(fill) },
          color: hex(c.ink2),
          fontSize: size,
          fontFace: FONT,
          align: 'left' as const,
          valign: 'middle' as const,
          border: border(ri < rows.length - 1 ? c.hair : c.card),
          margin: 4,
        },
      }))
    }),
  ]

  slide.addTable(tableRows, {
    x,
    y: cy,
    w: widths.reduce((a, b) => a + b, 0),
    h: totalH,
    colW: widths,
    rowH: [headH, ...bodyHs],
    autoPage: false,
    valign: 'middle',
  })
}

// ---------------------------------------------------------------- image

const drawImage = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  mod: ModuleSpec,
  x: number,
  y: number,
  w: number,
  h: number
): void => {
  const T = ctx.T
  const c = T.colors
  const g = T.geo
  const cy = y + drawModuleTitle(ctx, slide, mod, x, y, w)
  const capH = mod.caption ? 0.36 : 0
  const boxH = h - (cy - y) - capH
  rect(ctx, slide, x, cy, w, boxH, {
    fill: c.card,
    line: c.hair,
    lineW: 0.75,
    radius: g.cardRadius,
  })
  // 浏览器里拿不到模型所指的图片文件，只能画占位框。
  // 真实图片走上传链路补进来（见 RecolorPanel / 图片插入）
  const label = mod.src ? `（待插入图片：${mod.src}）` : '（图片）'
  textBox(ctx, slide, x + 0.14, cy + 0.14, w - 0.28, Math.max(0.4, boxH - 0.28),
    [run(label, { size: T.font.desc, color: c.muted })],
    { align: 'center', valign: 'middle' })
  if (mod.caption) {
    textBox(ctx, slide, x, y + h - capH, w, capH,
      [run(mod.caption, { size: T.font.desc, color: c.muted })],
      { valign: 'middle', lineSpacing: 120 })
  }
}

// ---------------------------------------------------------------- signal_chain

const drawSignalChain = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  mod: ModuleSpec,
  x: number,
  y: number,
  w: number,
  boxH?: number
): void => {
  const T = ctx.T
  const c = T.colors
  const cy0 = y + drawModuleTitle(ctx, slide, mod, x, y, w)
  const items = mod.chain ?? []
  const n = Math.max(1, items.length)
  let bh = 0
  for (const it of items) {
    bh = Math.max(bh, textHeightIn(it, T.font.body, w - 0.44, 1.12) + 0.22)
  }
  bh = Math.max(bh, 0.56)
  const gap = 0.22
  if (boxH) {
    const avail = boxH - (cy0 - y) - gap * (n - 1)
    if (avail > bh * n + 0.02) {
      bh = Math.min(avail / n, bh + 0.26)
    }
  }
  items.forEach((it, i) => {
    const yy = cy0 + i * (bh + gap)
    rect(ctx, slide, x, yy, w, bh, { fill: c.chip })
    rect(ctx, slide, x, yy, 0.048, bh, { fill: c.accent })
    textBox(ctx, slide, x + 0.22, yy, w - 0.4, bh,
      [run(it, { size: T.font.body, color: c.ink2 })],
      { valign: 'middle', lineSpacing: 112 })
    if (i < n - 1) {
      slide.addShape(ctx.pptx.ShapeType.downArrow, {
        x: x + w / 2 - 0.11,
        y: yy + bh + (gap - 0.14) / 2,
        w: 0.22,
        h: 0.14,
        fill: { color: hex(c.muted) },
        line: { color: hex(c.muted), width: 0 },
        shadow: NO_SHADOW,
      })
    }
  })
}

// ---------------------------------------------------------------- strip

const drawStrip = (
  ctx: Ctx,
  slide: PptxGenJS.Slide,
  strip: { label?: string; text?: string },
  stripY: number
): void => {
  const T = ctx.T
  const c = T.colors
  const g = T.geo
  rect(ctx, slide, g.margin, stripY, g.contentW, g.stripH, {
    fill: c.card,
    line: c.hair,
    lineW: 0.75,
    radius: 0.06,
  })
  rect(ctx, slide, g.margin, stripY + 0.13, 0.045, g.stripH - 0.26, { fill: c.accent })
  const runs: PptxGenJS.TextProps[] = []
  if (strip.label) {
    runs.push(run(`${strip.label}　`, { size: T.font.body, color: c.accent, bold: true }))
  }
  runs.push(run(strip.text ?? '', { size: T.font.body, color: c.ink2 }))
  textBox(ctx, slide, g.margin + 0.3, stripY, g.contentW - 0.58, g.stripH, runs, {
    valign: 'middle',
    lineSpacing: 124,
  })
}

// ---------------------------------------------------------------- 封面 / 章节页

const drawCover = (ctx: Ctx, slide: PptxGenJS.Slide, page: PageSpec): void => {
  const T = ctx.T
  const c = T.colors
  slide.background = { color: hex(c.bg) }
  if (page.section) {
    textBox(ctx, slide, 0.95, 1.5, 5.3, 0.32,
      [run(page.section, { size: T.font.desc, color: c.muted })])
  }
  const lines =
    page.titleLines && page.titleLines.length > 0
      ? page.titleLines
      : page.title
        ? [page.title]
        : []
  let cy = 1.92
  // 最长那行决定所有行字号，避免两行大小不一致
  let nsize = T.font.coverTitle
  const longest = lines.reduce((a, b) => (textWidthIn(a, nsize) >= textWidthIn(b, nsize) ? a : b), '')
  while (nsize > T.font.title && longest && textWidthIn(longest, nsize) > 5.3) {
    nsize -= 2
  }
  const lineH = (nsize * 1.22) / 72
  for (const ln of lines) {
    textBox(ctx, slide, 0.95, cy, 5.3, lineH,
      [run(ln, { size: nsize, color: c.ink, bold: true })], { lineSpacing: 114 })
    cy += lineH
  }
  cy += 0.2
  rect(ctx, slide, 0.97, cy, 0.86, 0.028, { fill: c.accent })
  cy += 0.22
  if (page.claim) {
    let csize = T.font.title * 0.9
    while (csize > T.font.body && textWidthIn(page.claim, csize) > 5.2) {
      csize -= 1
    }
    const h = (csize * 1.2) / 72
    textBox(ctx, slide, 0.95, cy, 5.2, h,
      [run(page.claim, { size: Math.round(csize), color: c.ink, bold: true })],
      { lineSpacing: 110 })
    cy += h + 0.14
  }
  if (page.subtitle) {
    textBox(ctx, slide, 0.95, cy, 5.15, 0.46,
      [run(page.subtitle, { size: T.font.body, color: c.muted })], { lineSpacing: 120 })
    cy += 0.5
  }
  if (page.meta) {
    textBox(ctx, slide, 0.95, 5.52, 5.2, 0.32,
      [run(page.meta, { size: T.font.desc, color: c.muted })])
  }
  if (page.image?.src) {
    const CW = 6.34
    const CX = 6.44
    const CY = 1.75
    const CH = 3.58
    rect(ctx, slide, CX, CY, CW, CH, { fill: c.card, radius: 0.03 })
    textBox(ctx, slide, CX + 0.15, CY + 0.15, CW - 0.3, CH - 0.7,
      [run(`（待插入图片：${page.image.src}）`, { size: T.font.desc, color: c.muted })],
      { align: 'center', valign: 'middle' })
    if (page.image.caption) {
      textBox(ctx, slide, CX + 0.15, CY + CH - 0.5, CW - 0.3, 0.4,
        [run(page.image.caption, { size: T.font.desc, color: c.muted })])
    }
  }
}

const drawSectionPage = (ctx: Ctx, slide: PptxGenJS.Slide, page: PageSpec): void => {
  const T = ctx.T
  const c = T.colors
  const g = T.geo
  slide.background = { color: hex(c.bg) }
  rect(ctx, slide, 0, 0, 0.22, g.sh, { fill: c.accent })
  const cy = g.sh / 2 - 0.85
  textBox(ctx, slide, 1.1, cy, g.contentW - 1, 1,
    [run(page.title ?? '', { size: T.font.title + 2, color: c.ink, bold: true })],
    { valign: 'middle', lineSpacing: 110 })
  if (page.subtitle) {
    textBox(ctx, slide, 1.1, cy + 0.95, g.contentW - 1, 0.5,
      [run(page.subtitle, { size: T.font.body, color: c.muted })])
  }
}

// ---------------------------------------------------------------- 主入口

export type BuildDeckResult = {
  blob: Blob
  filename: string
  /** 排版层的警告（留白过大、被迫降字号等），要原样给用户看 */
  warnings: string[]
  pages: ParsedPage[]
}

/**
 * 生成 pptx。
 *
 * 失败时抛 FitError，消息直接给用户看——它已写清「哪一页哪个模块差多少、
 * 该怎么减法」，上层不要再用模糊提示盖掉。
 */
/**
 * 把「放不下」的一页自动减到能放下。
 *
 * 这一步只在模型写超了（实测差 0.58 in）时才走，但它**绝对不能乱删**：
 * 第一版把 strip（结论条）和模块标题一起删，结果内容少了、页面也秃了 ——
 * 那正是「生成出来太简单」的直接原因。
 *
 * 所以按「删掉之后损失什么」排优先级，**每一步都只在还超限时才做**：
 *   1. 去掉模块标题（页标题已经说了结论，损失最小）
 *   2. 表格只留前 4 行（表格本来就该是摘要，超过 4 行该拆页）
 *   3. 正文压到第一句（去掉补充说明，保留主张）
 *   4. strip 最后才动 —— 它是整页的收束句，删了页面就只剩罗列
 *
 * 每一次需要都重新排一遍，不一次删到底。
 */
/**
 * 完全没有可见内容的模块：没有 blocks、没有 items、没有 headers、没有图。
 * 它们占高度却什么都不画（模型写了个非法 layout 时会这样），
 * 是最该先删的东西 —— 删掉不影响任何信息。
 */
const isEmptyModule = (m: ModuleSpec): boolean =>
  (m.blocks?.length ?? 0) === 0 &&
  (m.items?.length ?? 0) === 0 &&
  (m.headers?.length ?? 0) === 0 &&
  (m.chain?.length ?? 0) === 0 &&
  !m.src

const shrinkSteps: { name: string; apply: (deck: DeckSpec) => { deck: DeckSpec; note: string | null } }[] = [
  {
    // 第一优先：删掉什么都没画的空模块，零信息损失
    name: 'emptyModules',
    apply: (deck) => {
      let removed = 0
      const pages = (deck.pages ?? []).map((page) => {
        const kept = (page.modules ?? []).filter((m) => {
          if (isEmptyModule(m)) {
            removed += 1
            return false
          }
          return true
        })
        return { ...page, modules: kept }
      })
      return {
        deck: { ...deck, pages },
        note: removed > 0 ? `删掉了 ${removed} 个没有任何内容的模块` : null,
      }
    },
  },
  {
    name: 'moduleTitles',
    apply: (deck) => ({
      deck: {
        ...deck,
        pages: (deck.pages ?? []).map((page) => ({
          ...page,
          modules: page.modules?.map((m) => ({
            ...m,
            title: m.layout === 'text' ? m.title : undefined,
          })),
        })),
      },
      note: '去掉了模块标题（页标题已含结论，损失最小）',
    }),
  },
  {
    name: 'tableRows',
    apply: (deck) => {
      let trimmed = 0
      const pages = (deck.pages ?? []).map((page) => ({
        ...page,
        modules: page.modules?.map((m) => {
          if (m.layout !== 'table' || !m.rows || m.rows.length <= 4) {
            return m
          }
          trimmed += m.rows.length - 4
          return { ...m, rows: m.rows.slice(0, 4) }
        }),
      }))
      return {
        deck: { ...deck, pages },
        note: trimmed > 0 ? `表格各留前 4 行（共减 ${trimmed} 行，完整数据建议单独一页）` : null,
      }
    },
  },
  {
    name: 'bodyFirstSentence',
    apply: (deck) => {
      let cut = 0
      const pages = (deck.pages ?? []).map((page) => ({
        ...page,
        modules: page.modules?.map((m) => {
          if (m.layout !== 'text' || !m.blocks) {
            return m
          }
          return {
            ...m,
            blocks: m.blocks.map((b) => {
              if (b.kind !== 'body' && b.kind !== 'desc') {
                return b
              }
              const text = b.text ?? ''
              const first = text.split(/[。；;]/)[0]
              if (first && first.length < text.length) {
                cut += 1
                return { ...b, text: first }
              }
              return b
            }),
          }
        }),
      }))
      return {
        deck: { ...deck, pages },
        note: cut > 0 ? `正文各条只留第一句（共 ${cut} 处），补充说明可放进演讲备注` : null,
      }
    },
  },
  {
    /*
     * 删段落标题（para_title）。它只起分段作用，删掉后正文连读仍然通顺，
     * 比删正文损失小得多。实测页里「para_title + 3 body + key」超限时，
     * 删掉 para_title 就能救，正文一个字都不用动。
     */
    name: 'paraTitles',
    apply: (deck) => {
      let dropped = 0
      const pages = (deck.pages ?? []).map((page) => ({
        ...page,
        modules: page.modules?.map((m) => {
          if (m.layout !== 'text' || !m.blocks) {
            return m
          }
          const kept = m.blocks.filter((b) => {
            if (b.kind === 'para_title') {
              dropped += 1
              return false
            }
            return true
          })
          return { ...m, blocks: kept }
        }),
      }))
      return {
        deck: { ...deck, pages },
        note: dropped > 0 ? `去掉了 ${dropped} 个段落标题（分段信息并进页标题）` : null,
      }
    },
  },
  {
    // desc 是「给追问用的补充」，tag 是定位标签 —— 都比正文轻，
    // 放不下时先牺牲它们，正文与结论保留
    name: 'lightBlocks',
    apply: (deck) => {
      let dropped = 0
      const pages = (deck.pages ?? []).map((page) => ({
        ...page,
        modules: page.modules?.map((m) => {
          if (m.layout !== 'text' || !m.blocks) {
            return m
          }
          const kept = m.blocks.filter((b) => {
            const drop = b.kind === 'desc' || b.kind === 'tag'
            if (drop) {
              dropped += 1
            }
            return !drop
          })
          return { ...m, blocks: kept }
        }),
      }))
      return {
        deck: { ...deck, pages },
        note: dropped > 0 ? `去掉了 ${dropped} 条补充说明与标签，正文和结论保留` : null,
      }
    },
  },
  {
    name: 'strip',
    apply: (deck) => ({
      deck: { ...deck, pages: (deck.pages ?? []).map((p) => ({ ...p, strip: undefined })) },
      note: '最后才去掉底部结论条（它是整页收束句，删了页面容易只剩罗列）',
    }),
  },
  {
    /*
     * 最后一道兜底：把超过 2 个模块的页拆成两页。
     *
     * 到这里说明前面所有「删内容」的手段都不够 —— 再删就伤到正文了。
     * 拆页不删任何东西，只把模块挪到新的一页（标题加「（续）」），
     * 从而保证**任何输入都能出文件**，不会让她面对「算不出来」。
     *
     * 页码全部重排，因为拆页会改变页序。
     */
    name: 'splitPages',
    apply: (deck) => {
      /*
       * 按**模块数**拆是不够的：两个模块（表格 + 文字）也能超限，
       * 而这种页恰恰是最常见的情形（实测 4 步精简走完仍超 0.38 in）。
       * 改成：模块数 > 1 的页一律拆成「一页一个模块」——
       * 多出几页总比出不来强。
       */
      let split = 0
      const out: PageSpec[] = []
      for (const page of deck.pages ?? []) {
        const mods = page.modules ?? []
        if (mods.length <= 1) {
          out.push(page)
          continue
        }
        // 第一个模块留在原页（带结论条），其余各自成页
        out.push({ ...page, modules: [mods[0]] })
        for (let i = 1; i < mods.length; i += 1) {
          const mod = mods[i]
          const heading = mod.title || `续 ${i}`
          out.push({
            ...page,
            title: `${page.title ?? ''}（${heading}）`,
            modules: [mod],
            strip: undefined,
          })
        }
        split += 1
      }
      if (split > 0) {
        out.forEach((p, i) => {
          p.page = i + 1
        })
      }
      return {
        deck: { ...deck, pages: out },
        note: split > 0 ? `内容太多，把 ${split} 页拆开了（每页只留一个模块）` : null,
      }
    },
  },
  {
    /*
     * 最后一道：单个模块仍超限时，把正文砍到 2 条、表格砍到 3 行。
     * 到这一步说明内容量真的超过一页能装的上限，只能减。
     * 这是「保证出得来」的底线，不是常规路径。
     */
    name: 'hardTrim',
    apply: (deck) => {
      let trimmed = 0
      const pages = (deck.pages ?? []).map((page) => ({
        ...page,
        modules: page.modules?.map((m) => {
          if (m.layout === 'text' && (m.blocks?.length ?? 0) > 2) {
            trimmed += (m.blocks?.length ?? 0) - 2
            // 保留 key（它是这页的主张），其余按原顺序取前 2 条
            const keys = (m.blocks ?? []).filter((b) => b.kind === 'key').slice(0, 1)
            const rest = (m.blocks ?? []).filter((b) => b.kind !== 'key').slice(0, 2)
            return { ...m, blocks: [...keys, ...rest] }
          }
          if (m.layout === 'table' && (m.rows?.length ?? 0) > 3) {
            trimmed += (m.rows?.length ?? 0) - 3
            return { ...m, rows: (m.rows ?? []).slice(0, 3) }
          }
          return m
        }),
      }))
      return {
        deck: { ...deck, pages },
        note: trimmed > 0 ? `内容超出单页上限，强制砍掉了 ${trimmed} 条` : null,
      }
    },
  },
]

/**
 * 依次尝试精简步骤，直到能放下为止。
 * 每步之后都重新 plan，能放下就立刻停 —— 不要一路删到底。
 */
export const shrinkToFit = (deck: DeckSpec, T: Theme): { plans: ReturnType<typeof planDeck>; deck: DeckSpec; notes: string[] } => {
  const notes: string[] = []
  let current = deck
  let lastError: unknown = null
  for (const step of shrinkSteps) {
    const applied = step.apply(current)
    // 这一步什么都没改就跳过（避免把 note 记成假的）
    if (JSON.stringify(applied.deck) === JSON.stringify(current)) {
      continue
    }
    current = applied.deck
    try {
      const planned = planDeck(current, T)
      if (applied.note) {
        notes.push(applied.note)
      }
      return { plans: planned, deck: current, notes }
    } catch (error) {
      // 这一步不够，把它的 note 记下，继续下一步
      if (applied.note) {
        notes.push(applied.note)
      }
      lastError = error
    }
  }
  throw lastError ?? new Error('内容放不下，且已无可精简的内容')
}

/**
 * 把「放不下」处理掉，得到一份能用的排版结果。
 *
 * **预览与下载都必须走这个函数**：两处各自 planDeck 的话，预览会因为
 * 没精简而报「放不下」，下载却因为精简过而成功 —— 同一个卡片上出现
 * 两个互相矛盾的结论（实测就出现过）。
 */
export const fitDeck = (
  deck: DeckSpec,
  T: Theme
): { plans: ReturnType<typeof planDeck>; deck: DeckSpec; notes: string[] } => {
  try {
    return { plans: planDeck(deck, T), deck, notes: [] }
  } catch (error) {
    if (!(error instanceof FitError)) {
      throw error
    }
    return shrinkToFit(deck, T)
  }
}

export const buildDeck = async (deck: DeckSpec): Promise<BuildDeckResult> => {
  const T = getTheme(deck.theme, deck.scale)
  // 与预览共用同一条「放不下就精简」的路径
  const fitted = fitDeck(deck, T)
  const working = fitted.deck
  const shrinkNotes = fitted.notes
  const { plans, warnings, theme } = fitted.plans

  const pptx = new PptxGenJS()
  pptx.defineLayout({ name: 'CUSTOM_16x9', width: 13.333, height: 7.5 })
  pptx.layout = 'CUSTOM_16x9'
  pptx.author = ''
  pptx.company = ''
  pptx.title = deck.title ?? ''

  const ctx: Ctx = {
    pptx,
    T: theme,
    deckTitle: working.title ?? '',
    total: (working.pages ?? []).length,
  }
  const plansByNo = new Map(plans.map((p) => [p.page, p]))

  for (const srcPage of working.pages ?? []) {
    const slide = pptx.addSlide()
    const typ = srcPage.type ?? 'content'
    if (typ === 'cover') {
      drawCover(ctx, slide, srcPage)
    } else if (typ === 'section') {
      drawSectionPage(ctx, slide, srcPage)
    } else {
      const pl = plansByNo.get(srcPage.page ?? 0)
      if (!pl) {
        continue
      }
      slide.background = { color: hex(theme.colors.bg) }
      drawHeader(ctx, slide, pl)
      for (const mo of pl.modules) {
        const mod = mo.spec
        switch (mod.layout ?? 'text') {
          case 'data_cards':
            drawDataCards(ctx, slide, mod, mo.x, mo.y, mo.w, mo.h)
            break
          case 'table':
            drawTable(ctx, slide, mod, mo.x, mo.y, mo.w, mo.h)
            break
          case 'image':
            drawImage(ctx, slide, mod, mo.x, mo.y, mo.w, mo.h)
            break
          case 'signal_chain':
            drawSignalChain(ctx, slide, mod, mo.x, mo.y, mo.w, mo.h)
            break
          default:
            drawTextModule(ctx, slide, mod, mo.x, mo.y, mo.w, mo.h)
        }
      }
      if (pl.strip) {
        drawStrip(ctx, slide, pl.strip, pl.stripY ?? 0)
      }
    }
    if (srcPage.notes) {
      slide.addNotes(srcPage.notes)
    }
  }

  const blob = (await pptx.write({ outputType: 'blob' })) as Blob
  return {
    blob,
    filename: toFileName(deck.filename ?? deck.title ?? '', '演示文稿', '.pptx'),
    warnings: [...shrinkNotes, ...warnings],
    pages: plans,
  }
}
