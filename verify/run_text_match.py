# -*- coding: utf-8 -*-
"""框选文字 → 匹配到 pptx 段落：这一层的断言。

为什么单独验这一层：
    它决定「会不会改错段」。改错段是最坏的失败 —— 文件能打开，内容悄悄错了。
    所以这里重点不是「能匹配上」，而是「**该拒绝的时候必须拒绝**」。

用法：python -X utf8 verify/run_text_match.py
"""
import base64
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = HERE / "dist-text"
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
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>'
        f'<body><script src="./static/js/{sorted((DIST / "static" / "js").glob("main.*.js"))[-1].name}"></script></body></html>',
        encoding="utf-8",
    )
    from playwright.sync_api import sync_playwright

    src_b64 = base64.b64encode(SRC.read_bytes()).decode()
    edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=edge if os.path.exists(edge) else None)
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto((DIST / "index.html").as_uri())
        page.wait_for_function("() => window.__text && window.__text.ready", timeout=20000)

        deck = page.evaluate("(b) => window.__text.read(b)", src_b64)
        n_slides = len(deck)

        def match(slide, caught):
            return page.evaluate("([s, n, c]) => window.__text.match(s, n, c)", [deck, slide, caught])

        def match_fake(fake_deck, slide, caught):
            return page.evaluate("([s, n, c]) => window.__text.match(s, n, c)", [fake_deck, slide, caught])

        def norm(s):
            return page.evaluate("(x) => window.__text.normalize(x)", s)

        # ---------- 归一化 ----------
        check("N1 全角括号/空格不影响", norm("  （合计） ") == norm("(合计)"), norm("  （合计） "))
        check("N2 全角百分号归成半角", norm("９７．２％") == "97.2%", norm("９７．２％"))
        check("N3 引号统一", norm("“配色”") == norm('"配色"'), norm("“配色”"))

        # ---------- 能匹配上的（正例） ----------
        segs6 = next((s["segments"] for s in deck if s["slide"] == 6), [])
        target = next((s for s in segs6 if "到货质量" in s["text"]), None)
        check("M1 第 6 页存在「到货质量」标题", target is not None)
        if target:
            got = match(6, [target["text"]])
            check("M2 整句精确匹配", got is not None and got["segment"]["index"] == target["index"],
                  got and got["segment"]["text"])
            # 框选只截到前 8 个字（真实发生：批注台截到 40 字，长句会被截）
            partial = target["text"][:8]
            got2 = match(6, [partial])
            check("M3 截断的前缀能匹配上", got2 is not None and got2["segment"]["index"] == target["index"],
                  got2 and got2["segment"]["text"][:20])
            # 带全角标点的变体
            variant = target["text"].replace("：", ":")
            got3 = match(6, [variant])
            check("M4 全半角冒号不同也能匹配", got3 is not None and got3["segment"]["index"] == target["index"])

        # 多 run 段落（97%）
        multi = next((s for s in segs6 if s["text"] == "97%"), None)
        if multi:
            got4 = match(6, ["97%"])
            check("M5 多 run 的短段能精确匹配", got4 is not None and got4["segment"]["index"] == multi["index"])

        # 页号是硬锚点：同一句话在多页出现（目录页与正文章节页都有「三、到货质量复盘」）
        # 时，必须命中**指定页**那一处。这是页号存在的全部意义。
        if target:
            other = next(
                (s for s in deck if s["slide"] != 6 and any(g["text"] == target["text"] for g in s["segments"])),
                None,
            )
            check("M6 同一句在多页出现（目录页）", other is not None, other and f"第 {other['slide']} 页也有")
            got6 = match(6, [target["text"]])
            check("M7 必须命中指定的第 6 页，不是目录页",
                  got6 is not None and got6["slide"] == 6 and got6["segment"]["index"] == target["index"],
                  got6 and f"第 {got6['slide']} 页")
            if other:
                got7 = match(other["slide"], [target["text"]])
                check("M8 指定目录页则命中目录页那一处",
                      got7 is not None and got7["slide"] == other["slide"],
                      got7 and f"第 {got7['slide']} 页")

        # ---------- 阅读顺序（界面显示用） ----------
        # 断言的是**相对关系**，不是绝对位置：文件以后改了，绝对下标会漂，
        # 而「标题在最前」「同栏内 y 递增」这类性质不会。
        s6segs = next(s["segments"] for s in deck if s["slide"] == 6)
        ordered = page.evaluate("(segs) => window.__text.order(segs)", s6segs)
        texts6 = [s["text"] for s in ordered]
        check("R1 标题排在最前", texts6[0].startswith("三、到货质量"), texts6[0])
        if "1–10月累计合格率" in texts6 and "97%" in texts6:
            i1, i2 = texts6.index("1–10月累计合格率"), texts6.index("97%")
            check("R2 卡片标题与它的数字相邻", abs(i1 - i2) == 1, f"{i1} vs {i2}")
            # XML 里这两段之间夹着中栏的「距98%目标」，排序后必须被分开
            if "距98%目标" in texts6:
                check("R3 中栏文字不再插进左栏卡片之间",
                      not (min(i1, i2) < texts6.index("距98%目标") < max(i1, i2)),
                      f"距98%目标 在 {texts6.index('距98%目标')}")
        # 同一栏内 y 必须不降 —— 这是「自上而下」的定义
        cols_ok = True
        prev_x, prev_y = None, None
        for s in ordered:
            if s.get("x") is None:
                continue
            if prev_x is not None and abs(s["x"] - prev_x) < 200_000:
                if s["y"] < prev_y - 1:
                    cols_ok = False
            prev_x, prev_y = s["x"], s["y"]
        check("R4 同一栏内自上而下", cols_ok)
        check("R5 段落数不变（只是重排）", len(ordered) == len(s6segs), f"{len(ordered)} vs {len(s6segs)}")
        # 排序绝不能改 index，否则写回会改错段
        check("R6 index 未被改动", sorted(x["index"] for x in ordered) == sorted(x["index"] for x in s6segs))

        # ---------- 必须拒绝的（负例） ----------
        check("X1 空框 → 不猜", match(6, []) is None)
        check("X2 没传文字 → 不猜", match(6, None) is None)
        check("X3 单字片段 → 拒绝（会误配）", match(6, ["1"]) is None)
        check("X4 对不上的文字 → 不猜", match(6, ["这句话PPT里根本没有"]) is None)
        # 文件里没有的页
        check("X6 不存在的页 → 空结果", match(999, ["随便"]) is None)

        # ---------- 归一化后极短原文不能被反向包含吞掉 ----------
        # 用构造数据而不是真文件：短段太少见，真文件里不一定有，测试不能靠运气
        fake = [{"slide": 1, "segments": [
            {"index": 0, "text": "1", "runCount": 1, "sizePt": 24, "looksLikeTitle": False},
            {"index": 1, "text": "合计", "runCount": 1, "sizePt": 14, "looksLikeTitle": False},
            {"index": 2, "text": "2026年辅料采购年终汇报", "runCount": 1, "sizePt": 24, "looksLikeTitle": True},
        ]}]
        got5 = match_fake(fake, 1, ["这是一段很长很长的框选文字恰好包含了1这个数字"])
        check("X7 单字原文不会被长片段反向吞掉",
              got5 is None or got5["segment"]["index"] != 0, got5 and got5["segment"]["text"])
        got5b = match_fake(fake, 1, ["2026年辅料采购"])
        check("X8 正常前缀仍能匹配（对照）",
              got5b is not None and got5b["segment"]["index"] == 2, got5b and got5b["segment"]["text"])

        check("Z1 无页面报错", len(errors) == 0, errors[:2])
        check("Z2 读到 11 页", n_slides == 11, f"{n_slides} 页")
        browser.close()

    print()
    if FAILS:
        print(f"失败 {len(FAILS)} 项：{FAILS}")
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
