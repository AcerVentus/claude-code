#!/usr/bin/env python3
"""Tests of the Ventus interface, run inside a real browser.

    VENTUS_BINARY=/path/to/ventus-or-overlaid-firefox python3 -m unittest -v tests/test_ui.py

The binary is either a real Ventus build or a stock Firefox with the development
overlay applied (scripts/dev-overlay.py). The browser runs headless with a throwaway
profile; each test class gets a fresh one. Set VENTUS_SCREENSHOTS to a directory to
keep pictures of the interface.

The tests that drag tabs need a browser window on a screen, because a browser without
one has nothing to drag with. On Linux without a display they are skipped; run the
file under xvfb-run to include them.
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
    # A page with enough running text for Firefox to offer Reader View.
    "article": ("On winds", "#3b5bdb"),
}

ARTICLE = "".join(
    f"<p>{text} " + " ".join(["The wind crossed the bay before noon and turned the boats on their moorings."] * 6) + "</p>"
    for text in ("First.", "Second.", "Third.", "Fourth.", "Fifth.", "Sixth.")
)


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
                + (f"<article>{ARTICLE}</article>" if name == "article" else "<p>A page served locally for the Ventus interface tests.</p>")
                + "</main>"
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
    # A browser without a window on screen has no drag service. Classes that drag set
    # this to False and need a display.
    headless = True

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
        cls.browser = Browser(BINARY, prefs=prefs, headless=cls.headless)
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

    def test_toolbar_buttons_never_overlap(self):
        """Whatever the sidebar's width and however many buttons the toolbar has."""
        extra = ["home-button", "print-button", "history-panelmenu"]
        measure = """
            const bar = document.getElementById("nav-bar");
            const shown = [...bar.querySelectorAll("toolbarbutton, toolbaritem")].filter(e => {
              const r = e.getBoundingClientRect();
              return e.id && r.width > 0 && r.height > 0 && !e.closest("#urlbar-container, .titlebar-buttonbox-container") &&
                     !e.querySelector("toolbarbutton") && getComputedStyle(e).visibility == "visible";
            });
            return {
              sidebar: rect(document.getElementById("sidebar-container")),
              overflowing: bar.hasAttribute("overflowing"),
              buttons: shown.map(e => ({ id: e.id, ...rect(e) })),
            };
        """
        # A width, held to what the sidebar allows, or nothing for the usual width.
        resize = "if (arguments[0]) { V._showSidebarWidth(arguments[0]); } else { document.getElementById('sidebar-container').style.width = ''; }"
        try:
            self.js("for (const id of arguments[0]) CustomizableUI.addWidgetToArea(id, 'nav-bar');", extra)
            least = self.js("return V.sidebarWidthLimits.least;")
            for width in (0, 120, 200, 236, 420, 120):
                self.js(resize, width)
                # Firefox moves buttons in and out of the "more tools" menu a moment
                # after the width changes.
                time.sleep(1.0)
                g = self.js(measure)
                if width == 120:
                    self.assertGreaterEqual(g["sidebar"]["w"], least, "the sidebar can be made narrower than its toolbar")
                    self.assertTrue(g["overflowing"], g)
                    # The buttons that are always there stay, in two rows.
                    self.assertTrue({"ventus-sidebar-button", "back-button", "forward-button", "reload-button", "unified-extensions-button", "PanelUI-menu-button", "nav-bar-overflow-button"} <= {b["id"] for b in g["buttons"]}, g)
                if width == 420:
                    self.assertFalse(g["overflowing"], g)
                    self.assertTrue(set(extra) <= {b["id"] for b in g["buttons"]}, g)
                for b in g["buttons"]:
                    self.assertGreaterEqual(b["x"], g["sidebar"]["x"], (width, b, g))
                    self.assertLessEqual(b["right"], g["sidebar"]["right"], (width, b, g))
                buttons = g["buttons"]
                for i, a in enumerate(buttons):
                    for b in buttons[i + 1 :]:
                        apart = a["right"] <= b["x"] + 1 or b["right"] <= a["x"] + 1 or a["bottom"] <= b["y"] + 1 or b["bottom"] <= a["y"] + 1
                        self.assertTrue(apart, f"at sidebar width {g['sidebar']['w']}, {a['id']} and {b['id']} overlap: {a} {b}")
        finally:
            self.js(resize, 0)
            self.js("for (const id of arguments[0]) CustomizableUI.removeWidgetFromArea(id);", extra)
            time.sleep(0.5)

    def test_strip_above_the_page_is_in_place(self):
        g = self.js(
            """
            const strip = document.getElementById("ventus-titlebar");
            return {
              strip: rect(strip),
              sidebar: rect(document.getElementById("sidebar-container")),
              page: rect(document.getElementById("tabbrowser-tabbox")),
              buttons: rect(document.querySelector("#nav-bar > .titlebar-buttonbox-container")),
              titlebar: document.documentElement.hasAttribute("customtitlebar"),
              mac: AppConstants.platform == "macosx",
              window: window.innerWidth,
            };
            """
        )
        # Whether Windows treats it as a title bar is tested in WindowDragTest: the
        # style that says so cannot be read back from here.
        self.assertEqual(g["strip"]["y"], 0, g)
        # From the sidebar to the window's edge (or its buttons), down to the page.
        self.assertAlmostEqual(g["strip"]["x"], g["sidebar"]["right"], delta=10, msg=str(g))
        self.assertAlmostEqual(g["strip"]["bottom"], g["page"]["y"], delta=1, msg=str(g))
        self.assertGreater(g["strip"]["w"], g["page"]["w"] - 160, g)
        if g["titlebar"] and not g["mac"]:
            # Windows and Linux: as tall as a title bar, and clear of the window buttons.
            self.assertGreaterEqual(g["strip"]["h"], 30, g)
            self.assertLessEqual(g["strip"]["right"], g["buttons"]["x"] + 1, g)

    def test_new_tab_row_stays_put_when_the_list_scrolls(self):
        before = self.js("return gBrowser.tabs.length;")
        try:
            self.js("for (let i = 0; i < 40; i++) gBrowser.addTrustedTab('about:blank', { skipAnimation: true });")
            self.wait("return gBrowser.tabContainer.hasAttribute('overflow');", "the tab list to need scrolling")
            g = self.js(
                """
                return {
                  inList: rect(document.getElementById("tabs-newtab-button")),
                  below: rect(document.getElementById("vertical-tabs-newtab-button")),
                  divider: rect(document.getElementById("ventus-today-divider")),
                };
                """
            )
            self.assertGreater(g["inList"]["h"], 20, g)
            self.assertGreaterEqual(g["inList"]["y"], g["divider"]["bottom"] - 1, g)
            self.assertEqual(g["below"]["h"], 0, g)
        finally:
            self.js("for (const t of gBrowser.tabs.slice(arguments[0])) gBrowser.removeTab(t, { animate: false });", before)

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

    def click(self, element_id: str):
        """A real click: mouse events at the element, not a call into Ventus."""
        self.js(
            """
            const box = document.getElementById(arguments[0]).getBoundingClientRect();
            for (const type of ["mousemove", "mousedown", "mouseup"]) {
              window.synthesizeMouseEvent(type, box.left + box.width / 2, box.top + box.height / 2, { button: 0, clickCount: 1 }, {});
            }
            """,
            element_id,
        )

    def test_3b_the_button_hides_it_and_brings_it_back(self):
        collapsed = "return document.documentElement.getAttribute('ventus-sidebar') == 'collapsed';"
        self.assertFalse(self.js(collapsed))
        self.click("ventus-sidebar-button")
        self.wait(collapsed, "the sidebar button to hide the sidebar")
        self.wait("return rect(document.getElementById('sidebar-container')).right <= 0;", "the sidebar to slide away")
        # The button went with it. The pointer at the window's edge brings the sidebar
        # out over the page, button included.
        self.js("window.synthesizeMouseEvent('mousemove', 3, 300, {}, {});")
        self.wait("return document.documentElement.hasAttribute('ventus-peek');", "the sidebar to slide out at the window's edge")
        self.wait("return rect(document.getElementById('ventus-sidebar-button')).x >= 0;", "the sidebar button to be back in reach")
        self.click("ventus-sidebar-button")
        self.wait("return !document.documentElement.hasAttribute('ventus-sidebar');", "the sidebar button to bring the sidebar back")
        g = self.js("return { sidebar: rect(document.getElementById('sidebar-container')), page: rect(document.getElementById('tabbrowser-tabbox')) };")
        self.assertEqual(g["sidebar"]["x"], 0, g)
        self.assertGreaterEqual(g["page"]["x"], g["sidebar"]["right"], g)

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


class SidebarResizeTest(VentusTestCase):
    """Dragging the edge of the sidebar: narrower, wider, and all the way shut."""

    BUTTONS = ["ventus-sidebar-button", "back-button", "forward-button", "stop-reload-button", "unified-extensions-button", "PanelUI-button"]

    def mouse(self, kind: str, x: float, y: float = 400):
        self.js("window.synthesizeMouseEvent(arguments[0], arguments[1], arguments[2], { button: 0, clickCount: 1 }, {});", kind, x, y)

    def grab(self) -> float:
        """Press the mouse button on the handle. Returns where the pointer is."""
        box = self.js("return rect(document.getElementById('ventus-resizer'));")
        self.assertGreater(box["w"], 6, "the handle is too thin to get hold of")
        x = box["x"] + box["w"] / 2
        self.mouse("mousemove", x)
        self.mouse("mousedown", x)
        self.assertTrue(self.js("return document.documentElement.hasAttribute('ventus-resizing');"), "pressing the handle did not start a resize")
        return x

    def drag_to(self, width: float, release: bool = True) -> None:
        """Drag the handle until the sidebar's edge is `width` from the window's edge."""
        start = self.js("return rect(document.getElementById('sidebar-container')).right;")
        x = self.grab()
        offset = x - start
        # In steps, as a hand does it.
        for step in range(1, 9):
            self.mouse("mousemove", start + (width - start) * step / 8 + offset)
        if release:
            self.mouse("mouseup", width + offset)

    def geometry(self) -> dict:
        return self.js(
            """
            const g = { buttons: {}, limits: V.sidebarWidthLimits };
            for (const id of arguments[0]) { g.buttons[id] = rect(document.getElementById(id)); }
            g.sidebar = rect(document.getElementById('sidebar-container'));
            g.toolbar = rect(document.getElementById('navigator-toolbox'));
            g.field = rect(document.getElementById('urlbar-container'));
            g.page = rect(document.getElementById('tabbrowser-tabbox'));
            g.lights = rect(document.querySelector('#nav-bar > .titlebar-buttonbox-container'));
            g.lightsShown = AppConstants.platform == 'macosx' && g.lights.w > 0;
            g.tab = rect(gBrowser.selectedTab);
            g.twoRows = document.documentElement.hasAttribute('ventus-two-rows');
            g.collapsed = document.documentElement.getAttribute('ventus-sidebar') == 'collapsed';
            g.saved = SidebarController.getUIState().expandedLauncherWidth;
            return g;
            """,
            self.BUTTONS,
        )

    def assert_toolbar_fits(self, g: dict, context: str):
        """Every button in reach, inside the sidebar, and none on top of another."""
        boxes = dict(g["buttons"])
        if g["lightsShown"]:
            boxes["window buttons"] = g["lights"]
        boxes["address field"] = g["field"]
        for name, b in boxes.items():
            self.assertGreater(b["w"], 20, f"{context}: {name} is gone ({b})")
            self.assertGreaterEqual(b["x"], g["sidebar"]["x"] - 0.5, f"{context}: {name} sticks out of the sidebar ({b})")
            self.assertLessEqual(b["right"], g["sidebar"]["right"] + 0.5, f"{context}: {name} sticks out of the sidebar ({b})")
            self.assertLessEqual(b["bottom"], g["toolbar"]["bottom"] + 0.5, f"{context}: {name} hangs below the toolbar ({b})")
        names = sorted(boxes)
        for i, a in enumerate(names):
            for b in names[i + 1 :]:
                p, q = boxes[a], boxes[b]
                apart = p["right"] <= q["x"] + 0.5 or q["right"] <= p["x"] + 0.5 or p["bottom"] <= q["y"] + 0.5 or q["bottom"] <= p["y"] + 0.5
                self.assertTrue(apart, f"{context}: {a} {p} is on top of {b} {q}")
        self.assertGreaterEqual(g["tab"]["y"], g["toolbar"]["bottom"] - 0.5, f"{context}: the toolbar covers the tabs")

    def test_1_the_handle_sits_between_the_sidebar_and_the_page(self):
        self.open_tab("docs", select=True)
        g = self.js("return { handle: rect(document.getElementById('ventus-resizer')), sidebar: rect(document.getElementById('sidebar-container')), page: rect(document.getElementById('tabbrowser-tabbox')), cursor: getComputedStyle(document.getElementById('ventus-resizer')).cursor };")
        self.assertLessEqual(g["handle"]["x"], g["sidebar"]["right"], g)
        self.assertLessEqual(g["handle"]["right"], g["page"]["x"] + 0.5, "the handle lies over the page")
        self.assertEqual(g["cursor"], "ew-resize")
        self.assertGreater(g["handle"]["h"], 500)

    def test_2_dragging_it_makes_the_sidebar_narrower(self):
        before = self.geometry()
        self.assertFalse(before["twoRows"])
        self.drag_to(200)
        g = self.geometry()
        self.assertAlmostEqual(g["sidebar"]["w"], 200, delta=2)
        self.assertAlmostEqual(g["toolbar"]["w"], g["sidebar"]["w"], delta=1, msg="the toolbar did not follow the sidebar")
        self.assertLess(g["page"]["x"], before["page"]["x"] - 40, "the page did not get the room")
        self.assertAlmostEqual(g["saved"], g["sidebar"]["w"], delta=1, msg="the width was not handed to Firefox to keep")
        self.assertFalse(self.js("return document.documentElement.hasAttribute('ventus-resizing');"))
        # Too narrow for one row of buttons: they are all still there, in two.
        self.assertTrue(g["twoRows"])
        self.assert_toolbar_fits(g, "at 200 pixels")
        self.assertGreater(g["buttons"]["back-button"]["y"], g["buttons"]["ventus-sidebar-button"]["y"] + 10, "back did not move to a second row")
        self.assertAlmostEqual(g["buttons"]["PanelUI-button"]["y"], g["buttons"]["ventus-sidebar-button"]["y"], delta=3, msg="the menu left the first row")
        self.shot("sidebar-narrow")

    def test_3_it_stops_at_the_narrowest_that_still_works(self):
        least = self.geometry()["limits"]["least"]
        self.drag_to(least - 20)
        g = self.geometry()
        self.assertFalse(g["collapsed"], "a little under the minimum already put the sidebar away")
        self.assertAlmostEqual(g["sidebar"]["w"], least, delta=1)
        self.assert_toolbar_fits(g, "at its narrowest")
        self.shot("sidebar-narrowest")

    def test_4_nothing_overlaps_at_any_width(self):
        limits = self.geometry()["limits"]
        for width in range(int(limits["most"]), int(limits["least"]) - 1, -7):
            self.js("V._showSidebarWidth(arguments[0]);", width)
            g = self.geometry()
            self.assertAlmostEqual(g["sidebar"]["w"], width, delta=1)
            self.assert_toolbar_fits(g, f"at {width} pixels")
        self.js("V.setSidebarWidth(arguments[0]);", limits["least"])

    def test_5_dragging_it_wider_brings_back_the_single_row(self):
        self.drag_to(320)
        g = self.geometry()
        self.assertAlmostEqual(g["sidebar"]["w"], 320, delta=2)
        self.assertFalse(g["twoRows"])
        self.assert_toolbar_fits(g, "at 320 pixels")
        self.assertAlmostEqual(g["buttons"]["back-button"]["y"], g["buttons"]["ventus-sidebar-button"]["y"], delta=3)

    def test_6_dragged_to_the_edge_it_snaps_shut(self):
        limits = self.geometry()["limits"]
        self.drag_to(limits["snap"] - 30, release=False)
        # Already while the button is down.
        self.assertTrue(self.geometry()["collapsed"], "the sidebar did not close when dragged to the window's edge")
        self.wait("return rect(document.getElementById('tabbrowser-tabbox')).x < 20;", "the page to take the sidebar's room")
        # Dragged back out in the same go, it is back.
        self.mouse("mousemove", 260)
        g = self.geometry()
        self.assertFalse(g["collapsed"], "dragging back out did not bring the sidebar back")
        self.assertGreater(g["sidebar"]["w"], limits["least"] - 1)
        # And to the edge again, and let go.
        for x in (150, 80, 30):
            self.mouse("mousemove", x)
        self.mouse("mouseup", 30)
        self.assertTrue(self.geometry()["collapsed"])
        self.assertTrue(self.js("return V.sidebarCollapsed;"), "the sidebar is only shown as closed, not closed")
        self.assertFalse(self.js("return document.documentElement.hasAttribute('ventus-resizing');"))
        self.assertFalse(self.js("const b = document.getElementById('ventus-resizer'); return b.getBoundingClientRect().width > 0;"), "the handle is still there with the sidebar put away")
        # It comes back as wide as it was before that drag.
        self.js("V.toggleSidebar();")
        self.wait("return !document.documentElement.hasAttribute('ventus-sidebar');")
        self.assertAlmostEqual(self.geometry()["sidebar"]["w"], 320, delta=2)

    def test_7_escape_gives_up_a_drag(self):
        self.drag_to(210, release=False)
        self.assertAlmostEqual(self.geometry()["sidebar"]["w"], 210, delta=2)
        self.js("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));")
        g = self.geometry()
        self.assertAlmostEqual(g["sidebar"]["w"], 320, delta=2)
        self.assertFalse(self.js("return document.documentElement.hasAttribute('ventus-resizing');"))
        self.mouse("mouseup", 210)
        self.assertAlmostEqual(self.geometry()["sidebar"]["w"], 320, delta=2)

    def test_8_a_double_click_gives_the_usual_width(self):
        self.js("document.getElementById('ventus-resizer').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0 }));")
        g = self.geometry()
        self.assertAlmostEqual(g["sidebar"]["w"], 250, delta=1)
        self.assertFalse(g["twoRows"])

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


class SidebarPerWindowTest(VentusTestCase):
    """Each window has its own sidebar: open in one, put away in another."""

    OTHERS = "const others = [...Services.wm.getEnumerator('navigator:browser')].filter(w => w != window);"
    STATE = OTHERS + """
        const describe = w => ({
          collapsed: w.document.documentElement.getAttribute('ventus-sidebar') == 'collapsed',
          width: Math.round(w.document.getElementById('sidebar-container').getBoundingClientRect().width),
          page: Math.round(w.document.getElementById('tabbrowser-tabbox').getBoundingClientRect().x),
        });
        return [window, ...others].map(describe);
    """

    def states(self) -> list:
        return self.js(self.STATE)

    def test_1_a_tab_pulled_out_gets_a_window_with_its_own_sidebar(self):
        self.open_tab("docs")
        self.open_tab("mail", select=True)
        self.js("gBrowser.replaceTabWithWindow(gBrowser.tabs.find(t => t.label == 'Project brief'));")
        self.wait_for_new_windows(1)
        self.wait(self.OTHERS + "return !!VentusGlue.forWindow(others[0])?.activeSpaceId;", "the new window's sidebar")
        first, second = self.states()
        self.assertFalse(first["collapsed"])
        self.assertFalse(second["collapsed"], "the new window did not start like the one it came from")

        # Put it away in the new window only.
        self.js(self.OTHERS + "VentusGlue.forWindow(others[0]).toggleSidebar();")
        first, second = self.states()
        self.assertTrue(second["collapsed"])
        self.assertFalse(first["collapsed"], "putting the sidebar away in one window put it away in the other")
        self.assertGreater(first["page"], 200)
        self.assertLess(second["page"], 20)

        # And the other way round.
        self.js("V.toggleSidebar();")
        self.js(self.OTHERS + "VentusGlue.forWindow(others[0]).toggleSidebar();")
        first, second = self.states()
        self.assertTrue(first["collapsed"])
        self.assertFalse(second["collapsed"], "the windows' sidebars are still tied together")
        self.js("V.toggleSidebar();")

    def test_2_each_window_has_its_own_width(self):
        self.js(self.OTHERS + "VentusGlue.forWindow(others[0]).setSidebarWidth(190);")
        self.wait(self.OTHERS + "return Math.round(others[0].document.getElementById('sidebar-container').getBoundingClientRect().width) == 190;", "the second window's sidebar to be resized")
        first, second = self.states()
        self.assertEqual(second["width"], 190)
        self.assertEqual(first["width"], 250, "resizing one window's sidebar resized the other's")
        self.assertTrue(self.js(self.OTHERS + "return others[0].document.documentElement.hasAttribute('ventus-two-rows') && !document.documentElement.hasAttribute('ventus-two-rows');"))

    def test_3_a_new_window_starts_like_the_one_it_was_opened_from(self):
        # From the second window, with its sidebar put away. The last choice made
        # anywhere is the first window's, to show its sidebar, and is not what counts.
        self.js(self.OTHERS + "VentusGlue.forWindow(others[0]).toggleSidebar(); V.toggleSidebar(); V.toggleSidebar(); others[0].OpenBrowserWindow();")
        self.wait_for_new_windows(2)
        self.wait(self.OTHERS + "return others.length == 2 && others.every(w => !!VentusGlue.forWindow(w)?.activeSpaceId);", "the third window's sidebar")
        states = self.states()
        self.assertFalse(states[0]["collapsed"])
        self.assertEqual(sorted(s["collapsed"] for s in states[1:]), [True, True], f"the window opened from one with the sidebar put away did not start that way: {states}")
        self.close_new_windows()
        self.assertFalse(self.states()[0]["collapsed"])

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


class ReaderViewTest(VentusTestCase):
    def test_1_button_shows_in_the_address_pill_on_an_article(self):
        self.open_tab("mail", select=True)
        self.assertFalse(self.js("return V.readerView.available;"))
        self.assertEqual(self.js("return rect(document.getElementById('reader-mode-button')).w;"), 0)
        self.open_tab("article", select=True)
        self.wait("return V.readerView.available;", "Firefox to find the article readable")
        g = self.js("return { button: rect(document.getElementById('reader-mode-button')), field: rect(gURLBar), sidebar: rect(document.getElementById('sidebar-container')) };")
        self.assertGreater(g["button"]["w"], 16, g)
        self.assertGreaterEqual(g["button"]["x"], g["field"]["x"], g)
        self.assertLessEqual(g["button"]["right"], g["sidebar"]["right"], g)
        # Nothing else of Firefox's page buttons fits in the pill.
        others = self.js(
            "return [...document.getElementById('page-action-buttons').children].filter(e => e.id != 'reader-mode-button' && e.getBoundingClientRect().width > 0).map(e => e.id || e.localName);"
        )
        self.assertEqual(others, [])

    def test_2_opens_and_closes(self):
        address = self.js("return gBrowser.selectedBrowser.currentURI.spec;")
        self.js("V.toggleReaderView();")
        self.wait("return gBrowser.selectedBrowser.currentURI.spec.startsWith('about:reader?');", "Reader View to open")
        self.assertEqual(self.js("return V.readerView;"), {"open": True, "available": True})
        self.wait("return document.getElementById('reader-mode-button').hasAttribute('readeractive');", "the button to show Reader View is on")
        self.js("V.toggleReaderView();")
        self.wait(f"return gBrowser.selectedBrowser.currentURI.spec == {json.dumps(address)};", "the page to come back")

    def test_3_library_menu_offers_it(self):
        self.wait("return V.readerView.available;", "Firefox to find the article readable")
        state = """
            const popup = document.getElementById("ventus-library-menu");
            popup.dispatchEvent(new Event("popupshowing"));
            const item = document.getElementById("ventus-reader-item");
            return { label: item.getAttribute("label"), disabled: item.hasAttribute("disabled") };
        """
        self.assertEqual(self.js(state), {"label": "Reader View", "disabled": False})
        self.js("gBrowser.selectedTab = gBrowser.tabs.find(t => t.label == 'Inbox');")
        self.assertEqual(self.js(state), {"label": "Reader View", "disabled": True})

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


# Drags the tab with the given label up or down until the pointer is at the given
# height, the way Firefox's own tests do: a drag session made for tests, real mouse
# events to start the drag, then the drag events a moving pointer produces. Returns
# where everything in the list is just before the tab is let go, and after.
DRAG_TAB = r"""
const [label, targetY] = arguments;
const done = arguments[arguments.length - 1];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const box = element => { const r = element.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
const layout = () => ({
  tabs: gBrowser.visibleTabs.filter(t => !t.pinned).map(t => ({
    label: t.label, box: box(t), pinned: t.hasAttribute("ventus-pinned"), dragged: t.hasAttribute("dragtarget"),
  })),
  row: box(document.getElementById("tabbrowser-arrowscrollbox-periphery")),
});
(async () => {
  const tab = gBrowser.tabs.find(t => t.label == label);
  const service = Cc["@mozilla.org/widget/dragservice;1"].getService(Ci.nsIDragService);
  const utils = window.windowUtils;
  const start = tab.getBoundingClientRect();
  const x = start.left + start.width / 2;
  const y = start.top + start.height / 2;
  let during;
  service.startDragSessionForTests(window, Ci.nsIDragService.DRAGDROP_ACTION_MOVE);
  utils.disableNonTestMouseEvents(true);
  try {
    window.synthesizeMouseEvent("mousedown", x, y, { button: 0, clickCount: 1 }, {});
    await pause(30);
    const step = targetY > y ? 6 : -6;
    window.synthesizeMouseEvent("mousemove", x, y + step, { button: 0, buttons: 1 }, {});
    window.synthesizeMouseEvent("mousemove", x, y + 2 * step, { button: 0, buttons: 1 }, {});
    await pause(30);
    const session = service.getCurrentSession(window);
    if (!session?.dataTransfer) {
      throw new Error("the drag did not start");
    }
    const send = (type, clientY) => {
      const event = document.createEvent("DragEvent");
      const data = session.dataTransfer.mozCloneForEvent(type);
      data.dropEffect = "move";
      event.initDragEvent(type, true, true, window, 0, Math.round(window.mozInnerScreenX + x), Math.round(window.mozInnerScreenY + clientY),
                          Math.round(x), Math.round(clientY), false, false, false, false, 0, null, data);
      utils.dispatchDOMEventViaPresShellForTesting(document.elementFromPoint(x, clientY) || gBrowser.tabContainer, event);
    };
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      send("dragover", y + ((targetY - y) * i) / steps);
      await pause(30);
    }
    // Hold it there for longer than Firefox waits before it would make a tab group
    // of the dragged tab and the one under it.
    for (let i = 0; i < 5; i++) {
      await pause(100);
      send("dragover", targetY);
    }
    during = layout();
    send("drop", targetY);
    session.endDragSession(true, 0);
  } finally {
    utils.disableNonTestMouseEvents(false);
    try { service.getCurrentSession(window)?.endDragSession(false, 0); } catch (error) {}
  }
  await pause(400);
  return { during, after: layout() };
})().then(value => done({ value }), error => done({ error: String(error) }));
"""

HAS_SCREEN = sys.platform in ("win32", "darwin") or bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


@unittest.skipUnless(HAS_SCREEN, "dragging needs a browser window on a screen: run under xvfb-run")
class TabDragTest(VentusTestCase):
    """Putting tabs in order by dragging them, across the row that divides the list."""

    headless = False

    def layout(self) -> dict:
        tabs = self.js(
            """
            const box = e => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
            return {
              tabs: gBrowser.visibleTabs.filter(t => !t.pinned).map(t => ({ label: t.label, box: box(t), pinned: t.hasAttribute("ventus-pinned") })),
              row: box(document.getElementById("tabbrowser-arrowscrollbox-periphery")),
            };
            """
        )
        return tabs

    def drag(self, label: str, onto: str, offset: float = 0) -> dict:
        """Drag a tab until the pointer is at the middle of another tab (or of the row), plus offset."""
        before = self.layout()
        boxes = {t["label"]: t["box"] for t in before["tabs"]}
        boxes["row"] = before["row"]
        target = sum(boxes[onto]) / 2 + offset
        result = self.m.execute_async(PRELUDE + DRAG_TAB, [label, target])
        if "error" in result:
            self.fail(f"dragging {label!r}: {result['error']}")
        return result["value"]

    def order(self, layout: dict | None = None) -> list[str]:
        """The list as it shows, from the top: tabs by label, with the row between them."""
        layout = layout or self.layout()
        items = [(t["box"][0], ("pinned:" if t["pinned"] else "") + t["label"]) for t in layout["tabs"]]
        items.append((layout["row"][0], "row"))
        return [name for _, name in sorted(items)]

    def assert_nothing_overlaps(self, layout: dict, context: str):
        """Everything that is not being dragged keeps a place of its own."""
        items = [(t["box"], t["label"]) for t in layout["tabs"] if not t["dragged"]] + [(layout["row"], "row")]
        items.sort()
        for (a, a_name), (b, b_name) in zip(items, items[1:]):
            self.assertLessEqual(a[1], b[0] + 1, f"{context}: {a_name} {a} runs into {b_name} {b}")

    def test_1_setup(self):
        for name in ("mail", "calendar", "music", "docs", "news"):
            self.open_tab(name)
        self.js("gBrowser.removeTab(gBrowser.tabs.find(t => !t.linkedBrowser.currentURI.spec.startsWith('http')), { animate: false });")
        self.js("for (const l of ['Inbox', 'Calendar']) V.setPinnedInSpace(gBrowser.tabs.find(t => t.label == l), true);")
        self.assertEqual(self.order(), ["pinned:Inbox", "pinned:Calendar", "row", "Morning headlines", "Project brief", "Focus playlist"])

    def test_2_todays_tabs_can_be_put_in_order(self):
        # This is the one that did not work at all: the row between the pinned tabs and
        # today's held every tab below it in place.
        moved = self.drag("Morning headlines", onto="Focus playlist", offset=8)
        self.assert_nothing_overlaps(moved["during"], "dragging the first of today's tabs to the end")
        dragged = next(t for t in moved["during"]["tabs"] if t["dragged"])
        self.assertGreater(dragged["box"][0], moved["during"]["row"][1], "the dragged tab was pulled above the New Tab row")
        self.assertEqual(self.order(moved["after"]), ["pinned:Inbox", "pinned:Calendar", "row", "Project brief", "Focus playlist", "Morning headlines"])
        moved = self.drag("Morning headlines", onto="Project brief", offset=-8)
        self.assert_nothing_overlaps(moved["during"], "dragging the last of today's tabs to the top")
        self.assertEqual(self.order(moved["after"]), ["pinned:Inbox", "pinned:Calendar", "row", "Morning headlines", "Project brief", "Focus playlist"])

    def test_3_pinned_tabs_can_be_put_in_order(self):
        moved = self.drag("Inbox", onto="Calendar", offset=8)
        self.assert_nothing_overlaps(moved["during"], "dragging a pinned tab below the next one")
        self.assertEqual(self.order(moved["after"])[:3], ["pinned:Calendar", "pinned:Inbox", "row"])

    def test_4_dropping_on_a_tab_does_not_group_them(self):
        before = self.order()
        self.drag("Project brief", onto="Focus playlist", offset=-4)
        self.assertEqual(self.js("return gBrowser.tabGroups.length;"), 0)
        self.assertEqual(sorted(self.order()), sorted(before))

    def test_5_dragging_above_the_row_pins_in_the_space(self):
        moved = self.drag("Focus playlist", onto="Inbox", offset=-8)
        # The row makes room: it moves down with the tabs the dragged one passed.
        self.assert_nothing_overlaps(moved["during"], "dragging one of today's tabs up among the pinned ones")
        self.assertEqual(self.order(moved["after"]), ["pinned:Calendar", "pinned:Focus playlist", "pinned:Inbox", "row", "Morning headlines", "Project brief"])
        self.assertEqual(self.labels(spacePinned=True), ["Calendar", "Focus playlist", "Inbox"])
        # Just across the row is enough.
        moved = self.drag("Morning headlines", onto="row", offset=-10)
        self.assert_nothing_overlaps(moved["during"], "dragging one of today's tabs just above the row")
        self.assertEqual(self.order(moved["after"]), ["pinned:Calendar", "pinned:Focus playlist", "pinned:Inbox", "pinned:Morning headlines", "row", "Project brief"])

    def test_6_dragging_below_the_row_unpins(self):
        moved = self.drag("Calendar", onto="Project brief", offset=8)
        self.assert_nothing_overlaps(moved["during"], "dragging a pinned tab down among today's")
        self.assertEqual(self.order(moved["after"]), ["pinned:Focus playlist", "pinned:Inbox", "pinned:Morning headlines", "row", "Project brief", "Calendar"])
        self.assertEqual(self.labels(spacePinned=False), ["Project brief", "Calendar"])
        # The tab order agrees with the order on screen.
        self.assertEqual(self.labels(), ["Focus playlist", "Inbox", "Morning headlines", "Project brief", "Calendar"])

    def test_7_a_drag_leaves_nothing_behind(self):
        leftovers = self.js(
            """
            const row = document.getElementById("tabbrowser-arrowscrollbox-periphery");
            return {
              row: row.getAttribute("style") || "",
              tabs: gBrowser.tabs.filter(t => t.hasAttribute("dragtarget") || t.style.transform || t.style.top).map(t => t.label),
              moving: gBrowser.tabContainer.hasAttribute("movingtab"),
            };
            """
        )
        self.assertEqual(leftovers, {"row": "", "tabs": [], "moving": False})

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


@unittest.skipUnless(HAS_SCREEN, "a trackpad swipe needs a browser window on a screen: run under xvfb-run")
class SwipeTest(VentusTestCase):
    """Two fingers swiped sideways on the trackpad go back and forward through a tab's pages."""

    headless = False
    # As Mozilla's own test of the gesture sets them: the distance swiped decides alone,
    # whatever the speed of the machine.
    prefs = {
        "widget.disable-swipe-tracker": False,
        "widget.swipe.velocity-twitch-tolerance": "0.0000001",
        "widget.swipe.success-velocity-contribution": "0.0",
        "widget.swipe.pixel-size": "550.0",
    }

    # What the system sends for two fingers moved on the trackpad, with the pointer at a
    # point of the window.
    PAN = """
        const [x0, y0, phase, dx, dy] = arguments;
        const u = window.windowUtils;
        const x = Math.round((window.mozInnerScreenX + x0) * window.devicePixelRatio);
        const y = Math.round((window.mozInnerScreenY + y0) * window.devicePixelRatio);
        if (AppConstants.platform == "macosx") {
          // kCGScrollPhaseBegan, kCGScrollPhaseChanged, kCGScrollPhaseEnded.
          u.sendNativeMouseScrollEvent(x, y, { begin: 1, update: 2, end: 4 }[phase], dx, dy, 0, 0, 0, document.documentElement);
        } else {
          const phases = { begin: u.PHASE_BEGIN, update: u.PHASE_UPDATE, end: u.PHASE_END };
          // Windows counts the other way.
          const sign = AppConstants.platform == "win" ? -1 : 1;
          u.sendNativeTouchpadPan(phases[phase], x, y, sign * dx, sign * dy, 0);
        }
    """

    SPY = """
        window.ventusSwipeLog = [];
        if (!window.ventusSwipeSpy) {
          const name = e => e.target.id || e.target.localName;
          window.ventusSwipeSpy = e => window.ventusSwipeLog.push(
            e.type == "wheel" ? `wheel on ${name(e)}` : `${e.type.replace("MozSwipeGesture", "swipe ")} on ${name(e)}`
          );
          for (const type of ["MozSwipeGestureMayStart", "MozSwipeGestureStart", "MozSwipeGesture", "MozSwipeGestureEnd", "wheel"]) {
            window.addEventListener(type, window.ventusSwipeSpy, true);
          }
        }
    """

    PAGE = "gBrowser.selectedBrowser"
    TAB_LIST = "document.getElementById('tabbrowser-arrowscrollbox')"

    def setUp(self):
        if not self.js("return window.matchMedia('(-moz-swipe-animation-enabled)').matches;"):
            self.skipTest("this system does not turn a two-finger swipe into back and forward (on macOS: Trackpad, More Gestures, Swipe between pages)")
        self.open_tab("mail", select=True)
        self.js(
            "gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });",
            self.url("docs"),
        )
        self.wait("return gBrowser.selectedTab.label == 'Project brief';", "the second page of the tab")
        self.addCleanup(
            self.js,
            """
            if (V.sidebarCollapsed) V.toggleSidebar();
            gBrowser.removeTab(gBrowser.selectedTab);
            window.synthesizeMouseEvent("mousemove", window.innerWidth / 2, window.innerHeight / 2, {}, {});
            """,
        )

    def point(self, element: str, fx: float = 0.5, fy: float = 0.5) -> tuple[float, float]:
        """A point of an element, as fractions of its width and height, in the window."""
        return tuple(
            self.js(f"const b = ({element}).getBoundingClientRect(); return [b.x + b.width * arguments[0], b.y + b.height * arguments[1]];", fx, fy)
        )

    def pan(self, at: tuple[float, float], dx: int, dy: int = 0) -> None:
        """Put the pointer somewhere, then move two fingers on the trackpad."""
        self.js(self.SPY)
        self.js("window.synthesizeMouseEvent('mousemove', arguments[0], arguments[1], {}, {});", *at)
        time.sleep(0.15)
        for phase in ("begin", "update", "update", "update", "update", "end"):
            self.js(self.PAN, at[0], at[1], phase, 0 if phase == "end" else dx, 0 if phase == "end" else dy)
            time.sleep(0.12)

    def assert_swipes_navigate(self, where: str, at: tuple[float, float]) -> None:
        """A swipe to the right goes back, one to the left forward again."""
        for towards, dx, title in (("right", 50, "Inbox"), ("left", -50, "Project brief")):
            self.pan(at, dx)
            try:
                self.wait(f"return gBrowser.selectedTab.label == {json.dumps(title)};", timeout=5)
            except Exception:
                seen = self.js("return window.ventusSwipeLog;")
                under = self.js(
                    """
                    const e = document.elementFromPoint(arguments[0], arguments[1]);
                    return `${e?.id || e?.localName}, back ${gBrowser.webNavigation.canGoBack}, forward ${gBrowser.webNavigation.canGoForward}`;
                    """,
                    *at,
                )
                self.log_shot("swipe")
                self.fail(
                    f"a swipe to the {towards} with the pointer on {where}, at {at}, did not show '{title}'. "
                    f"Under the pointer: {under}. The window saw: {', '.join(seen) or 'nothing'}"
                )
            # Let the arrow of the swipe fade before the next one.
            time.sleep(0.6)

    def close_sidebar(self) -> None:
        self.js("V.toggleSidebar();")
        self.assertTrue(self.js("return V.sidebarCollapsed;"))
        time.sleep(0.5)

    def test_a_swipe_goes_back_and_forward(self):
        self.assert_swipes_navigate("the page", self.point(self.PAGE))
        self.assert_swipes_navigate("the page, near its edge", self.point(self.PAGE, 0.02, 0.3))

    def test_a_swipe_goes_back_and_forward_with_the_sidebar_closed(self):
        self.close_sidebar()
        self.assert_swipes_navigate("the page", self.point(self.PAGE))
        # Where the sidebar was.
        self.assert_swipes_navigate("the page, near its edge", self.point(self.PAGE, 0.08, 0.3))

    def test_a_swipe_works_with_the_pointer_on_the_sidebar(self):
        """Firefox itself only takes a swipe on the page. The sidebar is a quarter of the window."""
        self.assert_swipes_navigate("a tab in the sidebar", self.point("gBrowser.selectedTab"))
        self.assert_swipes_navigate("the empty part of the tab list", self.point(self.TAB_LIST, 0.5, 0.9))
        self.assert_swipes_navigate("the toolbar", self.point("document.getElementById('nav-bar')", 0.5, 0.3))
        self.assert_swipes_navigate("the Space switcher", self.point("document.getElementById('ventus-switcher')"))

    def test_a_swipe_works_at_the_windows_edges_with_the_sidebar_closed(self):
        self.close_sidebar()
        width, height = self.js("return [window.innerWidth, window.innerHeight];")
        self.assert_swipes_navigate("the strip above the page", (width / 2, 3))
        self.assert_swipes_navigate("the gap under the page", (width / 2, height - 3))
        # The pointer at the window's edge slides the sidebar in, and is then likely to be
        # on it: picking a tab there and swiping back is the common case.
        self.assert_swipes_navigate("the window's edge", (3, height / 2))
        self.wait("return document.documentElement.hasAttribute('ventus-peek');", "the sidebar to slide in")
        time.sleep(0.4)
        self.assert_swipes_navigate("a tab in the sidebar, slid in", self.point("gBrowser.selectedTab"))
        self.assert_swipes_navigate("the tab list, slid in", self.point(self.TAB_LIST, 0.5, 0.9))

    def test_a_swipe_works_on_a_tab_list_long_enough_to_scroll(self):
        """Such a list takes the wheel for itself. It keeps the up and down."""
        self.js("window.ventusTestTabs = Array.from({ length: 40 }, () => gBrowser.addTrustedTab('about:blank'));")
        self.addCleanup(self.js, "for (const tab of window.ventusTestTabs) gBrowser.removeTab(tab); window.ventusTestTabs = null;")
        scroller = self.TAB_LIST + ".shadowRoot.querySelector('scrollbox')"
        self.wait(f"return {scroller}.scrollTopMax > 100;", "the tab list to be longer than the sidebar")
        self.js(f"{scroller}.scrollTop = 0;")
        at = self.point(self.TAB_LIST)
        self.assert_swipes_navigate("a long tab list", at)

        # Up or down, by the system's own choice of direction.
        for dy in (-20, 20):
            self.pan(at, 0, dy)
            time.sleep(0.4)
            if self.js(f"return {scroller}.scrollTop;") > 0:
                break
        self.assertGreater(self.js(f"return {scroller}.scrollTop;"), 0, "two fingers moved up and down no longer scroll the tab list")
        self.assertEqual(self.js("return gBrowser.selectedTab.label;"), "Project brief", "scrolling the tab list changed the page")


@unittest.skipUnless(sys.platform == "win32", "asks Windows itself what each part of the window is")
class WindowDragTest(VentusTestCase):
    """Windows moves a window by the parts that answer "title bar" when it asks."""

    headless = False

    HTCLIENT, HTCAPTION = 1, 2

    def hit_test(self, x: float, y: float) -> int:
        """What Windows is told is at this point of the browser window (in CSS pixels)."""
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        g = self.js("return { pid: Services.appinfo.processID, x: window.mozInnerScreenX, y: window.mozInnerScreenY, scale: window.devicePixelRatio };")
        found = []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def each(handle, _):
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(handle, ctypes.byref(pid))
            name = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(handle, name, 64)
            if pid.value == g["pid"] and name.value == "MozillaWindowClass" and user32.IsWindowVisible(handle):
                found.append(handle)
            return True

        user32.EnumWindows(each, 0)
        self.assertTrue(found, "no browser window found on the desktop")
        screen_x = round((g["x"] + x) * g["scale"])
        screen_y = round((g["y"] + y) * g["scale"])
        point = (screen_y & 0xFFFF) << 16 | (screen_x & 0xFFFF)
        user32.SendMessageW.restype = ctypes.c_ssize_t
        user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        return user32.SendMessageW(found[0], 0x0084, 0, point)  # WM_NCHITTEST

    def test_the_strip_above_the_page_moves_the_window(self):
        self.open_tab("mail", select=True)
        g = self.js(
            """
            return {
              strip: rect(document.getElementById("ventus-titlebar")),
              page: rect(document.getElementById("tabbrowser-tabbox")),
              tab: rect(gBrowser.selectedTab),
              button: rect(document.getElementById("back-button")),
              sidebar: rect(document.getElementById("sidebar-container")),
              field: rect(gURLBar),
            };
            """
        )
        middle = lambda r: (r["x"] + r["w"] / 2, r["y"] + r["h"] / 2)  # noqa: E731
        self.assertGreaterEqual(g["strip"]["h"], 30, g)
        # Along the whole strip: by the sidebar, in the middle, near the window buttons.
        for share in (0.05, 0.5, 0.95):
            x = g["strip"]["x"] + g["strip"]["w"] * share
            self.assertEqual(self.hit_test(x, g["strip"]["y"] + g["strip"]["h"] / 2), self.HTCAPTION, f"the strip above the page at {share:.0%} of its width does not move the window")
        # The empty part of the sidebar under the tabs moves it too.
        self.assertEqual(self.hit_test(g["sidebar"]["x"] + g["sidebar"]["w"] / 2, g["sidebar"]["bottom"] - 120), self.HTCAPTION)
        # And what is there to be clicked is not taken for a title bar.
        for name in ("page", "tab", "button", "field"):
            self.assertEqual(self.hit_test(*middle(g[name])), self.HTCLIENT, f"the {name} is taken for a title bar")


class PersistenceTest(VentusTestCase):
    def test_spaces_and_tabs_survive_a_restart(self):
        self.open_tab("docs")
        self.js("V.setPinnedInSpace(gBrowser.tabs.find(t => t.label == 'Project brief'), true);")
        work = self.js("const s = VentusSpaces.create({ name: 'Work', hue: 25 }); V.switchSpace(s.id); return s.id;")
        self.open_tab("mail", select=True)
        self.js("V.setSidebarWidth(204); V.toggleSidebar();")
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
        # Brought back, the sidebar is as wide as it was left.
        self.js("V.toggleSidebar();")
        self.wait("return Math.round(rect(document.getElementById('sidebar-container')).w) == 204;", "the sidebar to come back at the width it had")
        self.assertTrue(self.js("return document.documentElement.hasAttribute('ventus-two-rows');"))
        self.assert_no_ventus_errors()


class TwoWindowRestartTest(VentusTestCase):
    def test_each_window_comes_back_with_its_own_sidebar(self):
        self.open_tab("docs", select=True)
        self.js("V.setSidebarWidth(204); OpenBrowserWindow();")
        self.wait_for_new_windows(1)
        others = SidebarPerWindowTest.OTHERS
        self.wait(others + "return !!VentusGlue.forWindow(others[0])?.activeSpaceId;", "the second window's sidebar")
        self.js(others + "const v = VentusGlue.forWindow(others[0]); v.setSidebarWidth(300); v.toggleSidebar();")
        time.sleep(1.0)

        type(self).m = self.browser.restart()
        self.wait_ready()
        self.wait("return [...Services.wm.getEnumerator('navigator:browser')].length == 2;", "both windows to be restored")
        self.wait("return [...Services.wm.getEnumerator('navigator:browser')].every(w => !!VentusGlue.forWindow(w)?.activeSpaceId && w.gBrowserInit?.delayedStartupFinished);", "both windows' sidebars")
        describe = """
            return [...Services.wm.getEnumerator('navigator:browser')].map(w => ({
              collapsed: w.document.documentElement.getAttribute('ventus-sidebar') == 'collapsed',
              width: Math.round(VentusGlue.forWindow(w).sidebarWidth),
            })).sort((a, b) => a.collapsed - b.collapsed);
        """
        self.wait("const s = (() => {" + describe + "})(); return s[1].collapsed && !s[0].collapsed && s[0].width == 204 && s[1].width == 300;", "one window with the sidebar open at 204 and one with it put away at 300")
        self.assert_no_ventus_errors()


class IsolatedRestartTest(VentusTestCase):
    def test_restored_tabs_keep_their_container_when_an_isolated_space_is_active(self):
        # A Favorite from Home, then quit while an isolated Space is the one showing.
        self.open_tab("docs")
        self.js("gBrowser.pinTab(gBrowser.tabs.find(t => t.label == 'Project brief'));")
        work = self.js(
            "const s = VentusSpaces.create({ name: 'Work', hue: 25 }); VentusSpaces.update(s.id, { isolated: true });"
            " V.switchSpace(s.id); return VentusSpaces.get(s.id);"
        )
        self.assertGreater(work["userContextId"], 0)
        self.open_tab("mail", select=True)
        before = {t["label"]: t["container"] for t in self.js("return tabInfo();")}
        self.assertEqual((before["Project brief"], before["Inbox"]), (0, work["userContextId"]))
        time.sleep(1.0)

        type(self).m = self.browser.restart()
        self.wait_ready()
        self.wait("return gBrowser.tabs.some(t => t.label == 'Inbox') && gBrowser.tabs.some(t => t.label == 'Project brief');", "the session to be restored")
        self.assertEqual(self.js("return V.activeSpaceId;"), work["id"])
        after = {t["label"]: t["container"] for t in self.js("return tabInfo();")}
        # The Favorite is not swept into the Space's container (and its sign-ins lost).
        self.assertEqual((after["Project brief"], after["Inbox"]), (0, work["userContextId"]))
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

    def test_a_check_that_fails_is_tried_again(self):
        # Nothing listens on this port: the request fails, as it does offline.
        self.js(
            self.MODULE
            + """
            Services.prefs.setStringPref("ventus.build.version", "153.8.0-1");
            Services.prefs.setStringPref("ventus.update.url", "https://127.0.0.1:9/releases");
            Services.prefs.clearUserPref("ventus.update.lastCheck");
            window.ventusTestCheck = "running";
            U.VentusUpdates.check().then(() => { window.ventusTestCheck = "done"; }, () => { window.ventusTestCheck = "threw"; });
            """
        )
        self.wait("return window.ventusTestCheck != 'running';", "the update check to give up", timeout=60)
        self.assertEqual(self.js("return window.ventusTestCheck;"), "done")
        # Not recorded as checked, so the timer asks again in half an hour instead of waiting for the next check.
        self.assertEqual(self.js("return Services.prefs.getIntPref('ventus.update.lastCheck', 0);"), 0)
        self.js("for (const name of ['ventus.build.version', 'ventus.update.url']) Services.prefs.clearUserPref(name);")

    def test_update_notice(self):
        self.js("V.showUpdate({ version: '999.0.0-1', url: 'https://github.com/example/ventus/releases/tag/x' });")
        pill = self.js("const p = document.getElementById('ventus-update-pill'); return { hidden: p.hidden, label: p.getAttribute('label'), height: p.getBoundingClientRect().height };")
        self.assertFalse(pill["hidden"])
        self.assertIn("999.0.0-1", pill["label"])
        self.assertGreater(pill["height"], 0)
        self.js("V.showUpdate(null);")
        self.assertTrue(self.js("return document.getElementById('ventus-update-pill').hidden;"))

    BAR = "const bar = gNotificationBox.getNotificationWithValue('ventus-update');"
    RELEASE = "https://github.com/example/ventus/releases/tag/ventus-v999.0.0-1"

    def show_update(self, version="999.0.0-1"):
        self.js("V.showUpdate({ version: arguments[0], url: arguments[1] });", version, self.RELEASE)

    def bar(self):
        return self.js(
            self.BAR
            + """
            if (!bar) return null;
            const box = rect(bar);
            const page = rect(gBrowser.selectedBrowser);
            const buttons = [...document.querySelectorAll("#nav-bar toolbarbutton")].map(rect).filter(r => r.w && r.h);
            return {
              version: bar.getAttribute("ventus-version"),
              text: bar.shadowRoot?.textContent.replace(/\\s+/g, " ").trim() ?? "",
              buttons: bar._buttons.map(b => b.getAttribute("label")),
              height: box.h,
              // Across the top of the page: from its edge to its edge, give or take the bar's own margin.
              acrossPage: Math.abs(box.x - page.x) <= 6 && Math.abs(box.right - page.right) <= 6 && Math.abs(box.y - page.y) <= 6,
              overButtons: buttons.filter(b => b.x < box.right && box.x < b.right && b.y < box.bottom && box.y < b.bottom).length,
              count: gNotificationBox.allNotifications.filter(n => n.getAttribute("value") == "ventus-update").length,
            };
            """
        )

    def forget_update(self):
        self.js(
            "V.showUpdate(null); Services.prefs.clearUserPref('ventus.update.lastNotified');"
            "if (V.sidebarCollapsed) V.toggleSidebar();"
        )
        self.wait("return !gNotificationBox.getNotificationWithValue('ventus-update');", "the update bar to go")

    def test_a_new_release_is_announced_above_the_page(self):
        self.addCleanup(self.forget_update)
        self.show_update()
        self.wait(self.BAR + "return bar?.getAttribute('ventus-version') == '999.0.0-1';", "the update bar")
        bar = self.bar()
        self.assertIn("Ventus 999.0.0-1 is available", bar["text"])
        self.assertEqual(bar["buttons"], ["Get the update"])
        self.assertGreater(bar["height"], 20, bar)
        self.assertTrue(bar["acrossPage"], bar)
        self.assertEqual(bar["overButtons"], 0, bar)
        # Said again, as every check does while the release is still the newest: one bar.
        self.show_update()
        self.show_update()
        self.js("return new Promise(done => setTimeout(done, 300));")
        self.assertEqual(self.bar()["count"], 1)

    def test_the_announcement_shows_with_the_sidebar_closed(self):
        self.addCleanup(self.forget_update)
        self.js("if (!V.sidebarCollapsed) V.toggleSidebar();")
        self.show_update()
        self.wait(self.BAR + "return bar?.getAttribute('ventus-version') == '999.0.0-1';", "the update bar")
        bar = self.bar()
        self.assertGreater(bar["height"], 20, bar)
        self.assertTrue(bar["acrossPage"], bar)
        # Slid in over the page, the sidebar keeps its buttons clear of the bar.
        self.js("V._setPeek(true);")
        self.wait("return document.documentElement.hasAttribute('ventus-peek');", "the sidebar to slide in")
        self.js("return new Promise(done => setTimeout(done, 400));")
        peeking = self.bar()
        self.js("V._setPeek(false);")
        self.assertEqual(peeking["overButtons"], 0, peeking)
        self.assertGreater(peeking["height"], 20, peeking)

    def test_closing_the_announcement_keeps_it_closed_for_that_version(self):
        self.addCleanup(self.forget_update)
        self.show_update()
        self.wait(self.BAR + "return !!bar?.getAttribute('ventus-version');", "the update bar")
        self.js(self.BAR + "bar.dismiss();")
        self.wait("return !gNotificationBox.getNotificationWithValue('ventus-update');", "the bar to close")
        self.assertEqual(self.js("return Services.prefs.getStringPref('ventus.update.lastNotified', '');"), "999.0.0-1")
        self.show_update()
        self.js("return new Promise(done => setTimeout(done, 300));")
        self.assertIsNone(self.bar())
        # The button in the sidebar still says it.
        self.assertFalse(self.js("return document.getElementById('ventus-update-pill').hidden;"))
        # The release after that one is news again.
        self.show_update("999.1.0-1")
        self.wait(self.BAR + "return bar?.getAttribute('ventus-version') == '999.1.0-1';", "the bar for the next release")
        self.assertIn("Ventus 999.1.0-1 is available", self.bar()["text"])

    def test_the_announcements_button_opens_the_release_page(self):
        self.addCleanup(self.forget_update)
        self.js(
            """
            window.ventusTestOpened = [];
            window.ventusTestOpen = window.openTrustedLinkIn;
            window.openTrustedLinkIn = (url, where) => { window.ventusTestOpened.push([url, where]); };
            """
        )
        self.addCleanup(self.js, "window.openTrustedLinkIn = window.ventusTestOpen;")
        self.show_update()
        self.wait(self.BAR + "return !!bar?.getAttribute('ventus-version');", "the update bar")
        # Firefox holds a new bar's buttons back for a moment, against a click meant for the page.
        self.wait(self.BAR + "return !bar._buttons[0].disabled;", "the button to be ready")
        self.wait(
            self.BAR + "if (bar) bar._buttons[0].click(); return window.ventusTestOpened.length > 0;",
            "the button to open the release page",
        )
        self.assertEqual(self.js("return window.ventusTestOpened;"), [[self.RELEASE, "tab"]])
        self.wait("return !gNotificationBox.getNotificationWithValue('ventus-update');", "the bar to close")
        self.assertEqual(self.js("return Services.prefs.getStringPref('ventus.update.lastNotified', '');"), "999.0.0-1")

    def test_the_announcement_answered_in_one_window_closes_in_the_others(self):
        self.addCleanup(self.forget_update)
        self.js(
            """
            window.ventusTestOther = null;
            const other = OpenBrowserWindow();
            other.addEventListener("load", () => other.delayedStartupPromise.then(() => { window.ventusTestOther = other; }), { once: true });
            """
        )
        self.addCleanup(self.js, "window.ventusTestOther?.close(); window.ventusTestOther = null;")
        self.wait("return !!window.ventusTestOther && !!VentusGlue.forWindow(window.ventusTestOther);", "the second window", timeout=40)
        update = "{ version: '999.0.0-1', url: arguments[0] }"
        # Twice in the new window, as happens when a check finishes while it opens: one bar there.
        self.js(
            f"V.showUpdate({update}); const O = VentusGlue.forWindow(window.ventusTestOther); O.showUpdate({update}); O.showUpdate({update});",
            self.RELEASE,
        )
        other = "window.ventusTestOther.gNotificationBox.getNotificationWithValue('ventus-update')"
        self.wait(self.BAR + f"return !!bar?.getAttribute('ventus-version') && !!{other}?.getAttribute('ventus-version');", "both bars")
        self.js("return new Promise(done => setTimeout(done, 300));")
        count = "return window.ventusTestOther.gNotificationBox.allNotifications.filter(n => n.getAttribute('value') == 'ventus-update').length;"
        self.assertEqual(self.js(count), 1)
        self.js(self.BAR + "bar.dismiss();")
        self.wait(f"return !gNotificationBox.getNotificationWithValue('ventus-update') && !{other};", "both bars to close")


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
            "browser.safebrowsing.downloads.remote.enabled": False,
            "browser.safebrowsing.downloads.remote.url": "",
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
