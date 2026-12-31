---
version: alpha
name: Mohr Paper and Ink
description: A personal ledger inspired by the engraving on a Nepali mohar.
colors:
  primary: "#A3341C"
  on-primary: "#FFFAF2"
  primary-bright: "#BC4F2D"
  secondary: "#12644F"
  tertiary: "#305D71"
  neutral: "#281B1A"
  background: "#F8F4EB"
  surface: "#FFFDF7"
  surface-muted: "#F1EADD"
  text-muted: "#6A5950"
  border: "#DED4C6"
  error: "#AB213B"
typography:
  display:
    fontFamily: Fraunces
    fontSize: 2.25rem
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.03em"
  heading-lg:
    fontFamily: Fraunces
    fontSize: 1.75rem
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  heading-md:
    fontFamily: Fraunces
    fontSize: 1.25rem
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  body:
    fontFamily: Figtree
    fontSize: 1rem
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: Figtree
    fontSize: 0.875rem
    fontWeight: 600
    lineHeight: 1.4
  caption:
    fontFamily: Figtree
    fontSize: 0.75rem
    fontWeight: 500
    lineHeight: 1.4
rounded:
  sm: 6px
  md: 10px
  lg: 16px
  pill: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 32px
  xxl: 48px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: 12px
    height: 44px
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.neutral}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: 12px
    height: 44px
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.neutral}"
    rounded: "{rounded.lg}"
    padding: 24px
  nav-active:
    backgroundColor: "#F9E9DB"
    textColor: "{colors.neutral}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: 12px
  field:
    backgroundColor: "{colors.surface-muted}"
    textColor: "{colors.neutral}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: 12px
    height: 44px
  caption:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-muted}"
    typography: "{typography.caption}"
  divider:
    backgroundColor: "{colors.border}"
    textColor: "{colors.neutral}"
    size: 1px
---

## The mohar

Mohr takes its name from the Nepali mohar. The mark frames **मो**, the first
syllable of **मोहर**, with eight petals. The full engraving adds a beaded
rim, sun and crescent. See [artwork and font credits](frontend/src/assets/ATTRIBUTION.md).

Use the copper relief for the coin visitors can turn on the home page.
Its reverse tells the story of the name. Use the single-color engraving
on dark panels and the simplified mark in navigation and browser icons.
Keep decorative detail outside the area people need to read or tap.

## Paper and Ink

The palette above describes Paper, the default light theme. Use the
variables in [index.css](frontend/src/index.css) for both themes. Ink
uses a warm black canvas (`#181413`), raised surfaces (`#241E1D`), pale
text (`#F8EFE3`) and coral actions (`#FF9475`) with dark labels (`#30150E`).
Save the choice under `mohr-theme` on this device. The interface must
still work if storage is unavailable.

- Reserve vermilion or coral for the main action in each region. Use copper,
  fine rules and the seal to connect the pages. Keep gold ornamental.
- Use green for income, red for expenses and a neutral treatment for
  transfers. Include a label, sign or icon with each color cue.
- Distinguish a liability from an expense. Money out includes settled
  transfers. Explain which entries count before comparing it with spending.
- Keep charts readable without color. Label the measure, period and values.

## Typography and layout

Self-host Fraunces for the wordmark and headings and Figtree for interface
text and figures. Use sentence case and tabular numerals. Right-align
amounts in columns. Keep minus signs, currency and cents visible.

- Give the dashboard a recognizable balance panel. Use flat surfaces and
  thin dividers for the rest of the ledger.
- Keep the navigation rail visible on desktop. Use a compact menu on
  phones. When a screen changes, restore a sensible focus and scroll position.
- Aim for at least 44 by 44 CSS pixels per target. Keep keyboard focus
  visible. Honor reduced motion, including when the coin turns.
- Check both themes at 320px and with large text. Test long names,
  negative amounts, large balances, empty states and error recovery.
- Keep the period, labels and actions available when a table stacks.

## Financial data

Use the dashboard to answer what came in, what went out and what remains
for the selected month. Use API fields and document each calculation.

- Label the public statement as a sample. Keep fictional transactions
  out of real accounts and never invent a time series to fill a chart.
- Keep planned entries apart from posted balances. Distinguish the total
  balance from net worth and from the amount available to spend.
- Show pending balances explicitly while a bank connection awaits its
  starting balance. Preserve session, CSRF and account ownership checks.
