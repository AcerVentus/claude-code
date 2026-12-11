/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The list of Spaces, shared by every window.
 *
 * A Space is a named set of tabs with its own colour and icon. It can also be
 * "isolated": its new tabs then open in a Firefox container of their own, so cookies
 * and site data in that Space are kept apart from the rest. Saved passwords are not.
 *
 * The list is stored as JSON in the pref ventus.spaces.list. Which Space each tab is in
 * is stored with the tab by the session store (see VentusWindow).
 */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  ContextualIdentityService: "resource://gre/modules/ContextualIdentityService.sys.mjs",
});

const PREF_LIST = "ventus.spaces.list";
const TOPIC_CHANGED = "ventus-spaces-changed";
const MAX_SPACES = 12;
const MAX_NAME_LENGTH = 40;

const DEFAULT_SPACE = Object.freeze({
  id: "home",
  name: "Home",
  icon: "\u{1F3E0}",
  hue: 265,
  isolated: false,
  userContextId: 0,
});

/** Hue angles offered in the Space editor. */
const HUES = Object.freeze([265, 300, 345, 25, 60, 110, 160, 215]);

/** Icons offered in the Space editor. */
const ICONS = Object.freeze([
  "\u{1F3E0}", // house
  "\u{1F4BC}", // briefcase
  "\u{1F4DA}", // books
  "\u{1F3A7}", // headphones
  "\u{1F3AE}", // game controller
  "\u{2708}\u{FE0F}", // airplane
  "\u{1F6D2}", // shopping trolley
  "\u{1F4B0}", // money bag
  "\u{1F9EA}", // test tube
  "\u{1F3A8}", // palette
  "\u{1F4F0}", // newspaper
  "\u{1F331}", // seedling
  "\u{2B50}", // star
  "\u{1F525}", // fire
  "\u{1F30A}", // wave
  "\u{1F319}", // crescent moon
]);

/** Container colours Firefox offers, with the hue each one is closest to. */
const CONTAINER_COLORS = Object.freeze([
  ["blue", 250],
  ["turquoise", 200],
  ["green", 145],
  ["yellow", 95],
  ["orange", 60],
  ["red", 25],
  ["pink", 345],
  ["purple", 300],
]);

function clampHue(value) {
  const hue = Number(value);
  if (!Number.isFinite(hue)) {
    return DEFAULT_SPACE.hue;
  }
  return ((Math.round(hue) % 360) + 360) % 360;
}

function cleanName(value, fallback = "Space") {
  const name = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return name || fallback;
}

function cleanIcon(value) {
  const icon = String(value ?? "").trim();
  // An icon is one emoji, which can be several code points but never many.
  return icon && [...icon].length <= 8 ? icon : DEFAULT_SPACE.icon;
}

/** Turn whatever the pref holds into a well-formed list of Spaces. */
function sanitize(raw) {
  const spaces = [];
  const seen = new Set();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry != "object" || spaces.length >= MAX_SPACES) {
        continue;
      }
      const id = String(entry.id ?? "");
      if (!/^[a-z0-9-]{1,40}$/.test(id) || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const userContextId = Number.isInteger(entry.userContextId) && entry.userContextId > 0 ? entry.userContextId : 0;
      spaces.push({
        id,
        name: cleanName(entry.name),
        icon: cleanIcon(entry.icon),
        hue: clampHue(entry.hue),
        isolated: entry.isolated === true && userContextId > 0,
        userContextId,
      });
    }
  }
  if (!spaces.length) {
    spaces.push({ ...DEFAULT_SPACE });
  }
  return spaces;
}

function closestContainerColor(hue) {
  let best = CONTAINER_COLORS[0];
  let bestDistance = 360;
  for (const entry of CONTAINER_COLORS) {
    const distance = Math.min(Math.abs(entry[1] - hue), 360 - Math.abs(entry[1] - hue));
    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
    }
  }
  return best[0];
}

export const VentusSpaces = {
  HUES,
  ICONS,
  MAX_SPACES,
  TOPIC_CHANGED,

  _spaces: null,
  _observing: false,
  _saving: false,

  /** All Spaces, in the order they are shown. Treat the result as read-only. */
  get all() {
    if (!this._spaces) {
      this._load();
    }
    return this._spaces;
  },

  get(id) {
    return this.all.find(space => space.id == id) ?? null;
  },

  get first() {
    return this.all[0];
  },

  _load() {
    let raw = null;
    try {
      raw = JSON.parse(Services.prefs.getStringPref(PREF_LIST, "[]"));
    } catch (error) {
      console.error("Ventus: could not read the list of Spaces; starting afresh.", error);
    }
    this._spaces = sanitize(raw);
    if (!this._observing) {
      this._observing = true;
      // Pick up changes made elsewhere, for example by Sync or in about:config.
      Services.prefs.addObserver(PREF_LIST, () => {
        if (!this._saving) {
          this._load();
          Services.obs.notifyObservers(null, TOPIC_CHANGED);
        }
      });
    }
  },

  _save() {
    this._saving = true;
    try {
      Services.prefs.setStringPref(PREF_LIST, JSON.stringify(this._spaces));
    } finally {
      this._saving = false;
    }
    Services.obs.notifyObservers(null, TOPIC_CHANGED);
  },

  /** Add a Space and return it, or return null when the list is full. */
  create({ name, icon, hue } = {}) {
    const spaces = this.all;
    if (spaces.length >= MAX_SPACES) {
      return null;
    }
    const usedHues = new Set(spaces.map(space => space.hue));
    const usedIcons = new Set(spaces.map(space => space.icon));
    const space = {
      id: `s-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
      name: cleanName(name, `Space ${spaces.length + 1}`),
      icon: cleanIcon(icon ?? ICONS.find(candidate => !usedIcons.has(candidate))),
      hue: clampHue(hue ?? HUES.find(candidate => !usedHues.has(candidate)) ?? HUES[spaces.length % HUES.length]),
      isolated: false,
      userContextId: 0,
    };
    spaces.push(space);
    this._save();
    return space;
  },

  /** Change a Space's name, icon, colour or isolation. */
  update(id, changes) {
    const space = this.get(id);
    if (!space) {
      return null;
    }
    if ("name" in changes) {
      space.name = cleanName(changes.name, space.name);
    }
    if ("icon" in changes) {
      space.icon = cleanIcon(changes.icon);
    }
    if ("hue" in changes) {
      space.hue = clampHue(changes.hue);
    }
    if ("isolated" in changes) {
      if (changes.isolated) {
        this._ensureContainer(space);
        space.isolated = space.userContextId > 0;
      } else {
        // The container and its cookies are kept, so turning isolation back on
        // returns to the same logins.
        space.isolated = false;
      }
    }
    if (space.userContextId) {
      this._syncContainer(space);
    }
    this._save();
    return space;
  },

  /**
   * Remove a Space. The caller moves its tabs elsewhere first. The last Space cannot
   * be removed. A container made for the Space is left in place: deleting it would
   * also delete its cookies and site data, which is the user's call to make (in
   * Settings, under Tabs).
   */
  remove(id) {
    const spaces = this.all;
    const index = spaces.findIndex(space => space.id == id);
    if (index == -1 || spaces.length <= 1) {
      return false;
    }
    spaces.splice(index, 1);
    this._save();
    return true;
  },

  /** The container new tabs in this Space open in; 0 is the default (none). */
  userContextIdFor(id) {
    const space = this.get(id);
    if (!space?.isolated || !space.userContextId) {
      return 0;
    }
    try {
      if (!lazy.ContextualIdentityService.getPublicIdentityFromId(space.userContextId)) {
        // The container was deleted in Settings. Without it the Space is not isolated.
        return 0;
      }
    } catch (error) {
      return 0;
    }
    return space.userContextId;
  },

  _ensureContainer(space) {
    try {
      if (space.userContextId && lazy.ContextualIdentityService.getPublicIdentityFromId(space.userContextId)) {
        return;
      }
      const identity = lazy.ContextualIdentityService.create(space.name, "circle", closestContainerColor(space.hue));
      space.userContextId = identity.userContextId;
    } catch (error) {
      console.error("Ventus: could not create a container for the Space.", error);
      space.userContextId = 0;
    }
  },

  _syncContainer(space) {
    try {
      const identity = lazy.ContextualIdentityService.getPublicIdentityFromId(space.userContextId);
      if (!identity) {
        // The user deleted the container in Settings.
        space.userContextId = 0;
        space.isolated = false;
        return;
      }
      const color = closestContainerColor(space.hue);
      if (identity.name != space.name || identity.color != color) {
        lazy.ContextualIdentityService.update(space.userContextId, space.name, identity.icon, color);
      }
    } catch (error) {
      console.error("Ventus: could not update the Space's container.", error);
    }
  },
};
