# Parlor

Version 1.2.1

Self-hosted video calling. One person runs a small server on their computer;
everyone else calls each other from a phone, tablet or computer.

- **The room.** One shared call for everyone: open the host's link, type the
  room password, press **Join the room**, and you are in with whoever else is
  there. No account.
- **Contacts.** People sign up with a username, send each other a request, and
  can call once it is accepted.
- **Call links.** Create your personal link and send it to anyone. They click
  it, type their name, and call you from their browser: no account, no install.
- **Video and voice calls** with mute, camera on/off and front/back camera
  switching. Every device you are signed in on rings.
- **End-to-end encrypted.** Audio and video are encrypted between the two
  devices; nobody carrying the call can see or hear it. Compare a short code
  once to be certain who is on the other end. See [Encryption](#encryption).
- **Private by design.** No analytics, no accounts with anyone but your own
  server. See [What leaves your devices](#what-leaves-your-devices-and-to-whom).
- **Apps for every platform**, or no app at all: everything also works in a
  normal browser.

## Installers

Each push builds these on GitHub's Windows, macOS and Linux machines
(`.github/workflows/parlor-installers.yml`). Download them from the repository's
**Actions** tab: open the latest "Parlor installers" run and scroll to
**Artifacts**. Every download and every file in it carries the version number
in its name, so you can tell at a glance which one you have.

| File | For | What it is |
| --- | --- | --- |
| `Parlor-Server-Setup-1.2.1.exe` | the host, Windows | The server. Fetches Cloudflare's tunnel program on first start. |
| `Parlor-Server-1.2.1.pkg` | the host, macOS | The same for Mac (Apple silicon and Intel). |
| `Parlor-Setup-1.2.1.exe` | callers, Windows | The calling app. |
| `Parlor-1.2.1.pkg` | callers, macOS | The calling app for Mac (Apple silicon and Intel). |
| `Parlor-1.2.1.apk` | callers, Android 8+ | The calling app. |
| `Parlor-1.2.1-unsigned.ipa`, `Parlor-1.2.1-iOS-Xcode-project.zip` | callers, iPhone and iPad (iOS 15+) | The calling app, which Apple requires you to sign yourself. See [iPhone and iPad](#iphone-and-ipad). |

On an iPhone or iPad the quickest way in needs no installing: open the host's
link in Safari, then Share → Add to Home Screen.

### The host

1. Install and open **Parlor Server**. After a few seconds it shows a link.
2. Send that link to the people you want to call. That is all the setup there is.
   The link lets its holder create an account, so send it only to them.

The window also has **Open** (use Parlor yourself on that computer) and
**Settings** (invite code, a permanent address, keep the computer awake, start at
sign-in). Closing the window leaves the server running; quit from the tray icon
(Windows) or the app menu (Mac). People can only place calls while that computer
is on and online.

### Everyone else

Open the host's link in a browser (on a phone, scan the QR code in the server
app), or install the app and paste the link into it once. Type your name to
join, add each other by username, and call. See [Getting in](#getting-in).

The apps stay running when you close their window so calls keep ringing:
on Windows from the tray, on Mac from the Dock, on Android in the background
(while Parlor is still among your recent apps).

### iPhone and iPad

There are two ways to have Parlor on an iPhone, and the first is the better one
for most people.

**1. From Safari (recommended).** Open the host's link in Safari, tap **Share →
Add to Home Screen**, and open Parlor from the new icon. Nothing to install or
renew, and from iOS 16.4 it can ring for incoming calls while closed (turn on
notifications when it offers).

**2. The app.** Apple lets an iPhone run only apps that are signed for it, by
the App Store or with the Apple ID of the person installing. So there is no
file to download and tap, as there is on Android. Every build publishes the app
ready for signing, in the `Parlor-1.2.1-iOS` download:

- **With a Mac.** Install Xcode from the App Store. Unzip
  `Parlor-1.2.1-iOS-Xcode-project.zip` and open `Parlor-iOS/ios/Parlor.xcodeproj`. In
  Xcode's settings, under **Accounts**, add your Apple ID (a free one works).
  Select the **Parlor** target → **Signing & Capabilities**, choose your name
  as the **Team**, and change the **Bundle Identifier** to something of your
  own, such as `app.parlor.calls.yourname`. Connect the iPhone by cable, pick it
  at the top of the window, and press **Run**. The first time, the phone asks
  you to switch on **Developer Mode** (Settings → Privacy & Security) and to
  trust your Apple ID (Settings → General → VPN & Device Management).
- **Without a Mac.** A sideloading tool such as AltStore or Sideloadly, on a
  Windows PC or a Mac, signs `Parlor-1.2.1-unsigned.ipa` with your Apple ID and puts
  it on the phone. These tools are not Apple's and ask for your Apple ID, so
  consider using a separate Apple ID made for the purpose.

With a free Apple ID the app stops opening after **7 days** and has to be
installed again the same way (AltStore can renew it for you); your account and
contacts are kept. A paid Apple Developer membership (US$99 a year) makes that
a year, and allows TestFlight, which installs the app from a link.

The app is the same Parlor in its own window: it remembers the server, uses the
camera and microphone, and keeps the screen on during calls. It does **not**
ring while closed. Apple offers that only to App Store and TestFlight apps, so
for calls you might miss, use the Safari way above.

### These installers are not signed

They are built without paid Apple or Microsoft developer certificates, so each
system warns once before installing:

- **Windows:** "Windows protected your PC" → **More info** → **Run anyway**.
- **macOS:** right-click the `.pkg` → **Open**, or after a blocked attempt go to
  System Settings → Privacy & Security → **Open Anyway**.
- **Android:** allow your browser or file manager to "install unknown apps"
  when asked.

Each build also publishes the SHA-256 checksum of every installer
(`SHA256SUMS.txt`, `Parlor-1.2.1.apk.sha256`), so you can check that a file someone
forwarded you is the one that was built, and every build is scanned with
Microsoft Defender (Windows installers) and ClamAV (Android app) and fails if
anything is flagged.

The server needs Cloudflare's `cloudflared` program to open its public link. It
is pinned to one release and verified by checksum
(`desktop/cloudflared.lock.json`). The Mac installer carries it. The Windows
installer does not, because download scanners flag installers that contain a
tunnelling tool: on Windows the server app downloads it from Cloudflare's
release page the first time it starts (about 55 MB) and refuses it unless the
checksum matches.

Android only installs an update over an existing app if both were signed with
the same key. Builds are signed with a throwaway key unless you add the
`PARLOR_KEYSTORE_BASE64`, `PARLOR_KEYSTORE_PASSWORD`, `PARLOR_KEY_ALIAS` and
`PARLOR_KEY_PASSWORD` repository secrets; without them, uninstall the old app
before installing a newer build.

## The address problem, and a permanent address

Out of the box the server opens a free Cloudflare "quick tunnel". It needs no
account, but **its address changes every time the server restarts**. When that
happens everyone needs the new link, call links you sent stop working, browsers
forget their sign-in, and devices lose their record of each other's encryption
keys. Fine for trying things out; for regular use give the server a fixed
address in **Settings → Address**:

- **Permanent address:** create a tunnel in Cloudflare's dashboard for a domain
  you own, point it at `http://localhost:3000`, and paste its token.
- **My own setup:** anything else that forwards HTTPS to this computer's port
  3000 (Tailscale Funnel, ngrok with a reserved domain, a reverse proxy).

## The room

Every server has one room. Anyone who opens the host's link sees **Join the
room** at the top of the page; they type the room password, press the button,
and are in a call with everyone else who did, each person in their own block of
a grid. Nobody needs an account or a name: guests are called "Guest 123" until
they type a name in the box at the top of the room. People with accounts can
join the same room from their contacts screen.

- The link from the server app carries the invite code, which is what lets a
  guest in. Someone who types only the address is asked for the code.
- **The room password is not in the link.** See below.
- Mute, camera on/off and **leave** work as in a call. Closing the tab leaves.
- Someone in the room is "on another call" to anyone ringing them directly.
- The room is listed for the administrator: who is in it now, and in the call
  log who was in it and for how long.

### The room password

A link gets forwarded, screenshotted and left in group chats. So that the link
alone is not enough to walk into the room, the room has a password that is
**not** part of the link or the QR code: you tell people separately.

- The server app makes one on its first start and shows it in its window, under
  **Room password**, with **Copy** and **Make a new password**. To choose your
  own (4 or more characters), or to have none, use Settings. From source, set
  `ROOM_PASSWORD`. If you are upgrading from an earlier version, the room gets a
  password the first time the new server app starts.
- Everyone needs it: guests, and people with accounts. Each device is asked
  once and then remembered, until the password changes. Capitals, spaces and
  dashes do not matter, so it can be read out over the phone.
- **Changing it puts everyone out of the room** at once; they get back in by
  typing the new one. That is how you remove someone who should not be there.
- Without the password a visitor gets nothing from the room: no guest identity,
  no list of who is in it.
- Wrong guesses are limited to ten per network every ten minutes (and 300
  overall), and the server app's window shows how many there have been.
- The administrator gets in without it, and sees in the administrator panel
  whether the room has one.

It keeps strangers out of the room. It is not part of the call's encryption:
see [Encryption](#encryption).

### How many people

**Eight at once**, by default. A ninth is told the room is full.

The limit comes from how the room works. There is no media server: every
device sends its own picture and sound directly to every other device, which
is what keeps your computer (and Cloudflare) out of the calls. The cost is that
each device does more work as the room fills. Parlor shrinks the picture each
person sends as more people join, so the upload each person needs stays around
1 to 1.5 Mbit/s whatever the size. What grows is the processing each device
does:

| In the room | What to expect |
| --- | --- |
| 2 to 4 | Comfortable on phones and laptops. |
| 5 to 6 | Fine on laptops and recent phones; older phones get warm and may stutter. |
| 7 to 8 | Laptops and good connections. Pictures are small. Phones struggle with video; they do better with their camera off. |

`ROOM_MAX` (when running from source) changes the limit. Going past eight with
video is not something this design does well; a meeting of dozens needs a
media server that receives everyone's stream once and redistributes it, which
is a different kind of system from one that runs on a laptop behind a tunnel.

Separately from the room: the server itself is not the bottleneck for ordinary
calls. Any number of pairs can be on calls at once, because their audio and
video never pass through it. The free Cloudflare link limits how many people
can be connected to the server at the same moment (about 200, by Cloudflare's
published limit for these links); a permanent address does not have that limit.

## Call links

On your contacts screen, **Create my call link**, then copy or share it.
Whoever opens it sees "Call *your name*", types their own name, and rings you
on all your devices. You see who is calling and that they are a guest; accept or
decline as usual.

- A guest can ring you and nothing else: they cannot see your contacts, whether
  you are online, or call anyone else, and they disappear after the visit.
- Someone who already has an account and opens your link sends you a contact
  request instead. You still decide.
- **Replace link** makes a new one and kills the old; **Turn off** removes it.
  Anyone holding the link can ring you, so treat it like a phone number.

## Getting in

The server app shows three things to hand out: a link, a QR code of that link,
and a short invite code such as `k7m2-x9pq`.

- **On a phone, scan the QR code.** It opens the link without any typing. On an
  iPhone, Parlor runs in Safari; use Share → Add to Home Screen to keep it like
  an app.
- **Quick join:** the link opens on a screen that asks only for your name. No
  account, no password. You stay signed in on that device, with a username
  made from your name. To use the same identity on another device, set a
  password later under **Account and security**.
- **Create account:** a username and password of your choosing, usable on any
  device.
- **Typing instead of following the link:** at the server's address, choose
  **Quick join** or **Create account** and enter the invite code. Capitals,
  spaces and the dash do not matter.

Someone who only learns the server's address, for instance from a call link,
cannot get in without the code. **Make a new code** in the server app's
Settings stops an old link or code working for new people; clearing it lets
anyone who finds the address sign up.

Under **Account and security** on the contacts screen, each person can change
their password (which signs out their other devices) or sign out everywhere.

## The administrator

There is one administrator account, with the username **Admin**. It does not
exist until you give it a password on the computer that runs the server: in the
server app under **Settings → Administrator password**, or with the
`ADMIN_PASSWORD` environment variable when running from source. The password is
never part of the program or this repository; the server keeps only a hash.

Signed in as Admin, the contacts screen gains an **Administration** section:

- **Accounts:** everyone registered, when they joined, when they were last
  seen, whether they are online, how many contacts they have.
- **Call log:** who called whom, voice or video, when, how it ended and how
  long it lasted, for the last 2,000 calls.
- **Actions:** add anyone to the administrator's own contacts without a
  request, set a new password for someone, sign someone out everywhere, or
  remove an account.

The administrator cannot see or hear calls, and neither can the server; that is
what the encryption below is for. Everyone can read in their own **Account and
security** section that the administrator sees accounts and the call log.

## Encryption

**What is always true.** Audio and video are encrypted on one device and
decrypted on the other (WebRTC's DTLS-SRTP, which cannot be switched off).
Nobody who merely carries the call, including the server, Cloudflare, a TURN
relay and the networks in between, can see or hear it.

**The room** is encrypted the same way between every pair of devices in it, but
its guests are anonymous, so there is nothing to verify them against. Treat it
like any meeting where you recognise people by seeing and hearing them.

**What takes one step from you.** Encryption does not by itself prove who is on
the other end: the two devices learn each other's keys through the server, so
whoever controls that path could put themselves in the middle. Parlor handles
that the way Signal and WhatsApp do:

- Every device has its own signing key that never leaves it. Each side signs
  its call setup; a setup that was altered on the way does not verify and the
  call is **blocked**.
- During a call, tap the encryption badge to see a 40-digit code. Read it out
  to each other. If it matches, press **The codes match**: that device is now
  *verified*, and the badge says so on every later call.
- Until you do that, the badge says **Encrypted · not verified**. The call is
  encrypted, but you are trusting that nobody swapped the keys the first time.
- If a contact you have called before turns up with a different key, Parlor
  stops **before connecting** and asks. That is what a new phone looks like,
  and also what an attempt to listen in looks like.
- After connecting, Parlor also asks the browser which certificate the other
  end really used, and hangs up if it is not the one that was signed. (Browsers
  that do not report this are covered by the signature check alone.)

Limits you should know about:

- Guests from call links are never "verified": there is no earlier call to
  compare with. Compare the code if it matters.
- With the free link, the address changes on every restart, and browsers keep
  keys per address. Every call after a restart is a "first call" again. Use a
  permanent address if you rely on verification.
- The app itself is delivered by the server. Like any web-based app, whoever
  controls the server or its HTTPS connection could deliver an altered app. To
  keep third parties out of that path entirely, use "My own setup" with HTTPS
  ending on your own computer (Tailscale Funnel works this way).

## What leaves your devices, and to whom

Nothing in Parlor reports to its author or to any analytics service. These are
all the outside parties involved:

| Who | What they receive | Avoidable? |
| --- | --- | --- |
| **The host's server** | Accounts (passwords only as scrypt hashes), contact lists, call setup messages including network addresses, and a log of calls (who, when, how long) that the administrator can read. Not call audio or video. | No: that is the server's job. Run it yourself. |
| **Cloudflare**, with either tunnel option | Everything sent to the server passes through Cloudflare, which decrypts and re-encrypts it: sign-ins, contact lists, call setup. Not call audio or video. | Yes: "My own setup" with HTTPS ending on your computer. |
| **Google and Cloudflare STUN servers** | The public network address of each device, at the start of each call. Nothing else. | Yes: untick the helper-servers box in Settings (or `ICE_SERVERS='[]'`). Most calls between different networks will then need a TURN relay. |
| **The person you are talking to** | Your network address, once the call is accepted. This is how a direct call works. | Yes: `ICE_RELAY_ONLY=1` with a TURN relay sends everything through the relay instead. |
| **A TURN relay**, if you set one up | Both network addresses and the encrypted call. | It is optional. |
| **Browser push services** (Google, Mozilla, Apple, Microsoft) | When a browser user turns on notifications: an encrypted message per call, and its timing. They cannot read the caller's name. The desktop and Android apps do not use these. | Yes: do not turn on notifications. |
| **Your operating system** | Caller names in notifications. Windows and macOS check unsigned installers against their own services. | Not from inside Parlor. |

The desktop apps turn off the one background request Chromium would otherwise
make (downloading spelling dictionaries from Google). The Android app opts out
of the system web view's usage statistics and Safe Browsing lookups. The
desktop app asks before a server may use the camera and microphone, and never
grants them while its window is hidden.

Data on disk: the server keeps `db.json` (accounts, contacts, call-link tokens,
hashed sessions, the call log) readable only by your user account. The server app keeps the
tunnel token in the system keychain where there is one.

## When calls won't connect: add a TURN relay

Devices try to connect directly. That works on most home and mobile networks,
but some (many corporate networks, some mobile carriers) block it, and the call
sits on "Connecting…" and then gives up. A TURN relay fixes this by forwarding
the still-encrypted media. Use a hosted TURN service (several have free tiers)
or run your own [coturn](https://github.com/coturn/coturn). With coturn, prefer
`TURN_URLS` and `TURN_SECRET` (below), which give each person credentials that
expire. A fixed username and password in `ICE_SERVERS` also works, but is
handed to everyone who signs in and to every call-link guest:

```bash
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:3478","username":"USER","credential":"PASSWORD"}]' npm run tunnel
```

## Running from source instead of the installer

Needs [Node.js](https://nodejs.org) 18 or newer.

```bash
cd parlor
npm install
npm run tunnel
```

`npm run tunnel` starts the server and opens a public link with
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/),
which must be installed. `npm start` runs without a tunnel at
`http://localhost:3000`, which only works on that computer.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on. |
| `HOST` | `127.0.0.1` | Address to listen on. The default accepts connections only from this machine, which is what a tunnel needs. |
| `INVITE_CODE` | none | If set, creating an account requires this code (share `https://your-address/#invite=CODE`). Call links still work without it. The server app sets one by itself. |
| `ICE_SERVERS` | public STUN | JSON array of STUN/TURN servers, as above. `[]` contacts none. |
| `TURN_URLS`, `TURN_SECRET` | none | A coturn server using `use-auth-secret`. Each person gets relay credentials that expire, instead of one shared password that every guest would also receive. Example: `TURN_URLS=turn:turn.example.com:3478`. |
| `ICE_RELAY_ONLY` | off | `1` sends all call media through the TURN relay, so the two people never learn each other's network address. |
| `TUNNEL_TOKEN` | none | A Cloudflare tunnel token; `npm run tunnel` then serves that tunnel's fixed address. |
| `PUBLIC_URL` | none | The address people reach the server on, used to build call links when you browse from the host itself. |
| `ROOM_PASSWORD` | none | The password everyone types to get into the room (4 to 100 characters). It is not in the link. Empty means the room is open to anyone who can get in the door. See [The room password](#the-room-password). The server app sets one by itself. |
| `ADMIN_PASSWORD` | none | Creates the **Admin** account (or changes its password) at start. See [The administrator](#the-administrator). |
| `ROOM_MAX` | `8` | How many people the room holds. See [How many people](#how-many-people). |
| `DATA_DIR` | `./data` | Where accounts and contacts are stored. Back this folder up; delete it to start over. |
| `VAPID_SUBJECT` | `mailto:parlor@example.com` | Contact address sent to browser push services. Set it to a real `mailto:` address if notifications don't arrive. |

## What is where

- `server.js` — the whole server: accounts, contacts, call links, presence and
  call signaling over a WebSocket, web push for ringing closed browser tabs.
  Data lives in `data/db.json`.
- `public/` — the app itself: plain HTML, CSS and JavaScript, no build step.
- `desktop/` — the Windows and Mac apps (Electron). `client-main.js` is the
  calling app, `server-main.js` the server app.
- `android/` — the Android app (a WebView with camera, microphone and
  background ringing).
- `ios/` — the iPhone and iPad app (a web view with camera and microphone).
  The Xcode project is generated from `ios/project.yml`.
- `shell/` — the "enter your server link" page the apps share.

## Tests

```bash
npm test
```

runs the server tests. `node test/mobile.js` checks every way of getting in on
a phone-sized screen (`ENGINE=webkit` runs it in the engine Safari uses).
`npm run test:e2e` drives real browsers through sign-up,
contacts, live calls, the encryption checks (an altered call that must be
blocked, a contact appearing under a new key, verifying by code), a guest
joining by link, and two people calling each other at once; it needs
Playwright (`npm install --no-save playwright && npx playwright install chromium`).

The installer workflow goes further on each platform: it installs the Windows
and Mac apps and checks that the server app serves and gets a working public
link and that the calling app loads from it, and it runs the Android app on an
emulator through a real call with a desktop browser. The iPhone app is built
and run in Apple's iPhone simulator, which has no camera: it is checked for
starting, loading Parlor from a server, remembering it, and finding its way
back after the server was away, but not through a call.

## Limits

- One-to-one calls only.
- There is no password reset. If someone forgets theirs, they need a new
  account.
- Built for a circle of friends, family or a small team on one computer, not
  for thousands of users.
