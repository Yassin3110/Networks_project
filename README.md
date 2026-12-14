# Real-Time Client-Server Messaging System

CSEN 503 Computer Networks project, Winter 2026.

A laptop runs a Node.js server, and phones on the same Wi-Fi or hotspot open a web
page from it to chat in real time. No app install is needed. The server supports
two application-layer protocols that carry the same messages:

- **Protocol A – WebSocket:** one persistent connection per phone; the server
  pushes messages instantly. Messages can be encoded as JSON or as a compact
  "pipe" text format.
- **Protocol B – HTTP long polling:** the phone sends `POST /send`, and asks
  `GET /poll` for new messages. The server holds the request open until a
  message arrives or 25 seconds pass.

## Team

| Member | ID | Part |
|---|---|---|
| Yassin Ashraf | 64-4196 | Server core, WebSocket and long-polling transports, accounts and history on the server, live stats, load test and performance evaluation |
| Ali Medhat | 64-1957 | Database layer: accounts with hashed passwords, message storage, groups, and the adapter the server uses |
| Yassin Elkharat | 64-6902 | Message protocols (JSON and pipe formats) and their tests, client network layer (`net.js`) |
| Amr Mohamed | 64-12277 | Mobile web UI and dashboard; on the server: several devices per user, delivery receipts, phone list in `/stats` |

## Features

- Real-time one-to-one chat between all connected phones
- **Registration and persistent storage:** accounts with hashed passwords, and every
  message is stored in SQLite, so nothing is lost when the server restarts; a user who
  logs in on a second phone can load the full history of each chat
- **Group chat:** create a group and send to all its members, including members
  who are offline at the time
- **No message loss:** every message is stored before delivery and stays pending
  until the recipient's phone confirms it
- **No duplicates:** a resent message (same id) is detected and delivered only once
- **Offline catch-up:** a phone that was offline (for example, in airplane mode)
  gets every missed message automatically when it reconnects
- **Live server dashboard:** online users, open WebSocket connections, held poll
  requests, total messages, messages per second, and every connected phone
- **Several devices per user**, delivery receipts (✓✓ when the recipient's phone
  confirms), and who is online on the network
- Dead connections are detected by a ping every 5 seconds; one phone dropping
  never affects the others

## Requirements

- Node.js 22 or newer
- A laptop and phones on the same Wi-Fi network or phone hotspot

## How to run

1. Install dependencies (once):

       npm install

2. Optional: create four test accounts (`alice`, `bob`, `carol`, `dave`, password `password123`):

       node db/seed.js

3. Start the server:

       npm start

   It prints the addresses to open, for example:

       Server running. Open one of these from a phone on the same Wi-Fi:
         http://localhost:3000   (this laptop only)
         http://192.168.1.8:3000

4. On each phone, open the `http://<laptop-ip>:3000` address, register, and log in.
5. Open the live dashboard on the laptop: `http://localhost:3000/dashboard`

The database is the file `identifier.sqlite` in the project folder (created on first
run). Delete it to start from an empty database.

**If a phone cannot connect:**
- Allow Node.js through Windows Firewall on private networks.
- Make sure the hotspot does not block devices from reaching each other
  (client isolation).
- Set each phone's screen timeout to about 10 minutes, so it does not lock and
  drop its connection.

## Phone UI

- **Open it:** on a phone on the same Wi-Fi, open `http://<laptop-ip>:3000/` and log in or
  create an account. "Add to Home Screen" gives it the lamma icon and opens it without browser bars.
  Message format (JSON or Pipe) and connection (WebSocket or Long polling) can be picked on
  Log in and changed any time under Me.
- **Test accounts:** after `node db/seed.js`, log in as `alice`, `bob`, `carol` or `dave` with
  password `password123`.
- **Demo mode:** `http://<laptop-ip>:3000/?demo=1` shows the app with the design's example data,
  without connecting or saving anything. Add `&screen=chat`, `trip`, `group`, `newgroup` or a
  state such as `offline` to open one screen.
- **Server dashboard:** `http://localhost:3000/dashboard.html`. It shows the live numbers, a
  messages-per-second chart and the connected phones; `?demo=1` shows the full board.
  (`/dashboard` is the plain stats page.)

Details: [`docs/mobile-ui.md`](docs/mobile-ui.md).

## Project structure

| Folder | What it contains |
|---|---|
| `server/` | The server. `server.js` (entry point, static files, routes), `core.js` (accounts, validation, routing, acks, groups, history), `transport-ws.js` (WebSocket), `transport-poll.js` (HTTP long polling), `stats.js` + `dashboard.html` (live metrics) |
| `client/` | The phone web app. `net.js` is the client network layer (send, resend until acked, reconnect, ignore duplicates) |
| `protocols/` | The two message formats, `json.js` and `pipe.js`, shared by the server and the browser |
| `db/` | SQLite database layer: accounts with hashed passwords, messages, groups. `server-storage.js` is the part the server uses |
| `tests/` | Unit tests for the message formats and the database |
| `tools/` | `loadtest.js` performance test and its `results/` (`run2-report/` holds the measurements used in the report) |
| `docs/` | The report (`report.pdf`), protocol specification (`protocol.md`), accounts and history messages (`accounts-and-history.md`), network setup and UI notes |
| `design/` | The approved UI mockups (light and dark screens) and design tokens the phone app follows |

## Message format

Every message has these fields:

| Field | Meaning |
|---|---|
| `type` | `register`, `hello` (log in), `send`, `deliver`, `ack`, `error`, `create-group`, `history` |
| `id` | unique id made by the sender |
| `from` | sender's username (`server` for acks and errors) |
| `to` / `group` | the recipient user, or the group name (exactly one of them) |
| `timestamp` | time the message was created (ms) |
| `text` | the message text; for acks and errors, the status or reason; for register and hello, the password |

The full rules are in [`docs/protocol.md`](docs/protocol.md) and
[`docs/accounts-and-history.md`](docs/accounts-and-history.md).

## Tests

    node tests/protocols.test.js
    node --test

The first checks that both formats carry special characters correctly (Arabic text,
quotes, braces, `|`, `\`, literal `\n` and `\t`, multiple lines). The second runs every
`tests/*.test.js` on a temporary database: the database layer (including "nothing is
lost when the server restarts") and the server itself over real WebSocket and long
polling connections (several devices per user, the phone list, history of all chats,
delivery receipts, a resent create-group).

## Performance test

With the server running, in a second terminal:

    node tools/loadtest.js --mode ws --clients 10 --messages 50
    node tools/loadtest.js --mode poll --clients 10 --messages 50

The options:

- `--mode ws|poll`: which protocol to test
- `--clients N`: number of simulated clients
- `--messages M`: messages per client
- `--size 32`: characters per message
- `--interval 50`: ms between messages; 0 means as fast as possible
- `--host <ip>:3000`: test across the network from another device

Each simulated client registers an account and logs in first. The test prints
average, minimum, maximum and 95th-percentile delivery time. It writes every
measurement to `tools/results/`, and adds one line per run to
`tools/results/summary.csv`.

## Report

The project report (3 pages: design by network layer, the two protocols, the two additional
features, performance evaluation) is [`docs/report.pdf`](docs/report.pdf). The measurements
behind it are in [`tools/results/run2-report/`](tools/results/run2-report/).
