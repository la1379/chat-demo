/**
 * 幻灯片版面渲染：把 `preview.ts` 出的元素规格画成 DOM。
 *
 * 为什么单独成文件：
 *   同一份渲染要同时用在两处 —— 对话卡片里的内联缩略图、以及独立预览浮窗。
 *   两处各写一遍必然漂移（边框、字号、颜色），而预览的全部价值就在于
 *   「看到的就是下载下来的」。
 *
 * 为什么不用 <canvas> 或 SVG：
 *   这些元素是文字与矩形，用 DOM 能选中、能缩放、字号随容器自适应，
 *   比把文字烤成像素清楚得多。ChatGPT 的预览是服务端渲的 base64 PNG，
 *   缩略图只有 100×56，放大就糊；我们这条路在同等尺寸下更清楚。
 */
import { memo } from 'react'
import type { El } from '../../services/office/preview.js'
import styles from './SlideView.module.css'

/** 主题色是不带 # 的裸十六进制（F9F8F6），浏览器不认，必须补上 */
const css = (hex: string | undefined, fallback = 'transparent'): string =>
  hex ? `#${hex.replace(/^#/, '')}` : fallback

export const SlideView = memo(function SlideView({
  els,
  width,
  height,
  scale,
  label,
}: {
  els: El[]
  /** 画布原始尺寸（px），由 preview.ts 按 PREVIEW_SCALE 算出 */
  width: number
  height: number
  /** 实际显示缩放系数；1 = 原始尺寸 */
  scale: number
  label: string
}) {
  return (
    <div
      className={styles.canvas}
      style={{ width: width * scale, height: height * scale }}
      role="img"
      aria-label={label}
    >
      <div
        className={styles.inner}
        style={{
          width,
          height,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
        }}
      >
        {els.map((el, i) => {
          const box = {
            left: el.x * (width / 13.333),
            top: el.y * (height / 7.5),
            width: Math.max(0, el.w * (width / 13.333)),
            height: Math.max(0, el.h * (height / 7.5)),
          }
          if (el.type === 'rect') {
            return (
              <span
                key={i}
                className={styles.rect}
                style={{
                  ...box,
                  background: css(el.fill),
                  border: el.stroke ? `1px solid ${css(el.stroke)}` : undefined,
                  borderRadius: (el.radius ?? 0) * (width / 13.333),
                }}
              />
            )
          }
          return (
            <span
              key={i}
              className={styles.text}
              style={{
                ...box,
                /*
                 * 高度用 minHeight 而不是 height：度量算出的行数只是估计，
                 * 浏览器自己的断行点可能多一行。固定高度 + overflow:hidden
                 * 会把最后一行裁掉一半（实测封面 claim 反复被裁）。
                 * minHeight 让它至少占算出的高度，内容多了自然向下长。
                 */
                height: undefined,
                minHeight: box.height,
                fontSize: el.size,
                color: css(el.color, 'inherit'),
                fontWeight: el.bold ? 600 : 400,
                textAlign: el.align ?? 'left',
                justifyContent:
                  el.valign === 'middle'
                    ? 'center'
                    : el.valign === 'bottom'
                      ? 'flex-end'
                      : 'flex-start',
              }}
            >
              {el.text}
            </span>
          )
        })}
      </div>
    </div>
  )
})
