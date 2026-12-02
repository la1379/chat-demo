/**
 * 报表生成 P0 复现探针（不进构建产物）。
 *
 * 目的不是「再测一遍正常路径」，而是喂**畸形输入**看真实崩溃：
 *   1. columns 为空、rows 非空（模型少写表头）
 *   2. columns 非空、rows 为空（只有表头）
 *   3. 两者都空
 * 这三种在模型输出里都可能出现，而 project.md 记着「空表头 → 直接崩」。
 */
import { buildWorkbook } from '../src/services/office/workbook.js'

declare global {
  interface Window {
    __xlsxProbe: {
      run: (spec: unknown) => Promise<unknown>
      zipEntries: (b64: string) => Promise<string[]>
      ready: true
    }
  }
}

const toB64 = async (blob: Blob): Promise<string> => {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let s = ''
  for (let i = 0; i < buf.length; i += 1) {
    s += String.fromCharCode(buf[i])
  }
  return btoa(s)
}

window.__xlsxProbe = {
  run: async (spec) => {
    try {
      const { blob, filename } = buildWorkbook(spec as never)
      const data = await blob.arrayBuffer()
      // 不解析 xlsx，只回报「有没有产出、多大、文件名」——
      // 崩溃会在 throw 里，而损坏的文件要靠 run_xlsx_p0.py 那边用 Python 验
      return { ok: true, size: data.byteLength, filename, b64: await toB64(blob) }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      }
    }
  },
  zipEntries: async (b64) => {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i)
    }
    const { unzipSync } = await import('fflate')
    return Object.keys(unzipSync(out))
  },
  ready: true,
}

document.title = 'xlsx-p0-probe-ready'
