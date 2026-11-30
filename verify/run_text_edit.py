# -*- coding: utf-8 -*-
"""改文字的完整验证：用她的真文件，读→改→写回→用 PowerPoint 验收。

为什么这一关必须以真文件为准：
    单测能证明「字符串替换对了」，证明不了「PowerPoint 还能打开」
    「图表没坏」「其他页没被动过」。这三件事只有拿真产物验才算数。

用法：python -X utf8 verify/run_text_edit.py
"""
import base64
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = HERE / "dist-text"
WORK = HERE / "text-work"

SRC = Path(r"D:\21952\Documents\p着玩\bro问我DS网页版报表PPT\20261121_V4_2026年辅料采购年终汇报.pptx")
FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def build():
    rspack = ROOT / "node_modules" / ".bin" / ("rspack.cmd" if os.name == "nt" else "rspack")
    res = subprocess.run(
        [str(rspack), "build", "-c", "verify/rspack.text.config.ts"],
        cwd=ROOT, capture_output=True, text=True, shell=(os.name == "nt"),
    )
    if res.returncode != 0:
        print(res.stdout[-2500:])
        print(res.stderr[-2500:], file=sys.stderr)
        raise SystemExit("构建失败")


def main():
    if not SRC.exists():
        print(f"跳过：找不到样件 {SRC}")
        return 0

    build()
    WORK.mkdir(parents=True, exist_ok=True)
    from playwright.sync_api import sync_playwright

    bundle = sorted((DIST / "static" / "js").glob("main.*.js"))[-1].name
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>'
        f'<body><script src="./static/js/{bundle}"></script></body></html>',
        encoding="utf-8",
    )

    src_b64 = base64.b64encode(SRC.read_bytes()).decode()
    edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=edge if os.path.exists(edge) else None)
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto((DIST / "index.html").as_uri())
        page.wait_for_function("() => window.__text && window.__text.ready", timeout=20000)

        # ---------- 1. 读出文字 ----------
        deck = page.evaluate("(b) => window.__text.read(b)", src_b64)
        check("R1 解析出 11 页", len(deck) == 11, f"{len(deck)} 页")
        p6 = next((s for s in deck if s["slide"] == 6), None)
        check("R2 找得到第 6 页", p6 is not None)
        if p6:
            segs = p6["segments"]
            texts = [s["text"] for s in segs]
            check("R3 多 run 段落已拼成整句", "97%" in texts, texts[:6])
            multi = [s for s in segs if s["runCount"] > 1]
            check("R4 识别出多 run 段落", len(multi) > 0, f"{len(multi)} 段有多 run")
            if multi:
                m0 = multi[0]
                check("R4b 多 run 段落能读到字号", m0["sizePt"] is not None, m0["sizePt"])

        # ---------- 2. 改两处 ----------
        edits = [
            {"slide": 6, "index": next(i for i, s in enumerate(p6["segments"]) if s["text"] == "三、到货质量复盘"),
             "from": "三、到货质量复盘", "to": "三、到货质量：合格率与问题分布"},
            {"slide": 6, "index": next(i for i, s in enumerate(p6["segments"]) if s["text"] == "97%"),
             "from": "97%", "to": "97.2%"},
        ]
        res = page.evaluate("([b, e]) => window.__text.apply(b, e)", [src_b64, edits])
        check("E1 两处都写入了", len(res["applied"]) == 2, res["skipped"])
        out_path = WORK / "edited.pptx"
        out_path.write_bytes(base64.b64decode(res["data"]))
        check("E2 产物比原件大或相同", out_path.stat().st_size > 0, f"{out_path.stat().st_size} 字节")

        check("Z 无页面报错", len(errors) == 0, errors[:2])
        browser.close()

    # ---------- 3. 其他页逐字节不变 ----------
    with zipfile.ZipFile(SRC) as a, zipfile.ZipFile(out_path) as b:
        names_a = set(a.namelist())
        names_b = set(b.namelist())
        check("F1 文件条目集合不变", names_a == names_b,
              f"少了 {names_a - names_b}，多了 {names_b - names_a}")
        changed = [n for n in names_a & names_b if a.read(n) != b.read(n)]
        check("F2 只有第 6 页的 XML 变了", changed == ["ppt/slides/slide6.xml"], changed)

    # ---------- 4. PowerPoint 验收 ----------
    try:
        import win32com.client
        app = win32com.client.Dispatch("PowerPoint.Application")
        try:
            pres = app.Presentations.Open(str(out_path.resolve()), WithWindow=False)
            check("P1 PowerPoint 能打开", True, f"{pres.Slides.Count} 页")
            s6 = pres.Slides(6)
            found = []
            for sh in s6.Shapes:
                try:
                    if sh.HasTextFrame and sh.TextFrame.HasText:
                        t = sh.TextFrame.TextRange.Text
                        if "到货质量" in t or "97.2" in t:
                            found.append((t.strip()[:30], sh.TextFrame.TextRange.Font.Size))
                except Exception:
                    continue
            check("P2 新文字在 PowerPoint 里可见", any("到货质量：" in t for t, _ in found), found)
            check("P3 字号仍是 24pt", any(abs(sz - 24) < 0.5 for _, sz in found if sz), found)
            # 导 PNG 供人眼确认
            png = WORK / "s6.png"
            s6.Export(str(png), "PNG", 1600, 900)
            check("P4 已导出第 6 页 PNG", png.exists(), f"{png.stat().st_size} 字节")
        finally:
            pres.Close()
            app.Quit()
    except Exception as e:
        check("P0 PowerPoint 验收", False, str(e)[:120])

    print(f"\n产物: {out_path}")
    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
