# Paseo Trio for VS Code

A thin client for the Paseo Trio fork. It starts and follows trio runs (instructor, coder,
auditor) and talks to the daemon only through the `paseo-trio` CLI with `--json`. It contains no
protocol code and never reads, stores or forwards tokens or logins.

## Install

1. Install the fork and start its daemon: `scripts/install-trio.sh` (macOS, Linux) or
   `scripts\install-trio.ps1` (Windows). Check with `paseo-trio daemon status`.
2. Build the extension (inside `packages/vscode`): `npm ci && npm run package`.
3. Install it: `code --install-extension paseo-trio-0.1.0.vsix`.

## Use

Open a git repository, then use the Paseo Trio view in the activity bar or the command palette:

- **Start Run**: asks for the task, uses the workspace folder, applies the `paseoTrio.*` settings.
- **Show Log**: follows the log in an output channel while the run is running.
- **Open Diff**: opens the run diff in an untitled `diff` document.
- **Cancel Run**, **Send Feedback / Resume**: for runs that need you (or failed), the feedback goes to
  the coder as `trio resume --feedback`.
- **Doctor**: runs `paseo-trio trio doctor` and prints fixes.

The view shows status, phase and round of each run; expand a run for the defects of its last audit.
It refreshes every 3 s while a run is running.

## Settings

| Setting                                         | Meaning                                                                      |
| ----------------------------------------------- | ---------------------------------------------------------------------------- |
| `paseoTrio.cliPath`                             | CLI to run. Empty: `paseo-trio` (`paseo-trio.cmd` on Windows).               |
| `paseoTrio.host`                                | Optional `--host host:port` (needs a project path that exists on that host). |
| `paseoTrio.roles.instructor/coder/auditor`      | `provider` or `provider/model`. Empty: daemon config.                        |
| `paseoTrio.maxRounds`, `paseoTrio.testCommands` | Overrides for new runs. Empty or 0: daemon config.                           |
| `paseoTrio.pollIntervalSeconds`                 | Refresh interval while a run is running.                                     |

## Errors

- CLI not found: set `paseoTrio.cliPath` to the full path of `paseo-trio`.
- Daemon not running: `paseo-trio daemon start`.

On Windows the `.cmd` wrapper is started through `cmd.exe`; quotes, `%`, `!` and `^` in task text are
replaced by look-alike characters because `cmd.exe` cannot pass them safely. Use `paseoTrio.cliPath`
with an `.exe` to avoid that.

## Development

`npm run build`, `npm test` (unit tests), `npm run smoke` (drives the CLI against an isolated
daemon with the fake provider; needs the monorepo built), `npm run package`.
