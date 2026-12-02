# -*- coding: utf-8 -*-
"""口令轮换验收：换口令后，旧口令必须再也进不去。

为什么单独验这条：
    「记住本机已通过」用 localStorage 标记实现，第一版标记是固定的 'v1'，
    与口令无关。那种实现下换口令，旧浏览器照旧免密进入 —— 而界面上完全
    看不出来，只有真换一次口令才发现。所以标记必须绑定口令哈希。

做法：起两个独立的 http 服务（同产物不同端口，等于两个 origin），
分别用旧口令、新口令构建的产物验，浏览器上下文不共享 localStorage。

用法：python -X utf8 verify/run_gate_rotate.py
"""
import functools
import http.server
import pathlib
import re
import socketserver
import subprocess
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
OLD, NEW = "shichen", "shichen-2026"
FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def build(password):
    import os
    env = dict(os.environ, NODE_ENV="production", ACCESS_PASSWORD=password)
    rspack = ROOT / "node_modules" / ".bin" / ("rspack.cmd" if os.name == "nt" else "rspack")
    res = subprocess.run([str(rspack), "build", "-c", "rspack.config.ts"],
                         cwd=ROOT, env=env, capture_output=True, text=True, shell=(os.name == "nt"))
    if res.returncode != 0:
        print(res.stdout[-1500:], res.stderr[-1500:])
        raise SystemExit("构建失败")


def serve(dist):
    import tempfile, shutil
    tmp = tempfile.mkdtemp()
    target = pathlib.Path(tmp) / "site"
    shutil.copytree(dist, target)
    h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(target))
    srv = socketserver.TCPServer(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}/"


def gate_passed(page):
    t = page.inner_text("body")
    return "大肥鱼办公助手" in t and "请输入口令" not in t and "需要访问口令" not in t


def main():
    dist = ROOT / "dist"

    # ---- 阶段 A：旧口令构建，先通过一次，记下 localStorage 标记 ----
    build(OLD)
    srv_a, url_a = serve(dist)
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=EDGE, headless=True)
        ctx = br.new_context()
        pg = ctx.new_page()
        pg.goto(url_a, wait_until="networkidle")
        pg.locator("input[type=password]").fill(OLD)
        pg.keyboard.press("Enter")
        pg.wait_for_timeout(1200)
        check("A1 旧口令能进", gate_passed(pg), pg.inner_text("body")[:60].replace("\n", " | "))
        mark_old = pg.evaluate("() => localStorage.getItem('app:gate-passed')")
        check("A2 标记已写入", bool(mark_old), mark_old)
        check("A3 标记含口令哈希（不是固定 v1）",
              bool(mark_old) and mark_old != "v1" and len(mark_old) > 20, mark_old)
        br.close()
    srv_a.shutdown()

    # ---- 阶段 B：新口令构建，模拟「浏览器里还留着旧标记」 ----
    build(NEW)
    srv_b, url_b = serve(dist)
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=EDGE, headless=True)
        ctx = br.new_context()
        pg = ctx.new_page()
        # 同一个 origin 才能注入同一份 storage；先建一次再写标记
        pg.goto(url_b, wait_until="networkidle")
        pg.evaluate("(m) => localStorage.setItem('app:gate-passed', m)", mark_old)
        pg.reload(wait_until="networkidle")
        pg.wait_for_timeout(800)
        body = pg.inner_text("body")
        check("B1 旧标记在新口令下失效（仍要求口令）",
              "口令" in body or "请输入口令" in body, body[:60].replace("\n", " | "))
        # 旧口令必须进不去
        pg.locator("input[type=password]").fill(OLD)
        pg.keyboard.press("Enter")
        pg.wait_for_timeout(900)
        check("B2 旧口令被拒", not gate_passed(pg),
              pg.inner_text("body")[:60].replace("\n", " | "))
        # 新口令能进
        pg.locator("input[type=password]").fill(NEW)
        pg.keyboard.press("Enter")
        pg.wait_for_timeout(1500)
        check("B3 新口令能进", gate_passed(pg), pg.inner_text("body")[:60].replace("\n", " | "))
        mark_new = pg.evaluate("() => localStorage.getItem('app:gate-passed')")
        check("B4 新标记与旧标记不同", mark_new != mark_old, f"{mark_new} vs {mark_old}")
        # 刷新免密
        pg.reload(wait_until="networkidle")
        pg.wait_for_timeout(900)
        check("B5 新口令刷新后免密", gate_passed(pg), pg.inner_text("body")[:50].replace("\n", " | "))
        br.close()
    srv_b.shutdown()

    print()
    if FAILS:
        print(f"失败 {len(FAILS)} 项：{FAILS}")
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
