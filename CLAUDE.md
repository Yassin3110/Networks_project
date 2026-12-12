# Networks_project (lamma)

CSEN503 team project: a real-time messaging system on one Wi-Fi network. A Node server
runs on a laptop and phones connect to it from the browser.

## Layout

| Path | What it is |
|---|---|
| `server/` | `server.js` (HTTP, static files, `GET /stats` with the phone list, `GET /dashboard`, port 3000); `transport-ws.js` (WebSocket, `?format=json\|pipe`, heartbeat every 5 s); `transport-poll.js` (HTTP long polling, state per login token); `core.js` (several devices per user, routing to users and groups, create-group, acks, delivery receipts, replay, history, duplicate ids); `stats.js` (message counts). |
| `protocols/json.js`, `protocols/pipe.js` | The two wire formats, shared by server and browser. Spec in `docs/protocol.md`. |
| `client/` | The phone app and the server dashboard (`dashboard.html`), plain HTML/CSS/JS, no build step. `net.js` is the network layer. UI rules: `client/CLAUDE.md`. |
| `db/` | SQLite layer (accounts, messages, groups). `server-storage.js` adapts it to the storage functions `core.js` calls. |
| `tools/` | `loadtest.js` (WebSocket vs long polling) and its results. |
| `design/` | Approved UI mockups (light and dark) and tokens. See `design/README.md`. |
| `docs/` | `protocol.md` (wire formats), `ui-build-plan.md` (the phone UI rebuild). |

## Run

- `npm install` (needs `better-sqlite3` for `db/`; the server itself runs without it today)
- `node server/server.js`, then open the printed LAN address on phones on the same Wi-Fi.
  - `/` the phone app, `/?demo=1` the app with the design's example data,
    `/dashboard.html` the server dashboard, `/dashboard` the plain stats page.

## Tests

- `node tests/protocols.test.js` (wire formats)
- `node --test tests/server-storage.test.js tests/server.test.js` (database storage, and the
  server's core and both transports on a temporary database; needs `better-sqlite3`)
