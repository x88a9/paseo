# PLAN: Trio-Modus für Paseo (Fork x88a9/paseo)

Branch: `claude/nifty-heisenberg-lbb6u8`. Arbeitsweise: Instructor plant, Coder-Subagents (sonnet/opus) setzen um,
je Paket prüft ein frischer Opus-Auditor (Build, Typecheck, Lint, gezielte Tests). Nach jedem PASS: Commit und Push.

## Ziel

`paseo-trio trio run "<aufgabe>"` (CLI) oder die Trio-Seite der Web-/Desktop-GUI startet einen Lauf:
Instructor (Plan, Auftrag, Abnahmekriterien) → Coder (setzt im eigenen Git-Worktree um) → Testbefehle →
Auditor (prüft Diff und Testausgabe, antwortet mit validiertem JSON PASS/FAIL) → bei FAIL zurück an denselben
Coder-Agenten, höchstens `maxRounds` (Standard 3), danach Status `needs_user`. Die Schleife steuert der Daemon.

## Annahmen (ohne Rückfrage getroffen)

1. **Eigene Installation statt Ersatz.** Der Fork läuft mit `PASEO_HOME=~/.paseo-trio` auf Port **6777**. Der
   CLI-Wrapper heißt `paseo-trio`, damit ein vorhandenes `paseo` (Home `~/.paseo`, Port 6767) unberührt bleibt.
2. **Kern klein halten.** Trio ist ein eigener Daemon-Dienst `packages/server/src/server/trio/` nach dem Muster der
   Schedules (eigene JSON-Dateien unter `$PASEO_HOME/trio/`, `recover()` beim Start). `packages/workflows` wird nicht
   genutzt (von nichts importiert, Hub-orientiert, zu schwer). Eingriffe in den Kern: je wenige Zeilen in
   `bootstrap.ts`, `websocket-server.ts`, `session.ts`, `messages.ts`, `operation-permissions.ts`,
   `daemon-client-core.ts`, `cli.ts`, App-Layout/Sidebar.
3. **Protokoll.** Neue RPCs mit Punkt-Namensraum `trio.*.request/.response`, alle Felder optional-kompatibel,
   Feature-Flag `server_info.features.trio`. Keine globalen Push-Broadcasts; die GUI pollt. Ein alter oder offizieller
   Client sieht keine unbekannten Nachrichten. Die Trio-Agents sind normale Agents in einem normalen Worktree-Workspace
   mit Labels `paseo.trio-run`, `paseo.trio-role`, `paseo.trio-round` und sind deshalb in der offiziellen App sichtbar.
   Die alten `loop/*`-Schemas (COMPAT) werden nicht wiederverwendet.
4. **Konfiguration.** Global: `$PASEO_HOME/trio/config.json` (eigenes Zod-Schema; `config.json` des Daemons ist
   `.strict()` und bleibt unverändert). Pro Projekt: Schlüssel `trio` in `paseo.json` im Repo (dort `.passthrough()`),
   eigenes Zod-Schema. Vorrang: Laufparameter > Projekt > global > Standard. Felder: `roles.{instructor,coder,auditor}.{provider,model,modeId?}`,
   `maxRounds`, `testCommands[]`, `phaseTimeoutMinutes`, `testTimeoutMinutes`.
5. **Standardrollen.** Instructor `claude` mit Modell aus dem Claude-Katalog, das „Fable“ entspricht; Coder `opencode`
   mit `openrouter/deepseek/deepseek-v4-pro-0813`; Auditor `claude` mit Opus. Die genaue Modell-ID wird gegen den
   Modellkatalog des Providers geprüft (`trio doctor`), nicht geraten.
6. **Unbeaufsichtigt.** Rollen laufen in einem Modus ohne Rückfragen (Claude `bypassPermissions`, OpenCode `build`;
   gegen den Code geprüft). Eine offene Rechteanfrage wird als Fehler behandelt → `needs_user`.
7. **Audit-JSON.** Schema `{verdict:"PASS"|"FAIL", summary:string, defects:[{severity, description, file?}]}`.
   Extraktion und Zod-Validierung mit bis zu 2 Reparaturversuchen (`getStructuredAgentResponse`). Bleibt es ungültig:
   Status `needs_user` mit Grund `invalid_audit`. Ungültig ist nie PASS. `PASS` mit Mängeln der Schwere `blocker` gilt als FAIL.
8. **Neustart.** Der Status wird vor jedem Schritt atomar gespeichert. Nach einem Daemon-Neustart setzt `recover()`
   laufende Läufe im gespeicherten Schritt fort (Agent neu laden, Schritt wiederholen). Abbruch ist endgültig (`canceled`).
9. **Kein Merge.** Der Worktree (Branch `trio/<slug>-<id>`) bleibt stehen; Merge macht der Mensch.
10. **Fake-Provider.** Ein ACP-Fake-Agent (`packages/server/scripts/trio-fake-agent.mjs`) wird als eigener Provider
    `trio-fake` (`extends: "acp"`) in der Konfiguration eingetragen. So läuft der Fake-Lauf auch im installierten Daemon,
    in CLI und GUI, ohne Kernänderung. Szenario über Marker im Auftragstext: `[fake:pass]`, `[fake:fail-once]`,
    `[fake:always-fail]`, `[fake:invalid-json]`, `[fake:slow]`.
11. **Handy.** Die offizielle App hat keine Trio-Seite. Vom Handy nutzt man die Web-GUI des Fork-Daemons über LAN oder
    Tailscale mit Passwort (`paseo daemon set-password`). Über die offizielle App (Relay) sind die Trio-Agents sichtbar.
12. **Claude.** Nur das unveränderte, installierte Claude Code mit dem Login des Nutzers. Der Doctor ruft nur
    `claude auth status` bzw. die vorhandene Provider-Diagnose auf; nichts wird ausgelesen oder gespeichert.
13. **Hier ungetestet.** Kein Claude-Login, kein OpenRouter-Key, kein verschachteltes `claude`. Echte Modellläufe sind ungetestet.

## Pakete

| #   | Paket                     | Kriterien (prüfbar)                                                                                                                                                                                                                                                                                                                |
| --- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | Baseline                  | Build, Typecheck, Lint des Originals laufen; bekannte Fehler unten notiert                                                                                                                                                                                                                                                         |
| 1   | Daemon + Protokoll + Fake | `trio.*`-RPCs, Feature-Flag, Store, Zustandsmaschine, Worktree, Testbefehle, Timeouts, Abbruch, Fortsetzen, Doctor-RPC, Client-Methoden, Fake-ACP-Agent. E2E-Tests: PASS direkt; FAIL→Fix→PASS (gleicher Coder-Agent); Rundenlimit→needs_user; Abbruch; Daemon-Neustart mitten im Lauf→fortgesetzt; ungültiges Audit-JSON→nie PASS |
| 2   | CLI                       | `paseo trio run`, `status`, `logs`, `cancel`, `resume`, `doctor`; `--json`, `--wait`; Doctor nennt konkrete Lösungen; CLI-Tests                                                                                                                                                                                                    |
| 3   | GUI                       | Route `/trio`: Start-Formular (Aufgabe, Projektpfad, Provider+Modell je Rolle, Runden), Liste, Detail mit Phase, Runde, Mängeln, Diff, Log; im Browser bedient, Screenshots geprüft; Handy-Breite geprüft                                                                                                                          |
| 4   | Installation              | `scripts/install-trio.sh` und `.ps1` (prüfen, bauen, Web-UI, Wrapper `paseo-trio`, Daemon starten, `--uninstall`, wiederholbar); GitHub-Workflow für Desktop-Builds (macOS/Windows/Linux, unsigniert) und .vsix; `HEUTE-ABEND.md`                                                                                                  |
| 5   | VS Code                   | `packages/vscode` → .vsix: Lauf starten, Läufe/Status, Diff und Log öffnen, Mängel nachschicken (resume mit Feedback). Wird zuerst gestrichen                                                                                                                                                                                      |
| 6   | Schlussaudit              | Frischer Klon, `install-trio.sh`, Fake-Lauf über CLI und GUI, Sicherheitsprüfung, Anleitung                                                                                                                                                                                                                                        |

## Baseline (Paket 0)

Stand `4ac5243`, Node 22.23, npm 10.9:

- `npm ci`, `npm run build:server`, `npm run typecheck`, `npm run lint`: grün.
- Gezielte Tests grün: `schedule/service.test.ts`, `schedule-run-lifecycle.e2e.test.ts` (6/6), `cli/src/cli-surface.test.ts` (15/15).
- **Schon vorher rot:** `server/src/server/daemon-e2e/daemon-restart-resume.e2e.test.ts` – 5 von 13 Tests scheitern
  mit `Streamable HTTP error ... {"error":"Unauthorized"}` (MCP-Aufruf in dieser Sandbox). Die Datei steht nicht in der
  CI-Liste `test:integration`. Nicht von uns verursacht, nicht angefasst.
- Volle Testsuiten werden laut CLAUDE.md lokal nicht ausgeführt; die CI auf GitHub übernimmt das.

## Fortschritt

| Paket                    | Runden | Ergebnis                                                                                                                                                                                                                                                                                                        | Commit    |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1 Daemon                 | 2      | PASS. Runde 1 FAIL: `resumeOnStartup` des Daemons schickte Trio-Agents „Resume working.“ und brach den Lauf ab; Trio-Agents sind jetzt von der Neustart-Wiederaufnahme ausgenommen                                                                                                                              | `21206eb` |
| 2 CLI + Doctor           | 2      | PASS. Runde 1 FAIL: `trio doctor` prüfte ohne `--cwd` das aktuelle Verzeichnis; Hinweise nennen jetzt `PASEO_CLI_NAME` (`paseo-trio`)                                                                                                                                                                           | `6bd7b84` |
| 3 GUI                    | 1      | PASS, im Browser bedient (Desktop 1440×900, Handy 390×844)                                                                                                                                                                                                                                                      | `faa9ebd` |
| 5 VS Code                | 1      | PASS, `.vsix` gebaut, Smoke gegen Fake-Daemon; nicht in echtem VS Code getestet                                                                                                                                                                                                                                 | `ccee993` |
| 6 Polish                 | 1      | PASS. Ein fehlgeschlagener Testbefehl blockiert PASS; GUI-Hoststatus                                                                                                                                                                                                                                            | `d3e35f7` |
| 4 Installation + Desktop | 3      | PASS. Runde 1 FAIL: Desktop-Builds hatten die Identität der offiziellen App, macOS-Runner zu alt. Runde 2 FAIL: `protocols: null` von electron-builder abgelehnt, 9 Desktop-Tests gebrochen. Jetzt eigene App „Paseo Trio“ (`sh.paseo.trio.desktop`, `~/.paseo-trio`, Port 6777, ohne Updates, ohne `paseo://`) | `d35ef4c` |
| Schlussaudit             | 1      | PASS aus frischem GitHub-Klon: Installation, Fake-Läufe über CLI und GUI, Neustart, Protokoll additiv, Sicherheit. Danach kleine Nachbesserungen (LAN erst mit Passwort, Hinweise mit `paseo-trio`)                                                                                                             | siehe Log |

Zusätzliche Annahme aus den Audits: Ein Testbefehl mit Exit-Code ≠ 0 oder Timeout macht eine Runde immer FAIL, auch wenn der Auditor PASS meldet.
