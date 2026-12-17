// Smoke test without VS Code: drives the compiled CLI wrapper against an isolated daemon (temp
// PASEO_HOME, free port) that uses the trio-fake ACP provider. Needs the monorepo built
// (packages/cli/dist) and `npm run build` in this package. No models or logins are used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(process.env.PASEO_REPO ?? path.join(here, "../../.."));
const cli = require(path.join(here, "../out/trio-cli.js"));
const paseoBin = path.join(repo, "packages/cli/bin/paseo");
const fakeAgent = path.join(repo, "packages/server/scripts/trio-fake-agent.mjs");

const root = mkdtempSync(path.join(tmpdir(), "trio-vscode-smoke-"));
const home = path.join(root, "home");
const work = path.join(root, "repo");
mkdirSync(home);
mkdirSync(work);

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const port = await freePort();
writeFileSync(
  path.join(home, "config.json"),
  JSON.stringify({
    version: 1,
    daemon: { listen: `127.0.0.1:${port}` },
    agents: {
      providers: {
        "trio-fake": {
          extends: "acp",
          label: "Trio Fake",
          command: [process.execPath, fakeAgent],
          env: { TRIO_FAKE_DELAY_MS: "1500" },
        },
      },
    },
  }),
);

// Same shape as the installed wrapper: own home, nothing from the environment leaks in.
const wrapper = path.join(root, "paseo-trio");
writeFileSync(
  wrapper,
  `#!/bin/sh\nunset PASEO_HOST\nPASEO_HOME='${home}' exec '${process.execPath}' '${paseoBin}' "$@"\n`,
);
chmodSync(wrapper, 0o755);

const git = (...args) =>
  execFileSync("git", ["-c", "user.email=s@s", "-c", "user.name=s", ...args], { cwd: work });
git("init", "-q");
git("commit", "-q", "--allow-empty", "-m", "init");

const settings = { cliPath: wrapper, host: "" };
const roles = { instructor: "trio-fake", coder: "trio-fake", auditor: "trio-fake" };
const run = (args, parse) => cli.runJson(settings, args, parse);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(id, predicate, label) {
  for (let i = 0; i < 60; i += 1) {
    const current = await run(cli.buildStatusArgs(id, settings), cli.parseRun);
    if (predicate(current)) return current;
    await sleep(500);
  }
  throw new Error(`timeout waiting for ${label}`);
}

let failed = false;
try {
  // 1. The daemon is not running yet: a clear error that names the start command.
  await assert.rejects(
    () => run(cli.buildListArgs(settings), cli.parseRunList),
    (error) => error.kind === "daemon_not_running" && /paseo-trio daemon start/.test(error.message),
  );
  console.log("ok  daemon-not-running error mentions the start command");

  // 2. A missing CLI is reported as such.
  await assert.rejects(
    () => cli.runJson({ cliPath: path.join(root, "nope"), host: "" }, ["trio"], (s) => s),
    (error) => error.kind === "cli_missing",
  );
  console.log("ok  missing CLI error");

  execFileSync(wrapper, ["daemon", "start", "--home", home], { stdio: "pipe" });

  // 3. Start a FAIL -> fix -> PASS run, then status, logs, diff.
  const started = await run(
    cli.buildRunArgs({ task: "smoke [fake:fail-once]", cwd: work, ...roles }, settings),
    cli.parseRun,
  );
  assert.equal(started.status, "running");
  const done = await waitFor(started.id, (r) => r.status !== "running", "run to finish");
  assert.equal(done.status, "passed");
  assert.equal(done.round, 2);
  assert.ok(done.rounds[0].audit.defects.length > 0, "round 1 audit has defects");
  console.log(`ok  start/status: run ${started.id} passed in round ${done.round}`);

  const list = await run(cli.buildListArgs(settings), cli.parseRunList);
  assert.ok(list.some((r) => r.id === started.id));
  const logs = cli.parseLogLines(
    (await cli.runCli(settings, cli.buildLogsArgs(started.id, settings))).stdout,
  );
  assert.ok(logs.length > 3);
  console.log(`ok  logs: ${logs.length} entries, last: ${cli.formatLogEntry(logs.at(-1))}`);

  const diff = await run(cli.buildDiffArgs(started.id, settings), cli.parseDiff);
  assert.match(diff.diff, /trio-fake-output\.txt/);
  console.log("ok  diff");

  // 4. A run that needs the user, then feedback + resume.
  const stuck = await run(
    cli.buildRunArgs(
      { task: "smoke [fake:always-fail]", cwd: work, maxRounds: 1, ...roles },
      settings,
    ),
    cli.parseRun,
  );
  const needs = await waitFor(stuck.id, (r) => r.status !== "running", "needs_user");
  assert.equal(needs.status, "needs_user");
  assert.equal(cli.canResume(needs), true);
  await cli.runCli(
    settings,
    cli.buildResumeArgs(
      { runId: stuck.id, feedback: "please try again", extraRounds: 1 },
      settings,
    ),
  );
  const resumed = await waitFor(
    stuck.id,
    (r) => r.rounds.some((round) => round.userFeedback === "please try again"),
    "feedback recorded",
  );
  console.log(`ok  resume with feedback (status ${resumed.status})`);
  await waitFor(stuck.id, (r) => r.status !== "running", "resumed run to settle");

  // 5. Cancel a slow run.
  const slow = await run(
    cli.buildRunArgs({ task: "smoke [fake:slow]", cwd: work, ...roles }, settings),
    cli.parseRun,
  );
  await cli.runCli(settings, cli.buildCancelArgs(slow.id, settings));
  const canceled = await waitFor(slow.id, (r) => r.status !== "running", "cancel");
  assert.equal(canceled.status, "canceled");
  console.log("ok  cancel");

  // 6. Doctor: the report parses. Exit status does not matter here (no model logins exist).
  const report = await cli.runDoctor(settings, cli.buildDoctorArgs(work, settings));
  assert.ok(report.checks.length > 0);
  console.log(`ok  doctor: ${report.checks.length} checks, ok=${report.ok}`);

  // 7. Task text with shell metacharacters stays one argument.
  const tricky = await run(
    cli.buildRunArgs({ task: 'a "b" $(echo hi); `x` [fake:pass]', cwd: work, ...roles }, settings),
    cli.parseRun,
  );
  assert.equal(tricky.task, 'a "b" $(echo hi); `x` [fake:pass]');
  await waitFor(tricky.id, (r) => r.status !== "running", "tricky run");
  console.log("ok  shell metacharacters in the task are passed through unchanged");
} catch (error) {
  failed = true;
  console.error("FAIL", error);
} finally {
  try {
    execFileSync(wrapper, ["daemon", "stop", "--home", home], { stdio: "pipe" });
  } catch {
    // The daemon may never have started.
  }
  rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
