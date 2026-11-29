# 跨会话记忆（M8）验证：规则提炼 + IndexedDB 持久化
# 用法：先 rspack build -c verify/rspack.memory.config.ts，再跑本脚本
#
# 为什么自己起 http 服务而不是像其他脚本那样用 file:// ——
# 这次被测的就是 IndexedDB，Chromium 对 file:// 下的 IndexedDB 行为不稳定，
# 用 file:// 测出来的「过了」不可信。
import json
import pathlib
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

DIST = pathlib.Path(__file__).parent / "dist-memory"
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
PORT = 8199
URL = f"http://127.0.0.1:{PORT}/"

FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def serve():
    handler = partial(SimpleHTTPRequestHandler, directory=str(DIST))
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main():
    if not DIST.exists():
        print(f"缺少 {DIST}，先跑 rspack build -c verify/rspack.memory.config.ts")
        return 1
    # probe 配置过滤掉了 HtmlRspackPlugin，得自己补一个入口页
    js = next((DIST / "static/js").glob("main.*.js")).name
    (DIST / "index.html").write_text(
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" />'
        "<title>memory-probe</title></head>"
        f'<body><div id="root"></div><script src="./static/js/{js}"></script></body></html>',
        encoding="utf-8",
    )
    httpd = serve()
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=EDGE, headless=True)
        page = browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "favicon" not in (m.location or {}).get("url", "") and "favicon" not in m.text else None)
        page.goto(URL, wait_until="load")
        page.wait_for_function("window.__memory && window.__memory.ready === true", timeout=15000)

        def analyze(text):
            return page.evaluate("(t) => window.__memory.analyze(t)", text)

        def capture(text, sid="sess-test"):
            return page.evaluate(
                "([t, s]) => window.__memory.capture(t, s)", [text, sid]
            )

        def lst():
            return page.evaluate("() => window.__memory.list()")

        # ---------- 规则：该触发 / 不该触发 ----------
        r = analyze("以后季度汇报都用商务藏蓝做配色")
        check("R1 弱触发「以后…」能提炼", bool(r and r.get("facts")), json.dumps(r, ensure_ascii=False))

        r = analyze("记住，我姓王，叫我王姐")
        check("R2 强触发「记住…」能提炼", bool(r and r.get("facts")), json.dumps(r, ensure_ascii=False))

        r = analyze("今天天气不错，中午吃了面")
        check("R3 无触发词不记", not r or not r.get("facts"), json.dumps(r, ensure_ascii=False))

        r = analyze("以后按公司规定办")
        check("R4 无信息量不记", not r or not r.get("facts"), json.dumps(r, ensure_ascii=False))

        r = analyze("记住这个：客户名单是华润、金龙鱼、伊利")
        rejected = r and r.get("rejected")
        check(
            "R5 客户名单即使说「记住」也拦下",
            bool(rejected) and rejected.get("reason") == "client",
            json.dumps(r, ensure_ascii=False),
        )

        r = analyze("以后报价一律按 12.8 万元发")
        rejected = r and r.get("rejected")
        check(
            "R6 弱触发的金额拦下",
            bool(rejected) and rejected.get("reason") == "money",
            json.dumps(r, ensure_ascii=False),
        )

        r = analyze("记住，报价是 12.8 万元")
        check(
            "R7 明确说「记住」的金额允许",
            bool(r and r.get("facts")),
            json.dumps(r, ensure_ascii=False),
        )

        r = analyze("记住，我的 API Key 是 sk-abcdef0123456789abcdef")
        rejected = r and r.get("rejected")
        check(
            "R8 API Key 一律拦下（永不进 prompt）",
            bool(rejected) and rejected.get("reason") == "secret",
            json.dumps(r, ensure_ascii=False),
        )

        r = analyze("以后都用这个模板复制到新的页面上，每一页的标题都保留原来的写法不要改动，数字也照抄")
        check("R9 过长的一段话不当事实", not r or not r.get("facts"), json.dumps(r, ensure_ascii=False)[:120])

        r = analyze("记住，以后不要用橙色做标题条")
        negated = r and r.get("facts")
        check(
            "R10 否定说法存成「不要…」，而不是丢词",
            bool(negated) and negated[0]["value"].startswith("不要"),
            json.dumps(r, ensure_ascii=False),
        )

        # ---------- 持久化：存进去 → 刷新 → 还在 ----------
        page.evaluate("() => window.__memory.clear()")
        cap = capture("以后季度汇报都用商务藏蓝做配色", "sess-abc")
        check("R11 capture 写入成功", bool(cap and cap.get("facts")), json.dumps(cap, ensure_ascii=False)[:200])

        page.reload(wait_until="load")
        page.wait_for_function("window.__memory && window.__memory.ready === true", timeout=15000)
        facts = lst()
        check(
            "R12 刷新后记忆还在",
            len(facts) == 1 and "商务藏蓝" in facts[0]["value"],
            json.dumps(facts, ensure_ascii=False)[:300],
        )
        if facts:
            f = facts[0]
            check(
                "R13 每条都带来源会话与时间",
                f.get("sourceSessionId") == "sess-abc" and isinstance(f.get("updatedAt"), int),
                json.dumps(f, ensure_ascii=False),
            )

        # ---------- 同一个 key 覆盖，不堆积 ----------
        capture("以后季度汇报都用深海蓝做配色")
        facts = lst()
        check(
            "R14 同主题覆盖不堆积",
            len(facts) == 1 and "深海蓝" in facts[0]["value"],
            json.dumps(facts, ensure_ascii=False)[:300],
        )

        # ---------- 组装 prompt ----------
        prompt = page.evaluate("() => window.__memory.prompt()")
        i_fact = prompt.find("深海蓝")
        i_guide = prompt.find("改 PPT 配色")
        check("R15 事实进了系统提示词", i_fact >= 0, f"fact@{i_fact}")
        check("R16 事实排在 OFFICE_GUIDE 之前", 0 <= i_fact < i_guide, f"fact@{i_fact} guide@{i_guide}")

        # ---------- 删除 + 刷新 ----------
        page.evaluate("(id) => window.__memory.remove(id)", facts[0]["id"])
        check("R17 删除后列表为空", len(lst()) == 0)
        page.reload(wait_until="load")
        page.wait_for_function("window.__memory && window.__memory.ready === true", timeout=15000)
        check("R18 删除也持久", len(lst()) == 0)

        # ---------- 无事实时提示词不残留空标题 ----------
        prompt = page.evaluate("() => window.__memory.prompt()")
        check("R19 没有事实时不出现空标题", "记住" not in prompt.split("## 改 PPT 配色")[0], "")

        # ---------- 没新建数据库 ----------
        names = page.evaluate("async () => (await indexedDB.databases()).map((d) => d.name)")
        check(
            "R20 记忆存在既有 chat-demo 库里",
            names == ["chat-demo"],
            json.dumps(names, ensure_ascii=False),
        )

        print("--- page errors ---")
        for e in errors:
            print(e)
        check("R21 无页面报错", len(errors) == 0, str(len(errors)))
        browser.close()
    httpd.shutdown()
    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
