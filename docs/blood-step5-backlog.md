# Schritt 5: Backlog zur Blood-Prüfung

> Status: Schritt 5 von 6. Angelegt auf ausdrückliche Weisung „bis zum Schluss“ (Schritte 4–6 ohne erneute Rückfrage). Die Zielentscheidung (Schritt 4, D1–D5) ist dadurch **nicht** getroffen; alle neuen Items bleiben `specced`, keines ist `ready`.
>
> **Nachtrag (auf Weisung):** Die unten gelisteten Items `FEAT-1103`–`FEAT-1106` und der Roadmap-Unscheduled-Eintrag wurden wieder entfernt. Begründung: Kein Issue/Item anlegen, bevor der Hintergrund (Zielbild/Entscheidungen D1–D5) geklärt ist. Die Liste unten ist damit historischer Stand von Schritt 5, keine aktiven Items. Es werden keine neuen Backlog-Einträge erstellt.
>
> **Nachtrag zum Rebase-Stand:** Auf dem PR-Base `origin/develop@0cf31d069` hat der Backlog 976 Items. Die IDs `FEAT-1103` sowie `BUG-1104`–`BUG-1106` sind inzwischen unabhängige, aktive Items (Exchange/Verbindungen) und nicht die hier entfernten Blood-Entwürfe; die Angaben „max. 1102“ und „972 Items“ beschreiben den historischen Stand von Schritt 5.

## In Schritt 5 angelegte, inzwischen entfernte Items (nächste freie Nummer war 1103, Bestand max. 1102 geprüft; historischer Stand)

Verkürzte historische Zusammenfassung — keine vollständigen Frontmatter-Felder (`type`/`editions`/`area` je Item) und keine Akzeptanzkriterien im Wortlaut; nicht als Rekonstruktions-Spec verwenden.

- `FEAT-1103` — Prove Blood indicator-kernel parity with a spike outside the repo (`specced`, P2, `data_class: none`, keine ADR nötig). Der Spike selbst ist Schritt 6 dieser Inventur; das Item beschreibt ihn als wiederholbare Arbeit mit Go/No-Go-Bericht.
- `FEAT-1104` — Replace technicals-wasm kernels with Blood behind the existing worker host (`specced`, P2, `data_class: C`, `adr: required`, hängt an FEAT-1103).
- `FEAT-1105` — Move pure calculation-core slices to Blood with differential tests (`specced`, P0, `data_class: A`, `adr: required`, hängt an FEAT-1103; Geldpfad mit Human-Review-Hinweis).
- `FEAT-1106` — Evaluate Blood file stores and HTTP backend for dual-platform use (`specced`, P3, `data_class: A`, `adr: required`, hängt an FEAT-1103).

## Roadmap, Vision, Milestones

- `docs/ROADMAP.md`: Die vier Items waren im Abschnitt „Unscheduled“ verlinkt und wurden mit den Items entfernt (aktueller Stand: keine Roadmap-Änderung, per `git diff` verifiziert).
- `docs/VISION.md`: unverändert. Die Vision beschreibt Produkt-Schichten (sichere Ausführung, Trading-Terminal, Analyst), keine Implementierungssprache; ein Sprachenwechsel ist keine Vision-Änderung.
- `docs/MILESTONES.md`: unverändert. Es entsteht kein neuer Produkt-Meilenstein; die Items haben `milestone: none`.

## Validierung

- `npm run backlog:check` im Worktree, ausgeführt: mit den vier Items `Backlog: 976 items, front matter valid.`, nach ihrer Entfernung `Backlog: 972 items, front matter valid.` (historischer Stand; auf dem Rebase-Base sind es 976 Items, s. Nachtrag oben). Der generierte Index (`INDEX.md`, `backlog.generated.*`) ist untracked und wird nicht committet.

Schritt 5 von 6 dokumentiert. Schritt 6 (Blood-Prototyp/Spike) schließt die Inventur ab. Die in diesem Schritt angelegten Items wurden auf spätere Weisung wieder entfernt (s. Nachtrag oben); neue Items entstehen erst nach Klärung des Hintergrunds und ausdrücklicher Freigabe.
