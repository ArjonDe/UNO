# Stadtbaron Lüdenscheid – 3D-Multiplayer-Kartenspiel im Browser

Ein Ablege-Kartenspiel für **2–6 Spieler** mit 3D-Spieltisch, 3D-Karten und Flip-Animationen.
Es läuft komplett im Browser und braucht **keinen eigenen Server**: Die Spieler verbinden sich direkt per WebRTC ([PeerJS](https://peerjs.com/)).

## Dateien

Alle Dateien liegen flach im Hauptverzeichnis, es gibt keine Unterordner:

| Datei        | Inhalt                                                                |
|--------------|-----------------------------------------------------------------------|
| `index.html` | Grundgerüst, bindet alle anderen Dateien ein                          |
| `style.css`  | Dark-UI/Glassmorphism, 3D-Tisch, 3D-Karten, Animationen, Responsive   |
| `network.js` | PeerJS-Verbindungen, Lobby, Heartbeat, Zustandssynchronisation        |
| `game.js`    | Regeln (Host-Engine), Darstellung, Animationen, Web-Audio-Sounds      |
| `README.md`  | Diese Anleitung                                                       |

Bilder, Icons und Sounds werden per Inline-SVG, CSS und Web Audio API erzeugt. Das Wappen (Spielbild auf Kartenrückseiten und im Logo) steckt als eingebettete Data-URI in `style.css` (Variable `--wappen`), das Favicon in `index.html`. Es gibt also keine Mediendateien zum Hochladen.

## Veröffentlichen mit GitHub Pages

1. Ein neues Repository auf GitHub anlegen (z. B. `stadtbaron-luedenscheid`).
2. **Add file → Upload files** wählen und die 5 Dateien per Drag & Drop hochladen, dann **Commit changes**.
3. Unter **Settings → Pages** bei *Source* „Deploy from a branch“ einstellen, Branch `main` und Ordner `/ (root)` wählen und **Save** klicken.
4. Nach 1–2 Minuten ist das Spiel unter `https://<dein-name>.github.io/<repo-name>/` erreichbar.

## So wird gespielt

1. **Namen eingeben** (Pflichtfeld) und einen Avatar wählen oder ein eigenes Bild hochladen. Das Bild wird im Browser auf 128×128 px verkleinert.
2. **Lobby erstellen.** Du bekommst eine 6-stellige Lobby-ID und einen Einladungslink wie `…/index.html?lobby=ABC123`.
3. **Freunde einladen:** Link schicken oder die ID sagen. Wer den Link öffnet, gibt nur noch den Namen ein und klickt auf „Beitreten“.
4. Ab **2 Spielern** kann der Host das Spiel starten.

### Regeln

- Das Deck hat 108 Karten: 4 Farben mit 0–9, Aussetzen, Richtungswechsel und +2, dazu je 4× Farbwahl und +4-Farbwahl.
- Jeder Spieler bekommt 7 Karten. Die Startkarte ist immer eine Zahlenkarte.
- Gelegt werden darf eine Karte mit **gleicher Farbe oder gleichem Symbol**. Schwarze Karten passen immer.
- **+4** darf nur gelegt werden, wenn man keine Karte der aktuellen Farbe hat. Der Host prüft das.
- Wer nicht legen kann oder will, zieht eine Karte. Passt sie, darf man sie sofort spielen oder mit „Behalten & weiter“ behalten.
- **Richtungswechsel** wirkt bei 2 Spielern wie Aussetzen.
- **„LETZTE!“:** Wer nur noch 1 Karte hat, muss den Button drücken. Das geht auch schon bei 2 Karten, bevor man die vorletzte legt. Wer es vergisst, kann von Mitspielern mit „Erwischt!“ markiert werden und zieht dann 2 Strafkarten. Diese Chance besteht, bis der nächste Spieler zieht oder legt.
- Ist der Nachziehstapel leer, wird der Ablagestapel automatisch neu gemischt.
- Wer zuerst keine Karten mehr hat, gewinnt die Runde und bekommt die Punkte aller übrigen Handkarten: Zahlen nach Wert, Aktionskarten 20, schwarze Karten 50.

### Extras

- **Finisher:** Wer seine letzte Karte legt, klatscht sie mit einer 3D-Animation auf den Tisch. Der Tisch bebt, eine Schockwelle in der Kartenfarbe breitet sich aus, und ein Klatsch-Sound ertönt. Danach erscheint die Siegeranzeige.
- **Easter Egg:** Wird jemand beim Vergessen von „LETZTE!“ erwischt, läuft bei allen Spielern der Clip „Ah Shit, Here We Go Again“ über einen unsichtbaren YouTube-Player (offizielle IFrame Player API). Blockiert ein Adblocker YouTube oder lässt der Browser keine Wiedergabe zu, ertönt stattdessen ein eingebauter Ersatzsound. Der Lautsprecher-Button schaltet beides ab.

### Host und Verbindungsabbrüche

- Der Lobby-Ersteller ist der **Host**. Er verwaltet das Deck, die Zugreihenfolge und prüft jeden Zug. Ungültige Züge werden abgelehnt.
- Jeder Spieler bekommt nur seine eigene Hand übertragen. Fremde Karten sind auch technisch nicht sichtbar.
- Verlässt ein Spieler das Spiel, werden seine Karten zurück ins Deck gemischt und es geht mit dem nächsten Spieler weiter. Bleibt nur noch ein Spieler übrig, geht es zurück in den Warteraum.
- Verlässt der **Host** das Spiel, ist die Lobby für alle beendet.

## Datenschutz

- Es wird **nichts gespeichert**: kein `localStorage`, kein `sessionStorage`, keine Cookies, keine Datenbank.
- Name, Bild und Spielstand liegen nur im Arbeitsspeicher des Tabs. Schließen oder Neuladen löscht alles.
- Der öffentliche PeerJS-Server (`0.peerjs.com`) vermittelt nur den Verbindungsaufbau. Die Spieldaten laufen danach direkt zwischen den Browsern.
- Für das Easter Egg lädt die Seite den YouTube-Player. Dabei gelten die Datenschutzregeln von YouTube/Google.

## Hinweise und Fehlerbehebung

- **Lokal testen:** `index.html` lässt sich direkt öffnen. Zuverlässiger ist ein kleiner lokaler Server, z. B. `python -m http.server`, dann `http://localhost:8000` öffnen. Mit zwei Browser-Tabs kann man allein testen.
- **„Lobby nicht gefunden“:** ID prüfen. Der Host muss den Tab geöffnet lassen.
- **Verbindung klappt in manchen Netzen nicht:** Sehr strikte Firmen- oder Mobilfunknetze blockieren direkte WebRTC-Verbindungen. Dann hilft ein TURN-Server, den man in `network.js` in der Funktion `peerOptions()` bei `iceServers` einträgt, z. B.:
  ```js
  { urls: 'turn:dein-turn-server.example:3478', username: 'user', credential: 'pass' }
  ```
- **Kein Ton:** Browser starten Audio erst nach dem ersten Klick. Der Lautsprecher-Button oben rechts schaltet den Ton an und aus.
- **Smartphone:** Einmal tippen hebt eine Karte an, nochmal tippen spielt sie.
