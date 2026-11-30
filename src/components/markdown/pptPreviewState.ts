import { create } from 'zustand'
import type { DeckSpec } from '../../services/office/spec.js'

/**
 * PPT 预览浮窗。
 *
 * 为什么做成独立的浮窗而不是卡片内联：
 *   13.333×7.5 的版面塞进对话卡片只能缩到 800px 宽，右侧的页眉会被裁掉，
 *   也没法放大。浮窗能占大半屏，并且可以全屏、左右翻页。
 *
 * 为什么存整份 spec 而不是页面下标：
 *   她可能同时生成好几份 deck，各开各的浮窗互不干扰；关闭后再打开也还是同一份。
 */
type PptPreviewState = {
  open: boolean
  deck: DeckSpec | null
  /** 打开时的标题，浮窗顶部显示 */
  title: string
  /** 当前页下标（从 0 开始） */
  index: number
}

export const usePptPreview = create<PptPreviewState>(() => ({
  open: false,
  deck: null,
  title: '',
  index: 0,
}))

export const openPptPreview = (deck: DeckSpec, title = '', index = 0) =>
  usePptPreview.setState({ open: true, deck, title, index })

export const closePptPreview = () => usePptPreview.setState({ open: false })

export const setPptPreviewIndex = (index: number) => usePptPreview.setState({ index })
