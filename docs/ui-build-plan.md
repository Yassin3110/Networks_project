# lamma UI build plan (for Claude Code)

Goal: rebuild the phone client in `client/` so it matches the approved lamma mockups
(light and dark, Liquid Glass style), keeps working with the existing server and
`client/net.js`, and stays easy to tweak later.

Everything the design needs is in `design/`. Read `design/README.md` first.

---

## 0. Kickoff prompt (paste into Claude Code)

> First copy `design/lamma-ui-skill/SKILL.md` to `.claude/skills/lamma-ui/SKILL.md`
> so the project skill loads. Then read `CLAUDE.md`, `design/README.md` and this file
> (`docs/ui-build-plan.md`). Use the `lamma-ui` skill for every UI change.
> Work phase by phase. After each phase, run the checks listed for it, show me the
> screenshots next to the matching file in `design/screens/`, and stop for my OK
> before the next phase. Do not change `server/`, `protocols/` or `client/net.js`
> unless a phase says so. Claude Code commits and pushes after the user approves each
> phase; never add Co-Authored-By, "Generated with Claude Code" or session links.

---

## 1. Ground rules

- **Plain HTML, CSS and JavaScript.** No framework and no build step, the same as now.
  The server serves `client/` as static files.
- **The design is the spec.** `design/screens/{light,dark}/*.png` are the targets at
  390 × 844. `design/boards/*.dc.html` hold the exact markup and copy for each screen.
- **Tokens only.** Every colour, radius and font comes from `client/css/tokens.css`
  (copied from `design/tokens.app.css`). No hex values in any other CSS or JS file.
- **Keep the copy word for word.** The wording in the boards was reviewed line by line.
  Do not reword it.
- **Rules that must keep holding:**
  - no gradients anywhere;
  - no "·" (middle dot) in visible text;
  - no spaced-out capital labels;
  - no "→" inside button labels;
  - text contrast ≥ 4.5:1, or ≥ 3:1 for text that is 24 px and up, or 18.66 px and bold;
  - numbers never split across lines.
- **Glass only on the controls layer:** top bars, composer, tab bar, sheets, the theme
  switch and floating buttons. Content (bubbles, lists, cards) is solid with a 1 px outline.
- **Radii by role** (tokens `--r-*`):
  - sheets 28 (top corners only);
  - cards and panels 20;
  - grouped lists 20 on the group and 0 on the rows;
  - bubbles 18 with 6 on the tail corner;
  - inputs 12;
  - buttons 14;
  - 999 only for chips, badges, status pills and segmented tracks.
- **Comments:** keep the team style. Explain each function in plain words, with a Java
  comparison where it helps.

---

## 2. Install the skills

In Claude Code, inside this repo:

```
/plugin marketplace add anthropics/skills
/plugin install example-skills@anthropic-agent-skills
```

| Skill | Use it for | Notes |
|---|---|---|
| `lamma-ui` (project skill: `design/lamma-ui-skill/SKILL.md`, copied to `.claude/skills/lamma-ui/` by the kickoff prompt) | Every UI change and every later tweak | The design system and the checks. It wins over every other style advice. |
| `webapp-testing` (from `example-skills`) | Screenshots at 390 × 844 in both themes, clicking through flows, reading console errors | Playwright. Use its `scripts/with_server.py` to start `node server/server.js` during tests. |
| `frontend-design` (from `example-skills`) | Only when you ask for a *new* screen or a restyle | It pushes for fresh aesthetics. For copying the mockups, follow `lamma-ui` instead. |
| `skill-creator` (from `example-skills`) | Updating the `lamma-ui` skill when the design changes | Keeps the skill in sync with tweaks. |

Not needed: `liquid-glass-design` (SwiftUI and UIKit only, not web) and `theme-factory`
(it would replace the palette).

---

## 3. Phases

### Phase 0: baseline

1. Commit the current staged client work on `amr/mobile-ui`, so the rebuild has a
   clean starting point.
2. Run `node tests/protocols.test.js` and the two-phone flow by hand (`node server/server.js`,
   two browsers on `/`). Everything must work before the rebuild starts.

### Phase 1: foundations

Files: `client/fonts/*`, `client/css/tokens.css`, `client/css/app.css`,
`client/js/theme.js`, `client/index.html` (head only).

1. Copy `design/fonts/*.woff2` to `client/fonts/`. Phones on the LAN may have no
   internet, so do not load Google Fonts.
2. Copy `design/tokens.app.css` to `client/css/tokens.css` unchanged, and link it before
   `app.css`.
3. Build `theme.js`:
   - On load, read `localStorage['lamma:theme']`. If it is empty, use
     `prefers-color-scheme`.
   - Set `document.documentElement.dataset.theme` and update `<meta name="theme-color">`.
   - Expose `Theme.get()`, `Theme.set(t)` and `Theme.toggle()`.
   - Run it in `<head>` before the CSS paints, so there is no flash of the wrong theme.
4. Rewrite `app.css` on the tokens and component classes:
   - Classes from the boards: `.glass`, `.tinted`, `.thumb`, `.off`, `.chip-off`, `.press`,
     `.card`, `.mine`, `.theirs`, `.sheet`.
   - Plus layout classes per screen. Map the boards' inline styles to named classes; keep
     the values.
   - Add `-webkit-backdrop-filter` beside every `backdrop-filter` (iOS Safari).
   - Screen height: `100dvh` with `100vh` as the fallback.

Check:
- grep finds no `gradient` and no hex outside `tokens.css`;
- toggling the theme switches every token;
- no console errors.

### Phase 2: screens (match the PNGs)

`client/index.html` keeps one page with screens toggled by `hidden`. Build them in this order.

| # | Screen (design file) | Existing code to reuse | Notes |
|---|---|---|---|
| 1 | Log in (`Main`) | login form in `app.js` | Hero, IP pill (`location.host`), theme switch, Log in / Create account tabs, one-row JSON/Pipe picker, button text "Log in" or "Join the lamma". The password field and Create account are UI only until the server has accounts (see section 4). |
| 2 | Chats (`Chats`) | `renderList()` | Header with theme switch and + New chat, status pill (opens network details later), search, "On this network" row, All/People/Groups chips, Recent list, glass tab bar (Chats, People, Me). |
| 3 | Chat (`Chat`) | `renderMessages()`, `makeBubble()` | Floating glass header and composer. Ticks: ◷ sending, ✓ stored, ✓✓ delivered, red failed. One-time tooltip "Tap a message to see its trip" with Got it (`localStorage['lamma:tipSeen']`). |
| 4 | Message trip sheet (`MessageInfo`) | new | Opens when you tap one of your messages. Shows the step timeline, "81 ms end to end. 139 bytes as JSON." and the JSON/Pipe tabs with the real encoded frame. Wrap only after commas (JSON) or pipes (Pipe): `<wbr>` plus `white-space: nowrap` segments. |
| 5 | Group chat (`Group`) | `renderMessages()` | Sender names in avatar colours; "Delivered to 2 of 3" pill. Behind a flag until the server routes groups. |
| 6 | New chat sheet (`NewGroup`) | new-chat sheet in `app.js` | "Message someone" works now. "New group" is behind the same flag. Button "Create group of N" (N counts you). |

Check, using `webapp-testing`:
- screenshot each screen at 390 × 844, light and dark, in demo mode (section 5);
- compare side by side with `design/screens/`;
- list every visible difference and fix it, or explain why it stays.

### Phase 3: real states

Build the 12 states on `design/boards/States.dc.html` from live events, not mock data.

| State | Source |
|---|---|
| Offline / Reconnecting / Caught up | `Net.onStatus`. Reconnecting needs the try number and the delay, so add `onStatus(status, {attempt, retryInMs})` in `net.js`. This is a small, allowed change to net.js. |
| Server unreachable | First connect fails at login. |
| Waiting for the recipient / Not sent | Ack `queued` and `error`. |
| Sent twice, shown once | Ack `duplicate`, shown in the trip sheet. |
| Format switched | `Net.setProtocol`, plus the count of messages still waiting. |
| No chats yet / Loading | Empty store, and the time between login and the first hello ack. |
| Username taken | Server error on register (needs accounts). |
| Message in another chat | A `deliver` for a chat that is not open: show a glass banner at the top. |

### Phase 4: server dashboard

`client/dashboard.html` served by the same server; this needs server work (section 4).
Build the page from `design/boards/Dashboard.dc.html` on demo data first:
- the figure strip;
- the stacked chart with ticks at 0 / 32 / 64;
- the JSON vs Pipe bars on a 40px 1fr 56px grid;
- the phones table and the event log.

### Phase 5: polish and handover

- `.press` feedback on everything tappable; segmented thumbs animate their colours.
- Keyboard and screen reader: real buttons, labels, `aria-pressed` and `aria-checked`.
- Update `docs/mobile-ui.md` with the new structure.

---

## 4. Waiting on the server (do not fake in the real UI)

| UI feature | Needs | Status |
|---|---|---|
| Password, Create account, history across devices | Server uses the DB layer (`db/`). | Done: `accounts` on, history on chat open. |
| Groups (group chat, New group) | `core.js` routes `group`; `Net.send` takes a group target. | Done: `groups` on. |
| "On this network" row and "3 people are here" | Presence messages from the server (who is online). | Done: `presence` on, read from `GET /stats` `phones`. |
| Trip timeline per step (+32, +6, +43 ms) | Server adds `storedAt` to its ack and relays the recipient's ack time to the sender. Until then, show only what the phone measures (sent, then server ack). | Partly: receipts give "Pushed" and "phone confirmed" at this phone's times; the server's own times wait (`tripDetails` is `basic`). |
| Dashboard figures | A metrics endpoint, such as `GET /stats` or a WebSocket feed. | Partly: the five numbers, a per-second chart and the phone list are live; the rest waits behind `serverStats`. |

Behind a flag in `client/js/config.js` (`FEATURES`), so each turns on as the server catches up.
See `docs/mobile-ui.md` for the current list.

---

## 5. Demo mode (for matching the design and for tweaks)

`client/js/demo.js` with the exact data from the mockups (timeline below), loaded with
`?demo=1`. It feeds the same render functions the live data uses, so a screenshot in demo
mode must match `design/screens/` exactly. Use this whenever you tweak the look.

The timeline: "now" is 21:43:30 Cairo time.

| User | IP | Format | Since |
|---|---|---|---|
| yassin | .31 | Pipe | 20:24 |
| ali | .27 | JSON | 20:26 |
| nour | .44 | JSON | 20:27 |
| amr (me) | .23 | JSON | 20:31 |
| omar | .40 | JSON | 21:38 |
| sara | | | offline |

- Chat with yassin: 21:36, 21:37 ×2, 21:42 ×2, and 21:43:07.120 "On it. Testing offline replay now".
  - Message id `amr-1765309387120-14`; the JSON is 139 bytes and the Pipe line is 85.
- Team 4 (CSEN503): 21:28 ali, 21:29 yassin, 21:30 amr, 21:30 ali.
- sara: one message at 19:12 that only reached the server.
- `design/boards/*.dc.html` hold every string and number; copy them from there.

---

## 6. Making tweaks later

- Colour, glass or radius change: edit `client/css/tokens.css` only, then re-run the checks.
- Copy change: edit the HTML or the string in `app.js`. Keep the rules in section 1.
- New screen: ask for it in Claude Design first, export it, then add it here as a new row in Phase 2.
- After any tweak, run the `lamma-ui` checks:
  - screenshots in both themes;
  - contrast;
  - no gradients, middle dots or split numbers;
  - the two-phone flow still works.
