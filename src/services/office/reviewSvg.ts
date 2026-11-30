/**
 * 把 `preview.ts` 的版面元素转成 SVG。
 *
 * 为什么需要 SVG 而不是 PNG：
 *   批注台（interaction-review）在 SVG 上能**点元素**，返回的是 CSS selector，
 *   比框选坐标精确得多 —— 框选只能说「这块大概不对」，点元素能直接指到
 *   「这个 <text> 元素」。而点元素的前提是页面本身是 SVG/DOM，不是位图。
 *
 * 为什么坐标用「原始像素」而不是英寸：
 *   批注台导出的坐标是画面原始像素，我们会用这个尺寸反查。用 800×450
 *   这个固定画布方便与 `PREVIEW_SCALE` 对齐。
 */
import type { PagePreview } from './preview.js'

const esc = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const fillOf = (hex: string | undefined, fallback = 'none'): string =>
  hex ? `#${hex.replace(/^#/, '')}` : fallback

/** 单页 → SVG 字符串 */
export const pageToSvg = (page: PagePreview): string => {
  const { width: W, height: H } = page
  // preview.ts 里的 x/y 是英寸乘以 13.333/7.5 算出来的像素，这里按同一比例还原
  const sx = W / 13.333
  const sy = H / 7.5

  const parts: string[] = []
  for (const el of page.els) {
    const x = el.x * sx
    const y = el.y * sy
    const w = Math.max(0, el.w * sx)
    const h = Math.max(0, el.h * sy)

    if (el.type === 'rect') {
      const r = (el.radius ?? 0) * sx
      parts.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}"` +
          ` rx="${r.toFixed(1)}" ry="${r.toFixed(1)}"` +
          ` fill="${fillOf(el.fill)}"` +
          (el.stroke ? ` stroke="${fillOf(el.stroke)}" stroke-width="1"` : '') +
          `/>`
      )
    } else {
      const size = el.size ?? 14
      const anchor = el.align === 'center' ? 'middle' : el.align === 'right' ? 'end' : 'start'
      const tx = el.align === 'center' ? x + w / 2 : el.align === 'right' ? x + w : x
      // 简单折行：按字符宽度估（与浏览器实际渲染会有差异，但批注只需要看得清）
      const charsPerLine = Math.max(1, Math.floor(w / (size * 0.95)))
      const text = el.text ?? ''
      const lines: string[] = []
      for (let i = 0; i < text.length; i += charsPerLine) {
        lines.push(text.slice(i, i + charsPerLine))
      }
      const lineH = size * 1.3
      const totalH = lines.length * lineH
      const startY =
        el.valign === 'middle'
          ? y + (h - totalH) / 2 + size
          : el.valign === 'bottom'
            ? y + h - totalH + size
            : y + size
      lines.forEach((ln, i) => {
        parts.push(
          `<text x="${tx.toFixed(1)}" y="${(startY + i * lineH).toFixed(1)}"` +
            ` font-family="Microsoft YaHei, Arial, sans-serif" font-size="${size}"` +
            ` fill="${fillOf(el.color, '#333')}"` +
            (el.bold ? ' font-weight="600"' : '') +
            ` text-anchor="${anchor}">${esc(ln)}</text>`
        )
      })
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<rect width="${W}" height="${H}" fill="${fillOf(page.els.find((e) => e.type === 'rect')?.fill, '#fff')}"/>` +
    parts.join('') +
    `</svg>`
  )
}

/** 整份 deck → 每页一个 SVG 的 data URL（批注台直接吃） */
export const deckToReviewPages = (
  pages: PagePreview[]
): { title: string; kind: 'doc'; src: string; svg: string; name: string }[] =>
  pages.map((pg, i) => {
    const svg = pageToSvg(pg)
    return {
      title: `第 ${pg.page} 页 ${pg.title || ''}`.trim(),
      kind: 'doc' as const,
      name: `${String(i + 1).padStart(2, '0')}_第${pg.page}页.svg`,
      // src 给缩略图/下载用；svg 给批注台内联渲染用（内联才能点元素）
      src: 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg))),
      svg,
    }
  })
