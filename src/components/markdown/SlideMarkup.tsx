import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { SlideView } from './SlideView.js'
import type { PagePreview } from '../../services/office/preview.js'
import { downloadBlob, toFileName } from '../../services/office/spec.js'
import {
  readDeckText,
  applyTextEdits,
  type SlideText,
  type TextEdit,
  type TextSegment,
} from '../../services/pptx/textEdit.js'
import { matchSegment, readingOrder, segmentsOfSlide } from '../../services/pptx/textMatch.js'
import styles from './SlideMarkup.module.css'

/** 批注台的一页：我们生成的版面、她截图上传的图、或从 pptx 里解出来的文字 */
export type MarkupPage =
  | { kind: 'layout'; page: number; title: string; els: PagePreview['els']; width: number; height: number }
  | { kind: 'image'; page: number; title: string; src: string; width: number; height: number }
  /** 没有截图时，把 pptx 每页的段落直接列出来 —— 改文字根本不需要看图 */
  | { kind: 'text'; page: number; title: string; segments: TextSegment[]; width: number; height: number }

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
  /**
   * 真正要写回文件的那一处。
   * 有它就能「下载改好的 PPT」；没有它就只是一条意见（靠对话让模型给建议）。
   */
  edit?: TextEdit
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
  initialDeck,
}: {
  open: boolean
  pages: MarkupPage[]
  title: string
  onClose: () => void
  onExport: (marks: Markup[]) => void
  /** 已经解析好的 pptx 内容（从生成的 FileCard 进来时用，省得她再传一次） */
  initialDeck?: { fileName: string; data: Uint8Array<ArrayBuffer>; slides: SlideText[] }
}) => {
  const [index, setIndex] = useState(0)
  const [marks, setMarks] = useState<Markup[]>([])
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [pending, setPending] = useState<Markup | null>(null)
  const [draft, setDraft] = useState('')
  /** 拖出来的框如果对应到了文件里的段落，就把原文和新文字填在这里 */
  const [pendingPick, setPendingPick] = useState<{ segment: TextSegment; to: string } | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  /*
   * 她拖进来的截图。为什么需要这个：
   *   纯静态网页没有渲染引擎，pptx 无法在浏览器里画出来。
   *   而她电脑上的 WPS/PowerPoint 渲染得比任何前端库都准 ——
   *   所以让她截图拖进来，等于把渲染外包给最合适的那一个软件。
   */
  const [dropped, setDropped] = useState<MarkupPage[]>([])
  const [dragOver, setDragOver] = useState(false)
  /*
   * 她的原始 pptx。截图只能用来指位置，改文件必须靠这份字节。
   * 没有它的时候仍然可以提意见（走对话），有它就可以直接下载改好的文件。
   */
  const [deck, setDeck] = useState<{ fileName: string; data: Uint8Array<ArrayBuffer>; slides: SlideText[] } | null>(
    initialDeck ?? null
  )

  // 从 FileCard 进来时 initialDeck 可能晚到（解析是异步的），到了一次就记住
  useEffect(() => {
    if (initialDeck) {
      setDeck(initialDeck)
    }
  }, [initialDeck])

  /*
   * 页面的来源有三条，取舍规则：
   *   1. 有截图 → 显示截图（能看、能拖框），**但文件仍然在后台参与匹配**
   *   2. 没截图但有文件 → 直接列段落，点一下就能改
   *   3. 我们生成的版面（FileCard 传进来）
   * 为什么截图和文件要共存：截图负责「指位置」，文件负责「改字节」。
   * 二者是互补的，不是二选一 —— 早先写成二选一，她一拖截图就没法改字了。
   */
  const deckPages = useMemo<MarkupPage[]>(
    () =>
      deck
        ? deck.slides
            .filter((s) => s.segments.length > 0)
            .map((s) => ({
              kind: 'text' as const,
              page: s.slide,
              title: `第 ${s.slide} 页 · ${s.segments.length} 段`,
              segments: s.segments,
              width: 960,
              height: 540,
            }))
        : [],
    [deck]
  )

  // 截图的页号按她的拖入顺序 1..N 编；文件里的页号也是 1..N，两者天然对齐
  const basePages = pages.length > 0 ? pages : dropped.length > 0 ? dropped : deckPages
  const allPages = basePages
  const page = allPages[index]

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

  /**
   * 把她拖进来的图片读成页面。
   *
   * 为什么要读 naturalWidth/Height：批注框的坐标必须落在**原始像素**上，
   * 否则窗口一缩放，框就跟内容对不上了。
   */
  const addImages = useCallback(async (files: File[]) => {
    const next: MarkupPage[] = []
    for (const f of files) {
      if (!f.type.startsWith('image/')) {
        continue
      }
      const url = URL.createObjectURL(f)
      const dim = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image()
        img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
        img.onerror = () => resolve({ w: 1600, h: 900 })
        img.src = url
      })
      next.push({
        kind: 'image',
        page: 0, // 下面统一重编号
        title: f.name.replace(/\.[^.]+$/, ''),
        src: url,
        width: dim.w,
        height: dim.h,
      })
    }
    if (next.length === 0) {
      return
    }
    setDropped((prev) => {
      const merged = [...prev, ...next]
      // 页号统一按顺序重排：她拖的顺序就是显示顺序。
      // 没有我们生成的版面时从 1 起 —— 与 pptx 里的页面顺序对得上
      const base = pages.length
      merged.forEach((p, i) => {
        p.page = base + i + 1
      })
      return merged
    })
    // 跳到第一张新图
    setIndex(pages.length)
  }, [pages.length])

  // Ctrl+V 粘贴图片（比拖拽更顺手：截图后直接按 Ctrl+V）
  useEffect(() => {
    if (!open) {
      return
    }
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
      if (files.length > 0) {
        e.preventDefault()
        void addImages(files)
      }
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [open, addImages])

  /**
   * 读她的 pptx。
   *
   * 失败必须说清楚是哪一步失败：加密文件、.ppt 老格式、损坏的 zip
   * 都会在 unzip 阶段抛不同的话。统一成「读取失败」她没法自己排查。
   */
  const loadDeck = useCallback(async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pptx')) {
      showToast('目前只支持 .pptx（.ppt 请先用 PowerPoint 另存为 .pptx）')
      return
    }
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      const slides = readDeckText(data)
      if (slides.length === 0) {
        showToast('这个文件里没有找到幻灯片文字（可能是纯图片版 PPT）')
        return
      }
      setDeck({ fileName: file.name, data, slides })
      setIndex(0)
      showToast(`读到了 ${slides.length} 页文字，左边点任意一段就能改`)
    } catch (error) {
      showToast(`读取失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [])

  /** 把有 edit 的批注写回文件，给她下载 */
  const downloadEdited = useCallback(() => {
    if (!deck) {
      showToast('先上传你的 PPT 文件才能下载改好的版本')
      return
    }
    const edits = marks.map((m) => m.edit).filter((e): e is TextEdit => Boolean(e))
    if (edits.length === 0) {
      showToast('还没有填「改成什么」的段落')
      return
    }
    try {
      const result = applyTextEdits(deck.data, edits)
      if (result.applied.length === 0) {
        const why = result.skipped[0]?.reason ?? '原因不明'
        showToast(`一处都没改成：${why}`)
        return
      }
      const blob = new Blob([result.data], {
        type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      })
      const base = deck.fileName.replace(/\.pptx$/i, '')
      downloadBlob(blob, toFileName(`${base}_已修改`, '演示文稿_已修改', '.pptx'))
      if (result.skipped.length > 0) {
        // 改成功的也报了：她得知道有几处没改上，免得以为全改了
        showToast(`已改 ${result.applied.length} 处；${result.skipped.length} 处没改：${result.skipped[0].reason}`)
      } else {
        showToast(`已改 ${result.applied.length} 处，其他内容一点没动`)
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [deck, marks])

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
    // 文字页是点段落改字，不做框选；否则点一下会同时触发拖框和选段
    if (page?.kind === 'text') {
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
    // 图片页没有结构化文字，留给人工描述
    const els = page.kind === 'layout' ? page.els : []
    const texts = els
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
    // 框到的文字如果能对到文件里的段落，就把那一整句原文亮出来让她改
    const hit = page.kind === 'layout' ? matchSegment(deck?.slides ?? [], page.page, texts) : null
    setPendingPick(hit ? { segment: hit.segment, to: '' } : null)
  }

  const commitPending = () => {
    if (!pending) {
      return
    }
    /*
     * 两种情况都算数：
     *   ① 只写了「这里太空」这种意见 → 一条纯意见，后面走对话让模型给建议
     *   ② 指到了具体段落并填了新文字 → 附带 edit，可以直接写回文件
     * 只为②要求意见文字，因为②她自己就知道要改成什么，多问一句是废话。
     *
     * 这里不用 `pendingPick!`：非空断言在「用户点了段落但还没填字」时
     * 会取到 undefined（hasEdit 为 false，但类型收窄不认得），
     * 显式判一次等价于把「有没有 edit」交给一个局部变量，读起来也更直。
     */
    const pick = pendingPick
    const hasEdit = Boolean(pick && pick.segment && pick.to.trim())
    if (!draft.trim() && !hasEdit) {
      setPending(null)
      return
    }
    const comment =
      draft.trim() || `「${pick?.segment.text ?? ''}」改为「${pick?.to ?? ''}」`
    const edit: TextEdit | undefined =
      pick && hasEdit
        ? {
            slide: pending.page,
            index: pick.segment.index,
            from: pick.segment.text,
            to: pick.to.trim(),
          }
        : undefined
    setMarks((m) => [...m, { ...pending, comment, edit }])
    setPending(null)
    setDraft('')
    setPendingPick(null)
  }

  const removeMark = (i: number) => setMarks((m) => m.filter((_, k) => k !== i))

  /* ---------------- 渲染 ---------------- */

  if (!open) {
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

  const pageMarks = page ? marks.filter((m) => m.page === page.page) : []

  return createPortal(
    <div className={styles.mask} role="presentation">
      <div className={styles.panel} role="dialog" aria-modal="true" aria-label={`${title} · 标记修改`}>
        <header className={styles.header}>
          <span className={styles.title}>{title}</span>
          <span className={styles.hint}>
            {deck ? '点左边的段落直接改字，或截图后拖框提意见' : '上传 PPT 可直接改字；截图拖框可提意见'}
          </span>
          <span className={styles.spacer} />
          <span className={styles.count}>{marks.length} 条</span>
          {deck ? (
            <button
              type="button"
              className={styles.primary}
              disabled={!marks.some((m) => m.edit)}
              onClick={downloadEdited}
              title="把改过文字的段落写回文件，其余内容不动"
            >
              下载改好的 PPT
            </button>
          ) : null}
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
              {allPages.map((p, i) => (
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
            <label className={styles.dropHint}>
              上传 PPT 可直接改字
              <input
                type="file"
                accept=".pptx"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    void loadDeck(file)
                  }
                  e.target.value = ''
                }}
              />
              <span className={styles.dropBtn}>{deck ? '换一份' : '选 PPT 文件'}</span>
            </label>
            {deck ? <p className={styles.deckName}>{deck.fileName}</p> : null}
            <label className={styles.dropHint}>
              把自己的 PPT 截图拖进来（也可以 Ctrl+V 粘贴）
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? [])
                  void addImages(files)
                  e.target.value = ''
                }}
              />
              <span className={styles.dropBtn}>选图片</span>
            </label>
            <div className={styles.markList}>
              {marks.length === 0 ? (
                <p className={styles.empty}>还没有意见。在右边的页面上拖一个框试试。</p>
              ) : (
                marks.map((m, i) => (
                  <div key={i} className={styles.markItem}>
                    <span className={styles.markPage}>第 {m.page} 页</span>
                    <span className={styles.markText}>
                      {m.comment}
                      {m.edit ? <span className={styles.editTag}>会写进文件</span> : null}
                    </span>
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
            className={
              dragOver
                ? `${styles.stage} ${styles.stageOver}`
                : page && page.kind === 'text'
                  ? `${styles.stage} ${styles.stageTop}`
                  : styles.stage
            }
            onMouseDown={onDown}
            onMouseMove={onMove}
            onMouseUp={onUp}
            onMouseLeave={onUp}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault()
                setDragOver(true)
              }
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(false)
              void addImages(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')))
            }}
            role="presentation"
          >
            {/* 一页都没进来时，给一个明确的拖图入口 —— 空画布会让人以为坏了 */}
            {!page ? (
              <div className={styles.emptyStage}>
                <p className={styles.emptyTitle}>把你的 PPT 截图拖到这里</p>
                <p className={styles.emptyHint}>
                  在 PowerPoint 或 WPS 里打开你的 PPT，截图（或另存为图片），拖进来。
                  也可以在截图后直接按 Ctrl+V 粘贴。
                </p>
                <label className={styles.emptyBtn}>
                  选图片
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? [])
                      void addImages(files)
                      e.target.value = ''
                    }}
                  />
                </label>
              </div>
            ) : null}
            <div data-canvas style={{ position: 'relative' }}>
              {/* 两个分支都必须在 page 存在时才渲染：空状态下 page 是 undefined */}
              {page && page.kind === 'layout' ? (
                <SlideView
                  els={page.els}
                  width={page.width}
                  height={page.height}
                  scale={scale}
                  label={`第 ${page.page} 页`}
                />
              ) : null}
              {page && page.kind === 'image' ? (
                <img
                  src={page.src}
                  alt={`第 ${page.page} 页`}
                  draggable={false}
                  style={{
                    display: 'block',
                    width: page.width * scale,
                    height: page.height * scale,
                  }}
                />
              ) : null}
              {/* 没截图时的文字页：每段一行，点一下就把原文填进编辑框。
                  这里不做框选 —— 文字是离散的段落，点比拖准。 */}
              {page && page.kind === 'text' ? (
                <div className={styles.textPage}>
                  {readingOrder(page.segments).map((seg) => {
                    const used = marks.find((m) => m.edit?.slide === page.page && m.edit.index === seg.index)
                    const active = pendingPick?.segment.index === seg.index
                    return (
                      <button
                        key={seg.index}
                        type="button"
                        className={
                          active
                            ? `${styles.segRow} ${styles.segRowActive}`
                            : used
                              ? `${styles.segRow} ${styles.segRowUsed}`
                              : styles.segRow
                        }
                        onClick={() => {
                          setPendingPick({ segment: seg, to: '' })
                          setDraft('')
                          setPending({
                            page: page.page,
                            x: 0,
                            y: 0,
                            w: 0,
                            h: 0,
                            comment: '',
                            texts: [seg.text],
                          })
                        }}
                      >
                        <span className={seg.looksLikeTitle ? styles.segTitle : styles.segText}>{seg.text}</span>
                        {seg.runCount > 1 ? <span className={styles.segMeta}>{seg.runCount} 段混排</span> : null}
                        {used ? <span className={styles.segDone}>已改</span> : null}
                      </button>
                    )
                  })}
                </div>
              ) : null}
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
              {pending && page ? (
                <div
                  className={styles.editor}
                  style={{
                    left: Math.max(0, Math.min(pending.x * scale, page.width * scale - 280)),
                    top: Math.max(0, Math.min((pending.y + pending.h) * scale + 8, page.height * scale - 120)),
                  }}
                >
                  {/* 指到了具体段落：先亮原文，再填新文字。这一条能直接写回文件 */}
                  {pendingPick ? (
                    <>
                      <p className={styles.editorLabel}>要改的原文</p>
                      <p className={styles.original}>{pendingPick.segment.text}</p>
                      <textarea
                        autoFocus
                        className={styles.input}
                        placeholder="改成什么？留空就只当一条意见"
                        value={pendingPick.to}
                        onChange={(e) => setPendingPick({ ...pendingPick, to: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            commitPending()
                          } else if (e.key === 'Escape') {
                            setPending(null)
                            setPendingPick(null)
                          }
                        }}
                      />
                      <p className={styles.caught}>只换文字，字号/颜色/位置沿用原样</p>
                    </>
                  ) : (
                    <>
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
                      {/*
                        截图页没有结构化文字（像素里没有「这是第几段」的信息），
                        所以让她在本页的段落里点一个。
                        为什么只在这一页的段落里选：跨页选等于改错页，风险不划算。
                      */}
                      {deck && page && page.kind === 'image' && segmentsOfSlide(deck.slides, page.page).length > 0 ? (
                        <details className={styles.pickBox}>
                          <summary className={styles.pickSummary}>顺便改这页的一句话（可选）</summary>
                          <div className={styles.pickList}>
                            {readingOrder(segmentsOfSlide(deck.slides, page.page)).map((seg) => (
                              <button
                                key={seg.index}
                                type="button"
                                className={styles.pickRow}
                                onClick={() => setPendingPick({ segment: seg, to: '' })}
                              >
                                {seg.text}
                              </button>
                            ))}
                          </div>
                        </details>
                      ) : null}
                    </>
                  )}
                  <div className={styles.editorActions}>
                    <button
                      type="button"
                      className={styles.ghost}
                      onClick={() => {
                        setPending(null)
                        setPendingPick(null)
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={commitPending}
                      disabled={!draft.trim() && !pendingPick?.to.trim()}
                    >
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
