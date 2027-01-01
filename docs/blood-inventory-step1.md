# Schritt 1: Inventur — Ist-Zustand

> Status: Schritt 1 von 6, Inventur Ist-Zustand, nur informierend. Schritt 2–6 nicht begonnen.
>
> Zielidee (Blood-Prüfung Desktop+Browser, alle Plattformen/Editionen, Daten lokal+SpacetimeDB) ist Hypothese aus User-Kontext, KEINE Entscheidung.

## Methode/Basis

- Basis `origin/develop@8b6844484` (fresh fetch `git fetch origin develop`). Lokaler Shared-Checkout `/data/workspace/cachy-app`: HEAD `aad64dbdc`, 85 Commits hinter `origin/develop`, 45 dirty Dateien — nicht gezählt, nicht angetastet.
- Zählung auf Archivbaum `/tmp/opencode/cachy-inv-8b684` (`git archive origin/develop`), Python-Zählung `count('\n')` für LOC.
- Dateitypen: `.ts`/`.svelte`/`.js`/`.mjs`/`.css`/`.json`/`.rs`/`.toml`, `package-lock` ausgeschlossen.
- Tests separat: `*.test.*` und `*_tests.rs`.
- DOM = `window`/`document`/`localStorage`-Trefferdateien; Dec = `decimal.js`-Import-Dateien; Kopplung = Dateien mit Import/Text-Treffer auf den Zielpfad (Substring-Zählung, keine reine Importgraph-Zählung) — als Methode so ausgewiesen.
- Hinweis: Beim späteren Anlegen des Worktrees war `origin/develop` bereits `af7e480ab`; `git diff --name-only 8b6844484..origin/develop` zeigte nur `package.json` und `package-lock.json`, die gezählten `src`-Bereiche sind davon nicht betroffen (Stand der Prüfung: diese Feststellung mit Befehl `git diff --name-only 8b6844484..origin/develop`).

## Bereiche

| Bereich | Pfad | Umfang (prod, ohne Tests; Tests in Klammern) | Rolle | Harte Abhängigkeiten | Kopplung |
|---|---|---|---|---|---|
| components | `src/components` | 243 D / 86.621 Z. (Tests 223/71.440) | Svelte-5-UI, u.a. PlaceOrderPanel, Journal-UI, Charts | DOM 106 D, Dec 44 D, fetch 2 D, WASM 2 D, SpacetimeDB 1 D | hoch: →lib 156 D, →stores 124 D, →services 86 D |
| stores | `src/stores` | 71 D / 24.117 Z. (Tests 109/27.346) | Rune-State; Journal `journal.svelte.ts` 1.282 Z., Risk-Limits, Settings-Persistenz | DOM 42 D, Dec 18 D, fetch 2 D, SpacetimeDB 4 D | hoch, gegenseitig mit services: →services 32 D |
| services | `src/services` | 237 D / 86.382 Z. (Tests 306/108.377) | Geldkern: `orderGate.ts` 2.989 Z., `rmsService.ts` 1.136 Z., `calculatorService.ts` 773 Z., Order-Platzierung, Journal-Storage/WAL, Technicals | Dec 89 D, DOM 100 D, IndexedDB 6 D, fetch 8 D, WASM 6 D | hoch: →lib 99 D, →utils 86 D, →stores 63 D |
| lib | `src/lib` | 201 D / 38.465 Z. (Tests 154/35.178) | Kernlogik: `calculator.ts` 73 Z., `risk.ts` 102 Z., Charts/Stats, Journal-Helfer; Client `lib/spacetimedb` 14 D | Dec 39 D, DOM 84 D, WASM 7 D, SpacetimeDB-Text 16 D | mittel-hoch: →stores 32 D (u.a. settingsTypes), →utils 26 D |
| routes/API | `src/routes` | 55 D / 7.146 Z. (Tests 48/8.222) | App-Shell (`+page.svelte` 1.004 Z.) + API-`+server.ts` (orders, positions, klines, account, sync …) | Server (Node), DOM 8 D, fetch 1 D, kein Dec-Import | mittel: →lib 34 D, →utils 22 D, →components 8 D |
| workers | `src/workers` | 2 D / 406 Z. (Tests 2/194) | `technicals.worker.ts` + Message-Guard | WASM/Technicals, Dec 1 D | gering: →services 1 D, →utils 1 D |
| service-worker | `src/service-worker` | 4 D / 381 Z. (Tests 1/209) | Runtime-Cache/Precache | fetch 2 D, kein DOM-Fenster | gering: →lib 1 D |
| locales | `src/locales` | 4 D / 18.113 Z. (Tests 6/824) | `i18n.ts` 341 Z. + `de.json`/`en.json` je 6.280 Z. + `schema.d.ts` 5.212 Z. | nur JSON/Loader; kein Dec-/WASM-Import gefunden | gering: →utils 1 D |
| themes | `src/themes.css`, `src/app.css` | 2 D / 4.057 Z. | Design-Tokens CSS-Variablen, globale Styles | reines CSS/DOM | breit-lose, global konsumiert (Importe nicht gezählt); Tests als `src/themes*.test.ts` außerhalb der Pfade |
| technicals-wasm | `technicals-wasm` | 22 D / 19.531 Z. (Tests 2/507) | Rust: Indikator-Kernel (`lib.rs` 3.676 Z.) + Rule-/Alert-Engine (`rule/document.rs` 3.550 Z., `evaluate.rs` 2.760 Z.) | Rust→WASM, `Cargo.toml`; kein decimal.js | gezielt über workers + `services/wasmCalculator.ts`/`technicalsService.ts` |
| server/spacetimedb | `server/spacetimedb` | 5 D / 625 Z. | Global-Chat-Modul: Schema/Reducer (`src/index.ts:18` Import, `:65` Schema, `:149` send_message), Rate-Limit 344 Z. | Server + SpacetimeDB-Runtime, kein Browser-/Geldpfad | klein; Client-Gegenstück in `src/lib/spacetimedb` |
| server.js | `server.js` (+ `server-precompressed.js`, `server-headers.js`) | 3 D / 678 Z. (server.js 132, precompressed 175, headers 371) | Node/Express-Einstieg: adapter-node-Handler, Security-Header, Precompressed-Index | Node-Server, `build/handler.js` | gering, eigenständiger Einstieg; Root-Tests (`server-headers.test.js` u.a.) nicht in Prod-Zahl |
| utils (NICHT in der ursprünglichen Bereichsliste, aber für Schritt 1 erforderlich) | `src/utils` | 59 D / 13.252 Z. (Tests 63/12.242) | Signierung: `crypto/exchangeSigning.ts` 301 Z., `exchange/browserSigning.ts`, `exchange/restSigningPlan.ts`; Technicals-/Format-Helfer | Crypto/Signierung, Browser-Signing | hoch eingehend: services→utils 86 D, components→utils 48 D |

## Summen und Rest

- Summe der 13 Bereiche oben = 908 Dateien / 299.774 Zeilen prod (nachgerechnet).
- Rest `src/*` nicht einzeln aufgeschlüsselt: actions 5 D/687 Z., config 6/423, types 17/2.072, Hooks (`hooks.client.ts` 51, `hooks.server.ts` 156, `params.ts` 29) zusammen 3/236; Rest gesamt 31 D / 3.418 Z.

## Größte Bereiche

- components 86.621 Z.
- services 86.382 Z.

## Geldpfade

Belegt per `find`/`wc`/`grep` an der Basis:

- Rechner: `calculatorService.ts` (773 Z.) + `lib/calculator.ts` (73 Z.)
- Risiko: `lib/risk.ts` (102 Z., `risk.ts:18` Decimal-Import) + `services/rmsService.ts` (1.136 Z.) + `stores/riskLimits.svelte.ts` (Datei existiert, Zeilenzahl nicht erhoben → als nicht erhoben markiert)
- Order-Gate: `services/orderGate.ts` (2.989 Z., `orderGate.ts:53` Decimal-Import) + `services/trade/placeOrder.ts` und `orderPlacementService.ts` (Dateien existieren, Zeilenzahlen nicht erhoben)
- Signierung: `utils/crypto/exchangeSigning.ts` (301 Z.) + `utils/exchange/browserSigning.ts` + `utils/exchange/restSigningPlan.ts` + `utils/server/presignedEnvelope.ts` (Dateien existieren, übrige Zeilenzahlen nicht erhoben)
- Journal: `stores/journal.svelte.ts` (1.282 Z.) + `services/journalStorageService.ts` + `services/journalWalService.ts` (services: IndexedDB 6 D)

## Kopplung

- Hotspot services↔stores gegenseitig: services→stores 63 D, stores→services 32 D; Beispiele `stores/ui.svelte.ts:22`, `stores/trade.svelte.ts:31`, `stores/tpsl.svelte.ts:46`.
- components→lib 156 D, →stores 124 D, →services 86 D.
- Methode Substring-Zählung: Kopplung zählt Dateien mit Import/Text-Treffer auf den Zielpfad; daraus wird keine Zyklusgarantie abgeleitet.

## Isolierte Blöcke

- `server/spacetimedb` 625 Z.
- server.js-Gruppe 678 Z.
- `technicals-wasm` 19.531 Z. Rust.

## Lücken/Unverifiziertes

- themes-Kopplung nicht gezählt.
- Einzelne Geldpfad-Dateien ohne Zeilenzahl (s.o.) — als nicht erhoben markiert.
- Keine Aussage zu Blood in Schritt 1 (Blood-Abgleich ist Schritt 2).
- Frühere Blood-/Cachy-Aussagen gelten als Hypothesen/unverifiziert, falls erwähnt.

Status Schritt 1 von 6 dokumentiert, Schritt 2 beginnt erst nach „weiter“ durch den User. Keine Empfehlung, keine Kategorie-Einordnung (das ist Schritt 3).

**Nachtrag:** Diese Statuszeile ist ein Schnappschuss von Schritt 1. Schritte 2–6 sind inzwischen dokumentiert (`docs/blood-step2-abgleich.md` bis `docs/blood-step6-spike.md`).
