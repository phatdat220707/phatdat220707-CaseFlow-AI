# Verification evidence

All data in this project is synthetic. These facts were measured locally on 2026-11-30 against a local server bound to 127.0.0.1. Nothing here claims a deployment or production use.

## Automated tests

| Command | Result |
| --- | --- |
| `node --test --test-isolation=none` | 13 tests, 13 pass, 0 fail |
| `node tests/e2e-browser.mjs` | `CaseFlow AI browser E2E passed.` (headless Chrome over the DevTools protocol, zero console errors or page exceptions, no `innerHTML` use) |

Baseline commit before the accessibility pass: `5b12e0f`.

## Browser accessibility and responsive audit

Method: headless Chrome driven over the DevTools protocol (same approach as `tests/e2e-browser.mjs`), real key events, computed styles, and the browser accessibility tree. Viewports: 1280px desktop and 375px mobile.

| Check | Result |
| --- | --- |
| Horizontal overflow | None at 1280px or 375px (document width equals viewport; no element extends past the viewport) |
| Skip link | First Tab stop; visible with a focus outline; Enter moves focus to `#workspace` |
| Tab order | Same logical DOM order at both widths (skip link, header, nav, search, filters, queue, case actions, workload); no keyboard trap |
| Focus visibility | Every tab stop showed a solid 3px outline |
| Modal dialogs | Tab cycles inside the open dialog; Escape closes it and returns focus to the opener |
| Form names and errors | Every control has an accessible name (asserted in the E2E); an empty submit shows a `role="alert"` message and focuses the first field |
| Landmarks and roles | One `h1`, `banner`, `navigation`, `main`, `complementary`, footer; `lang="en"`; queue exposes table, row, columnheader, cell roles |
| Colour contrast | 29 distinct text and background pairs computed from rendered styles; lowest ratio 5.85:1 (neutral badge); all at least 4.5:1. Examples: body text 15.51:1, muted text 6.68:1, primary button 7.96:1, risk badge 7.07:1, healthy badge 6.64:1, warning badge 7.17:1 |
| Reduced motion | With `prefers-reduced-motion: reduce` emulated, no element has an animation, transition or smooth scrolling |
| Target size | Mobile: no target under 24px. Desktop: five case-title buttons measured 17px tall (below the 24px minimum in WCAG 2.2 SC 2.5.8). Fixed, see below |

Keyboard-only workflows verified (Enter, arrow keys, text insertion; no mouse):

- Create a case and assign an owner: toast "Case created.", queue grew from 6 to 7 rows.
- Transfer accountable owner: toast "Accountable owner transferred."
- Owner availability change: toast "Owner availability updated."
- Backup transfer for an unavailable owner: owner changed from Kenji Sato to Sofia Alvarez, toast "Transferred to Sofia Alvarez."
- Reset demo: toast "Synthetic scenarios restored.", queue returned to 6 rows.

## Fix made

- `public/styles.css`: `.queue-item` gets `min-height: 1.5rem`, so queue case buttons are at least 24px tall on desktop.
- `tests/e2e-browser.mjs`: new assertion that no visible link, button, input, select, textarea or summary is shorter than 24px at 1280px.

## Known limits

- Contrast was computed for text; non-text contrast of borders and focus rings was not measured.
- No screen reader was run; names and roles come from the Chrome accessibility tree.
- Only Chrome was tested.
