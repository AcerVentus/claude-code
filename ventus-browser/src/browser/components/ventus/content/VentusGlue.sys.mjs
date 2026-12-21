/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Entry points for Ventus. Firefox calls these for every browser window, through the
 * category entries in ventus.manifest.
 */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  VentusUpdates: "chrome://ventus/content/VentusUpdates.sys.mjs",
  VentusWindow: "chrome://ventus/content/VentusWindow.sys.mjs",
});

const STYLESHEET = "chrome://ventus/content/ventus.css";
const SIDEBAR_BUTTON = "ventus-sidebar-button";
const PREF_ENABLED = "ventus.enabled";
const PREF_TOOLBAR_VERSION = "ventus.ui.toolbarVersion";
const PREF_TRACKING_APPLIED = "ventus.trackingProtection.applied";
const PREF_TRACKING_CATEGORY = "browser.contentblocking.category";
const TOOLBAR_VERSION = 1;
const ARCHIVE_INTERVAL_MS = 10 * 60 * 1000;

/** The toolbar's first row on a new profile. */
const TOOLBAR_ORDER = [
  SIDEBAR_BUTTON,
  "back-button",
  "forward-button",
  "stop-reload-button",
  "urlbar-container",
  "downloads-button",
  "unified-extensions-button",
];

export const VentusGlue = {
  _controllers: new WeakMap(),
  _started: false,
  _archiveTimer: null,

  /**
   * Runs before the window is first laid out. Marks the windows Ventus restyles and
   * loads the stylesheet, so the window never shows Firefox's own layout first.
   */
  beforeLayout(win) {
    if (!this._wantsVentus(win)) {
      return;
    }
    win.document.documentElement.setAttribute("ventus", "");
    win.windowUtils.loadSheetUsingURIString(STYLESHEET, win.windowUtils.AUTHOR_SHEET);
  },

  /** Runs once the window is up. */
  delayedStartup(win) {
    if (!win.document.documentElement.hasAttribute("ventus") || this._controllers.has(win)) {
      return;
    }
    this._startOnce(win);
    const controller = new lazy.VentusWindow(win);
    this._controllers.set(win, controller);
    controller.init();
    controller.showUpdate(lazy.VentusUpdates.available);
  },

  unload(win) {
    this._controllers.get(win)?.destroy();
    this._controllers.delete(win);
  },

  /** The VentusWindow for a browser window, or undefined. */
  forWindow(win) {
    return this._controllers.get(win);
  },

  *controllers() {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const controller = this._controllers.get(win);
      if (controller) {
        yield controller;
      }
    }
  },

  /**
   * Ventus restyles full browser windows only. Popup windows opened by pages keep
   * Firefox's layout, which shows them their address at all times.
   */
  _wantsVentus(win) {
    const root = win.document.documentElement;
    if (root.getAttribute("windowtype") != "navigator:browser") {
      return false;
    }
    if (!Services.prefs.getBoolPref(PREF_ENABLED, true)) {
      return false;
    }
    // The layout is built on Firefox's vertical tabs.
    if (!Services.prefs.getBoolPref("sidebar.revamp", false) || !Services.prefs.getBoolPref("sidebar.verticalTabs", false)) {
      return false;
    }
    if (root.hasAttribute("taskbartab")) {
      return false;
    }
    // A popup has no toolbar. The chromehidden attribute that says so is only set
    // after this runs, so ask the window itself.
    try {
      if (!win.toolbar.visible || !win.locationbar.visible) {
        return false;
      }
    } catch (error) {
      // Fall through to the attribute.
    }
    const hidden = root.getAttribute("chromehidden") ?? "";
    return !hidden.includes("toolbar") && !hidden.includes("location");
  },

  _startOnce(win) {
    if (this._started) {
      return;
    }
    this._started = true;
    try {
      this._chooseStrictTrackingProtection();
    } catch (error) {
      console.error("Ventus: could not set tracking protection to Strict.", error);
    }
    try {
      this._setUpToolbar(win);
    } catch (error) {
      console.error("Ventus: could not set up the toolbar.", error);
    }

    this._archiveTimer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    this._archiveTimer.initWithCallback(
      () => {
        for (const controller of this.controllers()) {
          try {
            controller.archiveStaleTabs();
          } catch (error) {
            console.error(error);
          }
        }
      },
      ARCHIVE_INTERVAL_MS,
      Ci.nsITimer.TYPE_REPEATING_SLACK
    );

    lazy.VentusUpdates.start(update => {
      for (const controller of this.controllers()) {
        controller.showUpdate(update);
      }
    });
  },

  /**
   * Firefox does not take its tracking protection level from a default preference: on
   * a new profile it settles on Standard whatever the default says. So choose Strict
   * the way Settings would, once. After that the level is the user's to change.
   */
  _chooseStrictTrackingProtection() {
    if (Services.prefs.getBoolPref(PREF_TRACKING_APPLIED, false)) {
      return;
    }
    Services.prefs.setBoolPref(PREF_TRACKING_APPLIED, true);
    if (Services.prefs.prefIsLocked(PREF_TRACKING_CATEGORY)) {
      return; // An administrator's policy decides.
    }
    const current = Services.prefs.getStringPref(PREF_TRACKING_CATEGORY, "standard");
    if (current != "standard") {
      return; // Already Strict, or the user's own Custom choice from an older profile.
    }
    // Firefox's own code turns the level into the individual settings: when it starts
    // watching (just after the first window is ready) or, if it already is, on this
    // change. Calling into it here, before it has started, would leave it stuck.
    Services.prefs.setStringPref(PREF_TRACKING_CATEGORY, "strict");
  },

  /** Add the sidebar button and, on first run, arrange the toolbar's first row. */
  _setUpToolbar(win) {
    const { CustomizableUI } = win;
    CustomizableUI.createWidget({
      id: SIDEBAR_BUTTON,
      type: "button",
      removable: true,
      // When the sidebar is too narrow for every button, this one stays.
      overflows: false,
      defaultArea: CustomizableUI.AREA_NAVBAR,
      label: "Sidebar",
      tooltiptext: "Show or hide the sidebar",
      // The window is taken from the button's document: the shorthand for it on the
      // button itself has changed name between Firefox versions.
      onCommand: event => this.forWindow(event.target.ownerDocument.defaultView)?.toggleSidebar(),
    });
    if (Services.prefs.getIntPref(PREF_TOOLBAR_VERSION, 0) >= TOOLBAR_VERSION) {
      return;
    }
    // A new profile that starts with vertical tabs gets Firefox's toolbar in a jumbled
    // order and without Reload, so lay the first row out explicitly. This runs once;
    // after that the toolbar is the user's to customize.
    for (const id of ["firefox-view-button", "alltabs-button"]) {
      try {
        CustomizableUI.removeWidgetFromArea(id);
      } catch (error) {
        // Not placed, or not removable in this version.
      }
    }
    TOOLBAR_ORDER.forEach((id, position) => {
      try {
        if (CustomizableUI.getPlacementOfWidget(id)?.area == CustomizableUI.AREA_NAVBAR) {
          CustomizableUI.moveWidgetWithinArea(id, position);
        } else {
          CustomizableUI.addWidgetToArea(id, CustomizableUI.AREA_NAVBAR, position);
        }
      } catch (error) {
        console.error(`Ventus: could not place ${id} in the toolbar.`, error);
      }
    });
    // In that same case Firefox builds the toolbar's elements in a different order
    // from the one it records. Line this window's elements up with the record, moving
    // as few as possible (walking backwards leaves elements that are already in place
    // alone, the address field among them).
    const target = CustomizableUI.getCustomizationTarget(win.document.getElementById(CustomizableUI.AREA_NAVBAR));
    let next = null;
    for (const id of CustomizableUI.getWidgetIdsInArea(CustomizableUI.AREA_NAVBAR).reverse()) {
      const node = win.document.getElementById(id);
      if (node?.parentNode != target) {
        continue;
      }
      if (node.nextElementSibling != next) {
        target.insertBefore(node, next);
      }
      next = node;
    }
    Services.prefs.setIntPref(PREF_TOOLBAR_VERSION, TOOLBAR_VERSION);
  },
};
