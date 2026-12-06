#!/usr/bin/env python3
"""Tests of extensions in Ventus, against the real Mozilla add-on store.

    VENTUS_BINARY=/path/to/ventus python3 -m unittest -v tests/test_addons.py

Unlike tests/test_ui.py these need the internet: they let the browser fetch uBlock
Origin the way a new installation does, open addons.mozilla.org, install a second
extension from it, and check that an extension nobody signed is turned away.

Run them against a real build. A stock Firefox with the development overlay has no
policies, so nothing installs uBlock Origin there and that part is skipped.
"""

from __future__ import annotations

import json
import pathlib
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from test_ui import VentusTestCase  # noqa: E402

UBLOCK = "uBlock0@raymondhill.net"
STORE = "https://addons.mozilla.org"
# A small extension published by Mozilla itself, to install from the store.
SECOND = {"id": "@testpilot-containers", "slug": "multi-account-containers"}
# Addresses on tracking hosts that every blocking list covers. The paths are made up
# on purpose: for the well-known scripts on such hosts, and for requests like these to
# doubleclick.net, uBlock Origin answers with a harmless stand-in instead of blocking
# (sites check for them to detect blockers), and a page cannot tell that from the real
# thing.
ADS = [
    "https://www.google-analytics.com/ventus-check",
    "https://pixel.quantserve.com/ventus-check",
]

ADDONS = 'const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");'


class AddonsTest(VentusTestCase):
    prefs = {
        # Firefox turns extension updates and the store's services off when a test
        # harness is attached. Leave Ventus as it ships.
        "remote.prefs.recommended": False,
        "dom.security.https_only_mode": True,
        "browser.startup.homepage": "about:blank",
    }

    def background(self, body: str, *args, timeout: float = 120, message: str = ""):
        """Run an async chrome script that may take long, and return what it returns."""
        self.js(
            ADDONS
            + "window.__ventusTest = null; const args = arguments;"
            + "(async () => {"
            + body
            + "})().then(value => { window.__ventusTest = { value: value ?? null }; },"
            + " error => { window.__ventusTest = { error: String(error) }; });",
            *args,
        )
        result = self.m.wait_for("return window.__ventusTest;", timeout=timeout, message=message or body[:60])
        if "error" in result:
            self.fail(f"{message or body[:60]}: {result['error']}")
        return result["value"]

    def addon(self, addon_id: str):
        return self.background(
            """
            const a = await AddonManager.getAddonByID(args[0]);
            return a && { version: a.version, active: a.isActive, signed: a.signedState, name: a.name,
                          running: !!WebExtensionPolicy.getByID(args[0])?.active };
            """,
            addon_id,
        )

    def in_page(self, script: str, *args):
        """Run an async script in the page of the selected tab."""
        self.m.set_context("content")
        try:
            return self.m.execute_async(
                "const done = arguments[arguments.length - 1];"
                "(async () => {" + script + "})().then(value => done({ value }), error => done({ error: String(error) }));",
                list(args),
            )
        finally:
            self.m.set_context("chrome")

    def open_page(self, url: str):
        self.m.set_context("content")
        try:
            self.m.send("WebDriver:Navigate", {"url": url})
        finally:
            self.m.set_context("chrome")

    def has_policies(self) -> bool:
        return bool(self.js("return Services.policies.status == Services.policies.ACTIVE;"))

    def test_1_ublock_origin_installs_itself_signed_and_running(self):
        if not self.has_policies():
            self.skipTest("no policies in this browser: not a real Ventus build")
        self.m.wait_for(
            ADDONS + "AddonManager.getAddonByID(arguments[0]).then(a => { window.__ublock = !!a?.isActive; }); return window.__ublock;".replace("arguments[0]", json.dumps(UBLOCK)),
            timeout=180,
            message="uBlock Origin to be installed from addons.mozilla.org",
        )
        found = self.addon(UBLOCK)
        self.assertEqual(found["name"], "uBlock Origin")
        self.assertTrue(found["active"])
        self.assertTrue(found["running"])
        # 2 is "signed by Mozilla's add-on store".
        self.assertGreaterEqual(found["signed"], 2, found)
        print(f"\nuBlock Origin {found['version']} installed, signature state {found['signed']}", file=sys.stderr)

    def test_2_ublock_origin_blocks(self):
        if not self.has_policies():
            self.skipTest("no policies in this browser: not a real Ventus build")
        # Firefox's own tracking protection would block the same address. Stand it down
        # so that what is measured is uBlock Origin.
        self.js(
            """
            Services.prefs.setStringPref("browser.contentblocking.category", "custom");
            for (const name of ["enabled", "pbmode.enabled", "socialtracking.enabled", "fingerprinting.enabled",
                                "cryptomining.enabled", "emailtracking.enabled"]) {
              Services.prefs.setBoolPref("privacy.trackingprotection." + name, false);
            }
            """
        )
        self.open_page("https://example.com/")
        fetch = "try { await fetch(arguments[0], { mode: 'no-cors', cache: 'no-store' }); return 'loaded'; } catch (e) { return 'blocked'; }"

        def states():
            return {url: self.in_page(fetch, url).get("value") for url in ADS}

        # uBlock Origin reads its filter lists the first time it starts.
        with_ublock = {}
        for _ in range(60):
            with_ublock = states()
            if set(with_ublock.values()) == {"blocked"}:
                break
            self.js("return new Promise(r => setTimeout(r, 1000));")
        self.assertEqual(set(with_ublock.values()), {"blocked"}, f"advertising addresses still load with uBlock Origin on: {with_ublock}")

        # The same addresses without uBlock Origin, to know it was uBlock that stopped
        # them. One of these hosts being out of reach proves nothing either way; all of
        # them being out of reach would mean nothing was proved.
        self.background("await (await AddonManager.getAddonByID(args[0])).disable();", UBLOCK)
        try:
            self.open_page("https://example.com/")
            without = states()
        finally:
            self.background("await (await AddonManager.getAddonByID(args[0])).enable();", UBLOCK)
        print(f"\nwith uBlock Origin: {with_ublock}\nwithout: {without}", file=sys.stderr)
        self.assertIn("loaded", without.values(), "the addresses do not load even without uBlock Origin: nothing was proved")
        self.assertTrue(self.addon(UBLOCK)["active"])

    def test_3_the_add_on_store_opens_and_talks_to_the_browser(self):
        self.open_page(f"{STORE}/en-US/firefox/addon/ublock-origin/")
        self.m.wait_for("return gBrowser.selectedBrowser.currentURI.host == 'addons.mozilla.org' && /uBlock Origin/.test(gBrowser.selectedTab.label);", timeout=60, message="the store's page for uBlock Origin")
        # The store offers "Add to Firefox" through this interface, which Firefox gives
        # to addons.mozilla.org alone.
        api = self.in_page(
            "const m = navigator.mozAddonManager; if (!m) { return null; }"
            "const a = await m.getAddonByID(arguments[0]); return { present: true, installed: !!a, enabled: !!a?.isEnabled };",
            UBLOCK,
        )
        self.assertNotIn("error", api, api)
        self.assertTrue(api["value"] and api["value"]["present"], "addons.mozilla.org cannot reach the browser's add-on manager")
        if self.has_policies():
            self.assertTrue(api["value"]["installed"], "the store does not see that uBlock Origin is installed")

    def test_4_an_extension_from_the_store_installs_and_is_signed(self):
        url = f"{STORE}/firefox/downloads/latest/{SECOND['slug']}/latest.xpi"
        state = self.background(
            """
            const install = await AddonManager.getInstallForURL(args[0], { telemetryInfo: { source: "amo" } });
            await install.install();
            return install.state == AddonManager.STATE_INSTALLED;
            """,
            url,
            timeout=180,
            message="installing an extension from addons.mozilla.org",
        )
        self.assertTrue(state)
        try:
            found = self.addon(SECOND["id"])
            self.assertTrue(found and found["active"], found)
            self.assertGreaterEqual(found["signed"], 2, found)
            print(f"\n{found['name']} {found['version']} installed from the store, signature state {found['signed']}", file=sys.stderr)
        finally:
            self.background("await (await AddonManager.getAddonByID(args[0]))?.uninstall();", SECOND["id"])
        self.assertIsNone(self.addon(SECOND["id"]))

    def test_5_an_unsigned_extension_is_refused(self):
        package = pathlib.Path(tempfile.mkdtemp(prefix="ventus-unsigned-")) / "unsigned.xpi"
        manifest = {
            "manifest_version": 2,
            "name": "Unsigned test extension",
            "version": "1.0",
            "browser_specific_settings": {"gecko": {"id": "unsigned-test@ventus.invalid"}},
        }
        with zipfile.ZipFile(package, "w") as archive:
            archive.writestr("manifest.json", json.dumps(manifest))
        outcome = self.background(
            """
            const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
            file.initWithPath(args[0]);
            const install = await AddonManager.getInstallForFile(file);
            try { await install.install(); } catch (e) {}
            const installed = await AddonManager.getAddonByID("unsigned-test@ventus.invalid");
            return { installed: !!installed, error: install.error, required: AddonManager.ERROR_SIGNEDSTATE_REQUIRED };
            """,
            str(package),
        )
        self.assertFalse(outcome["installed"], "an extension without a signature was installed")
        self.assertEqual(outcome["error"], outcome["required"], outcome)

    def test_zz_no_errors(self):
        self.assert_no_ventus_errors()


if __name__ == "__main__":
    unittest.main(verbosity=2)
