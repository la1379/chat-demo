import { create } from 'zustand'

/**
 * 「记住的这些」弹窗的开合状态。
 *
 * 和改配色弹窗同一套模式。它必须有个能点开的入口而不是只靠对话：
 * 记忆是长期生效的东西，她得能随时看见「到底记了些什么」——
 * 记错一条会在之后每一次对话里持续误导，不给看就等于不给纠正的机会。
 */
export const useMemoryDialog = create(() => ({ open: false }))

export const openMemoryDialog = () => useMemoryDialog.setState({ open: true })

export const closeMemoryDialog = () => useMemoryDialog.setState({ open: false })
