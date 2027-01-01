# Schritt 4: Zielbild-Planung (Blood-Prüfung)

> Status: Schritt 4 von 6. Grundlage: Schritt 1 (`docs/blood-inventory-step1.md`), Schritt 2 (`docs/blood-step2-abgleich.md`), Schritt 3 (`docs/blood-step3-einordnung.md`). Diese Datei ist ein Plan, keine Zielentscheidung und keine Architekturänderung: Es werden keine Datenflüsse geändert, daher wird das Architekturdiagramm nicht angepasst (Anpassung erst mit einer umsetzenden Änderung).

## Zielbild als Arbeitsannahme (keine Entscheidung)

Für die Planung wird das in der Aufgabenstellung genannte Zielbild als Annahme verwendet, nicht als Freigabe:

- **Plattformen:** Desktop (nativ) und Browser (Wasm) sind beide Ziel-Plattformen.
- **Editionen:** Alle Editionen (Community, Pro, Private) bleiben betroffen; der Kern läuft ohne Server (vgl. `docs/adr/0003-edition-boundary.md`, in `AGENTS.md` referenziert).
- **Daten:** Lokal-first bleibt Maßstab: Class A (Journal, Settings, Secrets, Presets, Notizen, Drafts) verlässt das Gerät nicht — einzige Ausnahme: API-Keys als Credentials nutzerinitiierter Exchange-Requests über den Proxy (`docs/adr/0001-local-first-boundary.md:72-75`); die User-Instanz-Unterscheidung in `docs/adr/0004-spacetimedb-data-scope.md:78-85` bleibt maßgeblich; Class B ist aktuell nur Global Chat in SpacetimeDB und nur unter den vier Bedingungen aus `docs/adr/0001-local-first-boundary.md` (dort und in `docs/adr/0004-spacetimedb-data-scope.md` maßgeblich). Eine Blood-Umstellung ändert daran nichts und begründet allein keine Class-B-Erweiterung.
- **Offen bleibt die Zielentscheidung**, ob die Zielarchitektur ein Hybrid (Blood-Kern + bestehende Svelte-UI) oder eine reine Blood-UI (`pkg/ui` Desktop/`ui.web` Browser) ist (Entscheidungspunkt D1 unten).

## Plattform-Annahmen aus Schritt 2

- Desktop: Blood-native Binary (`docs/targets.md:13,17` im Release-Baum `/tmp/opencode/blood-0.0.30`), File-basierte Stores (`pkg/kv`/`pkg/bsqlite` mit `.Fs`-Caps).
- Browser: Blood-Wasm (`docs/targets.md:19`) über den JS-Host von `pkg/ui/web` (`pkg/ui/web/README.md:3,11`); Wasm ist 1 Thread, WASI nur Stdio (`docs/guide/ffi.md:57`).
- Browser-Persistenz (localStorage/IndexedDB) und Service Worker haben kein belegtes Blood-Pendant und bleiben JS-Host-Code (Schritt 2, Methode Punkt 4).
- Server: Blood-HTTP-Server ist als Backend belegt (`pkg/README.md:50`), aber kein Ersatz für das SpacetimeDB-Protokoll und kein belegter Ersatz für den Node-Host des SvelteKit-Builds (`server.js`, Schritt 2 Z.40).
- Gemeinsamer Kern: Reine Blood-Module (Berechnung, Kernel, Codecs) werden einmal geschrieben und für Desktop nativ und für Browser als Wasm gebaut. UI-, DOM- und Host-Anteile bleiben pro Plattform verschieden.

## Reihenfolge (abgeleitet aus Schritt 3)

Die Reihenfolge folgt den Kategorien aus Schritt 3 und dem Geld-Gate (`AGENTS.md:124`, money-first): Kein Geldpfad wird ersetzt, bevor ein Paritätsnachweis existiert.

### Phase 0 — Spike-Gate (Schritt 6)

Ein kleiner, eigenständiger Blood-Prototyp außerhalb des Cachy-Baums belegt oder widerlegt die kritischen Annahmen, bevor ein Backlog-Item als `ready` gelten kann:

- Ein Indikator-Kernel als Blood-Wasm/native mit denselben Eingaben/Ausgaben wie die bestehende Rust-Implementierung (Parität auf festen Vektoren).
- Ein Decimal-Geldbeispiel (Positionsgröße/Rundung) gegen die Erwartungswerte der bestehenden TS-Rechnung, inkl. der 96-bit-/Scale-28-Grenzen aus `pkg/decimal/README.md:58`.
- Ergebnis ist ein Bericht (Go/No-Go je Baustein), keine Migration im Repo.

### Phase 1 — ersetzen: `technicals-wasm`

Erster Migrations-Kandidat, weil einzige `ersetzen`-Kategorie (Schritt 3): Kernels zuerst (kleine, deterministische Decimal-Funktionen aus `kernels.rs:36-79`), Rule-Engine erst nach Kernel-Parität. Kein Schritt-1-Geldpfad (kein `decimal.js`, keine Signierung) ist in diesem Bereich. Wasm läuft 1-threadig (`docs/guide/ffi.md:57`) — kein Parallelitätsgewinn im Browser gegenüber dem heutigen Worker; die cdylib/`@export`-Einbindung in den JS-Worker-Host ist durch Schritt 6 als ungetestet belegt (Buildfehler ohne `@export`-Funktionen).

### Phase 2 — gemischt: reine Kerne ohne Signierung

- `lib`-Kernlogik (`calculator.ts`, `risk.ts`) und nicht-kryptografische Teile von `services`/`utils` (Berechnung, CSV, Formate) als Blood-Kern mit differentiellen Tests gegen die TS-Erwartungswerte. Eintritt nur mit geklärtem D2, Human Review und grünem CI für Geldpfade (`AGENTS.md:36,137`); eine Abweichung zur Laufzeit muss fail-closed abbrechen — nie stillschweigend mit einem falschen Wert weiterrechnen oder verdeckt auf einen anderen Pfad ausweichen.
- Ausgeschlossen bleiben Signierung, TLS zum Exchange und Order-Gate-Ausführung: Blood-Crypto/TLS ist pre-alpha und unauditiert (`pkg/crypto/README.md:4`, `pkg/http/README.md:4`), der AWS-LC-Wrapper ist selbst nicht auditiert (`README.md:229` im Release-Baum).

### Phase 3 — gemischt: Dual-Platform Stores/Routes/Workers

- `stores`: Desktop File-Store (`kv`/`bsqlite`), Browser bleibt IndexedDB/localStorage hinter derselben Store-Schnittstelle. **Bedingung:** Verschlüsselung at-rest, private Datei-/Verzeichnisrechte (kein `0o644` wie `pkg/bsqlite/README.md:69`) und Schlüssel-Migration vom Geräte-Key (IndexedDB) müssen nachgewiesen sein — `pkg/kv`/`bsqlite` belegen Integrität (Checksums/Seal), keine Vertraulichkeit; ohne Nachweis bleiben Class-A-Secrets und Journal im bestehenden IndexedDB/JS-Store.
- `routes/API`: nur nicht-sensitive Backend-Endpoints (z. B. Marktdaten) zuerst als Blood-HTTP-Server; SvelteKit-Shell und signierte Proxy-Endpunkte bleiben. Eintrittsbedingungen: nur privater/localhost Bind, TLS erst nach D3 (Blood-TLS ist pre-alpha/unauditiert), Security-Header-Lücke aus Schritt 2 beachten, keine per-user Logs — beobachtete Symbole und Zeitpunkte sind User-Daten (`docs/adr/0004-spacetimedb-data-scope.md:135-136`).
- `workers`: Blood-Rechen-Payload in Wasm/native, JS-Worker-Host im Browser bleibt.

### Kein-Phasen-Bereiche (bleibt)

`components` hat vor D1 keine Phase: Im Hybrid bleibt die Svelte-UI der Host (Blood-Kern dahinter); bei reiner Blood-UI wäre die Kategorie nach D1 neu zu bewerten. `service-worker`, `locales`, `themes`, `server/spacetimedb`, `server.js` erhalten keine Blood-Phase. Sie werden nur neu bewertet, wenn Entscheidungspunkt D1 (reine Blood-UI) oder D5 (SpacetimeDB) anders entschieden wird.

## Entscheidungspunkte (menschliche Entscheidung, keine Agenten-Defaults)

- **D1 Zielarchitektur:** Hybrid (Blood-Kern + Svelte-UI) oder reines Blood-UI (`pkg/ui`/`ui.web`)? Betrifft `components`/`themes` und die Neubewertung der `bleibt`-UI-Bereiche. Bis dahin gilt Schritt 3.
- **D2 Decimal-Parität:** Reichen Blood-Decimal (96-bit, Scale 0..=28, keine BigDecimal) für alle heutigen `decimal.js`-Skalen in Cachy? Erfordert eine Skalen-Inventur der Geldpfade; Abweichungen sind ein No-Go für Phase 2.
- **D3 Crypto/TLS-Produktionseinsatz:** Auditstatus von `crypto.awslc`/TLS und Eignung für Exchange-Signierung ist eine menschliche Sicherheitsentscheidung. Bis dahin bleibt Signierung bestehender Code. Dazu gehören gepinnte Version/Digest und Offline-/Vendored-Build statt Auto-Download zur Build-Zeit (Blood lädt AWS-LC automatisch, `README.md:229` im Release-Baum) — ein kompromittierter oder falscher Fetch würde sonst in die Signier-Binary selbst gelinkt.
- **D4 Browser-Persistenz:** Bei einem Desktop-File-Store bleibt die Browser-Seite (IndexedDB/localStorage) JS oder wird eine Wasm-Snapshot-Strategie akzeptiert? `bsqlite`-Wasm ist nicht durable (Schritt 2, `pkg/bsqlite/README.md:80`); hinzu kommen: Snapshot nur Import/Export, ein serialisierter Owner pro Instanz, nach einem Trap Instanz verwerfen, Views nach jedem Call neu beschaffen (ebd.).
- **D5 SpacetimeDB:** Bleibt Global Chat das einzige Class-B-Feature auf SpacetimeDB? Jede Erweiterung braucht eine eigene ADR; ein Protokollwechsel weg von SpacetimeDB ist eine neue Entscheidung, kein Blood-Schritt.

## Was Schritt 4 ausdrücklich nicht tut

Keine Zielentscheidung, keine ADR, keine Roadmap- oder Milestone-Umwidmung und keine Kategorie-Änderung. Backlog-Items (Schritt 5) werden unter den offenen Entscheidungspunkten als `specced` angelegt, nicht als `ready`.

Schritt 4 von 6 dokumentiert. Schritt 5 (Backlog) wird auf ausdrückliche Weisung „bis zum Schluss“ ohne erneute Rückfrage ausgeführt; die Entscheidungspunkte D1–D5 bleiben darin offen.

**Nachtrag (Nachprüfung):** Die in Schritt 5 angelegten Backlog-Items wurden auf spätere Weisung wieder entfernt (s. `docs/blood-step5-backlog.md`, Nachtrag). Aktuell existieren keine Blood-Backlog-Items; neue Items entstehen erst nach Klärung des Hintergrunds und ausdrücklicher Freigabe. Außerdem korrigiert: Die Kernels in Phase 1 sind Decimal-Funktionen (`kernels.rs:36-79`), keine f64-Funktionen.
