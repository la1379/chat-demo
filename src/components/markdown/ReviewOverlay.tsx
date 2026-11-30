import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import styles from './ReviewOverlay.module.css'

/** 批注台里一页的数据：SVG 的 data URL + 名字 */
export type ReviewPage = { title: string; kind: 'doc'; src: string; name: string; svg?: string }

/** 批注台导出的结果（结构来自 interaction-review） */
export type ReviewResult = {
  kind: 'canvas'
  pages?: {
    page: number
    name?: string
    note?: string
    summary?: string
    annotations?: { type: 'rect' | 'element'; x?: number; y?: number; w?: number; h?: number; selector?: string; text?: string; comment: string }[]
  }[]
  annotations?: { type: 'rect' | 'element'; x?: number; y?: number; w?: number; h?: number; selector?: string; text?: string; comment: string }[]
  summary?: string
}

/**
 * 把 interaction-review 的画面批注台嵌成本应用的一个浮层。
 *
 * 为什么用 iframe 而不是把它的 HTML 拆进 React：
 *   它是 1500 行的独立页面（框选、缩放、平移、本地存档都在里面），
 *   拆进 React 等于重写一遍，而它已经测过 180 项断言。
 *
 * 为什么不需要本地服务器：
 *   原版靠 `fetch('/data')` 和 `fetch('/result')` 与 node 服务通信。
 *   我们给它打了两个补丁：`window.__REVIEW_DATA__` 注入数据、
 *   结果用 postMessage 回传给 React —— 纯静态网页也能跑。
 */
export const ReviewOverlay = ({
  open,
  pages,
  title,
  onClose,
  onResult,
}: {
  open: boolean
  pages: ReviewPage[]
  title: string
  onClose: () => void
  onResult: (r: ReviewResult) => void
}) => {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)
  const pagesRef = useRef(pages)
  pagesRef.current = pages

  // 监听 iframe 的消息：就绪后把数据推过去，收到结果就交给宿主
  useEffect(() => {
    if (!open) {
      setReady(false)
      return
    }
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; payload?: unknown } | null
      if (!data?.type) {
        return
      }
      if (data.type === 'ir:ready') {
        setReady(true)
        frameRef.current?.contentWindow?.postMessage(
          { type: 'ir:data', payload: { kind: 'canvas', title, pages: pagesRef.current, multi: true } },
          '*'
        )
      } else if (data.type === 'ir:result') {
        onResult(data.payload as ReviewResult)
        onClose()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [open, title, onResult, onClose])

  // 数据变化时（例如换了另一份 deck）重新推一次
  useEffect(() => {
    if (open && ready) {
      frameRef.current?.contentWindow?.postMessage(
        { type: 'ir:data', payload: { kind: 'canvas', title, pages, multi: true } },
        '*'
      )
    }
  }, [open, ready, pages, title])

  const close = useCallback(() => onClose(), [onClose])

  if (!open) {
    return null
  }

  return createPortal(
    <div className={styles.mask} role="presentation">
      <div className={styles.panel} role="dialog" aria-modal="true" aria-label={title}>
        <header className={styles.header}>
          <span className={styles.title}>{title}</span>
          <span className={styles.hint}>在页面上框选或点元素，写下意见；改完点「发回给 AI」</span>
          <span className={styles.spacer} />
          <IconButton icon={<IconCloseOutline16 />} tooltip="关闭" onClick={close} />
        </header>
        {pages.length === 0 ? (
          <div className={styles.empty}>没有可批注的页面</div>
        ) : (
          <iframe
            ref={frameRef}
            className={styles.frame}
            src="./review/canvas-review.html"
            title="PPT 批注台"
          />
        )}
      </div>
    </div>,
    document.body
  )
}
