/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tells the user when a newer Ventus build has been published.
 *
 * Ventus is not updated from Mozilla's update servers, which only serve Firefox.
 * Instead it asks the release feed of the Ventus repository (ventus.update.url, a GitHub
 * "list releases" API address) every hour and compares the newest Ventus release in
 * it with this build (ventus.build.version, set when the browser is built). Nothing is
 * downloaded or installed here: the notice links to the release page.
 *
 * A release can be published before all of its packages are ready (see
 * scripts/release.py), so a release counts only once it has the package for this
 * platform.
 *
 * The request carries no cookies and no identifiers.
 */

const PREF_ENABLED = "ventus.update.enabled";
const PREF_URL = "ventus.update.url";
const PREF_BUILD = "ventus.build.version";
const PREF_LAST_CHECK = "ventus.update.lastCheck";
const PREF_LAST_FOUND = "ventus.update.lastFound";

// Every hour, so that a release shows soon after it is published. The timer comes
// round twice as often, to make up for a check that could not get through.
const CHECK_INTERVAL_S = 60 * 60;
const RETRY_INTERVAL_MS = 30 * 60 * 1000;
const STARTUP_DELAY_MS = 30 * 1000;

/** Ventus releases are tagged "ventus-v153.8.0esr". The repository may hold other tags. */
const TAG_PREFIX = "ventus-v";

/**
 * A Ventus version is Mozilla's number for the Firefox release it is built from:
 * "153.8.0esr". A later Ventus build of the same Firefox release is "153.8.0esr-2".
 */
export function parseVersion(text) {
  const match = /^v?(\d+(?:\.\d+){1,3})(?:esr)?(?:-(\d{1,6}))?$/.exec(String(text ?? "").trim());
  return match ? { firefox: match[1], build: Number(match[2] ?? 1) } : null;
}

/** Negative, zero or positive, like a sort comparator. Unparseable versions sort first. */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    return (left ? 1 : 0) - (right ? 1 : 0);
  }
  return Services.vc.compare(left.firefox, right.firefox) || left.build - right.build;
}

/**
 * How the name of this platform's package ends in a release, or null on a platform
 * Ventus is not released for. scripts/release.py has the same endings.
 */
export function packageEnding() {
  const arm = Services.appinfo.XPCOMABI.startsWith("aarch64");
  switch (Services.appinfo.OS) {
    case "WINNT":
      return arm ? null : "-windows-x64.zip";
    case "Darwin":
      return arm ? "-macos-arm64.dmg" : "-macos-x64.dmg";
  }
  return null;
}

/**
 * The newest published Ventus release in a GitHub "list releases" response, as
 * { version, url }, or null. With a package ending, only releases that have such a
 * package count.
 */
export function newestRelease(releases, ending = null, pages = null) {
  let newest = null;
  for (const release of Array.isArray(releases) ? releases : []) {
    const tag = String(release?.tag_name ?? "");
    if (!tag.startsWith(TAG_PREFIX) || release.draft || release.prerelease) {
      continue;
    }
    const assets = Array.isArray(release.assets) ? release.assets : [];
    if (ending && !assets.some(asset => String(asset?.name ?? "").endsWith(ending))) {
      continue;
    }
    const version = tag.slice(TAG_PREFIX.length);
    const url = safeReleaseUrl(release.html_url, pages);
    if (parseVersion(version) && url && (!newest || compareVersions(version, newest.version) > 0)) {
      newest = { version, url };
    }
  }
  return newest;
}

/**
 * Where the release pages of a feed's repository are: for the feed
 * https://api.github.com/repos/owner/name/releases, https://github.com/owner/name/releases/tag/.
 */
export function releasePages(feed) {
  const match = /^https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)\/releases(?:[?\/]|$)/.exec(String(feed ?? ""));
  return match ? `https://github.com/${match[1]}/releases/tag/` : null;
}

/**
 * The only page the update notice opens is a release page on GitHub, and when the
 * repository is known, one of that repository, whatever the feed says.
 */
function safeReleaseUrl(url, pages = null) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol != "https:" || parsed.hostname != "github.com" || parsed.username || parsed.password) {
      return null;
    }
    if (pages && !parsed.href.toLowerCase().startsWith(pages.toLowerCase())) {
      return null;
    }
    return parsed.href;
  } catch (error) {
    return null;
  }
}

export const VentusUpdates = {
  /** The newer release, as { version, url }, or null. */
  available: null,

  _listener: null,
  _timer: null,

  start(listener) {
    this._listener = listener;
    const current = Services.prefs.getStringPref(PREF_BUILD, "");
    if (!parseVersion(current)) {
      // A development build: there is nothing to compare against.
      return;
    }
    // Show a release found on an earlier run straight away.
    try {
      const found = JSON.parse(Services.prefs.getStringPref(PREF_LAST_FOUND, "null"));
      const url = safeReleaseUrl(found?.url, releasePages(Services.prefs.getStringPref(PREF_URL, "")));
      if (found && compareVersions(found.version, current) > 0 && url) {
        this.available = { version: String(found.version), url };
      }
    } catch (error) {
      // Ignore a damaged pref; the next check rewrites it.
    }
    this._timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    this._timer.initWithCallback(() => this._tick(), STARTUP_DELAY_MS, Ci.nsITimer.TYPE_ONE_SHOT);
  },

  async _tick() {
    const now = Math.floor(Date.now() / 1000);
    const last = Services.prefs.getIntPref(PREF_LAST_CHECK, 0);
    if (now - last >= CHECK_INTERVAL_S || last > now) {
      await this.check();
    }
    this._timer.initWithCallback(() => this._tick(), RETRY_INTERVAL_MS, Ci.nsITimer.TYPE_ONE_SHOT);
  },

  /** Ask the release feed now. Resolves to the newer release or null. */
  async check() {
    const current = Services.prefs.getStringPref(PREF_BUILD, "");
    const feed = Services.prefs.getStringPref(PREF_URL, "");
    if (!Services.prefs.getBoolPref(PREF_ENABLED, true) || !parseVersion(current) || !feed.startsWith("https://")) {
      return null;
    }
    try {
      const response = await fetch(feed, {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const newest = newestRelease(await response.json(), packageEnding(), releasePages(feed));
      // Only an answer counts as a check. After a failure (offline, GitHub busy) the
      // timer asks again in half an hour, rather than leaving a security update unseen for hours.
      Services.prefs.setIntPref(PREF_LAST_CHECK, Math.floor(Date.now() / 1000));
      if (newest && compareVersions(newest.version, current) > 0) {
        this.available = newest;
        Services.prefs.setStringPref(PREF_LAST_FOUND, JSON.stringify(this.available));
      } else {
        this.available = null;
        Services.prefs.clearUserPref(PREF_LAST_FOUND);
      }
    } catch (error) {
      console.warn("Ventus: could not check for updates.", error);
      return this.available;
    }
    this._listener?.(this.available);
    return this.available;
  },
};
