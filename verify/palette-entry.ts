/**
 * 自然语言选配色验证页（不进构建产物）。
 *
 * 被测的是 `parsePaletteRequest` 这个**纯函数**：输入一句话，输出色相角。
 * 它必须在浏览器里跑，因为它依赖 `recolor.ts` 的 PALETTE_PRESETS；
 * 而 recolor.ts 又依赖 fflate 与 decompress 路径，Node 里不方便直接 import。
 *
 * 判据的重点不是「认得出商务藏蓝」，而是**认不出时不瞎猜** ——
 * 猜错会把她的 PPT 染成随机颜色，比不处理更糟。
 */
import { parsePaletteRequest, mentionsLock } from '../src/services/pptx/paletteRequest.js'
import { BUSINESS_TONE, buildPaletteMapping, PALETTE_PRESETS } from '../src/services/pptx/recolor.js'

declare global {
  interface Window {
    __palette: {
      parse: (text: string) => unknown
      mentionsLock: (text: string) => boolean
      presets: typeof PALETTE_PRESETS
      /** 拿一批假颜色试映射，确认色相角能被真正用上 */
      mapSample: (hue: number) => Record<string, string>
      /** 带调性（商务）的映射，用来验证颜色真的沉下来了 */
      mapBusiness: (hue: number) => Record<string, string>
      ready: true
    }
  }
}

/** 一组足以代表真实 PPT 的颜色：品牌橙、深灰字、浅底 */
const SAMPLE = [
  { hex: 'FF6900', count: 400, files: ['ppt/slides/slide1.xml'], role: 'accent' as const, luminance: 0.45, saturation: 0.95 },
  { hex: '333333', count: 900, files: ['ppt/slides/slide1.xml'], role: 'text' as const, luminance: 0.2, saturation: 0 },
  { hex: 'F2F2F2', count: 300, files: ['ppt/slides/slide1.xml'], role: 'background' as const, luminance: 0.95, saturation: 0.02 },
]

window.__palette = {
  parse: (text) => parsePaletteRequest(text),
  mentionsLock: (text) => mentionsLock(text),
  presets: PALETTE_PRESETS,
  mapSample: (hue) => buildPaletteMapping(SAMPLE, hue, []),
  mapBusiness: (hue) => buildPaletteMapping(SAMPLE, hue, [], BUSINESS_TONE),
  ready: true,
}

document.title = 'palette-probe-ready'
