# PhoneBlock Console

Lokale Kommandozentrale für den [PhoneBlock-Anrufbeantworter](https://phoneblock.net/phoneblock/anrufbeantworter/)
(`phoneblock-dongle`, die neue answerbot2-Engine). Spam-Anrufer werden im **Dialog-Modus**
in ein Gespräch verwickelt, die Gespräche werden **mitgeschnitten** und lassen sich im
Browser anhören und herunterladen. Vollständig lokal, keine Cloud nötig.

- **Engine:** `phoneblock-dongle` (natives Debian-Paket aus dem
  [PhoneBlock-APT-Repo](https://haumacher.github.io/phoneblock/apt/) – **kein Docker-in-LXC**)
- **Konsole:** Python 3 + FastAPI (Backend + Reverse-Proxy) · React 18 + Vite (Frontend)
- **Web-UI:** Port `8090` (Engine intern auf `127.0.0.1:8080`)

## Benötigte Hardware

Der Clou: **Es wird kein Dongle/ESP32 benötigt.** Die answerbot2-Firmware läuft hier
als normaler Linux-Service im Container. Nötig ist nur:

| Komponente | Erforderlich | Details |
|---|---|---|
| **Proxmox-Host** | ✅ ja | Beliebiger Mini-PC/Server mit Proxmox VE (läuft bereits: ProxSmartHome). Etwas RAM/Disk frei für den LXC. |
| **Ressourcen für den LXC** | ✅ ja | 2 vCPU / 2 GB RAM / 8 GB Disk – werden vom Host abgezweigt, keine Extra-Hardware. |
| **Fritz!Box** (oder andere SIP-TK-Anlage) | ✅ ja | Macht die eigentliche Telefonverbindung und meldet den Bot als IP-Telefon an. TR-064 für automatische Einrichtung empfohlen. |
| **Telefonanschluss** | ✅ ja | Entweder VoIP/SIP-Trunk der Fritz!Box oder klassischer Analog-/ISDN-Anschluss an der Box. Der Bot selbst spricht nur SIP. |
| **Netzwerk** | ✅ ja | LXC und Fritz!Box im selben LAN; UDP-Ports 15060 (SIP) + 16000 (RTP) müssen zwischen beiden erreichbar sein. |
| **ESP32-Dongle (LilyGO T-Dongle-S3 o. ä.)** | ❌ nein | Nur nötig, wenn man die Firmware auf echter Dongle-Hardware statt als Service betreiben will – hier nicht. |
| **Audio-/Sprachhardware** | ❌ nein | Kein Mikrofon/Lautsprecher. Die Dialog-Clips (KI-Stimmen) werden als Audiodateien geladen und per RTP abgespielt. |

Kurz: **Proxmox-Rechner + Fritz!Box + Telefonanschluss** genügen. Der Bot ist reine
Software im LXC; die Fritz!Box ist das einzige „Telefonie"-Gerät, das physisch vorhanden
sein muss.

## Installation (Einzeiler auf dem Proxmox-Host)

```bash
bash -c "$(wget -qLO - https://raw.githubusercontent.com/HatchetMan111/PhoneBlockAnswerServer/main/install/phoneblock-console.sh)"
```

Das Skript erstellt selbstständig einen **unprivilegierten Debian-12-LXC** mit der
**nächsten freien CT-ID** (2 vCPU / 2 GB / 8 GB, `onboot=1`) auf einem **Thin-Pool
(local-lvm)**, installiert Engine + Konsole, konfiguriert Dialog-Modus + Aufzeichnung vor
und prüft am Ende, ob beide Services laufen und die Web-UI antwortet.

### Überschreibbare Variablen

| Variable | Standard | Bedeutung |
|---|---|---|
| `CT_ID` | nächste freie | Container-ID erzwingen |
| `CT_STORAGE` | `local-lvm` | Storage für das Rootfs |
| `CT_CPU` / `CT_RAM` / `CT_DISK` | `2` / `2048` / `8` | vCPU / RAM (MB) / Disk (GB) |
| `WEB_PORT` | `8090` | Port der Konsole |

Beispiel: `CT_ID=210 CT_RAM=4096 bash -c "$(wget -qLO - …/install/phoneblock-console.sh)"`

## Nach der Installation

1. Web-UI öffnen: `http://<LXC-IP>:8090`
2. **Fritz!Box verbinden** – siehe ausführliche Anleitung unten.
3. **PhoneBlock:** kostenlos einloggen (API-Token). Ohne Login ist die UI nur im LAN erreichbar.
4. **Dialog-Clips:** einmal „Sync starten" – lädt den gesprochenen Dialog-Satz. Ohne ihn
   fällt der Bot auf die reine Ansage zurück.
5. In der Fritz!Box Anrufe auf das PhoneBlock-Telefon umleiten (siehe unten).

Dialog-Modus und Aufzeichnung sind bereits aktiviert; in der Konsole jederzeit umschaltbar.
Aufnahmen erscheinen in der Anrufliste mit Play-Button (A-law → WAV im Browser dekodiert).

**Dialog-Phasen anhören:** Sobald ein Clip-Satz synchronisiert ist, zeigt die Konsole unter
„Dialog-Phasen" alle Phasen (Begrüßung, Wer ist da?, Am Apparat, Sinnlose Rückfrage,
Ich kann Sie nicht hören) mit ihren Clips — jeder Clip einzeln abspielbar, direkt aus dem
Gerät (offline, kein Cloud-Zugriff nötig).

## Fritz!Box verbinden (ausführlich)

Der Bot meldet sich als **IP-Telefon** an der Fritz!Box an. Die Box schickt ihm die Anrufe,
die er abfangen soll. Es gibt zwei Wege – **automatisch (TR-064, empfohlen)** oder **manuell**.

Voraussetzung: LXC und Fritz!Box im selben LAN. Die UDP-Ports **15060 (SIP)** und
**16000 (RTP)** müssen von der Box zum LXC erreichbar sein (im selben Netz kein Problem).

### Weg A – Automatisch per TR-064 (empfohlen)

1. In der Konsole (Web-UI) den Bereich **Fritz!Box** öffnen.
2. **Fritz!Box-IP** (z. B. `fritz.box` oder `10.120.1.100`) und die **Zugangsdaten**
   (Benutzername/Passwort eines Fritz!Box-Benutzers mit Rechten für Telefonie) eingeben.
3. Der Dienst legt per TR-064 **selbst ein IP-Telefon** in der Box an.
   - Fragt die Box nach **2-Faktor-Bestätigung**, kurz auf der Box (bzw. in der
     Fritz!App) bestätigen.
4. Fertig – die SIP-Credentials werden automatisch übernommen.

### Weg B – Manuell (wenn TR-064 nicht geht)

1. In der Fritz!Box: **Telefonie → Telefoniegeräte → Neues Gerät einrichten**.
2. **Telefon** wählen (mit oder ohne Anrufbeantworter) → **IP-Telefon** auswählen.
3. Die Box zeigt **Benutzername** (SIP-User) und **Passwort** – beides notieren.
4. In der Konsole die **SIP-Credentials** eintragen:
   - Registrar/Host: `fritz.box` · Port `5060`
   - Benutzername/Passwort: wie in Schritt 3
5. Speichern – der Bot registriert sich nun an der Box.

### Anrufe auf den Bot umleiten

Damit Spam-Anrufer beim Bot landen, in der Fritz!Box eine **Weiterleitung** oder
**Rufsammeln** einrichten, z. B.:

- **Telefonie → Rufnummern** → die betroffene Rufnummer bearbeiten →
  **Anrufe an dieser Rufnummer** → „Weiterleitung" oder „Rufsammeln" auf das
  PhoneBlock-IP-Telefon.
- Typisch: **unbekannte / unterdrückte Anrufer** oder eine bestimmte
  Durchwahl direkt auf den Bot legen.

Danach gilt: Ruft eine unbekannte Nummer an, klingelt der Bot, geht ran und
verwickelt den Anrufer ins Gespräch – die Aufnahme erscheint in der Konsole.

### Ports & Diagnose

| Zweck | Port | Richtung |
|---|---|---|
| SIP (Registrierung/Anruf) | 15060 UDP | Box → LXC |
| RTP (Sprachstrom) | 16000 UDP | Box ↔ LXC |
| Web-UI (Konsole) | 8090 TCP | Browser → LXC |

- Registrierung prüfen: in der Konsole/fritbox unter **Telefoniegeräte** den Status
  „Angemeldet" sehen.
- Log: `pct exec <CTID> -- journalctl -u phoneblock-dongle -n 50 --no-pager`
- WEB-UI der Engine (native Oberfläche): `http://<LXC-IP>:8090/pb/`

## Update

```bash
pct exec <CTID> -- bash -c '
  cd /opt/phoneblock-console && git pull &&
  cp phoneblock-console.service /etc/systemd/system/ && systemctl daemon-reload &&
  cd frontend && npm install && npm run build &&
  ../.venv/bin/pip install -r ../backend/requirements.txt &&
  systemctl restart phoneblock-console'
```

Engine-Updates kommen per `apt`:

```bash
pct exec <CTID> -- apt update && pct exec <CTID> -- apt install -y phoneblock-dongle
```

## Deinstallation

```bash
pct stop <CTID> && pct destroy <CTID>
```

## Debugging

Bei Fehlern gibt der Installer die **komplette Fehlerkette** aus (Befehl, Zeile,
Exit-Code, Log-Auszug) und bietet `bash -x` an. Der Installations-Log liegt unter
`/var/log/phoneblock-console-install.log` auf dem Proxmox-Host.

```bash
journalctl -u phoneblock-console -u phoneblock-dongle --no-pager | tail -n 80
```

## Rechtlicher Hinweis

Das Mitschneiden von Gesprächen kann eine Einwilligung erfordern (§ 201 StGB).
Aufnahmen lokal halten, nicht weiterverbreiten.