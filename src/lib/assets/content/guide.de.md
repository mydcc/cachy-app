# Cachy - Benutzerhandbuch

Willkommen bei Cachy! Dieses Handbuch ist deine umfassende Anleitung, um die App effektiv für dein Trading zu nutzen. Es deckt alles ab, von der grundlegenden Positionsberechnung bis hin zur fortgeschrittenen Performance-Analyse, Alerts und Bots, Grid-Bots und den Risikokontrollen.

**Datenschutz-Hinweis:** Cachy speichert deine Daten (Einstellungen, Journal, API-Schlüssel) lokal in deinem Browser (`localStorage`; das Journal in IndexedDB, API-Schlüssel verschlüsselt mit einem Device-Key in IndexedDB). Zusätzlich sendet die App anonyme Nutzungsstatistiken (Fensterarten, Viewport, Zoom-Stufe, App-Version – niemals Journal, Einstellungen oder API-Schlüssel) an unsere selbst gehostete Matomo-Instanz unter `s.cachy.app`; jederzeit abwählbar unter Einstellungen → System → Performance („Nutzungsstatistiken"). API-Anfragen an deine konfigurierten Börsen werden in deinem Browser signiert und über den Server-Proxy der App gesendet (CORS); dein API-Secret verlässt das Gerät nie.

---

## 1. Trading Rechner

Der Kern von Cachy ist der Präzisionsrechner, der dir hilft, dein Risiko zu managen und deine Positionsgrößen korrekt zu bestimmen.

### Eingaben

Der Rechner ist in drei Hauptbereiche unterteilt:

#### A. Allgemeine Eingaben (General)

- **Long/Short:** Wähle deine Handelsrichtung.
- **Hebel (Leverage):** Gib deinen Hebel ein (z.B. `10` für 10x). Dies beeinflusst die **Erforderliche Margin**.
- **Gebühren (Fees %):** Gib den Gebührensatz deiner Börse ein (z.B. `0.06`). Dieser wird verwendet, um Break-Even-Preise und geschätzte Kosten zu berechnen.

#### B. Portfolio Eingaben

- **Kontogröße:** Dein gesamtes Handelskapital.
  - _Tipp:_ Wenn du deine API-Schlüssel verbindest, kann dies automatisch abgerufen werden.
- **Risiko pro Trade (%):** Der Prozentsatz deines Kontos, den du bereit bist zu verlieren, wenn der Stop-Loss getroffen wird.
- **Risikobetrag ($):** Der absolute Dollarbetrag, den du bereit bist zu verlieren.

**Der Sperr-Mechanismus (Locking):**
Cachy erlaubt es dir, bestimmte Variablen zu sperren ("locken"), um sie an deinen Workflow anzupassen:

- **Risikobetrag sperren (\$):** Nützlich, wenn du immer einen festen Dollarbetrag riskieren möchtest (z.B. 50 \$), unabhängig vom Stop-Loss-Abstand. Der Rechner passt deine Positionsgröße entsprechend an.
- **Positionsgröße sperren:** Nützlich, wenn du eine feste Menge handeln möchtest (z.B. 1 BTC). Der Rechner zeigt dir dann, wie hoch dein Risiko (%) basierend auf deinem Stop-Loss ist.

#### C. Trade Setup

- **Symbol:** Das Handelspaar (z.B. `BTCUSDT`).
- **Einstiegspreis (Entry):** Dein geplanter Einstiegspreis.
- **Stop Loss (SL):** Der Preis, an dem dein Trade ungültig wird.
  - **ATR Modus:** Aktiviere `Use ATR`, um automatisch einen Stop-Loss basierend auf der Marktvolatilität (Average True Range) zu berechnen. Du kannst den Zeitrahmen (z.B. `15m`, `1h`) und einen Multiplikator (z.B. `1.5` x ATR) wählen.

### Formeln

Hier ist, wie Cachy die wichtigsten Kennzahlen für dich berechnet:

**1. Risikobetrag**
$$ \text{Risikobetrag} = \text{Kontogröße} \times \frac{\text{Risiko \%}}{100} $$

**2. Risiko pro Einheit**
$$ \text{Risiko pro Einheit} = |\text{Einstiegspreis} - \text{Stop Loss}| $$

**3. Positionsgröße**
$$ \text{Positionsgröße} = \frac{\text{Risikobetrag}}{\text{Risiko pro Einheit}} $$

**4. Ordervolumen (Notional Value)**
$$ \text{Ordervolumen} = \text{Positionsgröße} \times \text{Einstiegspreis} $$

**5. Erforderliche Margin**
$$ \text{Erforderliche Margin} = \frac{\text{Ordervolumen}}{\text{Hebel}} $$

**6. Break-Even Preis (Long)**
$$ \text{Break Even} = \text{Einstiegspreis} \times \frac{1 + \text{Gebührenrate}}{1 - \text{Gebührenrate}} $$

(Setzt gleiche Gebühr für Ein- und Ausstieg voraus; bei unterschiedlichen Maker-/Taker-Gebühren rechnet der Rechner jede Seite mit ihrer eigenen Gebühr.)

### Visuelle Risk/Reward-Anzeige (VisualBar)

VisualBar unter den Eingabefeldern — Legende:

- **Roter Bereich (links):** Risiko (Stop-Loss → Entry).
- **Grüner Bereich (rechts):** Potenzial (Entry → Take Profits).
- **Weiße Marker:** SL-, Entry- und TP-Levels.
- **TP-Labels:** Risk/Reward-Verhältnis pro TP (z. B. „2.5R").

---

## 2. Marktübersicht & Sidebar

Cachy bietet Werkzeuge, um den Markt in Echtzeit im Blick zu behalten.

### Marktübersicht (Market Overview)

Dieses Panel befindet sich oben (oder mobil über die Sidebar erreichbar) und zeigt Echtzeitdaten für das gewählte Symbol:

- **Live Preis:** Aktualisiert sich in Echtzeit über Websockets für den gewählten Anbieter (Bitunix oder Bitget).
- **24h Statistiken:** Änderung %, Hoch, Tief und Volumen.
- **Funding Rate:** Aktuelle Finanzierungsrate (grün = positiv, rot = negativ).
- **Countdown:** Zeit bis zur nächsten Funding-Zahlung.

### Technicals Panel

Dieses Panel bietet tiefergehende technische Analysen (Oszillatoren & Pivots).

**Was stehen dort für Daten?**
In dem "Technicals" Panel siehst du zwei Arten von Indikatoren:

- **Oszillatoren (RSI, Stochastic, CCI...):** Diese messen das "Momentum" (Schwung) des Preises. Sie zeigen an, ob ein Markt "überkauft" (zu teuer, könnte fallen -> Sell) oder "überverkauft" (zu billig, könnte steigen -> Buy) ist. Diese Werte dürfen sich live ändern, aber nicht sprunghaft.
- **Pivots (P, R1, S1...):** Das sind statische Preislevels, die als Unterstützung (Support - S) oder Widerstand (Resistance - R) dienen.

**Wofür und wie werden Pivot-Punkte berechnet?**
Pivot-Punkte dienen als Orientierungshilfe. Trader nutzen sie, um Ziele für Gewinne (Take Profit bei R1/R2) oder Einstiege zu finden. Sie werden rein mathematisch aus der vorherigen Kerze berechnet (deshalb müssen sie fix sein, solange die aktuelle Kerze läuft).

**Die Basis-Formel (Classic):**

- **P (Pivot Point):** Der Durchschnittspreis der letzten Periode.

  $$ P = \frac{\text{High} + \text{Low} + \text{Close}}{3} $$

- **R1 (Erster Widerstand):**
  $$ R1 = (2 \times P) - \text{Low} $$
- **S1 (Erste Unterstützung):**
  $$ S1 = (2 \times P) - \text{High} $$

### Favoriten

Bis zu **12 Favoriten** (Stern-Symbol in der Marktübersicht); die ersten 4
erscheinen als Schnellwahl-Kacheln auf der Rechner-Seite. Auswahl in der
Sidebar (Desktop) oder Favoritenleiste (mobil) lädt das Symbol in den Rechner.

### Sidebar (Positionen)

Die Sidebar bietet einen umfassenden Überblick über deine aktive Handelsumgebung:

- **Offene Positionen:** Zeigt aktive Positionen, die von deiner Börse synchronisiert wurden.
- **Offene Orders:** Zeigt ausstehende Limit- oder Stop-Orders.
- **Verlauf (History):** Zeigt die jüngste Handelshistorie.
- **TP/SL:** Eigener Tab zur Verwaltung von Take-Profit- und Stop-Loss-Orders (Bitunix).

Positions- und Order-Synchronisation erfordern den Pro-Modus mit konfigurierten API-Schlüsseln.

---

## 3. Trade Journal

Das Journal ist der Ort, an dem du deine Performance verfolgst. Es unterstützt sowohl manuelle Einträge als auch automatische Synchronisation.

### Manuell vs. Synchronisiert

- **Manuell:** Du klickst nach der Berechnung eines Trades auf „Trade zum Journal hinzufügen". Du aktualisierst den Status (Gewonnen/Verloren) und den Ausstiegspreis später manuell.
- **Synchronisiert (Bitunix, Pro):** Wenn du Bitunix nutzt, API-Schlüssel konfiguriert hast und der Pro-Modus aktiv ist, kann Cachy deine Handelshistorie automatisch importieren, inklusive realisiertem PnL und Gebühren.

### Performance Tracking

Die Journal-Analysen sind für alle Nutzer freigeschaltet:

#### Dashboard Diagramme

- **Equity Curve:** Visualisiert das Wachstum deines Kontostands über die Zeit.
- **Drawdown:** Zeigt den prozentualen Rückgang vom Höchststand deines Kontos.
- **Monthly PnL:** Balkendiagramm der Gewinne/Verluste aggregiert nach Monat.

#### Deep Dive Analysen

Der "Deep Dive"-Bereich bietet zehn spezialisierte Analyse-Tabs:

- **Performance:** Trends deiner Ergebnisse im Zeitverlauf.
- **Exekution:** Qualität deiner Einstiege und Ausstiege.
- **Risiko:** Korrelation von Risikobetrag und realisiertem PnL.
- **Markt:** Wie das Marktumfeld deine Ergebnisse beeinflusst.
- **Verluste:** Wo Gebühren, Slippage und vermeidbare Fehler Gewinn kosten.
- **Zeit:** Zu welcher Tageszeit oder an welchem Wochentag du am profitabelsten bist.
- **Strategien:** Tagge deine Trades (z.B. "Breakout", "Reversal") und sieh, welche Strategien die besten Ergebnisse liefern.
- **Verhalten:** Gewinn- und Verlustserien, um "Tilt" oder "Flow"-Zustände zu erkennen.
- **Prognose:** Monte-Carlo-Simulation auf Basis deiner Historie.
- **System Qualität:** Wie sauber und vollständig dein Journal geführt ist.

---

## 4. Einstellungen & Konfiguration

Zugriff auf die Einstellungen über das Zahnrad-Symbol.

### Zugangstoken (selbst ausgestellt)

Cachy schützt die API-Routen deines eigenen Servers mit **selbstausgestellten
Zugangstokens**: Beim ersten geschützten API-Aufruf fordert die App automatisch
einen anonymen Token von deinem eigenen Server an (`POST /api/auth/token`) und
speichert ihn in deinem Browser. Du musst nichts eintragen oder konfigurieren.

Das ist **kein** Börsen-Schlüssel und kein Konto-Passwort. Der Token identifiziert
deinen Browser gegenüber deinem Server, damit nicht fremde Besucher deine
API-Routen mitnutzen können. Der Server speichert nur einen Hash des Tokens —
nie den Token selbst.

- **Ansehen/Zurücksetzen:** Einstellungen → Verbindungen → **Zugangstoken (selbst ausgestellt)**. Der Button **"Zugangstoken erstellen"** ersetzt den gespeicherten Token durch einen frisch ausgestellten — normalerweise nie nötig, da die App sich selbst versorgt.
- **Server-Neustart:** Tokens liegen im Speicher des Serverprozesses. Nach einem Neustart stellt die App automatisch einen neuen aus und wiederholt die Anfrage.
- **Fehlverhalten erkennen:** Lädt der Kontostand nicht und die Konsole zeigt `401 (Unauthorized)`, hilft ein Seiten-Neuladen; Details stehen im Troubleshooting der Installationsanleitung (`docs/INSTALL.md`).

### API Provider

- **Bitunix (Empfohlen):** Unterstützt volle Websocket-Integration (Echtzeitdaten), Positionssynchronisation und Order-Management.
- **Bitget:** Öffentliche Marktdaten plus REST-Kontostand, Positionen und Orders (UTA); der private Bitget-WebSocket wird nicht genutzt.

### Datensicherung (Backup)

Da Cachy local-first läuft, liegt die Verantwortung für deine Daten bei dir.

- **Backup erstellen:** Gehe zu Einstellungen → System → **Backup erstellen**.
  - **Optional:** Wähle beim Erstellen die Verschlüsselung („Möchtest du dieses Backup mit einem Passwort verschlüsseln?") und vergib ein sicheres Passwort.
  - Dies lädt eine JSON-Datei mit deinen Einstellungen, Journaleinträgen, Presets, dem Paper-Trading-Buch, Bots/Regeln und Grids sowie den Risikolimits herunter.
  - Bei aktivierter Verschlüsselung werden alle API-Schlüssel und sensiblen Daten mit AES-256-Verschlüsselung geschützt. Hinweis: Unverschlüsselte Backups enthalten keine API-Schlüssel und Zugangsdaten.

- **Wiederherstellen (Restore):** Nutze **Backup laden**, um eine zuvor gespeicherte JSON-Datei zu laden.
  - Bei verschlüsselten Backups musst du das korrekte Passwort eingeben.
  - **Achtung:** Ein falsches Passwort führt zur Fehlermeldung „Falsches Passwort. Wiederherstellung fehlgeschlagen.".

**Sicherheitshinweis:** Speichere dein Backup-Passwort sicher! Ohne das Passwort können verschlüsselte Backups nicht wiederhergestellt werden.

### Anpassung

- **Themes:** Wähle aus 28 verschiedenen Designs (z.B. 'Midnight', 'Dracula', 'Nord').
- **Hotkeys:** Passe Tastaturkürzel für Geschwindigkeit an. Im Standard (Safety-Modus) sind es `Alt+S` für Short und `Alt+L` für Long; die Direkt-Modi belegen die Tasten `S` und `L` ohne Alt.
- **Debug-Modus:** Aktiviere detaillierte System-Logs in der Browser-Konsole für die Fehlerdiagnose.

### Side Panel (Seitenleiste)

Das andockbare Seitenpanel hat drei Modi: **AI Assistant**, **Quick Notes** und
(opt-in) **Global Chat** — der Titel wechselt den Modus; **Einstellungen → Optik & Design**
blendet das Panel ein/aus.

- **Quick Notes:** Speichere Notizen nur lokal in deinem Browser.
- **AI Assistant:** Interagiere mit der kontextsensitiven KI für Marktanalysen.
- **Global Chat:** Opt-in-Community-Chat, standardmäßig deaktiviert.

### Über dieses Handbuch hinaus

Paper Trading (Einstellungen → Handel & Markt) simuliert Orders ohne echtes
Geld. Preis-Alarme melden Kursbedingungen — und ein bewaffneter Alarm lässt
sich zu einem Bot promovieren, der über dasselbe Order-Gate wie ein manueller
Klick das Paper-Konto handelt; ein Grid-Bot läuft auf Paper oder live innerhalb
deiner Limits. Das Karteikarten-Quiz (Kategorien Tech/Trading, gestartet auf der
Rechner-Seite) enthält Candlestick-Fragen. News unterstützen bis zu 5 eigene RSS-Feeds.

---

_Happy Trading!_
