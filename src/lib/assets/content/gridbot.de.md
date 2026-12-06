# So funktioniert der GridBot

Ein GridBot legt eine Leiter von Limit-Orders zwischen einem unteren und einem oberen Preis. Jede gefüllte Eröffnungsorder bekommt eine Schlussorder einen Schritt entfernt. Diese Seite nennt die Regeln des Bots; jede wird im Code durchgesetzt und von einem Test abgedeckt.

## Ein Zyklus

Beim Long-Grid läuft der Zyklus: Kauf auf Linie k, Verkauf auf Linie k+1, erneuter Kauf auf Linie k. Das Short-Grid ist das Spiegelbild: Verkauf auf Linie k, Rückkauf auf Linie k−1, erneuter Verkauf auf Linie k.

- Die zuletzt berührte Linie trägt keine Eröffnungsorder. Käufe ruhen nur darunter, Verkäufe nur darüber. Nach einem Verkauf auf k+1 ruht der Wiederkauf auf k; ein Wiederkauf auf k+1 nie.
- Jeder Zyklus verdient einen Schritt, abzüglich der Gebühren beider Seiten.
- Ein gefülltes Level behält seine Basismenge. Der Bot ändert die Menge eines Levels nach dem Fill nicht.

## Long, Short, Neutral

| Modus | Eröffnet | Schließt | Reserviert |
|---|---|---|---|
| Long | Käufe | Verkäufe einen Schritt höher | `(Symbol, long)` |
| Short | Verkäufe | Käufe einen Schritt tiefer | `(Symbol, short)` |
| Neutral | Longs unter dem Startpreis, Shorts darüber | einen Schritt zum Startpreis hin | beide Seiten |

Ein Neutral-Grid lässt die Linie nächst dem Startpreis auf beiden Seiten leer, damit keine Eröffnungsorder auf eine Schlussorder trifft. Ein Grid startet nicht, solange eine Position oder ein anderer Bot eine benötigte Seite hält.

## Budget und Größe

- Das Quote-Budget wird gleichmäßig auf die Level verteilt. Jede Menge wird auf den Mengenschritt des Symbols abgerundet, die Leiter überschreitet das Budget also nie.
- Größe nach Prozent-Risiko wird abgelehnt: Eine Leiter hat keinen einzelnen Stop-Abstand.
- Vor dem Start zeigt der Editor den schlechtesten Fall: alle Eröffnungslevel gefüllt, Stop ausgeführt, Gebühren beider Seiten eingerechnet.

## Start

- Ein Grid platziert die Eröffnungsorder eines Levels nur auf der Maker-Seite des Live-Preises. Level auf der anderen Seite werden zurückgehalten und platziert, sobald der Preis die Linie erreicht hat, auf der sie schließen würden.
- Ohne Live-Preis wird der Start abgelehnt.
- Ein Start, bei dem jeder Zyklus an den Gebühren verliert, wird abgelehnt. Die Prüfung rechnet mit der Taker-Gebühr und schützt damit vor einem Fill zu Taker-Konditionen.
- „Position beim Start öffnen“ kauft (Long) oder verkauft (Short) die Level auf der falschen Seite sofort, jedes auf seiner Linie und zur Taker-Gebühr. Das gibt es nur für Paper-Grids.
- Ein Grid kann auf einen Start-Trigger warten. Der Trigger feuert einmal, auf dem ersten Schlusskurs, der wahr ergibt. Wird der Start beim Feuern abgelehnt, endet das Grid mit dem Grund `start_refused`; es versucht es nicht erneut.

## Bereich

- Ein absoluter Bereich nennt unteren und oberen Preis.
- Ein relativer Bereich nennt Prozentwerte um den Schlusskurs einer geschlossenen Kerze: die Trigger-Kerze, bei manuellem Start die letzte geschlossene Kerze. Er muss einen Stop jenseits des Bereichs auf der Verlustseite nennen.
- Ein laufendes Grid berechnet seinen Bereich nicht neu, außer durch Trailing.

## Trailing

Ein Long-Grid kann nach oben nachziehen, ein Short-Grid nach unten. Ein Neutral-Grid zieht nicht nach.

- Nach einem Schlusskurs einen weiteren Schritt jenseits des Bereichs wandert das Fenster um genau einen Schritt. Das äußerste Level auf der Verlustseite wird zurückgezogen, wenn es nichts hält.
- Ein verschobenes Level behält die Basismenge des Levels, das es ersetzt.
- Das Nachziehen endet nach `max_shifts` Verschiebungen oder bei `limit_price`.
- Eine Verschiebung muss dieselbe Liquidationsprüfung bestehen wie der Start. Besteht das verschobene Fenster sie nicht, behält das Grid das alte Fenster und prüft beim nächsten Schlusskurs erneut.
- `stop_out`-Bedingungen wandern nicht mit dem Fenster; der Stop eines relativen Bereichs schon.

## Stops und Trendfilter

- Ein reiner Preis-Stop feuert auf den Mark-Preis, nicht auf den Schlusskurs. Stops auf Indikatoren oder Kontowerte werden auf dem Schlusskurs des Auswertungs-Zeitrahmens gelesen.
- Der Trendfilter zieht ruhende Eröffnungsorders zurück, solange er falsch ergibt. Schlussorders und Stops bleiben. Ergibt er wieder wahr, wird die Leiter neu aufgebaut.
- Pause stoppt neue Platzierungen; schützende Exits laufen weiter.
- Stopp storniert die ruhenden Orders und schließt die Position, die das Grid besitzt. Es bleiben keine verwaisten Orders.

## Liquidationsprüfung

Jedes Grid nennt seinen eigenen Hebel. Start, Resume und jede Trailing-Verschiebung laufen mit diesem Hebel durch die Prüfung.

- Liquidation vor dem Preis-Stop oder ein Hebel über dem Limit der Börse für das Notional der Leiter: abgelehnt. Der Editor nennt den höchsten ganzzahligen Hebel, der besteht.
- Kein Preis-Stop ableitbar oder Stufen unbekannt: Der Start braucht deine ausdrückliche Bestätigung mit dem genannten Grund.
- Eine Bestätigung deckt die genannten Risiken. Ein später auftretendes Risiko wird erneut gefragt.

## Daten

Grids, ihr Laufzeitzustand und deine Schlüssel bleiben auf diesem Gerät. Orders gehen nur an die Börse, wenn du ein Live-Grid startest.
