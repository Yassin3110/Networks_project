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
   and bold. Glass makes the background vary, so measure pixels, not CSS.
3. **Grep.**
   - `gradient` in `client/`: none.
   - Hex outside `tokens.css`: none.
   - `·` in `client/`: none.
4. **No console errors.** The theme switch flips every screen and persists across a reload.
5. **Live flow.** Two browsers, one on JSON and one on Pipe, exchange messages. Then close
   one, send twice from the other, reopen it: two messages arrive, with no duplicates.

## Tweaking

Change tokens first, components second, single screens last. If a tweak adds a pattern
(a new component or colour meaning), add it to this file so later changes follow it.
