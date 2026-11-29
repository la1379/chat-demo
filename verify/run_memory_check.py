# 跨会话记忆验证：规则提炼 + 多轮污染 + 覆盖恢复 + IndexedDB 持久化
# 用法：先 rspack build -c verify/rspack.memory.config.ts，再跑本脚本
#
# 为什么自己起 http 服务而不是像其他脚本那样用 file:// ——
# 这次被测的就是 IndexedDB，Chromium 对 file:// 下的 IndexedDB 行为不稳定，
# 用 file:// 测出来的「过了」不可信。
#
# 为什么要有 M 段（多轮）：2026-11-29 补。此前 21 项全是「单句该不该记」，
# 每句都从干净的库开始判，所以「第二轮冲掉第一轮真偏好」这类跨轮问题一条都测不出来。
# 规则层面的单句正确 ≠ 会话层面的结果正确。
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
        page.on(
            "console",
            lambda m: errors.append(m.text)
            if m.type == "error" and "favicon" not in (m.location or {}).get("url", "")
            else None,
        )
        page.goto(URL, wait_until="load")
        page.wait_for_function("window.__memory && window.__memory.ready === true", timeout=15000)

        def analyze(text):
            return page.evaluate("(t) => window.__memory.analyze(t)", text)

        def capture(text, sid="sess-test"):
            return page.evaluate("([t, s]) => window.__memory.capture(t, s)", [text, sid])

        def lst():
            return page.evaluate("() => window.__memory.list()")

        def clear():
            page.evaluate("() => window.__memory.clear()")

        def by_key(key):
            return next((f for f in lst() if f["key"] == key), None)

        def reload():
            page.reload(wait_until="load")
            page.wait_for_function("window.__memory && window.__memory.ready === true", timeout=15000)

        # ================= 单句规则 =================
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
        check("R7 明确说「记住」的金额允许", bool(r and r.get("facts")), json.dumps(r, ensure_ascii=False))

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
            "R10 否定说法保留「不要…」",
            bool(negated) and negated[0]["value"].startswith("不要"),
            json.dumps(r, ensure_ascii=False),
        )

        # ================= 问题 1：一次性指令不能当偏好 =================
        ONESHOT_CASES = [
            "以后把第2页改成蓝色",
            "以后第3页都用表格",
            "以后这一页不放标题",
            "以后这份都按这个格式来",
            "以后这次报错别再出现了",
            "以后标题换成绿色",
        ]
        for i, text in enumerate(ONESHOT_CASES, 1):
            r = analyze(text)
            rejected = r and r.get("rejected")
            check(
                f"O{i} 一次性指令不记：{text}",
                not r.get("facts") and bool(rejected) and rejected.get("reason") == "oneshot",
                json.dumps(r, ensure_ascii=False),
            )

        r = analyze("以后汇报都用商务藏蓝做配色")
        check(
            "O7 不带指向词的偏好照常记",
            bool(r.get("facts")) and "商务藏蓝" in r["facts"][0]["value"],
            json.dumps(r, ensure_ascii=False),
        )

        # ================= 问题 2 的规则面：同主题同键、不同主题不同键 =================
        r1 = analyze("以后都用商务藏蓝")
        r2 = analyze("以后标题都用红色")
        check(
            "K1 配色与标题不同键（标题不冲掉配色）",
            bool(r1.get("facts")) and bool(r2.get("facts")) and r1["facts"][0]["key"] != r2["facts"][0]["key"],
            f"{r1.get('facts')} vs {r2.get('facts')}",
        )

        # ================= 问题 3：「我们公司…」要求偏好词 =================
        r = analyze("我们公司是做辅料采购的")
        check("C1 公司陈述无偏好词不记", not r.get("facts"), json.dumps(r, ensure_ascii=False))

        r = analyze("我们公司的PPT模板是蓝灰的")
        facts = r.get("facts")
        check("C2 公司+模板偏好能记", bool(facts), json.dumps(r, ensure_ascii=False))
        check(
            "C3 不多吞一个「的」",
            bool(facts) and not facts[0]["value"].startswith("的"),
            facts[0]["value"] if facts else "",
        )

        # ================= 问题 1：提示词措辞 =================
        clear()
        capture("以后都用商务藏蓝")
        prompt = page.evaluate("() => window.__memory.prompt()")
        check(
            "P1 提示词不再写死「按这些来、不要重新问她」",
            "不要重新问她" not in prompt and "按这些来" not in prompt,
            [l for l in prompt.splitlines() if "她之前" in l or "相关" in l][:4],
        )
        check(
            "P2 提示词要求模型自己判断相关性",
            "相关" in prompt and ("不要套用" in prompt or "别的" in prompt),
            [l for l in prompt.splitlines() if "相关" in l or "套用" in l][:4],
        )
        check("P3 提示词提示可随时删除", "记住的这些" in prompt or "删掉" in prompt)

        # ================= M 段：多轮污染（本轮重点）=================
        clear()
        capture("以后都用商务藏蓝")
        capture("以后把第2页改成蓝色")
        capture("以后标题都用红色")
        facts = lst()
        color = by_key("配色偏好")
        check(
            "M1 三轮之后配色偏好仍是「商务藏蓝」",
            bool(color) and "商务藏蓝" in color["value"],
            json.dumps(facts, ensure_ascii=False)[:400],
        )
        check(
            "M2 一次性指令没有被存进去",
            all("第2页" not in f["value"] for f in facts),
            json.dumps([f["value"] for f in facts], ensure_ascii=False),
        )
        check(
            "M3 第三轮（标题红色）另存一条，没冲掉配色",
            any("红色" in f["value"] for f in facts) and len(facts) == 2,
            json.dumps([(f["key"], f["value"]) for f in facts], ensure_ascii=False),
        )
        check(
            "M4 刷新后结论不变",
            (lambda: (reload() or by_key("配色偏好")))() is not None
            and "商务藏蓝" in by_key("配色偏好")["value"],
            "",
        )

        # ================= 覆盖后能恢复（问题 2）=================
        clear()
        capture("以后都用商务藏蓝")
        capture("以后都用深海蓝")
        color = by_key("配色偏好")
        check(
            "H1 覆盖后当前值是新的",
            bool(color) and "深海蓝" in color["value"],
            color["value"] if color else "None",
        )
        history = (color or {}).get("history") or []
        check(
            "H2 覆盖时把旧值推进 history",
            len(history) == 1 and "商务藏蓝" in history[0]["value"] and isinstance(history[0]["updatedAt"], int),
            json.dumps(history, ensure_ascii=False),
        )

        if color and history:
            page.evaluate("(id) => window.__memory.restore(id)", color["id"])
            color = by_key("配色偏好")
            check(
                "H3 恢复后回到上一条的值",
                bool(color) and "商务藏蓝" in color["value"],
                color["value"] if color else "None",
            )
            check(
                "H4 恢复也进 history，形成反悔链",
                bool(color) and any("深海蓝" in h["value"] for h in (color.get("history") or [])),
                json.dumps((color or {}).get("history"), ensure_ascii=False),
            )
            if color:
                page.evaluate("(id) => window.__memory.restore(id)", color["id"])
                color = by_key("配色偏好")
                check(
                    "H5 再恢复一次能回到深海蓝",
                    bool(color) and "深海蓝" in color["value"],
                    color["value"] if color else "None",
                )

        clear()
        for i in range(5):
            capture(f"以后都用第{i}种蓝做配色")  # 每次都是新的说法
        color = by_key("配色偏好")
        check(
            "H6 history 最多保留 3 条",
            bool(color) and len(color.get("history") or []) <= 3,
            str(len((color or {}).get("history") or [])),
        )

        # ================= 提示词可读性（问题 1 的另一半）=================
        clear()
        capture("以后都用商务藏蓝做配色")
        capture("记住，以后不要用橙色做标题条")
        capture("我们公司的PPT模板是蓝灰的")
        facts = lst()
        check("V0 三句都记下来了", len(facts) == 3, json.dumps([f["value"] for f in facts], ensure_ascii=False))
        bad = [f["value"] for f in facts if f["value"][:1] in "把用是的"]
        check(
            "V1 没有一条以「把/用/是/的」开头（不是半句话指令）",
            not bad,
            json.dumps([f["value"] for f in facts], ensure_ascii=False),
        )
        block = page.evaluate("() => window.__memory.factsBlock()")
        check(
            "V2 factsBlock 每条都是完整陈述",
            all(line.startswith("- ") and len(line) > 4 for line in block.splitlines() if line.startswith("- ")),
            block[-200:].replace("\n", " | "),
        )

        # ================= 老数据兼容（没有 history 字段）=================
        clear()
        page.evaluate(
            """async () => {
              const db = await new Promise((res, rej) => {
                const req = indexedDB.open('chat-demo')
                req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error)
              })
              await new Promise((res, rej) => {
                const tx = db.transaction(['memories'], 'readwrite')
                // 刻意不带 history：模拟 12 版时代写进去的记录
                tx.objectStore('memories').put({ id: 'legacy-1', key: '配色偏好',
                  value: '用商务藏蓝', sourceSessionId: 'sess-old', updatedAt: 1700000000000 })
                tx.oncomplete = res; tx.onerror = () => rej(tx.error)
              })
              db.close()
            }"""
        )
        reload()
        legacy = by_key("配色偏好")
        check(
            "L1 老记录（无 history）能正常读出来",
            bool(legacy) and legacy["value"] == "用商务藏蓝",
            json.dumps(legacy, ensure_ascii=False),
        )
        block = page.evaluate("() => window.__memory.factsBlock()")
        check("L2 老记录也能拼进提示词", "商务藏蓝" in block)
        capture("以后都用深海蓝")
        legacy = by_key("配色偏好")
        check(
            "L3 老记录被覆盖时也能补出 history",
            bool(legacy)
            and len(legacy.get("history") or []) == 1
            and "商务藏蓝" in legacy["history"][0]["value"],
            json.dumps(legacy, ensure_ascii=False)[:300],
        )

        names = page.evaluate("async () => await indexedDB.databases()")
        check(
            "L4 只有一个库且版本升到 13",
            len(names) == 1 and names[0]["name"] == "chat-demo" and names[0]["version"] == 13,
            json.dumps(names, ensure_ascii=False),
        )

        # ================= 删除 =================
        clear()
        capture("以后都用商务藏蓝")
        facts = lst()
        page.evaluate("(id) => window.__memory.remove(id)", facts[0]["id"])
        check("D1 删除后列表为空", len(lst()) == 0)
        reload()
        check("D2 删除也持久", len(lst()) == 0)

        # ================= 空态 =================
        prompt = page.evaluate("() => window.__memory.prompt()")
        check("E1 没有事实时提示词不出现记忆段", "她之前" not in prompt)

        print("--- page errors ---")
        for e in errors:
            print(e)
        check("E2 无页面报错", len(errors) == 0, json.dumps(errors, ensure_ascii=False)[:300])
        browser.close()
    httpd.shutdown()
    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
