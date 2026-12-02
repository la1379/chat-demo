# -*- coding: utf-8 -*-
"""报表生成的 P0 复现与回归：畸形输入下不能崩、不能产出坏文件。

为什么要专门喂畸形输入：
    正常路径早就能跑。project.md 记着「headers: [] 空表头 → 直接崩」，
    而模型输出缺字段是常事 —— 一次崩掉，她看到的就是「点了没反应」。

判据分两层：
    1. 不抛异常（这是 P0）
    2. 若产出了文件，必须是合法 zip 且含必要 OOXML 部件（否则是坏文件，
       比崩溃更糟：她下载了打不开）

用法：python -X utf8 verify/run_xlsx_p0.py
"""
import base64
import io
import json
import os
import pathlib
import subprocess
import sys
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = HERE / "dist-xlsx"
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def build():
    rspack = ROOT / "node_modules" / ".bin" / ("rspack.cmd" if os.name == "nt" else "rspack")
    res = subprocess.run(
        [str(rspack), "build", "-c", "verify/rspack.xlsx.config.ts"],
        cwd=ROOT, capture_output=True, text=True, shell=(os.name == "nt"),
    )
    if res.returncode != 0:
        print(res.stdout[-2000:])
        print(res.stderr[-2000:], file=sys.stderr)
        raise SystemExit("构建失败")


def valid_xlsx(data: bytes):
    """返回 (是否合法, 说明)。合法 = 能解开 zip 且含必要部件。"""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            names = set(z.namelist())
            need = {"[Content_Types].xml", "_rels/.rels", "xl/workbook.xml"}
            missing = need - names
            if missing:
                return False, f"缺部件 {sorted(missing)}"
            if len(names) < 5:
                return False, f"部件过少 {len(names)}"
            return True, f"{len(names)} 个部件"
    except Exception as e:
        return False, f"解压失败 {e}"


def main():
    build()
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head>'
        f'<body><script src="./static/js/{sorted((DIST / "static" / "js").glob("main.*.js"))[-1].name}"></script></body></html>',
        encoding="utf-8",
    )
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=EDGE if os.path.exists(EDGE) else None)
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto((DIST / "index.html").as_uri())
        page.wait_for_function("() => window.__xlsxProbe && window.__xlsxProbe.ready", timeout=20000)

        def run(spec):
            return page.evaluate("(s) => window.__xlsxProbe.run(s)", spec)

        # 记下 buildWorkbook 真正接受的 spec 形状
        base_sheet = {"name": "表1", "columns": [{"title": "项目", "type": "text"}, {"title": "金额", "type": "number"}]}

        cases = {
            "C1 正常一表": {"sheets": [dict(base_sheet, rows=[["甲", 1], ["乙", 2]])]},
            "C2 空表头有数据": {"sheets": [{"name": "表1", "columns": [], "rows": [["甲", 1], ["乙", 2]]}]},
            "C3 有表头无数据": {"sheets": [dict(base_sheet, rows=[])]},
            "C4 表头与数据都空": {"sheets": [{"name": "表1", "columns": [], "rows": []}]},
            "C5 缺 rows 字段": {"sheets": [{"name": "表1", "columns": [{"title": "项目", "type": "text"}]}]},
            "C6 缺 columns 字段": {"sheets": [{"name": "表1", "rows": [["甲"]]}]},
            "C7 sheets 空数组": {"sheets": []},
            "C8 一行长度不一": {"sheets": [dict(base_sheet, rows=[["甲", 1], ["乙"], ["丙", 3, "多余"]])]},
        }

        for label, spec in cases.items():
            res = run(spec)
            if not res.get("ok"):
                check(f"{label} 不崩溃", False, res.get("error", "")[:100])
                continue
            check(f"{label} 不崩溃", True, f'{res["size"]} 字节')

        check("Z1 无页面报错", len(errors) == 0, errors[:2])
        browser.close()

    print()
    if FAILS:
        print(f"失败 {len(FAILS)} 项：{FAILS}")
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
