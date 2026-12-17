# Heute Abend: Trio-Modus installieren und testen

Eigene Installation: Daten in `~/.paseo-trio` (Windows: `%USERPROFILE%\.paseo-trio`), Port **6777**, Befehl `paseo-trio`. Ein vorhandenes Paseo (`~/.paseo`, Port 6767) bleibt unberührt.

## 1. Installieren (Hauptweg: aus dem Quellcode)

**Linux / macOS** (Node ≥ 22, npm, git; ca. 5-10 Minuten):

```bash
git clone https://github.com/x88a9/paseo.git && cd paseo && git checkout claude/nifty-heisenberg-lbb6u8
scripts/install-trio.sh            # fürs Handy später: scripts/install-trio.sh --lan
```

**Windows** (PowerShell, Node ≥ 22, git):

```powershell
git clone https://github.com/x88a9/paseo.git; cd paseo; git checkout claude/nifty-heisenberg-lbb6u8
powershell -ExecutionPolicy Bypass -File scripts\install-trio.ps1     # fürs Handy später: -Lan
```

Danach läuft die Web-GUI auf **http://127.0.0.1:6777/**, Trio über das Symbol unten links in der Seitenleiste (Tooltip „Trio“) oder Strg/Cmd+K, „Trio“ tippen (Handy: More, dann Trio). Neues Terminal öffnen, damit `paseo-trio` im PATH ist. Die Desktop-Builds aus den GitHub-Actions-Artefakten sind die experimentelle, getrennte App "Paseo Trio" (eigene App-ID, eigener Ordner `~/.paseo-trio`, Port 6777, kein Auto-Update, unsigniert). Sie ersetzen das normale Paseo nicht; die Web-GUI des Installers bleibt der Hauptweg.

## 2. Logins (einmalig, nie in Paseo eintragen)

- **Claude Code**: installieren (https://code.claude.com/docs/en/setup#install-claude-code), `claude` starten und anmelden.
- **OpenCode**: `npm install -g opencode-ai`, `opencode auth login`, OpenRouter wählen, Key einfügen. Der Key bleibt bei OpenCode.
- Prüfen: `paseo-trio trio doctor --cwd <repo>` nennt fehlende Programme, Logins, Modelle samt Lösung.

## 3. Erster Test mit Wegwerf-Repo (Fake, kostet nichts)

```bash
mkdir -p /tmp/trio-test && cd /tmp/trio-test && git init -q
git -c user.name=trio -c user.email=trio@example.invalid commit -q --allow-empty -m init
paseo-trio trio run "hallo.txt anlegen [fake:fail-once]" --cwd /tmp/trio-test \
  --instructor trio-fake --coder trio-fake --auditor trio-fake --wait --follow
```

```powershell
mkdir -Force $env:TEMP\trio-test; cd $env:TEMP\trio-test; git init -q
git -c user.name=trio -c user.email=trio@example.invalid commit -q --allow-empty -m init
paseo-trio trio run "hallo.txt anlegen [fake:fail-once]" --cwd $PWD --instructor trio-fake --coder trio-fake --auditor trio-fake --wait --follow
```

Dann `paseo-trio trio status [id]`, `logs <id> -f`, `diff <id>`, `cancel <id>`. Exit-Code: 0 bestanden, 2 braucht dich (`resume <id> --feedback "..." --extra-rounds 1`), 1 fehlgeschlagen/abgebrochen. Szenarien im Auftragstext: `[fake:pass]`, `[fake:fail-once]`, `[fake:always-fail]`, `[fake:invalid-json]`. Das Ergebnis liegt im eigenen Worktree (Branch `trio/...`); gemerged wird nichts automatisch.

## 4. Echter Lauf und Konfiguration

`paseo-trio trio run "<Aufgabe>" --cwd <repo> --test "npm test" --max-rounds 3`: Instructor Claude, Coder OpenCode (`openrouter/deepseek/deepseek-v4-pro-0813`), Auditor Claude Opus; Rollen mit `--instructor|--coder|--auditor provider[/model]`. Echte Modellläufe sind **ungetestet**.

Konfiguration global in `~/.paseo-trio/trio/config.json`, pro Projekt unter dem Schlüssel `trio` in `paseo.json` (Vorrang: Aufruf, Projekt, global):

```json
{
  "roles": {
    "coder": { "provider": "opencode", "model": "openrouter/deepseek/deepseek-v4-pro-0813" }
  },
  "maxRounds": 3,
  "testCommands": ["npm test"]
}
```

## 5. Handy verbinden

1. Erst `paseo-trio daemon set-password`, dann den Installer mit `--lan` / `-Lan` erneut starten (ohne Passwort bleibt der Daemon auf 127.0.0.1).
2. Handy im selben WLAN oder Tailscale: `http://<IP-des-Rechners>:6777/`, Passwort, More, Trio.
3. Offizielle App: `paseo-trio daemon pair` zeigt QR/Link; Trio-Agents erscheinen dort als normale Agents (Trio-Seite nur in der Web-GUI).

## Typische Fehler

- `paseo-trio: command not found`: PATH-Zeile aus der Installer-Ausgabe eintragen, neues Terminal.
- Port belegt: `scripts/install-trio.sh --port 6778`. Node zu alt: `nvm install 22 && nvm use 22`, Installer erneut.
- Doctor meldet Login fehlt: `claude` bzw. `opencode auth login`, Doctor erneut. Log: `~/.paseo-trio/daemon.log`.
- Lauf hängt oder Daemon neu gestartet: `paseo-trio trio status`; Läufe setzen nach dem Neustart fort.
- macOS blockt die Desktop-App (unsigniert): Systemeinstellungen, Datenschutz & Sicherheit, "Dennoch öffnen" (englisch "Open Anyway"), oder `xattr -cr "/Applications/Paseo Trio.app"`.

Nach einem Neustart des Rechners: `paseo-trio daemon start`.

Update: `git pull && scripts/install-trio.sh`. Entfernen: `scripts/install-trio.sh --uninstall [--purge]` (Windows: `-Uninstall [-Purge]`). `--purge` löscht nur Ordner mit der Markierung `.paseo-trio-home`; in deinen Projekten danach `git worktree prune`.
