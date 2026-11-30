import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { IconDataOutline16, IconDocOutline16, IconMailOutline16 } from '../base/icons.js'
import { MobileHeader } from './MobileHeader.js'
import { ReviewEntry } from './ReviewEntry.js'
import styles from './Welcome.module.css'

/**
 * 新对话：问候语 + 输入框 + 三个入口。
 *
 * 为什么放入口而不是只留输入框：她是被「改 PPT 配色」这件事吸引来的，
 * 面对空白框常常不知道能写什么。三个入口各对应一件她真要做的事，
 * 点一下把话填进输入框，她只需补上具体内容。
 *
 * 「改配色」不放在这里：侧边栏底部已经有常驻入口，重复摆两遍反而稀释注意力。
 */
export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  // 点引导卡把示例填进草稿，光标随后落回输入框
  const fill = (text: string) => {
    setDraftText(null, text)
    document.querySelector<HTMLTextAreaElement>('textarea')?.focus()
  }
  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={styles.welcome}>
        <div className={styles.greeting}>{t('welcomeMessageChat250808')}</div>
        <ChatInput sessionId={null} />
        <div className={styles.entries}>
          <button
            type="button"
            className={styles.entry}
            onClick={() => fill(t('welcomeEntryDeckPrompt'))}
          >
            <IconDocOutline16 />
            {t('welcomeEntryDeck')}
          </button>
          <button
            type="button"
            className={styles.entry}
            onClick={() => fill(t('welcomeEntrySheetPrompt'))}
          >
            <IconDataOutline16 />
            {t('welcomeEntrySheet')}
          </button>
          <button
            type="button"
            className={styles.entry}
            onClick={() => fill(t('welcomeEntryMailPrompt'))}
          >
            <IconMailOutline16 />
            {t('welcomeEntryMail')}
          </button>
          {/* 改自己的 PPT —— 她的真实场景，不是从零生成 */}
          <ReviewEntry />
        </div>
        {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
      </div>
    </div>
  )
}
