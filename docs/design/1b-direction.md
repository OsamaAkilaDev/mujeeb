# Demo design: A, "Signal"

Picked by the owner on 2026-12-02 from [the two directions](1b-directions.html).

**Owner rule:** numbers are always written with the digits 0-9, also in Arabic. Arabic-Indic digits are accepted only as customer input.

| Token              | Light                                            | Dark                          |
| ------------------ | ------------------------------------------------ | ----------------------------- |
| bg                 | `oklch(0.955 0.008 165)`                         | `oklch(0.185 0.018 168)`      |
| surface            | `oklch(0.99 0.003 165)`                          | `oklch(0.235 0.022 168)`      |
| sunken             | `oklch(0.925 0.011 165)`                         | `oklch(0.285 0.025 168)`      |
| text               | `oklch(0.24 0.03 168)`                           | `oklch(0.94 0.01 165)`        |
| muted              | `oklch(0.46 0.025 168)`                          | `oklch(0.73 0.02 165)`        |
| line               | `oklch(0.87 0.013 165)`                          | `oklch(0.34 0.025 168)`       |
| solid / on-solid   | `oklch(0.29 0.045 168)` / `oklch(0.96 0.01 165)` | `oklch(0.36 0.04 168)` / same |
| accent / on-accent | `oklch(0.88 0.19 122)` / `oklch(0.24 0.03 168)`  | same                          |

- **Accent:** lime fills only, with dark text on it. Never lime text or thin lime lines on a light surface (1.2:1).
- **Font:** Alexandria variable, 400-700, Arabic and Latin subsets, self-hosted.
- **Radius:** panels 24px, controls and bubbles 14px, the composer 20px.
- **Spacing:** 8px steps. The gap between groups is at least twice the gap inside one.
- **Motion:** 420ms `cubic-bezier(0.16, 1, 0.3, 1)` for an incoming SMS, 180ms for small state changes, opacity and transform only. Nothing moves with reduced motion.
- **Layout:** picker, chat and phone side by side from 1080px. Below that the phone stays visible as a notification strip above the chat, never hidden.
- **Icons:** Phosphor only.
