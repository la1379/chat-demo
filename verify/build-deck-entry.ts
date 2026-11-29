/**
 * 生成真品验证页：把一份 JSON 大纲在浏览器里跑成 pptx 并下载。
 *
 * 为什么需要它：`run_deck_check.py` 验的是「浏览器产出的 pptx 能不能被 PowerPoint
 * 打开」。但浏览器里的 pptx 只能在浏览器里生成（PptxGenJS 是纯前端库），
 * 所以先在这里点一下下载，再用 python 验产物。
 *
 * 用法：
 *   python -X utf8 verify/run_build_deck.py [ref.json]
 *   脚本会构建、开页面、自动点下载，把 pptx 落到 verify/dist-build/
 */
import { buildDeck } from '../src/services/office/deck.js'
import { parseDeckSpec } from '../src/services/office/spec.js'

type Injected = { deck: unknown }
type WindowWithDeck = Window & { __BUILD_DECK__?: Injected }

const main = document.getElementById('root') as HTMLElement

const show = (html: string): void => {
  main.innerHTML = html
}

const run = async (): Promise<void> => {
  const injected = (window as WindowWithDeck).__BUILD_DECK__
  if (!injected) {
    show('<pre style="color:#b91c1c">没有注入数据。用 python -X utf8 verify/run_build_deck.py 跑。</pre>')
    return
  }
  const deck = parseDeckSpec(JSON.stringify(injected.deck))
  if (!deck) {
    show('<pre style="color:#b91c1c">parseDeckSpec 返回 null</pre>')
    return
  }
  show('<p>正在生成…</p>')
  try {
    const result = await buildDeck(deck)
    const url = URL.createObjectURL(result.blob)
    const a = document.createElement('a')
    a.href = url
    a.download = result.filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    // 给 playwright 一个明确的完成信号
    const warnHtml = result.warnings.length
      ? `<ul>${result.warnings.map((w) => `<li>${w}</li>`).join('')}</ul>`
      : '<p style="color:#15803d">无警告</p>'
    show(
      `<p style="color:#15803d;font-size:18px">__DONE__ ${result.filename}</p>` +
        `<p>页数 ${result.pages.length}</p>${warnHtml}` +
        `<p style="font-size:12px;color:#666">${result.pages
          .map((p) => `P${p.page}: ` + p.modules.map((m) => `${m.spec.layout ?? 'text'}`).join(','))
          .join('<br>')}</p>`
    )
  } catch (error) {
    show(`<pre style="color:#b91c1c;white-space:pre-wrap">生成失败：\n${
      error instanceof Error ? error.message : String(error)
    }</pre>`)
  }
}

void run()
