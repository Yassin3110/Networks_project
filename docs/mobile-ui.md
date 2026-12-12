# Mobile UI (lamma)

The phone client is a plain HTML/CSS/JavaScript page served by the laptop
(`http://<laptop-ip>:3000/`). There is no framework and no build step. It matches the
approved design in `design/` (light and dark). The rules for changing it are in
`client/CLAUDE.md` and the `lamma-ui` skill.

## Pages

| Address | What it is |
|---|---|
| `/` | The phone app. |
| `/?demo=1` | The app with the design's example data. It never connects or saves. `&screen=` opens one screen: `login`, `chats`, `chat`, `trip`, `group`, `newgroup`, or one of the states `offline`, `reconnecting`, `caughtup`, `unreachable`, `waiting`, `notsent`, `twice`, `switched`, `empty`, `loading`, `taken`, `banner`. |
| `/dashboard.html` | The server dashboard, read from `GET /stats` every second. `?demo=1` shows the whole board with example figures. |
| `/dashboard` | The server's own plain stats page (`server/dashboard.html`, not part of the UI). |

## Files

| File | Job |
|---|---|
| `client/index.html` | Markup for every phone screen and sheet: Log in, Chats, one chat or group, New chat / New group, Me, Message trip, the state banners. |
| `client/dashboard.html` | Markup for the server dashboard. |
| `client/css/tokens.css` | Colours, radii, fonts and materials for both themes. An exact copy of `design/tokens.app.css`: change that file, then copy it. |
| `client/css/app.css`, `client/css/dashboard.css` | Layout of the phone screens and of the dashboard, using only the tokens. |
| `client/fonts/` | Instrument Sans and Unbounded, served by the laptop (no internet needed). |
| `client/favicon.ico`, `client/icons/`, `client/manifest.json` | Tab icon, home-screen icons (180, 192, 512 px, drawn from the lamma logo) and the web app manifest ("Add to Home Screen" opens without browser bars). |
| `client/js/theme.js` | Light or dark theme, remembered on the phone. Loads first, so the page never flashes the wrong theme. |
| `client/js/config.js` | `FEATURES`: switches for the parts that wait on the server (see below). |
| `client/js/demo.js` | Demo mode (`?demo=1`): the design's data, with "now" frozen at 21:43:30. Does nothing without `?demo=1`. |
| `client/js/util.js` | Small helpers: 24-hour times, day labels, initials, avatar colours (FNV-1a hash of the name), name lists. |
| `client/js/store.js` | `ChatStore`: chats per contact or group (`"group:" + name`), saved in `localStorage` per user, merged with the server's history by message id. |
| `client/js/app.js` | Screens, rendering and taps. Talks only to `Net`, `ChatStore` and `GET /stats`; never builds wire messages itself. |
| `client/js/dashboard.js` | Draws the dashboard from `GET /stats` (live) or from `demo.js` (demo). |
| `client/net.js` | The network layer (see below). |
| `protocols/json.js`, `protocols/pipe.js` | The two wire formats, shared with the server. |
| `client/test.html` | Old debug page showing raw acks. |

## Layers

- **UI (`app.js`)** calls `Net.connect / send / createGroup / history / setProtocol / setTransport / reconnect`
  and `ChatStore`. It reads `GET /stats` itself for presence and for the time to the server.
  It turns the server's error texts into plain words.
- **Store (`store.js`)** knows nothing about the network or the screen.
- **Net (`net.js`)** knows nothing about the screen. It has two transports:
  - **WebSocket** (protocol A), in JSON or Pipe (`?format=`). It acks every `deliver`.
  - **Long polling** (protocol B), JSON only. It logs in with `POST /send` and keeps the token from
    the hello ack. Then it loops on `GET /poll?user=&after=&token=` and sends with `POST /send?token=`.
    `after=` confirms what arrived. On a `401` it logs in again with the password in memory; if that
    fails, the app goes to Log in.

  Both transports log in again by themselves after the server restarts.

## Features

- **Accounts.** Log in or Create account with a username and a password
  (`docs/accounts-and-history.md`). The username is checked before sending: letters, digits,
  `_ - .`, at most 20, no commas, no spaces at either end, `server` is reserved. A new account
  needs a password of 6 characters or more. A wrong password stops reconnecting and shows
  "Wrong username or password."; a taken name shows "\"name\" is already taken."
- **The password** stays in memory and in `sessionStorage` (forgotten when the tab closes), never
  in `localStorage`. A reload logs in again by itself; reopening the app fills in the username and
  asks for the password.
- **Connection and format.** On Log in and in Me: Message format (JSON or Pipe) and Connection
  (WebSocket or Long polling). Both pickers start at the same left edge. "Change it any time"
  moves to its own line when the row is too narrow. Pipe is off while Long polling is on, with one
  line saying why. Switching resends any message still waiting for an ack.
- **Several devices.** One account can be logged in on several phones at once. Each gets live
  messages. After every login the app asks for the newest 200 messages of all its chats (`history`
  with no `to` and no `group`). It merges them by id, so a fresh phone shows its chats and groups.
  A group's members are read from its "created the group" note. Opening a chat also asks for that
  chat's history.
- **Chats.** A list sorted by the latest message, with search, All / People / Groups chips, the
  preview (ticks for one-to-one, "You:" in groups, "Not sent" in red), the time and an unread badge.
- **Presence.** The app reads `GET /stats` (its `phones` list) every 5 s while the page is visible,
  leaving itself out. That feeds "On this network" with online dots, "N people are here" on Log in,
  "Online now" in the chat header, the group header's "N online" and "No chats yet" ("Say hi to …").
  It also feeds "Did you mean …?" under a message to a name nobody has. A phone on long polling
  can show as online for up to about 30 s after it leaves.
- **Groups.** New group creates the group on the server (`create-group`). It offers who is online
  and who you chat with, plus "Add by username" for anyone offline. Group messages go to the group's
  chat with the sender's name above each bubble. "<name> created the group with ..." is shown as a
  centred note ("ali created the group and added you, ...").
- **Message status.**
  - ◷ sending: no server ack yet, resent every 5 s.
  - ✓ stored on the server.
  - ✓✓ delivered: the server pushed it to their phone, or their phone's receipt came later.
  - "Not sent. Tap to retry", with the server's reason in words.

  A message stored while the recipient was offline says so under it, until the receipt turns ✓
  into ✓✓. A group message shows "Delivered to N of M" as receipts come in, and ✓✓ when N = M.
- **Message trip.** Tap one of your messages to see its trip:
  - when it was sent and when the server acked it;
  - "Pushed to <name>'s phone" if the ack said `delivered`;
  - "<name>'s phone confirmed" when the receipt came ("Delivered to N of M" in a group);
  - the real encoded frame in JSON and Pipe.
- **Time to the server.** "38 ms to the server" on the status pill times a plain `GET /stats`
  (`cache: "no-store"`) after every login and every 30 s while online. A message's own ack also
  updates it. It is never timed from the hello, whose answer waits for the password check.
- **Real-world states.** Offline (the phone has no network), Reconnecting (try N, next try in X s),
  Caught up (messages that waited on the server), Server unreachable at Log in, Waiting for the
  recipient, Not sent, Sent twice shown once, Format switched, No chats yet, Loading, and a banner
  for a message in another chat.
- **Dashboard.** Live, it shows the five numbers of `GET /stats`, a messages-per-second chart of
  the last minute (from the page's own 1-second readings) and the connected phones (user, address,
  WebSocket or Long polling, format, since). Below 720 px the side menu becomes one top row.
  One line at the bottom links to the demo for the rest.
- **Themes.** Light and dark, from the phone's setting until the moon/sun switch is used.
- **Phones.** Every text field is at least 16 px, so iPhones do not zoom in. On a touch screen,
  Enter in the message box adds a line and the Send button sends (the key is not labelled "send").
  On a laptop, Enter sends.
- **Keyboard and screen readers.** Every control is a real `<button>`, `<a href>` or labelled input.
  Segmented options carry `aria-checked` or `aria-pressed`, chips `aria-selected`. Sheets are modal
  dialogs: focus moves in when one opens, Tab stays inside, Escape closes it and focus goes back.
  Focus is always visible. Everything tappable gives `.press` feedback, and segmented thumbs fade
  their colours. Both stop under "reduce motion".
- Text is always shown as text (no HTML injection). Text between backticks is shown as code.
  Arabic flows right-to-left. Times are 24-hour on every phone.

## No loss, no duplicates (client side)

- `net.js` keeps every send in an outbox until the server answers, and resends it with the same id.
  The outbox waits for the hello ack, so nothing is refused for being sent before logging in.
- `net.js` acks every `deliver` (WebSocket) or confirms it with `after=` (long polling), and skips
  ids it has already seen.
- `store.js` refuses an id it already has, which also covers a reload and the history answers.
- The all-chats history is asked for after the replay window, so missed messages still arrive
  first as new messages (unread badge, "New since").

## Feature flags (`client/js/config.js`)

| Flag | Now | Notes |
|---|---|---|
| `groups` | on | |
| `accounts` | on | |
| `presence` | on | From `GET /stats` `phones`, every 5 s. |
| `tripDetails` | `basic` | What this phone measures and hears: sent, server ack, pushed, receipt. `full` waits for the server's own times (stored, pushed, confirmed). |
| `serverStats` | off | The rest of the dashboard: uptime, heartbeats, per-minute chart, JSON vs Pipe, sent/got per phone, delivery times, waiting messages, event log. The fields are listed at the top of `client/js/dashboard.js`. |
| `demo` | off | On only in demo mode: controls the design shows that do nothing yet. |

`?demo=1` turns every flag on, with example data, so the screens can be compared with the design.

## Demo mode

`/?demo=1` and `/dashboard.html?demo=1` draw the design's evening (`client/js/demo.js`): fixed
people, chats and figures, with the clock frozen at 21:43:30. Nothing connects to the server and
nothing is saved, so demo mode is safe to open on any phone. It is what the screenshots in
`design/screens/` are compared against.
