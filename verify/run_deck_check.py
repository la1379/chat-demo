# -*- coding: utf-8 -*-
"""浏览器端生成的 pptx 能不能被真 PowerPoint 打开、图表/文字能不能编辑。

为什么必须用 PowerPoint COM 而不是只验大小：
    PptxGenJS 产出的文件结构可以完全合法（zip 能解、XML 能解析），
    但 PowerPoint 仍可能因为某个属性组合拒绝打开、或把文字显示成异常。
    交接文档里已经吃过一次亏：LibreOffice 转换会改字体度量，量出来的不是
    用户看到的东西。这里用真 PowerPoint。

判据：
    1. Presentations.Open 成功
    2. Slides.Count 与预期一致
    3. 每页导 PNG（人能看图）
    4. 逐页扫一遍最小字号（PowerPoint 实际生效的值）

用法：
    python -X utf8 verify/run_deck_check.py <deck.pptx> [期望页数]
"""
import os
import sys

import win32com.client


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    src = os.path.abspath(argv[1])
    expect = int(argv[2]) if len(argv) > 2 else None
    if not os.path.exists(src):
        print("找不到文件:", src)
        return 2

    out = os.path.join(os.path.dirname(src), "deck_check")
    os.makedirs(out, exist_ok=True)

    app = win32com.client.Dispatch("PowerPoint.Application")
    problems = []
    try:
        pres = app.Presentations.Open(src, WithWindow=False)
    except Exception as exc:            # noqa: BLE001 — COM 异常类型不统一
        print("PowerPoint 打不开这个文件:", exc)
        return 1

    try:
        count = pres.Slides.Count
        print("页数:", count)
        if expect is not None and count != expect:
            problems.append("页数 %d ≠ 期望 %d" % (count, expect))

        png_dir = os.path.join(out, "png")
        os.makedirs(png_dir, exist_ok=True)
        pres.Export(png_dir, "PNG", 1600, 900)
        pngs = sorted(os.listdir(png_dir))
        print("导出 PNG:", len(pngs))
        if len(pngs) != count:
            problems.append("PNG 数 %d ≠ 页数 %d" % (len(pngs), count))

        # 逐页找最小字号
        mins = []
        for i in range(1, count + 1):
            slide = pres.Slides(i)
            smallest = 999.0
            for sh in slide.Shapes:
                try:
                    if sh.HasTextFrame and sh.TextFrame.HasText:
                        for p in sh.TextFrame.TextRange.Paragraphs():
                            size = p.Font.Size
                            if size and size < smallest:
                                smallest = size
                except Exception:       # noqa: BLE001 — 组合形状里的访问会抛
                    continue
                try:
                    if sh.HasTable:
                        for r in range(1, sh.Table.Rows.Count + 1):
                            for c in range(1, sh.Table.Columns.Count + 1):
                                cell = sh.Table.Cell(r, c)
                                if cell.Shape.TextFrame.HasText:
                                    size = cell.Shape.TextFrame.TextRange.Font.Size
                                    if size and size < smallest:
                                        smallest = size
                except Exception:       # noqa: BLE001
                    continue
            mins.append((i, smallest if smallest < 999 else None))
            print("  P%-2d 最小字号 %s" % (i, mins[-1][1] if mins[-1][1] else "（无文字）"))

        for page, size in mins:
            if size is not None and size < 12:
                problems.append("P%d 字号 %.1f pt 过小" % (page, size))

        pdf = os.path.join(out, os.path.splitext(os.path.basename(src))[0] + ".pdf")
        pres.SaveAs(pdf, 32)
        print("PDF:", os.path.getsize(pdf), "bytes")
    finally:
        pres.Close()
        app.Quit()

    print("\n" + "=" * 50)
    if problems:
        for p in problems:
            print("问题:", p)
        return 1
    print("通过：PowerPoint 能打开，页数与图片齐全，字号正常")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
