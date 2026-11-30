/**
 * 解析层探针（不进构建产物）。
 *
 * 解析层是纯函数，但跑在浏览器里才能复用 esbuild 的编译与 fetch 环境；
 * 这里把 parseDeckSpec 暴露到 window，由 run_spec_check.py 喂用例。
 */
import { parseDeckSpec } from '../src/services/office/spec.js'
import { planDeck, FitError } from '../src/services/office/layout.js'
import { getTheme } from '../src/services/office/theme.js'
import { fitDeck } from '../src/services/office/deck.js'

declare global {
  interface Window {
    __spec: {
      parse: (json: string) => unknown
      plan: (json: string) => unknown
      fit: (json: string) => unknown
      ready: true
    }
  }
}

window.__spec = {
  parse: (json) => {
    const d = parseDeckSpec(json)
    if (!d) return { ok: false }
    return {
      ok: true,
      pages: (d.pages ?? []).map((p) => ({
        page: p.page,
        type: p.type,
        modules: (p.modules ?? []).map((m) => ({
          layout: m.layout,
          headers: m.headers,
          rowCount: m.rows?.length ?? 0,
          rows: m.rows,
        })),
      })),
    }
  },
  plan: (json) => {
    const d = parseDeckSpec(json)
    if (!d) return { ok: false }
    try {
      const r = planDeck(d, getTheme(d.theme, d.scale))
      return { ok: true, pages: r.plans.length, warnings: r.warnings }
    } catch (e) {
      return { ok: false, error: e instanceof FitError ? e.message : String(e) }
    }
  },
  fit: (json) => {
    const d = parseDeckSpec(json)
    if (!d) return { ok: false }
    try {
      const r = fitDeck(d, getTheme(d.theme, d.scale))
      return { ok: true, pages: r.plans.plans.length, notes: r.notes }
    } catch (e) {
      return { ok: false, error: e instanceof FitError ? e.message : String(e) }
    }
  },
  ready: true,
}

document.title = 'spec-probe-ready'
