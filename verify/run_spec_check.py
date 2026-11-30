# -*- coding: utf-8 -*-
"""解析层与规划层的回归用例（P0 崩溃点）。

为什么先做这一层：`parseDeckSpec` → `planDeck` → `fitDeck` 是纯函数链，
不依赖网络与 IndexedDB，能秒级反复跑。任何一天修改解析/布局逻辑，
先跑这里，再动浏览器。

判据里最要紧的不是「正常输入能过」，而是**畸形输入不能崩、不能静默丢数据**。

用法：python -X utf8 verify/run_spec_check.py
"""
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = HERE / "dist-spec"
FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def build():
    rspack = ROOT / "node_modules" / ".bin" / ("rspack.cmd" if os.name == "nt" else "rspack")
    res = subprocess.run(
        [str(rspack), "build", "-c", "verify/rspack.spec.config.ts"],
        cwd=ROOT, capture_output=True, text=True, shell=(os.name == "nt"),
    )
    if res.returncode != 0:
        print(res.stdout[-2500:])
        print(res.stderr[-2500:], file=sys.stderr)
        raise SystemExit("构建失败")


def main():
    build()
    from playwright.sync_api import sync_playwright

    bundle = sorted((DIST / "static" / "js").glob("main.*.js"))[-1].name
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>'
        f'<body><script src="./static/js/{bundle}"></script></body></html>',
        encoding="utf-8",
    )

    edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=edge if os.path.exists(edge) else None)
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto((DIST / "index.html").as_uri())
        page.wait_for_function("() => window.__spec && window.__spec.ready", timeout=15000)

        def parse(deck):
            return page.evaluate("(j) => window.__spec.parse(j)", json.dumps(deck, ensure_ascii=False))

        def plan(deck):
            return page.evaluate("(j) => window.__spec.plan(j)", json.dumps(deck, ensure_ascii=False))

        def fit(deck):
            return page.evaluate("(j) => window.__spec.fit(j)", json.dumps(deck, ensure_ascii=False))

        # ============ P0-1：空表头不能崩 ============
        empty_headers = {
            "pages": [{"page": 1, "type": "content", "title": "空表头",
                       "modules": [{"layout": "table", "title": "表", "headers": [],
                                    "rows": [["a", "b"], ["c", "d"]]}]}]
        }
        r = parse(empty_headers)
        tbl = r["pages"][0]["modules"][0] if r.get("ok") else None
        check("P0-1a 空表头仍被保留", tbl is not None and tbl["layout"] == "table", tbl)
        check("P0-1b 空表头补出了列名", tbl is not None and len(tbl["headers"] or []) == 2,
              tbl["headers"] if tbl else None)
        pr = plan(empty_headers)
        check("P0-1c 空表头能规划（不崩）", pr.get("ok") is True, pr.get("error"))

        # ============ P0-2：chart 数据不能丢 ============
        chart_deck = {
            "pages": [{"page": 1, "type": "content", "title": "走势",
                       "modules": [{"layout": "chart", "title": "近三个月金额",
                                    "kind": "line", "labels": ["9月", "10月", "11月"],
                                    "series": [{"name": "金额", "values": [92.4, 86.1, 80.2]}],
                                    "unit": "万"}]}]
        }
        r = parse(chart_deck)
        mods = r["pages"][0]["modules"] if r.get("ok") else []
        check("P0-2a chart 模块没被丢掉", len(mods) == 1, f"模块数={len(mods)}")
        if mods:
            m = mods[0]
            check("P0-2b chart 转成了表格", m["layout"] == "table", m["layout"])
            check("P0-2c 三个数据点都留下来了", m["rowCount"] == 3, f"行数={m['rowCount']}")
            if m.get("rows"):
                check("P0-2d 数值正确带单位",
                      m["rows"][0][1].startswith("92.4") and "万" in m["rows"][0][1],
                      m["rows"][0])

        # ============ P1-1：重复页码不能产生空白页 ============
        dup = {
            "pages": [
                {"page": 1, "type": "content", "title": "第一页",
                 "modules": [{"layout": "text", "blocks": [{"kind": "body", "text": "a"}]}]},
                {"page": 1, "type": "content", "title": "第二页（页码重复）",
                 "modules": [{"layout": "text", "blocks": [{"kind": "body", "text": "b"}]}]},
            ]
        }
        r = parse(dup)
        nums = [p["page"] for p in r["pages"]] if r.get("ok") else []
        check("P1-1 重复页码被改成唯一", len(nums) == len(set(nums)), nums)

        # ============ 回归：正常输入仍正常 ============
        normal = {
            "deck_title": "正常样例", "theme": "navy",
            "pages": [
                {"page": 1, "type": "cover", "title_lines": ["测试", "封面"], "claim": "一句话结论"},
                {"page": 2, "type": "content", "title": "内容页标题",
                 "modules": [
                     {"layout": "data_cards", "title": "指标",
                      "items": [{"name": "a", "value": "1", "unit": "个"}]},
                     {"layout": "text", "place": "right",
                      "blocks": [{"kind": "body", "text": "说明"}]},
                 ],
                 "strip": {"label": "结论", "text": "收口句"}},
            ],
        }
        pr = plan(normal)
        check("R1 正常样例能规划", pr.get("ok") is True, pr.get("error"))
        check("R2 正常样例无警告", not pr.get("warnings"), pr.get("warnings"))

        # ============ 兜底：任何输入都要能出东西 ============
        heavy = {
            "pages": [{"page": 1, "type": "content", "title": "塞爆的一页",
                       "modules": [
                           {"layout": "table", "title": "表",
                            "headers": ["A", "B"], "rows": [["很长的单元格内容" * 3, "x"]] * 8},
                           {"layout": "data_cards", "title": "卡",
                            "items": [{"name": "很长的指标名称在这里", "value": "123", "unit": "万"}] * 4},
                           {"layout": "text", "title": "文",
                            "blocks": [{"kind": "body", "text": "很长的正文" * 10}] * 6},
                       ]}]
        }
        fr = fit(heavy)
        check("B1 极端超限也不抛错（fitDeck 兜底）", fr.get("ok") is True, fr.get("error"))

        check("Z 无页面报错", len(errors) == 0, errors[:2])
        browser.close()

    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
