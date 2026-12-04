# Sotto

An open-source, self-hosted messenger with end-to-end encryption. One small
Node.js server, a web client that needs no build step, and one runtime
dependency.

*Sotto voce*: said quietly, so only the person next to you hears.

![A chat in Sotto](docs/screenshots/chat.png)

## What it does

- **One-to-one and group chats**, with replies, links, and delete for me or
  for everyone.
- **End-to-end encryption for everything you write and send.** Messages,
  photos, files, receipts, group names and member lists are encrypted on your
  device. The server stores and forwards ciphertext and cannot read it. See
  [what the server can and cannot see](docs/PROTOCOL.md#what-is-protected-and-from-whom).
- **Photos and files** up to 16 MB (configurable), encrypted before upload.
- **Sent, delivered and read ticks**, typing indicators, online and last-seen
  status, with switches for read receipts and online status.
- **Safety numbers** to verify a contact, and a blocking warning when a
  contact's security key changes. Usernames are pinned too: an account that
  turns up under a username you already know is refused.
- **Group changes are signed.** Only a group's admin can rename it or change
  who is in it, and nobody else (a removed member, the server) can forge or
  undo a change.
- **Offline-first.** History lives in your browser. Messages you write
  offline are sent when you reconnect; messages sent to you while you are away
  wait on the server (30 days by default).
- **Encrypted backups** to move your account to another browser or recover it.
- **No phone number, email or password.** You pick a username; your keys are
  your account.
- Blocking, account deletion, light and dark themes, desktop and phone
  layouts, notifications while the tab is open.

<img src="docs/screenshots/phone-dark.png" alt="A group chat on a phone, dark theme" width="300">

## What it does not do (yet)

Being straight about the gaps:

- **No voice or video calls.**
- **One device per account.** Restoring a backup in a second browser signs the
  first one out. There is no linked-devices feature.
- **No push notifications when the app is closed.** You are notified only
  while a tab is open.
- **No native mobile apps.** The web client works in mobile browsers.
- No reactions, disappearing messages, message editing, voice notes, or
  message search.
- A person who left or was removed from a group cannot be added back to that
  same group; start a new one.
- A message that could not be decrypted (rare: it happens around a backup
  restore) cannot be re-requested automatically; the sender must send it
  again.
- Groups have one admin, and members trust that admin about who is in the
  group.
- Display names are free text and can repeat. The username is what identifies
  someone; Sotto shows it in every chat header and next to any name that two
  of your contacts share, but it is still on you to look.
- **The cryptography has not been independently audited.** It follows the
  well-known X3DH and Double Ratchet designs and uses only the browser's
  built-in WebCrypto primitives, but until someone qualified has reviewed it,
  do not rely on it where a mistake could put someone in danger. Use Signal
  for that.
- Sotto does not hide *metadata* from the server operator: who talks to whom
  and when is visible to whoever runs the server.

The full list, with the reasoning, is in
[docs/PROTOCOL.md](docs/PROTOCOL.md#known-limits).

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer.

```bash
git clone <this repository> && cd sotto
```

```bash
npm install --omit=dev
```

```bash
npm start
```

Then open <http://localhost:8080>. To try a conversation on one computer, open
a second browser profile or a private window for the second person: each
browser profile holds one account.

### Putting it on the internet

Browsers only allow the cryptography Sotto needs on **HTTPS** pages
(`localhost` is the one exception), so a public server must sit behind a
TLS-terminating reverse proxy. With [Caddy](https://caddyserver.com) that is
two lines:

```
chat.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

and start Sotto with `SOTTO_TRUST_PROXY=1` so rate limits see the visitor's
address rather than the proxy's.

Before you invite anyone, go through this list:

- **Set `SOTTO_INVITE_CODE`.** Without it, anyone who finds the address can
  create accounts, and each account can store files on your disk.
- **`SOTTO_TRUST_PROXY` must match reality.** Set it when, and only when,
  every request reaches Sotto through your proxy. Sotto reads the *last*
  entry of `X-Forwarded-For`, the one your proxy appends (Caddy does this; in
  nginx use `$proxy_add_x_forwarded_for`). If it is set while the server is
  also reachable directly, visitors can fake their address; if it is not set
  behind a proxy, all visitors share one rate limit (Sotto logs a warning
  when it sees this).
- **The proxy must pass the `Host` header and WebSocket upgrades.** Sotto
  refuses a WebSocket whose page origin does not match `Host`, so a proxy
  that rewrites `Host` breaks live delivery. Caddy is fine by default; for
  nginx add `proxy_set_header Host $host;` and the usual `Upgrade` and
  `Connection` headers. Sotto pings every 30 seconds, so the proxy's idle
  timeout must be longer than that (nginx's default of 60 seconds is).
- **Let uploads through.** Allow request bodies a little larger than
  `SOTTO_MAX_ATTACHMENT_MB` (nginx: `client_max_body_size`), and exempt
  `/api/` and `/ws` from any web application firewall or caching layer: the
  traffic is ciphertext and looks like noise.
- **Add HSTS at the proxy** once HTTPS works, so browsers never fall back to
  plain HTTP.
- **Watch the disk.** Undelivered messages and uploaded files are kept for
  `SOTTO_RETENTION_DAYS`. Per-account limits bound the growth (1 GB of
  uploads per account per day by default), but nothing stops a full disk
  except you.
- **Keep the server's clock right.** Sign-in tokens, challenges and retention
  all use it.
- **One process.** Sotto keeps connection state in memory and uses a single
  SQLite file; run exactly one instance per data directory.
- **Usernames are permanent**, including those of deleted accounts.

### Configuration

All configuration is through environment variables.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to bind. Keep the default behind a reverse proxy. |
| `SOTTO_DATA_DIR` | `./data` | Where the database and encrypted files are kept |
| `SOTTO_INVITE_CODE` | *(none)* | If set, signing up requires this code |
| `SOTTO_TRUST_PROXY` | `0` | Set to `1` behind a reverse proxy to read the client address from `X-Forwarded-For` |
| `SOTTO_MAX_ATTACHMENT_MB` | `16` | Largest file that can be sent |
| `SOTTO_RETENTION_DAYS` | `30` | How long undelivered messages and uploaded files are kept |

### Backing up a server

Everything is in the data directory: `sotto.db` (accounts' public keys and
messages waiting for delivery, all ciphertext) and `blobs/` (encrypted
files). Stop the server, or use SQLite's online backup, before copying it.
Losing the data directory loses every account on the server: people keep
their history, which lives in their browsers, but have to sign up again.

The database also holds the secret that signs sign-in tokens, so treat copies
of it as sensitive: with it, someone could act as any account towards the
server (though still not read anyone's messages). Sotto creates the data
directory readable by its own user only.

Restoring an *old* copy of the database has side effects: accounts created
since then are gone (their owners see "this account no longer exists" and can
only start over), messages that were waiting are lost, and people who
restored a backup since then are signed out. Restore only when the
alternative is losing everything.

## Things users should know

- **Your account lives in your browser.** There is no password reset, because
  there is nothing on the server to reset: only your browser holds your keys.
  Make a backup (Settings → Backup) and keep it somewhere safe. Clearing the
  browser's site data without a backup loses the account for good.
- **Verify safety numbers** with people who matter, in person or over a call
  (open a chat → details). It is the only protection against a server that
  hands out the wrong keys the first time you contact someone.
- **You are trusting whoever runs the server** to serve the genuine client.
  That is true of every web-delivered encrypted app. If that is not good
  enough, run your own.

## How it works

```
 browser A                         server                         browser B
 ─────────                         ──────                         ─────────
 keys, history (IndexedDB)         public keys                    keys, history
 encrypt ──── ciphertext ────────► queue until acknowledged ────► decrypt
              encrypted files ───► files on disk ───────────────►
```

- `server/` — the server: an HTTP API, a WebSocket for delivery, SQLite via
  Node's built-in `node:sqlite`, static file serving. It never holds a key
  that can decrypt anything.
- `web/common/` — the cryptographic protocol and message formats.
- `web/js/` — the client: local database, engine (sessions, delivery, groups),
  and the interface in `web/js/ui/`. Plain ES modules; no framework, no
  bundler, strict Content-Security-Policy.
- `docs/PROTOCOL.md` — the protocol, in enough detail to check the code
  against.

## Tests

```bash
npm install
```

```bash
npm test
```

runs the protocol, server and client-engine tests. The engine tests run real
clients against a real server in-process. Among other things they scan the
server's database and file store to confirm no plaintext ever reaches them,
and play a dishonest server and dishonest group members to confirm that
swapped keys, borrowed usernames and forged group changes are refused.

```bash
npm run test:e2e
```

drives several people through the real interface in Chromium using
[Playwright](https://playwright.dev) (run `npx playwright install chromium`
first if you do not have its browser).

## Contributing

Issues and pull requests are welcome. Changes to anything under `web/common/`
or to how the engine handles sessions need tests, and an update to
`docs/PROTOCOL.md` if behaviour changes.

Please report security problems privately to the maintainers of the
repository you got Sotto from, rather than in a public issue.

## License

[MIT](LICENSE)
