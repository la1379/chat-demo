/**
 * 版式规划：把 JSON 大纲算成一组确定的矩形，再交给绘制层。
 *
 * 这是整个移植里最关键的一层。Python 侧 `render_json.py` 的 `plan_page()` 与本文件
 * 必须是同一套算法——否则同一份 JSON 在服务端和浏览器里排出两种版式。
 *
 * 为什么先规划后绘制：
 *   余量分配需要知道**所有**模块的自然高度才能决定谁长高、谁不动。
 *   边画边量做不到这一点（PptxGenJS 的矩形一旦 addText 就定了）。
 *
 * 两条从实测中学到的规则，这里逐条保留：
 *   1. 余量只喂给「撑开不难看」的模块。表格/信号链最多长到最小可读行高，
 *      再高只是把空白藏进行距里，看起来像行距失控。
 *   2. 放不下就抛 FitError 并说清哪一页哪个模块差多少。绝不偷偷缩字号。
 */
import { textHeightIn, textWidthIn, minColWidthIn } from './measure.js'
import type { Theme } from './theme.js'
import type { PageSpec, ModuleSpec, BlockSpec, DeckSpec } from './spec.js'
import { moduleLayout } from './spec.js'

export const CARD_MIN_H = 0.86
export const TAG_PAD_X = 0.14
export const TAG_PAD_Y = 0.07
export const MIN_ROW_H = 0.46
export const KINDS = ['para_title', 'body', 'key', 'desc', 'tag', 'num', 'num_label'] as const
export const LAYOUTS = ['text', 'data_cards', 'table', 'image', 'signal_chain'] as const

export class FitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FitError'
  }
}

/** 一个模块落位后的矩形与它最终的绘制高度 */
export type PlacedModule = {
  spec: ModuleSpec
  x: number
  y: number
  w: number
  h: number
}

export type ParsedPage = {
  page: number
  type: 'cover' | 'content' | 'section' | 'closing'
  title: string
  /** 封面专用：逐行标题与核心结论，预览需要它们才能画出封面 */
  titleLines?: string[]
  claim?: string
  subtitle?: string
  section: string
  modules: PlacedModule[]
  strip: { label: string; text: string } | null
  stripY: number | null
  slack: number
  notes: string
}

export type LayoutWarning = string

const lineH = (sizePt: number, factor = 1.3): number => (sizePt * factor) / 72

const moduleTitleH = (mod: ModuleSpec, width: number, T: Theme): number => {
  if (!mod.title) {
    return 0
  }
  return textHeightIn(mod.title, T.font.module, width, 1.14) + 0.16
}

/** 单个原子字段在给定宽度下占多高 */
export const blockHeight = (block: BlockSpec, width: number, T: Theme): number => {
  const kind = block.kind ?? 'body'
  const text = block.text ?? ''
  switch (kind) {
    case 'para_title':
      return textHeightIn(text, T.font.module, width, 1.16)
    case 'key':
      return textHeightIn(text, T.font.body, width - 0.34, 1.24) + 0.2
    case 'desc':
      return textHeightIn(text, T.font.desc, width, 1.26)
    case 'tag':
      return lineH(T.font.tag, 1.24) + TAG_PAD_Y * 2
    case 'num':
      return lineH(T.font.num, 1.1)
    case 'num_label':
      return lineH(T.font.numLabel, 1.3)
    default:
      return textHeightIn(text, T.font.body, width, 1.28)
  }
}

const blockGap = (prev: BlockSpec | null, cur: BlockSpec): number => {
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

/** 把一串短标签按宽度折成几行 */
const flowRows = (texts: string[], sizePt: number, width: number, padX: number, gapX: number): number => {
  let rows = 1
  let used = 0
  for (const t of texts) {
    const w = textWidthIn(t, sizePt) + padX * 2 + gapX
    if (used + w > width && used > 0) {
      rows += 1
      used = w
    } else {
      used += w
    }
  }
  return rows
}

const tagRowsH = (tags: BlockSpec[], width: number, T: Theme): number => {
  if (tags.length === 0) {
    return 0
  }
  const rows = flowRows(tags.map((t) => t.text ?? ''), T.font.tag, width, TAG_PAD_X, 0.1)
  const rowH = lineH(T.font.tag, 1.24) + TAG_PAD_Y * 2
  return rows * rowH + (rows - 1) * 0.1
}

const textModuleH = (mod: ModuleSpec, width: number, T: Theme): number => {
  const blocks = mod.blocks ?? []
  let h = moduleTitleH(mod, width, T)
  let prev: BlockSpec | null = null
  for (const b of blocks) {
    if (b.kind === 'tag') {
      continue
    }
    h += blockGap(prev, b) + blockHeight(b, width, T)
    prev = b
  }
  const tags = blocks.filter((b) => b.kind === 'tag')
  if (tags.length > 0) {
    // 与绘制顺序一致：标签画在正文之后
    if (prev) {
      h += 0.14
    }
    h += tagRowsH(tags, width, T)
  }
  return h
}

const cardH = (items: { name?: string; value?: string | number; unit?: string; note?: string }[], cw: number, T: Theme): number => {
  let tallest = CARD_MIN_H
  for (const it of items) {
    const value = String(it.value ?? '')
    const unit = String(it.unit ?? '')
    const numW = textWidthIn(value + unit, T.font.num)
    const factor = numW < cw - 0.3 ? 1 : 0.8
    let h = lineH(T.font.num * factor, 1.16)
    h += 0.1 + textHeightIn(String(it.name ?? ''), T.font.numLabel, cw - 0.3, 1.26)
    if (it.note) {
      h += 0.06 + textHeightIn(it.note, T.font.desc, cw - 0.3, 1.24)
    }
    tallest = Math.max(tallest, h + 0.42)
  }
  return tallest
}

const dataCardsModuleH = (mod: ModuleSpec, width: number, T: Theme): number => {
  const items = mod.items ?? []
  let h = moduleTitleH(mod, width, T)
  const perRow = items.length > 4 ? 4 : Math.max(1, items.length)
  const rows = perRow > 0 ? Math.ceil(items.length / perRow) : 1
  const cw = (width - T.geo.cardPad * (perRow - 1)) / perRow
  h += rows * cardH(items, cw, T) + (rows - 1) * 0.18
  return h
}

/** 表格列宽：先量每列最小可读宽度，放不下就抛 FitError */
/**
 * 表头归一化：表头为空但数据行有内容时，按最宽那行补「列1/列2…」。
 *
 * 不补的话 ncol=0，`Math.max(...[])` 得到 -Infinity，一路污染成 NaN 坐标，
 * 最终写出损坏的 pptx（Python 端实测直接 `ValueError: max() iterable argument is empty`）。
 * 让度量与绘制共用这一个函数，避免「算的时候补了、画的时候没补」。
 */
export const normalizedHeaders = (headers: string[], rows: (string | number | null)[][]): string[] => {
  if (headers.length > 0 || rows.length === 0) {
    return headers
  }
  const widest = Math.max(...rows.map((r) => r.length))
  return Array.from({ length: widest }, (_, i) => `列${i + 1}`)
}

export const tableColumns = (mod: ModuleSpec, width: number, T: Theme): number[] => {
  let headers = mod.headers ?? []
  let rows = mod.rows ?? []
  headers = normalizedHeaders(headers, rows)
  const ncol = headers.length
  if (mod.colWidths && mod.colWidths.length === ncol && ncol > 0) {
    return mod.colWidths
  }
  // 纯空表（无表头无行）没有意义，按 1 列占位，避免除零
  if (ncol === 0) {
    return [width]
  }
  const size = T.font.body
  const mins: number[] = []
  for (let ci = 0; ci < ncol; ci += 1) {
    const vals: (string | number | null)[] = [headers[ci]]
    for (const r of rows) {
      vals.push(ci < r.length ? r[ci] : '')
    }
    mins.push(minColWidthIn(vals, size))
  }
  const total = mins.reduce((a, b) => a + b, 0)
  if (total > width) {
    const over = headers
      .map((h, i) => ({ name: h, min: mins[i] }))
      .filter((o) => o.min > width / ncol)
      .map((o) => `${o.name}=${o.min.toFixed(2)}in`)
    throw new FitError(
      `table 最小列宽合计 ${total.toFixed(2)} in > 可用 ${width.toFixed(2)} in。` +
        `宽列：${over.join('、') || '均分超限'}。` +
        `减法：缩短单元格（表格只放短语），或把这些列拆到两页。`
    )
  }
  const extra = width - total
  return mins.map((m) => m + (extra * m) / total)
}

const tableModuleH = (mod: ModuleSpec, width: number, T: Theme): number => {
  const widths = tableColumns(mod, width, T)
  const rows = mod.rows ?? []
  const headers = normalizedHeaders(mod.headers ?? [], rows)
  const size = T.font.body
  let h = moduleTitleH(mod, width, T)
  const hh =
    Math.max(...headers.map((h, i) => textHeightIn(h, size, widths[i] - 0.2, 1.2))) + 0.16
  h += hh
  for (const r of rows) {
    const rh =
      Math.max(...widths.map((_, i) => textHeightIn(String(r[i] ?? ''), size, widths[i] - 0.2, 1.22))) +
      0.24
    h += rh
  }
  return h
}

const signalChainModuleH = (mod: ModuleSpec, width: number, T: Theme): number => {
  const items = mod.chain ?? []
  let h = moduleTitleH(mod, width, T)
  const n = Math.max(1, items.length)
  let bh = 0
  for (const it of items) {
    bh = Math.max(bh, textHeightIn(it, T.font.body, width - 0.44, 1.12) + 0.22)
  }
  bh = Math.max(bh, 0.56)
  return h + n * bh + (n - 1) * 0.22
}

const imageModuleH = (mod: ModuleSpec, width: number, T: Theme): number => {
  let h = moduleTitleH(mod, width, T)
  const capH = mod.caption ? 0.36 : 0
  const frac = mod.heightFrac ?? 0.62
  h += width * frac + capH
  return h
}

export const moduleHeight = (mod: ModuleSpec, width: number, T: Theme): number => {
  switch (moduleLayout(mod)) {
    case 'data_cards':
      return dataCardsModuleH(mod, width, T)
    case 'table':
      return tableModuleH(mod, width, T)
    case 'image':
      return imageModuleH(mod, width, T)
    case 'signal_chain':
      return signalChainModuleH(mod, width, T)
    default:
      return textModuleH(mod, width, T)
  }
}

type RowSpec = {
  mods: ModuleSpec[]
  ws: number[]
  h: number
  cap: number
}

/** 页面规划主入口。放不下抛 FitError。 */
export const planPage = (page: PageSpec, T: Theme): { plan: ParsedPage; warnings: LayoutWarning[] } => {
  const g = T.geo
  const m = g.margin
  const widthAll = g.contentW
  const top = g.contentTop
  let bottom = g.contentBottom
  const warnings: LayoutWarning[] = []

  const strip = page.strip
    ? { label: page.strip.label ?? '', text: page.strip.text ?? '' }
    : null
  if (strip) {
    bottom -= g.stripH + g.stripGap
  }
  const avail = bottom - top
  const modules = page.modules ?? []

  // 分行：place=left 后紧跟 place=right 合成一行
  const rows: ModuleSpec[][] = []
  let i = 0
  while (i < modules.length) {
    const mod = modules[i]
    if (mod.place === 'left' && i + 1 < modules.length && modules[i + 1].place === 'right') {
      rows.push([mod, modules[i + 1]])
      i += 2
    } else {
      rows.push([mod])
      i += 1
    }
  }

  const rowSpec: RowSpec[] = rows.map((mods) => {
    let ws: number[]
    if (mods.length === 2) {
      const lf = mods[0].widthFrac
      const rf = mods[1].widthFrac
      const usable = widthAll - 0.42
      let left: number
      if (lf === undefined && rf === undefined) {
        left = usable / 2
      } else if (lf === undefined) {
        left = usable * (1 - (rf as number))
      } else if (rf === undefined) {
        left = usable * lf
      } else {
        left = (usable * lf) / (lf + rf)
      }
      ws = [left, usable - left]
    } else {
      ws = [widthAll]
    }
    const heights = mods.map((mo, k) => moduleHeight(mo, ws[k], T))
    return { mods, ws, h: Math.max(...heights), cap: 0 }
  })

  const natural = rowSpec.reduce((s, r) => s + r.h, 0) + g.moduleGap * Math.max(0, rowSpec.length - 1)
  let slack = avail - natural

  if (slack < -0.02) {
    const detail = rowSpec.map((r, idx) => {
      const nm = r.mods[0].title || moduleLayout(r.mods[0]) || `模块${idx + 1}`
      return `${nm}=${r.h.toFixed(2)}in`
    })
    throw new FitError(
      `第 ${page.page} 页内容高 ${natural.toFixed(2)} in > 可用 ${avail.toFixed(2)} in，` +
        `超出 ${(natural - avail).toFixed(2)} in。模块：${detail.join('、')}。` +
        `减法（按推荐顺序）：① 砍一个模块或拆页 ② 把正文压到 40 字内 ` +
        `③ 表格减行 / 缩短单元格 ④ 图缩小。不要靠缩字号。`
    )
  }

  /*
   * 余量优先给「模块长高」，而不是拉大行间距。
   *
   * 早期把行间距从 0.28 放大到最多 0.84（3 倍），结果两行之间空出 0.56 in ——
   * 看起来像排版事故，而不是留白。实测一页「数据卡 + 文字」时肉眼可见一条大缝。
   * 现在行间距最多放大到 1.6 倍，剩下的都交给模块自己撑高。
   */
  const extraGap = rowSpec.length > 1 ? Math.min(slack, g.moduleGap * 0.6) / (rowSpec.length - 1) : 0
  const usedGap = g.moduleGap + extraGap
  slack -= extraGap * Math.max(0, rowSpec.length - 1)

  // 每行的可长高上限
  for (const r of rowSpec) {
    const caps = r.mods.map((mo, k) => {
      const lay = moduleLayout(mo)
      if (lay === 'text' || lay === 'image' || lay === 'data_cards') {
        return 99
      }
      const n = lay === 'table' ? (mo.rows?.length ?? 0) + 1 : Math.max(1, mo.chain?.length ?? 0)
      const titlePart = r.h - moduleTitleH(mo, r.ws[k], T)
      return Math.max(0, n * MIN_ROW_H - titlePart)
    })
    r.cap = Math.min(...caps)
  }

  // 余量 ② filler 模块 / 按上限分配
  const distribute = (targets: RowSpec[], quota: number): number => {
    let left = quota
    let pool = [...targets]
    while (pool.length > 0 && left > 0.01) {
      const share = left / pool.length
      const next: RowSpec[] = []
      for (const r of pool) {
        const take = Math.min(share, r.cap)
        r.h += take
        left -= take
        if (r.cap - take > 0.01) {
          r.cap -= take
          next.push(r)
        }
      }
      pool = next
    }
    return Math.max(0, left)
  }

  const fillers = rowSpec.filter((r) => r.mods.some((mo) => mo.filler))
  if (slack > 0.05 && fillers.length > 0) {
    for (const r of fillers) {
      r.cap = 99
    }
    slack = distribute(fillers, slack)
  } else {
    slack = distribute(rowSpec.filter((r) => r.cap > 0.02), slack)
  }

  if (slack > 1.1) {
    warnings.push(
      `第 ${page.page} 页底部留白 ${slack.toFixed(2)} in 偏大：给某一模块标 filler，或补一条 strip。`
    )
  }

  // 落矩形
  let y = top
  const placed: PlacedModule[] = []
  for (const r of rowSpec) {
    const xs = r.mods.length === 2 ? [m, m + r.ws[0] + 0.42] : [m]
    r.mods.forEach((mo, k) => {
      placed.push({ spec: mo, x: xs[k], y, w: r.ws[k], h: r.h })
    })
    y += r.h + usedGap
  }

  const plan: ParsedPage = {
    page: page.page ?? 0,
    type: page.type ?? 'content',
    title: page.title ?? '',
    section: page.section ?? '',
    modules: placed,
    strip,
    stripY: strip ? g.contentBottom - g.stripH : null,
    slack: Math.round(slack * 1000) / 1000,
    notes: page.notes ?? '',
  }
  return { plan, warnings }
}

/** 整册规划。放不下时抛 FitError（除非 allowShrink，此时逐档降字号并记 WARN） */
export const planDeck = (
  deck: DeckSpec,
  T: Theme,
  allowShrink = false
): { plans: ParsedPage[]; warnings: LayoutWarning[]; theme: Theme } => {
  const pages = deck.pages ?? []
  if (pages.length === 0) {
    throw new FitError('JSON 里没有 pages。')
  }
  const layoutPages = pages.filter((p) => (p.type ?? 'content') === 'content' || p.type === 'closing')

  const attempt = (theme: Theme) => {
    const plans: ParsedPage[] = []
    const warnings: LayoutWarning[] = []
    for (const p of layoutPages) {
      const { plan, warnings: wn } = planPage(p, theme)
      plans.push(plan)
      warnings.push(...wn)
    }
    return { plans, warnings }
  }

  try {
    return { ...attempt(T), theme: T }
  } catch (error) {
    if (!allowShrink || !(error instanceof FitError)) {
      throw error
    }
    const base = T.font.body
    const floor = T.font.floor
    let cur = T
    let result: { plans: ParsedPage[]; warnings: LayoutWarning[] } | null = null
    let shrunkTo: number | null = null
    for (let step = 0; step < 6; step += 1) {
      if (cur.font.body - 1 < floor) {
        break
      }
      cur = {
        ...cur,
        font: {
          ...cur.font,
          body: cur.font.body - 1,
          desc: Math.max(floor, cur.font.desc - 1),
          tag: Math.max(floor, cur.font.tag - 1),
          numLabel: Math.max(floor, cur.font.numLabel - 1),
        },
      }
      try {
        result = attempt(cur)
        shrunkTo = cur.font.body
        break
      } catch {
        // 继续降
      }
    }
    if (!result || shrunkTo === null) {
      throw new FitError(
        `即使把正文字号降到下限 ${floor} pt 仍放不下。这一页的内容量需要拆页或删内容——` +
          `降字号在这里救不回来。`
      )
    }
    result.warnings.push(
      `为塞下内容把正文字号从 ${base} pt 降到 ${shrunkTo} pt。这是妥协，不是排版手段——建议回头删内容或拆页。`
    )
    return { ...result, theme: cur }
  }
}
