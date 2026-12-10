# lamma design reference

Approved mockups for the phone client, made in Claude Design. Light and dark themes,
Liquid Glass style. This folder is read-only reference; the app lives in `client/`.

| Path | What it is |
|---|---|
| `lamma_messaging_app_mockups.html` | All boards in both themes, working offline. Open it in a browser; the moon/sun buttons switch themes and links jump between screens. |
| `screens/light/*.png`, `screens/dark/*.png` | Target screenshots, 390 × 844 for phones, 1440 wide for the states board and the dashboard. |
| `boards/*.dc.html` | Source of each board: exact markup, copy, numbers and interaction logic (`renderVals()` at the bottom). Light by default; the dark theme is the same file with `theme` set to `dark`. |
| `tokens.app.css` | Colours, glass, radii and fonts for the app. Copy to `client/css/tokens.css`. |
| `lamma-ui-skill/SKILL.md` | The design-system skill for Claude Code. Copy it to `.claude/skills/lamma-ui/SKILL.md`. |
| `fonts/` | Instrument Sans and Unbounded (SIL Open Font License; licences included). Copy the `.woff2` files to `client/fonts/`. |

Screens:
1. Log in
2. Chats
3. Chat with yassin
4. Message trip sheet
5. Group chat
6. New chat sheet
7. Real-world states (12 states)
8. Server dashboard (laptop)

The data in the mockups is one consistent demo evening, with "now" at 21:43:30. See
`docs/ui-build-plan.md`, section 5.
