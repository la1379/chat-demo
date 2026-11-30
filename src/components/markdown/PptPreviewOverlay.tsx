import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getTheme } from '../../services/office/theme.js'
import { fitDeck } from '../../services/office/deck.js'
import { buildPreview } from '../../services/office/preview.js'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { SlideView } from './SlideView.js'
import {
  closePptPreview,
  setPptPreviewIndex,
  usePptPreview,
} from './pptPreviewState.js'
import styles from './PptPreviewOverlay.module.css'

/** 缩略图缩放：原始画布 800px 宽 → 缩略图 192px */
const THUMB_SCALE = 0.26

/**
 * PPT 预览浮窗：占大半屏、左侧缩略图列、右侧大图、可全屏。
 *
 * 为什么是浮窗不是卡片内联：13.333×7.5 的版面塞进对话列只能缩到 800px 宽，
 * 页眉右侧会被裁掉，也没法放大看细节。
 *
 * 为什么不用 Modal 组件：Modal 是居中对话框（固定宽度、有标题栏），
 * 这里要的是「几乎占满屏幕、自己控制布局」的浮层。用 portal + useDismiss
 * 复用同样的关闭语义（点遮罩 / Esc），但不套 Modal 的壳。
 */
export const PptPreviewOverlay = () => {
  const { open, deck, title, index } = usePptPreview()
  const panelRef = useRef<HTMLDivElement>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [zoom, setZoom] = useState(1)

  const close = useCallback(() => {
    closePptPreview()
    setFullscreen(false)
  }, [])

  /*
   * 打开后的一小段时间内忽略「点外部」。
   *
   * 单纯用 setTimeout(0) 不可靠：打开浮窗的那次点击可能还在冒泡，或者同一帧里
   * 有第二个 mousedown（比如 touchend 派生的合成点击），浮窗会一闪就没。
   * 改成按时间窗判断 —— 打开后 350ms 内的 mousedown 一律不当成「点外部」。
   */
  const openedAt = useRef(0)
  useEffect(() => {
    if (open) {
      openedAt.current = Date.now()
    }
  }, [open])

  /*
   * 关闭：只认「点在遮罩空白处」或 Esc。
   *
   * 不用 useDismiss 的原因：它在 document 上监听 pointerdown，而浮窗是被
   * 「预览」按钮的那一次点击打开的 —— 同一个事件还在冒泡途中，面板尚未挂载完，
   * 会被判成「点在外部」立刻自我关闭（实测浮窗一闪就没）。这里改成
   * 只在遮罩自己身上判 target === currentTarget，天然不会误伤。
   */
  useEffect(() => {
    if (!open) {
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, close])

  // 键盘翻页
  useEffect(() => {
    if (!open || !deck?.pages?.length) {
      return
    }
    const total = deck.pages.length
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === ' ') {
        event.preventDefault()
        setPptPreviewIndex(Math.min(total - 1, usePptPreview.getState().index + 1))
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault()
        setPptPreviewIndex(Math.max(0, usePptPreview.getState().index - 1))
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, deck])

  const result = useMemo(() => {
    if (!deck?.pages?.length) {
      return { ok: false as const, error: '这份文件没有可预览的页面' }
    }
    try {
      const fitted = fitDeck(deck, getTheme(deck.theme, deck.scale))
      /*
       * planDeck 只规划 content / closing 页（封面与章节页是固定构图，不参与
       * 余量分配）。预览要显示**全部**页面，所以封面/章节页单独补进来，
       * 按原始页序合并 —— 否则她看到「2 页」而实际下载下来是 3 页。
       */
      const extras = (deck.pages ?? [])
        .filter((p) => p.type === 'cover' || p.type === 'section')
        .map((p) => {
          const page = {
            page: p.page ?? 0,
            type: p.type ?? 'content',
            title: p.title || (p.titleLines ?? []).join(' / '),
            titleLines: p.titleLines,
            claim: p.claim,
            subtitle: p.subtitle,
            section: p.section ?? '',
            modules: [],
            strip: null,
            stripY: null,
            slack: 0,
            notes: p.notes ?? '',
          }
          return { ...buildPreview([page], deck.theme)[0], source: p }
        })
      const slides = [...extras.map(({ source, ...rest }) => ({ ...rest, source })), ...buildPreview(fitted.plans.plans, deck.theme)]
        .sort((a, b) => a.page - b.page)
      return { ok: true as const, slides, notes: fitted.notes }
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
    }
  }, [deck])

  if (!open) {
    return null
  }

  const safeIndex = Math.min(Math.max(0, index), (deck?.pages?.length ?? 1) - 1)

  return createPortal(
    <div
      className={styles.mask}
      role="presentation"
      onMouseDown={(event) => {
        if (Date.now() - openedAt.current < 350) {
          return
        }
        if (event.target === event.currentTarget) {
          close()
        }
      }}
    >
      <div
        ref={panelRef}
        className={fullscreen ? `${styles.panel} ${styles.fullscreen}` : styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label={title || '演示文稿预览'}
      >
        <header className={styles.header}>
          <span className={styles.title}>{title || '演示文稿'}</span>
          <span className={styles.meta}>
            {result.ok ? `${result.slides.length} 页` : ''}
          </span>
          <span className={styles.spacer} />
          {result.ok && result.slides.length > 1 ? (
            <div className={styles.pager}>
              <button
                type="button"
                className={styles.pagerBtn}
                disabled={safeIndex <= 0}
                onClick={() => setPptPreviewIndex(safeIndex - 1)}
                aria-label="上一页"
              >
                ←
              </button>
              <span className={styles.pagerText}>
                {safeIndex + 1} / {result.slides.length}
              </span>
              <button
                type="button"
                className={styles.pagerBtn}
                disabled={safeIndex >= result.slides.length - 1}
                onClick={() => setPptPreviewIndex(safeIndex + 1)}
                aria-label="下一页"
              >
                →
              </button>
            </div>
          ) : null}
          <div className={styles.zoom}>
            <button
              type="button"
              className={styles.pagerBtn}
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
              aria-label="缩小"
            >
              −
            </button>
            <span className={styles.pagerText}>{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className={styles.pagerBtn}
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.1).toFixed(2))))}
              aria-label="放大"
            >
              +
            </button>
          </div>
          <button
            type="button"
            className={styles.pagerBtn}
            onClick={() => setFullscreen((v) => !v)}
            aria-label={fullscreen ? '退出全屏' : '全屏'}
          >
            {fullscreen ? '⤡' : '⤢'}
          </button>
          <IconButton icon={<IconCloseOutline16 />} tooltip="关闭" onClick={close} />
        </header>

        {result.ok ? (
          <div className={styles.body}>
            <nav className={styles.thumbs} aria-label="页面列表">
              {result.slides.map((pg, i) => (
                <button
                  key={pg.page}
                  type="button"
                  className={i === safeIndex ? `${styles.thumb} ${styles.thumbActive}` : styles.thumb}
                  onClick={() => setPptPreviewIndex(i)}
                  aria-label={`第 ${i + 1} 页：${pg.title || '无标题'}`}
                  aria-current={i === safeIndex}
                >
                  <SlideView
                    els={pg.els}
                    width={pg.width}
                    height={pg.height}
                    scale={THUMB_SCALE}
                    label={`第 ${i + 1} 页缩略图`}
                  />
                  <span className={styles.thumbNo}>{i + 1}</span>
                </button>
              ))}
            </nav>
            <div className={styles.stage}>
              {result.slides[safeIndex] ? (
                <SlideView
                  key={safeIndex}
                  els={result.slides[safeIndex].els}
                  width={result.slides[safeIndex].width}
                  height={result.slides[safeIndex].height}
                  scale={zoom}
                  label={`第 ${safeIndex + 1} 页`}
                />
              ) : null}
            </div>
          </div>
        ) : (
          <div className={styles.failure}>
            <strong>这份文件没能生成预览</strong>
            <span>{result.error}</span>
            <span className={styles.failureHint}>
              预览和下载走的是同一条排版路径，所以下载也会得到同样的结果。
              按上面提示删减内容，或改成两页，再试一次。
            </span>
          </div>
        )}

        {result.ok && result.notes.length > 0 ? (
          <footer className={styles.notes}>
            {/*
              精简说明要明确标出「内容被删过」—— 否则她看到成稿跟模型描述的不一样，
              会以为是自己记错了。同时给出唯一可行的动作：重新生成。
            */}
            <span className={styles.notesTitle}>
              这份内容超出了单页容量，系统自动删减了以下部分（不影响下载）：
            </span>
            {result.notes.map((n, i) => (
              <span key={i}>· {n}</span>
            ))}
            <span className={styles.notesHint}>
              想要完整内容，可以让它重新生成一份 —— 它现在会按页面容量来写，
              不会被删。
            </span>
          </footer>
        ) : null}
      </div>
    </div>,
    document.body
  )
}
