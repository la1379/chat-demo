import { useState } from 'react'
import { SlideMarkup, type Markup, type MarkupPage } from '../markdown/SlideMarkup.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { useChatStore } from '../../services/chat/store.js'
import { showToast } from '../base/toastState.js'
import { IconEditOutline16 } from '../base/icons.js'
import styles from './Welcome.module.css'

/**
 * 新对话页的第五个入口：**给自己的 PPT 提修改意见**。
 *
 * 为什么单独做一个入口（而不是挂在生成出来的 FileCard 上）：
 *   她的真实场景是「改我自己的 PPT」（一份 20 页的年终汇报），
 *   不是让我们从零生成一份。那条路上的文件在她电脑里，
 *   所以这里直接让她截图拖进来批注。
 *
 * 为什么是截图而不是上传 pptx：
 *   纯静态网页没有渲染引擎，pptx 在浏览器里画不出来。
 *   她电脑上的 WPS/PowerPoint 渲染得比任何前端库都准 ——
 *   让她截图，等于把渲染外包给最合适的那个软件。
 */
export const ReviewEntry = () => {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button type="button" className={styles.entry} onClick={() => setOpen(true)}>
        <IconEditOutline16 />
        给我的 PPT 提意见
      </button>
      <SlideMarkup
        open={open}
        pages={[] as MarkupPage[]}
        title="我的 PPT · 标记修改"
        onClose={() => setOpen(false)}
        onExport={(marks: Markup[]) => {
          if (marks.length === 0) {
            return
          }
          const lines = marks.map((m, i) => {
            const caught = m.texts && m.texts.length > 0 ? `（这块是：${m.texts.slice(0, 2).join(' / ')}）` : ''
            return `${i + 1}. 第 ${m.page} 页${caught}：${m.comment}`
          })
          const text =
            `我对自己 PPT 的修改意见（共 ${marks.length} 条）：` +
            String.fromCharCode(10) +
            lines.join(String.fromCharCode(10))
          // 写进当前会话的草稿（与 FileCard 里同一条规则：不能用 null）
          setDraftText(useChatStore.getState().activeId, text)
          showToast(`已生成 ${marks.length} 条意见，检查后发送`)
        }}
      />
    </>
  )
}
