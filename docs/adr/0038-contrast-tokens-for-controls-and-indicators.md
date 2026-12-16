# ADR-0038: Filled controls, focus rings and semantic tints use the gated contrast tokens

- **Status:** Proposed
- **Date:** 2026-12-16
- **Deciders:** Cachy maintainers

## Context

Cachy ships ~28 themes. The same semantic token (`--accent-color`,
`--danger-color`, `--success-color`, `--warning-color`) plays two roles: it is
a fill behind a label, and it is ink on a surface. Those roles have different
contrast requirements and cannot share one pair safely.

BUG-0972 and BUG-0974 fixed the acute cases: filled buttons and badges now read
the dedicated `--btn-<role>-{bg,hover-bg,text}` pairs, and
`src/themes.buttonContrast.test.ts` rejects a semantic fill paired with a role
label or fixed white/black ink. A follow-up audit showed the same failure
class on adjacent surfaces:

- `.btn-base:disabled` lowered the whole button to `opacity: 0.6`; composited
  over light and muted surfaces the label fell to ~2.3:1.
- Focus outlines and focus borders painted `--accent-color` directly. The
  accent measures below 3:1 against `--bg-primary` in `meteorite` and `steel`
  (2.09:1 and 1.06:1) and against `--bg-tertiary` in `monokai` and `obsidian`
  (2.66:1 and 2.62:1), so the keyboard focus indicator can disappear.
- Semantic text on its own 10 % tint
  (`bg-[var(--accent-color)]/10 text-[var(--accent-color)]`) lowers contrast
  further; in `steel` the accent ink on its own tint is ~1.0:1.
- The input boundary (`--input-border-color`) is the one token promised to
  outline a field; it must stay at 3:1 against every surface.
- Semantic text and icons painted `--<role>-color` directly fail 4.5:1 on at
  least one surface in 11 accent, 19 danger and 5 success themes, and
  `--text-tertiary` failed in 24 themes. A colour intended as a fill cannot
  double as surface ink.
- A source-text scanner can miss rendered overrides, inheritance, transitions
  and opacity compositing. The sweep over real screens in Chromium is needed
  to keep the token gate honest.

## Decision

Every theme keeps separate, contrast-gated token families for the two roles:

1. **Filled controls and badges** use `--btn-<role>-bg` (and `-hover-bg` where
   it exists) with `--btn-<role>-text`. A raw semantic fill
   (`bg-[var(--<role>-color)]` or CSS `background: var(--<role>-color)`) must
   not carry a raw semantic label, a `--btn-*-text` label, or fixed
   white/black ink. Warning keeps its semantic pair because it passes 4.5:1 in
   every theme, including the hover opacity composite.
2. **Focus indicators** use `--focus-ring-color`. It defaults to
   `var(--accent-color)` and themes where that fails 3:1 against a surface
   override it (`meteorite` and `steel` use `--text-primary`; `monokai` and
   `obsidian` use their accent hover). Every focus outline, ring and focus
   border reads this token instead of `--accent-color`.
3. **Disabled buttons and unavailable controls** stay visibly muted
   (`opacity: 0.75`) but keep at least 3:1 for the label composited over
   `--bg-primary`, `--bg-secondary` and `--bg-tertiary` in every theme,
   including transparent/outlined button variants. Disabled controls are
   exempt from WCAG AA, so 3:1 is the explicit readability floor rather than a
   new AA promise; component styles and Tailwind `disabled:`/`aria-disabled:`
   opacity utilities may not drop below 0.75, and disabled ghost-danger falls
   back to `--text-secondary` where `--danger-ink` sits at AA.
4. **Control boundaries** use `--input-border-color`; it is gated at 3:1
   against every surface in every theme. Decorative separators stay
   `--border-color` and are not gated.
5. **Semantic inks** (`--accent-ink`, `--danger-ink`, `--success-ink`,
   `--warning-ink`) are the readable foreground family for text, icons and
   semantic borders on surfaces; they must clear 4.5:1 against every surface
   in every theme. `--text-primary`, `--text-secondary` and `--text-tertiary`
   carry the same 4.5:1 floor; `--text-tertiary` may alias a readable token
   where a dimmer historical shade would fall below AA.
6. **Semantic tints** never sit behind text or icons (including
   `text-[var(--text-primary)]`). Use a neutral surface (`--bg-secondary` /
   `--bg-tertiary`) with a semantic border/icon, or the solid
   `--btn-<role>-bg` / `--btn-<role>-text` pair, instead of a translucent
   semantic tint behind content.
7. **Gates.** `src/themes.buttonContrast.test.ts` owns the token and wiring
   checks (AA 4.5:1 for filled pairs, semantic inks and text tokens; 3:1 for
   focus/input/disabled including disabled button variants; disabled opacity
   floor for CSS rules, state classes derived from `aria-disabled` markup,
   percentages and arbitrary `disabled:opacity-*` utilities). Its AST scanners
   read production Svelte markup (`class` attributes and `class:` directives
   grouped by condition), Svelte `<script>` and `.ts` string literals, inline
   `style` attributes/directives and CSS rules, plus SVG text `fill`/`stroke`
   attributes, declarations and utilities. They catch dynamic classes,
   arbitrary fills including gradient stops, gradient/`color-mix` rules,
   legacy `bg-opacity-*` tints (same element and ancestor/descendant),
   arbitrary/peer/group focus variants and directional focus borders, raw
   semantic foreground tokens and hardcoded hex text utilities.
   `tests/e2e/theme-contrast.spec.ts` waits for and asserts a screen-specific
   root on the calculator, settings, journal and market screens in every theme
   and checks the computed colours of all visible text (compositing cumulative
   opacity, SVG text and the real theme gradients/layers), disabled and
   unavailable controls (buttons, inputs, wrappers and descendants), visible
   placeholders, input boundaries (all sides, field wrappers and box-shadow
   fields), and deterministic per-category keyboard-focus indicators
   (including sibling peer rings) with before/after focus styles. It fails on
   unparseable computed colours and asserts per-theme/per-screen sample minima
   and exact focus-target coverage. Both run in CI (`audit.yml`); the sweep
   disables transitions/animations, finishes running animations, blocks
   service workers and WebSockets, allows only the exact local origin, and
   keeps a 30-minute job timeout for the four sequential theme sweeps.

A new theme must define gate-clean pairs; a new component that needs a filled
control or a focus indicator uses the tokens above. Changing a token family is
a reviewed change to both gates, not a local component fix.

## Consequences

### What this enables

- A theme author can repair contrast in one token block without hunting
  component overrides.
- Reviewers can point at a concrete gate and a rendered sweep instead of
  arguing from screenshots.
- Future components inherit the same pairs as the ones already migrated.

### What this costs

- The contrast gate parses source via the Svelte/CSS AST, so it is slower than
  a regex scan and must keep source pre-filters to stay under its test timeout.
- The Playwright sweep adds browser time to the e2e job and needs deterministic
  screen setup (disclaimer accepted, network blocked, animation settled).
- `--focus-ring-color` is a new theme contract: a palette change that makes the
  accent fail 3:1 now requires an override, even if no visible focus bug was
  reported yet.
- The disabled floor permits text below AA on purpose; raising it to 4.5:1
  would blur the distinction between enabled and disabled controls.

### What is now forbidden

- Painting a semantic `background`/`background-color` with `var(--<role>-color)`
  and arbitrary ink on top; use the `--btn-<role>-*` pair.
- Writing a focus outline, ring or border directly with `var(--accent-color)`;
  use `var(--focus-ring-color)`.
- Adding a new theme without resolving `--focus-ring-color` at 3:1 on every
  surface, or with a disabled-button composite below 3:1.
- Using `--<role>-color` as CSS `color`, `text-[var(--<role>-color)]`, or a
  semantic border for foreground content; use `--<role>-ink` or a text token.
- Pairing semantic text/icons with its own `/10` translucent semantic tint
  instead of the solid token pair.
- Placing text or icons on any translucent semantic tint (`/10` utilities or a
  `color-mix()` semantic background); use a neutral surface with a semantic
  border/icon or the solid token pair.
- Dimming visible text with an `opacity-*` utility or an ancestor below
  `opacity: 1` where a text token (`--text-secondary`, `--text-tertiary`, an
  `--*-ink`) is required; faded labels composite below AA, and only disabled
  controls carry the 0.75 floor.
- Using a translucent semantic row tint behind `--text-secondary`/`--*-ink`
  ink when that composite drops below AA; selected rows use a neutral surface
  plus a gated indicator.
- Removing either gate (`themes.buttonContrast.test.ts` or
  `tests/e2e/theme-contrast.spec.ts`) without replacing the coverage.

## Alternatives considered

- **Change `--accent-color` / `--danger-color` to be readable as both fill and
  ink.** Rejected: a fill needs to contrast with its light/dark label, ink needs
  to contrast with the page; one colour cannot satisfy both in every palette
  without breaking existing button pairs.
- **Make every contrast check a runtime computed-style test only.** Rejected:
  a rendered sweep cannot enumerate every component/theme combination cheaply
  and does not name the token to fix.
- **Keep the source-text regex scanners.** Rejected: multi-line class
  attributes, `class:` directives and `<style>` rules each needed a special
  case and drifted; the compiler AST is already available.
- **Raise disabled opacity to 1 or use AA 4.5:1 for disabled text.** Rejected:
  disabled controls must still look disabled; the 3:1 floor plus the muted
  opacity keeps affordance while preventing unreadable labels.
