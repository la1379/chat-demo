import {
  IconBookmarkOutline16,
  IconPaletteOutline16,
  IconPanelLeftOutline16,
  NewChatIcon,
} from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { setSiderCollapsed } from '../../services/settings.js'
import { newChat } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { openRecolorDialog } from '../markdown/recolorDialogState.js'
import { openMemoryDialog } from '../memory/memoryDialogState.js'
import styles from './Sider.module.css'

/** 收起后左上角的按钮组 */
export const CollapsedSider = () => {
  const t = useTranslate()
  return (
    <div className={styles.collapsed}>
      <div className={styles.collapsedGroup}>
        <IconButton
          size="m"
          tone="primary"
          icon={<IconPanelLeftOutline16 />}
          tooltip={t('expandSiderbarButton')}
          onClick={() => setSiderCollapsed(false)}
        />
        <IconButton
          size="m"
          tone="primary"
          icon={<NewChatIcon />}
          tooltip={t('newChat')}
          onClick={newChat}
        />
        <IconButton
          size="m"
          tone="primary"
          icon={<IconPaletteOutline16 />}
          tooltip={t('recolorEntry')}
          onClick={openRecolorDialog}
        />
        <IconButton
          size="m"
          tone="primary"
          icon={<IconBookmarkOutline16 />}
          tooltip={t('memoryEntry')}
          onClick={openMemoryDialog}
        />
      </div>
    </div>
  )
}
