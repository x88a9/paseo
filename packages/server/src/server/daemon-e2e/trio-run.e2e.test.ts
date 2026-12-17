import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { TrioRunRecord } from "@getpaseo/protocol/trio/rpc-schemas";

import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

const FAKE_AGENT = path.resolve(import.meta.dirname, "../../../scripts/trio-fake-agent.mjs");
const FAKE_ROLES = {
  instructor: { provider: "trio-fake" },
  coder: { provider: "trio-fake" },
  auditor: { provider: "trio-fake" },
};

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

// Windows keeps a directory busy for a moment after the daemon's child processes exit.
function removeDir(dir: string): Promise<void> {
  return rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createRepo(): string {
  const repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "paseo-trio-repo-")));
  cleanups.push(() => removeDir(repo));
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.email", "trio@example.com"]);
  git(repo, ["config", "user.name", "Trio Test"]);
  writeFileSync(path.join(repo, "README.md"), "# Trio test\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-m", "initial"]);
  return repo;
}

interface TrioDaemon {
  daemon: TestPaseoDaemon;
  client: DaemonClient;
}

async function startDaemon(
  options: { paseoHomeRoot?: string; delayMs?: number; resumeOnStartup?: boolean } = {},
): Promise<TrioDaemon> {
  const daemon = await createTestPaseoDaemon({
    pluginsEnabled: false,
    mcpEnabled: false,
    ...(options.resumeOnStartup !== undefined ? { resumeOnStartup: options.resumeOnStartup } : {}),
    ...(options.paseoHomeRoot ? { paseoHomeRoot: options.paseoHomeRoot, cleanup: false } : {}),
    providerOverrides: {
      "trio-fake": {
        extends: "acp",
        label: "Trio Fake",
        command: [process.execPath, FAKE_AGENT],
        env: { TRIO_FAKE_DELAY_MS: String(options.delayMs ?? 4000) },
      },
    },
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  await client.connect();
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await client.close();
    await daemon.close();
  };
  cleanups.push(close);
  return { daemon, client };
}

async function waitForRun(
  client: DaemonClient,
  runId: string,
  predicate: (run: TrioRunRecord) => boolean,
  timeoutMs = 30_000,
): Promise<TrioRunRecord> {
  const deadline = Date.now() + timeoutMs;
  let last: TrioRunRecord | null = null;
  while (Date.now() < deadline) {
    last = (await client.trioGetRun({ runId })).run;
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Trio run ${runId} did not reach the expected state: ${JSON.stringify(last)}`);
}

function isSettled(run: TrioRunRecord): boolean {
  return run.status !== "running";
}

test("a run whose audit passes finishes in round 1 on its own branch without touching the repo", async () => {
  const repo = createRepo();
  const head = git(repo, ["rev-parse", "HEAD"]);
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:pass]",
    roles: FAKE_ROLES,
  });
  const run = await waitForRun(client, started.run.id, isSettled);

  expect({
    status: run.status,
    phase: run.phase,
    round: run.round,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
    baseRef: run.baseRef,
  }).toEqual({ status: "passed", phase: "done", round: 1, verdicts: ["PASS"], baseRef: head });
  expect(run.branch).toMatch(/^trio\/write-the-fake-output-file-[0-9a-f]{6}$/);
  expect(run.plan).toContain("## Acceptance criteria");
  expect(readFileSync(path.join(run.worktreePath!, "trio-fake-output.txt"), "utf8")).toBe(
    "round 1\n",
  );
  expect(existsSync(path.join(repo, "trio-fake-output.txt"))).toBe(false);
  expect(git(repo, ["status", "--porcelain"])).toBe("");
  expect(git(repo, ["rev-parse", "HEAD"])).toBe(head);
  expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
  expect(git(repo, ["rev-parse", "--verify", `refs/heads/${run.branch}`])).toBe(head);

  const diff = await client.trioGetDiff({ runId: run.id });
  expect(diff).toEqual({
    requestId: expect.any(String),
    diff: expect.stringContaining("+round 1"),
    truncated: false,
    baseRef: head,
    branch: run.branch,
  });
  const list = await client.trioListRuns();
  expect(list.runs.map((summary) => [summary.id, summary.status, summary.lastVerdict])).toEqual([
    [run.id, "passed", "PASS"],
  ]);
}, 60_000);

async function timelineTexts(
  client: DaemonClient,
  agentId: string,
  type: "user_message" | "assistant_message",
): Promise<string[]> {
  const timeline = await client.fetchAgentTimeline(agentId, { limit: 100 });
  return timeline.entries.flatMap(({ item }) => (item.type === type ? [item.text] : []));
}

async function logMessages(client: DaemonClient, runId: string): Promise<string[]> {
  return (await client.trioGetLogs({ runId })).entries.map((entry) => entry.message);
}

test("a failed audit sends the defects back to the same coder, which fixes them in round 2", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:fail-once]",
    roles: FAKE_ROLES,
  });
  const run = await waitForRun(client, started.run.id, isSettled);

  expect({
    status: run.status,
    round: run.round,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
    defects: run.rounds[0]?.audit?.defects,
  }).toEqual({
    status: "passed",
    round: 2,
    verdicts: ["FAIL", "PASS"],
    defects: [
      {
        severity: "major",
        description: "Fake defect found in round 1",
        file: "trio-fake-output.txt",
      },
    ],
  });
  const coderId = run.agentIds.coder!;
  expect(await timelineTexts(client, coderId, "assistant_message")).toEqual([
    "Fake coder: wrote trio-fake-output.txt for round 1.",
    "Fake coder: wrote trio-fake-output.txt for round 2.",
  ]);
  const coderPrompts = await timelineTexts(client, coderId, "user_message");
  expect(coderPrompts).toHaveLength(2);
  expect(coderPrompts[1]).toContain("TRIO_ROUND: 2");
  expect(coderPrompts[1]).toContain("Fake defect found in round 1");
  expect(readFileSync(path.join(run.worktreePath!, "trio-fake-output.txt"), "utf8")).toBe(
    "round 2\n",
  );
}, 60_000);

test("a run that keeps failing stops at the round limit and asks the user", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:always-fail]",
    roles: FAKE_ROLES,
    maxRounds: 2,
  });
  const run = await waitForRun(client, started.run.id, isSettled);

  expect({
    status: run.status,
    needsUserReason: run.needsUserReason,
    round: run.round,
    maxRounds: run.maxRounds,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
  }).toEqual({
    status: "needs_user",
    needsUserReason: "max_rounds",
    round: 2,
    maxRounds: 2,
    verdicts: ["FAIL", "FAIL"],
  });
  expect(run.finishedAt).toEqual(expect.any(String));
}, 60_000);

test("canceling a run stops it mid-turn and no further round starts", async () => {
  const repo = createRepo();
  const { client } = await startDaemon({ delayMs: 1500 });

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file slowly [fake:slow] [fake:always-fail]",
    roles: FAKE_ROLES,
  });
  await waitForRun(client, started.run.id, (run) => run.phase === "coding");
  const canceled = await client.trioCancelRun({ runId: started.run.id });
  expect(canceled.run.status).toBe("canceled");
  const again = await client.trioCancelRun({ runId: started.run.id });
  expect(again.run.status).toBe("canceled");

  // Longer than a slow turn: a loop that kept going would have reached the auditor by now.
  await new Promise((resolve) => setTimeout(resolve, 3_500));
  const run = (await client.trioGetRun({ runId: started.run.id })).run;
  expect({
    status: run.status,
    phase: run.phase,
    round: run.round,
    rounds: run.rounds.map((round) => ({
      round: round.round,
      audit: round.audit,
      coderAgentTurnText: round.coderAgentTurnText,
    })),
    auditor: run.agentIds.auditor,
  }).toEqual({
    status: "canceled",
    phase: "coding",
    round: 1,
    rounds: [{ round: 1, audit: undefined, coderAgentTurnText: undefined }],
    auditor: undefined,
  });
  expect(await logMessages(client, run.id)).toContain("Run canceled by user");
  expect(existsSync(path.join(run.worktreePath!, "trio-fake-output.txt"))).toBe(false);
}, 60_000);

async function waitFor<T>(
  read: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await read();
  while (!predicate(last)) {
    if (Date.now() > deadline) throw new Error(`Condition not met: ${JSON.stringify(last)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    last = await read();
  }
  return last;
}

async function createPaseoHomeRoot(): Promise<string> {
  const paseoHomeRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "paseo-trio-home-")));
  cleanups.push(() => removeDir(paseoHomeRoot));
  return paseoHomeRoot;
}

async function expectRunSurvivesRestart(resumeOnStartup: boolean): Promise<void> {
  const repo = createRepo();
  const paseoHomeRoot = await createPaseoHomeRoot();
  const first = await startDaemon({ paseoHomeRoot, delayMs: 2000, resumeOnStartup });

  const started = await first.client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file across a restart [fake:slow]",
    roles: FAKE_ROLES,
  });
  const interrupted = await waitForRun(
    first.client,
    started.run.id,
    (run) => run.phase === "coding" && run.agentIds.coder !== undefined,
  );
  const coderId = interrupted.agentIds.coder!;
  // The coder's turn is in flight once its prompt is in the timeline.
  await waitFor(
    () => timelineTexts(first.client, coderId, "user_message"),
    (prompts) => prompts.length === 1,
  );
  await first.client.close();
  await first.daemon.close();

  const second = await startDaemon({ paseoHomeRoot, delayMs: 2000, resumeOnStartup });
  const run = await waitForRun(second.client, started.run.id, isSettled);

  expect({
    status: run.status,
    round: run.round,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
    coder: run.agentIds.coder,
  }).toEqual({
    status: "passed",
    round: 1,
    verdicts: ["PASS"],
    coder: coderId,
  });
  expect(await logMessages(second.client, run.id)).toContain("Resumed after daemon restart");
  expect(readFileSync(path.join(run.worktreePath!, "trio-fake-output.txt"), "utf8")).toBe(
    "round 1\n",
  );
  // One trio prompt for the interrupted attempt, one for the retry, and no restart-recovery
  // prompt such as "Resume working.".
  const coderPrompts = await timelineTexts(second.client, coderId, "user_message");
  expect(coderPrompts).toHaveLength(2);
  for (const prompt of coderPrompts) {
    expect(prompt).toContain("TRIO_ROLE: coder");
    expect(prompt).toContain("TRIO_ROUND: 1");
  }
}

test("a run interrupted by a daemon restart resumes in the new daemon and passes", async () => {
  await expectRunSurvivesRestart(false);
}, 90_000);

test("the daemon's resume-on-startup setting leaves trio agents to the trio run", async () => {
  await expectRunSurvivesRestart(true);
}, 90_000);

test("a restart during setup reuses the worktree the interrupted setup created", async () => {
  const repo = createRepo();
  const paseoHomeRoot = await createPaseoHomeRoot();
  const first = await startDaemon({ paseoHomeRoot, delayMs: 2000 });

  const started = await first.client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file after an interrupted setup [fake:slow]",
    roles: FAKE_ROLES,
  });
  const ready = await waitForRun(
    first.client,
    started.run.id,
    (run) => run.worktreePath !== undefined,
  );
  const runFile = path.join(first.daemon.paseoHome, "trio", "runs", `${ready.id}.json`);
  await first.client.close();
  await first.daemon.close();
  // The daemon stopped after git made the worktree but before the run recorded it.
  const record = JSON.parse(readFileSync(runFile, "utf8")) as TrioRunRecord;
  writeFileSync(
    runFile,
    JSON.stringify({ ...record, phase: "setup", worktreePath: undefined, workspaceId: undefined }),
  );

  const second = await startDaemon({ paseoHomeRoot, delayMs: 2000 });
  const run = await waitForRun(second.client, ready.id, isSettled);

  expect({ status: run.status, worktreePath: run.worktreePath, branch: run.branch }).toEqual({
    status: "passed",
    worktreePath: ready.worktreePath,
    branch: ready.branch,
  });
  expect(await logMessages(second.client, run.id)).toContain(
    `Reusing the existing worktree at ${ready.worktreePath}`,
  );
}, 90_000);

test("a phase that exceeds its deadline leaves the run waiting for the user", async () => {
  const repo = createRepo();
  // The deadline bounds setup too, so it stays well above setup time on a slow runner; the
  // instructor's turn takes far longer than it.
  writeFileSync(
    path.join(repo, "paseo.json"),
    JSON.stringify({ trio: { phaseTimeoutMinutes: 0.25 } }),
  );
  const { client } = await startDaemon({ delayMs: 120_000 });

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file too slowly [fake:slow]",
    roles: FAKE_ROLES,
  });
  const run = await waitForRun(client, started.run.id, isSettled);

  expect({
    status: run.status,
    needsUserReason: run.needsUserReason,
    phase: run.phase,
    error: run.error,
    finishedAt: run.finishedAt,
  }).toEqual({
    status: "needs_user",
    needsUserReason: "phase_timeout",
    phase: "instructing",
    error: "The instructing phase exceeded 0.25 minutes",
    finishedAt: expect.any(String),
  });
  expect(run.plan).toBeUndefined();
}, 60_000);

test("a coder that asks for a permission leaves the run waiting for the user", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file with permission [fake:permission]",
    roles: FAKE_ROLES,
  });
  const run = await waitForRun(client, started.run.id, isSettled);

  expect({
    status: run.status,
    needsUserReason: run.needsUserReason,
    phase: run.phase,
    error: run.error,
    auditor: run.agentIds.auditor,
  }).toEqual({
    status: "needs_user",
    needsUserReason: "permission_request",
    phase: "coding",
    error: "The coder agent asked for a permission; answer it in Paseo, then resume the run",
    auditor: undefined,
  });
}, 60_000);

test("an auditor that never answers valid JSON leaves the run waiting for the user, never passed", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:invalid-json]",
    roles: FAKE_ROLES,
  });
  const run = await waitForRun(client, started.run.id, isSettled);

  expect({
    status: run.status,
    needsUserReason: run.needsUserReason,
    audit: run.rounds[0]?.audit,
  }).toEqual({ status: "needs_user", needsUserReason: "invalid_audit", audit: undefined });
  expect(run.finishedAt).toEqual(expect.any(String));
  expect(run.rounds[0]?.auditError).toContain("not valid audit JSON after 3 attempts");
  expect(await timelineTexts(client, run.agentIds.auditor!, "user_message")).toHaveLength(3);
}, 60_000);

test("a failed test command is shown to the auditor and blocks its PASS", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:pass]",
    roles: FAKE_ROLES,
    testCommands: ["cat trio-fake-output.txt", "echo broken-test-output; exit 3"],
    maxRounds: 2,
  });
  const run = await waitForRun(client, started.run.id, isSettled);

  expect(
    run.rounds[0]?.tests.map((result) => ({
      command: result.command,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      outputTail: result.outputTail,
    })),
  ).toEqual([
    {
      command: "cat trio-fake-output.txt",
      exitCode: 0,
      timedOut: false,
      outputTail: "round 1\n",
    },
    {
      command: "echo broken-test-output; exit 3",
      exitCode: 3,
      timedOut: false,
      outputTail: "broken-test-output\n",
    },
  ]);
  const auditorPrompts = await timelineTexts(client, run.agentIds.auditor!, "user_message");
  expect(auditorPrompts[0]).toContain("`echo broken-test-output; exit 3` — exit code 3 (FAILED)");
  expect(auditorPrompts[0]).toContain("broken-test-output");
  const logs = await logMessages(client, run.id);
  expect(logs).toContain("Test command exited with 3: echo broken-test-output; exit 3");
  expect(logs).toContain("Auditor answered PASS while a test command failed; counted as FAIL");

  // The fake auditor answers PASS every round, but the failing test keeps the run from passing.
  expect({
    status: run.status,
    needsUserReason: run.needsUserReason,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
    defects: run.rounds[0]?.audit?.defects,
  }).toEqual({
    status: "needs_user",
    needsUserReason: "max_rounds",
    verdicts: ["FAIL", "FAIL"],
    defects: [
      {
        severity: "blocker",
        description: "Test command failed: echo broken-test-output; exit 3 (exit 3)",
      },
    ],
  });
  expect(auditorPrompts[0]).toContain("A failed or timed-out test command blocks PASS");
}, 60_000);

test("resuming a run that needs the user sends the feedback to the same coder in a new round", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:fail-once]",
    roles: FAKE_ROLES,
    maxRounds: 1,
  });
  const stopped = await waitForRun(client, started.run.id, isSettled);
  expect([stopped.status, stopped.needsUserReason]).toEqual(["needs_user", "max_rounds"]);

  const resumed = await client.trioResumeRun({
    runId: stopped.id,
    feedback: "Please name the round in the file",
  });
  expect({
    status: resumed.run.status,
    round: resumed.run.round,
    maxRounds: resumed.run.maxRounds,
  }).toEqual({ status: "running", round: 2, maxRounds: 2 });
  const run = await waitForRun(client, stopped.id, isSettled);

  expect({
    status: run.status,
    round: run.round,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
    feedback: run.rounds.map((round) => round.userFeedback),
    coder: run.agentIds.coder,
  }).toEqual({
    status: "passed",
    round: 2,
    verdicts: ["FAIL", "PASS"],
    feedback: [undefined, "Please name the round in the file"],
    coder: stopped.agentIds.coder,
  });
  const coderPrompts = await timelineTexts(client, run.agentIds.coder!, "user_message");
  expect(coderPrompts).toHaveLength(2);
  expect(coderPrompts[1]).toContain("Please name the round in the file");
  await expect(client.trioResumeRun({ runId: run.id })).rejects.toThrow(
    "Only runs that need attention or failed can be resumed; this run is passed",
  );
}, 60_000);

test("resuming after an invalid audit repeats the audit without a new coder round", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:invalid-json-once]",
    roles: FAKE_ROLES,
  });
  const stopped = await waitForRun(client, started.run.id, isSettled);
  expect([stopped.status, stopped.needsUserReason]).toEqual(["needs_user", "invalid_audit"]);

  const resumed = await client.trioResumeRun({ runId: stopped.id });
  expect({
    status: resumed.run.status,
    phase: resumed.run.phase,
    round: resumed.run.round,
    auditError: resumed.run.rounds[0]?.auditError,
  }).toEqual({ status: "running", phase: "auditing", round: 1, auditError: undefined });
  const run = await waitForRun(client, stopped.id, isSettled);

  expect({
    status: run.status,
    round: run.round,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
  }).toEqual({ status: "passed", round: 1, verdicts: ["PASS"] });
  expect(await timelineTexts(client, run.agentIds.coder!, "user_message")).toHaveLength(1);
  expect(await timelineTexts(client, run.agentIds.auditor!, "user_message")).toHaveLength(4);
}, 60_000);

test("resuming after an invalid audit with feedback sends only the feedback to the coder", async () => {
  const repo = createRepo();
  const { client } = await startDaemon();

  const started = await client.trioStartRun({
    cwd: repo,
    task: "Write the fake output file [fake:invalid-json-once]",
    roles: FAKE_ROLES,
  });
  const stopped = await waitForRun(client, started.run.id, isSettled);
  expect([stopped.status, stopped.needsUserReason]).toEqual(["needs_user", "invalid_audit"]);

  await client.trioResumeRun({ runId: stopped.id, feedback: "Also mention the task" });
  const run = await waitForRun(client, stopped.id, isSettled);

  expect({
    status: run.status,
    round: run.round,
    verdicts: run.rounds.map((round) => round.audit?.verdict),
  }).toEqual({ status: "passed", round: 2, verdicts: [undefined, "PASS"] });
  const coderPrompts = await timelineTexts(client, run.agentIds.coder!, "user_message");
  expect(coderPrompts).toHaveLength(2);
  expect(coderPrompts[1]).toContain("apply the user's feedback");
  expect(coderPrompts[1]).toContain("Also mention the task");
  expect(coderPrompts[1]).not.toContain("fix the audit findings");
}, 60_000);
