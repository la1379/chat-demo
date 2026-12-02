import { useState, type FormEvent } from 'react'
import { isGateEnabled, tryPassGate } from '../../app/gate.js'
import styles from './Gate.module.css'

/**
 * 口令输入界面：整页居中，不暴露任何应用内容。
 *
 * 样式为什么走 CSS 文件：见 Gate.module.css 顶部说明。
 * 第一版内联 style 用了两个不存在的 token，导致「进入」按钮黑底黑字看不见。
 */
export const Gate = ({ onPass }: { onPass: () => void }) => {
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || value.trim() === '') {
      return
    }
    setBusy(true)
    setError('')
    try {
      if (await tryPassGate(value)) {
        onPass()
        return
      }
      setError('口令不正确')
      setValue('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.mask}>
      <form className={styles.form} onSubmit={submit}>
        <h1 className={styles.title}>大肥鱼办公助手</h1>
        <p className={styles.hint}>需要访问口令，请输入后继续使用</p>
        <input
          type="password"
          className={styles.input}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="请输入口令"
          autoFocus
          autoComplete="current-password"
          aria-label="访问口令"
        />
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className={styles.submit} disabled={busy}>
          {busy ? '校验中…' : '进入'}
        </button>
      </form>
    </div>
  )
}

/** 只有启用了口令才需要包一层 */
export const gateRequired = isGateEnabled
