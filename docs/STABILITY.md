# Betriebs- und Entwicklungsgrenzen ab 0.25.0

## Module statt Seiten-Monolith

- `WebRtcPlayer` rendert Video und Bedienelemente. `useLiveConnection` besitzt Transport, Verbindungen und deren Aufräumen.
- `liveConnectionState` ist ein reiner Zustandsautomat. Jede Quelle und jeder Transportwechsel erhält eine Generation. Späte Ereignisse einer alten Generation dürfen den neuen Zustand nicht verändern.
- `useWallLiveStreams` besitzt pro Kamera genau einen Vorbereitungszustand und optional ein vorbereitetes Profil. Start, Qualitätswechsel, Fehler und Stoppen verwalten keine unabhängigen URL-/Lade-/Fehler-Schalter mehr. Eine fehlgeschlagene Umschaltung darf das bestehende Profil nicht zerstören. Stoppen bricht auch noch laufende Vorbereitungen ab. Das Smartphone-Limit zählt angefragte Streams mit.
- Ein vorbereitetes Profil ist noch kein nachgewiesenes Videobild. Erst das `playing`-Ereignis schaltet den Transportzustand auf „playing“. Ebenso bedeutet REC erst nachgewiesenes Dateiwachstum, nicht nur eine Einstellung.
- `CameraActivityLog` und `cameraEditDraft` sind aus der Kamera-Seite ausgelagert. `selectPlaybackClips` enthält die unabhängig testbare Such-, Filter- und Sortierlogik der Wiedergabe. Die übrigen Seiten werden schrittweise weiter zerlegt, nicht in einem riskanten Komplettumbau.
- `src/server/thumbnail.ts` ist eine framework-unabhängige Request-/Response-Bildverarbeitung. Der Next-Endpunkt ist nur ein Adapter. Derselbe Code läuft im Aufnahme-Dienst; es gibt keine zweite, abweichende Bewegungserkennung.

Neue Funktionen gehören in ihr Fachmodul, nicht zurück in die großen Seiten. Transportzustände, Benutzerabsicht und tatsächlich beobachteter Aufnahmezustand sind unterschiedliche Daten und dürfen nicht gleichgesetzt werden. Änderungen an Schnittstellen zwischen Prozessen müssen rückwärtskompatibel bleiben oder einen geplanten Neustart beider Dienste vorsehen.

## Optional: Aufnahme und Analyse als eigener Dienst

Der bisherige gemeinsame Start bleibt aus Kompatibilitätsgründen Standard. Der getrennte Betrieb wird **nicht ungefragt aktiviert**. Nach einem erfolgreichen Build steht die Bildanalyse als `.next/capture-thumbnail.cjs` bereit. Zur Laufzeit benötigt sie keinen Next-Webserver und keinen TypeScript-Compiler.

Der Capture-Dienst besitzt MediaMTX, Kameraüberwachung, Aufnahmeprüfung, Bewegungsanalyse und Alarmierung. Sein Bildanalyse-Endpunkt ist ausschließlich auf `127.0.0.1:3101` gebunden, akzeptiert nur den internen Token und lehnt Browser-Origin-Anfragen ab. Die Prozesse lesen dieselbe lokale SQLite-Datenbank. Der Webserver liest den aktuellen Capture-Status aus der atomar geschriebenen `data/operations.json`; der Status wird nicht nur einmal beim Start geladen.

### Aktivieren unter Debian/LXC

Voraussetzungen: Version 0.25.0 erfolgreich gebaut, MediaMTX eingerichtet, beide Dienste verwenden denselben App-Benutzer und dasselbe Arbeitsverzeichnis. Die folgenden Befehle ändern Systemdienste und sind vom Administrator auszuführen:

```bash
cd /opt/onvifscanner
sudo systemctl stop onvifscanner
sudo sed -i '/^ONVIF_CAPTURE_EXTERNAL=/d' /etc/onvifscanner/onvifscanner.env
printf '\nONVIF_CAPTURE_EXTERNAL=true\n' | sudo tee -a /etc/onvifscanner/onvifscanner.env
sudo install -m 0644 deploy/onvifscanner-capture.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now onvifscanner-capture
sudo systemctl start onvifscanner
```

Danach beide Protokolle prüfen:

```bash
journalctl -u onvifscanner-capture -n 100 --no-pager
journalctl -u onvifscanner -n 100 --no-pager
```

Ein PID-Lock verhindert den versehentlichen doppelten Aufnahme-Start. Bei Problemen nicht einfach die Sperrdatei löschen: zuerst prüfen, ob der angezeigte Prozess noch läuft. Zur Rückkehr den Capture-Dienst stoppen und deaktivieren, `ONVIF_CAPTURE_EXTERNAL=false` setzen und anschließend den Webdienst neu starten.

`systemctl restart onvifscanner` startet im getrennten Betrieb die Aufnahme nicht neu. Ein gezielter Capture-Neustart, Host-Ausfall, fehlender Speicher oder ein Kamera-Ausfall kann weiterhin eine Aufnahmelücke verursachen. CPU und RAM bleiben gemeinsame Ressourcen. Änderungen am Capture-Code werden durch einen geplanten `systemctl restart onvifscanner-capture` übernommen; ein reines Frontend-Update ist kein vollständiger Capture-Rollout. Bei Paket-/Prisma-Änderungen müssen beide Dienste angehalten werden; der Updater berücksichtigt das.

Die optionale automatische Netzwerksuche verwendet weiterhin die Web-API und kann während eines Web-Ausfalls pausieren. Bei aktiviertem App-Zugriffsschutz benötigt sie einen identischen, zufällig erzeugten `INTERNAL_WORKER_TOKEN` in der gemeinsamen Environment-Datei. Aufnahme und Bildanalyse selbst verwenden ihren eigenen lokalen Analyse-Endpunkt.

## Lastmessung und Prüfung des getrennten Betriebs (0.26.0)

Ab 0.29.0 startet `server.js` einen einzigen Ressourcensammler im Webprozess. Er misst alle fünf Sekunden auch ohne Browser und persistiert höchstens die letzten 30 Minuten als atomar ersetzte Datei `data/resource-history.json` (0600) im lokalen App-Datenverzeichnis, nicht auf dem NVR-Aufnahmelaufwerk. Checkpoints erfolgen alle 30 Sekunden und beim sauberen Dienstende; ein Absturz kann die letzten 30 Sekunden verlieren. Der Sammler überlappt keine Messungen. API-Abfragen greifen auf denselben Zustand zu und vervielfachen die Arbeit nicht. Ein Schreibfehler wird sichtbar und später erneut versucht; die In-Memory-Messung läuft weiter. Bei gestopptem Webdienst entstehen Lücken, auch wenn der separate Capture-Dienst weiterläuft. Reines `next dev` startet keinen Hintergrundsammler. Kameraaufnahmen und deren Datenbank bleiben unverändert.

Ab 0.28.1 werden die zum Betriebsmodus passenden Node-Kategorien und die Kategorien MediaMTX, Wiedergabe/Export, Bildverarbeitung, Speicherprüfung sowie weitere Hilfsprozesse in fester Reihenfolge angezeigt. Nicht erfasste Hilfsprozesse ergeben 0 aktuelle Prozesse/RSS/CPU, keine übernommenen Altwerte. Ein späterer Prozessstart beginnt wieder mit unbekanntem CPU-Delta. Das Fehlen eines Bild-Hilfsprozesses sagt nichts über die Bildanalyse im gemeinsamen Node-Prozess aus. Platzhalter ohne Prozesse zählen nicht als gültige CPU-Erstmessung im Verlauf.

Ab 0.28.0 zeigt die Ressourcenansicht einen 30-Minuten-Verlauf (CPU/RAM der erfassten App-Prozesse, nicht gesamte Hostlast). Stichproben kommen nur bei sichtbarer Ansicht alle fünf Sekunden hinzu. Maximal 361 Zeit-Buckets werden im Browser-Tab in `sessionStorage` gehalten, ohne Datenbank- oder Server-Hintergrundjob. Neuladen und Bereichswechsel erhalten den Verlauf im gleichen Tab; Pausen über 15 Sekunden und fehlende Werte unterbrechen die Linie. Neue/kurzlebige Prozesse können noch keine CPU-Messung beitragen. Das Einstellungsmenü scrollt nicht mehr separat oder feststehend; dafür dient das normale Seitenscrollen.

Seit 0.27.1 sind **Kamerastatus**, **Aufnahmeprotokoll**, **Bewegungsdiagnose** und **CPU & RAM** direkt im Einstellungsmenü integriert, ohne zusätzliches Registermenü im Inhalt. Ressourcen sind direkt unter `/einstellungen#resources` erreichbar. Der alte Link `#operations` wird auf `#cameras` umgeschrieben. Auf kleineren Desktop-Bildschirmen bleibt das gesamte seitliche Menü durch Scrollen erreichbar.

Ab 0.27.0 ist die Einstellung eine normale Seite unter `/einstellungen`. Das Menü führt zu Allgemein, Benachrichtigungen, Sicherheit, Backup, Betriebsstatus und Kameragesundheit. Direkte Links auf `#operations` und `#health` bleiben beim Neuladen erhalten. Es gibt keine modale Scrollsperre; auf dem Smartphone wird der Bereich über eine native Auswahl gewechselt. Diagnose-Polling endet beim Bereichswechsel oder Verlassen der Seite.

Seit 0.26.1 liegen alle folgenden Diagnoseansichten unter **Einstellungen → Betriebsstatus**. Die Stream- und Verbindungsübersicht liegt unter **Einstellungen → System- & Kameragesundheit**, nicht mehr als eigener Menüknopf oder zusätzliches Modal. Die Monitorseite behält ihre kompakten, weiterhin aktualisierten REC-Nachweise.

Unter Betriebsstatus → **CPU & RAM** erscheint die Linux-Prozessaufteilung. Sie wird nur bei geöffneter Registerkarte und sichtbarer Seite alle fünf Sekunden abgefragt; gleichzeitige Anfragen teilen einen gecachten Messzyklus. Die erste CPU-Messung benötigt zwei Stichproben. CPU bezieht sich auf verfügbare CPU-Kapazität, einschließlich lesbarer cgroup-v2-Limits. RSS-Summen zählen geteilte Seiten möglicherweise mehrfach und entsprechen nicht der gesamten Host-RAM-Anzeige im Footer. Kurzlebige Prozesse zwischen Messungen können fehlen. Ohne lesbares `/proc` wird keine scheinpräzise Aufteilung angezeigt.

Nur der Webprozess, der anhand Arbeitsverzeichnis und Skript geprüfte Capture-Prozess und ihre Kinder werden berücksichtigt. Kommandozeilen, RTSP-Adressen und Zugangsdaten verlassen den Sampler nicht. Im gemeinsamen Node-Prozess lassen sich Web und Analyse nicht ehrlich trennen; ebenso nutzt MediaMTX dieselben Ressourcen für Aufnahme und Live.

Nach Aktivierung des Capture-Dienstes auf dem NVR ausführen:

```bash
cd /opt/onvifscanner
npm run check:capture
```

Der Befehl benötigt Leserechte auf die App-Prozesse (gleicher Benutzer oder root). Er prüft systemd-Hauptprozesse, Aufnahme-Lock, tatsächliches External-Capture-Environment, MediaMTX und frische Kamera-Prüfstände. Er verändert keine Dienste und startet nichts neu. `statusAdvanced: false` nach sechs Sekunden kann wegen eines längeren Monitorintervalls auftreten. `writing: 0` ist bei ausschließlicher Bewegungsaufnahme ohne Ereignis möglich. Beides ist kein Beweis einer Störung oder lückenloser Aufnahme.

Die echte Neustartprüfung bleibt eine bewusste Administratoraktion: während einer laufenden Aufnahme Capture-/MediaMTX-PIDs notieren, nur `onvifscanner` neu starten und danach gleiche Capture-/MediaMTX-Prozesse, Dateiwachstum sowie dekodierbare Clips vor und nach dem Neustart prüfen. Ein zusätzlicher 24–72-Stunden-Test mit echten Kameras und Speicherausfällen ist weiterhin erforderlich. Ohne Serverzugriff kann die Entwicklung diese Betriebsprüfung nicht durchführen.

## Update-Ablauf

1. Vor dem Umbau werden Ausgangscommit, Versionsdaten und Installationsmarker festgehalten. Ein SQLite-`VACUUM INTO` erzeugt einen konsistenten Snapshot einschließlich bereits bestätigter WAL-Inhalte, nicht nur eine Kopie der Hauptdatei.
2. Der Build wird mit Typ- und Lint-Prüfung erstellt. Bei unveränderten Paketen und Schema ist Staging bei laufendem Betrieb möglich.
3. Ein separater, nur lokal erreichbarer Preflight-Prozess startet den Kandidaten. Er bietet ausschließlich den Health-Endpunkt an und startet weder Kamera-Verbindungen noch Aufnahme noch Bewegungserkennung.
4. Der vorherige Build bleibt bis zur erfolgreichen Aktivierung erhalten. Der neue Dienst muss dreimal hintereinander mit der erwarteten Version **und** der beim Prozessstart festgehaltenen Build-ID antworten.
5. Bei Fehlern werden Code, Build und gegebenenfalls alte npm-Abhängigkeiten wiederhergestellt. Die Datenbank wird **nicht automatisch zurückgesetzt**; bestätigte Ereignisse und Einstellungen sollen nicht durch ein altes Backup überschrieben werden.

Deshalb sind automatische Updates auf ein unverändertes Datenbankschema beschränkt. Ein Schemawechsel wird zur kontrollierten Migrationsplanung abgebrochen, nicht stillschweigend mit `--accept-data-loss` erzwungen. Bestehende Builds ohne Release-Metadaten werden zusätzlich anhand einer erreichbaren laufenden Version geprüft. Builds aus uncommitteten Quellen oder widersprüchliche Versions-/Commit-Zuordnungen werden nicht als sichere Rollback-Grundlage akzeptiert.

Ein fehlgeschlagener Rollback bleibt sichtbar und lässt Dienste im Zweifel gestoppt, statt einen gemischten Code-/Build-/Paketstand zu starten. Wiederherstellungswerkzeuge liegen während eines Updates außerhalb des Git-Checkouts in `data/.update-state/tools`. Vor einem neuen Versuch muss eine offene Transaktion abgeschlossen oder zurückgerollt werden.

Scheitert nur das Aufräumen nach bereits bestätigter Bereitschaft, bleibt die neue Version aktiv. Das wird als offene Bereinigung markiert, nicht als Grund für einen riskanten Rollback eines bereits teilweise gelöschten Backups. Nach Klärung der Dateirechte die Health-Prüfung und `commit` erneut ausführen.

Bei einem manuell gestarteten, nicht verwalteten Webprozess wird das Update verweigert, bis dieser angehalten wurde. Ohne systemd/PM2 wird ein vorbereiteter Build nicht als erfolgreich gestartete App ausgegeben. Nach manuellem Start:

```bash
node data/.update-state/tools/transaction.cjs health
node data/.update-state/tools/transaction.cjs commit
```

Bei abweichendem Port oder Host `UPDATE_HEALTH_URL` passend setzen. Wiederherstellung nur bei gestoppten betroffenen Diensten mit `node data/.update-state/tools/transaction.cjs rollback` ausführen. Ein fehlender vorheriger Build erlaubt keinen automatischen Rollback. Die Schutzmechanismen gelten ab Ausführung des neuen Update-Skripts; bereits installierte alte Helper werden erst mit dem Update ersetzt.

Die Update-Automatik gilt für die Standarddatenbank `data/onvifscanner.db`. Abweichende Datenbankpfade werden vor automatischen Änderungen abgewiesen, damit nicht versehentlich die falsche SQLite-Datei gesichert oder bearbeitet wird.

## Speicher-Dashboard ab 0.30.0

Ab 0.31.1 gilt der GB-Aufnahmepuffer nur für Standardziele, kamerazugewiesene Ziele und Ziele mit vorhandenen Aufnahmen. Nachweislich leere, ungenutzte Ziele (z. B. das Betriebssystemlaufwerk) lösen keine GB-Pufferwarnung aus. Unbekannte Archivzustände unterdrücken den Schutz nicht. Hintergrund-Probes prüfen unzugewiesene Ziele begrenzt auf Aufnahmen; die Oberfläche nutzt das Archiv-Inventar. Die allgemeine 85%-Belegungswarnung und Fehlerhinweise bleiben unabhängig davon aktiv. Aufbewahrung und Löschschutz werden nicht verändert.

Die Oberfläche verwendet ausschließlich die neuen Pfade `POST /api/nvr/storage/cleanup/preview` und `POST /api/nvr/storage/cleanup/confirm`. Damit kann ein alter Backend-Stand eine Vorschau-Anfrage nicht versehentlich als alte direkte Bereinigungsanfrage interpretieren (die neuen Pfade liefern dort 404). Bei Dateisystem-Timeouts kann die Zahl bereits ausgeführter Teillöschungen unbekannt sein; die Antwort weist darauf hin. Neu vorschauen statt einen verbrauchten Token erneut auszuführen. Metadatenfehler nach erfolgreichem Dateilöschen behalten die bestätigten Löschzahlen bei.

Kapazitätsprüfungen, Archivstatistiken und Löschvorschauen laufen im isolierten Storage-I/O-Worker mit den bestehenden Zeitlimits, Mountprüfungen und Warteschlangenlimits. Archivzählungen werden 60 Sekunden gecacht; aktuelle Kapazitäten stammen separat aus dem Probe-Ergebnis. Mehrere Pfade mit gleicher vom Betriebssystem gelieferter Dateisystem-ID werden in der Gesamtkapazität nur einmal gezählt. Kamera-REC in der Übersicht benötigt frischen Dateiwachstumsnachweis. Der Verbrauch „24h“ summiert Dateien mit jüngstem Änderungsdatum, nicht die tatsächlichen geschriebenen Bytes oder Netzwerkbitrate; laufende Segmente können darin vollständig enthalten sein.

Die manuelle Cleanup-API akzeptiert keine rohe Löschliste mehr. `POST {action:"preview",targetId?}` erzeugt einen lokalen, einmal verwendbaren 0600-Manifest-Token mit fünf Minuten Laufzeit. `POST {action:"execute",token}` prüft Zielpfad und Regeln erneut, konsumiert den Token atomar und löscht nur Manifest-Dateien mit unverändertem Gerät, Inode, Größe und Änderungszeit, innerhalb des kanonischen Aufnahmeverzeichnisses. Dateien jünger als fünf Minuten bleiben geschützt; die Notfallreserve betrifft nur Dateien älter als 48 Stunden. Geänderte/verschwundene Clips werden übersprungen; automatische Retention kann parallel Dateien entfernen. Kein Undo: Bestätigtes Löschen ist endgültig. Grenzen: 5000 Clips und 32 Ziele pro Vorschau, maximal 20 offene Vorschauen. Bei Fehlern vor Vorschauerstellung bleibt alles unverändert; nach Teilfehlern die gemeldeten Ergebnisse prüfen und neu vorschauen. Die automatische Retention respektiert die globale `autoCleanup`-Einstellung und benötigt weiterhin keine manuelle Bestätigung pro Lauf.

`scripts/storage-observer.js` läuft im Capture-Monitor (eingebettet oder getrennt), nicht abhängig vom Browser. Minuteweise, schreibgeprüfte Probes erzeugen `data/storage-telemetry.json` mit höchstens 24 Stunden/1441 Punkten pro Ziel. Ausfälle werden nicht als 0%-Belegung gezeichnet. `data/storage-alerts.json` enthält separate, standardmäßig deaktivierte Ziel-Opt-ins ohne Datenbankschemaänderung. Warnungen über den bestehenden ntfy-Server/Topic benötigen zwei aufeinanderfolgende Zustandsprüfungen; Wiederholungsversuche und schnelle Wechsel sind mindestens fünf Minuten begrenzt. Keine Kamera-Snapshots werden hierfür versendet. Deaktivierte Ziele werden nicht geprüft, unbekannte/beschäftigte Probes nicht als neuer Ausfall alarmiert. Bei gestopptem Capture-Monitor gibt es keine neuen Speicher-Verlaufspunkte oder Warnungen. Lokale Statusdateien gehören ins App-Datenverzeichnis, nicht auf das Aufnahmelaufwerk.

`npm run test:storage` prüft zusätzlich Vorschau ohne Löschung, Dateiänderung/Replay/Tokenablauf, Schutz fremder und junger Dateien, Verbrauch, Dateisystem-Deduplizierung, Opt-in, ntfy und Zustandswechsel. `npm run test:storage:browser` prüft mobile/desktop Darstellung, Details, Warnungs-Checkbox, Vorschau/Abbruch/Bestätigung und Datenbeibehaltung bei Aktualisierungsfehlern.

## Reproduzierbare Stabilitätstests

### Bewegungsmarkierungen ab 0.31.0

Die Wiedergabe lädt die Ereignisse des aktiven Kamera-/Clipzeitraums über `/api/nvr/event-markers` zusätzlich direkt aus dem indizierten Alarmprotokoll, ohne Archivlaufwerk-Inventur. So hängt die Einblendung nicht am Limit der Tagesübersicht. Maximal 5000 Ereignisse pro begrenzter Anfrage (höchstens 24 Stunden), Abbruch beim Clipwechsel, Aktualisierung alle 30 Sekunden nur bei aktivierter Markierung und sichtbarer Seite. Alte Tagesereignisse bleiben Fallback bei API-Fehlern. Auf dem separaten Capture-Dienst neue Geometrie erst nach geplantem Capture-Neustart verfügbar.

Bestätigte Server-Bildanalyse-Ereignisse ergänzen ihre `objectDetections`-JSON-Einträge um `sourceWidth`, `sourceHeight` und `normalizedBbox`; vorhandene Pixel-`bbox` bleibt für Kompatibilität erhalten. Kein Datenbankschemawechsel. Alte Pixelboxen ohne Quellmaße werden nicht auf die Videoauflösung umgedeutet. Reine native ONVIF-Ereignisse und diffuse Ereignisse ohne begrenzten Bewegungsbereich können zeitlich angezeigt werden, aber kein erfundenes Rechteck erhalten. Die Ereigniszeit ist die gespeicherte Server-/Kamera-Ereigniszeit, keine Garantie für latenzfreie, framegenaue Kamerazeitsynchronisation.

Die Wiedergabe zeigt eine statische Ereignisposition drei Sekunden lang ab dieser Ereigniszeit, keine Objektverfolgung oder Markierung über die gesamte Clipdauer. Zuordnung nach Kamera, Clip und absolutem Zeitstempel; Offset und Dauer werden in Videosekunden ausgewertet, nicht nach Echtzeit-Timern. Die Zeichenfläche berücksichtigt `object-contain` und Letterboxing anhand der tatsächlichen Videomaße. Das Overlay ist nicht anklickbar, verändert weder Quelle noch Playback-Rate/Seek und wird nicht in Downloads eingebrannt. Multi-Ansichten verwenden nur die jeweils geladenen Ereignisse. Unterschiedliche Ausschnitte zwischen Snapshot- und Aufnahmeprofil können geometrisch nicht automatisch ausgeglichen werden.

Tests: `npm run test:motion-policy` enthält Geometrie, ungültige Daten, Altbestand, Mitternacht und Ereignisfenster. `npm run test:motion-overlay:browser` prüft mit synthetischem H264-Video Seek, 2×, Resize, Letterboxing, Quell-Offset, Kamerwechsel und Umschaltung ohne Video-Neuladung.

- `npm test`: Fachlogik, 10000 Stream-Zustandswechsel, Rücknahme alter Ereignisse, exklusiver Capture-Besitz und Update-Fehlerszenarien.
- `npm run test:update-workflow`: echte lokale Git-Fixtures mit nachgebildeten Dienst-/Build-Befehlen; prüft den Shell-Ablauf inklusive Rückfall nach einer fehlgeschlagenen Bereitschaftsprüfung, ohne echte Systemdienste zu verändern.
- `npm run test:wall-streams:browser`: konkurrierende Starts, Stoppen während des Starts, fehlgeschlagener Qualitätswechsel und Smartphone-Limit.
- `npm run test:live-start:browser`: WebRTC/HLS, hängende Anfragen und wiederholtes Öffnen/Schließen. `SOAK_CYCLES=100` verlängert den Test.
- Nach dem Build: `npm run test:capture-api` prüft echte Bildverarbeitung mit einer lokalen Kamera-Fixture, konsistentes SQLite-Backup und Frontend-Neustarts ohne Analyse-Unterbrechung.
- `npm run test:preflight`: Kandidatenstart, Umbenennen des Build-Verzeichnisses und Ablehnung einer falschen Runtime-Version ohne Capture-Nebenwirkungen.
- `RTSP_SOAK_SECONDS=120 npm run test:recording:rtsp`: synthetische Kamera, erzwungener Abbruch, Wiederanlauf, vollständiges Dekodieren der resultierenden Clips und eine RSS-Speicherobergrenze für MediaMTX. Erlaubt sind 7–900 Sekunden.

Die GitHub-Action **Extended stability checks** ist für längere, bewusst gestartete Prüfungen verfügbar. Die normale CI führt die kurzen Regressionstests automatisch aus. Diese Tests ersetzen weder einen mehrtägigen Betrieb mit realen Kameras noch native iPhone-/Safari-Prüfungen. Sie dienen als wiederholbare Freigabeschranke, nicht als Garantie für fehlerfreie Hardware oder Netze.
