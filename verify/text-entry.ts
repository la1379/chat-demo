/**
 * 改文字模块的验证页（不进构建产物）。
 *
 * 要验的是三件事，缺一不可：
 *   1. 能正确读出每页每段的文字（多 run 段落要拼成一句）
 *   2. 改完能写回，且**其他页逐字节不变**
 *   3. 改后的字号/颜色/字体与原文一致
 *
 * 用真文件跑：她的 V4 那份 11 页年终汇报。
 */
import { readDeckText, applyTextEdits } from '../src/services/pptx/textEdit.js'
import { matchSegment, normalize, readingOrder } from '../src/services/pptx/textMatch.js'

declare global {
  interface Window {
    __text: {
      read: (b64: string) => unknown
      apply: (b64: string, edits: unknown) => Promise<unknown>
      match: (slides: unknown, slide: number, caught: string[]) => unknown
      order: (segments: unknown) => unknown
      normalize: (s: string) => string
      toB64: (u8: Uint8Array) => string
      fromB64: (s: string) => Uint8Array<ArrayBuffer>
      ready: true
    }
  }
}

const toB64 = (u8: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < u8.length; i += 1) {
    s += String.fromCharCode(u8[i])
  }
  return btoa(s)
}

const fromB64 = (b64: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i)
  }
  return out as Uint8Array<ArrayBuffer>
}

window.__text = {
  read: (b64) => readDeckText(fromB64(b64)),
  apply: async (b64, edits) => {
    const r = applyTextEdits(fromB64(b64), edits as never)
    return {
      data: toB64(r.data),
      applied: r.applied,
      skipped: r.skipped,
    }
  },
  toB64,
  fromB64,
  match: (slides, slide, caught) => matchSegment(slides as never, slide, caught),
  order: (segments) => readingOrder(segments as never),
  normalize,
  ready: true,
}

document.title = 'text-edit-probe-ready'
