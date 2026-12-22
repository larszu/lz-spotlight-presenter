# Update-Test der Desktop-App

Automatisch (`cd desktop && npm test`, `test/update.test.js`): Versionsvergleich,
Entwürfe und Vorabversionen, passende Datei je System, falsche Prüfsumme, zu
kurze und zu lange Datei, Abbruch, nachträglich veränderte Datei, offline.

Von Hand, je ausgeliefertem Paket (Mac-DMG universal, Windows-Setup):

1. Die vorletzte Version installieren, starten, einen Bildschirm wählen.
2. *Nach Updates suchen*: Version, Datum, Größe und Änderungen erscheinen, es wird nichts geladen.
3. *Herunterladen*, bei etwa der Hälfte *Abbrechen*: Der Ordner `updates` in den App-Daten ist weg, die App läuft weiter.
4. Erneut laden. Ein Handy verbinden: *App beenden und installieren* ist gesperrt. Handy trennen: wieder frei.
5. Installieren und neu starten: neue Version in der Anzeige, Bildschirm und Verbindungscode unverändert, `updates` ist geleert.
6. Netz trennen und neu starten: keine Fehlermeldung beim Start, *Nach Updates suchen* nennt die fehlende Verbindung.

| Datum | System | Schritte | Ergebnis |
| --- | --- | --- | --- |
| 2026-12-22 | macOS, aus dem Quelltext (als 1.0.0) gegen Release v1.4.1 | 2, 3, 4 mit Testzeiger statt Handy, DMG öffnet sich | in Ordnung |
| offen | macOS, installiertes DMG | 1 bis 6 | |
| offen | Windows, installiertes Setup | 1 bis 6 | |
