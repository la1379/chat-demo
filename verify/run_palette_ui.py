# -*- coding: utf-8 -*-
"""M7 自然语言选配色：走真实 UI，确认 recolor 代码块里的配色词能被自动套用。

为什么单测不够：
    `run_palette_check.py` 只证明解析函数返回了正确的角度。但「角度」到
    「她的文件真的被改了色」之间还有一段：代码块的 hint 有没有传到 Panel、
    Panel 有没有在上传后调用 buildPaletteMapping、结果有没有进 mapping。
    这三步任何一步断了，函数再对也没用。

做法：拦掉模型请求返 fake SSE，让对话里出现一个 recolor 代码块；上传一个真 pptx，
断言自动套用后的映射里品牌色变了、且变成的是商务蓝而不是电光蓝。

用法：pnpm build 后，python -X utf8 verify/run_palette_ui.py
"""
import colorsys
import json
import pathlib
import re
import sys

from playwright.sync_api import sync_playwright

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
URL = "http://localhost:8090/"
HERE = pathlib.Path(__file__).parent
SHOTS = HERE / "shots"
SHOTS.mkdir(exist_ok=True)
FAILS = []

# 用 she 那份真实 PPT；没有就跳过这条
SAMPLE = pathlib.Path(r"D:\21952\Documents\p着玩\bro问我DS网页版报表PPT\20261121_V4_2026年辅料采购年终汇报.pptx")


def sse(events):
    return "".join(
        f"event: {e['type']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n" for e in events
    )


# 模型回复里带一个 recolor 块，块内写配色词
REPLY = "好的，我帮你把它换成商务藏蓝。\n\n```recolor\n商务藏蓝\n```\n"
FAKE = sse(
    [
        {"type": "message_start", "message": {"id": "m", "model": "deepseek-flash",
                                              "usage": {"input_tokens": 10, "output_tokens": 0}}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0,
         "delta": {"type": "text_delta", "text": REPLY}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"},
         "usage": {"input_tokens": 10, "output_tokens": 20}},
        {"type": "message_stop"},
    ]
)


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def hsl(hexv):
    r, g, b = (int(hexv[i:i + 2], 16) / 255 for i in (0, 2, 4))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    return h * 360, s, l


def main():
    if not SAMPLE.exists():
        print(f"跳过：找不到样例 PPT {SAMPLE}")
        return 0

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=EDGE, headless=True)
        page = browser.new_page(viewport={"width": 1360, "height": 900})
        errors = []

        def on_route(route):
            route.fulfill(status=200, headers={"Content-Type": "text/event-stream"}, body=FAKE)

        page.route(re.compile(r"/anthropic/v1/messages"), on_route)
        page.on("pageerror", lambda e: errors.append(str(e)))

        page.goto(URL, wait_until="networkidle")
        page.evaluate("() => localStorage.setItem('chat-demo:api-key:deepseek', 'sk-test-000000000000')")
        page.reload(wait_until="networkidle")
        close = page.get_by_label("关闭")
        if close.count():
            close.first.click()
            page.wait_for_timeout(200)

        # 发一句话让对话里出现 recolor 块
        box = page.locator("textarea")
        box.fill("帮我把这份 PPT 换成商务藏蓝")
        box.press("Enter")
        page.wait_for_timeout(2000)

        body = page.locator("body").inner_text()
        check("U1 对话里出现了改配色入口", "pptx" in body.lower() or "上传" in body,
              body.replace("\n", " | ")[:160])

        # 上传样例文件
        file_input = page.locator('input[type="file"]')
        if file_input.count() == 0:
            check("U2 找到上传控件", False, "页面上没有 file input")
            browser.close()
            print(f"\n{len(FAILS)} failed")
            return 1
        file_input.first.set_input_files(str(SAMPLE))
        page.wait_for_timeout(3500)
        page.screenshot(path=SHOTS / "palette-01-after-upload.png", full_page=True)

        # 断言：品牌色被自动改了，且改成商务蓝
        # 面板里的颜色行会显示 "← #原色"，说明那条有新值
        text = page.locator("body").inner_text()
        changed_rows = re.findall(r"#([0-9A-Fa-f]{6})\s*←\s*#([0-9A-Fa-f]{6})", text)
        check("U3 上传后自动套用了配色（有颜色被改）", len(changed_rows) > 0,
              f"改了 {len(changed_rows)} 个颜色")

        check("U3b 界面提示这是按她说的配色调的", "商务藏蓝" in text or "已按你说" in text,
              [l for l in text.splitlines() if "藏蓝" in l or "按你说" in l][:2])

        if changed_rows:
            news = [n.upper() for n, _ in changed_rows]
            blues = []
            for n in news:
                h, s, l = hsl(n)
                if 195 <= h <= 235:
                    blues.append((n, h, s, l))
            check("U4 改出来的有蓝色系", len(blues) > 0, [b[0] for b in blues])
            if blues:
                _, h, s, l = blues[0]
                check("U5 蓝色不是电光蓝（饱和度被压下来）", s <= 0.85,
                      f"{blues[0][0]} hue={h:.0f} sat={s:.2f} light={l:.2f}")
                check("U6 明度没亮到发飘", l <= 0.6,
                      f"light={l:.2f}")

        check("U7 无页面报错", len(errors) == 0, errors[:3])
        browser.close()

    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
