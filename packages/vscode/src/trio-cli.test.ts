import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCancelArgs,
  buildDiffArgs,
  buildLogsArgs,
  buildResumeArgs,
  buildRunArgs,
  canResume,
  classifyFailure,
  defaultCliName,
  parseCliErrorOutput,
  parseDiff,
  parseDoctor,
  parseLogLines,
  parseRun,
  parseRunList,
  planSpawn,
  resolveCliPath,
  sanitizeForCmd,
  statusBarText,
  type CliSettings,
} from "./trio-cli";

const settings: CliSettings = { cliPath: "", host: "" };
const summary = {
  id: "abc",
  task: "do it",
  cwd: "/r",
  status: "running",
  phase: "coding",
  round: 2,
  maxRounds: 3,
  createdAt: "t",
  updatedAt: "t",
};

test("run args keep task and flags as separate array items", () => {
  const task = 'fix "x"; rm -rf / $(whoami)';
  const args = buildRunArgs(
    {
      task,
      cwd: "/repo",
      coder: "opencode/openrouter/deepseek/x",
      maxRounds: 4,
      testCommands: ["npm test", " "],
    },
    settings,
  );
  assert.deepEqual(args, [
    "trio",
    "run",
    task,
    "--cwd",
    "/repo",
    "--json",
    "--coder",
    "opencode/openrouter/deepseek/x",
    "--max-rounds",
    "4",
    "--test",
    "npm test",
  ]);
});

test("run args reject an empty task and append --host", () => {
  assert.throws(() => buildRunArgs({ task: "  ", cwd: "/r" }, settings));
  const args = buildLogsArgs("abc", { cliPath: "", host: "h:1" });
  assert.deepEqual(args.slice(-2), ["--host", "h:1"]);
});

test("resume, cancel and diff args", () => {
  assert.deepEqual(
    buildResumeArgs({ runId: "r", feedback: " fix it ", extraRounds: 2 }, settings),
    ["trio", "resume", "r", "--feedback", "fix it", "--extra-rounds", "2", "--json"],
  );
  assert.deepEqual(buildCancelArgs("r", settings), ["trio", "cancel", "r", "--json"]);
  assert.deepEqual(buildDiffArgs("r", settings), ["trio", "diff", "r", "--json"]);
});

test("cli name per platform", () => {
  assert.equal(defaultCliName("win32"), "paseo-trio.cmd");
  assert.equal(defaultCliName("linux"), "paseo-trio");
  assert.equal(resolveCliPath({ cliPath: " /x/paseo-trio ", host: "" }), "/x/paseo-trio");
});

test("parses lists, runs, diffs and logs", () => {
  const list = parseRunList(JSON.stringify([summary]));
  assert.equal(list[0]?.round, 2);
  const run = parseRun(
    JSON.stringify({
      ...summary,
      status: "needs_user",
      rounds: [
        {
          round: 1,
          audit: {
            verdict: "FAIL",
            summary: "s",
            defects: [{ severity: "major", description: "d", file: "a.ts" }],
          },
        },
      ],
    }),
  );
  assert.equal(run.rounds[0]?.audit?.defects[0]?.file, "a.ts");
  assert.equal(canResume(run), true);
  const diff = parseDiff(JSON.stringify({ runId: "r", diff: "x", truncated: true, branch: "b" }));
  assert.equal(diff.truncated, true);
  const logs = parseLogLines(
    `${JSON.stringify({ seq: 1, at: "t", level: "info", phase: "setup", round: 1, message: "m" })}\nnot json\n`,
  );
  assert.equal(logs.length, 1);
});

test("invalid JSON and shapes are errors, never silently accepted", () => {
  assert.throws(() => parseRunList("nope"));
  assert.throws(() => parseRunList("{}"));
  assert.throws(() => parseRunList(JSON.stringify([{ id: "a", task: "t", status: "weird" }])));
  assert.throws(() => parseDiff(JSON.stringify({ runId: "r" })));
  assert.throws(() => parseDoctor("[]"));
});

test("doctor unknown status counts as fail", () => {
  const report = parseDoctor(
    JSON.stringify({ ok: false, checks: [{ id: "a", label: "A", status: "bogus", detail: "d" }] }),
  );
  assert.equal(report.checks[0]?.status, "fail");
});

test("failures are classified with a pointer to the daemon start command", () => {
  const missing = classifyFailure({
    stdout: "",
    stderr: "",
    spawnErrorCode: "ENOENT",
    cliPath: "p",
  });
  assert.equal(missing.kind, "cli_missing");
  const down = classifyFailure({
    stdout: JSON.stringify({ error: { code: "DAEMON_NOT_RUNNING", message: "x" } }),
    stderr: "",
    cliPath: "p",
  });
  assert.equal(down.kind, "daemon_not_running");
  assert.match(down.message, /paseo-trio daemon start/);
  const other = classifyFailure({
    stdout: JSON.stringify({ error: { userMessage: "Trio run not found: x", code: "c" } }),
    stderr: "",
    cliPath: "p",
  });
  assert.equal(other.message, "Trio run not found: x");
  assert.equal(parseCliErrorOutput("garbage"), undefined);
});

test("windows .cmd wrappers run through cmd.exe with sanitized arguments", () => {
  const plan = planSpawn("paseo-trio.cmd", ["trio", 'a "b" & %PATH% ^ !x'], "win32");
  assert.equal(plan.file, "cmd.exe");
  assert.equal(plan.windowsVerbatimArguments, true);
  const line = plan.args[3] ?? "";
  assert.equal(line.includes("%PATH%"), false);
  assert.equal(line.includes('"b"'), false);
  assert.equal(sanitizeForCmd("a\nb\\"), "a b/");
  const direct = planSpawn("/x/paseo-trio", ["a"], "linux");
  assert.equal(direct.file, "/x/paseo-trio");
});

test("status bar text", () => {
  assert.equal(statusBarText([], undefined), "Trio: no runs");
  assert.equal(
    statusBarText([parseRunList(JSON.stringify([summary]))[0]!]),
    "Trio: running, coding, round 2/3",
  );
});
