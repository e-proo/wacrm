# SOF-105 — shared visual status foundation

Reuse Badge, theme tokens, text-start and existing responsive layout. Labels and reason descriptions are translated by consumers; never use color alone. Announce changes only for meaningful dynamic status. Use one primary action per section; advanced actions progressively disclosed. Preserve existing Inbox, keyboard/focus behavior and reduced-motion preferences.

## Interaction and accessibility updates — 2026-12-09

- `OperationStatus` exposes a visible text label and optional description; dynamic announcements are opt-in and use `role=status` with `aria-atomic=true`. Static status does not create a live region.
- The multi-recipient picker uses native buttons and labelled inputs. Removing a selected recipient returns focus to the recipient search input after the controlled selection update. Add-recipient buttons have explicit accessible names.
- Vitest SSR contract tests cover every status tone, localized text, live-region semantics, wrapping/text-start classes, RTL/LTR wrappers and light/dark theme wrappers, plus the picker’s labelled native controls. These are DOM-contract tests, not browser-driven keyboard tests or screenshot pixel comparisons.

## Visual and browser acceptance still required

Capture before/after screenshots for the touched Agent Tasks flow at mobile (360px) and desktop (1440px), for RTL/LTR and light/dark (8 states total). Include loading, empty, error, selected-recipient and registration-success states where applicable. Record viewport, browser, commit SHA and screenshot paths.

Manual keyboard acceptance: Tab/Shift+Tab through search, result actions, selected-recipient removal and registration controls; activate native buttons with Enter/Space; verify visible focus and that removing a recipient returns focus to search. Check screen-reader announcement occurs only for meaningful dynamic success/status changes, not every poll. Verify computed foreground/background contrast against WCAG 2.2 AA for all four tones in both themes; confirm narrow layouts do not overflow and reduced-motion preference is respected.

The static render matrix is not a substitute for these browser screenshots, computed contrast measurements, focus walkthrough or Inbox composer regression. No new UI dependency is introduced.
