# -*- coding: utf-8 -*-
"""自然语言选配色：把「换成商务藏蓝」解析成色相角。

为什么这一关必须过：
    解析错了不会报错，只会把她的 PPT 染成不对的颜色 —— 而她自己看不出是解析错了
    还是审美不合，最后会认为「这功能不好用」。所以重点有两条：
      1. 认出常见说法
      2. **认不出时明确返回 hue: null**，不瞎猜

用法：python -X utf8 verify/run_palette_check.py
"""
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = HERE / "dist-palette"
FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def build():
    rspack = ROOT / "node_modules" / ".bin" / ("rspack.cmd" if os.name == "nt" else "rspack")
    res = subprocess.run(
        [str(rspack), "build", "-c", "verify/rspack.palette.config.ts"],
        cwd=ROOT, capture_output=True, text=True, shell=(os.name == "nt"),
    )
    if res.returncode != 0:
        print(res.stdout[-2000:])
        print(res.stderr[-2000:], file=sys.stderr)
        raise SystemExit("构建失败")


def main():
    build()
    from playwright.sync_api import sync_playwright

    bundle = sorted((DIST / "static" / "js").glob("main.*.js"))[-1].name
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>'
        f'<body><div id="root"></div><script src="./static/js/{bundle}"></script></body></html>',
        encoding="utf-8",
    )

    edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=edge if os.path.exists(edge) else None)
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto((DIST / "index.html").as_uri())
        page.wait_for_function("() => window.__palette && window.__palette.ready", timeout=15000)

        def parse(text):
            return page.evaluate("(t) => window.__palette.parse(t)", text)

        # ---------- 认得出 ----------
        cases = [
            ("换成商务藏蓝", 215),
            ("要商务一点，藏蓝色的", 215),
            ("改成酒红", 350),
            ("用青绿配色", 180),
            ("中性灰蓝就行", 205),
            ("换成蓝灰色", 205),
            ("换成深蓝", 225),
            ("要酒红色的", 350),
            ("改成绿色", 145),
            ("用橙色", 28),
            ("换成紫色", 275),
        ]
        for text, hue in cases:
            r = parse(text)
            check(f"P 认得出「{text}」", r.get("hue") == hue, f"hue={r.get('hue')} 期望 {hue}")

        # 预设全名必须命中 presetId，界面要据此高亮按钮
        r = parse("换成商务藏蓝")
        check("P 预设全名带 presetId", r.get("presetId") == "navy", r.get("presetId"))

        # ---------- 认不出就不猜 ----------
        unclear = ["帮我改一下配色", "这个颜色不好看", "换个颜色", "太高调了改改"]
        for text in unclear:
            r = parse(text)
            check(f"N 不瞎猜「{text}」", r.get("hue") is None, f"hue={r.get('hue')}")

        r = parse("")
        check("N 空串返回 null", r.get("hue") is None)

        # ---------- 更具体的词优先 ----------
        r = parse("换成藏蓝")
        check("O 藏蓝优先于蓝（不是 215 也行，但不能是 0）", r.get("hue") == 215, r.get("hue"))
        r1 = parse("酒红")
        r2 = parse("红色")
        check("O 酒红 ≠ 纯红", r1.get("hue") != r2.get("hue"), f"{r1.get('hue')} vs {r2.get('hue')}")

        # ---------- 感受词 ----------
        r = parse("弄商务一点")
        check("M 只说感受时 hue 为 null 但带上了商务调性",
              r.get("hue") is None and r.get("tone") is not None, r)
        r = parse("换成商务藏蓝，要高档些")
        check("M 有颜色又有感受时两者都收",
              r.get("hue") == 215 and r.get("tone") is not None, r)
        r = parse("换成鲜艳的橙色")
        check("M 明确要鲜艳时不压饱和", r.get("tone") is None, r.get("tone"))

        # ---------- 锁定意图 ----------
        check("L 认出「保留 logo 的红色」", page.evaluate("() => window.__palette.mentionsLock('保留logo的红色')") is True)
        check("L 普通句子不误判", page.evaluate("() => window.__palette.mentionsLock('换成商务藏蓝')") is False)

        # ---------- 色相角真能被用上，而且结果是「商务色」而不是电光色 ----------
        # 之前这里只断言「有映射」，于是一个真 bug 被放过去了：
        # 只转色相会把 100% 饱和的橙变成 006BFF（电光蓝），而她要的是商务藏蓝。
        import colorsys

        def hsl(hexv):
            r, g, b = (int(hexv[i:i + 2], 16) / 255 for i in (0, 2, 4))
            h, l, s = colorsys.rgb_to_hls(r, g, b)
            return h * 360, s, l

        mapped = page.evaluate("(h) => window.__palette.mapBusiness(h)", 215)
        check("X1 解析出的角度能产出映射", len(mapped) > 0, mapped)
        brand = next((v for k, v in mapped.items() if k.upper() == 'FF6900'), None)
        check("X2 品牌橙被换掉了", brand is not None and brand.upper() != 'FF6900', brand)
        if brand:
            h, s, l = hsl(brand)
            check("X3 换出来的是蓝色系而不是别的", 195 <= h <= 235, f"hue={h:.0f}")
            check(f"X4 饱和度压下来了（商务色 ≤0.75，电光蓝 1.00）", s <= 0.75, f"sat={s:.2f} → {brand}")
            check(f"X5 明度压下来了（≤0.50，电光蓝 0.50）", l <= 0.50, f"light={l:.2f} → {brand}")
        check("X6 低饱和灰不被改（只动品牌色）", "333333" not in {k.upper() for k in mapped}, list(mapped))

        # 灰色不能被压成一片糊
        r = parse("换成黑色")
        check("X7 说黑色时不额外压饱和", r.get("tone") is None, r.get("tone"))

        check("Z 无页面报错", len(errors) == 0, errors)
        browser.close()

    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
