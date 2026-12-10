// Ventus default preferences.
//
// scripts/integrate.py appends this file to browser/app/profile/firefox.js, so each line
// here replaces Firefox's default for that preference. These are defaults, not locks:
// everything can still be changed in Settings or about:config.
//
// Keep to plain pref("name", value); lines. The file is also read by
// scripts/dev-overlay.py and checked against the Firefox source by
// scripts/check-prefs.py, which fails if a Firefox preference named here no longer
// exists upstream.

// ---------------------------------------------------------------------------
// Ventus
// ---------------------------------------------------------------------------

pref("ventus.enabled", true);
// Each window shows or hides its own sidebar. This is the last choice made in any of
// them, for the first window of a run that has no session to come back to.
pref("ventus.sidebar.collapsed", false);
pref("ventus.spaces.list", "[]");
pref("ventus.spaces.lastActive", "");
// New tabs open at the top of today's tabs, as in Arc.
pref("ventus.tabs.newTabsOnTop", true);
// Close unpinned tabs that have not been looked at for this many hours (0 = never).
// They stay in History and in "Reopen Closed Tab". Arc's own default is 12 hours;
// Ventus starts at 7 days so that nothing disappears overnight.
pref("ventus.tabs.archiveAfterHours", 168);
// "New Tab" opens the command bar instead of a blank tab.
pref("ventus.commandBar.newTab", true);
// The command bar is the search box. A second one in the middle of Firefox's home
// page would sit behind it, off to one side.
pref("browser.newtabpage.activity-stream.showSearch", false);
pref("ventus.shortcuts.enabled", true);
pref("ventus.update.enabled", true);
// Filled in by scripts/integrate.py for real builds.
pref("ventus.update.url", "");
// The version the bar across the top of the page has announced and you have answered. The button
// at the bottom of the sidebar stays until that version is installed.
pref("ventus.update.lastNotified", "");
pref("ventus.build.version", "");

// ---------------------------------------------------------------------------
// Layout: the Ventus interface is built on Firefox's vertical tabs
// ---------------------------------------------------------------------------

pref("sidebar.revamp", true);
pref("sidebar.verticalTabs", true);
pref("sidebar.visibility", "always-show");
pref("browser.tabs.inTitlebar", 1);
pref("browser.toolbars.bookmarks.visibility", "never");
pref("browser.tabs.splitView.enabled", true);
// Dragging a tab moves it. Firefox also turns two tabs into a group when one is held
// over the other for a moment, which gets in the way of putting tabs in order in a
// narrow list. Groups are still made from a tab's menu.
pref("browser.tabs.dragDrop.createGroup.enabled", false);
// Closing the last tab of a Space leaves an empty tab, not a closed window.
pref("browser.tabs.closeWindowWithLastTab", false);
// Come back to the same Spaces and tabs after a restart.
pref("browser.startup.page", 3);
// Archived tabs can be reopened from here.
pref("browser.sessionstore.max_tabs_undo", 100);

// ---------------------------------------------------------------------------
// Downloads are not reported to Google. For each program you download, Firefox asks
// Google whether it is known to be harmful, sending the download's address, the page
// it came from, the file's name, size and fingerprint. The service only answers
// browsers Google has an agreement with, so in Ventus the question would be sent
// and never answered. Checks against the lists kept on this computer (in a build with
// a Safe Browsing key) and uBlock Origin's lists are not affected.
pref("browser.safebrowsing.downloads.remote.enabled", false);
pref("browser.safebrowsing.downloads.remote.url", "");

// No telemetry, studies or remote experiments
// ---------------------------------------------------------------------------

pref("datareporting.healthreport.uploadEnabled", false);
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.usage.uploadEnabled", false);
pref("toolkit.telemetry.unified", false);
pref("toolkit.telemetry.enabled", false);
pref("toolkit.telemetry.server", "data:,");
pref("toolkit.telemetry.archive.enabled", false);
pref("toolkit.telemetry.newProfilePing.enabled", false);
pref("toolkit.telemetry.shutdownPingSender.enabled", false);
pref("toolkit.telemetry.updatePing.enabled", false);
pref("toolkit.telemetry.bhrPing.enabled", false);
pref("toolkit.telemetry.firstShutdownPing.enabled", false);
pref("toolkit.coverage.opt-out", true);
pref("toolkit.coverage.endpoint.base", "");
pref("app.shield.optoutstudies.enabled", false);
pref("app.normandy.enabled", false);
pref("app.normandy.api_url", "");
pref("browser.newtabpage.activity-stream.telemetry", false);
pref("browser.tabs.crashReporting.sendReport", false);
pref("browser.crashReports.unsubmittedCheck.autoSubmit2", false);
pref("browser.discovery.enabled", false);
// Mozilla can change settings from afar outside of studies too ("rollouts"), and
// update Firefox's built-in add-ons between releases. Ventus changes only when a
// new Ventus is installed.
pref("nimbus.rollouts.enabled", false);
pref("extensions.systemAddon.update.enabled", false);

// ---------------------------------------------------------------------------
// Nothing sent while typing, nothing asked about where this computer is
// ---------------------------------------------------------------------------

// Search suggestions send every keystroke in the command bar to the search engine,
// including anything pasted there by mistake. Search itself is not affected. To
// have them back: Settings > Search > Show search suggestions.
pref("browser.search.suggest.enabled", false);
pref("browser.urlbar.suggest.searches", false);
// Firefox asks a Mozilla server which country this network is in.
pref("browser.region.network.url", "");
pref("browser.region.update.enabled", false);
// The weather on Firefox's home page needs a location.
pref("browser.newtabpage.activity-stream.showWeather", false);

// ---------------------------------------------------------------------------
// No sponsored content or promotions
// ---------------------------------------------------------------------------

pref("browser.newtabpage.activity-stream.showSponsored", false);
pref("browser.newtabpage.activity-stream.showSponsoredTopSites", false);
pref("browser.newtabpage.activity-stream.showSponsoredCheckboxes", false);
pref("browser.newtabpage.activity-stream.feeds.section.topstories", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons", false);
pref("browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features", false);
pref("browser.urlbar.suggest.quicksuggest.sponsored", false);
pref("browser.urlbar.suggest.trending", false);
pref("browser.preferences.moreFromMozilla", false);
pref("browser.vpn_promo.enabled", false);
pref("browser.promo.focus.enabled", false);
pref("browser.promo.pin.enabled", false);
pref("browser.aboutwelcome.enabled", false);
pref("browser.startup.homepage_override.mstone", "ignore");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
pref("startup.homepage_override_url", "");
pref("extensions.getAddons.showPane", false);
pref("extensions.htmlaboutaddons.recommendations.enabled", false);

// ---------------------------------------------------------------------------
// Tracking protection
// ---------------------------------------------------------------------------

// Strict Enhanced Tracking Protection: blocks trackers, cross-site cookies,
// cryptominers and fingerprinters in all windows. Firefox takes the level from the
// user's own setting only, so VentusGlue.sys.mjs chooses Strict there on first run.
pref("ventus.trackingProtection.applied", false);
pref("privacy.globalprivacycontrol.enabled", true);
pref("privacy.query_stripping.enabled", true);
pref("privacy.query_stripping.enabled.pbmode", true);
// Send only the origin, not the full address, in cross-site referrers.
pref("network.http.referer.XOriginTrimmingPolicy", 2);

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

// HTTPS-Only Mode in all windows: ask before loading a site without encryption.
pref("dom.security.https_only_mode", true);
// Look site names up over an encrypted connection (DNS over HTTPS, "Increased
// Protection"), so that the network Ventus is on cannot read or change them. The
// lookups go to Cloudflare's resolver, under Mozilla's agreement with it; when it
// cannot be reached, the system's resolver is used. Settings > Privacy & Security >
// DNS over HTTPS changes the provider or turns this off.
pref("network.trr.mode", 2);
// Firefox tests for a Wi-Fi sign-in page and for IPv4/IPv6 by fetching a page from
// Mozilla without encryption. On a network with a sign-in page, open any site.
pref("network.captive-portal-service.enabled", false);
pref("network.connectivity-service.enabled", false);
// OCSP asks a certificate's issuer, without encryption, whether the certificate of
// the site being opened is revoked, which tells the issuer and the network which
// site that is. Revocation is checked on this computer instead (CRLite, below) and
// from the proof a site sends along itself.
pref("security.OCSP.enabled", 0);
// Refuse servers that are open to the TLS renegotiation attack, and do not send
// replayable early data.
pref("security.ssl.require_safe_negotiation", true);
pref("security.ssl.treat_unsafe_negotiation_as_broken", true);
pref("security.tls.enable_0rtt_data", false);
// Enforce certificate pinning even against certificates added to the system store.
pref("security.cert_pinning.enforcement_level", 2);
// Check revocation with the CRLite filters kept on this computer. This is Firefox's
// own default, repeated here because turning OCSP off relies on it.
pref("security.pki.crlite_mode", 2);
// Show look-alike international domain names in their raw form.
pref("network.IDN_show_punycode", true);
// Do not connect to sites before a link is clicked.
pref("network.dns.disablePrefetch", true);
pref("network.dns.disablePrefetchFromHTTPS", true);
pref("network.prefetch-next", false);
pref("network.http.speculative-parallel-limit", 0);
pref("browser.places.speculativeConnect.enabled", false);
pref("browser.urlbar.speculativeConnect.enabled", false);
// Do not let WebRTC reveal local network addresses.
pref("media.peerconnection.ice.default_address_only", true);
pref("media.peerconnection.ice.proxy_only_if_behind_proxy", true);
// Do not let a cross-origin image or script trigger a password prompt.
pref("network.auth.subresource-http-auth-allow", 1);

// ---------------------------------------------------------------------------
// Page content and downloads
// ---------------------------------------------------------------------------

pref("pdfjs.enableScripting", false);
pref("dom.disable_window_move_resize", true);
pref("browser.download.start_downloads_in_tmp_dir", true);
pref("browser.download.always_ask_before_handling_new_types", true);
pref("browser.helperApps.deleteTempFileOnExit", true);
// Do not save logins from forms that were never submitted.
pref("signon.formlessCapture.enabled", false);
// Restoring the tabs after a restart does not need what was typed into their forms,
// nor their session cookies. Keep neither on disk.
pref("browser.sessionstore.privacy_level", 2);

// ---------------------------------------------------------------------------
// Not a developer's build
// ---------------------------------------------------------------------------

// Firefox turns these on in any build Mozilla did not make itself. They let the
// Browser Console run code with the browser's own privileges and let a debugger
// attach to the browser.
pref("devtools.chrome.enabled", false);
pref("devtools.debugger.remote-enabled", false);
pref("browser.dom.window.dump.enabled", false);
pref("devtools.console.stdout.chrome", false);

// ---------------------------------------------------------------------------
// Extensions and updates
// ---------------------------------------------------------------------------

// Only extensions signed by Mozilla, from the user's profile or the application.
pref("xpinstall.signatures.required", true);
pref("xpinstall.whitelist.required", true);
pref("extensions.enabledScopes", 5);
pref("extensions.postDownloadThirdPartyPrompt", false);
pref("extensions.update.enabled", true);
pref("extensions.update.autoUpdateDefault", true);
// Ventus has its own update notice (VentusUpdates.sys.mjs); Firefox's updater is
// compiled out.
pref("app.update.auto", false);
