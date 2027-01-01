<p align="center">
  <img src="public/logo.png" alt="ONVIFscanner NVR" width="240">
</p>

# ONVIFscanner NVR

## 0.33.4 – Wiederholungen bei kleinen Clips

Bei fehlendem Platzgewinn unterhalb der eingestellten Reserve folgen frühestens nach einer und zwei weiteren Minuten begrenzte Versuche. Pro Wiederholung stoppt die Bereinigung nach 200 Clips oder sobald 512 MiB Dateigröße erreicht sind. Nach drei erfolglosen Durchläufen bleibt der Löschschutz aktiv. Oberhalb der Mindestreserve beendet ein ausbleibender Platzgewinn nur den laufenden Zyklus. Das Journal unterscheidet gelöschte Dateigröße und tatsächlich verfügbaren Speicher.

## Einblicke in die App

Die Screenshots zeigen die Oberfläche mit Beispieldaten. Zum Vergrößern auf ein Bild klicken.

| CPU- und RAM-Verlauf nach Aufgabe | Speicherziele, Belegung und Warnungen |
| :--- | :--- |
| [![Desktop: Ressourcenverlauf in den Einstellungen](docs/screenshots/settings-desktop.png)](docs/screenshots/settings-desktop.png) | [![Desktop: Speicherdashboard mit mehreren Aufnahmezielen](docs/screenshots/storage.png)](docs/screenshots/storage.png) |

<details>
<summary>Smartphone: Einstellungen und Bereinigungsvorschau</summary>

<p align="center">
  <a href="docs/screenshots/settings-mobile.png"><img src="docs/screenshots/settings-mobile.png" width="38%" alt="Allgemeine Einstellungen auf dem Smartphone"></a>
  <a href="docs/screenshots/cleanup.png"><img src="docs/screenshots/cleanup.png" width="38%" alt="Mobile Vorschau der zu löschenden Aufnahmen vor der Bestätigung"></a>
</p>

</details>

## 0.33.3 – Ringspeicher mit zwei Schwellen

Bei 50 GB Puffer beginnt die Automatik unter 50 GB und arbeitet in begrenzten Minutenrunden bis mindestens 60 GB frei sind oder keine geeigneten Clips übrig bleiben. Die zusätzliche Reserve von 10 GB entfällt bei zu kleinen Laufwerken. Die Altersregel bleibt unabhängig. Der laufende Aufnahmeprozess merkt sich die Phase bis zum Neustart. Freier Platz wird im 24-Stunden-Verlauf und bei Löschungen vor/nach der Bereinigung im Journal protokolliert.

## 0.33.2 – Ringspeicher

Der Aufnahmeprozess prüft verzögerte Freigaben nach. Ohne Platzgewinn folgen nach 5 und weiteren 15 Minuten maximal zwei Versuche mit jeweils einem zulässigen Clip. Danach wird weiterhin nachgemessen, aber bis zu einem Platzgewinn oder Dienstneustart nicht weiter gelöscht. Fehler des letzten Durchlaufs stehen auf der Speicherkarte.

## 0.33.0 – Speicherreserve

Neue Aufnahmeziele starten mit 50 GB Puffer. Bestehende Werte bleiben erhalten: unter Speicher → Speicherziel anpassen auf 50 GB setzen. Bei aktivierter Automatik wird jede Minute der verfügbare Platz geprüft, die Altersregel separat alle 15 Minuten. Bei unterschrittenem Puffer werden die ältesten Clips unabhängig von der sonstigen Belegung gelöscht (mindestens fünf Minuten seit letzter Änderung). Pro Durchlauf bis 200 Clips oder bis 1 GiB erreicht ist. Ohne messbaren Platzgewinn pausiert der laufende Wächter für das Ziel, bis wieder mehr Platz verfügbar ist oder der Dienst neu startet. Kritische ntfy-Warnungen unter 5 GB oder bei ENOSPC benötigen aktivierte Speicherwarnungen. ZFS-Snapshots werden nicht verändert.

## Aufnahmepuffer (0.38.20)

Das Debian-LXC-Setup installiert MediaMTX 1.23.0 mit SHA-256-Prüfung als `mediamtx-v1.23.0` neben vorhandenen Versionen. Das App-Update über `scripts/debian-lxc/update.sh` führt das Setup aus, ein reiner Frontend-Build nicht. Die Kameraordner bleiben durch den MediaMTX-Platzhalter `%path` erhalten.

Der Schreibpuffer ist auf 4096 Einträge eingestellt (über `MTX_WRITEQUEUESIZE` anpassbar, Zweierpotenz). Größere Puffer können bei Rückstau mehr RAM belegen. Unter **Einstellungen → CPU & RAM** stehen die seit Dienststart beobachteten Überlaufmeldungen und die zuletzt betroffenen Kameras. Für 60 Sekunden nach der letzten Meldung starten keine neuen optionalen Clipprüfungen oder Indexierungen und die Bewegungsanalyse läuft mit reduzierter Parallelität. Dauerhafte Engpässe können weiterhin zu Lücken führen.

## Wiedergabe auf langsamen Aufnahmeplatten (0.38.5)

Für neue Kameras auf der Monitorwand sind zwei Minuten pro Daueraufnahme voreingestellt. Bestehende Kameras behalten ihre Segmentlänge. Unter „Kamera bearbeiten → Segmentlänge“ lässt sie sich einzeln ändern. Der HLS-Player puffert bei normaler Geschwindigkeit rund 24 Sekunden, beim Verschieben und für den Folgeclip zunächst sechs.

Der Aufnahme-Wächter bereitet bei freier Kapazität für neu abgeschlossene, unterstützte H.264-Clips einen Index vor. Während HLS-Anfragen und bis 35 Sekunden danach startet er keine weiteren Indexierungen oder optionalen Dekodierproben. Dateiwachstum und Speicherzustand werden weiter geprüft. Der Cache liegt standardmäßig unter `data/playback-cache`; für Web- und Aufnahmedienst kann derselbe lokale SSD-Pfad über `PLAYBACK_CACHE_DIR` gesetzt werden. Der Indexcache wird nach sieben Tagen oder bei mehr als 128 MiB bereinigt (fünf Minuten Mindestalter bei Größenbereinigung).

„Einstellungen → CPU & RAM“ zeigt die jeweils letzte serverseitige HLS-Vorbereitung und Segmentanfrage. Die Cache-Lesezeit misst nur das Lesen des fertigen Segments, nicht die Latenz der Aufnahmeplatte oder des Browsers.

## Neu in 0.32.0: Grundriss, Kameravergleich und Wiedergabe

- **Episoden**: Unter Grundriss → Bearbeiten → Verbindungen anzeigen erscheinen automatische Nachbarn (cyan) und manuelle Verbindungen (gelb). Unter „Verbundene Kameras“ lassen sich Paare sperren oder mit „Auto“ zurücksetzen. Für dieselbe Kamera und Nachbarkameras gelten maximal 150 Sekunden Abstand. Kameras ohne direkte Verbindung können bis 60 Sekunden Abstand zusammengehören, wenn sie höchstens 42 Einheiten auf dem 100×100-Plan auseinanderliegen und ihre Objektgruppen nicht widersprüchlich sind. Manuelle Sperren bleiben wirksam. Ohne Position bleiben verschiedene Kameras getrennt. Episoden dauern maximal 15 Minuten und belegen keine tatsächliche Route.

- **Ab 0.35.1:** „Plan laden“ oder „Ohne Bild starten“ wählen, Kamera auswählen und auf den Standort tippen. Neue Pins zeigen automatisch ein Sichtfeld. Unter Bearbeiten einen Pin wählen und Blickrichtung sowie Öffnungswinkel (10–180°, Standard 90°) einstellen. Die Kegel sind Orientierungshilfen, keine Erkennungsmaske. Orange pulsiert bei Bewegung, Rot bei einer als Person gekennzeichneten Meldung. Maus kurz über dem Pin halten oder antippen für Livevideo. Mausrad, zwei Finger oder ± zoomen; Ziehen verschiebt den Plan. Die Prozentanzeige setzt den Ausschnitt zurück, Esc beendet die Vollbildansicht.

- **Grundriss → Plan**: JPG, PNG oder WebP bis 50 MB. Ab 0.34.0 liegen Bild und Pins gemeinsam auf dem NVR unter `data/floorplan`. Nach dem Update den Plan zuerst im bisherigen PC-Browser öffnen: Solange noch kein Serverplan existiert, wird der lokale Plan automatisch übernommen. Danach auf anderen Geräten neu laden. Die Ansicht bleibt pro Gerät einstellbar.
- **Grundriss → Statistik**: 24 Stunden Ereignisse und Offline-Wechsel, Archivgröße und geschätzte Schreibrate aus vorhandenen Dateien. Fehlalarme können unter den jüngsten 100 Ereignissen pro Kamera lokal markiert werden. Kein automatisches Training.
- **Wiedergabe**: Bis zu vier Kameras auswählen. Die erste gibt die Zeit vor, weitere Kacheln spielen stumm über den direkten Aufnahmestream (Browser-Codec-Unterstützung erforderlich). Beim Ziehen werden Vorschauen im 5-Sekunden-Raster angefordert.
- **Meldungen**: Der Capture-Dienst sendet die erste Bewegungsmeldung sofort und bündelt weitere pro Kamera für 90 Sekunden. Ab drei Meldungen folgt eine Zusammenfassung. Statusmeldungen und Aufnahmen bleiben unabhängig. Mit `MOTION_BUNDLE_SECONDS=0` im Capture-Dienst deaktivierbar. Der Dienst muss den neuen Code laden.

## Seit 0.31.2: Auswahl der Mindest-Bewegungsfläche korrigiert

- Ganze Prozentwerte bleiben nach der Auswahl und beim erneuten Öffnen des Kamera-Editors sichtbar ausgewählt. Optionswerte stimmen jetzt mit der numerischen Kameraeinstellung überein; Standard bleibt die globale Vorgabe. Browser-Regressionstest prüft alle Optionen auf Desktop und Smartphone.

## Seit 0.31.1: Speicherreserve nur für Aufnahmeziele

- Ein ungenutzter lokaler Speicher löst keinen Hinweis wegen des 10-GB-Aufnahmepuffers mehr aus. Die Reserve gilt für das Standard-Aufnahmeziel, kamerazugewiesene Ziele und vorhandene Aufnahmearchive – auch auf dem Systemlaufwerk, wenn dort tatsächlich Aufnahmen gespeichert werden. Oberfläche und Hintergrundwarnungen verwenden dieselbe Regel; unbekannte Archive bleiben vorsichtshalber geschützt. Allgemeine Warnungen ab 85% Belegung sowie bei Ausfällen und Schreibfehlern bleiben erhalten.

## Seit 0.31.0: Bewegungsmarkierungen in der Wiedergabe

- Zum gespeicherten Ereigniszeitpunkt erscheint für drei Videosekunden der bestätigte Bewegungsbereich samt Uhrzeit. Die Markierung richtet sich nach der tatsächlichen Videoposition, auch beim Springen, 2×, Vollbild und Transcode-Offsets; schwarze Ränder werden berücksichtigt. Unter **Mehr → Bewegungsmarkierungen** abschaltbar. Kein erneutes Encodieren der Aufnahme und keine laufende Objektverfolgung.
- Neue Server-Bildanalyse-Ereignisse speichern Quellmaße und normalisierte Positionen im bestehenden Ereignis-JSON. Ältere oder reine ONVIF-Ereignisse ohne eindeutige Positionsdaten zeigen nur Zeitpunkt und „keine Positionsdaten gespeichert“. Keine nachträglich geschätzten Rechtecke. Die Analyse und das Aufnahmeprofil müssen dasselbe Sichtfeld zeigen.
- Im getrennten Aufnahmebetrieb muss für neue Positionsdaten auch der Capture-Dienst den neuen Code laden: nach geplantem Update `sudo systemctl restart onvifscanner-capture` ausführen. Dabei kann wie bei jedem Capture-Neustart eine kurze Aufnahmelücke entstehen.

## Seit 0.30.1: Speicherhinweise direkt öffnen

- Die Hinweise-Kachel ist jetzt ein erkennbarer Button mit „Hinweise ansehen“. Ein Klick öffnet konkrete Ursachen je Speicherziel, inklusive freiem Platz und eingestelltem Puffer. „Zum Speicherziel“ springt zur betreffenden Karte und öffnet deren Details. Anzahl und Ursachen verwenden dieselbe Logik.

## Seit 0.30.0: Speicher-Dashboard & sichere Bereinigung

- Kompakte Übersicht: freier Platz ohne doppelte Zählung gleicher Dateisysteme, bereite Ziele, tatsächlich schreibende Kameras und Probleme. Aufklappbare Laufwerksdetails statt dauerhaft sichtbarer Technikblöcke; fehlgeschlagene Aktualisierungen leeren die Seite nicht.
- Verbrauch je Kamera: Archivgröße und Dateien mit Änderung innerhalb der letzten 24 Stunden, inklusive Link zur Kamera-/Aufnahmekonfiguration. Die Archivzählung wird bis zu einer Minute zwischengespeichert, Kapazitätswerte separat aktualisiert.
- Manuelle Bereinigung benötigt zuerst eine fünf Minuten gültige Vorschau und explizite Bestätigung. Sie löscht nur ausgewählte, unveränderte Dateien; junge, ersetzte oder inzwischen geänderte Dateien werden geschützt. Maximal 5000 Dateien pro Vorschau, Dateiliste zeigt die ersten 20 pro Ziel. Automatische Aufbewahrung bleibt davon unabhängig und beachtet jetzt ausdrücklich „Automatische Bereinigung deaktiviert“.
- Ein Capture-Hintergrunddienst prüft Speicherziele einmal pro Minute und hält lokal einen 24-Stunden-Belegungsverlauf. Pro Ziel optional ntfy bei wenig Platz (85% oder Puffer unterschritten), Ausfall, Schreibfehler und Wiederherstellung; zwei Bestätigungen und Versandbegrenzung verhindern Alarmfluten. Aktivierung unter **Details, Kameraverbrauch & Warnungen**; ntfy muss eingerichtet sein. Kein SMART-/Hardwaretest und keine automatische Laufwerksreparatur.

## Seit 0.29.0: Ressourcenmessung ohne geöffneten Browser

- Der laufende Webdienst sammelt CPU/RAM alle fünf Sekunden – unabhängig davon, ob die App im Browser geöffnet ist. Die API liest denselben Sammler, statt pro Browser eine zusätzliche Messung zu starten.
- Die letzten 30 Minuten liegen lokal in `data/resource-history.json`: atomarer Checkpoint alle 30 Sekunden und beim sauberen Beenden. Nach einem Neustart wird der noch gültige Verlauf wiederhergestellt; bei einem Absturz können bis zu 30 Sekunden fehlen. Es werden nur aggregierte Prozentwerte gespeichert, keine Kamerabilder oder Zugangsdaten.
- Speicherfehler werden in der Ressourcenansicht angezeigt; die aktuelle Messung läuft im Arbeitsspeicher weiter. Der Sammler läuft mit `npm start`/dem bestehenden systemd-Webdienst. Ohne laufenden Webdienst gibt es keine neuen Messungen; `next dev` allein bietet nur Abrufmessung.

## Seit 0.28.2: Kompakter Einstellungskopf

- Einzeiliger, flacher Titelbereich statt großem Banner: ohne Untertitel und NVR-Badge, mit kleineren Abständen auf Desktop und Smartphone.

## Seit 0.28.1: Stabile Ressourcenanzeige

- Bildverarbeitung und weitere Hilfsprozess-Kategorien bleiben auch zwischen kurzen Aufträgen sichtbar, in fester Reihenfolge. Ohne erfassten Prozess zeigt die Stichprobe 0 statt veralteter Lastwerte. Ein Hinweis stellt klar, dass dies keinen Stopp der Bildanalyse bedeutet; Analyse im gemeinsamen Node-Prozess bleibt dessen Kategorie zugeordnet.

## Seit 0.28.0: Ressourcenverlauf & normales Seitenscrollen

- **Einstellungen → CPU & RAM** aktualisiert sich alle fünf Sekunden und zeigt einen 30-Minuten-Linienverlauf für die erfassten App-Prozesse. Der Verlauf wird während der sichtbaren Ressourcenansicht aufgebaut und im aktuellen Browser-Tab zwischengespeichert; Messpausen werden nicht interpoliert. Keine dauerhafte Hintergrundmessung oder Datenbankschreiblast.
- Das Einstellungsmenü besitzt keinen eigenen Scrollbereich mehr. Auf kleinen Bildschirmen scrollt ausschließlich die gesamte Seite; alle Menüpunkte bleiben erreichbar.

## Seit 0.27.1: Ein einziges Einstellungsmenü

- Kamerastatus, Aufnahmeprotokoll, Bewegungsdiagnose und CPU/RAM sind eigene Einträge im Einstellungsmenü. Die zweite Menüleiste im Inhalt entfällt; auf dem Smartphone stehen dieselben Einträge direkt in der Bereichsauswahl.
- Direkte Links: `/einstellungen#cameras`, `#incidents`, `#decisions`, `#resources`. Alte `#operations`-Links führen weiterhin zum Kamerastatus. Der Kamerafilter erscheint nur in kamerabezogenen Ansichten, nicht bei globalen Ressourcen.

## Seit 0.27.0: Eigene Einstellungsseite

- Das Zahnrad öffnet jetzt **`/einstellungen`**, kein Modal mehr. Desktop: seitliches Menü mit Symbolen und Beschreibungen; Smartphone: kompakte Bereichsauswahl und normales Seitenscrollen.
- Alle sechs Bereiche bleiben erhalten. Direkte Links wie `/einstellungen#operations` und `/einstellungen#health` funktionieren auch nach Neuladen und mit Browser-Zurück.
- Speichern bestätigt Änderungen direkt auf der Seite. Diagnoseabfragen laufen weiterhin nur im ausgewählten Bereich; der Einstellungs-Code wird nicht mehr dauerhaft im Hauptmenü mitgeführt.

## Seit 0.26.1: Diagnose zentral in den Einstellungen

- **Einstellungen → Betriebsstatus** enthält Kamerastatus, Aufnahmeprotokoll, Bewegungsdiagnose und CPU/RAM. Die Monitorseite behält ihre kompakten REC-Anzeigen.
- **Einstellungen → System- & Kameragesundheit** enthält die bisherigen Stream-, Verbindungs- und Codec-Informationen. Beide Bereiche verwenden den Scrollbereich der Einstellungen, ohne zusätzliches Modal.

## Seit 0.26.0: Last nach Aufgaben sichtbar

- Im Betriebsstatus unter **CPU & RAM** zeigt der Linux-NVR die Last seiner Prozesse nach Aufgaben. Gemeinsame Aufgaben werden nicht künstlich aufgeteilt. Die Messung läuft nur bei geöffneter Ansicht.
- `npm run check:capture` prüft auf dem NVR den getrennten Aufnahme-Dienst, MediaMTX und aktuelle Kameraprüfungen rein lesend. Aktivierung und Grenzen: [Betriebsdokumentation](docs/STABILITY.md).
- Ein Webstart beendet keine fremden FFmpeg-Wiedergabeprozesse mehr pauschal.

## Seit 0.25.0: Stabilitätsfundament

Videodarstellung, Stream-Steuerung, Kamera-Protokoll, Bildverarbeitung und Wiedergabefilter haben klarere Modulgrenzen. Ein generationsbasierter Verbindungsautomat verwirft veraltete Ereignisse; abgebrochene Kamera-Starts können nicht nachträglich wieder aktiv werden. Aufnahme und Analyse lassen sich optional als unabhängiger systemd-Dienst betreiben, ohne bestehende Installationen ungefragt umzustellen.

Updates erhalten konsistente SQLite-Snapshots, einen isolierten Kandidatenstart, geprüfte Versions-/Build-Identität und einen gesicherten Rückweg zu Code und Build. Automatische Schemaänderungen werden zur kontrollierten Migration abgebrochen. Zusätzliche Browser-, Capture-, Update- und längere RTSP-Tests sichern die Grenzen ab. Einrichtung, Betriebsgrenzen und Wiederherstellung: [Stabilität und sicherer Betrieb](docs/STABILITY.md).

## Neu in 0.24.7: Schnellerer Live-Start

Bereits laufende, zur aktuellen Stream-URL und den Zugangsdaten passende MediaMTX-Quellen werden direkt wiederverwendet – auch eine laufende Aufnahmequelle. Dadurch entfallen bei diesen Streams eine zusätzliche Kamera-Verbindung und die erneute FFprobe-Prüfung. Unveränderte Live-Pfade werden nicht neu konfiguriert. Kalte Codec-Prüfungen nutzen ein kleineres Analysefenster; gleichzeitige Prüfungen derselben Quelle werden zusammengefasst. Aufnahme und Codec-Auswahl bleiben erhalten, H.265 nutzt weiterhin HLS ohne zusätzliche Transkodierung.

Liefert WebRTC innerhalb von sieben Sekunden kein `playing`-Signal, wechselt der Player automatisch auf HLS, statt unbegrenzt auf die Verbindung zu warten. Abgebrochene Verhandlungen werden aufgeräumt. Die tatsächliche Startzeit hängt weiterhin vom Kamera-Keyframe-Intervall und Netzwerk ab; die sieben Sekunden sind die WebRTC-Startfrist, keine garantierte Zeit bis zum Bild. Tests: `npm run test:live-start` und `npm run test:live-start:browser`.

## Neu in 0.23.0: Betriebsstatus und Lastschutz

- **Monitore → Betriebsstatus**: Tatsächliches Dateiwachstum, Stream-Datenempfang, Speicherstatus, letzter fertiger Clip und letzte lesbare Videostichprobe je Kamera. Erst nachgewiesenes Dateiwachstum ergibt ein rotes **REC**; eine konfigurierte Aufnahme allein reicht nicht. Ohne aktuelle Prüfung bleibt der Zustand unbekannt. Die Prüfung läuft alle 15 Sekunden, unabhängig von geöffneten Browsern.
- **Automatischer Lastschutz**: Ab wiederholt 80% CPU / 85% RAM wird die Analyse seltener und mit nur einem parallelen Auftrag ausgeführt, ab 95% CPU / 93% RAM noch zurückhaltender. Drei niedrige Messungen geben die normale Arbeitsweise wieder frei. Aufnahme und Live-Transport werden nicht abgeschaltet. Linux-cgroup-v2-CPU-/RAM-Limits werden berücksichtigt. Weniger häufige Analyse kann kurze Bewegungen verpassen; der Lastschutz wird deshalb angezeigt.
- **Aufnahmeprotokoll**: Fehlendes Dateiwachstum, verspätete Folgeclips, nachweisbare Lücken von mehr als fünf Sekunden sowie nicht lesbare Videostichproben werden protokolliert. Eine Startfrist und Zeitprofile verhindern vorschnelle Warnungen. Je Prüflauf wird höchstens ein neuer fertiger Clip anhand eines einzelnen dekodierten Bildes geprüft, nur bei freier Kapazität. Das ist keine vollständige Prüfung aller Frames und keine Garantie lückenloser Aufnahmen. Alte Clips ohne Abschlussmarker werden erst mit vorhandenem Folgeclip als abgeschlossen behandelt.
- **Optionale ntfy-Warnungen**: In Einstellungen → ntfy „Aufnahmefehler und Wiederherstellung … melden“ aktivieren. Zusätzlich müssen Benachrichtigungen bei der jeweiligen Kamera aktiviert sein. Nur Zustandsänderungen werden gemeldet; wiederholte Prüfungen erzeugen keine Alarmflut. Nachgewiesene Wiederherstellung füllt frühere Lücken nicht nachträglich auf.
- **Bewegungsdiagnose**: Im Betriebsstatus zeigen Messwerte und konkrete Gründe, warum ein Kandidat bestätigt, verworfen oder übersprungen wurde (Schwelle, Helligkeit, Maske, Bestätigung, Cooldown, Zeitfenster, Bildfehler oder natives ONVIF-Ereignis). Bestätigte Serverereignisse erhalten bei freier Kapazität ein Diagnosebild mit roter Bewegungsmarkierung und grau dargestellten Ausschlussflächen. Graue Flächen sind eine Diagnosehilfe, keine Datenschutz-Verpixelung. Für verworfene Kandidaten werden keine zusätzlichen Bilder erzeugt.
- **Aufgeräumte Wiedergabe**: ±10 Sekunden bleiben direkt sichtbar; größere Sprünge liegen unter „Weitere Zeitsprünge“, Zuschneiden/Teilen/Löschen unter „Mehr“. Download bleibt direkt erreichbar. Scrub-Vorschaubilder sind ungefähre Keyframe-Vorschauen in 5-Sekunden-Stufen, werden verzögert angefordert und wiederverwendet. Bei hoher Last werden nur vorhandene Vorschauen geliefert; neue Vorschauen haben höchstens einen gleichzeitigen FFmpeg-Auftrag und zwei Wartende. Der eigentliche Abspielzeitpunkt bleibt davon unabhängig.

Die begrenzte Diagnosehistorie liegt lokal in `data/operations.json` (maximal 200 Aufnahme-Meldungen und 300 Bewegungsentscheidungen), nicht auf dem NVR-Speicher. Sie ist über die bestehende API-Zugriffssicherung geschützt. Wiederholte gleichartige Ablehnungen werden höchstens einmal je Kamera und Minute gespeichert. Nach einem Neustart wird der aktuelle Kamerastatus erneut ermittelt, nicht aus alten REC-Anzeigen übernommen.

Prüfungen: `npm run test:operations`, `npm run test:operations:browser` und optional `node scripts/test-operations.js --media` (benötigt FFmpeg). Die Browserprüfung nutzt Chromium mit Smartphone-Viewport; reale Kameras und iOS-Geräte müssen zusätzlich im Betrieb geprüft werden.

Local-first Web-App zum Finden und Identifizieren von ONVIF-, RTSP- und HTTP/IP-Kameras im eigenen Netzwerk.

> Hinweis zur Lizenz: Dieses Projekt ist **source-available** zur freien Nutzung **für nicht-kommerzielle Zwecke** (siehe `LICENSE`). Es ist damit **nicht** “Open Source” im OSI-Sinne, auch wenn der Quellcode öffentlich ist.

## Features

- **Kiosk- & Wand-Tablet-Modus**: Spezieller Vollbild-Modus für Flur- und Wand-Tablets mit automatischer Display-Wachhaltung (Screen Wake-Lock API), Auto-Pop-up der aktiven Kamera bei erkannter Bewegung mit konfigurierbarem Countdown und intelligentem Bildschirmschoner (Display-Dimmer mit Digitaluhr).
- **Kennzeichen- & Fahrzeugspeicher (LPR)**: Zentrale Verwaltung bekannter Fahrzeuge und Personen. Erkennt bei Kameras mit aktivierter OCR automatisch bekannte Kennzeichen (*„Michaels Auto“*) vs. unbekannte Fahrzeuge, sendet personalisierte Push-Benachrichtigungen und ermöglicht 1-Klick-Übernahme direkt aus dem Protokoll.
- **Web-Push Benachrichtigungen**: Direkte Browser- und Smartphone-Push-Nachrichten (PWA) bei Alarmen ohne externe Dienste wie Telegram oder ntfy; automatische VAPID-Schlüsselverwaltung und Bereinigung inaktiver Abonnements.
- **Konfigurations-Backup & Wiederherstellung**: Kameras, Zugangsdaten, Speicherziele und Einstellungen mit 1-Klick als portables JSON exportieren und wieder einspielen (Merge- und Replace-Modus).
- **Versionsverwaltung & Rollback**: Schnelles Zurücksetzen auf vorherige Release-Versionen per 1-Klick im Web-Interface oder über die CLI (`npm run rollback`), inklusive automatischem SQLite-Datenbank-Backup.
- **Telegram- & ntfy-Alarmierung**: Push-Benachrichtigungen inklusive Live-Vorschaubild bei Bewegungen oder Statuswechseln direkt aufs Smartphone (Bot-Token/Chat-ID für Telegram oder Topic für ntfy).
- **Zweisprachige Oberfläche**: Vollständige Unterstützung für Deutsch und Englisch mit 1-Klick-Umschaltung im Header und in den Einstellungen.
- **Cybersecurity & Zugriffsschutz**: Integriertes AuthGate für Passwort- oder PIN-Schutz der Web-App mit Brute-Force-Sperre, sicherem Session-Cookie und AES-256-GCM-Verschlüsselung gespeicherter Kamera-Passwörter (Zero-Plaintext on Disk).
- **Notfall-Reset via CLI**: Passwort oder PIN jederzeit direkt über die Konsole zurücksetzen oder deaktivieren (`npm run reset-password`).
- **Speichermanagement & NAS-Anbindung**: Lokale Speicheranzeige, 1-Klick-Rechte-Reparatur, Mounten von SMB/CIFS- und NFS-Netzwerkfreigaben direkt in der UI sowie automatische Bereinigung mit Mindest-Pufferschutz und konfigurierbarer Vorhaltezeit (Retention).
- **Interaktive Vorfall-Zeitleiste**: Zoomstufen von 15 Minuten bis 24 Stunden, Mini-Map, Farbmarkierungen für Personen/Fahrzeuge und flüssiges Scrubben durch alle Aufnahmen.
- **Ein-Klick Auto-Scan**: Kombiniert WS-Discovery, IP/CIDR-Portscan und Hersteller-Profile automatisch.
- **Kamera-Identifikation**: Ermittelt Hersteller, Modell und Hostname per ONVIF, Vendor-API und Reverse-DNS soweit verfügbar.
- **Stream- & Snapshot-URLs**: Sammelt bestätigte RTSP-, HTTP-Stream- und Snapshot-URLs und bietet Kopieren per Klick.
- **Hersteller-Profile**: Unterstützt u. a. Hikvision/HiLook/Annke, Reolink, Dahua/Amcrest/Imou, Axis, Uniview, Geutebrück, Foscam/Instar und TP-Link Tapo/VIGI.
- **False-Positive-Filter**: Reine HTTP-Geräte werden im Auto-Scan nicht automatisch als Kamera angezeigt.
- **Responsive UI**: Desktop-Tabelle und Smartphone-Kartenlayout für bessere Bedienung unterwegs.
- **Auto-Korrektur von Kamera-IPs**: Behebt das Problem falscher lokaler IPs, die von Kameras in RTSP-Links gemeldet werden.
- **Vorschaubilder**: Lädt Snapshot-Bilder über einen Thumbnail-Proxy mit Basic/Digest-Unterstützung und begrenzter Parallelität.
- **Kamera-Wall**: Speichert Scan-Ergebnisse lokal auf dem ONVIFscanner-Server und zeigt die Kameras in einem konfigurierbaren Raster mit Vollbildmodus und automatischer Aktualisierung.
- **Mobile Fokusansicht**: Nutzt auf Smartphones die gesamte verfügbare Fläche, blendet Bedienelemente standardmäßig aus und zeigt Kameranamen als dezentes Overlay.
- **Kontextbezogene Kamerasteuerung**: Zeigt Live- und Aktionsschaltflächen nur beim Antippen beziehungsweise per Desktop-Hover; seltene Aktionen liegen platzsparend im Drei-Punkte-Menü.
- **Live-Ansicht**: Wandelt gespeicherte RTSP-Streams über MediaMTX in browserfähiges WebRTC um; ohne Live-Modus bleibt die robuste Snapshot-Aktualisierung aktiv.
- **Legacy-RTSP-Kompatibilität**: Ältere Kameras mit `/user=…_password=…_channel=…_stream=….sdp` oder der entsprechenden `&`-Variante werden automatisch über FFmpeg an MediaMTX angebunden, ohne Video oder Audio neu zu kodieren.
- **Bewegungsaufnahme mit Ringpuffer**: Speichert auf Wunsch nur relevante Bewegungsclips inklusive konfigurierbarem Vor- und Nachlauf; eine klassische Daueraufnahme bleibt weiterhin auswählbar.
- **Bewegungsmasken pro Kamera**: Beliebig geformte rote Ignorierbereiche lassen sich mit einem Pinsel direkt auf das Kamerabild malen, damit etwa Bäume, Straßen oder Zeitstempel keine Aufnahme auslösen.
- **Lokale Objekterkennung**: Optional bestätigt ein lokales COCO-SSD-Modell Bewegungen als Person, Fahrzeug oder Tier, ohne Kamerabilder an einen KI-Dienst zu senden.
- **Flexible Aufnahme-Strategien**: Dauer- und Bewegungsaufnahme lassen sich pro Kamera rund um die Uhr, nur in einem Zeitfenster oder als automatische Kombination konfigurieren.
- **Tageszusammenfassung**: Die Wiedergabe fasst Ereignisse und erkannte Objekte pro Tag und Kamera zusammen.
- **Kamera-Protokoll**: Zeigt mit Zeitstempel, welche Kamera eine Bewegung gemeldet hat oder offline beziehungsweise wieder online gegangen ist.
- **Optionale Status-Pushs**: Meldet Kamera-Wechsel zwischen online und offline auf Wunsch per Telegram und/oder ntfy.
- **Zentraler Aufnahme-Kalender**: Monatsansicht mit markierten Aufnahmetagen, Clip-Anzahl und direkter Auswahl der an diesem Tag aktiven Kameras.
- **Gestengesteuerte Wiedergabe**: Doppeltippen links oder rechts springt zehn Sekunden, längeres Halten spult schnell; weitere Player-Funktionen bleiben in einem kompakten Optionsbereich verborgen.
- **Filterbares Aufnahme-Archiv**: Sortiert Aufnahmen direkt über die Tabellenspalten und filtert nach Kamera, Datum, Uhrzeit, Bewegung, Speicherort, Dateigröße oder Freitext.
- **Verständliche Logs**: Pro Kamera gibt es einen Kurzstatus plus optionales technisches Log zur URL-/Auth-Erkennung.
- **Heimnetz-Gating**: Standardmäßig nur private IP-Ranges (RFC1918) scanbar.

## Wie funktioniert der Auto-Scan?

Der normale Workflow ist bewusst einfach:

1. Suchbereich eintragen, z. B. `192.168.1.0/24`.
2. Optional Benutzername/Passwort für die Kameras eintragen.
3. `Scan Starten` klicken.

Die App kombiniert danach automatisch:

- **WS-Discovery** für ONVIF-Geräte.
- **CIDR/Portscan** für typische Kamera-Ports wie `80`, `443`, `554`, `8554`, `8000`, `8080`, `8899`.
- **ONVIF Media-Abfragen** für echte RTSP-/Snapshot-URLs.
- **Hersteller-Profile** für Kameras, die proprietäre Pfade nutzen.
- **Reverse-DNS / ONVIF Hostname / Vendor-Hostname** zur besseren Identifikation.

Die erweiterten Scan-Einstellungen sind eingeklappt, weil sie im Normalfall nicht geändert werden müssen.

## Kamera-Wall

Nach einem Scan können einzelne Kameras oder alle Ergebnisse über `+ Wall` bzw. `Alle zur Wall` gespeichert werden. Unter `/wall` stehen anschließend zur Verfügung:

- Raster mit 1 bis 6 Spalten (auf Smartphones automatisch einspaltig)
- Überwachungsmodus im echten Browser-Vollbild ohne App-Header, Footer oder dauerhaft sichtbare Bedienelemente
- automatische Snapshot-Aktualisierung oder manuelles Neuladen
- Bearbeiten von Anzeigename, Snapshot-/Stream-URLs und lokal gespeicherten Zugangsdaten
- Sortieren und Entfernen gespeicherter Kameras

Die Wall-Konfiguration wird lokal auf dem ONVIFscanner-Server in einer SQLite-Datenbank gespeichert. Falls ein Snapshot oder Stream eine Anmeldung benötigt, werden die Zugangsdaten ebenfalls dort gespeichert und nicht an externe Dienste übertragen. RTSP kann ein Browser nicht direkt darstellen; die normale Wall-Ansicht nutzt daher HTTP-Snapshots.

Der Schalter `Live` bereitet den ersten gespeicherten RTSP-Stream serverseitig über MediaMTX auf. Das Installationsskript richtet MediaMTX und `ffmpeg` automatisch ein. Vor dem Start prüft ONVIFscanner den Codec; nicht WebRTC-kompatible Streams wie H.265/HEVC bleiben automatisch in der Snapshot-Ansicht. Auf Smartphones werden zum Schutz vor Decoder- und Verbindungsabbrüchen höchstens vier Live-Streams parallel geöffnet. Für WebRTC muss der Client den LXC zusätzlich über UDP-Port `8189` erreichen können. Die Signalisierung läuft über dieselbe ONVIFscanner-Adresse und funktioniert dadurch auch hinter einem HTTP-Reverse-Proxy.

## Aufnahme-Strategien

Für jede gespeicherte Kamera wird unter `Aufnahmen` oder direkt beim Bearbeiten genau eine verständliche Strategie gewählt. Ein separater, missverständlicher Zeitprofil-Schalter ist nicht mehr nötig:

- **Aus**: Es werden keine Videodateien geschrieben.
- **Nur bei Bewegung** (ab 0.37.0): In der Kamerabearbeitung auswählen. Jede bestätigte Bewegung verlängert den Clip, auch während der Meldesperre. Der Nachlauf zählt ab der letzten Erkennung. Vorlauf (0–60 s) und Nachlauf (5–300 s) sind pro Kamera einstellbar. Bereits eingerichtete Daueraufnahmen werden nicht umgestellt.
- **Daueraufnahme – immer**: Der RTSP-Stream wird rund um die Uhr in konfigurierbaren Segmenten archiviert.
- **Daueraufnahme – im Zeitfenster**: Innerhalb des Zeitfensters wird dauerhaft aufgenommen, außerhalb nicht.

Bei allen zeitgesteuerten Strategien werden Start, Ende und Wochentage direkt darunter eingestellt. Zeitfenster über Mitternacht werden unterstützt. Der Monitor setzt einen Strategiewechsel spätestens innerhalb einer Minute um.

Bei einer Bewegungsstrategie schreibt MediaMTX kurze Segmente in einen temporären Ringpuffer. Bei einem ONVIF-, Webhook- oder optionalen Bildanalyse-Ereignis werden nur die Segmente vom Vorlauf bis zum Ende des Nachlaufs in das Aufnahme-Archiv übernommen. Nicht benötigte Pufferdaten werden automatisch gelöscht.

Standardmäßig nutzt die Bewegungsaufnahme 10 Sekunden Vorlauf und 30 Sekunden Nachlauf. Nach dem Nachlauf verbindet `ffmpeg` ganze Segmente; der Clip kann daher etwas länger sein. Der temporäre Puffer liegt unter `data/motion-buffer`, Arbeitsdateien unter `data/motion-staging`; nur der fertige Clip wird in das gewählte Speicherziel übernommen. Für lange Bewegungen ausreichend temporären Speicher einplanen oder `MOTION_BUFFER_DIR` und `MOTION_STAGING_DIR` auf eigene Verzeichnisse außerhalb des Archivs legen. Aufnahmefenster und Ereignis-Zuordnung liegen in SQLite.

Für Bewegungsaufnahmen schreibt der MediaMTX-Abschlusshook die tatsächliche Dauer eines geschlossenen Segments in eine `.complete`-Datei. Offene Segmente werden weder in einen Clip verschoben noch durch die Pufferbereinigung entfernt. Bei älteren Segmenten ohne Marker gilt ein stabiles Segment mit vorhandenem Nachfolger als abgeschlossen. Überlappende Vor- und Nachläufe werden zusammengeführt. Vor der Freigabe eines fertigen Clips werden Videospur und Dauer mit `ffprobe` geprüft; Zeitstempel und Ereignispositionen beziehen sich auf den tatsächlichen Beginn der übernommenen Segmente. Scheitert die Verarbeitung, bleiben die gestaffelten Eingangssegmente zur Fehleranalyse erhalten.

Im Kamera-Editor können außerdem rote Ignorierbereiche mit einem Pinsel direkt auf das Vorschaubild gemalt und mit dem Radierer wieder entfernt werden. Ein Raster ermöglicht mehrere kleine oder unregelmäßige Masken statt nur eines großen Rechtecks. Die Koordinaten werden proportional gespeichert und funktionieren daher unabhängig von der Analyseauflösung. Sobald eine Kamera eine Maske besitzt, wird ihre Bewegung ausschließlich durch die serverseitige Bildanalyse bewertet, da ONVIF- und Webhook-Ereignisse keine räumlichen Koordinaten für die Maske liefern.

Unter Kamera bearbeiten → Bewegung & Pflanzen-Maske → Benachrichtigungen → Nur bestätigte Objekte melden lassen sich Menschen, Fahrzeuge und Tiere einzeln auswählen. Sie läuft erst nach einer erkannten Bildbewegung in einem eigenen, niedriger priorisierten Prozess. Damit bleibt die rechenintensive Analyse vom Webserver isoliert, benötigt aber weiterhin CPU und RAM des Servers. Es läuft höchstens eine Analyse gleichzeitig, ein weiteres Bild darf warten. Modellstart und Bildanalyse haben getrennte Zeitlimits; nach einem Fehler wird der Analyseprozess vollständig beendet und vor einem erneuten Start pausiert. Ein Linux-RAM-Watchdog prüft den Prozess jede Sekunde (standardmäßig 512 MiB); zusätzlich ist dessen JavaScript-Heap auf 256 MiB begrenzt. Das ist kein hartes Gesamt-RAM-Limit der Anwendung und ersetzt keinen ausreichenden RAM für Aufnahmen, Webserver und Betriebssystem. Das Modell wird beim ersten Einsatz geladen; die Auswertung selbst findet vollständig auf dem ONVIFscanner-Server statt. Der Objektfilter arbeitet bewusst fehlersicher: Ist die lokale KI nicht verfügbar oder liefert sie kein ausgewähltes Objekt, wird keine Bewegungsnachricht gesendet. Ereignisprotokoll und Aufnahmen bleiben unabhängig von der KI-Bestätigung. Zeitprofile erlauben zusätzlich Wochentage, auch über Mitternacht laufende Zeitfenster und eine eigene Empfindlichkeit. Masken, Objektfilter, Zeitprofil und Cooldown gelten einheitlich für Serveranalyse, ONVIF- und Webhook-Ereignisse. In der Wiedergabe zeigt die Tageszusammenfassung die Ereignis- und Objektzahlen je Tag.

Die Wiedergabe lädt Aufnahmen als HLS-Stream in kurzen H.264/AAC-Segmenten. Bei vorhandenen H.264-Aufnahmen werden die Videodaten ohne erneute Kodierung übernommen; die Segmentgrenzen folgen den echten Schlüsselbildern, ungefähr alle sechs Sekunden. Nur inkompatible Videoformate werden umgerechnet. Die Wiedergabegeschwindigkeit ist auf maximal 2× begrenzt. Der HLS-Player puffert ungefähr 30 Sekunden tatsächliche Abspielzeit voraus: 30 Videosekunden bei 1× und 60 bei 2×. Bei aktivem Auto-Play wird erst kurz vor dem Clipende der nächste Clip derselben Kamera vorbereitet. Scheitert HLS, versucht der aktive Player die Originaldatei direkt zu öffnen. Browser ohne MediaSource-Unterstützung verwenden, soweit verfügbar, den nativen HLS-Player; dessen Puffergröße bestimmt der Browser. Echte Aufnahmelücken und ein zu langsames Speicherziel können weiterhin Unterbrechungen verursachen.

Tageszeitleiste und Clip-Fortschrittsbalken lassen sich mit Maus oder Finger ziehen: Der Player zeigt beim Ziehen die zugehörigen Videobilder und springt beim Loslassen exakt zur gewählten Position, auch über Clipgrenzen hinweg. Innerhalb desselben Clips bleibt der vorhandene Player erhalten; grau hinterlegte Bereiche im Clip-Balken sind bereits gepuffert. Pause und Geschwindigkeit bleiben beim Scrubben erhalten. Positionswechsel während des Ziehens sind auf etwa einen pro 150 ms begrenzt; die letzte Position wird beim Loslassen sofort übernommen. Der HLS.js-Player reduziert dabei das Vorausladen auf etwa sechs Videosekunden und hält bis zu 30 Sekunden Rückwärtspuffer vor. Bereits gepufferte Stellen erscheinen ohne erneute Vorbereitung; noch nicht geladene oder umzuwandelnde Stellen benötigen weiterhin Ladezeit. Aufnahmelücken werden nicht durch einen Sprung zu einem anderen Zeitpunkt überspielt. Beide Leisten sind per Tastatur bedienbar (Pfeile: 1 Sekunde, Umschalt+Pfeil: 10 Sekunden, Pos1/Ende: Anfang/Ende).

Browser-Decoderfehler führen nicht mehr sofort zum Abbruchdialog. HLS.js baut zuerst einmal den Medienpuffer an derselben Position neu auf. Bei erneuten Decoderproblemen wechselt der Player einmalig auf kompatible, bedarfsgerecht erzeugte H.264/AAC-Segmente (`compatibility=1`); dabei wird auch normalerweise kopierbares H.264 neu kodiert. Diese Segmente haben einen getrennten Cache und teilen sich dieselbe Begrenzung auf einen FFmpeg-Auftrag mit einem Thread. Es wird kein kompletter Clip vorsorglich konvertiert. Der Wechsel erhält Abspielposition, Pause und Geschwindigkeit. Netzwerkfehler können wie bisher auf die Originaldatei zurückfallen; kann der Browser deren Format nicht dekodieren, bleibt der segmentierte Kompatibilitätspfad verfügbar. Jede Wiederherstellungsstufe hat ein Zeitlimit von 20 Sekunden, und die Stufen werden pro Clip nicht endlos wiederholt. Nach dem ersten Videobild bleibt während der Wiederherstellung nur eine dezente Ladeanzeige statt des blockierenden Dialogs. Erst wenn die Wiederherstellung scheitert, erscheint eine Fehlermeldung; eine kurze Clipdauer allein wird nicht mehr als Beschädigung oder Stream-Abbruch interpretiert. Die Browserkonsole enthält Fehlerart, Wiedergabepfad (normal/kompatibel/original) und Position zur Diagnose; echte Defekte oder dauerhaft unerreichbare Speicher können weiterhin die Wiedergabe verhindern.

Bei älteren RTSP-Kameras kann MediaMTX einen Stream trotz funktionierendem FFmpeg-Abruf mit `Content-Type header is missing` ablehnen. Für das oben genannte Legacy-URL-Format aktiviert die App deshalb automatisch ein Stream-Copy-Relay. Bei aktiver Aufnahme läuft es dauerhaft, bei ausgeschalteter Aufnahme nur auf Anforderung eines Lesers; MediaMTX beendet und startet den Prozess bei Bedarf beziehungsweise Verbindungsverlust neu. Die Kamera-URL bleibt gespeichert und wird nicht durch einen lokalen Link ersetzt. Der interne RTSP-Empfänger bindet ausschließlich an `127.0.0.1` mit einem dynamisch gewählten TCP-Port; es wird kein zusätzlicher RTSP-Port im LAN freigegeben. Der kurzlebige Node-Helfer liest die gespeicherte Konfiguration, danach läuft nur FFmpeg. Hook-Befehle enthalten lediglich Kamera-Kennung und Konfigurations-Fingerprint, keine Kamera-Passwörter. FFmpeg-Ausgaben mit möglicherweise eingebetteten Zugangsdaten werden nicht ins Journal geschrieben; dort erscheinen Relay-Start, Prozess-ID und MediaMTX-Status. H.265/G.711 bleiben bei der Weiterleitung unverändert: Das behebt die Aufnahme-Anbindung, nicht die H.265-Beschränkung der direkten WebRTC-Liveansicht. Das Relay selbst kodiert nicht neu; die bestehende H.264-Konvertierung beim Fertigstellen von H.265-Bewegungsclips und gegebenenfalls bei der browserkompatiblen HLS-Wiedergabe bleibt unverändert und benötigt weiterhin CPU.

Videosegmente liegen unter `data/playback-cache/segments` und werden wiederverwendet. Es wird höchstens ein Segment gleichzeitig vorbereitet; eine erforderliche Videokonvertierung verwendet einen FFmpeg-Thread und ist auf maximal 1280×720 Pixel sowie 4 Mbit/s mit begrenztem Bitratenpuffer ausgelegt. Der H.264-Kopierpfad behält die Originalqualität. Die Ermittlung der Metadaten wartet nicht hinter der Videokonvertierung. Bei neuen Segmenten werden alte Cachedateien nach 24 Stunden bereinigt; über etwa 2 GiB werden zusätzlich die ältesten, mindestens fünf Minuten alten Segmente entfernt. Die Originalaufnahmen und Downloads bleiben unverändert. `npm run test:playback` prüft Zeitzuordnung, Segmentgrenzen, Bildgleichheit beim H.264-Kopierpfad und FFmpeg-Ausgabe und benötigt `ffmpeg` und `ffprobe`.

Abgebrochene Wiedergabeanforderungen beenden nicht mehr benötigte Segmentarbeiten. Verwenden mehrere Betrachter denselben Auftrag, bleibt dieser für die übrigen Betrachter erhalten. Metadatenprüfungen sind auf zwei gleichzeitige Prozesse begrenzt. Scheitert das Vorladen des Folgeclips, kann der Player beim Wechsel auf dessen Originaldatei zurückfallen.

Im Videobild zeigt eine dezente Einblendung die tatsächliche Aufnahme-Uhrzeit mit Sekunden und Datum in der lokalen Zeitzone des Browsers. Sie folgt der aktuellen Abspielposition, auch bei Zeitsprüngen, 2× und über Mitternacht; die Clipdauer bleibt zusätzlich am Fortschrittsbalken sichtbar. Die Zeit im Player-Kopf ist ausdrücklich als Clip-Start gekennzeichnet.

### Automatische Aufnahme- und Wiedergabetests

Voraussetzungen sind die Entwicklungsabhängigkeiten, `ffmpeg` und `ffprobe`. Für die Browserprüfung wird Chromium einmalig mit `npx playwright install chromium` installiert.

```bash
npm test
npm run test:recording
npm run test:recording:api
npm run test:playback
npm run test:playback:browser
npm run test:recording:rtsp
npm run test:legacy-rtsp:integration
npm run build
```

Der Aufnahmetest prüft offene Segmente, Vor-/Nachlauf, vollständige Bildanzahl und den Erhalt fehlerhafter Eingangsdateien. Die API-Prüfung deckt fertige Metadaten, ausgeblendete Teildateien sowie fehlende und nicht freigegebene Aufnahmepfade ab. Der Wiedergabetest prüft Zeitstempel einschließlich Sekundenbruchteilen, Mitternacht und Zeitumstellung, MP4/fMP4-Segmentierung sowie Abbruch und gemeinsame Nutzung von Aufträgen. Die Browserprüfung verwendet den echten Player mit simulierten API-Antworten in Desktop- und mobiler Chromium-Ansicht; sie prüft exakte Videobilder beim Ziehen mit Maus und Touch, Clipwechsel und Aufnahmelücken, unveränderte Scrollposition, abgebrochene Gesten und Segmentanfragen, Pause, Tastatur, maximal 2×, Folgeclip, erhaltene Aufnahmeliste und absichtliche HTTP-500-Fehler. Der RTSP-Test benötigt ein zum Betriebssystem passendes MediaMTX-Binary unter `./mediamtx` oder in `MEDIAMTX_BIN`; er veröffentlicht lokal einen Teststream, unterbricht ihn und prüft die Bild-/Tonsegmente nach Wiederanlauf. Diese Prüfungen laufen auch in GitHub Actions. Sie ersetzen keinen Dauertest mit den eigenen Kameras, Netz- und Speicherzielen; natives iPhone-Safari wird durch die mobile Chromium-Ansicht nicht abgedeckt.

Der zusätzliche Legacy-RTSP-Test simuliert gezielt eine Kamera ohne SDP-Content-Type-Header. Er prüft die Ablehnung der Direktquelle, das echte FFmpeg-Relay mit H.265/G.711, abspielbare Aufnahmen, Start/Stopp auf Anforderung, automatische Wiederverbindung und das vollständige Beenden der Relay-Prozesse. Datenbank und Medien liegen ausschließlich in temporären Testverzeichnissen.

Unter `Aufnahmen` zeigt jede Kamera außerdem den Zustand ihrer Bewegungsquelle an: aktive ONVIF-PullPoint-Verbindung, Webhook, Snapshot-Fallback, laufende Prüfung oder einen konkreten Fehler. In der Wiedergabe ist jedes Bewegungsereignis direkt mit dem daraus erzeugten Clip verknüpft; die bisherige zeitbasierte Zuordnung bleibt als Fallback für ältere Aufnahmen erhalten.

Der systemd-Dienst startet die Anwendung im Produktionsmodus und startet sie nach einem unerwarteten Ende automatisch neu. Der Endpunkt `/api/health` steht für externe Zustandsprüfungen bereit. Der Kamera-Statusmonitor läuft standardmäßig alle 60 Sekunden. ONVIF-Bewegungsereignisse und Kamera-Webhooks werden unabhängig davon verarbeitet. Für Kameras ohne zuverlässige ONVIF-Ereignisse ist zusätzlich die ressourcenschonende serverseitige Bildanalyse standardmäßig aktiv. Die automatische Netzwerksuche bleibt standardmäßig deaktiviert.

## Sicherheit & Zugriffsschutz (Cybersecurity)

ONVIFscanner legt großen Wert auf Datensparsamkeit und robuste Absicherung im LAN:

- **AuthGate (App-Passwort & PIN)**:
  - In den Einstellungen (`/settings`) kann ein Master-Passwort oder eine PIN aktiviert werden.
  - Sobald aktiv, schützt ein Anmeldedialog den Zugriff auf Kameras, Streams, Wall, Einstellungen und Aufnahmen.
  - Sichere Session-Cookies (`HttpOnly`, `SameSite=Lax`, mit 30 Tagen Gültigkeit).
  - Progressive Sperre (Brute-Force-Schutz): Nach mehreren Fehlversuchen wird der Login temporär gesperrt.
- **Passwort-Verschlüsselung auf der Festplatte (Zero Plaintext)**:
  - Alle für Kameras hinterlegten Passwörter werden vor dem Speichern in der SQLite-Datenbank mit **AES-256-GCM** verschlüsselt.
  - Der Verschlüsselungsschlüssel wird automatisch generiert und geschützt unter `data/security.json` verwaltet.
- **CSRF- & SSRF-Schutz**:
  - Strenges Origin-Gating für alle mutierenden API-Endpunkte (POST/PUT/DELETE).
  - Validierung lokaler IP-Bereiche verhindert unberechtigte Zugriffe auf externe Netze.
- **Path-Traversal-Schutz**:
  - Alle Dateizugriffe (Clips, Snapshots, Puffer) werden strikt auf erlaubte Zielverzeichnisse begrenzt.
- **HTTP Security Header**:
  - Automatische Header wie `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` und restriktive Berechtigungsrichtlinien.

### Notfall-Reset des App-Passworts

Solltest du das App-Passwort oder die PIN einmal vergessen haben oder ausgesperrt sein, kannst du den Schutz direkt über die Shell auf dem Server (z. B. im Proxmox Debian LXC) zurücksetzen:

```bash
# Interaktives Tool aufrufen (im Projektverzeichnis):
npm run reset-password

# Oder direkt via Node:
node scripts/reset-password.js
```

Das Skript erlaubt es dir, das Passwort direkt im Terminal neu zu vergeben, den Schutz vollständig zu deaktivieren oder die Dateiberechtigungen der Konfiguration zu reparieren. Alternativ kann die Datei `data/security.json` gelöscht werden, um den Auth-Schutz manuell zu entfernen.

## Speichermanagement, NAS & Notfall-Schutz

### Ausfall des Aufnahmelaufwerks

Seit v0.21.22 laufen Speicherprüfungen, Archiv-Abfragen und die Bereinigung in getrennten Hilfsprozessen statt synchron im Webserver. Ein blockierter Zugriff läuft normalerweise nach fünf Sekunden ins Zeitlimit; die Bereinigung darf bis zu 30 Sekunden laufen. Es gibt höchstens zwei gleichzeitige Prüfprozesse und eine begrenzte Warteschlange. Nicht beendbare Kernel-I/O-Prozesse belegen weiterhin ihren Platz, statt unbegrenzt neue Prozesse zu erzeugen. Datei-Downloads und direkte MP4-Streams verwenden ebenfalls isolierte Leseprozesse (maximal zwei gleichzeitig, 30 Sekunden ohne Datenfortschritt). HLS behält seine eigenen bestehenden Limits bei.

Fehlt der Speicher, deaktiviert die nächste Kamerasynchronisierung nur die Aufnahme, nicht die RTSP-Livequelle. Die gewünschte Aufnahmeeinstellung bleibt gespeichert und wird beim nächsten erfolgreichen Monitorzyklus wieder angewendet (normalerweise innerhalb von etwa einer Minute). Die Monitorseite prüft den Speicherstatus unabhängig von den Livebildern alle 30 Sekunden und zeigt einen Hinweis. Der initiale Statusabruf benötigt keinen vollständigen Archivscan mehr. Fehlende externe Zielordner werden beim normalen App-Start nicht automatisch neu angelegt. Unter Linux werden fehlende Mounts unter `/mnt`, `/media` und `/run/media` sowie während der Laufzeit bereits bekannte verschwundene Mounts erkannt; darunter darf nicht versehentlich auf die Systemplatte aufgenommen werden. Bewusst lokal angelegte, ungemountete Aufnahmeordner unter diesen Mount-Verzeichnissen werden deshalb abgelehnt.

**Wichtig:** Programmdateien, SQLite-Datenbank, temporäre Bewegungspuffer und Wiedergabe-Cache müssen auf der weiterhin verfügbaren Systemplatte liegen. Nur die fertigen Aufnahmen gehören auf das externe NVR-Laufwerk. Fallen Systemplatte, Datenbank oder der gesamte Host aus, kann die Web-App nicht unabhängig weiterarbeiten. Bei eigenen Mountpunkten außerhalb der genannten Verzeichnisse sollte zusätzlich das Betriebssystem sicherstellen, dass kein beschreibbares Ersatzverzeichnis auf der Systemplatte genutzt wird. Ein Neustart verliert die im Prozess gelernten Mountinformationen. Nicht aufgenommene Zeiträume während des Ausfalls lassen sich nicht nachträglich wiederherstellen.

`npm run test:storage` simuliert einen synchron blockierten Dateisystemzugriff im Hilfsprozess und prüft parallel antwortendes HTTP, Zeitlimit, Rückkehr des Speichers, Prozessbegrenzung, Mountschutz, Byte-Range-Lesen sowie eine unveränderte Livequelle bei deaktivierter Aufnahme. Der Test läuft auch als Teil von `npm test`; er ersetzt keinen Ausfalltest mit dem eigenen NAS und dem verwendeten Mount-Typ.

Unter `/nvr/storage` (bzw. über das Menü "Speicher") bietet ONVIFscanner vollständige Kontrolle über lokale und entfernte Speichermedien:

- **Echtzeit-Speicheranzeige**:
  - Zeigt den aktuellen Speicherplatz, belegten und freien Platz in Gigabyte sowie Prozent an.
- **NAS & Netzlaufwerke (SMB/CIFS & NFS)**:
  - Freigaben von Synology, QNAP, TrueNAS oder Linux-Servern können direkt über die Weboberfläche eingebunden werden – ganz ohne manuelles Hantieren im Terminal.
  - Automatische Integration in `/etc/fstab` für persistente Mounts auch nach einem Server-Neustart.
- **1-Klick-Rechte-Reparatur**:
  - Repariert Dateiberechtigungen (`0775`) und Eigentümer (`onvifscanner:onvifscanner`), falls ein Netzlaufwerk oder USB-Datenträger Schreibprobleme verursacht.
- **Automatischer Notfall-Pufferschutz & Retention**:
  - **Mindest-Freispeicher (Buffer)**: Garantiert, dass z. B. immer mindestens 5 GB freier Speicherplatz auf der Partition verbleiben. Fällt der freie Speicher darunter, löscht das System automatisch die ältesten Videosegmente.
  - **Vorhaltezeit (Tage)**: Begrenzt die Lebensdauer von Aufnahmen (z. B. maximal 14 oder 30 Tage gemäß DSGVO).
  - **Ordner-Hygiene**: Automatische Bereinigung verwaister temporärer Ringpuffer- und Staging-Dateien.

## Interaktive Zeitleiste & Vorfall-Prüfung

Unter `/timeline` steht eine intuitive Zeitleiste für die Überprüfung aller Überwachungsaufnahmen bereit:

- **Flexible Zoomstufen**: Umschalten zwischen 15 Minuten, 30 Minuten, 1 Stunde, 3 Stunden, 6 Stunden, 12 Stunden und 24 Stunden.
- **Visuelle Mini-Map**: Zeigt den gesamten Tagesverlauf auf einen Blick mit direkter Sprungfunktion zu auffälligen Ereignissen.
- **Farbcodierung**: Aufnahmen mit erkannten Personen, Fahrzeugen oder reinen Bewegungsereignissen sind farblich hervorgehoben.
- **Flüssiges Scrubben**: Direktes Spulen und präzise Zeitpunktauswahl synchronisiert mit der Videowiedergabe.
- **Kamera-Filter**: Einzelne Kameras gezielt isolieren oder die Gesamtsituation im Überblick betrachten.

## Zweisprachige Oberfläche (Deutsch & Englisch)

ONVIFscanner unterstützt Deutsch und Englisch vollständig:
- Schnellumschaltung direkt über das Sprach-Symbol (DE/EN) im Header oder in den Einstellungen.
- Alle Navigationselemente, Einstellungen, Kalender, Tageszusammenfassungen, Speicherstatistiken und Dialoge passen sich sofort an.
- Datums- und Zeitformate sowie Monatsnamen im Archiv und in der Zeitleiste werden automatisch in der gewählten Sprache formatiert.

## Woher kommen die Streaming-URLs?

Zuverlässige RTSP-Streaming-URLs kommen **nicht** aus dem ONVIF Device-Service-Endpunkt (`/onvif/device_service`), sondern aus dem ONVIF **Media** bzw. **Media2** Service:

- `GetProfiles` → liefert Profile (oft Main/Sub)
- `GetStreamUri` → liefert die RTSP-URL pro Profil
- `GetSnapshotUri` → liefert Snapshot-URL pro Profil

Zusätzlich prüft ONVIFscanner bekannte Herstellerpfade, z. B. Hikvision:

- Snapshot Main: `/ISAPI/Streaming/channels/101/picture`
- Snapshot Sub: `/ISAPI/Streaming/channels/102/picture`
- RTSP Main: `/Streaming/Channels/101`
- RTSP Sub: `/Streaming/Channels/102`

Wenn eine Kamera Authentifizierung verlangt, können die Zugangsdaten im UI eingetragen werden. Beim Kopieren können Credentials optional direkt an die URL angehängt werden.

## Quickstart

Voraussetzungen: Node.js 20+

```bash
npm install
npm run dev
```

Dann im Browser: http://localhost:3000

## Deployment (Debian LXC)

Schritt-für-Schritt inkl. Requirements (Node 20+, Build-Tools, `libvips` für `sharp`), systemd Service, Reverse Proxy und Updates:

Siehe: `docs/DEPLOY_DEBIAN_LXC.md`

Schnellinstallation/Update:

```bash
curl -fsSL https://raw.githubusercontent.com/Schello805/onvifscanner/main/scripts/debian-lxc/auto.sh | bash
```

Das Update verwendet einen Schnellpfad: Bereits installierte Systempakete, unveränderte npm-Abhängigkeiten und ein unverändertes Prisma-Schema werden übersprungen. Ist Git bereits aktuell, entfallen Build und Service-Neustart vollständig. Für eine erzwungene Neuprüfung und einen sauberen Rebuild:

Ab Version `0.13.2` installiert das LXC-Skript außerdem einen eng begrenzten systemd-Helper für den **1-Klick-Update-Button** im Footer. Bei einer älteren Installation muss das Update auf `0.13.2` einmalig mit dem obigen Terminal-Befehl erfolgen; danach können weitere Updates direkt in der Oberfläche gestartet werden.

```bash
FORCE_SYSTEM_PACKAGES=true FORCE_REBUILD=true curl -fsSL https://raw.githubusercontent.com/Schello805/onvifscanner/main/scripts/debian-lxc/auto.sh | bash
```

## Updates & Versions-Rollback

`npm run build` verweigert den Build, solange der systemd-Dienst dieselbe Projektinstallation verwendet. So wird `.next` nicht unter einem laufenden Aufnahme-/Webserver gelöscht. Der letzte vollständige Build wird während des Neubaus gesichert und bei einem Fehler wiederhergestellt; nach einem hart unterbrochenen Build wird die Sicherung beim nächsten Build berücksichtigt. Ein fehlgeschlagenes Update startet den Dienst nicht automatisch mit möglicherweise unpassendem Code oder Abhängigkeiten neu. Die Update-Skripte stoppen systemd/PM2 vor Paketinstallation und Build. Manuell immer zuerst `systemctl stop onvifscanner` ausführen, danach bauen und nur bei Erfolg `systemctl reset-failed onvifscanner && systemctl start onvifscanner`. Während des Stopps werden keine Aufnahmen erstellt.

### Absturzdiagnose

```bash
journalctl -u onvifscanner -n 200 --no-pager
journalctl -u onvifscanner -f
free -h
```

`oom-kill` bedeutet, dass der Kernel einen Prozess wegen Speichermangel beendet hat; die gemeldete Speicher-Spitze betrifft den gesamten Dienst einschließlich Kindprozessen. `Could not find a production build` bedeutet dagegen, dass `.next/BUILD_ID` fehlt: Dienst stoppen, einen vollständigen Build erstellen und erst danach neu starten. `Objekterkennung Timeout` oder `RAM-Limit` unterdrückt bei aktivem Objektfilter die Benachrichtigung; es ist kein bestätigter Objektalarm. Auf schwacher Hardware kann `OBJECT_DETECTION_MODEL_BASE=lite_mobilenet_v2` in der Environment-Datei die KI entlasten (mit geringerer Erkennungsqualität); Änderungen benötigen einen Dienstneustart. RTSP-Protokollfehler einzelner Kameras und Paketverluste müssen zusätzlich an Quelle, Stream-URL und Netzwerk geprüft werden.

ONVIFscanner nutzt offizielle Git-Tags und GitHub-Releases (`v0.16.0`, `v0.15.14`, etc.). Sollte ein Update unerwartet Probleme bereiten, kann jederzeit auf eine vorherige Version zurückgesetzt werden.

### 1-Klick Update & Rollback (Web-Oberfläche)
Im Footer zeigt die Versionsanzeige (z. B. `Rev. v0.16.0`) den aktuellen Versionsstatus an:

Die Prüfung läuft ohne Blockieren der Seite im Hintergrund: zuerst wird die tatsächlich laufende Serverversion lokal abgefragt, anschließend GitHub. Browser-Caches sind höchstens 60 Sekunden gültig und gelten nur für dieselbe bestätigte Serverversion; das Update-Flag wird immer neu aus den Versionsnummern berechnet. Geprüft wird beim Seitenwechsel, bei Rückkehr zum Tab sowie jede Minute im sichtbaren Tab. Ein bereits installiertes Update wird damit auch bei einer lange geöffneten Oberfläche erkannt. Scheitert die Prüfung, erscheint „Prüfung nicht möglich“ statt eines unbegrenzt beibehaltenen Update-Hinweises. Nach einem 1-Klick-Update wird der Cache gelöscht. Die Anzeige beschreibt die aktive Serverversion, nicht nur eine bereits per `git pull` heruntergeladene Version, die noch nicht gebaut oder gestartet wurde.

`npm run test:version:browser` prüft alte Layout-Versionen und Browser-Caches, fehlerhafte gespeicherte Update-Flags, Netzwerkausfälle, verspätete Antworten sowie die Versionskontrolle während eines 1-Klick-Updates in Chromium.

- **1-Klick Update:** Aktualisiert auf die neueste Version von GitHub.
- **Rollback / Version wechseln:** Aus einem Dropdown kann direkt eine beliebige vorherige Release-Version (oder `main`) ausgewählt und per Klick aktiviert werden.
- **Automatisches Datenbank-Backup:** Vor jedem Update oder Rollback wird die SQLite-Datenbank automatisch gesichert (`data/onvifscanner.db.backup-*`).

### Rollback über das Terminal (CLI)
Sollte die Web-App nach einem fehlerhaften Stand nicht mehr erreichbar sein, steht ein interaktives CLI-Tool bereit:

```bash
# Interaktives Rollback-Menü (zeigt die letzten Tags zur Auswahl):
npm run rollback

# Oder direkt mit Zielversion aufrufen:
npm run rollback v0.15.14
```

## Konfiguration (Environment)

- `NEXT_PUBLIC_REPO_URL` (optional): URL, die im Header/Footer als “Repo/GitHub” verlinkt wird.
- `ALLOW_PUBLIC_SCAN` (default `false`): Wenn `true`, sind auch öffentliche IP-Ranges im CIDR-Scan erlaubt.
- `SCAN_MAX_HOSTS` (default `4096`): Oberes Limit der Hosts pro Scan-Request.
- `SCAN_CONCURRENCY` (default `128`): Standard-Concurrency beim IP/Port-Scan.
- `SCAN_TIMEOUT_MS` (default `1200`): Default-Timeout pro Socket/FETCH.
- `WS_DISCOVERY_TIMEOUT_MS` (default `1800`): Wartezeit auf WS-Discovery Antworten.
- `SCAN_VENDOR_MAX_DEVICES` (optional): Begrenzung der Vendor-/URL-Prüfung pro Scan.
- `VENDOR_PROBE_CAMERA_BUDGET_MS` (default `2500`): Zeitbudget pro Kamera für Hersteller-/URL-Prüfung.
- `THUMBNAIL_MAX_CONCURRENCY` (default `2`): Max. parallele Thumbnail-Requests.
- `THUMBNAIL_SHARP_CONCURRENCY` (default `2`): `sharp`/libvips Parallelität.
- `THUMBNAIL_CACHE_TTL_MS` (default `10000`): Kurzzeit-Cache für generierte Vorschaubilder.
- `MOTION_BUFFER_SEGMENT_SECONDS` (default `5`): Länge der temporären Ringpuffer-Segmente für Bewegungsaufnahmen.
- `MOTION_BUFFER_DIR` (default `data/motion-buffer`): Lokales Verzeichnis für den temporären Ringpuffer.
- `MOTION_STAGING_DIR` (default `data/motion-staging`): Arbeitsverzeichnis zum Zusammenführen eines Bewegungsclips.
- `ENABLE_MOTION_DETECTION` (default `true`): Aktiviert die serverseitige Bildanalyse für Kameras ohne gesunde ONVIF-Ereignisquelle.
- `MOTION_DETECTION_INTERVAL_MS` (default `3000`): Zielintervall der serverseitigen Bildanalyse; laufende Zyklen überlappen sich nicht.
- `MOTION_DETECTION_CONCURRENCY` (default `2`): Maximal parallel analysierte Kamerabilder; kleinere Werte begrenzen CPU-Spitzen.
- `MOTION_CONFIRMATION_FRAMES` (default `2`): Anzahl aufeinanderfolgender Bilder, in denen eine Änderung bestehen muss; reduziert kurze Bildfehler und Fehlalarme.
- `MOTION_ANALYSIS_WIDTH` (default `192`): Breite der CPU-schonenden Graustufen-Bewegungsanalyse.
- `MOTION_SOURCE_WIDTH` (default `768`): Breite des nur bei erkannter Bewegung nachgeladenen Detailbildes für Objekterkennung und Benachrichtigung.
- `MOTION_PIXEL_THRESHOLD`, `MOTION_AREA_THRESHOLD`, `MOTION_MEAN_THRESHOLD`: Optionale Feineinstellung für Pixel-, Flächen- und mittlere Differenzschwelle.
- `ENABLE_OBJECT_DETECTION` (default `true`): Erlaubt die pro Kamera aktivierbare lokale Person-/Fahrzeug-/Tiererkennung.
- `OBJECT_DETECTION_MODEL_BASE` (default `lite_mobilenet_v2`): Qualitätsstufe der lokalen COCO-SSD-Erkennung. `lite_mobilenet_v2` reduziert CPU-Last, erkennt kleine Objekte aber ungenauer.
- **Lokale Kennzeichenerkennung:** Im Kamera-Dialog optional pro Kamera aktivierbar. Nach bestätigter Bewegung wird nur bei einem erkannten Fahrzeug die lokale Tesseract-OCR gestartet. Die Bewegungsmaske gilt auch für OCR, erkannte Kennzeichen erscheinen strukturiert im Protokoll und Bilder werden nicht an einen Cloud-Dienst übertragen.
- `OBJECT_DETECTION_MODEL_URL` (optional): Eigene lokale oder erreichbare URL für das COCO-SSD-Modell. Ohne Angabe wird beim ersten Einsatz das Standardmodell geladen; Kamerabilder verlassen den Server nicht.
- `OBJECT_DETECTION_TIMEOUT_MS` (default `25000`): Maximale Laufzeit einer einzelnen KI-Analyse nach dem Modellstart; länger wartende Bilder werden nicht mehr analysiert.
- `OBJECT_DETECTION_INIT_TIMEOUT_MS` (default `90000`): Separates Zeitlimit für Laden und Aufwärmen des KI-Modells.
- `OBJECT_DETECTION_MAX_RSS_MB` (default `512`): RAM-Watchdog des isolierten KI-Prozesses in MiB. Linux prüft zusätzlich während der Analyse; auf anderen Systemen wird nach Modellstart/Analyse geprüft. Ein höheres Limit benötigt entsprechend freien Arbeitsspeicher.
- `OBJECT_DETECTION_RETRY_MS` (default `30000`): Pause nach Timeout, Prozessfehler oder überschrittenem RAM-Limit; verhindert Neustart-Schleifen.
- `NTFY_IMAGE_WIDTH` (default `960`) und `NTFY_IMAGE_QUALITY` (default `82`): Qualität des separat geladenen Alarmbildes für Ntfy.

Hinweis: Thumbnails werden separat nach dem Scan geladen. Wenn kein Bild abrufbar ist, bleibt die Kamera trotzdem in der Ergebnisliste und der Grund steht im Kamera-Log.

## Lizenz

Siehe `LICENSE` und `NOTICE`.

## Nutzung im Heimnetz

Dieses Tool ist für das eigene Heimnetz/LAN gedacht. Standardmäßig akzeptiert der CIDR-Scan nur private IP-Bereiche (RFC1918).

Thumbnails: Wenn aktiviert, werden pro gefundenem ONVIF-Gerät zusätzlich Snapshot-URLs aufgerufen (Image-Download), um eine Vorschau zu zeigen.

## Development Notes

Architektur: `docs/ARCHITECTURE.md`
Troubleshooting: `docs/TROUBLESHOOTING.md`

## Contributing

Siehe `CONTRIBUTING.md`.
