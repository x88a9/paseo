import type { Command } from "commander";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { TrioRunRecord } from "@getpaseo/protocol/trio/rpc-schemas";
import { isHumanOutput, type SingleResult } from "../../output/index.js";
import {
  parsePositiveInteger,
  parseTrioRoleOverrides,
  resolveTrioCwd,
  type TrioRoleFlags,
} from "./parse.js";
import { trioRunSchema } from "./render.js";
import {
  cliName,
  connectTrioClient,
  drainTrioLogs,
  exitCodeForStatus,
  fetchRun,
  formatLogEntry,
  isTerminalStatus,
  sleep,
  TRIO_POLL_INTERVAL_MS,
  type TrioCommandOptions,
} from "./shared.js";

export interface TrioRunOptions extends TrioCommandOptions, TrioRoleFlags {
  cwd?: string;
  maxRounds?: string;
  test?: string[];
  base?: string;
  wait?: boolean;
  follow?: boolean;
}

export async function waitForTrioRun(params: {
  client: DaemonClient;
  runId: string;
  follow: boolean;
  afterSeq?: number;
}): Promise<TrioRunRecord> {
  let afterSeq = params.afterSeq ?? 0;
  const printLogs = async () => {
    if (!params.follow) return;
    afterSeq = await drainTrioLogs({
      client: params.client,
      runId: params.runId,
      afterSeq,
      onEntries: (entries) => {
        for (const entry of entries) process.stderr.write(`${formatLogEntry(entry)}\n`);
      },
    });
  };
  for (;;) {
    const run = await fetchRun(params.client, params.runId);
    await printLogs();
    if (isTerminalStatus(run.status)) {
      // The loop may log its last lines between the log read and the status read.
      const final = await fetchRun(params.client, params.runId);
      await printLogs();
      return final;
    }
    await sleep(TRIO_POLL_INTERVAL_MS);
  }
}

const WORKTREE_WAIT_MS = 15_000;

/** The worktree is created right after the start; give it a moment so the output can name it. */
async function waitForWorktreePath(
  client: DaemonClient,
  started: TrioRunRecord,
): Promise<TrioRunRecord> {
  const deadline = Date.now() + WORKTREE_WAIT_MS;
  let run = started;
  while (!run.worktreePath && run.status === "running" && Date.now() < deadline) {
    await sleep(250);
    run = await fetchRun(client, started.id);
  }
  return run;
}

export async function runTrioRunCommand(
  task: string,
  options: TrioRunOptions,
  _command: Command,
): Promise<SingleResult<TrioRunRecord>> {
  const trimmedTask = task.trim();
  if (!trimmedTask) {
    throw { code: "INVALID_TASK", message: "The task cannot be empty" };
  }
  if (options.daemonTarget.kind === "endpoint" && !options.cwd?.trim()) {
    throw {
      code: "MISSING_CWD",
      message:
        "--cwd is required when --host is specified (the local working directory will not exist on the remote daemon)",
    };
  }
  const roles = parseTrioRoleOverrides(options);
  const maxRounds = options.maxRounds
    ? parsePositiveInteger(options.maxRounds, "--max-rounds")
    : undefined;
  const testCommands = (options.test ?? []).map((command) => command.trim()).filter(Boolean);
  const cwd = resolveTrioCwd(options.cwd);
  const follow = options.follow === true;
  const wait = options.wait === true || follow;

  const client = await connectTrioClient(options.daemonTarget);
  try {
    let started = (
      await client.trioStartRun({
        cwd,
        task: trimmedTask,
        ...(roles ? { roles } : {}),
        ...(maxRounds ? { maxRounds } : {}),
        ...(testCommands.length > 0 ? { testCommands } : {}),
        ...(options.base?.trim() ? { baseRef: options.base.trim() } : {}),
      })
    ).run;
    if (!wait) started = await waitForWorktreePath(client, started);
    if (isHumanOutput(options)) {
      process.stderr.write(
        `Started trio run ${started.id}${started.branch ? ` on branch ${started.branch}` : ""}\n`,
      );
      if (!wait) {
        process.stderr.write(
          `Follow it with: ${cliName()} trio status ${started.id}  |  ${cliName()} trio logs ${started.id} --follow\n`,
        );
      }
    }
    if (!wait) return { type: "single", data: started, schema: trioRunSchema };
    const finished = await waitForTrioRun({ client, runId: started.id, follow });
    process.exitCode = exitCodeForStatus(finished.status);
    return { type: "single", data: finished, schema: trioRunSchema };
  } finally {
    await client.close().catch(() => {});
  }
}
