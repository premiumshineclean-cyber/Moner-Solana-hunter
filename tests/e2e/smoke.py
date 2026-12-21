"""Phone-sized smoke test of the whole app against the offline API stand-in.

Run: python3 tests/e2e/smoke.py [--shots DIR]
Serves docs/ locally, injects tests/mock-api.js in place of the network,
walks every screen at 390x844 and fails on any console error or page error.
"""

import argparse
import base64
import datetime
import functools
import http.server
import json
import pathlib
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
CHROME = "/usr/bin/google-chrome"


def serve():
    handler = functools.partial(
        http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "docs")
    )
    handler.log_message = lambda *a, **k: None
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", default=None)
    args = ap.parse_args()
    shots = pathlib.Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    httpd = serve()
    base = f"http://127.0.0.1:{httpd.server_address[1]}/"
    mock = (ROOT / "tests" / "mock-api.js").read_text()
    init = mock + "\nwindow.fetch = createMockFetch();\nwindow.WebSocket = MockWebSocket;\n"
    errors = []
    checks = []

    def check(name, cond):
        checks.append((name, bool(cond)))
        if not cond:
            errors.append(f"check failed: {name}")

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844},
            device_scale_factor=2,
            is_mobile=True,
            has_touch=True,
            locale="ar",
        )
        ctx.add_init_script(init)
        # Market data is mocked in the page; other hosts (token logos) get a blank image offline.
        blank = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=')
        ctx.route(lambda url: not url.startswith(base), lambda route: route.fulfill(status=200, content_type='image/png', body=blank) if route.request.resource_type == 'image' else route.abort())
        page = ctx.new_page()
        page.on(
            "console",
            lambda m: (
                errors.append(f"console.{m.type}: {m.text}")
                if m.type == "error"
                else None
            ),
        )
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.on(
            "requestfailed",
            lambda r: (
                errors.append(f"requestfailed: {r.url}")
                if r.url.startswith(base)
                else None
            ),
        )

        def shot(name):
            if shots:
                page.screenshot(path=str(shots / f"{name}.png"), full_page=False)

        page.goto(base + "#/")
        page.wait_for_selector("text=ابدأ أول فحص", timeout=15000)
        shot("01-first-run")
        page.click("text=ابدأ أول فحص")
        page.wait_for_selector(".brief", timeout=60000)
        page.wait_for_function(
            "() => window.__moner && window.__moner.state.perps && window.__moner.state.memes",
            timeout=90000,
        )
        page.wait_for_timeout(300)
        check("briefing mentions bitcoin", "بيتكوين" in page.inner_text(".brief"))
        check("live chip ok", page.get_attribute("#live", "data-state") == "ok")
        check("whole-market line", "ترليون" in page.inner_text(".brief-meta"))
        check("hunt shows one best trade", page.locator(".hunt-best").count() == 1)
        check("best trade carries its plan", page.locator(".hunt-best .hb-plan, .hunt-best .hb-rules").count() >= 1)
        check("hunt ranks the rest", page.locator(".pick-list .pick-row").count() >= 1)
        check("hunt reads the watcher", "السيرفر شغّال" in page.inner_text("#hunt-status"))
        shot("02-hunt")

        page.goto(base + "#/overview")
        page.wait_for_selector(".next .next-title", timeout=15000)
        check("overview leads with one decision", page.locator(".next .next-title").count() == 1)
        shot("02b-overview")

        page.goto(base + "#/live")
        page.wait_for_selector("h1:has-text('السيرفر 24/7')", timeout=15000)
        page.wait_for_selector(".row.win", timeout=15000)
        check("paper trades that won", page.locator(".row.win").count() >= 1)
        check("paper trades that lost", page.locator(".row.loss").count() >= 1)
        check("equity line drawn", page.locator("svg.spark").count() >= 1)
        shot("18-live")

        page.goto(base + "#/trends")
        page.wait_for_selector("h1:has-text('الترندات العالمية')", timeout=15000)
        page.wait_for_selector(".pre-card", timeout=15000)
        check("trend with no coin yet", page.locator(".pre-card").count() >= 1)
        check("hot trends listed", page.locator(".hot-list li").count() >= 1)
        check("trend tab marked", page.get_attribute(".tabbar a[data-tab=trends]", "aria-current") == "page")
        shot("19-trends")

        page.goto(base + "#/perps")
        page.wait_for_selector("h1:has-text('صفقات الرافعة')")
        tickets = page.locator("a.ticket").count()
        rows = page.locator(".rows a.row").count()
        check("perps screen lists markets", tickets + rows >= 3)
        shot("03-perps")
        page.click("text=بيع")
        page.click("text=الكل")

        coin = "BTC"
        page.goto(base + f"#/perp/{coin}")
        page.wait_for_selector("#perp-chart canvas", timeout=30000)
        check("perp chart drawn", page.locator("#perp-chart canvas").count() > 0)
        check("backtest table", page.locator(".tbl tbody tr").count() >= 4)
        check("tables keep their columns", page.evaluate("() => [...document.querySelectorAll('table td, table th')].every((c) => getComputedStyle(c).display === 'table-cell')"))
        check("robustness folds", page.locator(".folds div").count() == 4)
        check("funding on three venues", "Binance" in page.inner_text("main"))
        check("active hours bars", page.locator(".hours span").count() == 24)
        paper_btn = page.locator("[data-act=paper-perp]")
        if paper_btn.count():
            if paper_btn.inner_text().strip() == "تتبّع تجريبياً":
                paper_btn.click()
            check("signal tracked on paper", "متتبَّعة تجريبياً" in paper_btn.inner_text())
        if page.locator("#lev").count():
            page.fill("#lev", "5")
            page.dispatch_event("#lev", "input")
            check("leverage readout updates", "5×" in page.inner_text("#lev-val"))
            page.click("text=انسخ الخطة")
            page.click("text=راقب الصفقة")
        shot("04-perp-detail")
        page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        shot("05-perp-backtest")

        page.goto(base + "#/memes")
        page.wait_for_selector("h1:has-text('صيد عملات الميم')")
        check("meme rows", page.locator(".rows a.row").count() >= 3)
        check(
            "an avoided coin is labelled", page.locator(".verdict.avoid").count() >= 1
        )
        shot("06-memes")

        mints = page.evaluate("() => window.MOCK_MINTS")
        page.goto(base + f"#/meme/{mints['pass']}")
        page.wait_for_selector("#meme-chart canvas", timeout=30000)
        check("meme plan stage is zone", "داخل منطقة الدخول" in page.inner_text("main"))
        shot("07-meme-detail")
        page.fill("#m-snipers_pct", "20")
        page.click("text=أعد الفحص بهذه القيم")
        page.wait_for_timeout(200)
        check("manual entry adds a warning", "القنّاصون" in page.inner_text("main"))
        page.click("text=املأ البنادل والقنّاصين من السلسلة")
        page.wait_for_timeout(600)
        check("on-chain check answers", "ما لقينا عمليات" in page.inner_text("body"))
        page.click("text=راقب العملة")

        page.goto(base + "#/memes")
        page.fill("#ca", "not a mint")
        page.click("button:has-text('افحص')")
        check("bad address stays on list", page.url.endswith("#/memes"))

        page.goto(base + "#/alerts")
        page.wait_for_selector("h1:has-text('التنبيهات')")
        check("watched plans listed", page.locator(".rows li").count() >= 2)
        page.click("text=افحص الآن")
        page.wait_for_timeout(300)
        shot("08-alerts")

        page.goto(base + "#/wallet")
        page.fill("#evm", "0x1111111111111111111111111111111111111111")
        page.dispatch_event("#evm", "change")
        page.wait_for_selector("text=قيمة الحساب", timeout=10000)
        page.fill("#sol", "Creator1111111111111111111111111111111111")
        page.dispatch_event("#sol", "change")
        page.wait_for_selector("text=SOL", timeout=10000)
        shot("09-wallet")

        page.goto(base + "#/positions")
        page.wait_for_selector("h1:has-text('مراكزي')")
        page.wait_for_selector(".lvl", timeout=30000)
        main_text = page.inner_text("main")
        check("position without stop is flagged", "ما في وقف خسارة" in main_text)
        check("real results from fills", page.locator(".meter").count() >= 1 and "صفقات مغلقة" in main_text)
        now = datetime.datetime.now()
        if now.hour or now.minute > 10:  # the mock loss closed 5 minutes ago and must fall on today
            check("daily loss limit stops the day", "وصلت حد الخسارة اليومي" in main_text)
        shot("11-positions")
        page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        shot("12-positions-results")

        page.goto(base + "#/paper")
        page.wait_for_selector("h1:has-text('التداول التجريبي')")
        paper_n = page.evaluate("() => (JSON.parse(localStorage.getItem('moner:v1')).paper || []).length")
        check("signals logged as paper trades", paper_n >= 2)
        page.click("[data-act=paper-advance]")
        page.wait_for_timeout(500)
        check("strategy board with overrides", page.locator("[data-act=strat-ov]").count() >= 3)
        shot("13-paper")

        page.goto(base + "#/radar")
        page.wait_for_selector("h1:has-text('رادار الإطلاقات')")
        page.wait_for_selector(".launch-row", timeout=20000)
        page.click("[data-act=radar-filter][data-v=all]")
        page.wait_for_timeout(1500)
        check("radar lists the streamed launches", page.locator(".launch-row").count() >= 6)
        main_text = page.inner_text("main")
        check("serial launcher flagged", "متسلسل" in main_text)
        check("radar news from DexScreener", page.locator(".news-row").count() >= 1)
        shot("14-radar")
        good = page.evaluate("() => MOCK_LAUNCHES[0].mint")
        page.goto(base + "#/launch/" + good)
        page.wait_for_selector("h2:has-text('الخطة')", timeout=20000)
        page.wait_for_selector(".checklist li.ok", timeout=20000)
        main_text = page.inner_text("main")
        check("launch plan cites the rules", "×4 فيديو" in main_text)
        check("on-chain check shown", "بلوك الإنشاء" in main_text)
        shot("15-launch")
        page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        shot("16-launch-plan")
        page.goto(base + "#/radar/setup")
        page.wait_for_selector("h1:has-text('قائمتي')")
        page.fill("#r-kw", "mockcat\nai agent")
        page.dispatch_event("#r-kw", "change")
        page.wait_for_timeout(300)
        kws = page.evaluate("() => JSON.parse(localStorage.getItem('moner:v1')).settings.radarKeywords")
        check("radar keywords saved", kws == ["mockcat", "ai agent"])
        shot("17-radar-setup")

        for route, title in [
            ("#/journal", "دفتر الصفقات"),
            ("#/calc", "حاسبة"),
            ("#/settings", "الإعدادات"),
            ("#/sources", "مصادر البيانات"),
            ("#/guide", "كيف يعمل"),
            ("#/more", "المزيد"),
        ]:
            page.goto(base + route)
            page.wait_for_selector(f"h1:has-text('{title}')")
        page.goto(base + "#/calc")
        page.fill("#c-stop", "99500")
        page.dispatch_event("#c-stop", "input")
        check("calculator reacts", "0.50%" in page.inner_text("#calc-out"))
        shot("10-calc")

        layout = page.evaluate(
            "() => document.documentElement.scrollWidth <= window.innerWidth + 1"
        )
        check("no horizontal overflow", layout)
        browser.close()
    httpd.shutdown()
    print(
        json.dumps({"checks": checks, "errors": errors}, ensure_ascii=False, indent=1)
    )
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
