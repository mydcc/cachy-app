# Schritt 3: Einordnung je Bereich

> Status: Schritt 3 von 6, Einordnung je Bereich auf Basis von Schritt 1 (`docs/blood-inventory-step1.md`) und Schritt 2 (`docs/blood-step2-abgleich.md`). Keine Zielentscheidung (Schritt 4 entscheidet erst nach User-Freigabe), kein Prototypnachweis (Schritt 6).

## Kategorien und Kriterien

### Kategorien

- **ersetzen:** Der Bereich wird in der Zielarchitektur durch Blood abgedeckt (eigener Blood-Code ersetzt den bestehenden Code dieses Bereichs).
- **bleibt:** Der Bereich bleibt im bestehenden Stack (Svelte/TS/JS, Rust-WASM, SpacetimeDB, Node) unverändert.
- **gemischt:** Blood-Kern (Logik/Rechnung/Server/Storage) + bestehende UI bzw. bestehender Host (Svelte/DOM/TypeScript-Host bleibt).

Jeder der 13 Bereiche aus Schritt 1 erhält genau eine Kategorie.

### Kriterien in dieser Reihenfolge

Money-first, wie in Cachy `AGENTS.md` „Decision rule: protect the money first" (`AGENTS.md:124` im Worktree-Root).

a) **Geld-/Security-Gate aus Schritt 2:** Blood-Crypto/TLS ist pre-alpha und unauditiert (`pkg/crypto/README.md:4`, `pkg/http/README.md:4` im Release-Baum `/tmp/opencode/blood-0.0.30`), `pkg/decimal` ist (early) mit festen 96-bit/Scale≤28 und ohne BigDecimal/Transzendente (`pkg/decimal/README.md:58,60`, `pkg/README.md:77`). Solange kein Prototyp-/Paritätsnachweis existiert (Schritt 6 ausstehend), erhält kein Geldpfad-Bereich (Rechner, Risiko, Order-Gate, Signierung, Journal-Schreibpfad) die Kategorie **ersetzen**.

b) **Baustein-Existenz laut Schritt 2** (`docs/blood-step2-abgleich.md`): ist ein funktional passender Blood-Baustein belegt?

c) **Plattform Browser+Desktop:** Wasm ist 1 Thread, WASI nur Stdio (`docs/guide/ffi.md:57`), bsqlite-Wasm ohne File-Access/durable Storage (`pkg/bsqlite/README.md:80`), kein localStorage/IndexedDB/ServiceWorker gefunden (Schritt-2-Methode, `docs/blood-step2-abgleich.md:14`).

d) **Host-/DOM-Bindung:** DOM/Svelte/JS-Host-Abhängigkeiten aus Schritt 1 (nur informierend, keine neuen Messungen).

## Einordnung

| Bereich | Kategorie | Begründung kurz mit Beleg Schritt 1 / Schritt 2 | Grenze/Bedingung aus Schritt 2 |
|---|---|---|---|
| components | gemischt | Blood-UI belegt (`pkg/ui` Desktop + `ui.web` Browser, `docs/blood-step2-abgleich.md:29`), aber Cachy-UI ist Svelte/DOM (Schritt 1: DOM 106 D, `docs/blood-inventory-step1.md:20`), Charts/CSS/i18n-Lücken in Schritt 2 (`docs/blood-step2-abgleich.md:29`) | Bestehende Svelte-UI bleibt in der Mischarchitektur; ein reines Blood-UI-Zielbild wäre eine Neubewertung in Schritt 4, keine Aussage von Schritt 3. |
| stores | gemischt | Persistence desktopseitig per `pkg/kv`/`bsqlite` belegt (Schritt 2 Z.30, `docs/blood-step2-abgleich.md:30`), State-Logik per std belegt; Browser-Persistenz (localStorage/IndexedDB) ohne Blood-Baustein und Svelte-Runes-Stores sind der bestehende Host (Schritt 1: `docs/blood-inventory-step1.md:21`) | In Browser bleibt JS-Persistenz, auf Desktop kann File-basierter Store den Kern stellen — nur mit nachgewiesener Verschlüsselung at-rest, privaten Rechten und Schlüssel-Migration; `pkg/kv`/`bsqlite` belegen Integrität, keine Vertraulichkeit (Bedingung in Schritt 4, Phase 3). |
| services | gemischt | Reine Rechen-/Parsing-Logik (decimal, csv, http-Client) in Blood belegt (Schritt 2 Z.31, `docs/blood-step2-abgleich.md:31`); Signierung/TLS-Crypto pre-alpha/unauditiert und Decimal-Limitations (Geld-Gate, `docs/blood-step2-abgleich.md:31`) | Signierung und geldkritische Exchange-Pfade bleiben bestehender Code, bis Schritt-6-Nachweise vorliegen; keine Aussage, dass ein konkreter Service schon morgen portiert wird. |
| lib | gemischt | Kernlogik (calculator/risk) per std/decimal prinzipiell in Blood abbildbar (Schritt 2 Z.32, `docs/blood-step2-abgleich.md:32`); aber lib enthält DOM-/Window-/SpacetimeDB-Anteile (Schritt 1: DOM 84 D, `lib/spacetimedb` 14 D, `docs/blood-inventory-step1.md:23`) ohne Blood-Pendant (`docs/blood-step2-abgleich.md:32`) | Nur der reine Logik-Kern ist Blood-Kandidat, UI-/SpacetimeDB-Teile bleiben. |
| routes/API | gemischt | Blood-HTTP-Server/Routing/SSE/WebSocket belegt (Schritt 2 Z.33, `docs/blood-step2-abgleich.md:33`) für Backend-Endpoints; SvelteKit-Shell/SEO-Seiten und der JS-Host bleiben (Schritt 1: `docs/blood-inventory-step1.md:24`) | Wasm als Server ungeeignet (1 Thread, WASI ohne Syscalls), Static-/Security-Header-Serving unbelegt (`docs/blood-step2-abgleich.md:33`). |
| workers | gemischt | Compute per Tasks/Wasm/SIMD belegt (Schritt 2 Z.34, `docs/blood-step2-abgleich.md:34`), aber im Browser bleibt der JS-Worker-Host (postMessage/Modul-Loader) TypeScript, Wasm ist 1 Thread (`docs/blood-step2-abgleich.md:34`); Schritt 1: `docs/blood-inventory-step1.md:25` | Blood ersetzt den Rechen-Payload, nicht den Browser-Host. |
| service-worker | bleibt | Kein Blood-Baustein gefunden (Schritt 2 Z.35, grep-scoped, `docs/blood-step2-abgleich.md:35`); Browser-Caching ist Host-JS (`docs/blood-inventory-step1.md:26`) | Eigenbau im `ui.web`-JS-Host wäre neuer Code, kein belegter Baustein. |
| locales | bleibt | Kein i18n/locale/ICU-Paket belegt (Schritt 2 Z.36, `docs/blood-step2-abgleich.md:36`); JSON-Datenformat und i18n-Laufzeit (Plural/Format) bleiben TS (Schritt 1: `docs/blood-inventory-step1.md:27`) | Blood könnte dieselben JSON-Dateien per std.json lesen — das ersetzt den Bereich nicht (Daten bleiben, Laufzeit bleibt). |
| themes | bleibt | CSS-Token-Datei ist Quelle der Svelte-UI (Schritt 1, `docs/blood-inventory-step1.md:28`); Blood `ui.tokens` ist ein eigenes System für `pkg/ui`, kein CSS-Ersatz belegt (Schritt 2 Z.37, `docs/blood-step2-abgleich.md:37`) | Nur bei einem reinen Blood-UI-Zielbild (Schritt 4) neu zu bewerten. |
| technicals-wasm | ersetzen | Einziger Bereich ohne DOM/UI/Decimal.js-Geldpfad-Bindung (Schritt 1: kein decimal.js, `docs/blood-inventory-step1.md:29`), dessen Kern (Indikator-/Rule-Kernels) per Blood-Wasm/native mit Targets/SIMD/Profiling belegt ist (Schritt 2 Z.38, `docs/blood-step2-abgleich.md:38`); die drei Kernels in `kernels.rs:36-79` sind reine `rust_decimal`-Decimal-Funktionen (`kernels.rs:26`, Archivbaum aus Schritt 1) — die f64-Grenze aus ADR-0021/`AGENTS.md:79` betrifft den TS-Display-/Chart-Pfad, nicht diese Rust-Kernels (Korrektur in der Nachprüfung) | Kategorie ist Planungszuordnung vor jedem Nachweis — Parität der Kernels/Rule-Engine und Laufzeit sind erst in Schritt 6 zu belegen; Aussage gilt nicht als bewiesene Ersetzbarkeit heute. Wasm ist 1-threadig und die cdylib-Host-Einbindung ist in Schritt 6 als ungetestet belegt. |
| server/spacetimedb | bleibt | Kein SpacetimeDB-Modul/Client in Blood belegt (Schritt 2 Z.39, `docs/blood-step2-abgleich.md:39`); Modul bleibt SpacetimeDB/TypeScript, `pkg/http` ist ein anderes Protokoll (`docs/blood-step2-abgleich.md:39`); Schritt 1: `docs/blood-inventory-step1.md:30` | ratelimit-Teilstück wäre über `pkg/ratelimit` abbildbar, ersetzt aber das Modul/Protokoll nicht. |
| server.js | bleibt | Node-Host des SvelteKit-Builds (Adapter, Security-Header, Precompressed, Schritt 1: `docs/blood-inventory-step1.md:31`); Blood-HTTP-Server belegt nur als Backend, nicht als adapter-node-Ersatz (Schritt 2 Z.40, `docs/blood-step2-abgleich.md:40`) | `serve_file`-Helper belegt, adapter-node-kompatibler Betrieb unverifiziert (`docs/blood-step2-abgleich.md:40`). |
| utils | gemischt | Reine Format-/Codec-/Mathe-Helfer per std/decimal belegt (Schritt 2 Z.41 als „utils (Signierung/Formate)", `docs/blood-step2-abgleich.md:41`); Signierung (`exchangeSigning`, `browserSigning`, Schritt 1: `docs/blood-inventory-step1.md:32`) fällt unter das Crypto-Geld-Gate (pre-alpha/unauditiert, `docs/blood-step2-abgleich.md:41`) | Signierpfade bleiben bestehender Code; nur nicht-kryptografische Helfer sind Blood-Kandidaten. |

## Summe

Nachgerechnet aus der Tabelle oben:

- 1× **ersetzen** (technicals-wasm)
- 5× **bleibt** (service-worker, locales, themes, server/spacetimedb, server.js)
- 7× **gemischt** (components, stores, services, lib, routes/API, workers, utils)

1 + 5 + 7 = **13 Bereiche**. Das ist die Summe der 13 Bereiche der Schritt-1-Tabelle (`docs/blood-inventory-step1.md:36`: „Summe der 13 Bereiche oben = 908 Dateien / 299.774 Zeilen prod (nachgerechnet)").

## Nicht eingeordnet

Rest `src/*` aus Schritt 1 (actions/config/types/Hooks, 31 D / 3.418 Z., `docs/blood-inventory-step1.md:37`) ist in Schritt 3 nicht klassifiziert (war nicht Teil der 13 Bereiche der Schritt-1-Tabelle in dieser Zählung) — als Lücke ausgewiesen, nicht eigenmächtig eingeordnet.

## Keine Entscheidung in Schritt 3

Zielbild Desktop+Browser, Reihenfolge und Editionen folgen erst in Schritt 4 nach User-Freigabe. Geldpfade erhalten keine **ersetzen**-Kategorie ohne Schritt-6-Nachweis (Kriterium a).

Schritt 3 von 6 dokumentiert, Schritt 4 beginnt erst nach „weiter“ durch den User.

**Nachtrag nach Schritt 6:** Die drei geprüften Kernels erhielten in Schritt 6 ein bedingtes, slice-spezifisches GO (Python-Nachrechnung, kein Rust-Lauf, keine Laufzeitmessung). Crypto/Signierung und Rule-Engine/cdylib-Host bleiben ohne Ergebnis. Kategorien und Geld-Gate bleiben unverändert.
