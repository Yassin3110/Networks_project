# Mobile UI (lamma)

The phone client is a plain HTML/CSS/JavaScript page served by the laptop
(`http://<laptop-ip>:3000/`). There is no framework and no build step. It matches the
approved design in `design/` (light and dark), and the rules for changing it are in
`client/CLAUDE.md` and the `lamma-ui` skill.

## Pages

| Address | What it is |
|---|---|
| `/` | The phone app. |
| `/?demo=1` | The app with the design's example data, no server needed. `&screen=` opens one screen: `login`, `chats`, `chat`, `trip`, `group`, `newgroup`, or one of the states `offline`, `reconnecting`, `caughtup`, `unreachable`, `waiting`, `notsent`, `twice`, `switched`, `empty`, `loading`, `taken`, `banner`. |
| `/dashboard.html` | The server dashboard: the five live numbers of `GET /stats`, every second. `?demo=1` shows the whole board with example figures. |
| `/dashboard` | The server's own plain stats page (`server/dashboard.html`, not part of the UI). |

## Files

| File | Job |
|---|---|
| `client/index.html` | Markup for every phone screen and sheet: Log in, Chats, one chat or group, New chat / New group, Me, Message trip, the state banners. |
| `client/dashboard.html` | Markup for the server dashboard. |
| `client/css/tokens.css` | Colours, radii, fonts and materials for both themes. An exact copy of `design/tokens.app.css`: change that file, then copy it. |
| `client/css/app.css`, `client/css/dashboard.css` | Layout of the phone screens and of the dashboard, using only the tokens. |
| `client/fonts/` | Instrument Sans and Unbounded, served by the laptop (no internet needed). |
| `client/js/theme.js` | Light or dark theme, remembered on the phone. Loads first, so the page never flashes the wrong theme. |
| `client/js/config.js` | `FEATURES`: switches for the parts that wait on the server (see below). |
| `client/js/demo.js` | Demo mode (`?demo=1`): the design's data, with "now" frozen at 21:43:30. Does nothing without `?demo=1`. |
| `client/js/util.js` | Small helpers: 24-hour times, day labels, initials, avatar colours, name lists. |
| `client/js/store.js` | `ChatStore`: chats per contact or group (`"group:" + name`), saved in `localStorage` per user, merged with the server's history by message id. |
| `client/js/app.js` | Screens, rendering and taps. Talks only to `Net` and `ChatStore`; never builds wire messages itself. |
| `client/js/dashboard.js` | Draws the dashboard from `GET /stats` (live) or from `demo.js` (demo). |
| `client/net.js` | The network layer (see below). |
| `protocols/json.js`, `protocols/pipe.js` | The two wire formats, shared with the server. |
| `client/test.html` | Old debug page showing raw acks. |

## Layers

- **UI (`app.js`)** calls `Net.connect / send / createGroup / history / setProtocol / setTransport / reconnect`
  and `ChatStore`. It turns the server's error texts into plain words.
- **Store (`store.js`)** knows nothing about the network or the screen.
- **Net (`net.js`)** knows nothing about the screen. It has two transports:
  - **WebSocket** (protocol A), in JSON or Pipe (`?format=`).
  - **Long polling** (protocol B), JSON only: log in with `POST /send`, keep the token from the
    hello ack, then `GET /poll?user=&after=&token=` in a loop and `POST /send?token=` for messages.
    On a `401` it logs in again with the password in memory; if that fails, the app goes to Log in.

## Features

- **Accounts.** Log in or Create account with a username and a password
  (`docs/accounts-and-history.md`). The username is checked before sending: letters, digits,
  `_ - .`, at most 20, no commas, no spaces at either end, `server` is reserved. The password needs
  6 characters to create an account. A wrong password stops reconnecting and shows
  "Wrong username or password."; a taken name shows "\"name\" is already taken."
- **The password** stays in memory and in `sessionStorage` (forgotten when the tab closes), never
  in `localStorage`. A reload logs in again by itself; reopening the app fills in the username and
  asks for the password.
- **Connection and format.** On Log in and in Me: Message format (JSON or Pipe) and Connection
  (WebSocket or Long polling). Pipe is off while Long polling is on, with one line saying why.
  Switching resends any message still waiting for an ack.
- **Chats.** A list sorted by the latest message, with search, All / People / Groups chips, the
  preview (ticks for one-to-one, "You:" in groups, "Not sent" in red), the time and an unread badge.
- **History.** Opening a chat asks the server for its past messages (`type: "history"`); they are
  merged by id, so a second phone or a cleared browser sees the whole chat. The server has no
  "list my chats" message yet, so on a new phone a chat appears once it is opened or written in.
- **Groups.** New group creates the group on the server (`create-group`). Group messages go to the
  group's chat with the sender's name above each bubble. "<name> created the group with ..." is
  shown as a centred note ("ali created the group and added you, ..."), and the member list is read
  from it. Without presence, people are added by username.
- **Message status.** ◷ sending (no server ack yet, resent every 5 s), ✓ stored on the server,
  ✓✓ delivered to their phone, "Not sent. Tap to retry" with the server's reason in words. Tap one
  of your messages for its trip: when it was sent and acked, and the real encoded frame in JSON and Pipe.
- **Real-world states.** Offline (the phone has no network), Reconnecting (try N, next try in X s),
  Caught up (messages that waited on the server), Server unreachable at Log in, Waiting for the
  recipient, Not sent, Sent twice shown once, Format switched, No chats yet, Loading, and a banner
  for a message in another chat.
- **Themes.** Light and dark, from the phone's setting until the moon/sun switch is used.
- **Keyboard and screen readers.** Every control is a real `<button>`, `<a href>` or labelled input.
  Segmented options carry `aria-checked` or `aria-pressed`, chips `aria-selected`. Sheets are modal
  dialogs: focus moves in when one opens, Tab stays inside, Escape closes it and focus goes back.
  Everything tappable gives `.press` feedback; segmented thumbs animate their colours.
- Text is always shown as text (no HTML injection). Text between backticks is shown as code.
  Arabic flows right-to-left. Times are 24-hour on every phone.

## No loss, no duplicates (client side)

- `net.js` keeps every send in an outbox until the server answers, and resends it with the same id.
  The outbox waits for the hello ack, so nothing is refused for being sent before logging in.
- `net.js` acks every `deliver` (WebSocket) or confirms it with `after=` (long polling), and skips
  ids it has already seen.
- `store.js` refuses an id it already has, which also covers a reload and the history answer.

## Feature flags (`client/js/config.js`)

| Flag | Now | Waits for |
|---|---|---|
| `groups` | on | |
| `accounts` | on | |
| `presence` | off | Presence messages from the server: who is online ("On this network", "3 people are here", online dots). |
| `tripDetails` | `basic` | The server's own times (stored, pushed, confirmed) for the full trip timeline. |
| `serverStats` | off | The rest of the dashboard: uptime, heartbeats, chart, JSON vs Pipe, phones, delivery times, waiting messages, event log. The fields are listed at the top of `client/js/dashboard.js`. |

`?demo=1` turns every flag on, with example data, so the screens can be compared with the design.
