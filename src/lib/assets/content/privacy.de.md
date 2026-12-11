# Datenschutzerklärung

**Stand:** 2026

Wir bei Cachy nehmen den Schutz Ihrer persönlichen Daten sehr ernst. Diese Datenschutzerklärung informiert Sie darüber, wie wir mit Ihren Daten umgehen, wenn Sie unsere Anwendung nutzen.

## 1. Verantwortliche Stelle

Bei Fragen zum Datenschutz wenden Sie sich bitte an:
**E-Mail:** feedback@cachy.app

## 2. Datenspeicherung

**Lokaler Speicher (Local Storage):**
Cachy ist als "Local-First"-Anwendung konzipiert. Der Großteil Ihrer Daten, einschließlich Handelshistorie, Einstellungen und Journaleinträgen, wird lokal auf Ihrem Endgerät im "Local Storage" Ihres Browsers gespeichert. Diese Daten verbleiben auf Ihrem Gerät und werden nicht zur dauerhaften Speicherung an unsere Server gesendet.

**Backup & Wiederherstellung:**
Sie haben die Möglichkeit, Backups Ihrer Daten zu erstellen. Dabei handelt es sich um JSON-Dateien, die auf Ihrem Gerät generiert werden. Sie sind selbst für die sichere Aufbewahrung dieser Dateien verantwortlich.

## 3. Externe Dienste & Schnittstellen (APIs)

Um Marktdaten und Funktionen bereitzustellen, interagiert die App mit folgenden externen Diensten:

- **Bitunix & Bitget:** Wir rufen Echtzeit-Marktdaten (Preise, Finanzierungsraten usw.) von diesen Börsen ab. Obwohl einige Anfragen über unsere Server geleitet werden (Proxy), speichern wir Ihre API-Schlüssel nicht auf unseren Servern. API-Schlüssel bleiben in Ihrem Browser, verschlüsselt mit einem Device-Key; das rohe Secret verlässt das Gerät nie.
- **Global Chat (SpacetimeDB):** Opt-in und standardmäßig aus. Wenn Sie ihn aktivieren, wird der Nachrichteninhalt (Absender, Text, Zeitstempel) auf unserer SpacetimeDB-Instanz gespeichert, 90 Tage aufbewahrt und ist jederzeit löschbar. Er enthält keine Journal-, Einstellungs- oder Schlüsseldaten.
- **KI-Anbieter (OpenAI, Gemini, Anthropic, OpenRouter, Ollama):** Wenn Sie den Assistenten nutzen, wird Ihr Prompt an den von Ihnen konfigurierten Anbieter gesendet. Trade-Kontext (Journal, Portfolio, Setup) wird nur mit Ihrer ausdrücklichen, widerrufbaren Zustimmung hinzugefügt.
- **Alert-Zustellung (E-Mail, Discord, Telegram):** Wenn Sie einen externen Kanal konfigurieren, wird der von Ihnen zur Ankündigung gewählte Alert-Inhalt über diesen Anbieter mit Ihren eigenen Zugangsdaten zugestellt.
- **ImgBB:** Wenn Sie Screenshots für Ihre Journaleinträge hochladen, werden diese Bilder an ImgBB gesendet. Bitte beachten Sie hierzu die Datenschutzbestimmungen von ImgBB.

## 4. Tracking & Analyse

**Matomo (anonym, Opt-out):**
Wir nutzen Matomo für eine datenschutzfreundliche Analyse der App-Nutzung, um unser Angebot zu verbessern. Die Messung ist anonymisiert und erfolgt auf eigener Infrastruktur – deshalb zeigen wir keinen Cookie-Hinweis; Sie können der Nutzung jedoch jederzeit widersprechen:

- Es werden anonyme Nutzungsereignisse erhoben (Seitenaufrufe mit URL und Titel, Fensterarten, Viewport, Zoom-Stufe, App-Version, UI-Interaktionen und Custom Events – nicht die von Ihnen betrachteten Symbole, nicht Ihr Journal, Ihre Einstellungen oder API-Schlüssel).
- Matomo wird von uns selbst gehostet (unter `s.cachy.app`), um die Datenhoheit zu gewährleisten; es handelt sich um ein First-Party-, Self-Hosting-Deployment.
- Wir verwenden IP-Anonymisierung.
- Diese Daten werden ausschließlich zur Nutzungsanalyse verwendet und nicht zu Werbezwecken an Dritte weitergegeben.

Sie können jederzeit unter Einstellungen → System → Performance („Nutzungsstatistiken") widersprechen; ab diesem Zeitpunkt werden keine weiteren Ereignisse gesendet (ein Neuladen der Seite entlädt den Analyse-Container vollständig).

## 5. Ihre Rechte

Da Ihre Daten primär auf Ihrem Gerät gespeichert sind, haben Sie die volle Kontrolle darüber. Sie können Ihre Daten jederzeit löschen, indem Sie den Cache/Local Storage Ihres Browsers leeren oder die "Reset"-Funktionen innerhalb der App nutzen.
