# Mobile UI

The phone client is a plain HTML/CSS/JavaScript web page served by the laptop
(`http://<laptop-ip>:3000/`). There is no framework and no build step.

## Files
| File | Job |
|------|-----|
| `client/index.html` | Markup for the 3 screens: login, chat list, chat |
| `client/css/app.css` | Phone-first layout (navy/gold theme) |
| `client/js/store.js` | Chat logs per contact, saved in the phone's `localStorage` |
| `client/js/app.js` | Screens, rendering, buttons; talks to `Net` and `ChatStore` |
| `client/net.js` | Network layer (connect, send, acks, resend, reconnect) |
| `protocols/json.js`, `protocols/pipe.js` | The two wire formats, shared with the server |
| `client/test.html` | Debug page showing raw acks; also tests HTTP long polling |

## Layers
- **UI (`app.js`)** only calls `Net.connect / send / onMessage / onStatus / setProtocol`
  and `ChatStore`. It never builds wire messages itself.
- **Store (`store.js`)** knows nothing about the network or the screen.
- **Net (`net.js`)** knows nothing about the screen.

## Features
- Log in with a username (letters, digits, `_ - .`, max 20; `server` is reserved).
- Pick the wire format, **JSON** or **Pipe**, at login. Switch it later in Settings.
  Switching reconnects with `?format=` and resends any unacked messages.
- A chat list sorted by latest message, with a preview, the time and an unread badge.
- One chat log per contact. Start a new chat with the **+** button.
- Connection status in the header: Online (with the format), Connecting, or Offline.
- Status of each sent message:
  - ◷ **sending**: no server ack yet. `net.js` resends every 5 s.
  - ✓ **sent**: the server stored it, and the recipient is offline (`queued`).
  - ✓✓ **delivered**: the server pushed it to the recipient (`delivered`).
  - ! **failed**: the server rejected it, or the page closed before it was acked. Tap to resend.
- Chats survive a reload. Login is remembered, so a reload reconnects and the server
  replays missed messages without a manual refresh.
- The phone's Back button goes from a chat to the list.
- Text is shown as text (no HTML injection). Newlines are kept, and Arabic text flows right-to-left.

## No loss / no duplicates (client side)
- `net.js` keeps every send in an outbox until the server acks it, and resends it with the same id.
- `net.js` acks every `deliver`, and skips ids it has already seen.
- `store.js` also refuses an id it has already stored. This covers a reload,
  when `net.js` forgets the ids it has seen.

## Not yet supported (needs server work)
- Group chats: `Net.send` and `core.js` only route `to`.
- Registration with a password, and server-side history: the DB layer exists on `main`
  but the server does not use it yet.
