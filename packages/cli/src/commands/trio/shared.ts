import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  TrioLogEntry,
  TrioRunRecord,
  TrioRunStatus,
  TrioRunSummary,
} from "@getpaseo/protocol/trio/rpc-schemas";
import { connectToDaemon } from "../../utils/client.js";
import type { DaemonTarget } from "../../utils/daemon-target.js";
import type { CommandError, CommandOptions } from "../../output/index.js";
import { renderErrorAsync, toCommandError } from "../../output/index.js";
import { extractOutputOptions } from "../../output/with-output.js";
import { withGlobalOptions } from "../../utils/command-options.js";
import type { Command } from "commander";

export interface TrioCommandOptions extends CommandOptions {
  host?: string;
}

export const TRIO_POLL_INTERVAL_MS = 1000;

/** The command name hints print. The install wrapper sets PASEO_CLI_NAME so hints name it. */
export function cliName(env: NodeJS.ProcessEnv = process.env): string {
  return env.PASEO_CLI_NAME?.trim() || "paseo";
}

export async function connectTrioClient(target: DaemonTarget): Promise<DaemonClient> {
  const client = await connectToDaemon({ target });
  if (client.getLastServerInfoMessage()?.features?.trio !== true) {
    await client.close().catch(() => {});
    throw {
      code: "UNSUPPORTED_HOST",
      message: "This daemon does not support trio runs.",
      details: `Start the daemon from this fork (install-trio.sh sets it up) or update the host. \`${cliName()} trio doctor\` checks the setup.`,
    } satisfies CommandError;
  }
  return client;
}

export function isTerminalStatus(status: TrioRunStatus): boolean {
  return status !== "running";
}

/** passed: 0, needs_user: 2, failed or canceled: 1. */
export function exitCodeForStatus(status: TrioRunStatus): number {
  if (status === "passed") return 0;
  if (status === "needs_user") return 2;
  return 1;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatAge(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (Number.isNaN(seconds)) return "-";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function excerpt(text: string, max: number): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

export function formatLogEntry(entry: TrioLogEntry): string {
  const level = entry.level === "info" ? "" : ` ${entry.level.toUpperCase()}`;
  return `${entry.at} [r${entry.round} ${entry.phase}]${level} ${entry.message}`;
}

export function formatRoleSpec(role: { provider: string; model?: string }): string {
  return role.model ? `${role.provider}/${role.model}` : role.provider;
}

export function toRunSummaryRow(summary: TrioRunSummary) {
  return {
    id: summary.id,
    status: summary.status,
    phase: summary.phase,
    round: `${summary.round}/${summary.maxRounds}`,
    verdict: summary.lastVerdict ?? "-",
    task: excerpt(summary.task, 48),
    age: formatAge(summary.createdAt),
  };
}

/** Reads logs newer than `afterSeq`, handing each page to `onEntries`. Returns the new cursor. */
export async function drainTrioLogs(params: {
  client: DaemonClient;
  runId: string;
  afterSeq: number;
  onEntries: (entries: TrioLogEntry[]) => void;
}): Promise<number> {
  const page = await params.client.trioGetLogs({
    runId: params.runId,
    afterSeq: params.afterSeq,
  });
  if (page.entries.length > 0) params.onEntries(page.entries);
  return page.nextSeq;
}

export async function fetchRun(client: DaemonClient, runId: string): Promise<TrioRunRecord> {
  return (await client.trioGetRun({ runId })).run;
}

/**
 * For commands that print their own output (log streaming). Mirrors `withOutput` error handling
 * and leaves the exit code to the handler.
 */
export function withStreamingOutput<Args extends unknown[]>(
  handler: (...args: [...Args, TrioCommandOptions, Command]) => Promise<void>,
) {
  return withGlobalOptions(async (...args: [...Args, TrioCommandOptions, Command]) => {
    const options = args[args.length - 2] as TrioCommandOptions;
    try {
      await handler(...args);
    } catch (error) {
      const output = await renderErrorAsync(toCommandError(error), extractOutputOptions(options));
      process.stderr.write(`${output}\n`);
      process.exit(1);
    }
  });
}
