#!/usr/bin/env npx tsx

import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startTestDaemon, runPaseoCli } from "./helpers/test-daemon.ts";

// Trio runs end to end through the CLI, against a real daemon and the scripted trio-fake ACP agent.
// No Claude or OpenCode binary is ever started: the daemon's PATH is filtered so neither is found.

console.log("=== Trio Command Tests ===\n");

const FAKE_AGENT = fileURLToPath(
  new URL("../../server/scripts/trio-fake-agent.mjs", import.meta.url),
);
const FAKE_ROLES = ["--instructor", "trio-fake", "--coder", "trio-fake", "--auditor", "trio-fake"];

function filteredPath(): string {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter((dir) => dir && !existsSync(join(dir, "claude")) && !existsSync(join(dir, "opencode")))
    .join(delimiter);
}

function createRepo(): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "paseo-cli-trio-repo-")));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.email", "trio@example.com");
  git("config", "user.name", "Trio Test");
  writeFileSync(join(repo, "README.md"), "# Trio test\n");
  git("add", "README.md");
  git("commit", "-m", "initial");
  return repo;
}

const home = mkdtempSync(join(tmpdir(), "paseo-cli-trio-home-"));
const workDir = mkdtempSync(join(tmpdir(), "paseo-cli-trio-work-"));
mkdirSync(join(home, "agents"), { recursive: true });
writeFileSync(
  join(home, "config.json"),
  JSON.stringify({
    version: 1,
    agents: {
      providers: {
        "trio-fake": {
          extends: "acp",
          label: "Trio Fake",
          command: [process.execPath, FAKE_AGENT],
          env: { TRIO_FAKE_DELAY_MS: "30000" },
        },
      },
    },
  }),
);
const repo = createRepo();
const env = { PATH: filteredPath() };
const ctx = await startTestDaemon({ paseoHome: home, workDir, timeout: 60000, env });
const paseo = (args: string[], timeout = 90000) => runPaseoCli(ctx, args, { timeout, env });

try {
  {
    console.log(
      "Test 1: doctor fails with fixes for the default roles, passes with the fake roles",
    );
    const first = await paseo(["trio", "doctor", "--cwd", repo, "--json"]);
    assert.strictEqual(first.exitCode, 1, first.stderr);
    const report = JSON.parse(first.stdout);
    assert.strictEqual(report.ok, false);
    assert.strictEqual(report.partial, false);
    for (const check of report.checks) {
      assert.deepStrictEqual(
        Object.keys(check).filter((key) => ["id", "label", "status", "detail"].includes(key)),
        ["id", "label", "status", "detail"],
      );
      if (check.status !== "ok") assert(check.fix, `check ${check.id} has no fix`);
    }
    const binary = report.checks.find((c: { id: string }) => c.id === "role.instructor.binary");
    assert.strictEqual(binary?.status, "fail", first.stdout);
    assert(report.checks.some((c: { id: string }) => c.id === "git.commit"));

    const human = await paseo(["trio", "doctor", "--cwd", repo]);
    assert.strictEqual(human.exitCode, 1, human.stderr);
    assert.match(human.stdout, /✗ .*instructor binary/);
    assert.match(human.stdout, /Fix: /);

    mkdirSync(join(home, "trio"), { recursive: true });
    writeFileSync(
      join(home, "trio", "config.json"),
      JSON.stringify({
        roles: {
          instructor: { provider: "trio-fake" },
          coder: { provider: "trio-fake" },
          auditor: { provider: "trio-fake" },
        },
      }),
    );
    const second = await paseo(["trio", "doctor", "--cwd", repo, "--json"]);
    assert.strictEqual(second.exitCode, 0, second.stdout + second.stderr);
    assert.strictEqual(JSON.parse(second.stdout).ok, true);
    const plainDir = mkdtempSync(join(tmpdir(), "paseo-cli-trio-plain-"));
    const noCwd = await runPaseoCli(ctx, ["trio", "doctor", "--json"], {
      timeout: 90000,
      env,
      cwd: plainDir,
    });
    assert.strictEqual(noCwd.exitCode, 0, noCwd.stdout + noCwd.stderr);
    const noCwdReport = JSON.parse(noCwd.stdout);
    assert.strictEqual(noCwdReport.ok, true);
    assert(
      noCwdReport.checks.every((c: { id: string }) => c.id !== "git.repo"),
      "no repo check without --cwd",
    );
    await rm(plainDir, { recursive: true, force: true });
    console.log("doctor reports problems and passes after configuration\n");
  }

  let passedRunId = "";
  {
    console.log("Test 2: run --wait passes and exits 0");
    const result = await paseo([
      "trio",
      "run",
      "Write the fake output [fake:pass]",
      "--cwd",
      repo,
      ...FAKE_ROLES,
      "--wait",
      "--json",
    ]);
    assert.strictEqual(result.exitCode, 0, result.stdout + result.stderr);
    const run = JSON.parse(result.stdout);
    assert.strictEqual(run.status, "passed");
    assert.strictEqual(run.round, 1);
    assert.match(run.branch, /^trio\//);
    assert(existsSync(join(run.worktreePath, "trio-fake-output.txt")));
    passedRunId = run.id;
    console.log("run --wait passed\n");
  }

  {
    console.log("Test 3: FAIL -> fix -> PASS with --follow streams the log");
    const result = await paseo([
      "trio",
      "run",
      "Needs a second round [fake:fail-once]",
      "--cwd",
      repo,
      ...FAKE_ROLES,
      "--follow",
    ]);
    assert.strictEqual(result.exitCode, 0, result.stdout + result.stderr);
    assert.match(result.stderr, /Started trio run /);
    assert.match(result.stderr, /\[r1 /);
    assert.match(result.stderr, /\[r2 /);
    assert.match(result.stdout, /Status\s+passed/);
    assert.match(result.stdout, /round 2\/3/);
    console.log("follow works\n");
  }

  {
    console.log("Test 4: status, logs and diff read the finished run");
    const list = await paseo(["trio", "status", "--json"]);
    assert.strictEqual(list.exitCode, 0, list.stderr);
    const runs = JSON.parse(list.stdout);
    assert.strictEqual(runs.length, 2);
    assert(
      runs.some(
        (r: { id: string; lastVerdict: string }) =>
          r.id === passedRunId && r.lastVerdict === "PASS",
      ),
    );

    const table = await paseo(["trio", "status"]);
    assert.match(table.stdout, /RUN ID\s+STATUS\s+PHASE\s+ROUND\s+VERDICT\s+TASK\s+AGE/);
    assert.match(table.stdout, /passed\s+done\s+1\/3\s+PASS/);

    const detail = await paseo(["trio", "status", passedRunId]);
    assert.strictEqual(detail.exitCode, 0, detail.stderr);
    assert.match(detail.stdout, /Status\s+passed/);
    assert.match(detail.stdout, /Audit: PASS/);
    assert.match(detail.stdout, /Plan:/);

    const logs = await paseo(["trio", "logs", passedRunId, "--json"]);
    assert.strictEqual(logs.exitCode, 0, logs.stderr);
    const entries = logs.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert(entries.length > 0);
    assert.deepStrictEqual(
      entries.map((e: { seq: number }) => e.seq),
      entries.map((_: unknown, index: number) => index + 1),
    );
    const followed = await paseo(["trio", "logs", passedRunId, "--follow"]);
    assert.strictEqual(followed.exitCode, 0, followed.stderr);
    assert.strictEqual(followed.stdout.trim().split("\n").length, entries.length);

    const diff = await paseo(["trio", "diff", passedRunId]);
    assert.strictEqual(diff.exitCode, 0, diff.stderr);
    assert.match(diff.stdout, /\+round 1/);
    const diffJson = JSON.parse((await paseo(["trio", "diff", passedRunId, "--json"])).stdout);
    assert.strictEqual(diffJson.truncated, false);
    assert.match(diffJson.diff, /trio-fake-output\.txt/);
    console.log("status, logs and diff work\n");
  }

  {
    console.log("Test 5: round limit exits 2, resume continues it");
    const limited = await paseo([
      "trio",
      "run",
      "Never good enough [fake:always-fail]",
      "--cwd",
      repo,
      ...FAKE_ROLES,
      "--max-rounds",
      "2",
      "--wait",
      "--json",
    ]);
    assert.strictEqual(limited.exitCode, 2, limited.stdout + limited.stderr);
    const run = JSON.parse(limited.stdout);
    assert.strictEqual(run.status, "needs_user");
    assert.strictEqual(run.needsUserReason, "max_rounds");

    const human = await paseo(["trio", "status", run.id]);
    assert.match(human.stdout, /Needs you \(max_rounds\)/);
    assert.match(human.stdout, /paseo trio resume /);

    const resumed = await paseo([
      "trio",
      "resume",
      run.id,
      "--feedback",
      "try again",
      "--extra-rounds",
      "1",
      "--json",
    ]);
    assert.strictEqual(resumed.exitCode, 0, resumed.stdout + resumed.stderr);
    assert.strictEqual(JSON.parse(resumed.stdout).maxRounds, 3);
    console.log("round limit and resume work\n");
  }

  {
    console.log("Test 6: cancel stops a running run");
    const started = await paseo([
      "trio",
      "run",
      "Slow work [fake:slow]",
      "--cwd",
      repo,
      ...FAKE_ROLES,
      "--json",
    ]);
    assert.strictEqual(started.exitCode, 0, started.stdout + started.stderr);
    const run = JSON.parse(started.stdout);
    assert.strictEqual(run.status, "running");
    assert(run.worktreePath, "run output names the worktree");
    const canceled = await paseo(["trio", "cancel", run.id, "--json"]);
    assert.strictEqual(canceled.exitCode, 0, canceled.stdout + canceled.stderr);
    assert.strictEqual(JSON.parse(canceled.stdout).status, "canceled");
    console.log("cancel works\n");
  }

  {
    console.log("Test 7: bad input and unknown runs fail with exit 1");
    const badRole = await paseo(["trio", "run", "x", "--cwd", repo, "--coder", "/model", "--json"]);
    assert.strictEqual(badRole.exitCode, 1);
    assert.match(badRole.stderr, /INVALID_ROLE/);
    const noRun = await paseo(["trio", "status", "does-not-exist", "--json"]);
    assert.strictEqual(noRun.exitCode, 1);
    const badRounds = await paseo(["trio", "run", "x", "--max-rounds", "0", "--json"]);
    assert.strictEqual(badRounds.exitCode, 1);
    assert.match(badRounds.stderr, /INVALID_NUMBER/);
    console.log("errors are reported\n");
  }

  {
    console.log("Test 8: doctor without a reachable daemon gives a partial local report");
    const result = await paseo(["trio", "doctor", "--host", "127.0.0.1:1", "--json"]);
    assert.strictEqual(result.exitCode, 1, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout);
    assert.strictEqual(report.partial, true);
    assert.strictEqual(report.ok, false);
    const ids = report.checks.map((c: { id: string }) => c.id);
    assert.deepStrictEqual(ids.slice(0, 1), ["daemon.reachable"]);
    for (const id of ["local.node", "local.git", "local.claude", "local.opencode"]) {
      assert(ids.includes(id), `${id} missing: ${ids.join(",")}`);
    }
    assert.match(report.checks[0].fix, /paseo daemon start/);
    const named = await runPaseoCli(ctx, ["trio", "doctor", "--host", "127.0.0.1:1"], {
      env: { ...env, PASEO_CLI_NAME: "paseo-trio" },
    });
    assert.match(named.stdout, /`paseo-trio daemon start`/);
    const human = await paseo(["trio", "doctor", "--host", "127.0.0.1:1"]);
    assert.match(human.stdout, /PARTIAL RESULT/);
    console.log("partial doctor works\n");
  }
} finally {
  await ctx.stop();
  await rm(repo, { recursive: true, force: true });
}

console.log("=== Trio Command Tests Passed ===");
