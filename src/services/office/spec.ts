/**
 * 报表 / PPT 的结构化大纲。
 *
 * 模型不写程序、也不直接生成二进制，只输出这份受约束的 JSON；
 * 真正的排版由前端完成。这样输出天然可校验，出错时也能退回显示原文。
 */

/** 单元格值的呈现方式 */
export type CellType = 'text' | 'number' | 'currency' | 'percent' | 'date'

export type Column = {
  title: string
  type?: CellType
}

/** 一行单元格；值可以是字符串或数字 */
export type Row = (string | number | null)[]

export type SheetSpec = {
  name: string
  columns: Column[]
  rows: Row[]
  /** 末尾自动加一行合计（数值列求和），比让模型自己写公式可靠 */
  totalRow?: boolean
  /** 列宽（字符数），缺省按内容自适应 */
  widths?: number[]
}

export type WorkbookSpec = {
  filename?: string
  title?: string
  sheets: SheetSpec[]
}

export type SlideLayout = 'title' | 'section' | 'bullets' | 'table' | 'twoColumn' | 'closing'

/**
 * 原子字段：页面上的一块内容。
 *
 * 七个 kind 是层次的全部来源——**层次靠字段类型拉开，不靠加粗**。
 * 与 ppt-architect skill 的 references/schema.md 是同一套定义。
 */
export type BlockKind = 'para_title' | 'body' | 'key' | 'desc' | 'tag' | 'num' | 'num_label'

export type BlockSpec = {
  kind?: BlockKind
  text?: string
}

/** 数据卡：3~6 个同量纲指标 */
export type DataCard = {
  name?: string
  value?: string | number
  unit?: string
  note?: string
}

export type ModuleLayout = 'text' | 'data_cards' | 'table' | 'image' | 'signal_chain'

/** 一个模块（页面上的一块）。字段名与 Python 侧 render_json.py 完全一致 */
export type ModuleSpec = {
  layout?: ModuleLayout
  /** 模块标题 = 这一块的结论，不是名称 */
  title?: string
  /** left/right 必须成对出现在相邻模块上才合成一行 */
  place?: 'left' | 'right'
  /** 双栏时本模块宽度占比 */
  widthFrac?: number
  /** 标了它的模块吃掉整页剩余高度（铺卡片底） */
  filler?: boolean
  // text
  blocks?: BlockSpec[]
  // data_cards
  items?: DataCard[]
  // table
  headers?: string[]
  rows?: Row[]
  colWidths?: number[]
  // image
  src?: string
  caption?: string
  heightFrac?: number
  // signal_chain
  chain?: string[]
}

/** 读取模块项数组：signal_chain 复用 items 字段但类型是字符串 */
export const moduleLayout = (mod: ModuleSpec): ModuleLayout => mod.layout ?? 'text'

export type PageType = 'cover' | 'content' | 'section' | 'closing'

export type PageSpec = {
  page?: number
  type?: PageType
  title?: string
  section?: string
  modules?: ModuleSpec[]
  strip?: { label?: string; text?: string }
  notes?: string
  // cover 专用
  titleLines?: string[]
  claim?: string
  subtitle?: string
  meta?: string
  image?: { src?: string; caption?: string }
}

export type SlideSpec = {
  layout?: SlideLayout
  title?: string
  subtitle?: string
  bullets?: string[]
  columns?: Column[]
  rows?: Row[]
  /** twoColumn 布局的左右两栏，各是一组要点 */
  left?: { heading?: string; bullets: string[] }
  right?: { heading?: string; bullets: string[] }
  /** 演讲备注 */
  notes?: string
}

export type DeckSpec = {
  filename?: string
  title?: string
  subtitle?: string
  theme?: string
  scale?: string
  /** 新版：原子字段页面 */
  pages?: PageSpec[]
  /** 旧版：slides 结构（仅保留类型兼容，解析后一律转成 pages） */
  slides?: SlideSpec[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const strOrUndef = (value: unknown): string | undefined => {
  const text = str(value).trim()
  return text ? text : undefined
}

const CELL_TYPES = new Set<CellType>(['text', 'number', 'currency', 'percent', 'date'])

/** 模型偶尔把类型写成 "金额"、"数字" 这类中文，统一映射回标准值 */
const normalizeCellType = (value: unknown): CellType => {
  const raw = str(value).trim().toLowerCase()
  if (CELL_TYPES.has(raw as CellType)) {
    return raw as CellType
  }
  if (/金额|货币|价格|薪|工资|元/.test(raw)) {
    return 'currency'
  }
  if (/百分|比率|比例|率/.test(raw)) {
    return 'percent'
  }
  if (/日期|时间/.test(raw)) {
    return 'date'
  }
  if (/数|值|量/.test(raw)) {
    return 'number'
  }
  return 'text'
}

const toRow = (value: unknown): Row => {
  if (!Array.isArray(value)) {
    return []
  }
  return value.map((cell) => {
    if (cell === null || cell === undefined) {
      return null
    }
    if (typeof cell === 'number') {
      return Number.isFinite(cell) ? cell : null
    }
    if (typeof cell === 'boolean') {
      return cell ? '是' : '否'
    }
    if (typeof cell === 'string') {
      return cell
    }
    // 嵌套结构退化成 JSON 文本，至少不丢信息
    return JSON.stringify(cell)
  })
}

const toColumns = (value: unknown): Column[] => {
  if (!Array.isArray(value)) {
    return []
  }
  return value.map((column) => {
    // 允许 "列名" 或 { title, type } 两种写法
    if (typeof column === 'string') {
      return { title: column, type: 'text' as CellType }
    }
    if (isObject(column)) {
      return {
        title: str(column.title ?? column.name ?? column.列名).trim() || '未命名',
        type: normalizeCellType(column.type ?? column.类型),
      }
    }
    return { title: String(column ?? ''), type: 'text' as CellType }
  })
}

/**
 * 校验并归一化报表大纲。返回 null 表示结构不可用，调用方应退回显示原文，
 * 绝不能让一段畸形 JSON 把整个对话渲染搞崩。
 */
export const parseWorkbookSpec = (input: string): WorkbookSpec | null => {
  let raw: unknown
  try {
    raw = JSON.parse(input)
  } catch {
    return null
  }
  if (!isObject(raw)) {
    return null
  }
  const list = Array.isArray(raw.sheets) ? raw.sheets : []
  const sheets: SheetSpec[] = []
  for (const item of list) {
    if (!isObject(item)) {
      continue
    }
    const columns = toColumns(item.columns)
    const rows = (Array.isArray(item.rows) ? item.rows : []).map(toRow)
    // 没有任何列也没有任何行，视为无效表
    if (columns.length === 0 && rows.length === 0) {
      continue
    }
    const widths = Array.isArray(item.widths)
      ? item.widths.map((width) => Number(width)).filter((width) => Number.isFinite(width) && width > 0)
      : undefined
    sheets.push({
      name: strOrUndef(item.name ?? item.标题) ?? `工作表 ${sheets.length + 1}`,
      columns,
      rows,
      totalRow: item.totalRow === true || item.total === true,
      widths: widths && widths.length > 0 ? widths : undefined,
    })
  }
  if (sheets.length === 0) {
    return null
  }
  return {
    filename: strOrUndef(raw.filename),
    title: strOrUndef(raw.title),
    sheets,
  }
}

const LAYOUTS = new Set<SlideLayout>(['title', 'section', 'bullets', 'table', 'twoColumn', 'closing'])

const normalizeLayout = (value: unknown, hasTable: boolean): SlideLayout => {
  const raw = str(value).trim().toLowerCase()
  if (LAYOUTS.has(raw as SlideLayout)) {
    return raw as SlideLayout
  }
  const zh = str(value)
  if (/封面|标题页/.test(zh)) {
    return 'title'
  }
  if (/章节|过渡/.test(zh)) {
    return 'section'
  }
  if (/表格|数据/.test(zh)) {
    return 'table'
  }
  if (/结尾|结束|感谢/.test(zh)) {
    return 'closing'
  }
  if (hasTable) {
    return 'table'
  }
  return 'bullets'
}

const toBullets = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .map((item) => {
      if (typeof item === 'string') {
        return item.trim()
      }
      if (isObject(item)) {
        return str(item.text ?? item.内容 ?? item.title).trim()
      }
      return String(item ?? '').trim()
    })
    .filter(Boolean)
}

const toSide = (value: unknown): { heading?: string; bullets: string[] } | undefined => {
  if (!isObject(value)) {
    return undefined
  }
  const bullets = toBullets(value.bullets ?? value.items ?? value.内容)
  if (bullets.length === 0 && !strOrUndef(value.heading)) {
    return undefined
  }
  return { heading: strOrUndef(value.heading ?? value.title), bullets }
}

const BLOCK_KINDS = new Set<BlockKind>(['para_title', 'body', 'key', 'desc', 'tag', 'num', 'num_label'])
const MODULE_LAYOUTS = new Set<ModuleLayout>(['text', 'data_cards', 'table', 'image', 'signal_chain'])
const PAGE_TYPES = new Set<PageType>(['cover', 'content', 'section', 'closing'])

/** 模型会把 kind/kind 写成中文或别名，统一映射回标准值 */
const normalizeKind = (value: unknown): BlockKind => {
  const raw = str(value).trim().toLowerCase()
  if (BLOCK_KINDS.has(raw as BlockKind)) {
    return raw as BlockKind
  }
  const zh = str(value)
  if (/段落标题|小标题/.test(zh)) {
    return 'para_title'
  }
  if (/重点|强调|关键/.test(zh)) {
    return 'key'
  }
  if (/描述|补充|注释|说明/.test(zh)) {
    return 'desc'
  }
  if (/标签|tag/.test(zh)) {
    return 'tag'
  }
  if (/数字/.test(zh)) {
    return 'num'
  }
  if (/数字说明|单位/.test(zh)) {
    return 'num_label'
  }
  return 'body'
}

const normalizeModuleLayout = (value: unknown): ModuleLayout => {
  const raw = str(value).trim().toLowerCase()
  if (MODULE_LAYOUTS.has(raw as ModuleLayout)) {
    return raw as ModuleLayout
  }
  const zh = str(value)
  if (/数据卡|指标卡|数字卡/.test(zh)) {
    return 'data_cards'
  }
  if (/表格|table/.test(zh)) {
    return 'table'
  }
  // 图表不是合法的模块 layout（只有 text / data_cards / table / image / signal_chain）。
  // 模型常把 chart 写进来，它没有 blocks 也没有 rows，会被当成空 text 模块：
  // 占高度、什么都不画，还会把整页挤到放不下。当成 image 处理（图位 + 图注）。
  if (/chart|图表|走势图|折线|柱状|饼图/i.test(zh)) {
    return 'image'
  }
  if (/图|image|photo/.test(zh)) {
    return 'image'
  }
  if (/流程|链路|信号链|chain/.test(zh)) {
    return 'signal_chain'
  }
  return 'text'
}

const normalizePageType = (value: unknown, hasModules: boolean): PageType => {
  const raw = str(value).trim().toLowerCase()
  if (PAGE_TYPES.has(raw as PageType)) {
    return raw as PageType
  }
  const zh = str(value)
  if (/封面|标题页/.test(zh)) {
    return 'cover'
  }
  if (/章节|过渡/.test(zh)) {
    return 'section'
  }
  if (/结尾|结束|感谢/.test(zh)) {
    return 'closing'
  }
  return hasModules ? 'content' : 'content'
}

const toBlocks = (value: unknown): BlockSpec[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const out: BlockSpec[] = []
  for (const item of value) {
    if (typeof item === 'string') {
      out.push({ kind: 'body', text: item.trim() })
      continue
    }
    if (!isObject(item)) {
      continue
    }
    const text = str(item.text ?? item.正文 ?? item.内容).trim()
    if (!text) {
      continue
    }
    out.push({ kind: normalizeKind(item.kind ?? item.type ?? item.类型), text })
  }
  return out
}

const toItems = (value: unknown): DataCard[] => {
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .map((item) => {
      if (!isObject(item)) {
        return null
      }
      const value0 = item.value ?? item.值 ?? item.数值
      const card: DataCard = {
        name: strOrUndef(item.name ?? item.名称 ?? item.label),
        value:
          typeof value0 === 'number' ? value0 : strOrUndef(value0),
        unit: strOrUndef(item.unit ?? item.单位),
        note: strOrUndef(item.note ?? item.备注 ?? item.口径),
      }
      return card.name || card.value !== undefined ? card : null
    })
    .filter((x): x is DataCard => x !== null)
}

/** signal_chain 的 items 是字符串数组，与 data_cards 的结构冲突，按 layout 分别取 */
const toChainItems = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .map((item) => {
      if (typeof item === 'string') {
        return item.trim()
      }
      if (isObject(item)) {
        return str(item.text ?? item.name ?? item.内容).trim()
      }
      return ''
    })
    .filter(Boolean)
}

const toNumber = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : Number(str(value))
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/**
 * 把 chart 载荷转成表格模块。
 *
 * 为什么不是丢掉、也不是转成 image：
 *   chart 的数据在 `labels` / `series` 里，而 image 只认 `src` / `caption`，
 *   转成 image 会让整个模块被 `hasAny` 判定为空而静默消失（模型想画图，
 *   页面上却什么都没有）。转成表格至少把**数据留下来**，而且版式上是真能画出来的。
 *
 * 饼图只取第一组（与图表卡的行为一致）。
 */
const chartToTable = (item: Record<string, unknown>): ModuleSpec => {
  const labels = Array.isArray(item.labels) ? item.labels.map((l) => String(l ?? '')) : []
  const series = Array.isArray(item.series) ? item.series : []
  const first = series[0] as { name?: unknown; values?: unknown } | undefined
  const values = Array.isArray(first?.values) ? (first.values as unknown[]).map((v) => Number(v)) : []
  const unit = str(item.unit).trim()
  const seriesName = str(first?.name).trim() || '数值'
  const rows: (string | number | null)[][] = labels.map((label, i) => {
    const v = values[i]
    const num = Number.isFinite(v) ? v : null
    return [label, num === null ? '' : unit ? `${num} ${unit}` : String(num)]
  })
  return {
    layout: 'table',
    title: strOrUndef(item.title),
    headers: ['项目', seriesName],
    rows,
  }
}

const toModules = (value: unknown): ModuleSpec[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const out: ModuleSpec[] = []
  for (const item of value) {
    if (!isObject(item)) {
      continue
    }
    const rawLayout = str(item.layout ?? item.版式 ?? item.类型).toLowerCase()
    // chart 不是模块 layout：它带 labels/series，转成表格才能把数据留下来
    if (/chart|图表|走势图|折线|柱状|饼图/i.test(rawLayout)) {
      const converted = chartToTable(item)
      if (converted.rows && converted.rows.length > 0) {
        out.push(converted)
      }
      continue
    }
    const layout = normalizeModuleLayout(item.layout ?? item.版式 ?? item.类型)
    const mod: ModuleSpec = {
      layout,
      title: strOrUndef(item.title ?? item.标题),
      place: item.place === 'left' || item.place === 'right' ? item.place : undefined,
      widthFrac: toNumber(item.width_frac ?? item.widthFrac),
      filler: item.filler === true,
    }
    if (layout === 'data_cards') {
      mod.items = toItems(item.items ?? item.项目 ?? item.数据)
    } else if (layout === 'signal_chain') {
      mod.chain = toChainItems(item.items ?? item.步骤 ?? item.环节)
    } else if (layout === 'table') {
      const rows = (Array.isArray(item.rows) ? item.rows : []).map(toRow)
      let headers = (Array.isArray(item.headers) ? item.headers : []).map((h) => String(h ?? ''))
      // 表头缺失时补列名，与 layout.ts 的 normalizedHeaders 保持一致 ——
      // 解析层就把数据修好，下游（规划、绘制、预览）都不用再各自兜一遍
      if (headers.length === 0 && rows.length > 0) {
        const widest = Math.max(...rows.map((r) => r.length))
        headers = Array.from({ length: widest }, (_, i) => `列${i + 1}`)
      }
      mod.headers = headers
      mod.rows = rows
      const cw = Array.isArray(item.col_widths) ? item.col_widths : Array.isArray(item.colWidths) ? item.colWidths : null
      if (cw) {
        mod.colWidths = cw.map((w) => Number(w)).filter((w) => Number.isFinite(w) && w > 0)
      }
    } else if (layout === 'image') {
      mod.src = strOrUndef(item.src ?? item.路径)
      mod.caption = strOrUndef(item.caption ?? item.图注)
      mod.heightFrac = toNumber(item.height_frac ?? item.heightFrac)
    } else {
      mod.blocks = toBlocks(item.blocks ?? item.字段 ?? item.内容)
    }
    // 整块什么都没就丢掉
    const hasAny =
      mod.title || (mod.blocks && mod.blocks.length > 0) || (mod.items && mod.items.length > 0) ||
      (mod.chain && mod.chain.length > 0) || (mod.headers && mod.headers.length > 0) ||
      (mod.rows && mod.rows.length > 0) || mod.src
    if (hasAny) {
      out.push(mod)
    }
  }
  return out
}

/** 解析新版 schema（pages + modules + blocks） */
const parsePageSpec = (input: string): DeckSpec | null => {
  let raw: unknown
  try {
    raw = JSON.parse(input)
  } catch {
    return null
  }
  if (!isObject(raw)) {
    return null
  }
  const list = Array.isArray(raw.pages) ? raw.pages : []
  const pages: PageSpec[] = []
  /*
   * 页码必须是唯一的：`deck.ts` 用 `plansByNo`（以 page 为键）查每页的排版结果，
   * 页码重复会让后面的页查不到 → 幻灯片已经 addSlide 出去了却什么都不画，
   * 于是文件里出现**静默空白页**。模型经常把 page 写重复或干脆不写。
   */
  const usedPages = new Set<number>()
  const uniquePage = (value: unknown, index: number): number => {
    let n = Number(value)
    if (!Number.isFinite(n) || n < 1) {
      n = index + 1
    }
    n = Math.trunc(n)
    while (usedPages.has(n)) {
      n += 1
    }
    usedPages.add(n)
    return n
  }
  list.forEach((item, index) => {
    if (!isObject(item)) {
      return
    }
    const modules = toModules(item.modules ?? item.模块)
    const type = normalizePageType(item.type ?? item.类型, modules.length > 0)
    const stripRaw = item.strip ?? item.结论条
    const page: PageSpec = {
      page: uniquePage(item.page ?? index + 1, index),
      type,
      title: strOrUndef(item.title ?? item.标题),
      section: strOrUndef(item.section ?? item.章节),
      modules,
      notes: strOrUndef(item.notes ?? item.备注),
    }
    if (isObject(stripRaw)) {
      const label = strOrUndef(stripRaw.label)
      const text = strOrUndef(stripRaw.text)
      if (label || text) {
        page.strip = { label: label ?? '', text: text ?? '' }
      }
    }
    if (type === 'cover') {
      const lines = Array.isArray(item.title_lines) ? item.title_lines : Array.isArray(item.titleLines) ? item.titleLines : null
      if (lines) {
        page.titleLines = lines.map((l) => String(l ?? '').trim()).filter(Boolean)
      }
      page.claim = strOrUndef(item.claim ?? item.结论)
      page.subtitle = strOrUndef(item.subtitle ?? item.副标题)
      page.meta = strOrUndef(item.meta)
      if (isObject(item.image)) {
        page.image = { src: strOrUndef(item.image.src), caption: strOrUndef(item.image.caption) }
      }
    }
    const hasContent = page.title || page.titleLines?.length || modules.length > 0
    if (hasContent) {
      pages.push(page)
    }
  })
  if (pages.length === 0) {
    return null
  }
  return {
    filename: strOrUndef(raw.filename),
    title: strOrUndef(raw.deck_title ?? raw.title),
    subtitle: strOrUndef(raw.subtitle),
    theme: strOrUndef(raw.theme),
    scale: strOrUndef(raw.scale),
    pages,
  }
}

/**
 * 校验并归一化 PPT 大纲。
 *
 * 两种情况都接受：
 *   · 新版 `pages` + `modules` + `blocks`（ppt-architect 的原子字段 schema）
 *   · 旧版 `slides` + `bullets`（历史会话里存的 JSON，不能一下子全作废）
 *
 * 新版优先。返回 null 表示结构不可用，调用方应退回显示原文——
 * 绝不能让一段畸形 JSON 把整个对话渲染搞崩。
 */
export const parseDeckSpec = (input: string): DeckSpec | null => {
  const parsed = parsePageSpec(input)
  if (parsed) {
    return parsed
  }
  return parseLegacySlides(input)
}

/** 旧版 slides 结构 → 转成 pages/modules，让渲染器只有一条路径 */
const parseLegacySlides = (input: string): DeckSpec | null => {
  let raw: unknown
  try {
    raw = JSON.parse(input)
  } catch {
    return null
  }
  if (!isObject(raw)) {
    return null
  }
  const list = Array.isArray(raw.slides) ? raw.slides : []
  const pages: PageSpec[] = []
  list.forEach((item, index) => {
    if (!isObject(item)) {
      return
    }
    const layout = normalizeLayout(item.layout ?? item.布局, false)
    const title = strOrUndef(item.title ?? item.标题)
    const subtitle = strOrUndef(item.subtitle ?? item.副标题)
    const bullets = toBullets(item.bullets ?? item.要点 ?? item.content)
    const columns = toColumns(item.columns)
    const rows = (Array.isArray(item.rows) ? item.rows : []).map(toRow)
    const page: PageSpec = {
      page: index + 1,
      notes: strOrUndef(item.notes ?? item.备注),
    }
    if (layout === 'title') {
      page.type = 'cover'
      page.title = title
      page.claim = subtitle
    } else if (layout === 'section') {
      page.type = 'section'
      page.title = title
      page.subtitle = subtitle
    } else if (layout === 'closing') {
      page.type = 'section'
      page.title = title ?? '谢谢'
      page.subtitle = subtitle
    } else if (layout === 'table' && columns.length > 0 && rows.length > 0) {
      page.type = 'content'
      page.title = title
      page.modules = [
        {
          layout: 'table',
          headers: columns.map((c) => c.title),
          rows,
        },
      ]
    } else {
      page.type = 'content'
      page.title = title
      const left = toSide(item.left ?? item.左栏)
      const right = toSide(item.right ?? item.右栏)
      if (left && right) {
        page.modules = [
          {
            layout: 'text',
            place: 'left',
            title: left.heading,
            blocks: left.bullets.map((t) => ({ kind: 'body' as BlockKind, text: t })),
          },
          {
            layout: 'text',
            place: 'right',
            title: right.heading,
            blocks: right.bullets.map((t) => ({ kind: 'body' as BlockKind, text: t })),
          },
        ]
      } else {
        page.modules = [
          {
            layout: 'text',
            blocks: bullets.map((t) => ({ kind: 'body' as BlockKind, text: t })),
          },
        ]
      }
    }
    const hasContent = page.title || page.claim || page.modules?.length
    if (hasContent) {
      pages.push(page)
    }
  })
  if (pages.length === 0) {
    return null
  }
  return {
    filename: strOrUndef(raw.filename),
    title: strOrUndef(raw.title),
    subtitle: strOrUndef(raw.subtitle),
    pages,
  }
}

/** 把用户可见的标题变成安全的文件名（去掉路径分隔符与保留字符）。 */
export const toFileName = (name: string, fallback: string, ext: string): string => {
  const cleaned = name
    // 控制字符要按字符类整体排除：文件名里出现它们 Windows 会拒绝写入。
    // no-control-regex 这里是误报 —— 我们要的正是「匹配并删除」。
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 60)
  const base = cleaned || fallback
  return base.toLowerCase().endsWith(ext) ? base : `${base}${ext}`
}

/** 触发浏览器下载 */
export const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // 立即释放会让部分浏览器的下载中断，留一点余量
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
