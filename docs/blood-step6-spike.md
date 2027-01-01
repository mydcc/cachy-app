# Schritt 6: Blood-Prototyp (Spike) — Ergebnis

> Status: Schritt 6 von 6. Der Spike läuft vollständig außerhalb des Cachy-Baums in `/tmp/opencode/blood-spike/`; im Repo wurde durch Schritt 6 kein Code geändert. Grundlage: `docs/blood-step3-einordnung.md` (Kategorie `ersetzen` nur für `technicals-wasm`) und `docs/blood-step4-zielbild-plan.md` (Phase 0, Go/No-Go-Gate). Ein Backlog-Item dazu wurde in Schritt 5 angelegt und auf Weisung wieder entfernt (s. Nachtrag in `docs/blood-step5-backlog.md`).

## Toolchain (dieses Sandbox)

- Blood: Release-Asset `blood-0.0.30-linux-x86_64.tar.gz` von `anomalyco/blood` (v0.0.30). SHA-256 der heruntergeladenen Datei: `634709a5df3dcea0b6922ad6d48c426cfe92987f1457c4a13e678ab4915cf1ab` — identisch zum `digest` desselben Assets in der GitHub-API (`releases/latest`, geprüft per `curl` + `sha256sum`). `blood --version` nach Entpacken nach `/tmp/opencode/blood-spike/toolchain`: `blood 0.0.30 (#b47e811c, store vintage #0a10e4f8)`. Hinweis: Der dokumentierte curl-Installpfad (`README.md:40`, `curl -fsSL https://blood-lang.org/install.sh | sh`) wurde **nicht** ausgeführt; verwendet wurde das per GitHub-API-Digest SHA-256-geprüfte Release-Asset derselben Version (keine Signaturprüfung dokumentiert — Digest und Download stammen vom selben Origin).
- Zuvor fehlten `clang`/`wasm-ld` (Befund Step 2). Installiert in dieser Sandbox: Debian Clang 19.1.7 + LLD 19.1.7 (`apt-get install -y clang lld`, `DEBIAN_FRONTEND=noninteractive`, `sudo -n`).
- `blood guide list`, `blood guide ffi` und (in der Nachprüfung) `blood guide perf`, `blood guide ui`, `blood guide std` laufen jetzt; anfänglich blockierte die Guide mit „untrusted owner or group/other-writable permissions" auf dem Extraktionsverzeichnis — behoben mit `chmod go-w` auf `/tmp/opencode/blood-spike` und `.../toolchain` (Befund dokumentiert, keine Aussage über den regulären Installer-Pfad).
- `blood pkg search decimal` → `decimal (early)  [pure]  exact decimal arithmetic for money  (blood pkg add decimal)` (Offline-Katalog, vgl. Schritt 2).

## Spike-Code

- Projekt: `/tmp/opencode/blood-spike/app` (`blood new`, danach `blood pkg add decimal` → `decimal 0.1.0 (c28f09053cb2)`; `package.lock` bindet exakt den Release-Commit `c28f0905…` aus Schritt 2).
- Die drei reinen Decimal-Kernels aus `technicals-wasm/src/kernels.rs:36-79` (Basis `8b6844484`: `ratio_oscillator`, `stochastic_k`, `williams_r`) sind in `main.blood` nachgebildet — **keine 1:1-Fehlerabbildung**: Rust mappt nur `checked_div`/`checked_add` auf `None` ⇒ 100 (`kernels.rs:40-46`), die folgenden Divisionen sind plain Operationen (Panic bei Overflow/Division durch 0); Blood fängt in `ratio_oscillator` alle Fehler der vier `checked_*`-Operationen per Catch-all zu 100 ab und propagiert Fehler bei Stochastic/Williams per `?`. Auf der geprüften Domain (z. B. `up >= 0`, Nenner > 0) ist das verhaltensgleich; außerhalb (z. B. Nenner 0) weicht es ab (Rust: Panic, Blood: 100).
- Zusätzlich das Geldbeispiel aus `pkg/decimal/README.md` (`mul_rounded(19.99, 3.500, 2, HalfEven)`, `allocate(100.00, [1,1,1], 2)`) und ein `parse_exact`-Test mit Scale 29 (28 Stellen + 1) als Fail-closed-Nachweis.

## Ausgeführte Kommandos und Ergebnisse

| Schritt | Kommando (Kurzform) | Ergebnis |
|---|---|---|
| Tests (VM, vor Clang-Installation) | `blood test --engine vm` | `ok … executed=5 passed=5` |
| Tests (nativ, nach Clang-Installation) | `blood test` | `ok … executed=5 passed=5` (Folgelauf: `cached=5`, gleiches Ergebnis) |
| Programm nativ | `blood run` und gebaute Binary direkt | Ausgabe unten, identisch |
| Build nativ | `blood build app.main -o spike-native` | `ok: built`, 194K |
| Build Wasm (exe) | `blood build app.main --target wasm32-unknown -o spike-unknown-exe.wasm` | `ok: built`, 91K |
| Build Wasm (cdylib) | `blood build app.main --target wasm32-unknown --emit cdylib …` | **Fehler:** `no @export functions found in 'app.main' for --cdylib/--staticlib` |
| Build + Lauf WASI | `blood build app.main --target wasm32-wasip1 -o spike-wasi.wasm` (100K), Lauf per Node-WASI (`node --experimental-wasi-unstable-preview1 run-wasi.mjs`) | Ausgabe identisch zu nativ (alle 20 Zeilen) |

Native Ausgabe (`blood run` = gebaute Binary = WASI-Lauf):

```
ratio(1,1)=50        ratio(3,1)=75       ratio(9,1)=90
ratio(1,4)=20        ratio(0,5)=0        ratio(5,0)=100
ratio(1,3)=24.999999999999999999999999998
stochastic(10,0,5)=50.0   stochastic(10,0,2.5)=25.00
stochastic(10,10,10)=50   stochastic(10,5,11)=100   stochastic(10,5,4)=0
williams(10,0,10)=0       williams(10,0,0)=-100
williams(10,0,5)=-50.0    williams(10,10,10)=-50
decimal_mul_rounded=69.96
share=33.34  share=33.33  share=33.33
```

## Paritätsvergleich

Referenz: Python-`Decimal` (60 Stellen) mit den Formeln aus `kernels.rs:36-79`, ausgeführt in dieser Sandbox. Das ist eine mathematische Nachrechnung der Rust-Formeln, **kein** Lauf des Rust-Codes; die Rust-seitigen Assertions stehen in `kernels.rs:152-231` (die dortige Toleranz `1e-24`, `kernels.rs:110`, gilt nur für den %K/%R-Drift-Check, `kernels.rs:213` — für `ratio_oscillator` gibt es in Rust keinen Toleranzwert, nur Bereichs-Assertions, `kernels.rs:154-188`; für den Spike wurde `<= 1e-24` als eigenes, so gekennzeichnetes Kriterium verwendet).

- 15 von 16 Vektoren: numerisch exakt gleich (`|diff| = 0` im Decimal-Wertvergleich). Die Scale-Darstellung wurde nicht mitgeprüft (z. B. flaches Stochastic: Blood `50` Scale 0 vs. Rust `dec!(50.0)` Scale 1, `kernels.rs:57`); das Python-Vergleichsskript liegt nicht als Datei im Spike-Ordner vor (nur `rerun.txt` mit der Blood-Ausgabe) und ist aus den Artefakten nicht reproduzierbar.
- `ratio(1,3)`: Blood `24.999999999999999999999999998` vs. exakt `25` ⇒ `|diff| = 2E-27`, innerhalb des im Spike selbst gesetzten Kriteriums `<= 1e-24` (Größenordnung der Rust-%K/%R-Drift-Toleranz, `kernels.rs:110,213` — kein Rust-Kriterium für diese Funktion). Ursache ist die doppelte 96-bit-Rundung (`checked_div`, dann `100/denom`) — im Rust-Code tritt dieselbe Form der Rundung auf (`kernels.rs:44`, plain `/`), der Rust-Test prüft diesen Fall nur über die Bereichs-Assertionen (`kernels.rs:175-187`), nicht auf exakte Gleichheit.
- Overflow-Vektor (MAX-Wert / `1e-28`) wird im Blood-Test per Assertion auf `100` geprüft und besteht; `parse_exact` mit Scale 29 wird abgelehnt (Catch-all zu `false`, Test auf `!ok`; der konkrete Fehlertyp wird im Spike nicht unterschieden).

## Go / No-Go je Slice

- **Kernels (`ratio_oscillator`, `stochastic_k`, `williams_r`): Bedingtes GO nur für diese drei Funktionen** — auf den geprüften Vektoren numerisch reproduziert gegen die Python-Nachrechnung (nicht gegen kompilierten Rust-Code), nativ und als Wasm-`exe` gebaut, als WASI-`exe` ausgeführt; `ratio(1,3)` nur innerhalb des gesetzten Spike-Kriteriums `<= 1e-24`. Keine Laufzeitmessung gegen Rust und keine Größen-/Tempo-Aussage für das Gesamtmodul (194K/91K/100K sind die Spike-Binary mit 3 Funktionen, nicht das Modul aus Schritt 1 mit 19.531 Zeilen); Browser-Wasm ist 1 Thread (`docs/guide/ffi.md:57`), also kein Parallelitätsgewinn gegenüber dem heutigen Worker. Kein GO für das Gesamtmodul: `src/rule/` (Rule-Engine), größere Kernels und die cdylib/`@export`-Einbindung in den JS-Worker-Host sind ungetestet (cdylib-Build scheitert ohne `@export`-Funktionen, s. o.).
- **`pkg/decimal` Geldarithmetik (innerhalb der Grenzen): GO nur als Baustein-Nachweis; Phase-0-Punkt 2 aus Schritt 4 (Gegenprobe gegen bestehende Cachy-TS-Erwartungswerte) wurde nicht ausgeführt** — die Werte stammen aus den `pkg/decimal`-README-Beispielen (`mul_rounded` HalfEven `69.96`, Penny-Allocation `33.34/33.33/33.33`); **No-Go per Design außerhalb der Grenzen** (Scale > 28 / > 96-bit wird beim strengen Parsen abgelehnt). Ob die heute von Cachy genutzten Skalen darin liegen, ist die offene Skalen-Inventur aus D2 (Schritt 4) — der Spike beweist sie nicht.
- **Crypto/Signierung: kein Ergebnis (nicht Teil des Spikes)** — unverändert durch das Geld-Gate aus Schritt 3 blockiert (pre-alpha/unauditiert). Der Spike enthält bewusst keine Signierung.

## Wo Blood in Cachy sinnvoll ist (nur aus diesem Spike belegt)

Belegt sinnvoll ist allein dieser Kernel-Slice innerhalb der `ersetzen`-Kategorie (Schritt 3): die drei geprüften Decimal-Kernels laufen nativ und als Wasm-`exe` aus einer Blood-Quelle. Für das Gesamtmodul (`rule/`, größere Kernels, cdylib-Host) ist nichts belegt. Alles andere bleibt Planungsannahme aus Schritt 4, bis künftige, separat freigegebene Arbeiten ihre eigenen Nachweise liefern.

## Abschluss

Schritt 6 von 6 dokumentiert — Inventur abgeschlossen. Offen bleiben die Entscheidungspunkte D1–D5 aus `docs/blood-step4-zielbild-plan.md`. Die in Schritt 5 angelegten Backlog-Items wurden auf Weisung wieder entfernt (kein Merge, kein Push in dieser Inventur); neue Items entstehen erst nach Klärung des Hintergrunds und ausdrücklicher Freigabe.
