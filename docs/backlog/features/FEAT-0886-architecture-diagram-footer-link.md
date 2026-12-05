---
id: FEAT-0886
title: Link the architecture diagram from the site footer
type: feature
status: specced
priority: P3
milestone: none
editions: [community, pro, private]
area: ui
data_class: none
adr: none
depends_on: []
---

# FEAT-0886 — Link the architecture diagram from the site footer

## Problem

`docs/architecture/cachy-architecture.dataflow.html` is a committed, self-contained
page that shows how the app, the services and the exchanges fit together. Nothing
in the app links to it, so a visitor cannot reach it even though it exists in the
repository and is kept fresh by `npm run arch` and a CI freshness check.

## Proposal

Add one entry to the site footer that opens the architecture diagram.

Two delivery shapes are possible and the choice is open:

- serve the committed HTML from a SvelteKit route (or a copy under `static/`)
  so the visitor gets the rendered diagram, or
- link to the file in the public repository.

The first keeps the reader in the app; the second needs no new route, but hands
a 854 KB raw file to the browser and depends on GitHub's renderer.

## Acceptance criteria

- [ ] The footer contains a link to the architecture diagram, visible in all three editions.
- [ ] The link label comes from `src/locales/locales/de.json` and `en.json`; no hardcoded string.
- [ ] Activating the link shows the rendered diagram, not an HTML source view.
- [ ] The link is keyboard reachable and has a visible focus state.
- [ ] External targets open with `rel="noopener noreferrer"`.
- [ ] No new build step: the committed HTML stays the artifact it is today.

## Out of scope

- Regenerating or editing the diagram; that stays `npm run arch` and the JSON next to it.
- Changing the diagram's own viewer, theme switch or export features.
- Search-engine indexing of the page.

## Open questions

- Route or repository link? A route needs a decision on how the 854 KB document is
  served (static asset vs. inlined), and that decides CSP and caching.
- Where in the footer: the legal row or the product links?
- Does the link belong on the marketing/seo pages only, or also inside the app shell?

## Links

- `docs/architecture/cachy-architecture.dataflow.html` — the generated artifact
- `docs/architecture/cachy-architecture.dataflow.json` — the source of truth it is rendered from
- `scripts/archify.mjs`, `scripts/archify.pin.json` — the pinned renderer
- `.github/workflows/architecture-diagram.yml` — the freshness check
- `src/routes/[[lang]]/(seo)/+layout.svelte` — footer markup today
