# Networks_project (lamma)

CSEN503 team project: a real-time messaging system on one Wi-Fi network. A Node server
runs on a laptop and phones connect to it from the browser.

## Layout

| Path | What it is |
|---|---|
| `server/` | `server.js` (HTTP, static files, port 3000); `transport-ws.js` (WebSocket, `?format=json\|pipe`); `transport-poll.js` (HTTP long polling); `core.js` (routing, acks, pending replay, duplicate ids). |
| `protocols/json.js`, `protocols/pipe.js` | The two wire formats, shared by server and browser. Spec in `docs/protocol.md`. |
| `client/` | The phone app, plain HTML/CSS/JS, no build step. `net.js` is the network layer (connect, send with resend until acked, dedupe, reconnect with backoff). |
| `db/` | SQLite layer (accounts, messages, groups); not wired into the server yet. |
| `design/` | Approved UI mockups (light and dark) and tokens. See `design/README.md`. |
| `docs/ui-build-plan.md` | The plan for rebuilding the phone UI to match `design/`. |

## Run

- `npm install`
- `node server/server.js`, then open the printed LAN address on phones on the same Wi-Fi.
- `node tests/protocols.test.js`

## Rules

- UI work: always use the `lamma-ui` skill (`.claude/skills/lamma-ui/SKILL.md`; its source copy is `design/lamma-ui-skill/SKILL.md`, keep the two the same).
- Do not change `server/`, `protocols/` or `client/net.js` unless the task says so. Other
  team members own them.
- Comments explain each function in plain words, with a Java comparison where it helps
  (the team writes Java).
- Claude Code commits and pushes after the user approves each phase: small logical
  commits with short plain messages, pushed to `origin amr/mobile-ui`. Never commit
  anything under `server/`, `protocols/` or `db/` unless the phase says so, and never
  commit `.claude/settings.local.json`, `node_modules/` or screenshots.
- Never add Co-Authored-By, "Generated with Claude Code" or session links to commit
  messages or PRs. After each commit, check `git log -1 --format=%B` for them.
