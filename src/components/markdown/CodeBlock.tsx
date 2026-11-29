import { useTranslate } from '../../i18n/index.js'
import { memo, useEffect, useMemo, useReducer, useState } from 'react'
import Prism from 'prismjs'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import { IconCheckOutline16, IconCopyOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { copyText } from '../../utils/clipboard.js'
import { FileCard, fileKindOf } from './FileCard.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import { RecolorPanel } from './RecolorPanel.js'
import { ChartCard } from './ChartCard.js'
import { MailCard } from './MailCard.js'
import { ChecklistCard } from './ChecklistCard.js'
import styles from './CodeBlock.module.css'

/** 代码块标题栏：左侧语言名，右侧复制 */
const CodeInfoRow = ({
  code,
  infostring,
  showDiagram,
  onToggleDiagram,
}: {
  code: string
  infostring: string
  showDiagram: boolean
  onToggleDiagram?: () => void
}) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  return (
    <div className={styles.container}>
      {onToggleDiagram ? (
        <div className="md-code-block-switch" aria-label={t('mermaidSwitchLabel')}>
          <button
            type="button"
            className={styles.button}
            aria-pressed={showDiagram}
            onClick={() => !showDiagram && onToggleDiagram()}
          >
            {t('mermaidDiagram')}
          </button>
          <button
            type="button"
            className={styles.button}
            aria-pressed={!showDiagram}
            onClick={() => showDiagram && onToggleDiagram()}
          >
            {t('mermaidCode')}
          </button>
        </div>
      ) : (
        <span className={styles.name}>{infostring}</span>
      )}
      <button
        type="button"
        className={styles.button}
        onClick={async () => {
          if (!(await copyText(code))) {
            showToast({ key: 'copyFailed' })
            return
          }
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        }}
      >
        {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
        <span>{t(copied ? 'copied' : 'copy')}</span>
      </button>
    </div>
  )
}

/** 代码块：语言包按需加载，不支持或尚未加载的语言按纯文本显示 */
export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
}: {
  code: string
  infostring: string
  loading?: boolean
}) {
  const isMermaid = infostring.toLowerCase() === 'mermaid'
  // 报表 / 演示文稿：模型按约定输出受约束的 JSON，这里换成可下载的文件卡片
  const fileKind = fileKindOf(infostring)
  const [showDiagram, setShowDiagram] = useState(true)
  // 语言包注册在全局 Prism 上，每次渲染直接判断；加载完成后触发一次重渲染
  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)
  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    loadHighlight(lang).then(() => {
      if (!unmounted) {
        rerender()
      }
    })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])
  const renderedHtml = useMemo(() => {
    const name = lang !== null && loaded ? lang : 'plaintext'
    return Prism.highlight(code, Prism.languages[name], name)
  }, [code, lang, loaded])
  // 文件卡片自带标题栏和操作按钮，不套代码块的外壳
  if (fileKind) {
    return <FileCard code={code} kind={fileKind} loading={loading} />
  }
  // 改配色面板：模型在这里放一个 recolor 代码块，就渲染成上传入口。
  // 块内可以写一两个词说明她想要的配色（"商务藏蓝"），上传完成后自动套用；
  // 不写就是普通的上传入口，行为与以前完全一致。
  if (infostring.trim().toLowerCase() === 'recolor') {
    return <RecolorPanel loading={loading} hint={code.trim() || undefined} />
  }
  // 图表：模型输出结构化数据，SVG 由前端画
  const chartLang = infostring.trim().toLowerCase()
  if (chartLang === 'chart' || chartLang === 'diagram-chart') {
    return <ChartCard code={code} loading={loading} />
  }
  // 邮件草稿：结构化字段 + 一键复制，省得从对话里手动挑正文
  if (chartLang === 'mail' || chartLang === 'email') {
    return <MailCard code={code} loading={loading} />
  }
  // 清单：可勾选、状态存本地，比只读的 markdown 复选框有用
  if (chartLang === 'checklist' || chartLang === 'todo') {
    return <ChecklistCard code={code} loading={loading} />
  }
  return (
    <div className="md-code-block">
      <div className="md-code-block-banner">
        <CodeInfoRow
          code={code}
          infostring={infostring}
          showDiagram={showDiagram}
          onToggleDiagram={isMermaid ? () => setShowDiagram((show) => !show) : undefined}
        />
      </div>
      {isMermaid && showDiagram ? (
        <MermaidDiagram code={code} loading={loading} />
      ) : (
        <pre dangerouslySetInnerHTML={{ __html: renderedHtml }}></pre>
      )}
    </div>
  )
})
