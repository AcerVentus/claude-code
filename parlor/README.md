# Parlor

Self-hosted video calling. One person runs a small server on their computer;
everyone else calls each other from a phone, tablet or computer.

- **Contacts.** People sign up with a username, send each other a request, and
  can call once it is accepted.
- **Call links.** Create your personal link and send it to anyone. They click
  it, type their name, and call you from their browser: no account, no install.
- **Video and voice calls** with mute, camera on/off and front/back camera
  switching. Every device you are signed in on rings.
- **End-to-end encrypted.** Audio and video go directly between the two
  devices, and each call checks that nobody altered its setup on the way.
  See [Encryption](#encryption).
- **Apps for every platform**, or no app at all: everything also works in a
  normal browser.

## Installers

Each push builds these on GitHub's Windows, macOS and Linux machines
(`.github/workflows/parlor-installers.yml`). Download them from the repository's
**Actions** tab: open the latest "Parlor installers" run and scroll to
**Artifacts**.

| File | For | What it is |
| --- | --- | --- |
| `Parlor-Server-Setup.exe` | the host, Windows | The server, with everything it needs inside. |
| `Parlor-Server.pkg` | the host, macOS | The same for Mac (Apple silicon and Intel). |
| `Parlor-Setup.exe` | callers, Windows | The calling app. |
| `Parlor.pkg` | callers, macOS | The calling app for Mac (Apple silicon and Intel). |
| `Parlor.apk` | callers, Android 8+ | The calling app. |

iPhones and iPads use the browser: open the host's link in Safari, then
Share → Add to Home Screen.

### The host

1. Install and open **Parlor Server**. After a few seconds it shows a link.
2. Send that link to the people you want to call. That is all the setup there is.

The window also has **Open** (use Parlor yourself on that computer) and
**Settings** (invite code, a permanent address, keep the computer awake, start at
sign-in). Closing the window leaves the server running; quit from the tray icon
(Windows) or the app menu (Mac). People can only place calls while that computer
is on and online.

### Everyone else

Open the host's link in a browser, or install the app and paste the link into
it once. Create an account, add each other by username, and call.

The apps stay running when you close their window so calls keep ringing:
on Windows from the tray, on Mac from the Dock, on Android in the background
(while Parlor is still among your recent apps).

### These installers are not signed

They are built without paid Apple or Microsoft developer certificates, so each
system warns once before installing:

- **Windows:** "Windows protected your PC" → **More info** → **Run anyway**.
- **macOS:** right-click the `.pkg` → **Open**, or after a blocked attempt go to
  System Settings → Privacy & Security → **Open Anyway**.
- **Android:** allow your browser or file manager to "install unknown apps"
  when asked.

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

## Call links

On your contacts screen, **Create my call link**, then copy or share it.
Whoever opens it sees "Call *your name*", types their own name, and rings you
on all your devices. You see who is calling and that they are a guest; accept or
decline as usual.

- A guest can ring you and nothing else: they cannot see your contacts or call
  anyone else, and they disappear after the visit.
- Someone who already has an account and opens your link is added to your
  contacts straight away instead.
- **Replace link** makes a new one and kills the old; **Turn off** removes it.
  Anyone holding the link can ring you, so treat it like a phone number.

## Encryption

**Calls are end-to-end encrypted.** Audio and video are encrypted on one device
and can only be decrypted on the other (WebRTC's DTLS-SRTP, which cannot be
switched off). They normally travel directly between the two devices; if a TURN
relay is needed it only ever carries the encrypted stream.

Encryption alone does not prove who is on the other end, because the two devices
learn each other's encryption fingerprints through the server. So Parlor adds:

- Every device creates its own signing key that never leaves it (the browser
  will not even let the page read it out).
- Each side signs its fingerprints for that one call; the other side checks the
  signature before connecting. If the call setup was altered on the way, the
  call is **blocked**, not connected.
- Each device remembers the keys it has seen for each contact and tells you
  whether this is the same device as on earlier calls.
- During a call, tap **End-to-end encrypted** to see a 40-digit code. Read it
  out to each other: if it matches on both screens, nobody is in the middle.
  This is the check that covers a first call or a new device.

What this does not cover, so you can judge it for yourself:

- **Everything except call audio and video goes to the host's server:** sign-in,
  contact lists, who calls whom and when. It is encrypted in transit (HTTPS),
  but the host's computer sees it, and so does whoever terminates the HTTPS
  connection. With the Cloudflare options above, that is Cloudflare.
- **The app itself is delivered by the server.** Like any web-based app,
  whoever controls the server or that HTTPS connection could in principle
  deliver an altered app. To keep third parties out of that path entirely, use
  "My own setup" with HTTPS ending on your own computer (Tailscale Funnel works
  this way, as does your own domain with a certificate and port forwarding).
- Passwords are stored only as scrypt hashes; session tokens only as hashes.

## When calls won't connect: add a TURN relay

Devices try to connect directly. That works on most home and mobile networks,
but some (many corporate networks, some mobile carriers) block it, and the call
sits on "Connecting…" and then gives up. A TURN relay fixes this by forwarding
the still-encrypted media. Use a hosted TURN service (several have free tiers)
or run your own [coturn](https://github.com/coturn/coturn), then start the
server with its details in the `ICE_SERVERS` environment variable:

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
| `INVITE_CODE` | none | If set, creating an account requires this code. Call links still work without it. |
| `ICE_SERVERS` | public STUN | JSON array of STUN/TURN servers, as above. |
| `TUNNEL_TOKEN` | none | A Cloudflare tunnel token; `npm run tunnel` then serves that tunnel's fixed address. |
| `PUBLIC_URL` | none | The address people reach the server on, used to build call links when you browse from the host itself. |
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
- `shell/` — the "enter your server link" page the apps share.

## Tests

```bash
npm test
```

runs the server tests. `npm run test:e2e` drives real browsers through sign-up,
contacts, live calls, the encryption checks (including an attempted
interception that must be blocked) and a guest joining by link; it needs
Playwright (`npm install --no-save playwright && npx playwright install chromium`).

The installer workflow goes further on each platform: it installs the Windows
and Mac apps and checks that the server app serves and gets a working public
link and that the calling app loads from it, and it runs the Android app on an
emulator through a real call with a desktop browser.

## Limits

- One-to-one calls only.
- There is no password reset. If someone forgets theirs, they need a new
  account.
- Built for a circle of friends, family or a small team on one computer, not
  for thousands of users.
