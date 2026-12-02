# -*- coding: utf-8 -*-
"""批注台「上传 PPT → 点段落改字 → 下载」全链路验收。

为什么必须走真 UI：
    textMatch / textEdit 各自单测过，但把它们接起来的是 SlideMarkup。
    「按钮点不到」「改完下载的文件对不对」只有真点一遍才知道。

用法：先 pnpm dev 或 python -m http.server 8090 --directory dist，再跑本脚本。
"""
import base64
import pathlib
import re
import sys
import zipfile

from playwright.sync_api import sync_playwright

REPO = pathlib.Path(r"D:\21952\Documents\p着玩\bro问我DS网页版报表PPT")
PPTX = REPO / "20261121_V4_2026年辅料采购年终汇报.pptx"
OUT = REPO / "main/chat-demo/verify/ui-text-downloaded.pptx"
SHOTS = REPO / "main/chat-demo/verify/shots"
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
URL = "http://localhost:8090/"

FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))
    if not ok:
        FAILS.append(name)


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=EDGE, headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

        page.goto(URL, wait_until="networkidle")
        # 首次可能自动弹设置窗
        close = page.get_by_label("关闭")
        if close.count():
            close.first.click()
            page.wait_for_timeout(300)

        # 1. 打开「给我的 PPT 提意见」入口
        entry = page.get_by_role("button", name=re.compile("给我的 PPT 提意见"))
        check("U1 入口可见", entry.count() > 0)
        entry.first.click()
        page.wait_for_timeout(500)
        dialog = page.get_by_role("dialog")
        check("U2 批注台已打开", dialog.is_visible())
        page.screenshot(path=SHOTS / "tm01-empty.png")

        # 2. 上传 pptx
        with page.expect_file_chooser() as fc:
            page.get_by_text("选 PPT 文件").click()
        fc.value.set_files(str(PPTX))
        page.wait_for_timeout(2500)
        page.screenshot(path=SHOTS / "tm02-loaded.png")
        body = dialog.inner_text()
        check("U3 读到了页数提示", "读到了" in body or "第 1 页" in body, body[:120].replace("\n", " | "))
        check("U4 出现文件名", "20261121_V4" in body, "")
        check("U5 出现下载按钮", "下载改好的 PPT" in body)

        # 3. 点页面列表里的第 6 页
        page6 = page.get_by_role("button", name=re.compile(r"^第 6 页"))
        check("U6 页列表有第 6 页", page6.count() > 0, f"{page6.count()} 个")
        if page6.count():
            page6.first.click()
            page.wait_for_timeout(400)
        page.screenshot(path=SHOTS / "tm03-page6.png")

        # 4. 点一段文字开始改
        seg = page.locator("[class*=segRow]").first
        check("U7 第 6 页有可点段落", seg.count() > 0, f"{seg.count()} 段")
        original = seg.inner_text() if seg.count() else ""
        seg.first.click()
        page.wait_for_timeout(300)
        page.screenshot(path=SHOTS / "tm04-edit-open.png")

        # 5. 填新文字并添加
        ta = dialog.locator("textarea").last
        check("U8 编辑框出现", ta.is_visible())
        ta.fill("三、到货质量：合格率与问题分布")
        page.get_by_role("button", name="添加").click()
        page.wait_for_timeout(400)
        body2 = dialog.inner_text()
        check("U9 意见已加入", "会写进文件" in body2, "")
        page.screenshot(path=SHOTS / "tm05-added.png")

        # 6. 下载
        btn = page.get_by_role("button", name="下载改好的 PPT")
        check("U10 下载按钮可用", btn.is_enabled())
        with page.expect_download(timeout=20000) as dl_info:
            btn.click()
        dl = dl_info.value
        dl.save_as(str(OUT))
        check("U11 下载成功", OUT.exists(), f"{OUT.stat().st_size if OUT.exists() else 0} 字节")
        page.screenshot(path=SHOTS / "tm06-downloaded.png")

        check("U12 无页面报错", len(errors) == 0, errors[:2])
        browser.close()

    # 7. 产物校验：只改了第 6 页，其他逐字节不变
    if OUT.exists():
        with zipfile.ZipFile(PPTX) as a, zipfile.ZipFile(OUT) as b:
            na, nb = set(a.namelist()), set(b.namelist())
            check("F1 文件条目集合不变", na == nb, f"差 {na ^ nb}")
            changed = [n for n in na & nb if a.read(n) != b.read(n)]
            check("F2 只有第 6 页变了", changed == ["ppt/slides/slide6.xml"], changed)
            xml = b.read("ppt/slides/slide6.xml").decode("utf-8")
            check("F3 新文字已写入", "合格率与问题分布" in xml)
            check("F4 旧文字已不在该段", xml.count("三、到货质量复盘") == 0,
                  f"残留 {xml.count('三、到货质量复盘')} 次")

    print()
    if FAILS:
        print(f"失败 {len(FAILS)} 项：{FAILS}")
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
