# 「记住的这些」面板验收：真浏览器点开 → 看到条目/来源/时间 → 删除 → 刷新仍在
# 用法：先 NODE_ENV=production pnpm build，再 pnpm dev，然后跑本脚本
#
# 分工：规则与存储的写入路径由 run_memory_check.py 直接调模块验；
# 这里验的是「她点得到、看得见」那一层 —— 面板渲染、来源链接、删除、刷新。
# 因此种子数据用原始 IndexedDB 写入，绕开对 dev server 模块路径的依赖。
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

SEED = """
async ([sid, mid]) => {
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open('chat-demo')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  const db = await open()
  const now = Date.now()
  const session = { id: sid, title: '十月的辅料采购汇报', createdAt: now, updatedAt: now,
                    messages: [], rootMessageId: null }
  const summary = { id: sid, title: session.title, createdAt: now, updatedAt: now, fileIds: [] }
  const fact = { id: mid, key: '配色偏好', value: '商务藏蓝做配色',
                 sourceSessionId: sid, updatedAt: now,
                 history: [{ value: '用深海蓝', updatedAt: now - 86400000 }] }
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'sessionSummaries', 'memories'], 'readwrite')
    tx.objectStore('sessions').put(session)
    tx.objectStore('sessionSummaries').put(summary)
    tx.objectStore('memories').put(fact)
    tx.oncomplete = resolve
    tx.onerror = () => reject(tx.error)
  })
  db.close()
}
"""


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def dismiss_settings(page):
    """首次打开会因为没有 Key 弹出设置；关掉它"""
    close = page.get_by_label("关闭")
    if close.count():
        close.first.click()
        page.wait_for_timeout(300)


def open_panel(page):
    page.get_by_role("button", name="记住的这些").first.click()
    page.wait_for_timeout(500)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=EDGE, headless=True)
        page = browser.new_page(viewport={"width": 1360, "height": 860})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        # 静态服务没有 favicon，会刷一条 404；按 URL 而不是按文案过滤
        page.on(
            "console",
            lambda m: errors.append(m.text)
            if m.type == "error" and "favicon" not in (m.location or {}).get("url", "")
            else None,
        )
        page.goto(URL, wait_until="networkidle")
        dismiss_settings(page)
        # 先开一次面板，确保库与 memories 存储已按应用自己的 schema 建好
        open_panel(page)
        page.get_by_label("关闭").first.click()
        page.wait_for_timeout(200)

        # 1. 侧边栏底部有入口
        entry = page.get_by_role("button", name="记住的这些")
        check("U1 侧边栏有入口", entry.count() > 0, f"count={entry.count()}")
        open_panel(page)
        check("U2 弹窗打开", page.get_by_role("dialog").is_visible())

        # 2. 空态要说得清楚，不能只是一片空白
        check("U3 空态有明确文案", page.get_by_text("还没有记住任何事").count() > 0)
        page.screenshot(path=SHOTS / "memory-01-empty.png", full_page=True)
        page.get_by_label("关闭").first.click()
        page.wait_for_timeout(200)

        # 3. 种一条带真来源会话的记忆，刷新让列表与面板都从库里读
        page.evaluate(SEED, ["sess-ui-1", "mem-ui-1"])
        page.reload(wait_until="networkidle")
        dismiss_settings(page)
        open_panel(page)

        dialog_text = page.get_by_role("dialog").inner_text()
        check("U4 面板显示条目内容", "商务藏蓝" in dialog_text, dialog_text.replace("\n", " | ")[:160])
        check("U5 显示来源会话", "十月的辅料采购汇报" in dialog_text)
        check("U6 显示记录时间", re.search(r"记于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}", dialog_text) is not None)
        check("U7 显示条数", re.search(r"共 \d+ 条", dialog_text) is not None)
        page.screenshot(path=SHOTS / "memory-02-with-item.png", full_page=True)

        # 4. 点来源能回到那次对话
        page.get_by_role("button", name=re.compile("来自这个对话")).first.click()
        page.wait_for_timeout(500)
        check("U8 点来源关掉弹窗", page.get_by_role("dialog").count() == 0)
        check("U9 点来源切到那次对话", "十月的辅料采购汇报" in page.locator("body").inner_text())

        # 5. 刷新后还在
        page.reload(wait_until="networkidle")
        dismiss_settings(page)
        open_panel(page)
        check("U10 刷新后条目还在", "商务藏蓝" in page.get_by_role("dialog").inner_text())
        panel = page.get_by_role("dialog").inner_text()
        check("U10b 被覆盖过的显示「上一条」", re.search(r"上一条：用深海蓝（\d{4}-\d{2}-\d{2} \d{2}:\d{2}）", panel) is not None,
              [l for l in panel.splitlines() if "上一条" in l])
        page.get_by_role("button", name="恢复").first.click()
        page.wait_for_timeout(600)
        # 只看「当前值」那一行：恢复之后「上一条」正好是被换下来的旧值，
        # 断言「整块面板不含旧值」会必然失败（写错过一次）。
        # 也别用 p:first —— 面板第一段是提示语。按值的 class 定位。
        current = page.locator("[role=dialog] p[class*=value]").first.inner_text()
        panel = page.get_by_role("dialog").inner_text()
        check("U10c 点恢复后当前值变成上一条", "深海蓝" in current, f"current={current!r}")
        check("U10d 恢复后仍能再恢复（反悔链没断）", page.get_by_role("button", name="恢复").count() > 0)
        check("U10e 换下来的值进了「上一条」", "商务藏蓝做配色" in panel,
              [l for l in panel.splitlines() if "上一条" in l])
        page.screenshot(path=SHOTS / "memory-02b-restored.png", full_page=True)

        # 6. 删除
        page.get_by_label("不再记住这条").first.click()
        page.wait_for_timeout(500)
        after_delete = page.get_by_role("dialog").inner_text()
        check("U11 删除后列表空", "还没有记住任何事" in after_delete, after_delete.replace("\n", " | ")[:120])

        page.reload(wait_until="networkidle")
        dismiss_settings(page)
        open_panel(page)
        check(
            "U12 删除也持久（刷新后不回来）",
            "还没有记住任何事" in page.get_by_role("dialog").inner_text(),
        )
        page.get_by_label("关闭").first.click()
        page.wait_for_timeout(200)

        # 7. 收起态也有入口
        page.get_by_label("收起边栏").first.click()
        page.wait_for_timeout(500)
        collapsed = page.get_by_role("button", name="记住的这些")
        check("U13 收起态有点得动的入口", collapsed.count() > 0, f"count={collapsed.count()}")
        if collapsed.count():
            collapsed.first.click()
            page.wait_for_timeout(400)
            check("U14 收起态点开也出面板", page.get_by_role("dialog").count() == 1)
        page.screenshot(path=SHOTS / "memory-03-collapsed.png")

        for e in errors:
            print("console:", e)
        check("U15 无页面报错", len(errors) == 0, json.dumps(errors, ensure_ascii=False)[:300])
        browser.close()

    print(f"\n{len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
