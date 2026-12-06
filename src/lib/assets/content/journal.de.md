## Das Trading-Journal: Dein Kompass für konstantes Wachstum

Trading ist kein Glücksspiel – es ist ein Geschäft. Und jedes erfolgreiche Geschäft benötigt eine präzise Buchhaltung und Analyse. Dein Trading-Journal ist mehr als nur eine Liste von Transaktionen; es ist der Schlüssel, um dein Verhalten zu verstehen, deine Strategie zu optimieren und vom Amateur zum Profi aufzusteigen.

Diese Anleitung erklärt dir **jedes einzelne Feature** und **jedes Diagramm** im Detail – von der Grundbedienung bis zu fortgeschrittenen Deep Dive Analysen.

---

### Inhaltsverzeichnis

1. [Die Philosophie: Plan & Execute](#philosophie)
2. [Erste Schritte](#erste-schritte)
   - [Journal-Übersicht & Navigation](#journal-uebersicht)
   - [Datenmanagement](#datenmanagement)
   - [Filter & Suchfunktionen](#filter-suchfunktionen)
   - [Tags & Notizen System](#tags-notizen)
   - [Pivot-Modus](#pivot-modus)
   - [Bot-Track-Record](#bot-track-record)
3. [Performance Dashboard](#performance-dashboard)
   - [Performance Tab](#perf-tab)
   - [Quality Tab](#quality-tab)
   - [Direction Tab](#direction-tab)
   - [Discipline Tab](#discipline-tab)
   - [Costs Tab](#costs-tab)
4. [Deep Dive Analysen](#deep-dive)
   - [Forecast](#dd-forecast)
   - [Performance](#dd-performance)
   - [Leakage](#dd-leakage)
   - [Time](#dd-time)
   - [Execution](#dd-execution)
   - [Risk](#dd-risk)
   - [Market](#dd-market)
   - [Behavior](#dd-behavior)
   - [Strategies](#dd-strategies)
   - [System Quality](#dd-quality)
5. [Formeln & Berechnungen](#formeln)
6. [Best Practices & Tipps](#best-practices)

---

<a id="philosophie"></a>

### Die Philosophie: Plan & Execute

Erfolgreiches Trading basiert auf einem wiederholbaren Prozess. Der **Calculator** und das **Journal** arbeiten Hand in Hand:

1. **Planen (Calculator):** Du definierst VOR dem Trade dein Risiko. Wo ist der Entry? Wo ist der Stop-Loss? Wie viel % deines Kapitals riskierst du?
   - _Der Calculator stellt sicher, dass du nie blind in einen Trade gehst._

2. **Ausführen (Broker):** Du setzt den Trade basierend auf den berechneten Werten um.

3. **Dokumentieren (Journal):** Sobald der Trade beendet ist (automatisch via API oder manuell), landet er im Journal.
   - _Hier beginnt die eigentliche Arbeit: Die Analyse._

4. **Optimieren:** Du nutzt die Analysen und Charts, um Muster zu erkennen. Verlierst du oft am Freitag? Sind deine Longs profitabler als Shorts? Welche Strategie funktioniert?

---

<a id="erste-schritte"></a>

## Erste Schritte

<a id="journal-uebersicht"></a>

### Journal-Übersicht & Navigation

Das Journal hat vier Hauptansichten:

1. **Übersicht:** Charts und Dashboards — das Performance Dashboard mit 5 Tabs (Performance, Quality, Direction, Discipline, Costs).
2. **Trades-Tabelle:** Zeigt alle deine Trades in einer detaillierten Übersicht mit Filter- und Sortierfunktionen.
3. **Deep Dive:** 10 spezialisierte Analyse-Tabs (unten beschrieben).
4. **Bot-Bilanz:** Eine Karte pro Bot, getrennt von der Trades-Tabelle (unten beschrieben).

<a id="datenmanagement"></a>

### Datenmanagement

**Datenquellen:**

- **Sync (Bitunix):** Holt automatisch deine Trade-Historie vom Broker. PnL, Gebühren und Funding werden exakt übernommen. Nutze den "Sync Bitunix"-Button, um neue Trades abzurufen (automatischer Sync nur für Bitunix). Syncing erfordert Pro; ohne Pro bleibt der Button deaktiviert.

- **CSV Import:** Importiere Trades aus anderen Quellen oder Backup-Dateien. Achte auf das richtige Format.

- **CSV Export:** Deine Daten gehören dir! Nutze den Export für Journal-Analysen in Excel. Für ein vollständiges Backup von Einstellungen, Journal und Presets nutze Backup erstellen in den Einstellungen (JSON, optional verschlüsselt).

- **Verschlüsselte Backups:** Beim Export über die Einstellungen kannst du optional ein Passwort setzen, um deine Trading-Historie und API-Schlüssel mit AES-256-Verschlüsselung (AES-GCM) zu schützen. Dies ist besonders wichtig, wenn du Backups in der Cloud speicherst.

- **Screenshots:** Lade Chart-Screenshots für jeden Trade hoch (erfordert deinen ImgBB-API-Schlüssel unter Einstellungen → Verbindungen). Ein Bild sagt mehr als 1000 Zahlen – speichere Setup und Ausführung visuell.

<a id="filter-suchfunktionen"></a>

### Filter & Suchfunktionen

Die Toolbar über der Tabelle bietet mehrere Filter:

- **Suchfeld:** Freitextsuche über Notizen und Tags (z.B. "Breakout")
- **Symbol-Filter:** Dropdown der im Journal vorhandenen Symbole (z.B. "BTC")
- **Status-Filter:** Zeige nur Won, Lost oder Open Trades
- **Tag-Filter:** Tabelle auf einen Tag eingrenzen, wenn deine Trades Tags tragen
- **Datums-Filter:** Von/Bis für zeitliche Eingrenzung, plus Schnellwahl (Heute, Woche, Monat, 30 Tage, YTD, Alle)
- **Origin- & Bot-Filter:** Alle Trades, nur Bots, nur manuelle, und ein bestimmter Bot (siehe Bot-Track-Record)
- **Live / Paper / Alle:** Zwischen echten Trades, simulierten Paper-Trades oder beiden wechseln
- **Pivot-Modus:** Gruppiert die Tabelle nach Symbol
- **Spalten-Einstellungen:** Zahnrad-Icon: sichtbare Spalten wählen

<a id="tags-notizen"></a>

### Tags & Notizen System

**Tags sind dein mächtigstes Werkzeug für qualitative Analyse!**

**Wie verwenden:**

- Nutze Tags für **Strategien:** `Breakout`, `SFP`, `Trendline`, `Support/Resistance`, `News`
- Nutze Tags für **Fehler:** `FOMO`, `Revenge`, `FatFinger`, `TooEarly`, `TooLate`
- Nutze Tags für **Setup-Typen:** `LongSetup`, `ShortSetup`, `Scalp`, `Swing`

**Warum wichtig:**
Später im **Deep Dive → Strategies** kannst du exakt sehen, welche Strategie Geld druckt und welche Geld verbrennt. Die Strategie-Analyse setzt Tags voraus!

**Notizen:**
Schreibe kurze Notizen zu jedem Trade: Was war der Plan? Wie hast du dich gefühlt? Was lief gut/schlecht?

<a id="pivot-modus"></a>

### Pivot-Modus

**Was ist das?**
Gruppiert alle Trades nach Symbolen und zeigt aggregierte Statistiken.

**Was sehe ich?**

- Symbol (Klick auf eine Zeile klappt ihre Trades auf)
- Anzahl Trades
- Gesamt PnL pro Symbol

**Wozu nutzen?**
Erkenne sofort, mit welchen Assets du harmonierst und welche Coins dein Konto vernichten. Fokussiere dich auf profitable Symbole!

<a id="bot-track-record"></a>

### Bot-Track-Record

Im Tab **Bot-Bilanz** fasst eine Karte pro Bot zusammen, was die Exits des Bots selbst eingebracht haben: Trades, Win Rate, Avg R, Expectancy, Max Drawdown, Gesamt PnL, durchschnittliche Haltedauer und eine Equity-Sparkline. Grid-Bots zeigen zusätzlich Unrealized PnL und Mark-to-Market-Equity. Klick auf eine Karte öffnet die Trades-Tabelle, gefiltert auf genau diesen Bot; erneuter Klick (oder "Alle Trades anzeigen") hebt den Filter auf. Ein Versions-Badge erscheint, wenn ein Bot mit mehr als einer Strategie-Version gehandelt hat. Eine gelöschte Regel behält ihren Record und wird als "gelöscht" markiert.

Trades, die vor der Attribution geschlossen wurden, tragen keine Bot-Zuordnung: Sie bleiben aus jedem Bot-Record draußen und werden in einem Hinweis unter den Karten gezählt.

---

<a id="performance-dashboard"></a>

## Performance Dashboard

Das Performance Dashboard bietet 5 spezialisierte Ansichten. Wähle oben in der Button-Leiste zwischen den Tabs.

> **Legende (gilt für alle Charts unten):** Beträge in Kontowährung ($), sofern nicht anders beschriftet. Zeit-X-Achsen zeigen je Titel Datum, Stunden (0–23) oder Trade-Nummern. Grün = Gewinn, Rot = Verlust. Balken zeigen Summen oder Schnitte pro Gruppe, Linien den Verlauf; Punktgröße (wo vorhanden) = Positionsgröße.

<a id="perf-tab"></a>

### 1. Performance Tab

Dieser Tab fasst die Kontogesundheit zusammen: Equity Curve, Drawdown, Monthly PnL.

#### 📈 Equity Curve (Kapitalverlauf)

**Was zeigt es?**
Die Entwicklung deines Kapitals über die Zeit. Jeder Trade verändert die Kurve nach oben (Gewinn) oder unten (Verlust).

**Interpretation:**

- **Idealkurve:** Glatt von links unten nach rechts oben → Konstantes Wachstum
- **Starke Zacken:** Inkonsistentes Risikomanagement oder zu große Position Sizes
- **Seitwärts-Phasen:** Breakeven-Perioden, kein Fortschritt
- **Starke Abwärtsbewegung:** Drawdown-Phase, Analyse dringend erforderlich!

**Handlungsempfehlungen:**

- Bei starken Zacken: Reduziere Position Size
- Bei Seitwärtsbewegung: Pausiere und analysiere deine Strategie
- Bei Drawdown: STOPP! Gehe zurück zum Demokonto oder pausiere

#### 📉 Drawdown Chart

**Was zeigt es?**
Wie weit bist du vom bisherigen Höchststand entfernt? Der Drawdown ist der „Schmerz-Indikator", in Kontowährung ($) unter dem Höchststand deines kumulierten PnL (0 = neues All-Time High).

**Interpretation:**

- **0:** Auf All-Time High
- **Kleine negative Werte:** Gesund, normale Schwankungen
- **Moderate Korrektur:** Beobachten und ins Verhältnis zur Kontogröße setzen
- **Große negative Werte:** Kritisch! Strategie überprüfen
- **Tiefer als ~25% deines Kapitals:** ALARM! Sofort pausieren und Fehleranalyse

**Wichtig zu verstehen:**
Ein 50% Drawdown benötigt 100% Gewinn zum Ausgleich! Halte Drawdowns klein.

**Formel:**

```
Drawdown = Aktueller kumulierter PnL - kumulierter PnL des All-Time-High
```

(negativ oder null, in Kontowährung)

#### 📊 Monthly PnL (Monatlicher Gewinn/Verlust)

**Was zeigt es?**
Deine Konsistenz über Monate hinweg. Jeder Balken = ein Monat, grün = Gewinn, rot = Verlust.

**Interpretation:**

- **Viele grüne Balken:** Konsistent profitabel ✅
- **Gemischt grün/rot:** Inkonsistent, Verbesserungsbedarf
- **Rote Balken größer als grüne:** Nicht profitabel langfristig ❌

**Handlungsempfehlungen:**

- Ziel: Mindestens 60% grüne Monate
- Analysiere rote Monate genau: Was lief anders?

---

<a id="quality-tab"></a>

### 2. Quality Tab

Dieser Tab zeigt die **Qualität deiner Trades** und wichtige Kennzahlen.

#### 🎯 Win Rate Chart

**Was zeigt es?**
Den Anteil deiner geschlossenen Trades, die als Gewinn, Verlust oder Breakeven endeten, jeweils getrennt nach Long und Short, als Doughnut. Eine gleitende Win-Rate-Kurve über die Zeit findest du im Deep Dive unter Performance.

**Interpretation:**

- **> 50%:** Über Breakeven (bei 1:1 RR)
- **40-50%:** OK, wenn dein RR > 1:2 ist
- **< 40%:** Kritisch, außer du hast sehr hohes RR (> 1:3)

**Wichtig:**
Du brauchst KEINE 90% Win Rate! Mit gutem Risk/Reward reichen 30-40%.

#### 📋 Trading Stats (Statistik-Box)

**Was zeigt es?**
Zentrale Kennzahlen deiner Trading-Performance in einer kompakten Übersicht.

**Metriken:**

Die Statistik-Box über den fünf Tabs zeigt:

1. **Total P/L**
   - Netto-Ergebnis der Trades im aktuellen Filter
   - Grün bei positiv, Rot bei negativ

2. **Win Rate** (Gewinnrate)
   - Prozentsatz gewonnener Trades
   - Grün wenn ≥ 50%, neutral wenn < 50%
   - Formel: `(Gewinn-Trades / Gesamt-Trades) × 100`

3. **Profit Factor** (PF)
   - Verhältnis Bruttogewinn zu Bruttoverlust
   - Grün wenn ≥ 1.5, darunter neutral
   - **> 1.0** = Profitabel
   - **> 1.5** = Solides System
   - **> 2.0** = Exzellentes System
   - Formel: `Bruttogewinn / |Bruttoverlust|`

4. **Total Trades**
   - Anzahl geschlossener Trades im Filter

5. **Avg R/R**
   - Durchschnittlicher R-Multiple deiner Trades (siehe Formeln)
   - Grün wenn ≥ 1R, neutral darunter

6. **Max Drawdown**
   - Tiefster Peak-to-Trough-Verlust deines kumulierten PnL, in Kontowährung

Expectancy, Avg W/L und die Long/Short-Win-Rate stehen in der Statistik-Kachel des Direction Tabs.

**Handlungsempfehlungen:**

- PF < 1.0: System verliert Geld → Analyse dringend!
- PF 1.0-1.5: System funktioniert, aber Optimierungsbedarf
- PF > 2.0: Exzellent, weiter so!

---

<a id="direction-tab"></a>

### 3. Direction Tab

Dieser Tab zeigt deine Performance in **Long vs. Short** Trades.

#### 📊 Long vs Short Bar Chart

**Was zeigt es?**
Vergleich der PnL zwischen Long- und Short-Positionen. Balkenhöhe = Gesamt-PnL.

**Interpretation:**

- **Stark unterschiedlich:** Du hast einen Bias (einseitige Stärke)
- **Einer stark negativ:** Vermeide diese Richtung oder arbeite daran

**Handlungsempfehlungen:**

- Fokussiere dich auf deine stärkere Seite
- Oder trainiere gezielt die schwächere Seite im Demo

#### 📈 Long vs Short Evolution

**Was zeigt es?**
Kumulativer PnL von Longs vs. Shorts über die Zeit, eine Linie pro Richtung.

**Interpretation:**

- Welche Linie steigt stärker? → Deine profitable Richtung
- Divergenz der Linien = Unterschiedliche Performance

#### 📋 Trading Stats (Direction)

Zeigt zusätzliche Statistiken in einer Kachel:

- Win Rate
- Profit Factor
- Expectancy
- Avg W/L (durchschnittlicher Gewinn vs. durchschnittlicher Verlust)
- Win Rate getrennt nach Long und Short

#### 🏆 Top / Bottom Symbole

- **Top 5 Symbole:** Die 5 profitabelsten Handelspaare.
- **Bottom 5 Symbole:** Die 5 Handelspaare mit den größten Verlusten.

---

<a id="discipline-tab"></a>

### 4. Discipline Tab

Dieser Tab prüft deine **Disziplin und Konsistenz**.

#### ⏰ Hourly PnL (Stündliche Performance)

**Was zeigt es?**
Deine Performance aufgeschlüsselt nach Tageszeit (0-23 Uhr).

**Interpretation:**

- **Profitable Stunden:** Die beste Zeit zum Traden
- **Verlust-Stunden:** NICHT zu dieser Zeit traden!

**Beispiel:**
Wenn du zwischen 12:00-14:00 Uhr konstant Geld verlierst (Mittagspause, geringe Volatilität), dann trade NICHT in dieser Zeit!

**Handlungsempfehlungen:**

- Identifiziere deine profitablen Stunden
- Vermeide systematische Verlust-Zeiten
- Passe deinen Trading-Plan an deine besten Zeiten an

#### 📊 Risk Consistency (Risiko-Konsistenz)

**Was zeigt es?**
Wie konsistent ist deine Position Size / dein Risiko pro Trade? Verteilung der Risiko-Levels — idealerweise ähnliches Risiko über alle Trades.

**Interpretation:**

- **Gleichmäßige Balken:** Konsistent ✅
- **Starke Ausreißer:** Inkonsistent, emotionales Trading ❌

**Handlungsempfehlungen:**

- Nutze den Calculator für JEDEN Trade
- Halte dein Risiko konstant (z.B. immer 1% oder 2%)

#### 🔥 Streak Statistics (Serien-Statistik)

**Was zeigt es?**
Zwei Boxen:

1. **Longest Win Streak:** Längste Gewinnserie
2. **Longest Loss Streak:** Längste Verlustserie

**Interpretation:**

- **Lange Win Streak:** Gefahr von Overconfidence (Übermut)
- **Lange Loss Streak:** Gefahr von Revenge Trading (Rache-Trades)

**Psychologische Bedeutung:**
Nach einer langen Gewinnserie neigen Trader zu Übermut → größere Positionen, schlechtere Setups.
Nach einer Verlustserie neigen Trader zu Tilt → Rache-Trades, impulsives Handeln.

**Handlungsempfehlungen:**

- Kenne deine Statistik!
- Nach 5+ Gewinnen in Folge: Extra vorsichtig sein
- Nach 3+ Verlusten in Folge: Pause machen, nicht forcieren

---

<a id="costs-tab"></a>

### 5. Costs Tab

Dieser Tab zeigt alle **Kosten und Gebühren** deines Tradings.

#### 💰 Gross vs Net PnL (Brutto vs. Netto)

**Was zeigt es?**
Vergleich zwischen:

- **Gross PnL:** Gewinn VOR Gebühren
- **Net PnL:** Gewinn NACH Gebühren

Zwei Balken nebeneinander; die Differenz = Gebühren.

**Interpretation:**

- **Große Differenz:** Hohe Gebührenbelastung
- **Kleine Differenz:** Effizientes Trading

**Handlungsempfehlungen:**

- Wenn Gebühren > 10% des Gross PnL: Reduziere Trading-Frequenz
- Prüfe Broker-Gebühren und VIP-Rabatte

#### 📈 Cumulative Fees (Kumulative Gebühren)

**Was zeigt es?**
Wie viel Gebühren du über die Zeit insgesamt bezahlt hast. Die Linie steigt kontinuierlich mit den Gebühren.

**Interpretation:**

- Zeigt die "versteckten Kosten" deines Tradings
- Steilere Kurve = Mehr Trades / Höhere Gebühren

**Beispiel:**
Wenn du nach 100 Trades 500$ Gebühren bezahlt hast, aber nur 400$ Gewinn gemacht hast → Die Gebühren fressen deinen Profit!

#### 🍰 Fee Breakdown (Gebühren-Aufschlüsselung)

**Was zeigt es?**
Doughnut-Chart mit Aufteilung der Gebührenarten, als prozentuale Verteilung:

- Trading Fees (Öffnungs-/Schließungsgebühren)
- Funding Fees (bei Overnight-Positionen)

**Interpretation:**

- **Hohe Funding Fees:** Du hältst Positionen zu lange overnight
- **Hohe Trading Fees:** Zu viel Overtrading (zu viele Trades)

**Handlungsempfehlungen:**

- Bei hohen Funding Fees: Schließe mehr Positionen vor Funding-Zeit
- Bei hohen Trading Fees: Reduziere Anzahl der Trades, fokussiere auf Quality statt Quantity

---

<a id="deep-dive"></a>

## Deep Dive Analysen

Die Deep Dive Analysen sind für fortgeschrittene Trader und ohne Pro-Plan verfügbar. Hier geht es in die Tiefe deiner Performance. Sie analysieren die Auswahl des Live-/Paper-/Alle-Schalters; im Paper-Modus weist ein Banner darauf hin, dass die Fills simuliert sind, und im Alle-Modus ein Hinweis darauf, dass die Analyse nur echte Trades zeigt. Achsen, Farben und Einheiten folgen der Legende oben.

<a id="dd-forecast"></a>

### 1. Forecast - Zukunftsprognose

#### 🔮 Monte Carlo Simulation

**Was zeigt es?**
Eine statistische Prognose, wie dein Konto sich in Zukunft entwickeln könnte, basierend auf deiner bisherigen Performance. Drei Kegel-Linien — 90. Perzentil (Best), Median, 10. Perzentil (Worst) — plus Sample-Pfade.

**Interpretation:**

- **Fächerförmige Linien:** Je weiter in der Zukunft, desto unsicherer
- **Median-Linie:** Wahrscheinlichste Entwicklung
- **Obere Grenze (90. Perzentil):** Optimistisches Szenario
- **Untere Grenze (10. Perzentil):** Pessimistisches Szenario

**Handlungsempfehlungen:**

- Nutze dies für realistische Erwartungen
- Plane dein Risiko basierend auf Worst-Case-Szenarien
- Mindestens 5 Trades erforderlich für Berechnung

---

<a id="dd-performance"></a>

### 2. Performance - Entwicklung der Kennzahlen

Dieser Tab zeigt, wie sich deine wichtigsten Metriken über die Zeit entwickeln (rolling/gleitend).

#### 📊 Rolling Win Rate

**Was zeigt es?**
Deine Win Rate über eine gleitende Periode (z.B. letzte 20 Trades), als gleitender Durchschnitt.

**Interpretation:**

- **Steigend:** Du wirst besser! ✅
- **Fallend:** Verschlechterung, Analyse nötig ❌
- **Stabil:** Konsistent

**Handlungsempfehlungen:**

- Bei fallender Tendenz: Zurück zu Basics, evtl. Demo-Trading
- Bei steigender Tendenz: System funktioniert, weiter so

#### 📊 Rolling Profit Factor

**Was zeigt es?**
Dein Profit Factor über eine gleitende Periode.

**Interpretation:**

- **Linie über 1.5:** Exzellent
- **Linie zwischen 1.0 - 1.5:** Solide
- **Linie unter 1.0:** System verliert Geld

**Rolling-Kennzahlen brauchen mindestens 20 Trades.**

---

<a id="dd-leakage"></a>

### 3. Leakage - Gewinnlecks aufdecken

Dieser Tab zeigt dir, wo du Geld verlierst ("Leakage" = Lecks in deinem Profit).

#### 💧 Profit Retention Waterfall

**Was zeigt es?**
Ein Wasserfall-Diagramm, das zeigt, wie dein Gross PnL durch verschiedene Faktoren reduziert wird:

1. Gross PnL (Brutto-Gewinn)
2. - Trading Fees
3. - Funding Fees
4. = Net PnL (Netto-Gewinn)

**Wie lesen?**

- Balken zeigen einzelne "Stufen" von Gross zu Net
- Rote Balken = Abzüge
- Grüner Endbalken = Was übrig bleibt

**Interpretation:**

- Große "Stufen" nach unten = Große Gewinnlecks
- Idealerweise sollten Fees klein sein im Vergleich zum Gross PnL

#### 🏷️ Strategy Leakage

**Was zeigt es?**
Welche Strategien (Tags) die größten Verluste verursachen. Horizontale Balken pro Tag; Länge = Verlust in $.

**Interpretation:**

- Tags mit großen roten Balken = Problem-Strategien
- Diese Strategien kosten dich Geld!

**Handlungsempfehlungen:**

- Identifiziere die Verlust-Strategien
- Entweder komplett vermeiden oder grundlegend überarbeiten
- Fokussiere dich auf profitable Tags

#### ⏰ Time Leakage (Worst Hours)

**Was zeigt es?**
Die Stunden, in denen du am meisten Geld verlierst.

**Wie lesen?**

- Ähnlich wie Hourly PnL, aber nur die Verlust-Stunden

**Handlungsempfehlungen:**

- Trade NICHT zu diesen Zeiten!
- Erkenne Muster (z.B. Müdigkeit, schlechte Marktbedingungen)

---

<a id="dd-time"></a>

### 4. Time - Zeitanalyse

Wann bist du am besten? Dieser Tab analysiert Zeit-bezogene Muster.

#### 📅 Calendar Heat Map

Eine Kalenderansicht, in der jeder Tag nach dem PnL dieses Tages eingefärbt ist: Grüne Tage = Gewinn, rote Tage = Verlust, Farbintensität = Betrag, grau/weiß = keine Trades. Jahres-Pills wechseln das angezeigte Jahr; ein Klick auf einen Tag filtert das Journal auf dieses Datum. Zeigt Wochen- oder Monatsmuster.

#### 🗓️ Confluence Matrix

Ein Wochentag-×-Stunde-Raster: Zeilen sind Montag bis Sonntag, Spalten 0-23 Uhr. Zellfarbe und -intensität kodieren den PnL aller Trades, die in diesem Slot geschlossen wurden, die Zahl in einer Zelle ist die Trade-Anzahl, und Hover zeigt Tag, Stunde, PnL und Trade-Anzahl exakt.

Deine Performance nach Tagesstunde findest du im Discipline Tab des Performance Dashboards.

---

<a id="dd-execution"></a>

### 5. Execution - Effizienz der Ausführung

Dieser Tab zeigt, wie sauber du ein- und aussteigst.

#### 🎯 Execution Efficiency (MFE vs MAE)

**Was zeigt es?**
Ein Streudiagramm zum Exit-Timing. X-Achse: MAE (Max Pain — wie weit der Trade gegen dich lief), Y-Achse: MFE (Max Gain — wie weit er für dich lief). Oben links ist ideal (Sniper-Entry: wenig Schmerz, großer Gewinn).

#### 🍩 6-Segment-Verteilung

**Was zeigt es?**
Detaillierte Aufschlüsselung von Gewinnen, Verlusten und Breakevens, getrennt nach Long und Short.

---

<a id="dd-risk"></a>

### 6. Risk - Risikomanagement

#### 📊 R-Multiple Distribution

**Was zeigt es?**
Wie oft triffst du 1R, 2R, 3R, etc.? Balken = Häufigkeit pro R-Multiple.

**Was ist R-Multiple?**

```
R-Multiple = Realized PnL / Initial Risk
```

**Beispiel:**

- Risiko: 100$, Gewinn: 200$ → 2R
- Risiko: 100$, Verlust: 100$ → -1R

**Interpretation:**

- **Viele Balken bei 2R, 3R:** Du lässt Gewinner laufen ✅
- **Meiste Balken bei -1R:** Du schneidest Verlierer beim SL ✅
- **Balken bei -2R, -3R:** Du lässt Verluste eskalieren ❌

**Profi-Tipp:**
Du brauchst keine 90% Win Rate! Wenn du oft 3R gewinnst, reicht eine Win Rate von 30%, um sehr profitabel zu sein.

**Beispiel-Rechnung:**

- 30% Win Rate, 3R durchschnittlicher Gewinn, 1R durchschnittlicher Verlust:
  - 10 Trades: 3 Gewinner (3 × 3R = 9R), 7 Verlierer (7 × -1R = -7R)
  - **Gesamt: +2R** → Profitabel! ✅

#### 💰 Risk vs. Realized PnL

**Was zeigt es?**
Scatter Plot: Korreliert dein Risiko mit dem Ergebnis? Jeder Punkt = ein Trade (initiales Risiko vs. realisierter PnL).

**Interpretation:**

- **Idealbild:** Bei höherem Risiko auch höhere Gewinne (Punkte oben rechts)
- **Problem:** Bei hohem Risiko oft Verluste → Reduziere Position Size!

**Handlungsempfehlungen:**

- Wenn viele rote Punkte bei hohem Risiko: Gehe zurück zu kleinem Risiko (0.5% - 1%)
- Erhöhe Risiko nur, wenn du konsistent profitabel bist

---

<a id="dd-market"></a>

### 7. Market - Marktbedingungen

Dieser Tab analysiert deine Performance über Volatilitätsregime und Hebel.

**Was zeigt es?**

- **ATR-Volatilität:** PnL gruppiert in Niedrig-, Normal- und Hoch-Volatilität (ATR beim Entry).
- **Leverage-Verteilung:** Wie oft du welchen Hebel gehandelt hast.
- **Asset Bubble:** Eine Blase pro Symbol; X-Achse = Win Rate, Y-Achse = PnL, Blasengröße = Trade-Anzahl.

**Interpretation:**

- Finde heraus, in welchem Volatilitätsregime du am besten bist
- Prüfe, ob hoher Hebel mit schlechteren Ergebnissen einhergeht

---

<a id="dd-behavior"></a>

### 8. Behavior - Disziplin & Mentales Spiel

#### 🔥 Streak Analysis (Detailliert)

**Was zeigt es?**
Erweiterte Analyse deiner Gewinn- und Verlustserien, als Balken oder Linien dargestellt (Länge = Serienlänge).

**Psychologische Bedeutung:**

**Nach langer Gewinnserie:**

- Gefahr: Overconfidence (Übermut)
- Symptome: Größere Positionen, schlechtere Setups akzeptieren
- Gegenmaßnahme: Nach 5+ Gewinnen in Folge → Extra kritisch bei Setups sein

**Nach langer Verlustserie:**

- Gefahr: Tilt / Revenge Trading
- Symptome: Impulsive Trades, Rache-Mentalität, Regeln brechen
- Gegenmaßnahme: Nach 3+ Verlusten → 24h Pause, Demo-Trading

**Handlungsempfehlungen:**

- Definiere eine "Max Loss Streak" (z.B. 3) → Nach 3 Verlusten: Pause!
- Definiere eine "Win Streak Vorsicht" (z.B. 5) → Nach 5 Gewinnen: Extra vorsichtig!

---

<a id="dd-strategies"></a>

### 9. Strategies - Strategie-Performance

Dieser Tab bewertet deine getaggten Strategien.

#### 📈 Strategy Evolution

**Was zeigt es?**
Kumulierter PnL pro Tag über die Zeit, eine Linie pro Tag (deine fünf meistgehandelten Tags). Eine steigende Linie heißt, die Strategie wächst; eine flache oder fallende heißt, sie tut es nicht.

#### 🏷️ Tag-based PnL

**Was zeigt es?**
Die Performance jeder Strategie, die du via Tags markiert hast. Balken pro Tag, grün (profitabel) oder rot (verlustreich).

**Interpretation:**

- **Lange grüne Balken:** Diese Strategie druckt Geld! Trade mehr davon.
- **Rote Balken:** Diese Strategie verbrennt Geld! Entweder eliminieren oder fundamental überarbeiten.

**Beispiel:**

- Tag "Breakout": +500$ → Funktioniert! ✅
- Tag "Reversal": -300$ → Funktioniert NICHT! ❌
- **Aktion:** Fokus auf Breakouts, vermeide Reversals.

#### 🏆 Most Profitable Strategy

**Was zeigt es?**
Den Tag mit dem höchsten Gesamt-PnL und seinen PnL in Dollar.

**Warum ist das extrem wertvoll?**
Die Strategie-Auswertung gruppiert nach Tags: Mit Tags siehst du schwarz auf weiß, was funktioniert!

**Handlungsempfehlungen:**

- Verwirf Tags, die dauerhaft verlieren
- Fokussiere dich auf deine profitabelsten Tags

---

<a id="dd-quality"></a>

### 10. System Quality - Statistische Systembewertung

#### 📊 Rolling-SQN-Kurve

**Was zeigt es?**
Die System Quality Number über deine Trade-Historie aufgetragen.

**Wie lesen?**

- **Y-Achse:** SQN-Wert (`SQN = (√Anzahl Trades × Durchschnitt R-Multiple) / Standardabweichung R-Multiple`)
- Schlecht unter 1.6, durchschnittlich ab 1.6, gut ab 2.0, exzellent ab 2.5.

**Hinweis:** Die Rolling-Kurve startet ab 20 Trades (ihrem Fenster). Die aktuelle SQN-Kachel braucht mindestens 30 Trades; mit weniger bleibt sie ausgeblendet.

---

<a id="formeln"></a>

## Formeln & Berechnungen

Das Journal nutzt präzise mathematische Formeln für alle KPIs.

### 1. Profit Factor (PF)

Das Verhältnis von Bruttogewinn zu Bruttoverlust.

$$
\text{Profit Factor} = \frac{\sum \text{Gross Profit}}{\sum |\text{Gross Loss}|}
$$

**Interpretation:**

- **> 1.0:** Profitabel
- **> 1.5:** Solides System
- **> 2.0:** Exzellentes System

---

### 2. Expectancy (Erwartungswert)

Durchschnittlicher Gewinn pro Trade in Dollar.

$$
E = (\text{Win Rate} \times \text{Avg Win}) - (\text{Loss Rate} \times \text{Avg Loss})
$$

**Beispiel:**

- Win Rate: 50%, Avg Win: $100
- Loss Rate: 50%, Avg Loss: $50
- Expectancy: (0.5 × 100) - (0.5 × 50) = 50 - 25 = **$25 pro Trade**

---

### 3. R-Multiple

Das Ergebnis eines Trades im Verhältnis zum initialen Risiko.

$$
R = \frac{\text{Realized PnL}}{\text{Initial Risk Amount}}
$$

**Beispiel:**

- Risiko: $100 (Distanz Entry zu SL)
- Gewinn: $300
- R-Multiple: 300 / 100 = **3R**

Dies macht Trades mit unterschiedlichen Kontogrößen vergleichbar!

---

### 4. Average R/R (Durchschnittlicher R-Multiple)

Der mittlere R-Multiple über deine Trades mit definiertem Risiko. Die UI beschriftet ihn als "Avg R/R".

$$
\text{Avg R/R} = \frac{1}{N}\sum_{i=1}^{N} R_i \quad\text{mit}\quad R_i = \frac{\text{Realized PnL}_i}{\text{Initial Risk}_i}
$$

**Beispiel:**

- Drei Trades: +3R, -1R, +1R
- Avg R/R: (3 - 1 + 1) / 3 = **1R**

---

### 5. Win Rate

Prozentsatz gewonnener Trades.

$$
\text{Win Rate} = \frac{\text{Anzahl Gewinn-Trades}}{\text{Gesamt-Trades}} \times 100
$$

---

### 6. System Quality Number (SQN)

Ein statistisches Maß für die Qualität eines Trading-Systems.

$$
\text{SQN} = \frac{\sqrt{N} \times \overline{R}}{\sigma_R}
$$

Wobei:

- N = Anzahl Trades
- $\overline{R}$ = Durchschnittlicher R-Multiple
- $\sigma_R$ = Standardabweichung der R-Multiples

**Interpretation:**

- **< 1.6:** Schlecht
- **1.6 - 2.0:** Durchschnitt
- **2.0 - 2.5:** Gut
- **2.5 - 3.0:** Exzellent
- **3.0 - 5.0:** Holy Grail
- **> 5.0:** Legendär

---

### 7. MAE (Maximum Adverse Excursion)

Die größte negative Bewegung während eines Trades.

$$
\text{MAE} = \text{Entry Price} - \text{Lowest Price (Long)} \text{ oder } \text{Highest Price (Short)} - \text{Entry Price}
$$

**Nutzen:** Zeigt, wie weit der Trade gegen dich gelaufen ist, bevor er sich (hoffentlich) erholt hat.

---

### 8. MFE (Maximum Favorable Excursion)

Die größte positive Bewegung während eines Trades.

$$
\text{MFE} = \text{Highest Price (Long)} - \text{Entry Price} \text{ oder } \text{Entry Price} - \text{Lowest Price (Short)}
$$

**Nutzen:** Zeigt, wie viel Gewinn du "auf dem Tisch liegen gelassen" hast.

---

### 9. Efficiency

Wie viel vom maximal möglichen Gewinn (MFE) hast du realisiert? Zwei Oberflächen nutzen verwandte, aber unterschiedliche Definitionen:

- **Deep Dive → Execution** (Tooltip): `Efficiency = Realized PnL / MFE × 100`
- **Journal-Tabelle, Efficiency-Spalte** (am Trade gespeichert): `Efficiency = Net PnL / (MFE × Positionsgröße)`

**Beispiel (Execution):**

- MFE: $500 (max. möglicher Gewinn)
- Realized: $300 (tatsächlicher Gewinn)
- Efficiency: 300 / 500 = **60%**

**Interpretation:**

- **Über ~80%:** Deutet auf gutes Exit-Timing hin
- **50-80%:** Solide
- **Unter ~50%:** Deutet auf zu frühe Exits hin

---

<a id="best-practices"></a>

## Best Practices & Tipps

### Workflow-Empfehlung

**Tägliche Routine:**

1. Öffne das Journal nach jedem Trade-Tag
2. Überprüfe die **Performance → Equity Curve**: Bin ich auf Kurs?
3. Überprüfe **Discipline → Hourly PnL**: Habe ich zu guten Zeiten getraded?
4. Füge Tags und Notizen zu allen Trades hinzu (SOFORT, nicht später!)

**Wöchentliche Analyse:**

1. Deep Dive → **Time**: Gibt es schlechte Stunden/Tage?
2. Deep Dive → **Strategies**: Welche Tags funktionieren?
3. Deep Dive → **Behavior**: Wie sind meine Streaks?
4. Backup in den Einstellungen erstellen (JSON), um deine Arbeit zu sichern

**Monatliche Review:**

1. Performance → **Monthly PnL**: War der Monat profitabel?
2. **Quality Tab**: Wie hat sich mein PF entwickelt?
3. Deep Dive → **Performance**: Rolling Metrics analysieren
4. Deep Dive → **Leakage**: Wo verliere ich Geld?
5. **Strategien anpassen** basierend auf den Daten

---

### Typische Fehler vermeiden

❌ **Tags nicht nutzen**
→ Tagge jeden Trade: Die Strategie-Analyse setzt Tags voraus!

❌ **Notizen zu spät schreiben**
→ Schreibe Notizen SOFORT nach dem Trade, nicht Tage später. Du vergisst sonst wichtige Details.

❌ **Zu viele Trades**
→ Quality over Quantity! Viele schlechte Trades = hohe Gebühren + schlechte Win Rate.

❌ **Ignoring Drawdown**
→ Bei > 15% Drawdown PAUSIEREN, nicht weitermachen!

❌ **Emotionale Entscheidungen nach Serien**
→ Nach 3 Verlusten oder 5 Gewinnen: Extra vorsichtig sein!

❌ **Daten nicht exportieren**
→ Wöchentliches Backup über Einstellungen = Backup deiner Arbeit! (CSV-Export deckt nur das Journal ab.)

---

### Wie nutze ich das Journal optimal?

✅ **Sei ehrlich mit dir selbst**
→ Notiere auch Fehler: "FOMO", "Revenge", "Bad Entry". Nur so lernst du!

✅ **Nutze Screenshots**
→ Ein Bild sagt mehr als 1000 Worte. Speichere dein Setup visuell.

✅ **Kombiniere Calculator + Journal**
→ Der Calculator plant, das Journal analysiert. Hand in Hand!

✅ **Folge den Daten, nicht deinem Bauchgefühl**
→ Wenn die Daten sagen "Freitags verlierst du Geld", dann trade nicht freitags. Auch wenn es "sich gut anfühlt".

✅ **Skaliere nur, wenn die Daten es rechtfertigen**
→ Erhöhe Risiko/Position Size nur bei:

- PF > 1.5
- Mindestens 50 Trades
- Drawdown < 10%
- Konsistenz über 3+ Monate

---

**Erfolg im Trading ist kein Sprint, sondern ein Marathon. Dein Journal ist dein Trainingsplan.**

Nutze es täglich, lerne aus jedem Trade, und lass die Daten deine Entscheidungen leiten – nicht deine Emotionen.

🚀 **Viel Erfolg beim Traden!**
