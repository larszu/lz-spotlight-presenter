# Update-Test der Desktop-App

Automatisch (`cd desktop && npm test`, `test/update.test.js`): Versionsvergleich,
Entwürfe und Vorabversionen, passende Datei je System, falsche Prüfsumme, zu
kurze und zu lange Datei, Abbruch, nachträglich veränderte Datei, offline.

Mit echten Paketen (Workflow `update-test`, `desktop/e2e/update.js`), auf macOS
(Universal-DMG) und Windows (Setup), bei jedem PR, der den Update-Weg oder die
Abhängigkeiten der Desktop-App ändert:

- Das zuletzt veröffentlichte Paket installieren, darüber eine Testfassung 90.0.0.
- 90.0.0 starten und über die Knöpfe im Fenster auf 90.0.1 aktualisieren: Angebot ohne Download, Abbruch bei der Hälfte, beschädigte Datei, Download, Sperre bei verbundenem Handy, App beendet sich und öffnet das Paket.
- 90.0.1 starten: Version stimmt, Code und Bildschirm unverändert, `updates` geleert, unter Windows nur ein Eintrag in den installierten Apps.
- Ohne Verbindung starten: keine Meldung, erst *Nach Updates suchen* nennt den Fehler.

GitHub ist dabei durch einen lokalen Server ersetzt. Nicht enthalten: das Ziehen
der App ins Programme-Fenster (der Test kopiert sie) und das Durchklicken des
Windows-Setups (der Test schließt es und startet dieselbe Datei mit `/S`).

Der Test installiert wirklich und überschreibt die Einstellungen, deshalb läuft er nur in der CI.

Von Hand nach einem Release, gegen das echte GitHub:

1. Die vorletzte Version installieren, starten, einen Bildschirm wählen.
2. *Nach Updates suchen*: Version, Datum, Größe und Änderungen erscheinen, es wird nichts geladen.
3. *Herunterladen*, bei etwa der Hälfte *Abbrechen*: Der Ordner `updates` in den App-Daten ist weg, die App läuft weiter.
4. Erneut laden. Ein Handy verbinden: *App beenden und installieren* ist gesperrt. Handy trennen: wieder frei.
5. Installieren und neu starten: neue Version in der Anzeige, Bildschirm und Verbindungscode unverändert, `updates` ist geleert.
6. Netz trennen und neu starten: keine Fehlermeldung beim Start, *Nach Updates suchen* nennt die fehlende Verbindung.

| Datum | System | Schritte | Ergebnis |
| --- | --- | --- | --- |
| 2026-12-22 | macOS, aus dem Quelltext (als 1.0.0) gegen Release v1.4.1 | 2, 3, 4 mit Testzeiger statt Handy, DMG öffnet sich | in Ordnung |
| 2026-12-22 | macOS und Windows, installierte Pakete, CI | Workflow `update-test`: v1.4.1, 90.0.0, 90.0.1 | in Ordnung |
| offen | macOS, installiertes DMG gegen das nächste Release | 1 bis 6 | |
| offen | Windows, installiertes Setup gegen das nächste Release | 1 bis 6 | |
