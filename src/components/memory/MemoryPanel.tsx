import { useCallback, useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { formatDate } from '../../utils/format.js'
import { reportStorageError } from '../../services/chat/db.js'
import { forgetAll, forgetFact, loadFacts, restoreMemory } from '../../services/chat/memory.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import type { MemoryFact } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconBookmarkOutline16, IconTrashOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { closeMemoryDialog, useMemoryDialog } from './memoryDialogState.js'
import styles from './MemoryPanel.module.css'

const timeText = (value: number): string => {
  const date = new Date(value)
  const day = formatDate(date) ?? ''
  return `${day} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * 「记住的这些」：看、删、点回来源。
 *
 * 三条硬要求都落在这里：每条必须显示来源会话与时间（记忆不能静默失败），
 * 每条的来源必须能点回原对话（否则她不知道这句话是在什么语境下被记下的），
 * 删除必须真的落到库（而不是只从界面消失）。
 */
export const MemoryPanel = () => {
  const t = useTranslate()
  const [facts, setFacts] = useState<MemoryFact[] | null>(null)
  const [confirming, setConfirming] = useState(false)
  const sessions = useChatStore((state) => state.sessions)

  const refresh = useCallback(() => {
    void loadFacts()
      .then(setFacts)
      .catch((error: unknown) => {
        // 读不出来也要说清楚，不能显示成「还没有记住任何事」
        setFacts([])
        showToast(t('memorySaveFailed'))
        reportStorageError('read memories')(error)
      })
  }, [t])

  useEffect(refresh, [refresh])

  const remove = (fact: MemoryFact) => {
    void forgetFact(fact.id)
      .then(() => {
        setFacts((current) => (current ?? []).filter((item) => item.id !== fact.id))
        showToast(t('memoryDeleted'))
      })
      .catch(() => showToast(t('memorySaveFailed')))
  }

  /**
   * 恢复上一版。
   *
   * 读回库里的最新状态而不是拿本地对象改：restore 会把当前值也推进 history，
   * 界面必须显示这条新产生的历史，否则「再恢复一次」的入口就断了。
   */
  const restore = (fact: MemoryFact) => {
    void restoreMemory(fact.id)
      .then((updated) => {
        if (updated) {
          setFacts((current) =>
            (current ?? []).map((item) => (item.id === updated.id ? updated : item))
          )
          showToast(t('memoryRestored', { value: updated.value }))
        }
      })
      .catch(() => showToast(t('memorySaveFailed')))
  }

  const clear = () => {
    setConfirming(false)
    void forgetAll()
      .then((count) => {
        setFacts([])
        showToast(t('memoryCleared', { count }))
      })
      .catch(() => showToast(t('memorySaveFailed')))
  }

  /**
   * 会话标题可能还是空串：新建对话要等模型回标题才有名字，而记忆往往就在那句
   * 「记住…」之后立刻产生。空标题显示成「新对话」，不能留一段空白让来源看着像丢了。
   */
  const titleOf = (id: string) => {
    const session = sessions.find((item) => item.id === id)
    return session ? session.title || t('untitledChat') : undefined
  }

  if (confirming) {
    return (
      <Modal
        title={t('memoryClearConfirmTitle')}
        closable
        className={styles.confirm}
        onClose={() => setConfirming(false)}
        footer={
          <>
            <Button variant="outlined" onClick={() => setConfirming(false)}>
              {t('cancel')}
            </Button>
            <Button variant="danger" onClick={clear}>
              {t('memoryClearAll')}
            </Button>
          </>
        }
      >
        <p className={styles.confirmBody}>
          {t('memoryClearConfirmBody', { count: facts?.length ?? 0 })}
        </p>
      </Modal>
    )
  }

  return (
    <div className={styles.panel}>
      <p className={styles.hint}>{t('memoryDialogHint')}</p>
      {facts === null ? (
        <p className={styles.empty}>{t('sessionLoading')}</p>
      ) : facts.length === 0 ? (
        <p className={styles.empty}>{t('memoryEmpty')}</p>
      ) : (
        <>
          <div className={styles.bar}>
            <span className={styles.count}>{t('memoryCount', { count: facts.length })}</span>
            <Button variant="outlined" size="s" onClick={() => setConfirming(true)}>
              {t('memoryClearAll')}
            </Button>
          </div>
          <ul className={styles.list}>
            {facts.map((fact) => {
              const title = titleOf(fact.sourceSessionId)
              return (
                <li key={fact.id} className={styles.item}>
                  <div className={styles.itemHead}>
                    <span className={styles.key}>{fact.key}</span>
                    <IconButton
                      size="xs"
                      icon={<IconTrashOutline16 />}
                      tooltip={t('memoryDelete')}
                      onClick={() => remove(fact)}
                    />
                  </div>
                  <p className={styles.value}>{fact.value}</p>
                  {fact.history?.length ? (
                    <p className={styles.previous}>
                      <span className={styles.previousText}>
                        {t('memoryPrevious', {
                          value: fact.history[0].value,
                          time: timeText(fact.history[0].updatedAt),
                        })}
                      </span>
                      <button
                        type="button"
                        className={styles.restore}
                        onClick={() => restore(fact)}
                      >
                        {t('memoryRestore')}
                      </button>
                    </p>
                  ) : null}
                  <p className={styles.meta}>
                    <span>{t('memorySavedAt', { time: timeText(fact.updatedAt) })}</span>
                    <span className={styles.dot}>·</span>
                    {title === undefined ? (
                      <span className={styles.muted}>{t('memorySourceMissing')}</span>
                    ) : (
                      <button
                        type="button"
                        className={styles.link}
                        onClick={() => {
                          selectSession(fact.sourceSessionId)
                          closeMemoryDialog()
                        }}
                      >
                        {t('memoryFromSession', { title })}
                      </button>
                    )}
                  </p>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

/** 独立弹窗：从侧边栏 / 收起态按钮打开 */
export const MemoryDialog = () => {
  const t = useTranslate()
  const open = useMemoryDialog((state) => state.open)
  if (!open) {
    return null
  }
  return (
    <Modal
      title={
        <span className={styles.title}>
          <IconBookmarkOutline16 />
          {t('memoryDialogTitle')}
        </span>
      }
      closable
      className={styles.dialog}
      mainClassName={styles.main}
      onClose={closeMemoryDialog}
    >
      <MemoryPanel />
    </Modal>
  )
}
