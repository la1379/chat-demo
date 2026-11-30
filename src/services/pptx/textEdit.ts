/**
 * 在别人的 pptx 上改文字 —— 只改文字，其余一个字节都不动。
 *
 * 为什么这件事比「从零生成 PPT」难得多：
 *   PPTX 里的文字不是一段字符串，而是「<a:p> 段落 → 多个 <a:r> run → 每个 run
 *   自带 sz 字号 / solidFill 颜色 / latin+ea 字体」。实测她那 11 页里：
 *     · 「97%」被拆成三个 run：'9' | '7' | '%'
 *     · 「六、2027年五大方向」被拆成四个 run：'六' | '、2027年' | '五' | '大方向'
 *   逐 run 替换会得到「9 / 5 / %」这种错位；整段替换又会丢格式。
 *
 * 策略（保守优先）：
 *   1. **按段落聚合**：把 <a:p> 里所有 <a:t> 拼成一句，作为「原始文字」展示给她改
 *   2. 改完只写进**第一个 run**，其余 run 的 <a:t> 清空（**不删节点**，
 *      保持 rPr 结构与幻灯片内部引用不变）
 *   3. 第一个 run 的字号/颜色/字体**原样保留** —— 所以新文字会继承原格式
 *
 * 为什么这个策略是对的：她要的是「内容改对」，不是「重新设计」。
 * 字号/颜色/位置全部来自原件，改完仍然是她的模板。
 *
 * 已用真文件验证（见 C:\pptskill_build\text_edit\verify_text_edit.py）：
 * 改一个标题后，其他 10 页 XML 逐字节相同，PowerPoint 打开正常，图表 logo 版式全不动。
 */

import { unzipSync, zipSync } from 'fflate'

/** 一页里的一段可编辑文字 */
export type TextSegment = {
  /** 段落在该页里的序号（0 起），回写时用它定位 */
  index: number
  /** 聚合后的完整文字 */
  text: string
  /** 该段落由几个 run 拼成（>1 时说明原文有混排字号） */
  runCount: number
  /** 第一个 run 的字号（pt），没有则 null */
  sizePt: number | null
  /** 是否为标题样（字号 >= 20pt 或加粗），用于在界面上分组 */
  looksLikeTitle: boolean
}

export type SlideText = {
  /** 1 起的页号 */
  slide: number
  segments: TextSegment[]
}

const SLIDE_ENTRY = /^ppt\/slides\/slide(\d+)\.xml$/
const PARA = /<a:p>[\s\S]*?<\/a:p>/g
const AT = /<a:t>([^<]*)<\/a:t>/g
const SZ = /<a:rPr[^>]*\bsz="(\d+)"/
const BOLD = /<a:rPr[^>]*\bb="1"/

/** XML 文本转义；& 必须最先替换，否则会二次转义 */
const esc = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const unesc = (v: string): string =>
  v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

/** 段落里所有 run 的文字拼起来 */
const paraText = (paraXml: string): string => {
  const out: string[] = []
  AT.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = AT.exec(paraXml))) {
    out.push(unesc(m[1]))
  }
  return out.join('')
}

/** 段落里第一个 run 的 rPr 片段（用来读字号/加粗） */
const firstRunProps = (paraXml: string): { sizePt: number | null; bold: boolean } => {
  // 只看第一个 <a:r> 里的 rPr，不跨 run
  const firstRun = paraXml.match(/<a:r>([\s\S]*?)<\/a:r>/)
  if (!firstRun) {
    return { sizePt: null, bold: false }
  }
  const sz = firstRun[1].match(SZ)
  return {
    // PPTX 的 sz 单位是 1/100 磅
    sizePt: sz ? Number(sz[1]) / 100 : null,
    bold: BOLD.test(firstRun[1]),
  }
}

/** 解析整份文件的文字 */
export const readDeckText = (data: Uint8Array<ArrayBuffer>): SlideText[] => {
  const zip = unzipSync(data)
  const slides: SlideText[] = []

  const entries = Object.keys(zip)
    .map((name) => {
      const m = name.match(SLIDE_ENTRY)
      return m ? { name, no: Number(m[1]) } : null
    })
    .filter((x): x is { name: string; no: number } => x !== null)
    .sort((a, b) => a.no - b.no)

  for (const { name, no } of entries) {
    const xml = new TextDecoder('utf-8').decode(zip[name])
    const segments: TextSegment[] = []
    PARA.lastIndex = 0
    let m: RegExpExecArray | null
    let index = 0
    while ((m = PARA.exec(xml))) {
      const paraXml = m[0]
      const text = paraText(paraXml)
      if (text.trim()) {
        const { sizePt, bold } = firstRunProps(paraXml)
        const runCount = (paraXml.match(/<a:t>/g) ?? []).length
        segments.push({
          index,
          text,
          runCount,
          sizePt,
          looksLikeTitle: bold || (sizePt !== null && sizePt >= 20),
        })
      }
      index += 1
    }
    if (segments.length > 0) {
      slides.push({ slide: no, segments })
    }
  }
  return slides
}

/** 一处要改的文字 */
export type TextEdit = {
  slide: number
  /** readDeckText 给出的段落序号 */
  index: number
  /** 原文；用于写回时二次确认（防止界面上的列表与文件不同步） */
  from: string
  to: string
}

export type ApplyResult = {
  data: Uint8Array<ArrayBuffer>
  applied: TextEdit[]
  skipped: { edit: TextEdit; reason: string }[]
}

/**
 * 把改动写回 pptx。
 *
 * 只写进第一个 run 的 <a:t>，其余 run 的 <a:t> 清空但不删节点 ——
 * 删掉 <a:r> 会改变结构中 run 的数量，某些动画/引用会因此错位。
 */
export const applyTextEdits = (
  data: Uint8Array<ArrayBuffer>,
  edits: TextEdit[]
): ApplyResult => {
  const zip = unzipSync(data)
  const bySlide = new Map<number, TextEdit[]>()
  for (const e of edits) {
    const list = bySlide.get(e.slide) ?? []
    list.push(e)
    bySlide.set(e.slide, list)
  }

  const applied: TextEdit[] = []
  const skipped: { edit: TextEdit; reason: string }[] = []

  for (const [slideNo, slideEdits] of bySlide) {
    const name = `ppt/slides/slide${slideNo}.xml`
    const raw = zip[name]
    if (!raw) {
      for (const e of slideEdits) {
        skipped.push({ edit: e, reason: `找不到 ${name}` })
      }
      continue
    }
    let xml = new TextDecoder('utf-8').decode(raw)

    for (const edit of slideEdits) {
      // 按段落序号定位：逐个扫 <a:p>，数到第 index 个
      PARA.lastIndex = 0
      let m: RegExpExecArray | null
      let idx = 0
      let done = false
      while ((m = PARA.exec(xml))) {
        if (idx === edit.index) {
          const paraXml = m[0]
          const current = paraText(paraXml)
          if (current !== edit.from) {
            // 文件里的原文和界面拿到的对不上（界面缓存过期，或同一段被前面的改动影响）
            skipped.push({
              edit,
              reason: `该段原文已是「${current.slice(0, 20)}」，与预期不符，未改动`,
            })
            done = true
            break
          }
          const replaced = replaceParaText(paraXml, edit.to)
          if (!replaced) {
            skipped.push({ edit, reason: '该段没有可写入的文字节点' })
            done = true
            break
          }
          xml = xml.slice(0, m.index) + replaced + xml.slice(m.index + paraXml.length)
          applied.push(edit)
          done = true
          break
        }
        idx += 1
      }
      if (!done) {
        skipped.push({ edit, reason: `该页只有 ${idx} 段，第 ${edit.index} 段不存在` })
      }
    }

    zip[name] = new TextEncoder().encode(xml)
  }

  return { data: zipSync(zip), applied, skipped }
}

/**
 * 把一段里的文字换掉：第一个 run 写新文字，其余 run 清空。
 *
 * 为什么保留空 run 而不是删掉：<a:r> 的个数会影响某些动画目标引用
 * （按 run 序号定位），删了可能让动画失效或 PowerPoint 报修复。
 */
const replaceParaText = (paraXml: string, newText: string): string | null => {
  let first = true
  let wrote = false
  const out = paraXml.replace(AT, (whole, inner: string) => {
    if (first) {
      first = false
      wrote = true
      return `<a:t>${esc(newText)}</a:t>`
    }
    // 其余 run 清空；本来就是空的保持原样
    return inner === '' ? whole : '<a:t></a:t>'
  })
  return wrote ? out : null
}
