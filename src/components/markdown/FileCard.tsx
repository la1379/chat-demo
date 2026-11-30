import { useTranslate } from '../../i18n/index.js'
import { memo, useMemo, useState } from 'react'
import { showToast } from '../base/toastState.js'
import { buildDeck } from '../../services/office/deck.js'
import { buildWorkbook } from '../../services/office/workbook.js'
import { downloadBlob, parseDeckSpec, parseWorkbookSpec } from '../../services/office/spec.js'
import { openPptPreview } from './pptPreviewState.js'
import { SlideMarkup, type Markup, type MarkupPage } from './SlideMarkup.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { useChatStore } from '../../services/chat/store.js'
import type { PagePreview } from '../../services/office/preview.js'
import { fitDeck } from '../../services/office/deck.js'
import { getTheme } from '../../services/office/theme.js'
import { buildPreview } from '../../services/office/preview.js'
import type { Column, DeckSpec, WorkbookSpec } from '../../services/office/spec.js'
import styles from './FileCard.module.css'

type Kind = 'xlsx' | 'pptx'

/** 从流式文本里认出文件块标签 */
export const fileKindOf = (infostring: string): Kind | null => {
  const lang = infostring.trim().toLowerCase()
  if (lang === 'xlsx' || lang === 'excel') {
    return 'xlsx'
  }
  if (lang === 'pptx' || lang === 'ppt' || lang === 'slides') {
    return 'pptx'
  }
  return null
}

const fmtCell = (value: string | number | null, column: Column | undefined): string => {
  if (value === null || value === undefined) {
    return ''
  }
  if (typeof value === 'number') {
    if (column?.type === 'currency') {
      return `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    }
    if (column?.type === 'percent') {
      return `${(value * 100).toFixed(1)}%`
    }
    return value.toLocaleString('zh-CN')
  }
  return value
}

/** 表格预览：限制行数，避免超长表格把对话撑爆 */
const TablePreview = memo(function TablePreview({
  columns,
  rows,
}: {
  columns: Column[]
  rows: (string | number | null)[][]
}) {
  const MAX = 8
  const visible = rows.slice(0, MAX)
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={index} className={column.type === 'text' ? '' : styles.numeric}>
                {column.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visible.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((column, colIndex) => (
                <td key={colIndex} className={column.type === 'text' ? '' : styles.numeric}>
                  {fmtCell(row[colIndex] ?? null, column)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > MAX ? (
        <div className={styles.more}>还有 {rows.length - MAX} 行，下载后查看完整内容</div>
      ) : null}
    </div>
  )
})

const WorkbookPreview = memo(function WorkbookPreview({ spec }: { spec: WorkbookSpec }) {
  const [active, setActive] = useState(0)
  const sheet = spec.sheets[Math.min(active, spec.sheets.length - 1)]
  if (!sheet) {
    return null
  }
  return (
    <div>
      {spec.sheets.length > 1 ? (
        <div className={styles.tabs}>
          {spec.sheets.map((item, index) => (
            <button
              key={index}
              type="button"
              className={index === active ? styles.tabActive : styles.tab}
              onClick={() => setActive(index)}
            >
              {item.name}
            </button>
          ))}
        </div>
      ) : null}
      <TablePreview columns={sheet.columns} rows={sheet.rows} />
    </div>
  )
})

/**
 * 文件卡片：把模型输出的 JSON 大纲变成一个可下载的真实 Office 文件。
 *
 * loading 时只显示「正在生成」，不尝试解析半截 JSON；
 * 解析失败则退回显示原文，绝不让格式错误把对话渲染搞崩。
 */
export const FileCard = memo(function FileCard({
  code,
  kind,
  loading,
}: {
  code: string
  kind: Kind
  loading: boolean
}) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  // 生成失败的原因要留在卡片上，不能只弹 3 秒 toast —— 实测她那句
  // 「点了没反应」就是 FitError 的 toast 一闪而过造成的
  const [failure, setFailure] = useState<string | null>(null)
  // 批注台：把每页的版面元素渲染出来，让她拖框写意见
  const [markupOpen, setMarkupOpen] = useState(false)
  const [previewPages, setPreviewPages] = useState<MarkupPage[]>([])

  const parsed = useMemo(() => {
    // 流式过程中 JSON 必然不完整，不做无谓解析
    if (loading) {
      return null
    }
    return kind === 'xlsx' ? parseWorkbookSpec(code) : parseDeckSpec(code)
  }, [code, kind, loading])

  const title = kind === 'xlsx' ? t('fileCardXlsxTitle') : t('fileCardPptxTitle')
  const meta = useMemo(() => {
    if (!parsed) {
      return ''
    }
    if (kind === 'xlsx') {
      return t('fileCardSheets', { count: (parsed as WorkbookSpec).sheets.length })
    }
    return t('fileCardSlides', { count: (parsed as DeckSpec).pages?.length ?? 0 })
  }, [parsed, kind, t])

  const onDownload = async () => {
    if (!parsed || busy) {
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      if (kind === 'xlsx') {
        const result = buildWorkbook(parsed as WorkbookSpec)
        downloadBlob(result.blob, result.filename)
      } else {
        const result = await buildDeck(parsed as DeckSpec)
        // 排版警告要说出来：留白过大、被迫降字号这些是作者要判断的事
        for (const w of result.warnings) {
          showToast(w)
        }
        downloadBlob(result.blob, result.filename)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setFailure(message)
      showToast(message)
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className={styles.card}>
        <div className={styles.head}>
          <span className={styles.icon}>{kind === 'xlsx' ? '▦' : '▤'}</span>
          <span className={styles.title}>{title}</span>
          <span className={styles.meta}>{t('fileCardGenerating')}</span>
        </div>
        <div className={styles.skeleton} />
      </div>
    )
  }

  if (!parsed) {
    return (
      <div className={styles.card}>
        <div className={styles.head}>
          <span className={styles.icon}>{kind === 'xlsx' ? '▦' : '▤'}</span>
          <span className={styles.title}>{title}</span>
          <span className={styles.meta}>{t('fileCardInvalid')}</span>
        </div>
        <pre className={styles.raw}>{code}</pre>
      </div>
    )
  }

  return (
    <div className={styles.card}>
      <div className={styles.head}>
        <span className={styles.icon}>{kind === 'xlsx' ? '▦' : '▤'}</span>
        <span className={styles.title}>{title}</span>
        <span className={styles.meta}>{meta}</span>
        <span className={styles.spacer} />
        <button
          type="button"
          className={styles.toggle}
          onClick={() => {
            // 幻灯片用独立浮窗：13.333×7.5 的版面塞进对话列会裁掉右侧，
            // 也没法放大。表格仍内联展开，它本来就是窄的。
            if (kind === 'pptx' && parsed) {
              openPptPreview(parsed as DeckSpec, title, 0)
              return
            }
            setExpanded((value) => !value)
          }}
        >
          {kind === 'pptx' ? t('fileCardPreview') : expanded ? '收起' : t('fileCardPreview')}
        </button>
        {kind === 'pptx' && parsed ? (
          <button
            type="button"
            className={styles.toggle}
            onClick={() => {
              // 把幻灯片渲染成 SVG 送进批注台 —— 在 SVG 上能点元素，
              // 比让她描述「第二页右边那块」精确得多
              try {
                const spec = parsed as DeckSpec
                const fitted = fitDeck(spec, getTheme(spec.theme, spec.scale))
                const preview = buildPreview(fitted.plans.plans, spec.theme)
                // 封面/章节页不进 plans，单独补上（与预览浮窗同一处理）
                const extras: PagePreview[] = (spec.pages ?? [])
                  .filter((p) => p.type === 'cover' || p.type === 'section')
                  .map((p) => ({
                    ...buildPreview(
                      [{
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
                      }],
                      spec.theme
                    )[0],
                  }))
                const all: MarkupPage[] = [...extras, ...preview]
                  .sort((a, b) => a.page - b.page)
                  .map((p) => ({ kind: 'layout' as const, ...p }))
                if (all.length === 0) {
                  showToast('这份演示文稿没有可批注的页面')
                  return
                }
                setPreviewPages(all)
                setMarkupOpen(true)
              } catch (error) {
                showToast(error instanceof Error ? error.message : String(error))
              }
            }}
          >
            标记修改
          </button>
        ) : null}
        <button type="button" className={styles.button} onClick={onDownload} disabled={busy}>
          {busy ? t('fileCardGenerating') : t('fileCardDownload')}
        </button>
      </div>
      {/*
        生成失败必须留在卡片上。FitError 的原话已经写清了「哪一页哪个模块差多少、
        该怎么减法」，它比「下载失败」有用得多 —— 她照着删内容就能过。
      */}
      {failure ? (
        <div className={styles.failure} role="alert">
          <strong>{t('fileCardFailed')}</strong>
          <span>{failure}</span>
          <span className={styles.failureHint}>{t('fileCardFailedHint')}</span>
        </div>
      ) : null}
      <SlideMarkup
        open={markupOpen}
        pages={previewPages}
        title={title}
        onClose={() => setMarkupOpen(false)}
        onExport={(marks: Markup[]) => {
          // 把意见落成结构化清单，附在对话里让她确认后再让我改
          const lines = marks.map((m, i) => {
            const caught = m.texts && m.texts.length > 0 ? `（框住了：${m.texts.slice(0, 2).join(' / ')}）` : ''
            return `${i + 1}. 第 ${m.page} 页 ${caught}：${m.comment}`
          })
          // 必须写进**当前会话**的草稿：ChatInput 订阅的是 session.id，
          // 写 null 会落到「新对话」的草稿里，她在当前会话看不到（实测踩过）
          const text = `第 ${(parsed as DeckSpec).pages?.length ?? 0} 页 PPT 的修改意见：` + String.fromCharCode(10) + lines.join(String.fromCharCode(10))
          setDraftText(useChatStore.getState().activeId, text)
          showToast(`已生成 ${marks.length} 条修改意见，检查后发送`)
        }}
      />
      {expanded && kind === 'xlsx' ? (
        <div className={styles.body}>
          <WorkbookPreview spec={parsed as WorkbookSpec} />
        </div>
      ) : null}
    </div>
  )
})
