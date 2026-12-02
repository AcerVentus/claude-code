# Parlor

Self-hosted video calling. Run one small server on a laptop, share its link, and
call the people in your contacts from any phone, tablet or computer with a
browser — no app store, nothing for them to install.

- Accounts with usernames; you can only call (and be called by) people who have
  accepted your contact request.
- Video and voice calls, mute, camera on/off, switch between front and back
  cameras, ringing on every device you're signed in on.
- Installable to the home screen, with notifications so a device rings even
  when Parlor is closed.
- Calls go directly between the two devices and are encrypted by the browser
  (WebRTC). The server only introduces them; it never sees audio or video.

## Run it

Needs [Node.js](https://nodejs.org) 18 or newer.

```bash
cd parlor
npm install
npm run tunnel
```

`npm run tunnel` starts the server and opens a public HTTPS link using
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
(free, no account; install it first — `brew install cloudflared` on macOS,
`winget install Cloudflare.cloudflared` on Windows). The link is printed in the
terminal. Send it to the people you want to call.

Then, for each person:

1. Open the link and create an account.
2. Add each other by username and accept the request.
3. Tap the camera or phone button next to a contact to call.
4. Optional but recommended: tap **Turn on** in the notifications card, and add
   Parlor to the home screen (on iPhone: Share → Add to Home Screen, then open
   it from there — iOS only allows notifications for home-screen apps).

The laptop has to stay on, awake and online for people to place calls. A call
that is already connected keeps going if the server goes away.

`npm start` runs the server without a tunnel at `http://localhost:3000`, which
only works on the laptop itself (browsers refuse camera access on plain-HTTP
addresses other than localhost).

## A permanent address

The free cloudflared link changes every time you restart, and installed apps
and notification settings are tied to the address. For regular use, give the
server a fixed HTTPS address with any of these and run `npm start`:

- a Cloudflare named tunnel on a domain you own,
- Tailscale Funnel,
- ngrok with a reserved domain,
- or any reverse proxy that terminates HTTPS and forwards WebSockets to port 3000.

## When calls won't connect: add a TURN relay

Devices try to connect directly. That works on most home and mobile networks,
but some (many corporate networks, some mobile carriers) block it, and the call
sits on "Connecting…" and then gives up. A TURN relay fixes this by forwarding
the encrypted media. Use a hosted TURN service (several have free tiers) or run
your own [coturn](https://github.com/coturn/coturn), then start Parlor with its
details:

```bash
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:3478","username":"USER","credential":"PASSWORD"}]' npm run tunnel
```

## Settings

All optional, set as environment variables.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on. |
| `HOST` | `127.0.0.1` | Address to listen on. The default accepts connections only from this machine, which is what a tunnel needs. |
| `INVITE_CODE` | none | If set, creating an account requires this code. Without it, anyone who has the link can sign up (they still can't call you unless you accept their request). |
| `ICE_SERVERS` | public STUN | JSON array of STUN/TURN servers, as above. |
| `DATA_DIR` | `./data` | Where accounts and contacts are stored. Back this folder up; delete it to start over. |
| `VAPID_SUBJECT` | `mailto:parlor@example.com` | Contact address sent to browser push services. Set it to a real `mailto:` address if notifications don't arrive. |

## How it works

- `server.js` — a single Node process: HTTP API for accounts and contacts, a
  WebSocket for presence and call signaling, and web push for ringing closed
  apps. Data lives in `data/db.json`. Passwords are hashed with scrypt; session
  tokens are stored hashed.
- `public/` — the app: plain HTML, CSS and JavaScript, no build step.

## Tests

```bash
npm test
```

runs the server tests. `npm run test:e2e` drives two real browsers through
sign-up, contact requests and live calls using a fake camera; it needs
Playwright (`npm install --no-save playwright && npx playwright install chromium`).

## Limits

- One-to-one calls only.
- There is no password reset. If someone forgets theirs, they need a new
  account (or you delete `data/` and everyone starts again).
- Built for a circle of friends or family on one laptop, not for thousands of
  users.
