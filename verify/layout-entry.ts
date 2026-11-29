/**
 * 版式移植的等价性验证（不进构建产物）。
 *
 * 目的：确认浏览器端 `layout.ts` 与 Python 端 `render_json.py` 对**同一份 JSON**
 * 算出同一组矩形。两边的实现是各写一遍的，只要有一处判断不同（舍入、行高系数、
 * 标签顺序），同一份 JSON 就会在服务端和网页里排出两种版式。
 *
 * 做法：
 *   1. Python 侧跑 `render_json.py --plan-only` 输出 JSON
 *   2. 本页把同一份 JSON 喂给浏览器的 planDeck
 *   3. 逐页逐模块对比 x/y/w/h，差超过容差就报出来
 *
 * 用法：
 *   python -X utf8 ../../../../../.agents/skills/ppt-architect/scripts/render_json.py \
 *     ref.json --plan-only > verify/plan_py.json
 *   然后打开 verify/dist-layout/index.html，页面上会显示对比结果
 */
import { planDeck } from '../src/services/office/layout.js'
import { getTheme } from '../src/services/office/theme.js'
import { parseDeckSpec } from '../src/services/office/spec.js'

type PlacedMod = { x: number; y: number; w: number; h: number; layout?: string; title?: string }
type PyPlan = {
  pages: { page: number; modules: PlacedMod[] }[]
  font_sizes: Record<string, number>
}

const TOL = 0.02 // 英寸。小于这个数视为同值（两端浮点与舍入方式不同）

const main = document.getElementById('root') as HTMLElement

const row = (label: string, a: number, b: number): HTMLTableRowElement => {
  const tr = document.createElement('tr')
  const diff = Math.abs(a - b)
  const ok = diff <= TOL
  tr.innerHTML =
    `<td>${label}</td><td>${a.toFixed(3)}</td><td>${b.toFixed(3)}</td>` +
    `<td style="color:${ok ? '#15803d' : '#b91c1c'};font-weight:600">` +
    `${diff <= 0.0005 ? '=' : diff.toFixed(3)}${ok ? '' : ' ✗'}</td>`
  return tr
}

// file:// 下 fetch 会被 CORS 挡掉，所以输入由 run_layout_parity.py 内联成全局变量
const run = async (): Promise<void> => {
  const injected = (window as unknown as { __LAYOUT_PARITY__?: { py: PyPlan; deck: unknown } })
    .__LAYOUT_PARITY__
  if (!injected) {
    main.innerHTML =
      '<pre style="color:#b91c1c">没有注入数据。请用 python -X utf8 verify/run_layout_parity.py 跑。</pre>'
    return
  }
  const py = injected.py
  const deckJson = injected.deck

  const deck = parseDeckSpec(JSON.stringify(deckJson))
  if (!deck) {
    main.innerHTML = '<pre style="color:#b91c1c">浏览器端 parseDeckSpec 返回 null（解析失败）</pre>'
    return
  }

  const T = getTheme(deck.theme, deck.scale)
  let js: ReturnType<typeof planDeck>
  try {
    js = planDeck(deck, T)
  } catch (error) {
    main.innerHTML = `<pre style="color:#b91c1c">浏览器端 planDeck 抛错：\n${
      error instanceof Error ? error.message : String(error)
    }</pre>`
    return
  }

  const sections: string[] = []
  let fails = 0
  let checks = 0

  // 字号
  const fsRows: string[] = []
  const FONT_KEYS: [string, string][] = [
    ['cover_title', 'coverTitle'], ['title', 'title'], ['module', 'module'],
    ['body', 'body'], ['desc', 'desc'], ['tag', 'tag'], ['num', 'num'],
    ['num_label', 'numLabel'], ['floor', 'floor'],
  ]
  for (const [pyKey, jsKey] of FONT_KEYS) {
    const a = py.font_sizes?.[pyKey]
    const b = T.font[jsKey as keyof typeof T.font]
    checks += 1
    const ok = a === b
    if (!ok) {
      fails += 1
    }
    fsRows.push(
      `<tr><td>${pyKey}</td><td>${a ?? '—'}</td><td>${b}</td>` +
        `<td style="color:${ok ? '#15803d' : '#b91c1c'};font-weight:600">${ok ? '=' : '✗'}</td></tr>`
    )
  }
  sections.push(
    `<h2>字号阶梯</h2><table><thead><tr><th>键</th><th>Python</th><th>浏览器</th><th>差</th></tr></thead>` +
      `<tbody>${fsRows.join('')}</tbody></table>`
  )

  // 逐页逐模块
  const jsByPage = new Map(js.plans.map((p) => [p.page, p]))
  for (const pyPage of py.pages ?? []) {
    const jsPage = jsByPage.get(pyPage.page)
    if (!jsPage) {
      sections.push(`<h2>第 ${pyPage.page} 页</h2><p style="color:#b91c1c">浏览器端没有这一页</p>`)
      fails += 1
      continue
    }
    if (pyPage.modules.length !== jsPage.modules.length) {
      sections.push(
        `<h2>第 ${pyPage.page} 页</h2><p style="color:#b91c1c">模块数不同：` +
          `Python ${pyPage.modules.length} / 浏览器 ${jsPage.modules.length}</p>`
      )
      fails += 1
      continue
    }
    const body: string[] = []
    pyPage.modules.forEach((pm, i) => {
      const jm = jsPage.modules[i]
      const name = `#${i + 1} ${pm.title || pm.layout || ''}`
      for (const key of ['x', 'y', 'w', 'h'] as const) {
        checks += 1
        const a = pm[key]
        const b = jm[key]
        if (Math.abs(a - b) > TOL) {
          fails += 1
        }
        const tr = row(`${name} · ${key}`, a, b)
        body.push(tr.outerHTML)
      }
    })
    sections.push(
      `<h2>第 ${pyPage.page} 页</h2><table>` +
        `<thead><tr><th>模块 · 字段</th><th>Python</th><th>浏览器</th><th>差</th></tr></thead>` +
        `<tbody>${body.join('')}</tbody></table>`
    )
  }

  // 警告也要对比
  const pyWarnings = (py as unknown as { warnings?: string[] }).warnings ?? []
  sections.push(
    `<h2>警告</h2>` +
      `<p>Python：${pyWarnings.length ? pyWarnings.map((w) => `· ${w}`).join('<br>') : '无'}</p>` +
      `<p>浏览器：${js.warnings.length ? js.warnings.map((w) => `· ${w}`).join('<br>') : '无'}</p>`
  )

  const verdict =
    fails === 0
      ? `<p style="font-size:20px;color:#15803d;font-weight:700">✓ 两端一致（${checks} 项对比，容差 ${TOL} in）</p>`
      : `<p style="font-size:20px;color:#b91c1c;font-weight:700">✗ ${fails} / ${checks} 项不一致</p>`

  main.innerHTML =
    `<style>
       body{font-family:"Microsoft YaHei",system-ui,sans-serif;margin:24px;color:#111}
       table{border-collapse:collapse;margin:8px 0 24px}
       th,td{border:1px solid #ddd;padding:4px 10px;font-size:13px;text-align:left}
       th{background:#f4f4f4}
       h2{font-size:15px;margin:20px 0 6px}
     </style>` + verdict + sections.join('')
}

void run()
