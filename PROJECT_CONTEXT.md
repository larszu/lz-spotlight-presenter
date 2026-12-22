# PROJECT_CONTEXT – lz-spotlight-presenter
Stand 2026-12-16 · erzeugt aus Issues, PRs, Doku, git log, Memory (keine Chats) · Verifikationsstatus je Punkt: getestet / nur gebaut / unklar

## Zweck, Zielgruppe, Reife, Version
- Freie Presenter-Fernbedienung: Das Handy wird zu Laserpointer, Spotlight und Air-Mouse über Folien (PowerPoint, Keynote, Google Slides, PDF, Browser) auf macOS und Windows; Folienbefehle als Tastendruck; Trackpad und Handy-Tastatur (README, PR #9, #10).
- Zielgruppe: Vortragende, die kein Clicker kaufen wollen; Hintergrund: keine freie Mac+Win/iOS+Android-Lösung mit Gyro-Spotlight gefunden (Memory: lz-spotlight-presenter). Lizenz MIT (Repo).
- Bestandteile: desktop/ (Electron, Port 8787), Handy-Fernbedienung im Browser (Standard), optionale Expo-App in mobile/, ESP32-Hardware-Fernbedienung in esp32/ (README).
- Reife: v1.x, alle Releases 2026-10-06 bis 2026-10-07, seitdem kein Commit auf main; Mac nicht notarisiert (git log, README).
- Version: neuestes Release v1.4.0 (2026-10-07); desktop/package.json und mobile/package.json stehen auf 1.0.0 (siehe Widersprüche).

## Entscheidungen (Datum, Quelle, wer: Nutzer/KI)
- 2026-10-06: Schnell und ohne Overkill; Electron ohne native Module, Tasten per osascript/PowerShell (Memory; Nutzerwunsch Lars).
- 2026-10-06: QR-Code als http-Link statt `lzspot://`, damit die Handykamera ihn öffnet (PR #4).
- 2026-10-07: Browser-Fernbedienung zuerst, Cloudflare-Quick-Tunnel für jedes Netz, langer Schlüssel über Internet, 6-stelliger Code nur im LAN (PR #8, Memory).
- 2026-10-07: Tailscale/VPN-Adressen werden nicht angeboten (Nutzerwunsch Lars, Memory; README).
- 2026-10-07: Bluetooth-Anbindung nur über Hotspot des Handys, kein BLE (Memory, README).
- 2026-10-07: Air-Mouse-Modus und Hinweis bei fehlender Mac-Freigabe (PR #10); Trackpad/Tastatur parallel zu Laser (PR #9).
- 2026-10-07/08: ESP32-Fernbedienung, Zielboard Waveshare ESP32-S3-Touch-AMOLED-1.8 mit MPU-6050 (PR #11, Memory).
- 2026-10-06: README im Planner-Stil mit LZM-Logo (PR #5, README); Demo-GIF per HyperFrames (PR #12, Memory).
- Release per v-Tag, baut dmg und exe (PR #2, #3, release.yml).

## Abgelehnt oder verworfen (mit Grund)
- Eigene Handy-App als Standardweg: Browser reicht, App optional (PR #8, README).
- BLE-Direktanbindung: nicht gebaut, Hotspot-Weg genügt (Memory).
- Roadmap- und Contributing-Abschnitt im README entfernt (Commit 6e7857a).
- Später geplant, nicht gebaut: Keynote/PowerPoint-Notizen, ProPresenter/OBS, mDNS-Suche, Store-Builds (Memory).

## Bekannte Bugs und Grenzen
- Mac-App unsigniert: macOS vergisst die Bedienungshilfen-Freigabe nach jedem Update, obwohl der Schalter an wirkt; Eintrag mit "–" entfernen und neu erlauben (README).
- Tunnel: fester 5-s-Retry läuft in Cloudflare-Rate-Limit (429), Tunnel bleibt nach WLAN-Wechsel oder Aufwachen tot; Korrektur in offenem PR #13 (Backoff 4 s bis 60 s, Neuaufbau) noch nicht gemergt (PR #13).
- Tunnel braucht cloudflared, einmaliger Download beim ersten Start (README).
- iPhone fragt einmal nach Bewegungssensor-Freigabe (README).
- Issue #6 "Phone QR" (Screenshots, kein Text) ist geschlossen; Inhalt nicht auswertbar.

## Verifikationsstand je Kernfunktion
| Funktion | Stand | Beleg |
| --- | --- | --- |
| Desktop-Logik (Eingabe, Netz, Zustand) | getestet (Unit) | desktop/test/{input,net,state}.test.js, ci.yml (macOS und Windows) |
| CI auf main | unklar | ci.yml vorhanden; letzte Läufe sind Dependabot-PRs, einer failure (terser) |
| Release-Build dmg/exe | nur gebaut | release.yml, Releases v1.0.0 bis v1.4.0 |
| Echtes Handy-Gyro (Achsen, Vorzeichen) | unklar | Memory: am 06.10. ungeprüft; spätere Prüfung nicht belegt |
| Windows-Tastenversand | unklar | Memory: ungeprüft |
| Mac-Bedienungshilfen-Freigabe | unklar | Memory ungeprüft; README beschreibt Verhalten |
| Cloudflare-Tunnel Betrieb | getestet (Problem gefunden) | PR #13 beschreibt reale 429-Fehler |
| ESP32-Firmware | nur gebaut | Memory: Zielboard nur kompiliert, Lars besaß es nicht; Testboard geflasht, MPU nicht verdrahtet |

## Abhängigkeiten zu anderen LZ-Repos
- Keine Codeabhängigkeit belegt. Markenbezug: LZM-Logo/Brand im README (docs/brand). Companion/Stream Deck über HTTP-API (README).

## Offene Punkte (Issues)
- #22 Signierte App-Updates: Prüfen, Laden und Installieren sind als drei bestätigte Schritte umgesetzt (desktop/src/update.js); signiertes Manifest und Plattformsignatur offen.
- Offene PRs: #13 Tunnel-Backoff (mergebar); Dependabot #14 bis #19 (mobile/: cross-spawn, node-forge, uuid/config-plugins, terser, ws, semver).
- Aus Memory: Prüfung mit echtem Handy, Windows-Tastenversand, Mac-Freigabe, ESP32-Hardware.

## Widersprüche Doku/Code
- desktop/package.json und mobile/package.json: 1.0.0; neuestes Release v1.4.0. Ob der Release-Workflow die Version setzt, ist hier nicht geprüft.
- Memory nennt QR `lzspot://connect?...` und "v1.0.0"; seit PR #4 und #8 überholt (http-Link, Browser zuerst).
- Memory: Windows-Tasten per keybd_event; README: PowerShell SendInput, ein Hilfsprozess (JXA/CGEvent auf macOS). Doku neuer, Memory veraltet.
