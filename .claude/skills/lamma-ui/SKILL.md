---
name: lamma-ui
description: The lamma phone client's design system (Liquid Glass, light and dark themes, tokens, components, copy rules) and the checks to run after any UI change. Use for every change to client/ HTML, CSS or UI JavaScript, and for any design tweak.
---

# lamma UI

lamma is the CSEN503 team chat app: phones on one Wi-Fi talk to a Node server on a laptop.
This skill keeps the phone client identical to the approved design while it is built and
tweaked. When it conflicts with general style advice (including the frontend-design skill),
this skill wins.

## Where the truth lives

- `design/screens/{light,dark}/NN-*.png`: target screenshots at 390 × 844.
- `design/boards/*.dc.html`: exact markup, copy and numbers per screen. The `{{holes}}` and
  `<sc-if>`/`<sc-for>` tags are design-tool templating; the behaviour they describe is in the
  `renderVals()` script at the bottom of each file.
- `design/tokens.app.css` = `client/css/tokens.css`: every colour, radius and font.
- `docs/ui-build-plan.md`: phases, screen-to-code map, server dependencies, demo data.
- `client/js/demo.js`: the boards' demo evening. `/?demo=1&screen=login|chats|chat|trip|group|newgroup`
  opens a screen filled exactly like `design/screens/`. Demo mode never connects or saves.

## Design system

**Theme.** `data-theme="light" | "dark"` on `<html>`, set by `client/js/theme.js`
(localStorage `lamma:theme`, default from `prefers-color-scheme`). Both themes use the same
token names; never branch on the theme in CSS except in `tokens.css`.

**Colour meanings.** Keep each colour to its own meaning.

| Token | Meaning |
|---|---|
| `--accent` (#1A6FE0) | You, your messages, the main action, unread counts. White text on it. |
| `--json` / `--pipe` | The two wire formats. Only for format indicators: picker dots, chart, comparison bars, chips, code-box edge. |
| `--green*` | Online and healthy. |
| `--red*` | Failed or error. |
| `--yellow` (#FFD45C) | Needs attention: the selected-message ring, waiting messages, "Got it". Text on it is `--on-yellow`. |
| `--avatar-*` | Pastel avatars with `--on-avatar` initials. |

**Materials.**

| Class | Material |
|---|---|
| `.glass` | Translucent `--glass-bg` + blur(24px) saturate(180%) + 1 px `--glass-line` + top highlight. Only on top bars, composer, tab bar, theme switch, close buttons, toasts and banners. Group sibling controls in one glass container; never glass inside glass. |
| `.sheet` | Bottom sheets (radius 28 on top), over a `--scrim` that dims the screen behind. |
| `.tinted` | The prominent action (Send, Log in, New chat, Create group). |
| `.card` | Solid content surface with a 1 px `--line` outline. Lists, panels, timeline. |
| `.mine` / `.theirs` | Message bubbles. Radius 18, 6 on the tail corner. |
| `.thumb` / `.off` / `.chip-off` | Segmented controls and chips. The selected option is a raised pill. |
| `.press` | Tap feedback (scale 0.96 on active). Only on things you can tap. |

**Radii.**
- `--r-sheet` 28;
- `--r-card` 20 (grouped lists 20 outside and 0 on the rows);
- `--r-bubble` 18 with `--r-tail` 6;
- `--r-input` 12;
- `--r-btn` 14;
- `--r-pill` 999, only for chips, badges, status pills and segmented tracks.

**Type.**
- Instrument Sans for all body text and controls.
- Unbounded (800) only for screen titles and the "lamma" wordmark.
- Fonts are self-hosted in `client/fonts/`; never load them from the internet.

**Feature flags.** `client/js/config.js` holds `FEATURES` (`groups`, `accounts`, `presence`,
`tripDetails`, `serverStats`, `demo`) for things the server cannot do yet. Now on: `groups`,
`accounts`, `presence`; `tripDetails` is `basic`; `serverStats` is off. Mark such markup with
`data-feature="<flag>"`; `applyFeatures()` hides it while the flag is off. Never show a
feature with made-up data in the real app. Controls the design shows but that do nothing yet
get `data-feature="demo"` (visible only in demo mode): no dead buttons in the real app.

**Patterns from Phase 2.**
- Hide or show with `el.toggleAttribute('hidden', bool)`, not `el.hidden`: SVG icons have no
  `.hidden` property, so `svg.hidden = true` silently does nothing.
- Times: always `Util.time()` (21:43) and `Util.timeExact()` (21:43:07.120), 24-hour on every
  phone. "Now" is `Clock.now()`, frozen in demo mode. Never `toLocaleTimeString`.
- Ticks: ✓ and ✓✓ are inline SVG (`makeTick` in `app.js`), sized in em so they follow the
  text (✓✓ about 15.5 x 5.5 px next to 11 px text). ◷ (sending) stays a glyph. In the chat
  list, a failed last message shows "Not sent" in `--red-text` instead of a tick.
- Chat list preview: one-to-one chats show ticks and no "You:"; groups start every preview
  with the sender, "You:" for mine.
- Bubbles use `box-sizing: content-box` (as on the boards): `max-width: 78%` is the text width
  and the padding comes on top. Buttons stay border-box.
- Message spacing: a chat with one person adds 6 px after a pause of 2 minutes or more, and
  before the ringed (selected) message; a group adds 4 px when the talk switches between my
  side and theirs.
- Avatars: the four demo names have their own `--avatar-*` token; anyone else hashes onto one
  of them (`Util.avatarColor`). A group takes its creator's colour.
- Message text goes in with `textContent` / `createTextNode` only (`fillText` in `app.js`).
  Text between backticks becomes a `.code-inline` span, still as text. `innerHTML` is only
  for fixed SVG strings written in the code, never for anything a user typed.
- Code font: `ui-monospace, Menlo, Consolas, monospace`.
- The trip sheet frame is the real encoded frame (`JsonProtocol` / `PipeProtocol`), split
  into no-wrap `.seg` pieces with `<wbr>` between, so lines break only after a comma or a
  pipe; the piece holding the message text is `inline-block` and wraps inside only when it
  is longer than a whole line.
- Touch targets: controls drawn smaller than 44 px (pickers, chips, "Got it", close, small
  theme switch) get an invisible `::after` hit area of at least 44 px; options side by side
  in a track only grow up and down.
- Hover: `.press:hover` darkens (`brightness(.95)`) and only on devices that hover
  (`@media (hover:hover)`), so white on `--accent` stays above 4.5:1.

**Patterns from Phase 3 (real-world states, `design/boards/States.dc.html`).**
- Every state comes from a real event: `Net.onStatus(status, {attempt, retryInMs})`, the
  ack texts (`queued`, `duplicate`), `error`, the hello ack and the replay after it. Never
  fake a state in the real app; if the server can't produce it yet, it is demo only
  (`/?demo=1&screen=<state>`, data in `demo.js` `states`).
- A try is a socket that never opened; a dropped connection is not a try. Offline = the
  phone has no network (`navigator.onLine`); Reconnecting = it has, the server doesn't
  answer. A drop shorter than 1.5 s shows nothing.
- Connection banners (`.state-banner` offline / reconnecting / caught-up) sit under the
  chat header; on Chats the status pill says the same in short. Text that ticks every
  second goes in an `aria-live="off"` child so screen readers don't read each tick.
- The top banner (`#top-banner`: a message in another chat, format switched) uses
  `--sheet-bg` instead of the plain glass background: plain glass let busy content
  drop "Reply" below 4.5:1. A message banner never shows over a sheet and closes
  when one opens.
- Notes under a bubble (`.bubble-note`) say things in plain words: the server's error
  texts are rewritten (`reasonInWords`), and live notes use "their", never a pronoun.
- `.inner` (surface-2 panel inside a card) and `.btn-small` (38 px, hit area 44 px)
  are shared; empty and loading states use `.empty-card` and `.skeleton`.
- Test connection states with a TCP proxy you can stop (not by stopping the server), and
  lost acks or broken sends with Playwright `route_web_socket`.

**Patterns from Groups and Phase 4 (server dashboard, `design/boards/Dashboard.dc.html`).**
- A group chat is stored under `"group:" + name` (`ChatStore.groupKey`); usernames cannot
  contain ":", so a group never mixes with a person. Show a key with `ChatStore.titleOf(key)`,
  never the raw key. A deliver with `group` goes to the group's chat (`ChatStore.keyOf`).
- The server's "<name> created the group with ..." message is a centred `.system-note`
  (in the first day label, as on the board), never a bubble, worded as the board:
  "ali created the group and added you, yassin and sara". The member list is read from it.
- Without presence, "New group" offers the people you already chat with plus
  "Add by username"; with presence (demo), everyone on the network.
- The dashboard (`client/dashboard.html`, `/dashboard` stays the server's own page) shows
  in live mode only what `GET /stats` sends, one number per figure; everything else on the
  board waits behind `FEATURES.serverStats` and shows only in `?demo=1`.
- Cards on the dashboard are `box-sizing: content-box`, like bubbles: the flex size is the
  content width and the padding comes on top, as on the board.

**Patterns from the final pass (Phase 5, presence, receipts).**
- Presence comes from `GET /stats` `phones` (`readPhones` in `app.js`): read every 5 s while
  the page is visible, one entry per user (earliest login), never including me. Every place
  that shows who is online asks `onlinePeople()` / `isOnline()`; compare people by name, never
  by object. "Add by username" stays in live mode so offline people can join a group.
- Acks and receipts have the same shape. The first ack for an id is the server's ("delivered"
  = pushed now, "queued", "duplicate"); a later "delivered" is the recipient's receipt, and
  "delivered N of M" is a group receipt. Store them as separate fields (`pushed`, `ackedAt`,
  `confirmedAt`, `deliveredTo`/`memberCount`) and draw ticks, notes and the trip from them.
  A group bubble stays ✓, shows the "Delivered to N of M" pill while N < M, then ✓✓.
- "ms to the server" times a plain `GET /stats` (`cache: "no-store"`), never the hello.
- History of all chats (`Net.history(null, null)`) is asked for after the replay window,
  so missed messages still count as unread. Items are filed by `group`, else by
  `to` for mine and `from` for theirs.
- Text fields are at least 16 px (iPhones zoom in on smaller ones). The composer has no
  `enterkeyhint`: on touch, Enter adds a line and the Send button sends.
- Label + control rows that must line up (Message format, Connection) share one two-column
  grid (`.format-grid`, rows `display: contents`). Pin every child's `grid-column`: with
  `display: contents` rows, auto-placement would flow a short row into the row above. A picker
  with a hint shares one flex box (`.format-pick`, `space-between`); the hint wraps under the
  picker through a container query on `.format-box`, not a viewport media query.
- Tables on phone width (the live phone list): below 520 px each row becomes a two-line grid,
  the header stays for screen readers only, and explicit ARIA table roles keep the semantics.
- Segmented options and chips carry `.press` too. Switch them with `classList` (`setThumb`),
  never `className =`, or `.press` is lost. `.press.thumb` / `.press.off` / `.press.chip-off`
  list both transitions (colour fade and press), and reduce motion turns both off.
- Icons: `client/favicon.ico`, `client/icons/` (180, 192, 512 px from the logo on `--accent`),
  `client/manifest.json`. The manifest's colours are the one place hex values sit outside
  `tokens.css` (JSON cannot read CSS variables); keep them equal to `--bg` light.
- Dashboard below 720 px: the side menu is one top row (logo, Live, theme switch); other
  links, the address card and the theme word are hidden. The live view draws only what `/stats`
  sends: the five numbers, a per-second chart of the page's own readings (bars in `--accent`,
  never the format colours) and the phone list. One quiet line links to the demo.

**Hard rules.**
- No gradients of any kind.
- No hex colours outside `tokens.css`.
- No "·" in visible text; use words, commas or separate elements.
- No spaced-out capital labels; sentence case.
- No "→" in button labels.
- Copy is word for word from the boards.
- Numbers and values never wrap (`white-space: nowrap`).
- Touch targets are at least 44 px.
- Real `<button>`, `<a href>` and `<label>` elements; icon-only buttons get `aria-label`.

## Checks after every UI change

Use the webapp-testing skill (Playwright):

1. Start `node server/server.js`. Open `/?demo=1` at 390 × 844 in light and in dark.
   Screenshot each screen and compare it with `design/screens/`. Report the differences.
2. **Contrast.** For every text node, compare its colour with the rendered pixels behind it:
   hide the text and screenshot. It needs ≥ 4.5:1, or ≥ 3:1 at 24 px and up, or 18.66 px
   and bold. Glass makes the background vary, so measure pixels, not CSS. Clip each text box
   to its overflow-hidden parents and skip text covered by a scrim. Measure at rest (mouse
   away), then again with each tappable element hovered.
3. **Grep.**
   - `gradient` in `client/`: none.
   - Hex outside `tokens.css` (and `manifest.json`, which cannot read CSS variables): none.
   - `·` in `client/`: none.
4. **No console errors.** The theme switch flips every screen and persists across a reload.
5. **Live flow.** Two browsers, one on JSON and one on Pipe, exchange messages. Then close
   one, send twice from the other, reopen it: two messages arrive, with no duplicates.
6. **Pixel diff.** Each demo screen against its PNG (Playwright `timezone_id='Africa/Cairo'`),
   with a heat map; explain every region that differs.
7. **Live mode with flags off.** Hidden features stay hidden; the status pill shows the
   measured round trip; switching format, a failed message (tap to resend), logout and a
   reload inside a chat all work.
8. **Touch targets.** Every visible control smaller than 44 px is still hit at its 44 px edges
   (`elementFromPoint`).
9. **Text is never HTML.** Send `<img src=x onerror=alert(1)>` and `` `<b>x</b>` ``: they show
   as plain text in the bubble, the list preview and the trip sheet, with no dialog.

## Tweaking

Change tokens first, components second, single screens last. If a tweak adds a pattern
(a new component or colour meaning), add it to this file so later changes follow it.
