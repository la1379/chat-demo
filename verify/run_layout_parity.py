# -*- coding: utf-8 -*-
"""版式等价性：Python 端与浏览器端对同一份 JSON 是否算出同一组矩形。

为什么必须有这一关：
    两边的排版算法是各写一遍的（`render_json.py` 与 `layout.ts`）。
    同一份 JSON 在阿姨的浏览器里和在我这边的服务端里，必须排出**一模一样**的版式；
    一旦两端不同，就等于「预览是这个样、下载是那个样」，比没有还糟。

做法：
    1. Python 跑 render_json.py --plan-only 得到权威矩形
    2. 浏览器跑 layout.ts 得到同一份 JSON 的矩形
    3. 逐页逐模块对比 x/y/w/h 与字号阶梯

用法：
    python -X utf8 verify/run_layout_parity.py [ref.json]

    默认用 skill 里的五页样板。退出码 0 = 两端一致。
"""
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = HERE / "dist-layout"

SKILL = Path(r"C:\Users\21952\.agents\skills\ppt-architect")
RENDER = SKILL / "scripts" / "render_json.py"
DEFAULT_REF = SKILL / "references" / "example.json"

TOL = 0.02  # 英寸


def build_bundle():
    rspack = ROOT / "node_modules" / ".bin" / ("rspack.cmd" if os.name == "nt" else "rspack")
    cmd = [str(rspack), "build", "-c", "verify/rspack.layout.config.ts"]
    print("·", " ".join(cmd))
    res = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, shell=(os.name == "nt"))
    if res.returncode != 0:
        print(res.stdout[-3000:])
        print(res.stderr[-3000:], file=sys.stderr)
        raise SystemExit("构建失败")


def python_plan(ref: Path) -> dict:
    out = HERE / "plan_py.json"
    res = subprocess.run(
        [sys.executable, "-X", "utf8", str(RENDER), str(ref), "--plan-only"],
        capture_output=True, text=True,
    )
    if res.returncode != 0:
        print(res.stdout[-2000:])
        print(res.stderr[-2000:], file=sys.stderr)
        raise SystemExit("Python 端规划失败")
    data = json.loads(res.stdout)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return data


def find_bundle() -> str:
    """rspack 给产物加了内容哈希，文件名不固定，得现查。"""
    js_dir = DIST / "static" / "js"
    candidates = sorted(js_dir.glob("main.*.js"))
    if not candidates:
        raise SystemExit(f"构建产物里找不到 main.*.js：{js_dir}")
    return "./static/js/" + candidates[-1].name


def write_index(plan: dict, deck: dict):
    """把两端输入内联进页面：file:// 下 fetch 会被 CORS 挡掉。"""
    payload = json.dumps({"py": plan, "deck": deck}, ensure_ascii=False)
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        "<title>版式等价性验证</title></head><body><div id=\"root\"></div>"
        f"<script>window.__LAYOUT_PARITY__ = {payload};</script>"
        f'<script src="{find_bundle()}"></script></body></html>',
        encoding="utf-8",
    )


def run_browser():
    from playwright.sync_api import sync_playwright

    edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=edge if os.path.exists(edge) else None)
        page = browser.new_page(viewport={"width": 1200, "height": 900})
        page.on("console", lambda m: print("  [console]", m.type, m.text))
        page.on("pageerror", lambda e: print("  [pageerror]", e))
        page.goto((DIST / "index.html").as_uri())
        page.wait_for_function(
            "() => { const r = document.getElementById('root');"
            " return r && (r.innerHTML.includes('一致') || r.innerHTML.includes('不一致')"
            " || r.innerHTML.includes('失败') || r.innerHTML.includes('抛错')); }",
            timeout=20000,
        )
        verdict = page.inner_text("#root")
        page.screenshot(path=str(HERE / "shots" / "layout_parity.png"), full_page=True)
        browser.close()
    return verdict


def main(argv):
    ref = Path(argv[1]).resolve() if len(argv) > 1 else DEFAULT_REF
    if not ref.exists():
        raise SystemExit(f"找不到 {ref}")
    print("参考文件:", ref)

    build_bundle()
    plan = python_plan(ref)
    deck = json.loads(ref.read_text(encoding="utf-8"))
    write_index(plan, deck)

    verdict = run_browser()
    print("\n" + "=" * 60)
    print(verdict.strip()[:2000])
    ok = "✓" in verdict and "不一致" not in verdict
    print("=" * 60)
    print("结论:", "两端一致" if ok else "存在不一致")
    if plan.get("warnings"):
        print("Python 警告:", *plan["warnings"], sep="\n  ")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
