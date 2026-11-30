import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { SlideView } from './SlideView.js'
import type { PagePreview } from '../../services/office/preview.js'
import styles from './SlideMarkup.module.css'

/** 一条批注：在某一页的某个矩形区域上写的一句话 */
export type Markup = {
  /** 页号（1 起，对应 PagePreview.page） */
  page: number
  /** 左上角与宽高，单位是**画布像素**（与 SlideView 的 width/height 同一坐标系） */
  x: number
  y: number
  w: number
  h: number
  comment: string
  /** 框里被圈住的文字（可选，方便我定位是哪一段） */
  texts?: string[]
}

/**
 * 幻灯片批注台（纯 React 版）。
 *
 * 为什么不直接嵌 interaction-review：
 *   它靠 `fetch('/data')` 与 `<iframe src="/page/N/doc">` 从 node 服务取页面，
 *   而 target 用户在公司域内、装不了任何软件，只能开浏览器 —— 纯静态页面
 *   没有那些接口，劫持 fetch 也拦不住 iframe/img 的原生请求。
 *
 * 这里只做她要的那一件事：**在页面上拖一个框，写一句「这里要改什么」**。
 * 点元素那种精确交互是调试用的，她不会去理解 CSS selector。
 */
export const SlideMarkup = ({
  open,
  pages,
  title,
  onClose,
  onExport,
}: {
  open: boolean
  pages: PagePreview[]
  title: string
  onClose: () => void
  onExport: (marks: Markup[]) => void
}) => {
  const [index, setIndex] = useState(0)
  const [marks, setMarks] = useState<Markup[]>([])
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [pending, setPending] = useState<Markup | null>(null)
  const [draft, setDraft] = useState('')
  const stageRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)

  const page = pages[index]

  // 自适应缩放：画布宽度撑满容器（留 48px 边距）
  useEffect(() => {
    if (!open || !page) {
      return
    }
    const fit = () => {
      const holder = stageRef.current
      if (!holder) {
        return
      }
      const availW = holder.clientWidth - 48
      const availH = holder.clientHeight - 48
      setScale(Math.max(0.2, Math.min(availW / page.width, availH / page.height, 1.6)))
    }
    fit()
    const ro = new ResizeObserver(fit)
    if (stageRef.current) {
      ro.observe(stageRef.current)
    }
    return () => ro.disconnect()
  }, [open, page])

  /* ---------------- 拖框 ---------------- */

  const relPoint = useCallback((e: React.MouseEvent): { x: number; y: number } | null => {
    const inner = stageRef.current?.querySelector('[data-canvas]') as HTMLElement | null
    if (!inner) {
      return null
    }
    const r = inner.getBoundingClientRect()
    // 换算回未缩放的画布坐标
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale }
  }, [scale])

  const onDown = (e: React.MouseEvent) => {
    if (e.button !== 0) {
      return
    }
    const p = relPoint(e)
    if (!p) {
      return
    }
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
  }

  const onMove = (e: React.MouseEvent) => {
    if (!drag) {
      return
    }
    const p = relPoint(e)
    if (!p) {
      return
    }
    setDrag({ ...drag, x1: p.x, y1: p.y })
  }

  const onUp = () => {
    if (!drag || !page) {
      setDrag(null)
      return
    }
    const x = Math.min(drag.x0, drag.x1)
    const y = Math.min(drag.y0, drag.y1)
    const w = Math.abs(drag.x1 - drag.x0)
    const h = Math.abs(drag.y1 - drag.y0)
    setDrag(null)
    // 太小的框当成误触
    if (w < 8 || h < 8) {
      return
    }
    // 把框里被圈住的文字找出来（按元素中心点是否落在框内）
    const texts = page.els
      .filter((el) => {
        if (!el.text) {
          return false
        }
        const sx = page.width / 13.333
        const sy = page.height / 7.5
        const cx = (el.x + el.w / 2) * sx
        const cy = (el.y + el.h / 2) * sy
        return cx >= x && cx <= x + w && cy >= y && cy <= y + h
      })
      .map((el) => (el.text ?? '').slice(0, 40))

    setPending({ page: page.page, x, y, w, h, comment: '', texts })
    setDraft('')
  }

  const commitPending = () => {
    if (!pending || !draft.trim()) {
      setPending(null)
      return
    }
    setMarks((m) => [...m, { ...pending, comment: draft.trim() }])
    setPending(null)
    setDraft('')
  }

  const removeMark = (i: number) => setMarks((m) => m.filter((_, k) => k !== i))

  /* ---------------- 渲染 ---------------- */

  if (!open || !page) {
    return null
  }

  const boxOf = drag
    ? {
        x: Math.min(drag.x0, drag.x1),
        y: Math.min(drag.y0, drag.y1),
        w: Math.abs(drag.x1 - drag.x0),
        h: Math.abs(drag.y1 - drag.y0),
      }
    : null

  const pageMarks = marks.filter((m) => m.page === page.page)

  return createPortal(
    <div className={styles.mask} role="presentation">
      <div className={styles.panel} role="dialog" aria-modal="true" aria-label={`${title} · 标记修改`}>
        <header className={styles.header}>
          <span className={styles.title}>{title}</span>
          <span className={styles.hint}>在页面上拖出一个框，写这里要改什么</span>
          <span className={styles.spacer} />
          <span className={styles.count}>{marks.length} 条</span>
          <button
            type="button"
            className={styles.primary}
            disabled={marks.length === 0}
            onClick={() => {
              onExport(marks)
              onClose()
            }}
          >
            导出意见
          </button>
          <IconButton icon={<IconCloseOutline16 />} tooltip="关闭" onClick={onClose} />
        </header>

        <div className={styles.body}>
          {/* 左侧：页列表 + 已标记条目 */}
          <aside className={styles.side}>
            <div className={styles.pageList}>
              {pages.map((p, i) => (
                <button
                  key={p.page}
                  type="button"
                  className={i === index ? `${styles.pageBtn} ${styles.pageBtnActive}` : styles.pageBtn}
                  onClick={() => {
                    setIndex(i)
                    setPending(null)
                  }}
                >
                  第 {p.page} 页
                  {marks.some((m) => m.page === p.page) ? (
                    <span className={styles.dot}>{marks.filter((m) => m.page === p.page).length}</span>
                  ) : null}
                </button>
              ))}
            </div>
            <div className={styles.markList}>
              {marks.length === 0 ? (
                <p className={styles.empty}>还没有意见。在右边的页面上拖一个框试试。</p>
              ) : (
                marks.map((m, i) => (
                  <div key={i} className={styles.markItem}>
                    <span className={styles.markPage}>第 {m.page} 页</span>
                    <span className={styles.markText}>{m.comment}</span>
                    <button
                      type="button"
                      className={styles.del}
                      onClick={() => removeMark(i)}
                      aria-label="删除这条"
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
          </aside>

          {/* 右侧：画布 + 框选层 */}
          <div
            ref={stageRef}
            className={styles.stage}
            onMouseDown={onDown}
            onMouseMove={onMove}
            onMouseUp={onUp}
            onMouseLeave={onUp}
            role="presentation"
          >
            <div data-canvas style={{ position: 'relative' }}>
              <SlideView
                els={page.els}
                width={page.width}
                height={page.height}
                scale={scale}
                label={`第 ${page.page} 页`}
              />
              {/* 已有的批注框 */}
              {pageMarks.map((m, i) => (
                <span
                  key={i}
                  className={styles.markBox}
                  style={{
                    left: m.x * scale,
                    top: m.y * scale,
                    width: m.w * scale,
                    height: m.h * scale,
                  }}
                >
                  <span className={styles.markNo}>{marks.indexOf(m) + 1}</span>
                </span>
              ))}
              {/* 正在拖的框 */}
              {boxOf ? (
                <span
                  className={styles.dragBox}
                  style={{
                    left: boxOf.x * scale,
                    top: boxOf.y * scale,
                    width: boxOf.w * scale,
                    height: boxOf.h * scale,
                  }}
                />
              ) : null}
              {/* 待填意见时，把刚拖出来的框也画出来（松手后虚线会消失，
                  不画的话用户不知道自己框了哪） */}
              {pending ? (
                <span
                  className={styles.markBox}
                  style={{
                    left: pending.x * scale,
                    top: pending.y * scale,
                    width: pending.w * scale,
                    height: pending.h * scale,
                  }}
                />
              ) : null}
              {pending ? (
                <div
                  className={styles.editor}
                  style={{
                    left: Math.min(pending.x * scale, page.width * scale - 280),
                    top: Math.min((pending.y + pending.h) * scale + 8, page.height * scale - 120),
                  }}
                >
                  <textarea
                    autoFocus
                    className={styles.input}
                    placeholder="这里要改什么？（例如：标题改成结论句 / 这块太空 / 数字太小）"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        commitPending()
                      } else if (e.key === 'Escape') {
                        setPending(null)
                      }
                    }}
                  />
                  {pending.texts && pending.texts.length > 0 ? (
                    <p className={styles.caught}>框住的文字：{pending.texts.slice(0, 3).join(' / ')}</p>
                  ) : null}
                  <div className={styles.editorActions}>
                    <button type="button" className={styles.ghost} onClick={() => setPending(null)}>
                      取消
                    </button>
                    <button type="button" className={styles.primary} onClick={commitPending} disabled={!draft.trim()}>
                      添加
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
