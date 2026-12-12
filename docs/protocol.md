# Message protocol

Every message between a phone and the server is sent inside one WebSocket
text frame. Two formats carry the same messages:
- **Protocol A, JSON**: one JSON object per frame.
- **Protocol B, pipe**: one line of 7 fields separated by `|` per frame.

## Choosing a format
- The phone picks its format when it connects, in the URL:
  `ws://<laptop-ip>:3000/?format=json` or `?format=pipe` (default: json).
- The server decodes every message into the same object, and encodes each
  outgoing message in the format of the phone it goes to.
- So a JSON phone and a pipe phone can chat with each other.

## Fields
| Field     | Meaning |
|-----------|---------|
| type      | kind of message: hello, send, deliver, ack, error |
| id        | unique id made by the sender (e.g. `yassin-1765000000000-1`) |
| from      | sender's username (`server` for ack and error) |
| to        | recipient username, for a private chat |
| group     | group name, for a group chat. Exactly one of `to` / `group` is set |
| timestamp | ms since 1970 when the message was created |
| text      | the message body, any characters. For ack/error: the status or reason |

## Message types
| type    | direction       | filled fields | meaning |
|---------|-----------------|---------------|---------|
| hello   | phone -> server | id, from, timestamp | "I am online as <from>" |
| send    | phone -> server | id, from, to or group, timestamp, text | "please deliver this" |
| deliver | server -> phone | id, from, to or group, timestamp, text | "here is a message for you" |
| ack     | server -> phone | id, from=server, to, timestamp, text=status | "I stored message <id>" |
| ack     | phone -> server | id, from, timestamp | "I received message <id>" |
| error   | server -> phone | id, from=server, to, timestamp, text=reason | "message <id> was rejected" |

Server ack statuses: `delivered` (recipient online), `queued` (recipient
offline, stored for later), `duplicate` (this id was already received).

**Delivery receipts.** When a recipient's phone confirms a message (its `ack`
on WebSocket, or `after=` on long polling), the server sends the original
sender, on every device that is online, one more `ack` with the same id:
`text` is `delivered` for a one-to-one message, or `delivered N of M` for a
group (N members of the M others have confirmed it). A repeated confirmation
sends nothing. The phone tells a receipt from the first ack because it comes
second. A phone on long polling gets a receipt in its next poll answer, before
any new messages.

## Protocol A: JSON
{"type":"send","id":"a1","from":"yassin","to":"ali","timestamp":1765000000000,"text":"hi | there"}
- Field names are written in every message, so order does not matter.
- JSON escapes quotes, backslashes and newlines itself.

## Protocol B: pipe
Layout, the same for every type:
    type|id|from|to|group|timestamp|text
- Exactly 7 fields (6 unescaped pipes). Anything else is rejected with an error.
- Unused fields are left empty.
- `to` filled = private chat, `group` filled = group chat.

### Escaping (applied to every field)
| Character in the data | Written as |
|-----------------------|------------|
| `\` backslash         | `\\` |
| `|` pipe              | `\|` |
| newline               | `\n` |
- Encode: replace `\` first, then `|`, then newline.
  Why backslash first: otherwise the `\` added for a pipe would be escaped again.
- Decode: read character by character. After a `\`, the next character is
  taken literally (`n` means newline). An unescaped `|` ends a field.
- Why `text` is last: it is the field most likely to contain odd characters,
  so a mistake there cannot shift the other fields.

### Examples
    hello|h1|yassin|||1765000000000|
    send|a1|yassin|ali||1765000000000|hi there
    send|a2|yassin||team4|1765000000000|hi everyone
    send|a3|ali|yassin||1765000000000|hi \| there
    deliver|a3|ali|yassin||1765000000000|hi \| there
    ack|a3|server|ali||1765000000500|delivered
    ack|a3|yassin|||1765000000900|
    error|a4|server|ali||1765000000500|recipient does not exist
A user typing the two characters `\n` (not a new line) is sent as `\\n`,
and decodes back to `\n`.

## Delivery rules (no loss, no duplicates)
1. **Store first.** The server saves every `send` in the database before
   delivering it, then acks the sender (`delivered` or `queued`).
2. **Ignore repeats.** If an id was already stored, the server does not store
   or deliver it again, and acks `duplicate`.
   Why: if the Wi-Fi drops before the ack arrives, the phone resends the same
   id, and the server must not deliver it twice.
3. **Recipient confirms.** When a phone gets a `deliver`, it shows it and
   sends `ack` with that id. Only then does the server mark it done.
   Why: a message pushed to a phone that just lost Wi-Fi is not lost, because
   it stays pending until acked.
4. **Replay on hello.** After a `hello`, the server sends every pending
   message for that user, oldest first. This is how offline phones catch up.
5. **Phone ignores repeats too.** The phone remembers the ids it has shown and
   skips any it has seen. This covers a replay of a message the phone got but
   whose ack was lost.
6. **Resend until acked.** The phone resends a `send` (same id) if it gets
   no server ack within 5 seconds, or after reconnecting. This includes
   `create-group`: a resent one is answered `duplicate`, not `Group already exists`.
7. **Several devices.** A user may be logged in on several phones at once.
   Each gets every message pushed to it; a message counts as delivered as soon
   as one of them confirms it. Another device sees it through `history`.