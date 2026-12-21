/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Everything Ventus adds to one browser window: the sidebar furniture, Spaces, tabs
 * pinned in a Space, the sidebar that each window can resize and put away for itself,
 * the command bar and the shortcuts.
 *
 * Firefox's own objects are reached through the window (win.gBrowser, win.gURLBar,
 * win.SessionStore, ...) rather than imported, so that this file does not depend on
 * where Firefox keeps its modules, which changes between versions.
 *
 * How tabs map to Arc's sidebar:
 *   - Favorites are Firefox's pinned tabs. They show in every Space.
 *   - A tab belongs to one Space (the "ventus-space" attribute). Tabs of the other
 *     Spaces are hidden with gBrowser.hideTab, as tab-hiding extensions do.
 *   - A tab can be pinned in its Space (the "ventus-pinned" attribute). It then sits
 *     above the divider and is never archived.
 * Both attributes are saved with the tab by the session store, so they survive a
 * restart and "Reopen Closed Tab".
 */

import { VentusSpaces } from "chrome://ventus/content/VentusSpaces.sys.mjs";

const TAB_SPACE = "ventus.space";
const TAB_PINNED = "ventus.pinned";
const WINDOW_SPACE = "ventus.activeSpace";
const WINDOW_SIDEBAR = "ventus.sidebar";
const HIDDEN_BY = "ventus";

const PREF_COLLAPSED = "ventus.sidebar.collapsed";
const PREF_LAST_SPACE = "ventus.spaces.lastActive";
const PREF_NEW_TABS_ON_TOP = "ventus.tabs.newTabsOnTop";
const PREF_ARCHIVE_HOURS = "ventus.tabs.archiveAfterHours";
const PREF_COMMAND_BAR_NEW_TAB = "ventus.commandBar.newTab";
const PREF_SHORTCUTS = "ventus.shortcuts.enabled";
const PREF_UPDATE_NOTIFIED = "ventus.update.lastNotified";
const UPDATE_NOTICE = "ventus-update";

const ARCHIVE_CHOICES = [
  [12, "12 hours"],
  [24, "24 hours"],
  [168, "7 days"],
  [720, "30 days"],
  [0, "Never"],
];

const IS_MAC = Services.appinfo.OS == "Darwin";

// The sidebar's width, in CSS pixels. Narrower than SIDEBAR_ONE_ROW, the toolbar's
// buttons take two rows. SIDEBAR_MIN is the least that still holds both rows (on
// macOS the window buttons share the first). Dragged SIDEBAR_SNAP narrower than that,
// the sidebar closes.
const SIDEBAR_DEFAULT = 250;
const SIDEBAR_ONE_ROW = 244;
const SIDEBAR_MIN = IS_MAC ? 180 : 160;
const SIDEBAR_SNAP = 56;
const SIDEBAR_MAX = 600;

// What Firefox puts in a drag for the tab (or tab group label) being dragged.
const TAB_DROP_TYPE = "application/x-moz-tabbrowser-tab";

const SIDEBAR_MAIN_CSS = `
  /* Ventus: Firefox's row of sidebar tools is replaced by the Library menu. */
  .buttons-wrapper,
  #sidebar-tools-and-extensions-splitter {
    display: none !important;
  }
  .wrapper {
    background: transparent !important;
    border: 0 !important;
  }
`;

export class VentusWindow {
  constructor(win) {
    this.win = win;
    this.doc = win.document;
    this.root = win.document.documentElement;
    this.activeSpaceId = null;
    this.lastSelected = new Map();
    this.editingSpaceId = null;
    this._cleanup = [];
    this._newTabMode = false;
    this._peekTimer = null;
    this._destroyed = false;
    this.sidebarCollapsed = false;
    this._resize = null;
  }

  // ---------------------------------------------------------------------------
  // Start-up and shutdown
  // ---------------------------------------------------------------------------

  init() {
    const { win } = this;
    this.isPrivate = win.PrivateBrowsingUtils.isWindowPrivate(win);
    this.spacesEnabled = !this.isPrivate;

    this._buildSpaceHeader();
    this._buildTodayDivider();
    this._buildSwitcher();
    this._buildHotzone();
    this._buildResizer();
    this._buildSpacePanel();
    this._buildLibraryMenu();
    this._buildTabContextMenu();
    this._buildToast();
    this._styleSidebarMain();
    this._keepSidebarOpen();
    this._observeMetrics();
    this._wrapAddTab();
    this._initCommandBar();
    this._initShortcuts();
    this._initTabs();
    this._initTabDragging();
    this._initSwipes();

    this._observe(VentusSpaces.TOPIC_CHANGED, () => this._onSpacesChanged());
    this.sidebarCollapsed = this._initialSidebarCollapsed();
    this._applyCollapsed();
    // Each window keeps its own answer with its session, whether or not it was ever
    // asked. Firefox starts tracking the window's session around now.
    this._rememberSidebar();
    win.delayedStartupPromise?.then(() => !this._destroyed && this._savedSidebarCollapsed() === null && this._rememberSidebar());
  }

  destroy() {
    this._destroyed = true;
    this.win.clearTimeout(this._peekTimer);
    for (const undo of this._cleanup.splice(0).reverse()) {
      try {
        undo();
      } catch (error) {
        console.error(error);
      }
    }
  }

  _listen(target, type, handler, options) {
    if (!target) {
      return;
    }
    target.addEventListener(type, handler, options);
    this._cleanup.push(() => target.removeEventListener(type, handler, options));
  }

  _observe(topic, handler) {
    const observer = { observe: handler };
    Services.obs.addObserver(observer, topic);
    this._cleanup.push(() => Services.obs.removeObserver(observer, topic));
  }

  _observePref(pref, handler) {
    Services.prefs.addObserver(pref, handler);
    this._cleanup.push(() => Services.prefs.removeObserver(pref, handler));
  }

  _xul(name, attributes = {}, parent = null) {
    const element = this.doc.createXULElement(name);
    for (const [key, value] of Object.entries(attributes)) {
      element.setAttribute(key, value);
    }
    parent?.appendChild(element);
    return element;
  }

  _html(name, attributes = {}, parent = null) {
    const element = this.doc.createElementNS("http://www.w3.org/1999/xhtml", name);
    for (const [key, value] of Object.entries(attributes)) {
      element.setAttribute(key, value);
    }
    parent?.appendChild(element);
    return element;
  }

  $(id) {
    return this.doc.getElementById(id);
  }

  // ---------------------------------------------------------------------------
  // Sidebar furniture
  // ---------------------------------------------------------------------------

  _buildSpaceHeader() {
    const tabs = this.$("tabbrowser-tabs");
    const scrollbox = this.$("tabbrowser-arrowscrollbox");
    if (!tabs || !scrollbox || scrollbox.parentNode != tabs) {
      return;
    }
    const header = this._xul("hbox", {
      id: "ventus-space-header",
      role: "button",
      tooltiptext: "Edit this Space",
    });
    this._xul("label", { class: "ventus-space-icon" }, header);
    this._xul("label", { class: "ventus-space-name", crop: "end" }, header);
    this._xul("image", { class: "ventus-space-isolated", src: "chrome://global/skin/icons/security.svg" }, header);
    tabs.insertBefore(header, scrollbox);
    this.spaceHeader = header;
    this._listen(header, "click", event => {
      if (event.button == 0 && this.spacesEnabled) {
        this.openSpaceEditor(this.activeSpaceId, header);
      }
    });
  }

  _buildTodayDivider() {
    const periphery = this.$("tabbrowser-arrowscrollbox-periphery");
    if (!periphery) {
      return;
    }
    const divider = this._xul("hbox", { id: "ventus-today-divider" });
    this._html("div", { class: "ventus-line" }, divider);
    const clear = this._xul(
      "toolbarbutton",
      { id: "ventus-clear-button", label: "Clear", tooltiptext: "Close the tabs below that are not pinned" },
      divider
    );
    periphery.insertBefore(divider, periphery.firstChild);
    this._listen(clear, "command", () => this.clearToday());
  }

  _buildSwitcher() {
    const container = this.$("sidebar-container");
    if (!container) {
      return;
    }
    this.updatePill = this._xul("toolbarbutton", { id: "ventus-update-pill", hidden: "true" }, container);
    this._listen(this.updatePill, "command", () => {
      const url = this.updatePill.getAttribute("href");
      if (url) {
        this.win.openTrustedLinkIn(url, "tab");
      }
    });

    const bar = this._xul("hbox", { id: "ventus-switcher" }, container);
    this.libraryButton = this._xul(
      "toolbarbutton",
      { id: "ventus-library-button", class: "ventus-bar-button", tooltiptext: "Library", type: "menu" },
      bar
    );
    this.spaceList = this._xul("hbox", { id: "ventus-space-list" }, bar);
    this.newSpaceButton = this._xul(
      "toolbarbutton",
      { id: "ventus-new-space-button", class: "ventus-bar-button", tooltiptext: "New Space" },
      bar
    );
    this._listen(this.newSpaceButton, "command", () => this.createSpace());
    this._listen(this.spaceList, "command", event => {
      const id = event.target.getAttribute("space");
      if (id) {
        this.switchSpace(id);
      }
    });
    this._listen(this.spaceList, "contextmenu", event => {
      const id = event.target.getAttribute?.("space");
      if (id) {
        event.preventDefault();
        this.openSpaceEditor(id, event.target);
      }
    });
    if (!this.spacesEnabled) {
      this.spaceList.hidden = true;
      this.newSpaceButton.hidden = true;
    }
  }

  _buildHotzone() {
    // The strip above the page, to move the window by. See ventus.css.
    this._html("div", { id: "ventus-titlebar" }, this.doc.body);
    const hotzone = this._html("div", { id: "ventus-hotzone" }, this.doc.body);
    this._listen(hotzone, "mouseenter", () => this._setPeek(true));
    this._listen(this.win, "mousemove", event => this._onMouseMove(event));
    this._listen(this.doc, "mouseleave", () => this._schedulePeekEnd());
  }

  /**
   * Two fingers swiped sideways on the trackpad go back and forward. Firefox listens
   * for that on the page alone, so with the pointer anywhere else (the sidebar, slid in
   * or not, the strip above the page, the gap at the window's edge) a swipe did
   * nothing. Hand those to Firefox's own handler as well: a swipe then means the same
   * wherever in the window the pointer is.
   */
  _initSwipes() {
    const { win } = this;
    const types = ["MayStart", "Start", "Update", "End", ""].map(type => "MozSwipeGesture" + type);
    const handled = new WeakSet();
    const handle = event => {
      const gestures = win.gGestureSupport;
      // Firefox's listener has the ones on the page.
      if (!gestures || handled.has(event) || win.gBrowser.tabbox.contains(event.target)) {
        return;
      }
      handled.add(event);
      gestures.handleEvent(event);
    };
    for (const type of types) {
      this._listen(win, type, handle, true);
    }

    // These events do not leave a shadow tree, and much of the sidebar is inside one:
    // the empty part of the tab list, for a start. So listen in each shadow tree the
    // pointer comes over. A swipe goes to what is under the pointer.
    const watched = new WeakSet();
    this._listen(
      win,
      "mouseover",
      event => {
        let root = event.originalTarget?.getRootNode?.();
        while (root && root.host && !watched.has(root)) {
          watched.add(root);
          for (const type of types) {
            this._listen(root, type, handle, true);
          }
          root = root.host.getRootNode();
        }
      },
      true
    );

    // A list that scrolls up and down takes every wheel event for itself once it is
    // long enough to scroll, sideways ones included, and Firefox then sees no swipe.
    // Keep the sideways ones from it: it has no use for them.
    this._listen(
      win,
      "wheel",
      event => {
        if (
          Math.abs(event.deltaX) > Math.abs(event.deltaY) &&
          event.target.closest?.("arrowscrollbox")?.getAttribute("orient") == "vertical"
        ) {
          event.stopPropagation();
        }
      },
      true
    );
  }

  _buildToast() {
    this.toast = this._html("div", { id: "ventus-toast", role: "status", hidden: "" }, this.doc.body);
  }

  showToast(message) {
    const { toast, win } = this;
    toast.textContent = message;
    toast.hidden = false;
    win.clearTimeout(this._toastTimer);
    this._toastTimer = win.setTimeout(() => {
      toast.hidden = true;
    }, 1600);
  }

  /** Hide Firefox's row of sidebar tools, which lives in sidebar-main's shadow tree. */
  async _styleSidebarMain() {
    try {
      await this.win.SidebarController?.promiseInitialized;
      const sidebarMain = this.doc.querySelector("sidebar-main");
      await sidebarMain?.updateComplete;
      const shadow = sidebarMain?.shadowRoot;
      if (!shadow || this._destroyed) {
        return;
      }
      const sheet = new this.win.CSSStyleSheet();
      sheet.replaceSync(SIDEBAR_MAIN_CSS);
      shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
    } catch (error) {
      console.error("Ventus: could not style the sidebar.", error);
    }
  }

  /**
   * Firefox can shrink its sidebar to a strip of icons or hide it. Ventus has its own
   * way to hide the sidebar, so keep Firefox's shown and expanded.
   */
  async _keepSidebarOpen() {
    const { win } = this;
    const enforce = () => {
      if (this._destroyed || this.root.hasAttribute("customizing")) {
        return;
      }
      try {
        const state = win.SidebarController?._state;
        if (!state) {
          return;
        }
        if (state.launcherVisible === false) {
          state.launcherVisible = true;
        }
        if (state.launcherExpanded === false) {
          state.launcherExpanded = true;
        }
      } catch (error) {
        console.error("Ventus: could not keep the sidebar open.", error);
      }
    };
    try {
      await win.SidebarController?.promiseInitialized;
    } catch (error) {
      // Carry on: the observer below still applies.
    }
    if (this._destroyed) {
      return;
    }
    enforce();
    const container = this.$("sidebar-container");
    const sidebarMain = this.doc.querySelector("sidebar-main");
    const observer = new win.MutationObserver(() => win.queueMicrotask(enforce));
    if (container) {
      observer.observe(container, { attributes: true, attributeFilter: ["hidden"] });
    }
    if (sidebarMain) {
      observer.observe(sidebarMain, { attributes: true, attributeFilter: ["expanded"] });
    }
    this._cleanup.push(() => observer.disconnect());
  }

  /** Publish the sidebar's width and the toolbar's height to the stylesheet. */
  _observeMetrics() {
    const { win, root } = this;
    const container = this.$("sidebar-container");
    const toolbox = this.$("navigator-toolbox");
    root.style.setProperty("--ventus-sidebar-min", `${SIDEBAR_MIN}px`);
    const update = () => {
      if (this._destroyed) {
        return;
      }
      if (container) {
        // Put away, the sidebar is as wide as this says, so there is nothing to measure
        // but the width Firefox restored for it.
        this._publishSidebarWidth(this.sidebarFloats ? parseFloat(container.style.width) : container.getBoundingClientRect().width);
      }
      if (toolbox) {
        const height = toolbox.getBoundingClientRect().height;
        if (height > 0) {
          root.style.setProperty("--ventus-toolbox-height", `${height}px`);
        }
      }
    };
    const observer = new win.ResizeObserver(update);
    if (container) {
      observer.observe(container);
    }
    if (toolbox) {
      observer.observe(toolbox);
    }
    this._cleanup.push(() => observer.disconnect());
    update();
  }

  /** Tell the stylesheet, and Firefox's toolbar, how wide the sidebar is. */
  _publishSidebarWidth(width) {
    const { win, root } = this;
    if (!(width > 0)) {
      return;
    }
    root.style.setProperty("--ventus-sidebar-width", `${width}px`);
    // Too narrow for every button in one row: they take two.
    const twoRows = width < SIDEBAR_ONE_ROW;
    if (twoRows != root.hasAttribute("ventus-two-rows")) {
      root.toggleAttribute("ventus-two-rows", twoRows);
      if (this._resize && !win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        // Mid-drag, the buttons that changed rows fade in where they now are.
        for (const button of this.doc.querySelectorAll("#nav-bar-customization-target > toolbarbutton:not(#ventus-sidebar-button), #nav-bar > #PanelUI-button")) {
          button.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
        }
      }
    }
    // Firefox works out which toolbar buttons fit, and moves the rest into the
    // "more tools" menu, when the window changes size. Here the toolbar is as
    // wide as the sidebar, so it has to do the same when the sidebar does.
    if (this._lastSidebarWidth && Math.abs(width - this._lastSidebarWidth) >= 1) {
      win.dispatchEvent(new win.Event("resize"));
    }
    this._lastSidebarWidth = width;
  }

  // ---------------------------------------------------------------------------
  // Resizing the sidebar
  // ---------------------------------------------------------------------------

  /**
   * The handle between the sidebar and the page. Firefox has a splitter there, but it
   * stops at a minimum width and knows nothing of putting the sidebar away, so Ventus
   * lays its own handle over it: drag to resize, drag to the window's edge to close,
   * double-click for the usual width.
   */
  _buildResizer() {
    const handle = this._html("div", { id: "ventus-resizer", role: "separator", "aria-orientation": "vertical" }, this.doc.body);
    this.resizer = handle;
    this._listen(handle, "pointerdown", event => this._onResizeStart(event));
    this._listen(handle, "pointermove", event => this._onResizeMove(event));
    this._listen(handle, "pointerup", event => this._endResize(event, true));
    this._listen(handle, "pointercancel", event => this._endResize(event, false));
    this._listen(handle, "lostpointercapture", event => this._endResize(event, false));
    this._listen(handle, "dblclick", () => this.setSidebarWidth(SIDEBAR_DEFAULT));
    this._listen(
      this.win,
      "keydown",
      event => {
        if (this._resize && event.key == "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this._endResize(null, false);
        }
      },
      true
    );
  }

  get sidebarWidthLimits() {
    const most = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.floor(this.win.innerWidth / 2)));
    return { least: SIDEBAR_MIN, most, snap: SIDEBAR_MIN - SIDEBAR_SNAP };
  }

  /** The sidebar's width when it is open. */
  get sidebarWidth() {
    return parseFloat(this.root.style.getPropertyValue("--ventus-sidebar-width")) || SIDEBAR_DEFAULT;
  }

  /** How far the pointer is from the window edge the sidebar is on. */
  _pointerInset(event) {
    return this.win.RTL_UI ? this.win.innerWidth - event.clientX : event.clientX;
  }

  /** Resize the sidebar without remembering the width: what a drag does as it goes. */
  _showSidebarWidth(width) {
    const { least, most } = this.sidebarWidthLimits;
    width = Math.round(Math.max(least, Math.min(most, width)));
    const container = this.$("sidebar-container");
    if (container) {
      container.style.width = `${width}px`;
    }
    this._publishSidebarWidth(width);
    return width;
  }

  /** Resize the sidebar and remember the width for this window. */
  setSidebarWidth(width) {
    width = this._showSidebarWidth(width);
    try {
      // Firefox keeps it with the window's session and gives it to new windows.
      const state = this.win.SidebarController?._state;
      if (state) {
        state.expandedLauncherWidth = width;
      }
    } catch (error) {
      console.error("Ventus: could not save the sidebar's width.", error);
    }
    return width;
  }

  _onResizeStart(event) {
    if (event.button != 0 || this._resize || this.sidebarFloats) {
      return;
    }
    event.preventDefault();
    const width = this.sidebarWidth;
    this._resize = { pointer: event.pointerId, from: width, grab: this._pointerInset(event) - width, closing: false };
    try {
      this.resizer.setPointerCapture(event.pointerId);
    } catch (error) {
      // The pointer is already gone; the drag ends with the next event.
    }
    this.root.setAttribute("ventus-resizing", "");
  }

  _onResizeMove(event) {
    const resize = this._resize;
    if (!resize || event.pointerId != resize.pointer) {
      return;
    }
    const wanted = this._pointerInset(event) - resize.grab;
    const closing = wanted < this.sidebarWidthLimits.snap;
    if (closing != resize.closing) {
      // Past the point of no use: show the sidebar put away. Dragging back out, while
      // the button is still down, brings it back.
      resize.closing = closing;
      this.root.toggleAttribute("ventus-resize-closing", closing);
      if (closing) {
        this._showSidebarWidth(resize.from);
        this.root.setAttribute("ventus-sidebar", "collapsed");
      } else {
        this.root.removeAttribute("ventus-sidebar");
      }
    }
    if (!closing) {
      this._showSidebarWidth(wanted);
    }
  }

  _endResize(event, keep) {
    const resize = this._resize;
    if (!resize || (event && event.pointerId != resize.pointer)) {
      return;
    }
    this._resize = null;
    this.root.removeAttribute("ventus-resizing");
    this.root.removeAttribute("ventus-resize-closing");
    try {
      this.resizer.releasePointerCapture(resize.pointer);
    } catch (error) {
      // Already released.
    }
    if (keep && resize.closing) {
      // Closed by the drag. The width it had is the one it comes back with.
      this._showSidebarWidth(resize.from);
      this.setSidebarCollapsed(true);
    } else if (keep) {
      this.setSidebarWidth(this.sidebarWidth);
    } else {
      this._showSidebarWidth(resize.from);
      this._applyCollapsed();
    }
  }

  // ---------------------------------------------------------------------------
  // Collapsed sidebar
  // ---------------------------------------------------------------------------

  /** Whether the sidebar is out of the layout and only shown on demand. */
  get sidebarFloats() {
    return this.root.getAttribute("ventus-sidebar") == "collapsed" || this.root.hasAttribute("inFullscreen");
  }

  toggleSidebar() {
    this.setSidebarCollapsed(!this.sidebarCollapsed);
  }

  /**
   * Show or put away this window's sidebar. Each window has its own; the pref only
   * remembers the last choice, for the next window that has nothing to go by.
   */
  setSidebarCollapsed(collapsed) {
    this.sidebarCollapsed = !!collapsed;
    this._rememberSidebar();
    Services.prefs.setBoolPref(PREF_COLLAPSED, this.sidebarCollapsed);
    this._applyCollapsed();
  }

  /** Keep this window's choice with its session, for when the window is restored. */
  _rememberSidebar() {
    try {
      this.win.SessionStore.setCustomWindowValue(this.win, WINDOW_SIDEBAR, this.sidebarCollapsed ? "collapsed" : "open");
    } catch (error) {
      // Not tracked by the session store (yet).
    }
  }

  /** What the session store has for this window: true, false, or null for nothing. */
  _savedSidebarCollapsed() {
    try {
      const saved = this.win.SessionStore.getCustomWindowValue(this.win, WINDOW_SIDEBAR);
      return saved ? saved == "collapsed" : null;
    } catch (error) {
      return null;
    }
  }

  /**
   * A restored window comes back as it was. A new one starts like the window it was
   * opened from (a tab dragged out, New Window), and the first window of a run starts
   * like the last choice made.
   */
  _initialSidebarCollapsed() {
    const saved = this._savedSidebarCollapsed();
    if (saved !== null) {
      return saved;
    }
    try {
      const from = this.win.opener;
      if (from && !from.closed && from.document.documentElement.hasAttribute("ventus")) {
        return from.document.documentElement.getAttribute("ventus-sidebar") == "collapsed";
      }
    } catch (error) {
      // The opener is not a window to copy from.
    }
    return Services.prefs.getBoolPref(PREF_COLLAPSED, false);
  }

  _applyCollapsed() {
    const collapsed = this.sidebarCollapsed;
    if (collapsed) {
      this.root.setAttribute("ventus-sidebar", "collapsed");
    } else {
      this.root.removeAttribute("ventus-sidebar");
    }
    this._setPeek(false);
  }

  _setPeek(peek) {
    this.win.clearTimeout(this._peekTimer);
    this._peekTimer = null;
    this.root.toggleAttribute("ventus-peek", peek && this.sidebarFloats);
  }

  _onMouseMove(event) {
    if (!this.root.hasAttribute("ventus-peek")) {
      return;
    }
    const container = this.$("sidebar-container");
    const edge = container ? container.getBoundingClientRect().right + 24 : 0;
    const rtl = this.win.RTL_UI;
    const outside = rtl ? event.clientX < this.win.innerWidth - edge : event.clientX > edge;
    if (outside) {
      this._schedulePeekEnd();
    } else if (this._peekTimer) {
      this.win.clearTimeout(this._peekTimer);
      this._peekTimer = null;
    }
  }

  _schedulePeekEnd() {
    if (!this.root.hasAttribute("ventus-peek") || this._peekTimer) {
      return;
    }
    this._peekTimer = this.win.setTimeout(() => {
      this._peekTimer = null;
      // Stay open while a menu or panel from the sidebar is showing.
      if (this._hasOpenPopup()) {
        this._schedulePeekEnd();
        return;
      }
      this._setPeek(false);
    }, 250);
  }

  _hasOpenPopup() {
    for (const popup of this.doc.querySelectorAll("menupopup, panel")) {
      if (popup.state == "open" || popup.state == "showing") {
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Tabs and Spaces
  // ---------------------------------------------------------------------------

  get gBrowser() {
    return this.win.gBrowser;
  }

  _tabValue(tab, key) {
    try {
      return this.win.SessionStore.getCustomTabValue(tab, key) || "";
    } catch (error) {
      return "";
    }
  }

  _setTabValue(tab, key, value) {
    try {
      if (value) {
        this.win.SessionStore.setCustomTabValue(tab, key, value);
      } else {
        this.win.SessionStore.deleteCustomTabValue(tab, key);
      }
    } catch (error) {
      // The tab is not tracked by the session store (yet); the attribute still applies.
    }
  }

  _initTabs() {
    const { gBrowser, win } = this;
    const container = gBrowser.tabContainer;
    this._listen(container, "TabOpen", event => this._onTabOpen(event.target));
    this._listen(container, "TabSelect", () => this._onTabSelect());
    this._listen(container, "TabPinned", event => this._onTabPinned(event.target));
    this._listen(container, "TabUnpinned", event => this._onTabUnpinned(event.target));
    this._listen(container, "SSTabRestoring", event => this._onTabRestoring(event.target));
    this._listen(win, "SSWindowRestored", () => this._onWindowRestored());

    this.activeSpaceId = this._savedActiveSpace();
    for (const tab of gBrowser.tabs) {
      this._adoptTab(tab);
    }
    this.switchSpace(this.activeSpaceId, { force: true });
  }

  _savedActiveSpace() {
    if (!this.spacesEnabled) {
      return VentusSpaces.first.id;
    }
    let id = "";
    try {
      id = this.win.SessionStore.getCustomWindowValue(this.win, WINDOW_SPACE);
    } catch (error) {
      // Not tracked by the session store yet.
    }
    id ||= Services.prefs.getStringPref(PREF_LAST_SPACE, "");
    return (VentusSpaces.get(id) ?? VentusSpaces.first).id;
  }

  spaceOf(tab) {
    return tab.getAttribute("ventus-space") || "";
  }

  /** Give a tab its Space and pinned state, from the session store when it has them. */
  _adoptTab(tab) {
    let spaceId = this._tabValue(tab, TAB_SPACE);
    if (!spaceId || !VentusSpaces.get(spaceId)) {
      spaceId = this.activeSpaceId ?? VentusSpaces.first.id;
      this._setTabValue(tab, TAB_SPACE, spaceId);
    }
    tab.setAttribute("ventus-space", spaceId);
    tab.toggleAttribute("ventus-pinned", !tab.pinned && this._tabValue(tab, TAB_PINNED) == "1");
  }

  _onTabOpen(tab) {
    // The session store attaches a restored tab's values right after TabOpen, in the
    // same turn. Look once that turn is over.
    Promise.resolve().then(() => {
      if (this._destroyed || !tab.isConnected || tab.closing) {
        return;
      }
      const known = !!this._tabValue(tab, TAB_SPACE);
      this._adoptTab(tab);
      if (!known) {
        this._placeNewTab(tab);
      }
      if (tab.selected) {
        // Selected before it had a Space, so _onTabSelect could not record it.
        this.lastSelected.set(this.spaceOf(tab), tab);
      }
      this._applyVisibility(tab);
    });
  }

  _onTabRestoring(tab) {
    this._adoptTab(tab);
    this._applyVisibility(tab);
  }

  _onWindowRestored() {
    const collapsed = this._savedSidebarCollapsed();
    if (collapsed === null) {
      // A session from before windows kept this.
      this._rememberSidebar();
    } else if (collapsed != this.sidebarCollapsed) {
      this.sidebarCollapsed = collapsed;
      this._applyCollapsed();
    }
    for (const tab of this.gBrowser.tabs) {
      this._adoptTab(tab);
    }
    const selected = this.gBrowser.selectedTab;
    const id = selected.pinned ? this._savedActiveSpace() : this.spaceOf(selected);
    this.switchSpace(id, { force: true });
  }

  _onTabSelect() {
    const tab = this.gBrowser.selectedTab;
    if (tab.pinned || !this.spacesEnabled) {
      return;
    }
    const spaceId = this.spaceOf(tab);
    if (!spaceId) {
      return;
    }
    this.lastSelected.set(spaceId, tab);
    // Selecting a tab of another Space (from the list of all tabs, say) goes there.
    if (spaceId != this.activeSpaceId && VentusSpaces.get(spaceId)) {
      this.switchSpace(spaceId);
    }
  }

  _onTabPinned(tab) {
    // Favorites show in every Space.
    tab.removeAttribute("ventus-pinned");
    this._setTabValue(tab, TAB_PINNED, "");
    if (tab.hidden) {
      this.gBrowser.showTab(tab);
    }
  }

  _onTabUnpinned(tab) {
    tab.setAttribute("ventus-space", this.activeSpaceId);
    this._setTabValue(tab, TAB_SPACE, this.activeSpaceId);
    this._applyVisibility(tab);
  }

  /** Where today's tabs start: after the Favorites and the tabs pinned in a Space. */
  _todayIndex(exceptTab = null) {
    let index = this.gBrowser.pinnedTabCount;
    for (const tab of this.gBrowser.tabs) {
      if (tab != exceptTab && !tab.pinned && tab.hasAttribute("ventus-pinned")) {
        index++;
      }
    }
    return index;
  }

  _placeNewTab(tab) {
    if (tab.pinned || tab.group || tab.splitview) {
      return;
    }
    const start = this._todayIndex(tab);
    const onTop = Services.prefs.getBoolPref(PREF_NEW_TABS_ON_TOP, true);
    // Never leave a new tab among the pinned ones, where the divider would be wrong.
    if (onTop ? tab._tPos != start : tab._tPos < start) {
      this.gBrowser.moveTabTo(tab, { tabIndex: start });
    }
  }

  // ---------------------------------------------------------------------------
  // Dragging tabs
  // ---------------------------------------------------------------------------
  //
  // Firefox moves the tabs about while one is dragged, and its code for that takes
  // the row with the New Tab button to be the last thing in the list. In Ventus the
  // row sits between the tabs pinned in the Space and today's tabs. Left alone, a
  // dragged tab is held above the row and a tab below it cannot be moved at all.
  //
  // Three things make the two agree:
  //   - Firefox asks the row where it is to know how far down a tab may go. The row
  //     answers with the end of the list.
  //   - When a tab is lifted out of the list Firefox moves the row down to keep the
  //     tabs after it in place. ventus.css undoes that when the lifted tab was below
  //     the row to begin with.
  //   - The row steps aside when a tab is dragged across it, and where the tab is
  //     let go decides whether it is pinned in the Space: above the row it is, below
  //     it is not.

  _initTabDragging() {
    const container = this.gBrowser.tabContainer;
    const row = this.$("tabbrowser-arrowscrollbox-periphery");
    if (!container || !row) {
      return;
    }
    this._todayRow = row;
    this._rowShift = 0;
    this._drag = null;

    let own = row;
    let native = null;
    while (own && !native) {
      own = Object.getPrototypeOf(own);
      native = own && Object.getOwnPropertyDescriptor(own, "screenY")?.get;
    }
    if (native) {
      Object.defineProperty(row, "screenY", {
        configurable: true,
        get: () => Math.round(native.call(row) - this._rowShift + this._heightBelowRow()),
      });
      this._cleanup.push(() => delete row.screenY);
    }

    // Added after Firefox's own listeners on the same element, so these run once
    // Firefox has dealt with the event.
    this._listen(container, "dragover", event => this._onTabDragOver(event));
    this._listen(container, "drop", event => this._onTabDrop(event));
    this._listen(container, "dragend", () => this._onTabDragEnd());
    this._cleanup.push(() => this._setRowShift(0));
  }

  /** The height of the row and of everything listed after it. */
  _heightBelowRow() {
    const utils = this.win.windowUtils;
    let height = utils.getBoundsWithoutFlushing(this._todayRow).height;
    for (const item of this._todayRow.parentNode.children) {
      if (item == this._todayRow || item.hasAttribute("ventus-pinned")) {
        continue;
      }
      // A tab group has no box of its own: its label and tabs are laid out in the list.
      for (const box of item.localName == "tab-group" ? item.children : [item]) {
        height += utils.getBoundsWithoutFlushing(box).height;
      }
    }
    return height;
  }

  _setRowShift(shift) {
    if (!this._todayRow || this._rowShift == shift) {
      return;
    }
    this._rowShift = shift;
    this._todayRow.style.translate = shift ? `0 ${shift}px` : "";
  }

  _onTabDragOver(event) {
    let dragged = null;
    try {
      dragged = event.dataTransfer.mozGetDataAt(TAB_DROP_TYPE, 0);
    } catch (error) {
      // Not a tab.
    }
    const container = this.gBrowser.tabContainer;
    // What Firefox lifted out of the list: the tab, or the box around a tab group's
    // label or a split view.
    const lifted =
      dragged?.ownerDocument == this.doc
        ? (dragged.closest?.("[dragtarget]") ?? dragged.splitview?.closest("[dragtarget]") ?? null)
        : null;
    if (
      !lifted ||
      dragged.pinned ||
      event.dataTransfer.dropEffect == "copy" ||
      !this._todayRow.parentNode.contains(lifted)
    ) {
      // A Favorite, something from another window, a copy being made (Ctrl or Option
      // held: the tabs themselves stay where they are), or nothing Firefox is moving.
      this._drag = null;
      this._setRowShift(0);
      return;
    }
    if (this._drag?.dragged != dragged) {
      this._drag = { dragged, fromPinned: lifted.hasAttribute("ventus-pinned"), pinned: false, tabs: [] };
    }
    const drag = this._drag;
    const rowBox = this._todayRow.getBoundingClientRect();
    const rowMiddle = rowBox.top + rowBox.height / 2 - this._rowShift;
    const box = lifted.getBoundingClientRect();
    const above = box.top + box.height / 2 < rowMiddle;
    // Only single tabs can be pinned in a Space, not groups or split views.
    drag.tabs = [...container.querySelectorAll("#tabbrowser-arrowscrollbox > .tabbrowser-tab[dragtarget]")];
    drag.pinned = above && drag.tabs.includes(lifted);
    if (drag.fromPinned) {
      this._setRowShift(above ? 0 : -box.height);
    } else {
      this._setRowShift(above ? box.height : 0);
    }
  }

  _onTabDrop(event) {
    const drag = event.dataTransfer?.dropEffect == "copy" ? null : this._drag;
    this._drag = null;
    if (!drag) {
      this._setRowShift(0);
      return;
    }
    const settle = () => {
      if (this._destroyed) {
        return;
      }
      this._setRowShift(0);
      for (const tab of drag.tabs) {
        if (tab.isConnected && !tab.closing && !tab.pinned) {
          const pinned = drag.pinned && !tab.group && !tab.splitview;
          tab.toggleAttribute("ventus-pinned", pinned);
          this._setTabValue(tab, TAB_PINNED, pinned ? "1" : "");
        }
      }
      this._tidyPinnedOrder();
    };
    // Firefox moves the tab at once, unless it first slides it back inside the list.
    const sliding = drag.tabs.find(tab => tab.hasAttribute("tabdrop-samewindow"));
    if (!sliding) {
      settle();
      return;
    }
    this._settling = true;
    const finish = () => {
      if (this._settling) {
        this._settling = false;
        observer.disconnect();
        settle();
      }
    };
    const observer = new this.win.MutationObserver(() => {
      if (!sliding.hasAttribute("tabdrop-samewindow")) {
        this.win.setTimeout(finish, 0);
      }
    });
    observer.observe(sliding, { attributes: true, attributeFilter: ["tabdrop-samewindow"] });
    // The slide ends with a transition. Should that never be reported, settle anyway.
    this.win.setTimeout(finish, 1000);
  }

  _onTabDragEnd() {
    // Let go outside the list, or cancelled.
    if (!this._settling) {
      this._drag = null;
      this._setRowShift(0);
    }
  }

  /**
   * Put the tabs pinned in a Space back in front of the others in the tab order,
   * keeping each kind in the order it has, so that the order on screen and the order
   * of the tabs agree. A tab in a group or a split view cannot be pinned in a Space.
   */
  _tidyPinnedOrder() {
    const { gBrowser } = this;
    let boundary = -1;
    for (const tab of [...gBrowser.tabs]) {
      if (tab.pinned) {
        continue;
      }
      if (tab.hasAttribute("ventus-pinned") && (tab.group || tab.splitview)) {
        tab.removeAttribute("ventus-pinned");
        this._setTabValue(tab, TAB_PINNED, "");
      }
      if (!tab.hasAttribute("ventus-pinned")) {
        if (boundary < 0) {
          boundary = tab._tPos;
        }
      } else if (boundary >= 0) {
        gBrowser.moveTabTo(tab, { tabIndex: boundary, forceUngrouped: true });
        boundary++;
      }
    }
  }

  /** Show or hide one tab according to the active Space. */
  _applyVisibility(tab) {
    if (!this.spacesEnabled || tab.pinned || tab.closing) {
      return;
    }
    if (this.spaceOf(tab) == this.activeSpaceId) {
      if (tab.hidden) {
        this.gBrowser.showTab(tab);
      }
    } else if (!tab.selected) {
      this.gBrowser.hideTab(tab, HIDDEN_BY);
    }
  }

  tabsInSpace(spaceId) {
    return this.gBrowser.tabs.filter(tab => !tab.pinned && !tab.closing && this.spaceOf(tab) == spaceId);
  }

  /**
   * Make a Space the active one in this window: show its tabs, select one of them
   * (opening a new tab if it has none) and hide the tabs of the other Spaces.
   */
  switchSpace(spaceId, { force = false } = {}) {
    const space = VentusSpaces.get(spaceId) ?? VentusSpaces.first;
    if (space.id == this.activeSpaceId && !force) {
      return;
    }
    const { gBrowser } = this;
    this.activeSpaceId = space.id;

    if (this.spacesEnabled) {
      try {
        this.win.SessionStore.setCustomWindowValue(this.win, WINDOW_SPACE, space.id);
      } catch (error) {
        // Not tracked by the session store yet; the pref below still remembers.
      }
      Services.prefs.setStringPref(PREF_LAST_SPACE, space.id);

      const tabs = this.tabsInSpace(space.id);
      for (const tab of tabs) {
        if (tab.hidden) {
          gBrowser.showTab(tab);
        }
      }
      const current = gBrowser.selectedTab;
      if (!current.pinned && this.spaceOf(current) != space.id) {
        let target = this.lastSelected.get(space.id);
        if (!target?.isConnected || target.closing || target.pinned || this.spaceOf(target) != space.id) {
          target = tabs[0];
        }
        if (!target) {
          target = gBrowser.addTrustedTab(this.win.BROWSER_NEW_TAB_URL, { skipAnimation: true });
          this._adoptTab(target);
        }
        gBrowser.selectedTab = target;
      }
      for (const tab of gBrowser.tabs) {
        this._applyVisibility(tab);
      }
    }
    this._updateSpaceUI();
  }

  switchSpaceByOffset(offset) {
    const spaces = VentusSpaces.all;
    const index = spaces.findIndex(space => space.id == this.activeSpaceId);
    if (index != -1 && spaces.length > 1) {
      this.switchSpace(spaces[(index + offset + spaces.length) % spaces.length].id);
    }
  }

  createSpace() {
    if (!this.spacesEnabled) {
      return null;
    }
    const space = VentusSpaces.create();
    if (!space) {
      this.showToast(`You can have up to ${VentusSpaces.MAX_SPACES} Spaces`);
      return null;
    }
    this.switchSpace(space.id);
    this.openSpaceEditor(space.id, this.spaceHeader ?? this.newSpaceButton);
    return space;
  }

  deleteSpace(spaceId) {
    const fallback = VentusSpaces.all.find(space => space.id != spaceId);
    if (!fallback || !VentusSpaces.get(spaceId)) {
      return;
    }
    // Tabs are not closed with their Space; they move to a remaining one.
    // Every window does this in _onSpacesChanged once the Space is gone.
    VentusSpaces.remove(spaceId);
  }

  moveTabToSpace(tab, spaceId) {
    if (tab.pinned || !VentusSpaces.get(spaceId) || this.spaceOf(tab) == spaceId) {
      return;
    }
    if (tab.selected) {
      // The selected tab cannot be hidden. Pick another tab of this Space first.
      const others = this.tabsInSpace(this.activeSpaceId).filter(other => other != tab);
      const next = others[0] ?? this.gBrowser.addTrustedTab(this.win.BROWSER_NEW_TAB_URL, { skipAnimation: true });
      this._adoptTab(next);
      this.lastSelected.delete(this.activeSpaceId);
      tab.setAttribute("ventus-space", spaceId);
      this._setTabValue(tab, TAB_SPACE, spaceId);
      this.gBrowser.selectedTab = next;
    } else {
      tab.setAttribute("ventus-space", spaceId);
      this._setTabValue(tab, TAB_SPACE, spaceId);
    }
    this._applyVisibility(tab);
  }

  /** Pin a tab in its Space, or unpin it. */
  setPinnedInSpace(tab, pinned) {
    if (tab.pinned || tab.hasAttribute("ventus-pinned") == pinned) {
      return;
    }
    const index = this._todayIndex(tab);
    tab.toggleAttribute("ventus-pinned", pinned);
    this._setTabValue(tab, TAB_PINNED, pinned ? "1" : "");
    // Pinning appends to the pinned tabs; unpinning puts the tab first among today's.
    this.gBrowser.moveTabTo(tab, { tabIndex: index, forceUngrouped: true });
  }

  /** Close the unpinned tabs of the active Space. */
  clearToday() {
    const tabs = this.tabsInSpace(this.activeSpaceId).filter(tab => !tab.hasAttribute("ventus-pinned"));
    if (tabs.length) {
      this.gBrowser.removeTabs(tabs, { animate: false });
    }
  }

  /**
   * Close tabs that have not been looked at for a while. They stay in "Reopen Closed
   * Tab" and in History. Favorites, pinned tabs, the selected tab, tabs playing sound
   * and tabs that may hold unsaved work are left alone.
   */
  archiveStaleTabs(now = Date.now()) {
    const hours = Services.prefs.getIntPref(PREF_ARCHIVE_HOURS, 0);
    if (hours <= 0 || this.isPrivate) {
      return 0;
    }
    const cutoff = now - hours * 3600 * 1000;
    const stale = this.gBrowser.tabs.filter(
      tab =>
        !tab.pinned &&
        !tab.selected &&
        !tab.closing &&
        !tab.multiselected &&
        !tab.hasAttribute("ventus-pinned") &&
        !tab.soundPlaying &&
        !tab.hasAttribute("pictureinpicture") &&
        !tab.linkedBrowser?.hasBeforeUnload &&
        !tab.linkedBrowser?._sharingState?.webRTC?.sharing &&
        tab.lastAccessed < cutoff
    );
    for (const tab of stale) {
      this.gBrowser.removeTab(tab, { animate: false });
    }
    return stale.length;
  }

  _onSpacesChanged() {
    if (!this.spacesEnabled) {
      return;
    }
    // Tabs whose Space was deleted move to the first Space.
    for (const tab of this.gBrowser.tabs) {
      if (!tab.pinned && !VentusSpaces.get(this.spaceOf(tab))) {
        const id = VentusSpaces.first.id;
        tab.setAttribute("ventus-space", id);
        this._setTabValue(tab, TAB_SPACE, id);
      }
    }
    if (!VentusSpaces.get(this.activeSpaceId)) {
      this.switchSpace(VentusSpaces.first.id, { force: true });
      return;
    }
    for (const tab of this.gBrowser.tabs) {
      this._applyVisibility(tab);
    }
    this._updateSpaceUI();
  }

  _updateSpaceUI() {
    const space = VentusSpaces.get(this.activeSpaceId) ?? VentusSpaces.first;
    if (this.spacesEnabled) {
      this.root.style.setProperty("--ventus-hue", String(space.hue));
    }
    if (this.spaceHeader) {
      const [icon, name] = this.spaceHeader.children;
      icon.setAttribute("value", this.spacesEnabled ? space.icon : "\u{1F576}\u{FE0F}");
      name.setAttribute("value", this.spacesEnabled ? space.name : "Private");
      this.spaceHeader.toggleAttribute("isolated", this.spacesEnabled && space.isolated);
    }
    if (this.spaceList && this.spacesEnabled) {
      const buttons = VentusSpaces.all.map(entry => {
        const button = this._xul("toolbarbutton", {
          class: "ventus-bar-button ventus-space-button",
          space: entry.id,
          label: entry.icon,
          tooltiptext: entry.name,
          "aria-label": entry.name,
        });
        button.toggleAttribute("active", entry.id == space.id);
        return button;
      });
      this.spaceList.replaceChildren(...buttons);
      this.newSpaceButton.hidden = VentusSpaces.all.length >= VentusSpaces.MAX_SPACES;
    }
    if (this.editingSpaceId && this.spacePanel?.state == "open") {
      this._fillSpaceEditor();
    }
  }

  // ---------------------------------------------------------------------------
  // Space editor
  // ---------------------------------------------------------------------------

  _buildSpacePanel() {
    const popupSet = this.$("mainPopupSet");
    if (!popupSet) {
      return;
    }
    const panel = this._xul("panel", { id: "ventus-space-panel", type: "arrow", orient: "vertical" }, popupSet);
    const editor = this._html("div", { class: "ventus-editor" }, panel);

    const name = this._html(
      "input",
      { class: "ventus-editor-name", type: "text", maxlength: "40", "aria-label": "Space name", placeholder: "Space name" },
      editor
    );
    const icons = this._html("div", { class: "ventus-editor-row", role: "group", "aria-label": "Icon" }, editor);
    for (const icon of VentusSpaces.ICONS) {
      const button = this._html("button", { class: "ventus-editor-choice", type: "button", "data-icon": icon }, icons);
      button.textContent = icon;
    }
    const hues = this._html("div", { class: "ventus-editor-row", role: "group", "aria-label": "Colour" }, editor);
    for (const hue of VentusSpaces.HUES) {
      const button = this._html(
        "button",
        { class: "ventus-editor-choice ventus-editor-swatch", type: "button", "data-hue": String(hue), "aria-label": `Colour ${hue}` },
        hues
      );
      button.style.setProperty("--swatch-hue", String(hue));
    }
    const isolateLabel = this._html("label", { class: "ventus-editor-isolate" }, editor);
    const isolate = this._html("input", { type: "checkbox" }, isolateLabel);
    this._html("span", {}, isolateLabel).textContent =
      "Keep cookies and site data in this Space separate from other Spaces (new tabs only)";
    const actions = this._html("div", { class: "ventus-editor-actions" }, editor);
    const remove = this._html("button", { class: "ventus-editor-delete", type: "button" }, actions);
    remove.textContent = "Delete Space";
    const done = this._html("button", { class: "ventus-editor-done", type: "button" }, actions);
    done.textContent = "Done";

    this.spacePanel = panel;
    this.spaceEditor = { name, icons, hues, isolate, remove };

    const change = changes => {
      if (this.editingSpaceId) {
        VentusSpaces.update(this.editingSpaceId, changes);
      }
    };
    this._listen(name, "change", () => change({ name: name.value }));
    this._listen(name, "keydown", event => {
      if (event.key == "Enter") {
        change({ name: name.value });
        panel.hidePopup();
      }
    });
    this._listen(icons, "click", event => {
      const icon = event.target.closest("[data-icon]")?.dataset.icon;
      if (icon) {
        change({ icon });
      }
    });
    this._listen(hues, "click", event => {
      const hue = event.target.closest("[data-hue]")?.dataset.hue;
      if (hue) {
        change({ hue: Number(hue) });
      }
    });
    this._listen(isolate, "change", () => change({ isolated: isolate.checked }));
    this._listen(done, "click", () => {
      change({ name: name.value });
      panel.hidePopup();
    });
    this._listen(remove, "click", () => {
      const id = this.editingSpaceId;
      panel.hidePopup();
      this.deleteSpace(id);
    });
    this._listen(panel, "popuphidden", event => {
      if (event.target == panel) {
        // Keep a name that was typed but not confirmed.
        if (this.editingSpaceId && VentusSpaces.get(this.editingSpaceId)) {
          change({ name: name.value });
        }
        this.editingSpaceId = null;
      }
    });
  }

  openSpaceEditor(spaceId, anchor) {
    if (!this.spacePanel || !VentusSpaces.get(spaceId)) {
      return;
    }
    this.editingSpaceId = spaceId;
    this._fillSpaceEditor();
    this.spacePanel.openPopup(anchor, "after_start", 0, 0, false, false);
    this.win.setTimeout(() => this.spaceEditor.name.select(), 0);
  }

  _fillSpaceEditor() {
    const space = VentusSpaces.get(this.editingSpaceId);
    if (!space) {
      this.spacePanel.hidePopup();
      return;
    }
    const { name, icons, hues, isolate, remove } = this.spaceEditor;
    if (this.doc.activeElement != name) {
      name.value = space.name;
    }
    for (const button of icons.children) {
      button.setAttribute("aria-pressed", String(button.dataset.icon == space.icon));
    }
    for (const button of hues.children) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.hue) == space.hue));
    }
    isolate.checked = space.isolated;
    remove.hidden = VentusSpaces.all.length <= 1;
  }

  // ---------------------------------------------------------------------------
  // Menus
  // ---------------------------------------------------------------------------

  _buildLibraryMenu() {
    const button = this.libraryButton;
    if (!button) {
      return;
    }
    const { win } = this;
    const popup = this._xul("menupopup", { id: "ventus-library-menu" }, button);
    const item = (label, run) => {
      const element = this._xul("menuitem", { label }, popup);
      this._listen(element, "command", event => {
        event.stopPropagation();
        try {
          run();
        } catch (error) {
          console.error(error);
        }
      });
      return element;
    };
    item("History", () => win.SidebarController.toggle("viewHistorySidebar"));
    item("Bookmarks", () => win.SidebarController.toggle("viewBookmarksSidebar"));
    item("Downloads", () => win.BrowserCommands.downloadsUI());
    item("Reopen Closed Tab", () => win.SessionWindowUI.undoCloseTab(win));
    this._xul("menuseparator", {}, popup);
    // Firefox's Reader View: the page's text without the clutter around it.
    const reader = item("Reader View", () => this.toggleReaderView());
    reader.id = "ventus-reader-item";
    this._listen(popup, "popupshowing", event => {
      if (event.target != popup) {
        return;
      }
      const { open, available } = this.readerView;
      reader.setAttribute("label", open ? "Close Reader View" : "Reader View");
      reader.toggleAttribute("disabled", !available);
    });
    this._xul("menuseparator", {}, popup);

    const archiveMenu = this._xul("menu", { label: "Archive Tabs After" }, popup);
    const archivePopup = this._xul("menupopup", {}, archiveMenu);
    for (const [hours, label] of ARCHIVE_CHOICES) {
      const choice = this._xul("menuitem", { label, type: "radio", name: "ventus-archive", value: String(hours) }, archivePopup);
      this._listen(choice, "command", event => {
        event.stopPropagation();
        Services.prefs.setIntPref(PREF_ARCHIVE_HOURS, hours);
      });
    }
    this._listen(archivePopup, "popupshowing", event => {
      event.stopPropagation();
      const current = String(Services.prefs.getIntPref(PREF_ARCHIVE_HOURS, 0));
      for (const choice of archivePopup.children) {
        if (choice.getAttribute("value") == current) {
          choice.setAttribute("checked", "true");
        } else {
          choice.removeAttribute("checked");
        }
      }
    });

    const onTop = item("New Tabs Open at the Top", () =>
      Services.prefs.setBoolPref(PREF_NEW_TABS_ON_TOP, !Services.prefs.getBoolPref(PREF_NEW_TABS_ON_TOP, true))
    );
    onTop.setAttribute("type", "checkbox");
    this._listen(popup, "popupshowing", event => {
      if (event.target != popup) {
        return;
      }
      if (Services.prefs.getBoolPref(PREF_NEW_TABS_ON_TOP, true)) {
        onTop.setAttribute("checked", "true");
      } else {
        onTop.removeAttribute("checked");
      }
    });
    this._xul("menuseparator", {}, popup);
    item("Extensions and Themes", () => win.BrowserAddonUI.openAddonsMgr());
    item("Settings", () => win.openPreferences());
  }

  /** Whether the selected tab shows Reader View, and whether it could. */
  get readerView() {
    const browser = this.gBrowser.selectedBrowser;
    const open = browser.currentURI?.spec.startsWith("about:reader") ?? false;
    return { open, available: open || !!browser.isArticle };
  }

  toggleReaderView() {
    if (this.readerView.available) {
      this.$("View:ReaderView")?.doCommand();
    }
  }

  _buildTabContextMenu() {
    const menu = this.$("tabContextMenu");
    if (!menu) {
      return;
    }
    const anchor = this.$("context_pinTab") ?? menu.firstElementChild;
    const pin = this._xul("menuitem", { id: "ventus-context-pin" });
    const move = this._xul("menu", { id: "ventus-context-move", label: "Move to Space" });
    const movePopup = this._xul("menupopup", {}, move);
    menu.insertBefore(move, anchor);
    menu.insertBefore(pin, move);
    this._cleanup.push(() => {
      pin.remove();
      move.remove();
    });

    const contextTabs = () => {
      const tab = this.win.TabContextMenu?.contextTab;
      if (!tab || !this.gBrowser.isTab?.(tab)) {
        return [];
      }
      return tab.multiselected ? this.gBrowser.selectedTabs : [tab];
    };

    this._listen(menu, "popupshowing", event => {
      if (event.target != menu) {
        return;
      }
      const tabs = contextTabs().filter(tab => !tab.pinned);
      pin.hidden = !tabs.length;
      move.hidden = !tabs.length || !this.spacesEnabled || VentusSpaces.all.length < 2;
      if (tabs.length) {
        const pinned = tabs.every(tab => tab.hasAttribute("ventus-pinned"));
        pin.setAttribute("label", pinned ? "Unpin from Space" : "Pin in This Space");
        pin.toggleAttribute("ventus-unpin", pinned);
      }
      movePopup.replaceChildren(
        ...VentusSpaces.all.map(space => {
          const item = this._xul("menuitem", { label: `${space.icon}  ${space.name}`, space: space.id });
          if (tabs.every(tab => this.spaceOf(tab) == space.id)) {
            item.setAttribute("disabled", "true");
          }
          return item;
        })
      );
    });
    this._listen(pin, "command", () => {
      const pinned = !pin.hasAttribute("ventus-unpin");
      for (const tab of contextTabs()) {
        this.setPinnedInSpace(tab, pinned);
      }
    });
    this._listen(movePopup, "command", event => {
      const spaceId = event.target.getAttribute("space");
      for (const tab of contextTabs()) {
        this.moveTabToSpace(tab, spaceId);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // New tabs: container isolation and the command bar
  // ---------------------------------------------------------------------------

  /**
   * In an isolated Space, open new tabs in the Space's container. Tabs with an
   * explicit container and tabs tied to an opener are left as they are. So are tabs
   * that Firefox makes empty in order to fill them itself (skipLoad): the tabs the
   * session store restores, which must come back in the container they were in, and
   * the tab that receives one dragged in from another window.
   */
  _wrapAddTab() {
    const { gBrowser } = this;
    const original = gBrowser.addTab;
    if (typeof original != "function") {
      return;
    }
    const self = this;
    const wrapped = function (uri, options, ...rest) {
      try {
        if (
          self.spacesEnabled &&
          typeof uri == "string" &&
          !options?.userContextId &&
          !options?.openWindowInfo &&
          !options?.createLazyBrowser &&
          !options?.skipLoad
        ) {
          const userContextId = VentusSpaces.userContextIdFor(self.activeSpaceId);
          if (userContextId) {
            options = { ...options, userContextId };
          }
        }
      } catch (error) {
        console.error(error);
      }
      return original.call(this, uri, options, ...rest);
    };
    gBrowser.addTab = wrapped;
    this._cleanup.push(() => {
      if (gBrowser.addTab == wrapped) {
        delete gBrowser.addTab;
      }
    });
  }

  /**
   * The address field doubles as Arc's command bar. "New Tab" opens it empty, and the
   * tab is only created once something is chosen.
   */
  _initCommandBar() {
    const { win } = this;
    const urlbar = win.gURLBar;
    if (!urlbar) {
      return;
    }
    const original = urlbar._whereToOpen;
    if (typeof original == "function") {
      const self = this;
      urlbar._whereToOpen = function (event) {
        const where = original.call(this, event);
        return self._newTabMode && where == "current" ? "tab" : where;
      };
      this._cleanup.push(() => delete urlbar._whereToOpen);
      this._canDeferNewTab = true;
    }

    const command = this.$("cmd_newNavigatorTab");
    this._listen(command, "command", event => {
      if (this.openCommandBar({ newTab: true })) {
        // Keep Firefox's handler, on the command set, from opening a blank tab.
        event.stopPropagation();
      }
    });

    this._listen(urlbar, "blur", () => this._endNewTabMode(), true);
    this._listen(this.gBrowser.tabContainer, "TabSelect", () => this._endNewTabMode(false));
  }

  /** Returns true if the command bar took the request. */
  openCommandBar({ newTab = false } = {}) {
    const urlbar = this.win.gURLBar;
    if (!urlbar || this.root.hasAttribute("customizing")) {
      return false;
    }
    if (!newTab) {
      urlbar.select();
      return true;
    }
    if (!this._canDeferNewTab || !Services.prefs.getBoolPref(PREF_COMMAND_BAR_NEW_TAB, true)) {
      return false;
    }
    this._newTabMode = true;
    urlbar.toggleAttribute("ventus-new-tab", true);
    urlbar.search("");
    return true;
  }

  /** Put the command bar away and hand the keyboard back to the page. */
  closeCommandBar() {
    const urlbar = this.win.gURLBar;
    urlbar.view?.close();
    urlbar.handleRevert();
    urlbar.blur();
    this._endNewTabMode(false);
    this.gBrowser.selectedBrowser.focus();
  }

  _endNewTabMode(revert = true) {
    if (!this._newTabMode) {
      return;
    }
    this._newTabMode = false;
    const urlbar = this.win.gURLBar;
    urlbar.removeAttribute("ventus-new-tab");
    if (revert) {
      // Put the current page's address back in the pill.
      this.win.setTimeout(() => {
        if (!urlbar.focused) {
          urlbar.handleRevert();
        }
      }, 0);
    }
  }

  // ---------------------------------------------------------------------------
  // Shortcuts
  // ---------------------------------------------------------------------------

  _initShortcuts() {
    // Capturing on the window sees a key before the page and before Firefox's own
    // shortcuts, so these win where they overlap (Save Page, Inspector).
    this._listen(this.win, "keydown", event => this._onKeyDown(event), true);
  }

  _onKeyDown(event) {
    if (event.defaultPrevented) {
      return;
    }
    if (event.key == "Escape" && this._newTabMode && !event.isComposing) {
      // One Escape closes the command bar, as in Arc. Firefox alone would take two.
      this.closeCommandBar();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!Services.prefs.getBoolPref(PREF_SHORTCUTS, true)) {
      return;
    }
    const accel = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const key = event.key.toLowerCase();
    let handled = true;

    if (accel && !event.altKey && !event.shiftKey && key == "s") {
      this.toggleSidebar();
    } else if (accel && !event.altKey && event.shiftKey && key == "c") {
      this.copyCurrentUrl();
    } else if (this.spacesEnabled && this._spaceModifier(event) && /^Digit[1-9]$/.test(event.code)) {
      const space = VentusSpaces.all[Number(event.code.slice(5)) - 1];
      if (space) {
        this.switchSpace(space.id);
      }
    } else if (this.spacesEnabled && this._spaceArrowModifier(event) && (key == "arrowleft" || key == "arrowright")) {
      const forward = (key == "arrowright") != this.win.RTL_UI;
      this.switchSpaceByOffset(forward ? 1 : -1);
    } else {
      handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /** Control+digit on macOS, Alt+digit elsewhere. */
  _spaceModifier(event) {
    return IS_MAC
      ? event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
      : event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  }

  /** Command+Control+arrow on macOS, Control+Alt+arrow elsewhere. */
  _spaceArrowModifier(event) {
    return IS_MAC
      ? event.metaKey && event.ctrlKey && !event.altKey && !event.shiftKey
      : event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey;
  }

  copyCurrentUrl() {
    const uri = this.gBrowser.currentURI;
    if (!uri || uri.spec == "about:blank") {
      return;
    }
    // The address as the address field shows it: without a user name and password.
    // From a private window, keep it out of the system's clipboard history.
    const helper = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper);
    helper.copyString(
      Services.io.createExposableURI(uri).displaySpec,
      null,
      this.isPrivate ? Ci.nsIClipboardHelper.Sensitive : Ci.nsIClipboardHelper.NotSensitive
    );
    this.showToast("Link copied");
  }

  // ---------------------------------------------------------------------------
  // Update notice
  // ---------------------------------------------------------------------------

  /**
   * A newer Ventus is out (or, with null, is not). The button at the bottom of the
   * sidebar stays for as long as that is so. A bar across the top of the page says it
   * once, where it is seen with the sidebar put away too, until it is closed or acted
   * on.
   */
  showUpdate(update) {
    if (!this.updatePill) {
      return;
    }
    if (!update) {
      this.updatePill.hidden = true;
      this._updateBar()?.close();
      return;
    }
    this.updatePill.setAttribute("label", `Update available: ${update.version}`);
    this.updatePill.setAttribute("tooltiptext", "Open the download page");
    this.updatePill.setAttribute("href", update.url);
    this.updatePill.hidden = false;
    this._announceUpdate(update);
  }

  _updateBar(win = this.win) {
    try {
      return win.gNotificationBox.getNotificationWithValue(UPDATE_NOTICE);
    } catch (error) {
      return null;
    }
  }

  async _announceUpdate(update) {
    const { win } = this;
    const version = String(update.version);
    if (
      this._announcing == version ||
      Services.prefs.getStringPref(PREF_UPDATE_NOTIFIED, "") == version
    ) {
      return;
    }
    const bar = this._updateBar();
    if (bar?.getAttribute("ventus-version") == version) {
      return;
    }
    bar?.close();
    // Answered in one window is answered in all of them, and for this version for good.
    const seen = () => {
      Services.prefs.setStringPref(PREF_UPDATE_NOTIFIED, version);
      for (const other of Services.wm.getEnumerator("navigator:browser")) {
        if (other != win) {
          this._updateBar(other)?.close();
        }
      }
    };
    this._announcing = version;
    try {
      const box = win.gNotificationBox;
      const added = await box.appendNotification(
        UPDATE_NOTICE,
        {
          label: `Ventus ${version} is available.`,
          priority: box.PRIORITY_INFO_MEDIUM,
          // Closed with its X: said, and not to be said again for this version.
          eventCallback: event => event == "dismissed" && seen(),
        },
        [
          {
            label: "Get the update",
            callback: () => {
              seen();
              win.openTrustedLinkIn(update.url, "tab");
            },
          },
        ]
      );
      added?.setAttribute("ventus-version", version);
    } catch (error) {
      // The button in the sidebar still says it.
      console.error("Ventus: could not show the update notice.", error);
    } finally {
      this._announcing = null;
    }
  }
}
