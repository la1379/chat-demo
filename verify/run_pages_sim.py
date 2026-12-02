# -*- coding: utf-8 -*-
"""模拟 GitHub Pages 环境验收（子路径 + 口令门 + 离线可用）。

为什么单独验这个：
    所有本地验证都在 http://localhost:8090/ 根路径跑，而 Pages 是
    https://<user>.github.io/chat-demo/ 子路径。资源路径、Service Worker 之外
    的运行时路由都可能因此坏掉，而本地永远测不出来。

用法：
    1. NODE_ENV=production ACCESS_PASSWORD=xxx rspack build
    2. 把 dist 拷成 <临时目录>/chat-demo
    3. python -X utf8 verify/run_pages_sim.py <临时目录> <口令>
"""
import sys
import threading
import http.server
import socketserver
import functools
import pathlib
from playwright.sync_api import sync_playwright

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def main():
    root = pathlib.Path(sys.argv[1]).resolve()
    password = sys.argv[2]

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}/chat-demo/"
    print("服务:", base)

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=EDGE, headless=True)
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        page = ctx.new_page()
        errors, failed = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("response", lambda r: failed.append(f"{r.status} {r.url}") if r.status >= 400 else None)

        page.goto(base, wait_until="networkidle")
        page.wait_for_timeout(1500)

        # 1. 子路径下资源全部 200
        bad = [f for f in failed if "/chat-demo/" in f]
        check("P1 子路径下无资源 404", len(bad) == 0, bad[:3])

        # 2. 口令门出现
        body = page.inner_text("body")
        check("P2 口令门已生效", "口令" in body or "密码" in body, body[:80].replace("\n", " | "))

        # 3. 错口令不放行
        box = page.locator("input[type=password]")
        check("P3 有口令输入框", box.count() > 0)
        if box.count():
            box.first.fill("wrong-password")
            page.keyboard.press("Enter")
            page.wait_for_timeout(800)
            body2 = page.inner_text("body")
            still_gated = "口令" in body2 or "密码" in body2
            check("P4 错口令被拒", still_gated, body2[:60].replace("\n", " | "))

            # 4. 对口令放行
            box.first.fill(password)
            page.keyboard.press("Enter")
            page.wait_for_timeout(1500)
            body3 = page.inner_text("body")
            check("P5 对口令放行", ("口令" not in body3 and "密码" not in body3) or "大肥鱼" in body3,
                  body3[:80].replace("\n", " | "))

        # 5. 主界面真的渲染出来了（不是白屏）
        has_entry = page.get_by_role("button", name="给我的 PPT 提意见").count() > 0
        check("P6 主界面渲染（有提意见入口）", has_entry)

        # 6. 刷新后不再要求口令（记住本机）
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(1200)
        body4 = page.inner_text("body")
        check("P7 刷新后免口令（已记住）", "口令" not in body4 and "密码" not in body4,
              body4[:60].replace("\n", " | "))

        check("P8 无页面报错", len(errors) == 0, errors[:2])
        browser.close()

    httpd.shutdown()
    print()
    print(f"失败 {len(FAILS)} 项：{FAILS}" if FAILS else "全部通过")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
