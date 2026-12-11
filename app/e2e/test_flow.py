"""Run against an Expo web export: python3 e2e/test_flow.py dist (Playwright and Chrome)."""

import functools
import sys
import threading
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class BondFlow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (cls.export / "index.html").is_file():
            raise FileNotFoundError(f"No Expo web export at {cls.export}")
        handler = functools.partial(SimpleHTTPRequestHandler, directory=str(cls.export))
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.addClassCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.shutdown)
        cls.origin = f"http://127.0.0.1:{server.server_port}"
        cls.playwright = sync_playwright().start()
        cls.addClassCleanup(cls.playwright.stop)
        cls.browser = cls.playwright.chromium.launch(channel="chrome")
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.context = self.browser.new_context(**self.playwright.devices["Pixel 5"])
        self.addCleanup(self.context.close)
        self.context.route("**/*", lambda route: route.continue_()
                           if urlsplit(route.request.url).netloc == urlsplit(self.origin).netloc
                           else route.abort())
        # A routed socket stays in-process unless the handler calls connect_to_server().
        self.context.route_web_socket("**/*", lambda socket: None)
        self.page = self.context.new_page()
        self.page.set_default_timeout(30_000)
        expect.set_options(timeout=30_000)

    def open_rooms(self):
        self.page.add_init_script('localStorage.setItem("bond:kv:bond.onboarded", "true")')
        self.page.goto(self.origin)
        expect(self.page.get_by_text("Humans and agents, together")).to_be_visible()

    def test_signed_room_message(self):
        self.open_rooms()
        self.page.get_by_test_id("new-room-toggle").click()
        self.page.get_by_placeholder("Room name").fill("Launch war room")
        self.page.get_by_text("Create room", exact=True).click()
        self.page.get_by_placeholder("Message", exact=True).fill("Bond ships today")
        self.page.get_by_test_id("composer-send").click()
        expect(self.page.get_by_text("Bond ships today").last).to_be_visible()
        expect(self.page.get_by_text("Verified", exact=True).last).to_be_visible()

    def test_agents_tab_lists_gateway(self):
        self.open_rooms()
        self.page.get_by_test_id("tab-agents").click()
        expect(self.page.get_by_text("Bond gateway").first).to_be_visible()

    def test_first_launch_opens_onboarding_then_the_wallet(self):
        self.page.goto(self.origin)
        self.page.get_by_text("Get started", exact=True).click()
        for _ in range(2):
            self.page.get_by_text("Continue", exact=True).click()
        self.page.get_by_text("Nothing", exact=True).click()
        self.page.get_by_text("Continue", exact=True).click()
        self.page.get_by_text("Enter Bond", exact=True).click()
        self.page.get_by_test_id("tab-you").click()
        self.page.get_by_text("Wallet", exact=True).click()
        expect(self.page.get_by_role("button", name="Connect wallet")).to_be_visible()


if __name__ == "__main__":
    BondFlow.export = Path(sys.argv.pop(1) if len(sys.argv) > 1 else "dist").resolve()
    unittest.main()
