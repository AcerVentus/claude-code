#!/usr/bin/env python3
"""Tests of the Ventus interface, run inside a real browser.

    VENTUS_BINARY=/path/to/ventus-or-overlaid-firefox python3 -m unittest -v tests/test_ui.py

The binary is either a real Ventus build or a stock Firefox with the development
overlay applied (scripts/dev-overlay.py). The browser runs headless with a throwaway
profile; each test class gets a fresh one. Set VENTUS_SCREENSHOTS to a directory to
keep pictures of the interface.
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import pathlib
import sys
import threading
import time
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from marionette import Browser  # noqa: E402

BINARY = os.environ.get("VENTUS_BINARY", "")
SCREENSHOTS = os.environ.get("VENTUS_SCREENSHOTS", "")
# Set to 1 to also print pictures of the browser's own interface (not the pages) into
# the test output, as base64 PNGs, for a machine whose screenshot files cannot be
# fetched.
SHOTS_IN_LOG = os.environ.get("VENTUS_SHOTS_IN_LOG", "") == "1"

# Every script starts with these: the window's Ventus controller and the Spaces list.
PRELUDE = """
const { VentusGlue } = ChromeUtils.importESModule("chrome://ventus/content/VentusGlue.sys.mjs");
const { VentusSpaces } = ChromeUtils.importESModule("chrome://ventus/content/VentusSpaces.sys.mjs");
const V = VentusGlue.forWindow(window);
const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
const tabInfo = () => gBrowser.tabs.map(t => ({
  label: t.label, pos: t._tPos, pinned: t.pinned, hidden: t.hidden, selected: t.selected,
  space: t.getAttribute("ventus-space"), spacePinned: t.hasAttribute("ventus-pinned"),
  container: t.userContextId,
}));
"""

PAGES = {
    "mail": ("Inbox", "#d9485f"),
    "calendar": ("Calendar", "#2f9e6e"),
    "music": ("Focus playlist", "#8b5cf6"),
    "docs": ("Project brief", "#4f6bed"),
    "news": ("Morning headlines", "#e8890c"),
    "trip": ("Lisbon itinerary", "#0ea5b7"),
    "shop": ("Order history", "#be4bdb"),
    "bank": ("Accounts", "#1c7c54"),
    "wiki": ("Reading list", "#6b7280"),
}


class DemoSite(http.server.BaseHTTPRequestHandler):
    """A few local pages with titles and icons, so that tabs look like tabs."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        name = self.path.strip("/").split(".")[0]
        title, color = PAGES.get(name, ("Page", "#888888"))
        if self.path.endswith(".svg"):
            body = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="{color}"/></svg>'
            kind = "image/svg+xml"
        else:
            body = (
                f'<!doctype html><meta charset="utf-8"><title>{title}</title><link rel="icon" href="/{name}.svg">'
                f'<body style="font:16px system-ui;margin:0;background:#fff;color:#222"><div style="height:140px;background:{color}"></div>'
                f'<main style="max-width:720px;margin:40px auto;padding:0 24px"><h1>{title}</h1>'
                "<p>A page served locally for the Ventus interface tests.</p></main>"
            )
            kind = "text/html"
        data = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


@unittest.skipUnless(BINARY, "set VENTUS_BINARY to a Ventus build or an overlaid Firefox")
class VentusTestCase(unittest.TestCase):
    """Starts one browser for the class."""

    prefs: dict = {}

    @classmethod
    def setUpClass(cls):
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), DemoSite)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        prefs = {
            # The demo pages are plain http on localhost.
            "dom.security.https_only_mode": False,
            # Nothing in these tests may reach the network.
            "ventus.update.enabled": False,
            "browser.newtabpage.enabled": False,
            "browser.startup.homepage": "about:blank",
        }
        prefs.update(cls.prefs)
        cls.browser = Browser(BINARY, prefs=prefs)
        try:
            cls.m = cls.browser.start()
            cls.wait_ready()
        except BaseException:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.browser.cleanup()

    @classmethod
    def wait_ready(cls):
        cls.m.wait_for(
            "return !!(window.gBrowserInit && gBrowserInit.delayedStartupFinished)",
            timeout=60,
            message="the browser window to finish starting",
        )
        cls.m.wait_for(
            PRELUDE + "return !!V && !!V.activeSpaceId;",
            message="the Ventus controller (is this a Ventus build or an overlaid Firefox?)",
        )

    @classmethod
    def url(cls, name: str) -> str:
        return f"http://127.0.0.1:{cls.server.server_address[1]}/{name}"

    def js(self, script: str, *args):
        return self.m.execute(PRELUDE + script, list(args))

    def wait(self, script: str, message: str = "", timeout: float = 20.0):
        return self.m.wait_for(PRELUDE + script, timeout=timeout, message=message)

    def open_tab(self, name: str, select: bool = False) -> None:
        """Open a demo page in a new tab and wait for its title."""
        self.js(
            "const t = gBrowser.addTrustedTab(arguments[0]); if (arguments[1]) gBrowser.selectedTab = t;",
            self.url(name),
            select,
        )
        title = PAGES[name][0]
        # The first page of a run also starts the first content process, which a slow
        # machine takes its time over.
        self.wait(f"return gBrowser.tabs.some(t => t.label == {json.dumps(title)});", f"the tab '{title}'", timeout=60)

    def labels(self, **where) -> list[str]:
        """Labels of the tabs matching every given property, in tab-strip order."""
        return [t["label"] for t in self.js("return tabInfo();") if all(t[k] == v for k, v in where.items())]

    def shot(self, name: str) -> None:
        if SCREENSHOTS:
            pathlib.Path(SCREENSHOTS).mkdir(parents=True, exist_ok=True)
            # Marionette stripes the address field while it is in control. Hide that.
            self.js("document.documentElement.removeAttribute('remotecontrol');")
            time.sleep(0.5)
            self.m.screenshot(pathlib.Path(SCREENSHOTS) / f"{name}.png")
            self.log_shot(name)

    def log_shot(self, name: str, width: int = 0, height: int = 0, scale: int = 1) -> None:
        """Print a picture of the window, or of its top left corner, into the output."""
        if not SHOTS_IN_LOG:
            return
        data = self.js(
            """
            const [width, height, scale] = arguments;
            const w = width || window.innerWidth, h = height || window.innerHeight;
            const canvas = document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
            canvas.width = w * scale;
            canvas.height = h * scale;
            const context = canvas.getContext("2d");
            context.scale(scale, scale);
            context.drawWindow(window, 0, 0, w, h, "rgb(255, 0, 255)");
            return canvas.toDataURL("image/png");
            """,
            width,
            height,
            scale,
        )
        print(f"\nVENTUS-SHOT {name} {data.split(',', 1)[1]}", file=sys.stderr, flush=True)

    def windows(self) -> list:
        """Every open window, as seen from the first one."""
        return self.js(
            """
            return [...Services.wm.getEnumerator(null)].map(w => ({
              first: w == window,
              // A window that has only just opened has no document element yet.
              type: w.document.documentElement?.getAttribute("windowtype") ?? null,
              url: w.location.href.slice(0, 80),
              ready: w.document.readyState,
              started: !!w.gBrowserInit?.delayedStartupFinished,
              ventus: !!w.document.documentElement?.hasAttribute("ventus"),
              chromehidden: w.document.documentElement?.getAttribute("chromehidden") ?? null,
            }));
            """
        )

    def wait_for_new_windows(self, count: int, timeout: float = 45.0) -> list:
        """Wait until `count` more browser windows have finished starting, and describe them."""
        deadline = time.monotonic() + timeout
        while True:
            everything = self.windows()
            new = [w for w in everything if not w["first"] and w["type"] == "navigator:browser"]
            if len(new) >= count and all(w["started"] for w in new):
                return new
            if time.monotonic() > deadline:
                log = "\n".join(self.browser.browser_log().splitlines()[-40:])
                self.fail(f"expected {count} more browser window(s) to start. Open windows: {json.dumps(everything, indent=1)}\nEnd of the browser's log:\n{log}")
            time.sleep(0.2)

    def close_new_windows(self) -> None:
        self.js("for (const w of [...Services.wm.getEnumerator(null)]) { if (w != window) { w.close(); } }")
        self.wait("return [...Services.wm.getEnumerator(null)].length == 1;", "the extra windows to close")

    def assert_no_ventus_errors(self):
        errors = [
            line
            for line in self.browser.browser_log().splitlines()
            if "JavaScript error" in line and "ventus" in line.lower()
        ]
        self.assertEqual(errors, [])


class LayoutTest(VentusTestCase):
    def test_window_is_marked_and_styled(self):
        self.assertTrue(self.js("return document.documentElement.hasAttribute('ventus');"))
        # The stylesheet is in effect: the toolbox sits over the sidebar.
        self.assertEqual(self.js("return getComputedStyle(gNavToolbox).position;"), "fixed")

    def test_sidebar_holds_toolbar_address_field_and_tabs(self):
        g = self.js(
            """
            return {
              sidebar: rect(document.getElementById("sidebar-container")),
              toolbox: rect(gNavToolbox),
              urlbar: rect(gURLBar),
              page: rect(document.getElementById("tabbrowser-tabbox")),
              switcher: rect(document.getElementById("ventus-switcher")),
              tabs: rect(gBrowser.tabContainer),
              width: window.innerWidth, height: window.innerHeight,
            };
            """
        )
        sidebar, page = g["sidebar"], g["page"]
        self.assertLess(sidebar["x"], 1)
        self.assertGreater(sidebar["w"], 200)
        self.assertLess(sidebar["w"], 420)
        # The page is to the right of the sidebar and takes the rest of the window.
        self.assertGreaterEqual(page["x"], sidebar["right"] - 1)
        self.assertGreater(page["w"], g["width"] - sidebar["w"] - 40)
        # Toolbar buttons, the address field and the tabs are all inside the sidebar.
        for part in ("toolbox", "urlbar", "tabs", "switcher"):
            self.assertGreaterEqual(g[part]["x"], sidebar["x"] - 1, part)
            self.assertLessEqual(g[part]["right"], sidebar["right"] + 1, part)
        self.assertLess(g["toolbox"]["bottom"], g["tabs"]["bottom"])
        # The Space switcher is at the bottom.
        self.assertGreater(g["switcher"]["y"], g["tabs"]["y"])
        self.assertGreater(g["switcher"]["bottom"], g["height"] - 40)
        self.shot("layout")
        self.log_shot("layout-top", 300, 230, 2)

    def test_window_background_is_the_spaces_colour(self):
        # macOS gives the window and the toolbar native backgrounds that are painted
        # instead of a background colour. Ventus must have turned both off.
        state = self.js(
            """
            return {
              root: getComputedStyle(document.documentElement).appearance,
              toolbox: getComputedStyle(gNavToolbox, "::after").appearance,
              colour: getComputedStyle(document.documentElement).backgroundColor,
            };
            """
        )
        self.assertEqual(state["root"], "none", state)
        self.assertEqual(state["toolbox"], "none", state)
        self.assertNotIn(state["colour"], ("rgba(0, 0, 0, 0)", "transparent"), state)

    def test_toolbar_order(self):
        ids = self.js("return [...CustomizableUI.getCustomizationTarget(document.getElementById('nav-bar')).children].map(e => e.id);")
        expected = ["ventus-sidebar-button", "back-button", "forward-button", "stop-reload-button", "urlbar-container"]
        if ids[: len(expected)] != expected:
            state = self.js(
                """
                const button = document.getElementById("ventus-sidebar-button");
                return {
                  children: arguments[0],
                  placements: CustomizableUI.getWidgetIdsInArea("nav-bar"),
                  buttonPlacement: CustomizableUI.getPlacementOfWidget("ventus-sidebar-button"),
                  buttonParent: button ? button.parentNode?.id || button.parentNode?.localName : null,
                  overflowing: document.getElementById("nav-bar").hasAttribute("overflowing"),
                  toolbarVersion: Services.prefs.getIntPref("ventus.ui.toolbarVersion", 0),
                  window: [window.innerWidth, window.innerHeight],
                };
                """,
                ids,
            )
            self.fail(f"the toolbar's first row is not in order: {json.dumps(state, indent=1)}")
        self.assertFalse(self.js("return document.getElementById('nav-bar').hasAttribute('overflowing');"))
        # Every button of the row, and the menu button, is visible inside the sidebar.
        g = self.js(
            """
            const ids = ["ventus-sidebar-button", "back-button", "forward-button", "stop-reload-button", "unified-extensions-button", "PanelUI-button"];
            return {
              mac: AppConstants.platform == "macosx",
              sidebar: rect(document.getElementById("sidebar-container")),
              field: rect(gURLBar),
              buttons: Object.fromEntries(ids.map(id => [id, rect(document.getElementById(id))])),
            };
            """
        )
        for name, button in g["buttons"].items():
            self.assertGreater(button["w"], 20, (name, g))
            self.assertGreaterEqual(button["x"], g["sidebar"]["x"], (name, g))
            self.assertLessEqual(button["right"], g["sidebar"]["right"], (name, g))
        b = g["buttons"]
        row = [b["ventus-sidebar-button"], b["back-button"], b["forward-button"], b["stop-reload-button"]]
        if g["mac"]:
            # The traffic lights come first. The extensions and menu buttons follow the
            # address field, on its row.
            self.assertGreaterEqual(b["ventus-sidebar-button"]["x"], 60, g)
            second = [g["field"], b["unified-extensions-button"], b["PanelUI-button"]]
            for left, right in zip(second, second[1:]):
                self.assertLessEqual(left["right"], right["x"] + 1, g)
                self.assertGreater(right["y"], b["back-button"]["bottom"] - 4, g)
        else:
            row += [b["unified-extensions-button"], b["PanelUI-button"]]
        for left, right in zip(row, row[1:]):
            self.assertLessEqual(left["right"], right["x"] + 1, g)

    def test_space_header_and_new_tab_row(self):
        self.assertEqual(self.js("return V.spaceHeader.querySelector('.ventus-space-name').value;"), "Home")
        self.assertTrue(self.js("const b = document.getElementById('tabs-newtab-button'); return !!b && b.getBoundingClientRect().height > 0;"))

    def test_private_window_has_layout_but_no_spaces(self):
        self.js("OpenBrowserWindow({ private: true });")
        try:
            self.wait_for_new_windows(1)
            result = self.js(
                """
                const win = [...Services.wm.getEnumerator("navigator:browser")].find(w => w != window);
                const P = VentusGlue.forWindow(win);
                return { ventus: win.document.documentElement.hasAttribute("ventus"), spaces: P?.spacesEnabled, list: win.document.getElementById("ventus-space-list")?.children.length };
                """
            )
        finally:
            self.close_new_windows()
        self.assertTrue(result["ventus"])
        self.assertIs(result["spaces"], False)

    def test_popup_window_keeps_firefox_layout(self):
        # A popup opened by the browser itself, and one opened by a page.
        self.open_tab("wiki", select=True)
        self.js(
            """
            window.openDialog(AppConstants.BROWSER_CHROME_URL, "_blank", "chrome,dialog=no,location,resizable,width=500,height=400", "about:blank");
            gBrowser.selectedBrowser.messageManager.loadFrameScript("data:,content.open('about:blank','_blank','width=400,height=300')", false);
            """
        )
        try:
            popups = self.wait_for_new_windows(2)
        finally:
            self.close_new_windows()
        self.assertEqual([w["ventus"] for w in popups], [False, False], popups)

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


class SpacesTest(VentusTestCase):
    def test_1_favorites_and_pinning(self):
        for name in ("mail", "calendar", "docs", "news"):
            self.open_tab(name)
        self.js(
            """
            for (const label of ["Inbox", "Calendar"]) gBrowser.pinTab(gBrowser.tabs.find(t => t.label == label));
            gBrowser.removeTab(gBrowser.tabs.find(t => !t.pinned && !["Project brief", "Morning headlines"].includes(t.label)));
            V.setPinnedInSpace(gBrowser.tabs.find(t => t.label == "Project brief"), true);
            gBrowser.selectedTab = gBrowser.tabs.find(t => t.label == "Morning headlines");
            """
        )
        self.assertEqual(self.labels(pinned=True), ["Inbox", "Calendar"])
        self.assertEqual(self.labels(spacePinned=True), ["Project brief"])
        # Favorites first, then tabs pinned in the Space, then today's tabs.
        self.assertEqual(self.labels(), ["Inbox", "Calendar", "Project brief", "Morning headlines"])
        self.shot("home-space")

    def test_2_new_tabs_open_on_top_of_today(self):
        self.open_tab("music")
        self.assertEqual(self.labels(pinned=False), ["Project brief", "Focus playlist", "Morning headlines"])

    def test_3_new_space_hides_other_tabs(self):
        space = self.js("const s = VentusSpaces.create({ name: 'Travel', icon: '\\u2708\\uFE0F', hue: 160 }); V.switchSpace(s.id); return s;")
        self.assertEqual(self.js("return V.activeSpaceId;"), space["id"])
        self.assertEqual(self.js("return document.documentElement.style.getPropertyValue('--ventus-hue');"), "160")
        tabs = self.js("return tabInfo();")
        for tab in tabs:
            if tab["pinned"]:
                self.assertFalse(tab["hidden"], "Favorites show in every Space")
            elif tab["space"] == space["id"]:
                self.assertFalse(tab["hidden"])
                self.assertTrue(tab["selected"], "a new Space starts with one new tab")
            else:
                self.assertTrue(tab["hidden"], tab["label"])
        self.open_tab("trip", select=True)
        self.open_tab("shop")
        self.assertEqual(sorted(self.labels(space=space["id"], hidden=False)), ["Lisbon itinerary", "New Tab", "Order history"])
        self.assertEqual(self.js("return document.getElementById('ventus-space-list').children.length;"), 2)
        self.shot("travel-space")

    def test_4_switching_back_restores_the_selected_tab(self):
        self.js("V.switchSpace(VentusSpaces.first.id);")
        self.assertEqual(self.js("return gBrowser.selectedTab.label;"), "Morning headlines")
        self.assertEqual(self.labels(hidden=False, pinned=False), ["Project brief", "Focus playlist", "Morning headlines"])
        self.js("V.switchSpaceByOffset(1);")
        self.assertEqual(self.js("return gBrowser.selectedTab.label;"), "Lisbon itinerary")
        self.js("V.switchSpaceByOffset(1);")
        self.assertEqual(self.js("return V.activeSpaceId;"), "home")

    def test_5_move_tab_to_another_space(self):
        travel = self.js("return VentusSpaces.all[1].id;")
        self.js("V.moveTabToSpace(gBrowser.tabs.find(t => t.label == 'Focus playlist'), arguments[0]);", travel)
        self.assertNotIn("Focus playlist", self.labels(hidden=False))
        self.assertIn("Focus playlist", self.labels(space=travel))

    def test_6_isolated_space_uses_its_own_container(self):
        travel = self.js("return VentusSpaces.all[1].id;")
        updated = self.js("VentusSpaces.update(arguments[0], { isolated: true }); return VentusSpaces.get(arguments[0]);", travel)
        self.assertTrue(updated["isolated"])
        self.assertGreater(updated["userContextId"], 0)
        self.js("V.switchSpace(arguments[0]);", travel)
        self.open_tab("bank")
        new = [t for t in self.js("return tabInfo();") if t["label"] == "Accounts"]
        self.assertEqual([t["container"] for t in new], [updated["userContextId"]])
        # Tabs in a Space that is not isolated stay in the default container.
        self.js("V.switchSpace('home');")
        self.open_tab("wiki")
        home = [t for t in self.js("return tabInfo();") if t["label"] == "Reading list"]
        self.assertEqual([(t["space"], t["container"]) for t in home], [("home", 0)])

    def test_7_clear_closes_todays_tabs_only(self):
        self.js("V.switchSpace('home'); gBrowser.selectedTab = gBrowser.tabs.find(t => t.label == 'Project brief'); V.clearToday();")
        self.wait("return !gBrowser.tabs.some(t => t.label == 'Morning headlines');")
        self.assertEqual(self.labels(space="home", pinned=False), ["Project brief"])
        self.assertEqual(self.labels(pinned=True), ["Inbox", "Calendar"])

    def test_8_deleting_a_space_keeps_its_tabs(self):
        travel = self.js("return VentusSpaces.all[1].id;")
        before = len(self.js("return tabInfo();"))
        self.js("V.deleteSpace(arguments[0]);", travel)
        tabs = self.js("return tabInfo();")
        self.assertEqual(len(tabs), before)
        self.assertEqual({t["space"] for t in tabs if not t["pinned"]}, {"home"})
        self.assertFalse(any(t["hidden"] for t in tabs))
        self.assertEqual(self.js("return VentusSpaces.all.length;"), 1)
        # The last Space cannot be deleted.
        self.js("V.deleteSpace('home');")
        self.assertEqual(self.js("return VentusSpaces.all.length;"), 1)

    def test_9_archive_closes_only_stale_unpinned_tabs(self):
        self.js("Services.prefs.setIntPref('ventus.tabs.archiveAfterHours', 12);")
        before = self.js("return tabInfo();")
        closed = self.js("return V.archiveStaleTabs(Date.now() + 13 * 3600 * 1000);")
        after = self.js("return tabInfo();")
        expected = [t["label"] for t in before if t["pinned"] or t["spacePinned"] or t["selected"]]
        self.assertEqual([t["label"] for t in after], expected)
        self.assertEqual(closed, len(before) - len(expected))
        self.assertGreater(closed, 0)
        # Turned off, it closes nothing.
        self.open_tab("news")
        self.js("Services.prefs.setIntPref('ventus.tabs.archiveAfterHours', 0);")
        self.assertEqual(self.js("return V.archiveStaleTabs(Date.now() + 1000 * 3600 * 1000);"), 0)

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


class CommandBarTest(VentusTestCase):
    # The address field has left the sidebar and floats over the page.
    FLOATING = "const b = rect(gURLBar), s = rect(document.getElementById('sidebar-container')); return gURLBar.hasAttribute('ventus-new-tab') && b.w > s.w + 100 && getComputedStyle(gURLBar).visibility == 'visible';"
    ESCAPE = "gURLBar.inputField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));"

    def test_1_new_tab_opens_the_command_bar_instead_of_a_tab(self):
        self.open_tab("docs", select=True)
        before = self.js("return gBrowser.tabs.length;")
        self.js("document.getElementById('cmd_newNavigatorTab').doCommand();")
        self.wait(self.FLOATING, "the command bar to open")
        state = self.js("return { tabs: gBrowser.tabs.length, focused: gURLBar.focused, value: gURLBar.value, bar: rect(gURLBar), width: window.innerWidth, height: window.innerHeight, sidebar: rect(document.getElementById('sidebar-container')) };")
        self.assertEqual(state["tabs"], before)
        self.assertTrue(state["focused"])
        self.assertEqual(state["value"], "")
        # Floating in the middle of the page, clear of the sidebar, in its upper part.
        centre = state["bar"]["x"] + state["bar"]["w"] / 2
        page_start = state["sidebar"]["x"] + state["sidebar"]["w"]
        self.assertAlmostEqual(centre, (page_start + state["width"]) / 2, delta=6)
        self.assertGreater(state["bar"]["x"], page_start)
        self.assertLess(state["bar"]["x"] + state["bar"]["w"], state["width"])
        self.assertGreater(state["bar"]["y"], state["height"] * 0.1)
        self.assertLess(state["bar"]["y"], state["height"] * 0.4)
        self.assertGreater(state["bar"]["w"], state["sidebar"]["w"] + 100)
        self.js("gURLBar.inputField.value = 'lisbon'; gURLBar.inputField.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'lisbon', inputType: 'insertText' }));")
        self.shot("command-bar")

    def test_2_enter_opens_a_new_tab_in_the_space(self):
        # Close the bar left open by the previous test, then use it the way a person
        # does: New Tab, type an address, wait for the suggestions, press Enter.
        self.js("gURLBar.handleRevert(); gURLBar.blur(); gBrowser.selectedBrowser.focus();")
        self.wait("return !gURLBar.hasAttribute('ventus-new-tab');")
        before = self.js("return gBrowser.tabs.length;")
        self.js("document.getElementById('cmd_newNavigatorTab').doCommand();")
        self.wait(self.FLOATING, "the command bar to open")
        self.m.execute_async(
            """
            const [address, done] = arguments;
            gURLBar.inputField.value = address;
            gURLBar.inputField.dispatchEvent(new InputEvent("input", { bubbles: true, data: address, inputType: "insertText" }));
            Promise.resolve(gURLBar.lastQueryContextPromise).then(() => {
              gURLBar.handleCommand(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
              done(true);
            });
            """,
            [self.url("news")],
        )
        self.wait("return gBrowser.selectedTab.label == 'Morning headlines';", "the new tab")
        self.assertEqual(self.js("return gBrowser.tabs.length;"), before + 1)
        self.assertEqual(self.js("return gBrowser.selectedTab.getAttribute('ventus-space');"), "home")
        self.assertIn("Project brief", self.labels())

    def test_3_one_escape_closes_it_and_leaves_the_page_alone(self):
        before = self.js("return { tabs: gBrowser.tabs.length, label: gBrowser.selectedTab.label };")
        self.js("document.getElementById('cmd_newNavigatorTab').doCommand();")
        self.wait(self.FLOATING, "the command bar to open")
        self.js(self.ESCAPE)
        self.wait("return !gURLBar.hasAttribute('breakout-extend') && !gURLBar.hasAttribute('ventus-new-tab');", "the command bar to close")
        self.wait("return gURLBar.value.includes('/news');", "the page's address to come back")
        self.assertFalse(self.js("return gURLBar.focused;"))
        self.assertLess(self.js("return rect(gURLBar).w;"), self.js("return rect(document.getElementById('sidebar-container')).w;"))
        self.assertEqual(self.js("return { tabs: gBrowser.tabs.length, label: gBrowser.selectedTab.label };"), before)

    def test_3b_clicking_away_closes_it(self):
        self.js("document.getElementById('cmd_newNavigatorTab').doCommand();")
        self.wait(self.FLOATING, "the command bar to open")
        self.js("gURLBar.blur(); gBrowser.selectedBrowser.focus();")
        self.wait("return !gURLBar.hasAttribute('breakout-extend') && !gURLBar.hasAttribute('ventus-new-tab');", "the command bar to close")
        self.wait("return gURLBar.value.includes('/news');", "the page's address to come back")

    def test_3c_floats_with_nothing_to_suggest_and_with_the_sidebar_hidden(self):
        # Firefox extends the address field only while it has suggestions to show.
        # The command bar must not depend on that.
        self.js("Services.prefs.setBoolPref('browser.urlbar.suggest.topsites', false); V.toggleSidebar();")
        self.wait("return document.documentElement.getAttribute('ventus-sidebar') == 'collapsed';")
        try:
            self.js("document.getElementById('cmd_newNavigatorTab').doCommand();")
            self.wait(self.FLOATING, "the command bar to open")
            self.m.execute_async("const done = arguments[arguments.length - 1]; Promise.resolve(gURLBar.lastQueryContextPromise).then(() => done(true));")
            state = self.js("return { open: gURLBar.view.isOpen, extended: gURLBar.hasAttribute('breakout-extend'), bar: rect(gURLBar), width: window.innerWidth, focused: gURLBar.focused };")
            self.assertFalse(state["open"], "this test needs an empty suggestion list")
            self.assertTrue(state["focused"])
            self.assertAlmostEqual(state["bar"]["x"] + state["bar"]["w"] / 2, state["width"] / 2, delta=4)
            self.shot("command-bar-empty")
            self.js(self.ESCAPE)
            self.wait("return !gURLBar.hasAttribute('ventus-new-tab');", "the command bar to close")
            self.assertEqual(self.js("return getComputedStyle(gURLBar).visibility;"), "hidden")
        finally:
            self.js("Services.prefs.clearUserPref('browser.urlbar.suggest.topsites'); if (document.documentElement.getAttribute('ventus-sidebar') == 'collapsed') { V.toggleSidebar(); }")

    def test_4_pref_restores_firefoxs_new_tab(self):
        self.js("Services.prefs.setBoolPref('ventus.commandBar.newTab', false);")
        before = self.js("return gBrowser.tabs.length;")
        self.js("document.getElementById('cmd_newNavigatorTab').doCommand();")
        self.wait(f"return gBrowser.tabs.length == {before + 1};", "a new tab")
        self.js("Services.prefs.clearUserPref('ventus.commandBar.newTab');")

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


class SidebarTest(VentusTestCase):
    KEY = "window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', [AppConstants.platform == 'macosx' ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));"

    def test_1_shortcut_collapses_the_sidebar(self):
        self.open_tab("docs", select=True)
        wide = self.js("return rect(document.getElementById('tabbrowser-tabbox'));")
        self.js(self.KEY)
        self.wait("return document.documentElement.getAttribute('ventus-sidebar') == 'collapsed';")
        self.wait("return document.getElementById('sidebar-container').getBoundingClientRect().right <= 0;", "the sidebar to slide away")
        page = self.js("return rect(document.getElementById('tabbrowser-tabbox'));")
        self.assertLess(page["x"], 20)
        self.assertGreater(page["w"], wide["w"] + 200)
        self.shot("sidebar-collapsed")

    def test_2_peek_shows_it_over_the_page(self):
        self.js("V._setPeek(true);")
        self.wait("return document.getElementById('sidebar-container').getBoundingClientRect().x >= 0;", "the sidebar to peek")
        page = self.js("return rect(document.getElementById('tabbrowser-tabbox'));")
        self.assertLess(page["x"], 20, "the page does not move while the sidebar peeks")
        self.shot("sidebar-peek")
        self.js("V._setPeek(false);")

    def test_3_shortcut_brings_it_back(self):
        self.js(self.KEY)
        self.wait("return !document.documentElement.hasAttribute('ventus-sidebar');")
        self.wait("return document.getElementById('tabbrowser-tabbox').getBoundingClientRect().x > 200;", "the page to move over")

    def test_4_space_editor(self):
        self.js("V.openSpaceEditor(V.activeSpaceId, V.spaceHeader);")
        self.wait("return V.spacePanel.state == 'open';", "the Space editor")
        counts = self.js("return { hues: V.spacePanel.querySelectorAll('[data-hue]').length, icons: V.spacePanel.querySelectorAll('[data-icon]').length };")
        self.assertEqual(counts["hues"], self.js("return VentusSpaces.HUES.length;"))
        self.assertEqual(counts["icons"], self.js("return VentusSpaces.ICONS.length;"))
        self.js("V.spacePanel.hidePopup();")

    def test_5_dark_theme(self):
        self.js("Services.prefs.setIntPref('ui.systemUsesDarkTheme', 1);")
        self.wait("return matchMedia('(prefers-color-scheme: dark)').matches;")
        self.shot("dark")
        self.js("Services.prefs.clearUserPref('ui.systemUsesDarkTheme');")

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


class PersistenceTest(VentusTestCase):
    def test_spaces_and_tabs_survive_a_restart(self):
        self.open_tab("docs")
        self.js("V.setPinnedInSpace(gBrowser.tabs.find(t => t.label == 'Project brief'), true);")
        work = self.js("const s = VentusSpaces.create({ name: 'Work', hue: 25 }); V.switchSpace(s.id); return s.id;")
        self.open_tab("mail", select=True)
        self.js("Services.prefs.setBoolPref('ventus.sidebar.collapsed', true);")
        time.sleep(1.0)

        type(self).m = self.browser.restart()
        self.wait_ready()
        self.wait("return gBrowser.tabs.some(t => t.label == 'Inbox') && gBrowser.tabs.some(t => t.label == 'Project brief');", "the session to be restored")
        self.assertEqual([s["name"] for s in self.js("return VentusSpaces.all;")], ["Home", "Work"])
        self.assertEqual(self.js("return V.activeSpaceId;"), work)
        tabs = {t["label"]: t for t in self.js("return tabInfo();")}
        self.assertEqual(tabs["Inbox"]["space"], work)
        self.assertFalse(tabs["Inbox"]["hidden"])
        self.assertEqual(tabs["Project brief"]["space"], "home")
        self.assertTrue(tabs["Project brief"]["spacePinned"])
        self.assertTrue(tabs["Project brief"]["hidden"])
        self.assertEqual(self.js("return document.documentElement.getAttribute('ventus-sidebar');"), "collapsed")
        self.assert_no_ventus_errors()


class UpdatesTest(VentusTestCase):
    MODULE = "const U = ChromeUtils.importESModule('chrome://ventus/content/VentusUpdates.sys.mjs');"

    def test_versions(self):
        cases = self.js(
            self.MODULE
            + """
            return [
              U.compareVersions("153.8.0-2", "153.8.0-1") > 0,
              U.compareVersions("153.9.0-1", "153.8.0-7") > 0,
              U.compareVersions("153.8.0esr-2", "153.8.0esr") > 0,
              U.compareVersions("153.9.0esr", "153.8.0esr-7") > 0,
              U.compareVersions("153.10.0esr", "153.9.0esr") > 0,
              U.compareVersions("153.8.0esr", "153.8.0-1") == 0,
              U.parseVersion("153.8.0esr").build == 1,
              U.compareVersions("153.10.0-1", "153.9.0-1") > 0,
              U.compareVersions("154.0-1", "153.10.1-3") > 0,
              U.compareVersions("153.8.0-1", "153.8.0-1") == 0,
              U.parseVersion("153.8") !== null,
              U.parseVersion("153.8.0esr-") === null,
              U.parseVersion("latest") === null,
              U.parseVersion("153.8.0esr-3").build == 3,
            ];
            """
        )
        self.assertEqual(cases, [True] * len(cases))

    def test_newest_release_ignores_everything_that_is_not_a_published_ventus_release(self):
        page = "https://github.com/example/ventus/releases/tag/"
        releases = [
            {"tag_name": "ventus-v153.8.0-1", "html_url": page + "a"},
            {"tag_name": "ventus-v153.9.0-1", "html_url": page + "b"},
            {"tag_name": "ventus-v153.9.0-2", "html_url": page + "c", "draft": True},
            {"tag_name": "ventus-v154.0.0-1", "html_url": page + "d", "prerelease": True},
            {"tag_name": "v999.0.0-1", "html_url": page + "e"},
            {"tag_name": "ventus-v999.0.0-1", "html_url": "https://evil.example/ventus"},
            {"tag_name": "ventus-vnonsense", "html_url": page + "f"},
            None,
        ]
        self.assertEqual(
            self.js(self.MODULE + "return U.newestRelease(arguments[0]);", releases),
            {"version": "153.9.0-1", "url": page + "b"},
        )
        self.assertIsNone(self.js(self.MODULE + "return U.newestRelease({ message: 'rate limited' });"))

    def test_the_notice_only_opens_release_pages_of_its_own_repository(self):
        feed = "https://api.github.com/repos/Example/Ventus/releases?per_page=30"
        pages = self.js(self.MODULE + "return U.releasePages(arguments[0]);", feed)
        self.assertEqual(pages, "https://github.com/Example/Ventus/releases/tag/")
        for other in ("https://example.com/repos/a/b/releases", "http://api.github.com/repos/a/b/releases", "", None):
            self.assertIsNone(self.js(self.MODULE + "return U.releasePages(arguments[0]);", other))
        releases = [
            {"tag_name": "ventus-v999.0.0", "html_url": "https://github.com/someone-else/ventus/releases/tag/ventus-v999.0.0"},
            {"tag_name": "ventus-v998.0.0", "html_url": "https://github.com/example/ventus/issues/1"},
            {"tag_name": "ventus-v997.0.0", "html_url": "https://user:secret@github.com/example/ventus/releases/tag/x"},
            {"tag_name": "ventus-v153.9.0esr", "html_url": "https://github.com/example/ventus/releases/tag/ventus-v153.9.0esr"},
        ]
        self.assertEqual(
            self.js(self.MODULE + "return U.newestRelease(arguments[0], null, arguments[1]);", releases, pages),
            {"version": "153.9.0esr", "url": releases[3]["html_url"]},
        )

    def test_a_release_counts_once_it_has_this_platforms_package(self):
        page = "https://github.com/example/ventus/releases/tag/"
        releases = [
            {"tag_name": "ventus-v153.8.0-1", "html_url": page + "a", "assets": [
                {"name": "ventus-153.8.0-1-windows-x64.zip"}, {"name": "ventus-153.8.0-1-macos-arm64.dmg"}]},
            {"tag_name": "ventus-v153.9.0-1", "html_url": page + "b", "assets": [
                {"name": "ventus-153.9.0-1-windows-x64.zip"}, {"name": "SHA256SUMS"}, None]},
            {"tag_name": "ventus-v153.10.0-1", "html_url": page + "c"},
        ]
        newest = self.MODULE + "return U.newestRelease(arguments[0], arguments[1])?.version ?? null;"
        self.assertEqual(self.js(newest, releases, "-windows-x64.zip"), "153.9.0-1")
        self.assertEqual(self.js(newest, releases, "-macos-arm64.dmg"), "153.8.0-1")
        self.assertIsNone(self.js(newest, releases, "-macos-x64.dmg"))
        # A platform Ventus is not released for, such as a development build on Linux.
        self.assertEqual(self.js(newest, releases, None), "153.10.0-1")
        ending = self.js(self.MODULE + "return [U.packageEnding(), Services.appinfo.OS, Services.appinfo.XPCOMABI];")
        expected = {"WINNT": ["-windows-x64.zip"], "Darwin": ["-macos-arm64.dmg", "-macos-x64.dmg"]}.get(ending[1], [None])
        self.assertIn(ending[0], expected, ending)
        if ending[0]:
            self.assertEqual("arm64" in ending[0], ending[2].startswith("aarch64"), ending)

    def test_update_notice(self):
        self.js("V.showUpdate({ version: '999.0.0-1', url: 'https://github.com/example/ventus/releases/tag/x' });")
        pill = self.js("const p = document.getElementById('ventus-update-pill'); return { hidden: p.hidden, label: p.getAttribute('label'), height: p.getBoundingClientRect().height };")
        self.assertFalse(pill["hidden"])
        self.assertIn("999.0.0-1", pill["label"])
        self.assertGreater(pill["height"], 0)
        self.js("V.showUpdate(null);")
        self.assertTrue(self.js("return document.getElementById('ventus-update-pill').hidden;"))


class HardeningTest(VentusTestCase):
    # These are checked with the test harness's own prefs left out of the way, and
    # without the ones Firefox's automation applies to itself (it turns tracker
    # blocking off, for one).
    prefs = {"remote.prefs.recommended": False}

    def test_default_prefs(self):
        expected = {
            "datareporting.healthreport.uploadEnabled": False,
            "toolkit.telemetry.enabled": False,
            "app.shield.optoutstudies.enabled": False,
            "browser.search.suggest.enabled": False,
            "browser.region.network.url": "",
            "network.trr.mode": 2,
            "network.captive-portal-service.enabled": False,
            "network.connectivity-service.enabled": False,
            "security.OCSP.enabled": 0,
            "security.pki.crlite_mode": 2,
            "browser.sessionstore.privacy_level": 2,
            "devtools.chrome.enabled": False,
            "devtools.debugger.remote-enabled": False,
            "nimbus.rollouts.enabled": False,
            "privacy.globalprivacycontrol.enabled": True,
            "network.IDN_show_punycode": True,
            "security.ssl.require_safe_negotiation": True,
            "security.cert_pinning.enforcement_level": 2,
            "xpinstall.signatures.required": True,
            "pdfjs.enableScripting": False,
            "sidebar.verticalTabs": True,
        }
        actual = self.js(
            """
            const defaults = Services.prefs.getDefaultBranch("");
            const out = {};
            for (const name of arguments[0]) {
              const type = defaults.getPrefType(name);
              out[name] = type == defaults.PREF_BOOL ? defaults.getBoolPref(name) : type == defaults.PREF_INT ? defaults.getIntPref(name) : type == defaults.PREF_STRING ? defaults.getStringPref(name) : null;
            }
            return out;
            """,
            list(expected),
        )
        self.assertEqual(actual, expected)
        # Strict tracking protection is in effect, not only named in a default: Firefox
        # takes the level from the user's setting and derives the rest from it.
        self.wait(
            "return Services.prefs.getStringPref('browser.contentblocking.category', '') == 'strict'"
            " && Services.prefs.getBoolPref('privacy.trackingprotection.enabled');",
            "tracking protection to be Strict and blocking trackers",
        )
        effective = self.js(
            """
            return {
              category: Services.prefs.getStringPref("browser.contentblocking.category"),
              trackers: Services.prefs.getBoolPref("privacy.trackingprotection.enabled"),
              social: Services.prefs.getBoolPref("privacy.trackingprotection.socialtracking.enabled"),
              fingerprinters: Services.prefs.getBoolPref("privacy.trackingprotection.fingerprinting.enabled"),
              cookies: Services.prefs.getIntPref("network.cookie.cookieBehavior"),
            };
            """
        )
        self.assertEqual(effective, {"category": "strict", "trackers": True, "social": True, "fingerprinters": True, "cookies": 5})
        # HTTPS-Only is a default too; the other test classes turn it off for localhost.
        self.assertTrue(self.js("return Services.prefs.getDefaultBranch('').getBoolPref('dom.security.https_only_mode');"))

    def test_policies_are_active(self):
        self.assertEqual(self.js("return Services.policies.status == Services.policies.ACTIVE;"), True)
        active = self.js("return Services.policies.getActivePolicies();")
        self.assertTrue(active.get("DisableTelemetry"))
        self.assertTrue(active.get("DisableAppUpdate"))
        self.assertIn("uBlock0@raymondhill.net", active.get("ExtensionSettings", {}))

    def test_telemetry_upload_is_off(self):
        self.assertFalse(self.js("return Services.prefs.getBoolPref('datareporting.healthreport.uploadEnabled');"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
