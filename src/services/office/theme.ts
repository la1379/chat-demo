/**
 * 主题：色阶 + 字号阶梯 + 几何常量。
 *
 * 与 Python 侧 `theme.py` 是同一套设计原则、同一组键名：
 *   · 层次由明度差拉开，不靠换色
 *   · 一册不超过三个色相
 *   · 字号有底线（答辩 18 / 投影 16 / 自阅 14）
 *
 * 为什么要重复实现：浏览器里不能读 Python 文件，而服务端渲染器又必须能独立跑。
 * 两边的**键名与默认值必须一致**——否则同一份 JSON 在两端排出来不一样。
 * 改配色时 `theme.py` 与这里要一起改，`verify/run_theme_parity.py` 会对比两边。
 */

export type ThemeColors = {
  bg: string
  ink: string
  ink2: string
  muted: string
  hair: string
  card: string
  chip: string
  accent: string
}

export type FontScale = {
  coverTitle: number
  title: number
  module: number
  body: number
  desc: number
  tag: number
  num: number
  numLabel: number
  floor: number
}

export type Geometry = {
  sw: number
  sh: number
  margin: number
  headerY: number
  headerH: number
  ruleY: number
  contentTop: number
  contentBottom: number
  footerY: number
  stripH: number
  stripGap: number
  moduleGap: number
  cardPad: number
  cardRadius: number
  contentW: number
  contentH: number
}

/** `paper` 用暖白底；浏览器里不铺纸纹纹理（体积与渲染成本都不值），用近似的暖白 */
export const PAPER: ThemeColors = {
  bg: 'F9F8F6',
  ink: '2B2A27',
  ink2: '4A4740',
  muted: '6B6660',
  hair: 'DFDAD1',
  card: 'FFFFFF',
  chip: 'F2EFE9',
  accent: '57514A',
}

export const PLAIN: ThemeColors = {
  bg: 'FFFFFF',
  ink: '2E2E2E',
  ink2: '454545',
  muted: '767671',
  hair: 'D2D2D2',
  card: 'F7F7F7',
  chip: 'EFEFEF',
  accent: '2E2E2E',
}

/** 商务蓝灰：阿姨那类汇报场景的默认审美 */
export const NAVY: ThemeColors = {
  bg: 'FFFFFF',
  ink: '1F2A37',
  ink2: '374151',
  muted: '6B7280',
  hair: 'D8DEE6',
  card: 'FFFFFF',
  chip: 'F1F5F9',
  accent: '1F3864',
}

export const THEMES: Record<string, ThemeColors> = { paper: PAPER, plain: PLAIN, navy: NAVY }

export const SCALES: Record<string, FontScale> = {
  defense: {
    coverTitle: 44, title: 30, module: 21, body: 19,
    desc: 18, tag: 18, num: 34, numLabel: 18, floor: 18,
  },
  projection: {
    coverTitle: 40, title: 28, module: 20, body: 18,
    desc: 16, tag: 16, num: 32, numLabel: 16, floor: 16,
  },
  screen: {
    coverTitle: 36, title: 26, module: 19, body: 16,
    desc: 14, tag: 14, num: 30, numLabel: 14, floor: 14,
  },
}

const SW = 13.333
const SH = 7.5
const MARGIN = 0.55
const CONTENT_W = SW - 2 * MARGIN
const CONTENT_TOP = 1.24
const CONTENT_BOTTOM = 6.78

export const GEO: Geometry = {
  sw: SW,
  sh: SH,
  margin: MARGIN,
  headerY: 0.36,
  headerH: 0.52,
  ruleY: 1.1,
  contentTop: CONTENT_TOP,
  contentBottom: CONTENT_BOTTOM,
  footerY: 6.86,
  stripH: 0.74,
  stripGap: 0.2,
  moduleGap: 0.28,
  cardPad: 0.34,
  cardRadius: 0.045,
  contentW: CONTENT_W,
  contentH: CONTENT_BOTTOM - CONTENT_TOP,
}

export type Theme = {
  colors: ThemeColors
  font: FontScale
  geo: Geometry
}

export const getTheme = (
  colors: string | Partial<ThemeColors> | undefined = 'paper',
  scale: string | Partial<FontScale> = 'defense'
): Theme => {
  const base = typeof colors === 'string' ? THEMES[colors] ?? PAPER : { ...PAPER, ...colors }
  const font = typeof scale === 'string' ? SCALES[scale] ?? SCALES.defense : { ...SCALES.defense, ...scale }
  return { colors: { ...base }, font: { ...font }, geo: { ...GEO } }
}
