# client/ (lamma phone UI and dashboard)

Rules for UI work in `client/`. Repo-wide facts (layout, how to run, tests) are in the
root `CLAUDE.md`.

## Rules

- UI work: always use the `lamma-ui` skill (`.claude/skills/lamma-ui/SKILL.md`; its source
  copy is `design/lamma-ui-skill/SKILL.md`, keep the two the same).
- Follow the phases in `docs/ui-build-plan.md`. After each phase, run its checks, show the
  screenshots next to the matching file in `design/screens/`, and stop for the user's OK.
- Do not change `server/`, `protocols/` or `client/net.js` unless the task says so. Other
  team members own them. When a task does change them, make one commit per change, with
  `node --test` tests on a temporary database (`tests/server.test.js` shows how: a free port,
  timers `unref()`ed, `CHAT_DB_PATH` set before requiring `db/`).
- What the app knows about the network comes from real messages and `GET /stats` only:
  presence from `phones`, "ms to the server" from timing a `/stats` request, ✓✓ from the
  server's ack or the recipient's receipt. Never show a feature with made-up data outside
  `?demo=1`.
- Test several devices with separate browser contexts (one per phone), never two pages of
  one context: they would share `localStorage` and `sessionStorage`. Run one headless browser
  at a time and close it after each run.
- Comments explain each function in plain words, with a Java comparison where it helps
  (the team writes Java).
- Claude Code commits and pushes after the user approves each phase: small logical
  commits with short plain messages, pushed to `origin amr/mobile-ui`. Never commit
  anything under `server/`, `protocols/` or `db/` unless the phase says so, and never
  commit `.claude/settings.local.json`, `node_modules/` or screenshots.
- Never add Co-Authored-By, "Generated with Claude Code" or session links to commit
  messages or PRs. After each commit, check `git log -1 --format=%B` for them.
