# -*- coding: utf-8 -*-
"""跨会话记忆验收：在 A 会话记住的事，新建对话 B 里还在不在。

为什么要单独验这一条：
    `run_memory_chat.py` 全程在同一个会话里，只能证明「同一对话的下一轮带上了记忆」。
    而「跨会话」是这个功能的名字，也是她最容易踩空的地方 —— 她在新对话里说一句，
    发现 AI 不记得，会直接判定整个功能是假的。

判据（全部走真实 UI 路径，不直接调 store）：
    X1  A 会话说了触发词      → 事实落库
    X2  点「开启新对话」      → 拿到全新会话
    X3  B 会话发请求         → system 里带着 A 里记的那条
    X4  B 会话再记一条        → 两条并存
    X5  回到 A 会话再发       → 两条都在（双向共享）
    X6  面板显示两条，各带来源
    X7  删除 B 里记的那条     → A 的记录不受影响（记忆不是会话的附属）

用法：pnpm dev 后跑 python -X utf8 verify/run_memory_cross.py
"""
import json
import pathlib
import re
import sys

from playwright.sync_api import sync_playwright

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
URL = "http://localhost:8090/"
SHOTS = pathlib.Path(__file__).parent / "shots"
SHOTS.mkdir(exist_ok=True)
FAILS = []


def sse(events):
    return "".join(
        f"event: {e['type']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n" for e in events
    )


FAKE = sse(
    [
        {"type": "message_start", "message": {"id": "msg_fake", "model": "deepseek-flash",
                                              "usage": {"input_tokens": 10, "output_tokens": 0}}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "好的。"}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"},
         "usage": {"input_tokens": 10, "output_tokens": 2}},
        {"type": "message_stop"},
    ]
)


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=EDGE, headless=True)
        page = browser.new_page(viewport={"width": 1360, "height": 860})
        sent = []
        errors = []

        def on_route(route):
            try:
                sent.append(json.loads(route.request.post_data or "{}"))
            except json.JSONDecodeError:
                sent.append({})
            route.fulfill(status=200, headers={"Content-Type": "text/event-stream"}, body=FAKE)

        page.route(re.compile(r"/anthropic/v1/messages"), on_route)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on(
            "console",
            lambda m: errors.append(m.text)
            if m.type == "error" and "favicon" not in (m.location or {}).get("url", "")
            else None,
        )

        page.goto(URL, wait_until="networkidle")
        page.evaluate("() => localStorage.setItem('chat-demo:api-key:deepseek', 'sk-test-000000000000')")
        page.reload(wait_until="networkidle")
        close = page.get_by_label("关闭")
        if close.count():
            close.first.click()
            page.wait_for_timeout(200)

        def send(text):
            box = page.locator("textarea")
            box.fill(text)
            box.press("Enter")
            page.wait_for_timeout(1300)

        def new_chat():
            page.get_by_text("开启新对话").first.click()
            page.wait_for_timeout(500)

        # ---------- A 会话 ----------
        send("以后汇报都用商务藏蓝做配色")
        check("X1a A 会话请求已发出", len(sent) >= 1, f"count={len(sent)}")
        send("再看一眼")
        check("X1b A 会话第二轮带上了这条",
              len(sent) >= 2 and "商务藏蓝" in (sent[1].get("system") or ""),
              "同一会话内生效")

        # ---------- 新建对话 B ----------
        new_chat()
        before = len(sent)
        send("帮我把这页标题改短")
        check("X2 B 会话请求已发出", len(sent) > before, f"count={len(sent)}")
        b_system = sent[-1].get("system") or "" if sent else ""
        check("X3 B 会话的 system 带上了 A 里记的那条",
              "商务藏蓝" in b_system,
              "找到「商务藏蓝」" if "商务藏蓝" in b_system else "没找到 ← 跨会话失败")
        page.screenshot(path=SHOTS / "memcross-01-new-session.png")

        # ---------- B 里再记一条 ----------
        send("以后邮件都用正式称呼")
        send("继续")
        check("X4a B 里记的第二条生效",
              len(sent) >= 2 and "正式称呼" in (sent[-1].get("system") or ""),
              (sent[-1].get("system") or "")[:60] if sent else "")
        last_system = sent[-1].get("system") or ""
        check("X4b 两条同时出现在 B 的请求里",
              "商务藏蓝" in last_system and "正式称呼" in last_system,
              "两条都在")

        # ---------- 回到 A 会话（双向共享） ----------
        # 用面板的「来自这个对话」切回 —— 侧边栏的标题是模型生成的，不是她的原话，
        # 按原文找会话标题找不到（第一次写就卡在这里）。
        close = page.get_by_label("关闭")
        if close.count():
            close.first.click()
            page.wait_for_timeout(200)
        page.get_by_role("button", name="记住的这些").first.click()
        page.wait_for_timeout(600)
        page.get_by_role("button", name=re.compile("来自这个对话")).last.click()
        page.wait_for_timeout(700)
        before = len(sent)
        send("回到这个会话看看")
        check("X5 切到另一会话后也能看到两条记忆",
              len(sent) > before
              and "正式称呼" in (sent[-1].get("system") or "")
              and "商务藏蓝" in (sent[-1].get("system") or ""),
              "记忆是全局的，不跟着会话走")

        # ---------- 面板 ----------
        close = page.get_by_label("关闭")
        if close.count():
            close.first.click()
            page.wait_for_timeout(200)
        page.get_by_role("button", name="记住的这些").first.click()
        page.wait_for_timeout(600)
        panel = page.get_by_role("dialog").inner_text()
        check("X6a 面板显示两条", "商务藏蓝" in panel and "正式称呼" in panel)
        sources = [l for l in panel.splitlines() if "来自这个对话" in l]
        check("X6b 每条都带来源", len(sources) >= 2, sources)
        page.screenshot(path=SHOTS / "memcross-02-panel.png", full_page=True)

        # ---------- 删一条不影响另一条 ----------
        # 按钮文案是「不再记住这条」（i18n memoryDelete），不是「删除」
        del_buttons = page.get_by_role("button", name="不再记住这条")
        check("X7a 面板有删除入口", del_buttons.count() >= 2, f"count={del_buttons.count()}")
        if del_buttons.count() >= 1:
            del_buttons.first.click()
            page.wait_for_timeout(700)
        panel2 = page.get_by_role("dialog").inner_text()
        remaining = sum(1 for k in ("商务藏蓝", "正式称呼") if k in panel2)
        check("X7b 删掉一条后另一条还在", remaining == 1, f"剩 {remaining} 条")

        for e in errors:
            print("console:", e)
        check("X8 无页面报错", len(errors) == 0, json.dumps(errors, ensure_ascii=False)[:200])
        browser.close()

    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
