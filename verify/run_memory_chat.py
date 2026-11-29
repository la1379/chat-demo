# 真对话链路验收：她发一句话 → 记忆规则触发 → 下一轮请求的 system 里带上
# 用法：pnpm dev 后跑本脚本
#
# 这一段是「数据层通了不等于用户看得见」的反面：前两个脚本证明规则和存储对，
# 这个证明**真的走一遍对话提交**之后事实确实进了发出去的请求体。
#
# 做法：拦掉所有发往 /anthropic/v1/messages 的请求，返一段合法的假 SSE 流。
# 这样不花她的余额、不依赖真 Key，但 system 字段是应用自己拼的，断言可信。
# （真实模型回复本身由用户在填了 Key 的窗口里验，这里不替代那一步。）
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
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n" for e in events)


FAKE = sse(
    [
        {"type": "message_start", "message": {"id": "msg_fake", "model": "deepseek-flash", "usage": {"input_tokens": 10, "output_tokens": 0}}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "好的，记住了。"}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"input_tokens": 10, "output_tokens": 6}},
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
            page.wait_for_timeout(1200)

        # 1. 第一句带触发词
        send("以后汇报都用商务藏蓝做配色")
        check("C1 请求已发出", len(sent) >= 1, f"count={len(sent)}")
        check("C2 第一轮 system 里还没有这条", "商务藏蓝" not in (sent[0].get("system") or ""))

        # 2. 界面上应该有「记下了」的提示 —— 记忆不能静默生效
        body = page.locator("body").inner_text()
        check("C3 界面提示已记下", "记下了" in body, body.replace("\n", " | ")[-160:])
        page.screenshot(path=SHOTS / "memory-04-toast.png")

        # 3. 下一轮请求的 system 必须带上
        send("那第一页怎么做")
        check("C4 第二轮请求已发出", len(sent) >= 2, f"count={len(sent)}")
        if len(sent) >= 2:
            system = sent[1].get("system") or ""
            check("C5 第二轮 system 带上了这条记忆", "商务藏蓝" in system, system[:120])
            check(
                "C6 记忆排在 OFFICE_GUIDE 之前",
                0 <= system.find("商务藏蓝") < system.find("改 PPT 配色"),
            )
            check("C7 记忆段有标题", "她之前提过的" in system)
            check("C7b 提示词把相关性判断交给模型", "不要套用" in system)
            check(
                "C8 只发本地事实，没有夹带其它东西",
                "sk-test" not in system and "chat-demo:" not in system,
            )

        # 4. 敏感内容不该进下一轮。toast 只活 3 秒，所以先看提示再发下一句
        send("记住，我的 API Key 是 sk-abcdef0123456789abcdef")
        visible = page.locator("body").inner_text()
        check("C9 界面提示密钥没记", "没记" in visible, visible.replace("\n", " | ")[-80:])
        send("继续")
        if len(sent) >= 4:
            system = sent[3].get("system") or ""
            check("C10 密钥没有进 system", "sk-abcdef" not in system)

        # 5. 面板里能看到这两条之一，且能点回来源
        close = page.get_by_label("关闭")
        if close.count():
            close.first.click()
            page.wait_for_timeout(200)
        page.get_by_role("button", name="记住的这些").first.click()
        page.wait_for_timeout(500)
        panel = page.get_by_role("dialog").inner_text()
        check("C11 面板里能看到这条", "商务藏蓝" in panel)
        # 新建对话没有标题时，来源不能显示成一段空白
        check("C11b 空标题会话显示成「新对话」", "来自这个对话：新对话" in panel,
              [l for l in panel.splitlines() if "来自这个对话" in l])
        check("C12 面板里没有密钥", "sk-abcdef" not in panel)
        page.screenshot(path=SHOTS / "memory-05-after-chat.png", full_page=True)

        for e in errors:
            print("console:", e)
        check("C13 无页面报错", len(errors) == 0, json.dumps(errors, ensure_ascii=False)[:200])
        browser.close()

    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
