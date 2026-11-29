# -*- coding: utf-8 -*-
"""在浏览器里跑 buildDeck，把产出的 pptx 下载下来，再用真 PowerPoint 验。

这是「网页里生成的 PPT 能不能直接交给阿姨」的唯一可信判据。
只跑 type / lint / 单测都证明不了——PPTX 是二进制格式，必须让 PowerPoint 点头。

用法：
    python -X utf8 verify/run_build_deck.py [ref.json] [期望页数]

退出码 0 = 端到端通过。
"""
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DIST = HERE / "dist-build"
DOWNLOAD = HERE / "downloads"

SKILL = Path(r"C:\Users\21952\.agents\skills\ppt-architect")
DEFAULT_REF = SKILL / "references" / "example.json"


def build_bundle():
    rspack = ROOT / "node_modules" / ".bin" / ("rspack.cmd" if os.name == "nt" else "rspack")
    cmd = [str(rspack), "build", "-c", "verify/rspack.build.config.ts"]
    print("·", " · ".join(cmd[:3]))
    res = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, shell=(os.name == "nt"))
    if res.returncode != 0:
        print(res.stdout[-3000:])
        print(res.stderr[-3000:], file=sys.stderr)
        raise SystemExit("构建失败")


def find_bundle() -> str:
    js_dir = DIST / "static" / "js"
    found = sorted(js_dir.glob("main.*.js"))
    if not found:
        raise SystemExit(f"找不到构建产物：{js_dir}")
    return "./static/js/" + found[-1].name


def write_index(deck: dict):
    payload = json.dumps(deck, ensure_ascii=False)
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        "<title>buildDeck 验证</title></head><body>"
        '<div id="root"></div>'
        f"<script>window.__BUILD_DECK__ = {{\"deck\": {payload}}};</script>"
        f'<script src="{find_bundle()}"></script></body></html>',
        encoding="utf-8",
    )


def drive() -> Path:
    from playwright.sync_api import sync_playwright

    DOWNLOAD.mkdir(exist_ok=True)
    for old in DOWNLOAD.glob("*.pptx"):
        old.unlink()

    edge = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=edge if os.path.exists(edge) else None)
        ctx = browser.new_context(accept_downloads=True)
        page = ctx.new_page()
        page.on("console", lambda m: print("  [console]", m.type, m.text))
        page.on("pageerror", lambda e: print("  [pageerror]", e))
        page.goto((DIST / "index.html").as_uri())
        with page.expect_download(timeout=30000) as dl:
            page.wait_for_function(
                "() => document.getElementById('root').innerHTML.includes('__DONE__')",
                timeout=30000,
            )
            # 下载已由页面触发；expect_download 抓到的就是它
            _ = dl  # 占位，避免 lint 报未使用
        download = dl.value
        target = DOWNLOAD / download.suggested_filename
        download.save_as(str(target))
        print("下载:", target.name, os.path.getsize(target), "bytes")
        (HERE / "shots").mkdir(exist_ok=True)
        page.screenshot(path=str(HERE / "shots" / "build_deck.png"), full_page=True)
        ctx.close()
        browser.close()
    return target


def main(argv):
    ref = Path(argv[1]).resolve() if len(argv) > 1 else DEFAULT_REF
    expect = int(argv[2]) if len(argv) > 2 else None
    if not ref.exists():
        raise SystemExit(f"找不到 {ref}")
    print("输入:", ref)

    deck = json.loads(ref.read_text(encoding="utf-8"))
    build_bundle()
    write_index(deck)
    pptx = drive()

    check = HERE / "run_deck_check.py"
    cmd = [sys.executable, "-X", "utf8", str(check), str(pptx)]
    if expect is not None:
        cmd.append(str(expect))
    res = subprocess.run(cmd)
    return res.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv))
