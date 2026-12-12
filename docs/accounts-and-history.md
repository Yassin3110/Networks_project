# Accounts, login and history

These messages are added on top of [`protocol.md`](protocol.md). They use the same
7 fields, so they work in both the JSON and the pipe format. The password always
goes in `text`.

## Message types

| type | direction | filled fields | meaning |
|---|---|---|---|
| register | phone -> server | id, from=username, text=password | create an account (does not log in) |
| hello | phone -> server | id, from=username, text=password | log in |
| history | phone -> server | id, from, to **or** group | "send me the past messages of this chat" |
| history | phone -> server | id, from (no to, no group) | "send me the newest 200 messages of all my chats" (each item has `to` or `group`) |
| history | server -> phone | id, from=server, to, text=JSON list | the answer: `text` is a JSON array of messages, oldest first |

Answers to `register`: `ack` with text `registered`, or `error` (e.g. `username already taken`,
`password must be at least 6 characters`).
Answers to `hello`: `ack` with text `hello <username>` followed by every message the
user missed while offline, or `error` with text `invalid username or password`.

Rules:
- A username may not contain commas or start or end with a space.
- On WebSocket, `register` and `hello` are the only messages accepted before logging in.
- Messages can only be sent to users who have an account.

### Examples (pipe format)

    register|r1|yassin|||1765000000000|mypassword
    hello|h1|yassin|||1765000000000|mypassword
    history|q1|yassin|ali||1765000000000|
    history|q2|yassin||team4|1765000000000|

## Who is online: `GET /stats`

Besides its five numbers (`onlineUsers`, `wsClients`, `heldPolls`, `totalMessages`,
`messagesPerSecond`), `GET /stats` lists every logged-in connection:
`phones: [{ user, transport: "ws"|"poll", format: "json"|"pipe", address, since }]`.
The phone app reads it every 5 seconds for "On this network", and the dashboard every second.
A phone on long polling stays in the list for up to 30 seconds after its last poll.

## HTTP long polling: the login token

HTTP requests are separate, so the server gives each logged-in phone a token:

1. `POST /send` with `{ "type": "hello", "id": "h1", "from": "yassin", "text": "mypassword" }`.
2. The ack has an extra field: `{ "type": "ack", "text": "hello yassin", "token": "3b24..." }`.
3. Every later request adds `token=<token>` to the URL:
   - `GET /poll?user=yassin&after=<lastId>&token=<token>`
   - `POST /send?token=<token>`

Without a valid token for that username the server answers `401`
`Log in first: send a hello with your password`.
`register` needs no token. Tokens are forgotten when the server restarts, so the
phone must log in again after a `401`.

## Test accounts

`node db/seed.js` creates `alice`, `bob`, `carol` and `dave`, all with password `password123`.
