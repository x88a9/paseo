import type {
  TrioDefect,
  TrioLogEntry,
  TrioNeedsUserReason,
  TrioPhase,
  TrioRole,
  TrioRunStatus,
  TrioRunSummary,
} from "@getpaseo/protocol/trio/rpc-schemas";
import type { StatusBadgeVariant } from "@/components/ui/status-badge";

export const TRIO_ROLES: readonly TrioRole[] = ["instructor", "coder", "auditor"];

const ROLE_LABELS: Record<TrioRole, string> = {
  instructor: "Instructor",
  coder: "Coder",
  auditor: "Auditor",
};

const STATUS_LABELS: Record<TrioRunStatus, string> = {
  running: "Running",
  passed: "Passed",
  needs_user: "Needs you",
  failed: "Failed",
  canceled: "Canceled",
};

const STATUS_VARIANTS: Record<TrioRunStatus, StatusBadgeVariant> = {
  running: "muted",
  passed: "success",
  needs_user: "warning",
  failed: "error",
  canceled: "muted",
};

const PHASE_LABELS: Record<TrioPhase, string> = {
  setup: "Setup",
  instructing: "Planning",
  coding: "Coding",
  testing: "Testing",
  auditing: "Auditing",
  done: "Done",
};

const NEEDS_USER_REASON_LABELS: Record<TrioNeedsUserReason, string> = {
  max_rounds: "Round limit reached without a passing audit",
  invalid_audit: "The auditor did not return a valid verdict",
  phase_timeout: "A phase timed out",
  permission_request: "An agent asked for a permission",
  agent_error: "An agent failed",
  interrupted: "The run was interrupted",
};

const SEVERITY_ORDER: Record<TrioDefect["severity"], number> = {
  blocker: 0,
  major: 1,
  minor: 2,
};

const SEVERITY_VARIANTS: Record<TrioDefect["severity"], StatusBadgeVariant> = {
  blocker: "error",
  major: "warning",
  minor: "muted",
};

/** How often the runs list polls while any run is running, and while none is. */
export const TRIO_ACTIVE_POLL_MS = 2_000;
export const TRIO_IDLE_POLL_MS = 15_000;

export function formatTrioRoleLabel(role: TrioRole): string {
  return ROLE_LABELS[role];
}

export function formatTrioStatusLabel(status: TrioRunStatus): string {
  return STATUS_LABELS[status];
}

export function trioStatusVariant(status: TrioRunStatus): StatusBadgeVariant {
  return STATUS_VARIANTS[status];
}

export function formatTrioPhaseLabel(phase: TrioPhase): string {
  return PHASE_LABELS[phase];
}

export function formatTrioNeedsUserReason(reason: TrioNeedsUserReason): string {
  return NEEDS_USER_REASON_LABELS[reason];
}

export function formatTrioRound(input: { round: number; maxRounds: number }): string {
  return `Round ${input.round}/${input.maxRounds}`;
}

export function trioDefectVariant(severity: TrioDefect["severity"]): StatusBadgeVariant {
  return SEVERITY_VARIANTS[severity];
}

/** Blockers first, then major, then minor; equal severities keep the auditor's order. */
export function sortTrioDefects(defects: readonly TrioDefect[]): TrioDefect[] {
  return defects
    .map((defect, index) => ({ defect, index }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.defect.severity] - SEVERITY_ORDER[b.defect.severity] || a.index - b.index,
    )
    .map((entry) => entry.defect);
}

/** The task's first line, collapsed and cut to `maxLength` characters with an ellipsis. */
export function formatTrioTaskExcerpt(task: string, maxLength = 120): string {
  const firstLine =
    task
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  const collapsed = firstLine.replace(/\s+/g, " ");
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

/** The last path segment of a directory, for naming a run's project. */
export function trioProjectName(cwd: string): string {
  const trimmed = cwd.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return cwd;
  const segments = trimmed.split(/[\\/]/);
  return segments[segments.length - 1] || trimmed;
}

/** Newest first by creation time; ties keep the daemon's order. */
export function sortTrioRuns<T extends Pick<TrioRunSummary, "createdAt">>(runs: readonly T[]): T[] {
  return runs
    .map((run, index) => ({ run, index }))
    .sort((a, b) => {
      const delta = Date.parse(b.run.createdAt) - Date.parse(a.run.createdAt);
      return (Number.isNaN(delta) ? 0 : delta) || a.index - b.index;
    })
    .map((entry) => entry.run);
}

export function hasRunningTrioRun(runs: readonly Pick<TrioRunSummary, "status">[]): boolean {
  return runs.some((run) => run.status === "running");
}

export function trioListPollInterval(runs: readonly Pick<TrioRunSummary, "status">[]): number {
  return hasRunningTrioRun(runs) ? TRIO_ACTIVE_POLL_MS : TRIO_IDLE_POLL_MS;
}

export function trioRunPollInterval(status: TrioRunStatus | undefined): number | false {
  if (status === undefined) return false;
  return status === "running" ? TRIO_ACTIVE_POLL_MS : false;
}

/** Cancel applies to a running run; Resume to a run that stopped for the user or failed. */
export function trioRunActions(status: TrioRunStatus): { canCancel: boolean; canResume: boolean } {
  return {
    canCancel: status === "running",
    canResume: status === "needs_user" || status === "failed",
  };
}

/**
 * How long a Trio screen waits for offline hosts to report their features before it stops
 * showing a spinner and explains why Trio is unavailable.
 */
export const TRIO_HOST_GRACE_MS = 5_000;

/**
 * checking: no host has answered yet and the grace period is still running.
 * ready: a host supports Trio. unsupported: a connected host lacks Trio.
 * offline: no host is connected.
 */
export type TrioHostGate = "checking" | "ready" | "unsupported" | "offline";

/** Resolves the Trio gate from each host's `features.trio` (null while the host is offline). */
export function resolveTrioHostGate(
  availability: readonly (boolean | null)[],
  graceElapsed: boolean,
): TrioHostGate {
  if (availability.some((value) => value === true)) return "ready";
  if (availability.some((value) => value === false)) return "unsupported";
  if (availability.length > 0 && !graceElapsed) return "checking";
  return "offline";
}

/** A run that stopped for the user explains why in its error; only a failed run shows it as an error. */
export function trioRunErrorTone(status: TrioRunStatus): "notice" | "error" {
  return status === "needs_user" ? "notice" : "error";
}

/** Parses the test commands textarea: one command per line, blank lines dropped. */
export function parseTrioTestCommands(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** A positive whole number, or null when the text is anything else. */
export function parsePositiveInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function formatTrioExitCode(input: { exitCode: number | null; timedOut: boolean }): string {
  if (input.timedOut) return "timed out";
  if (input.exitCode === null) return "no exit code";
  return `exit ${input.exitCode}`;
}

export interface TrioLogsData {
  entries: TrioLogEntry[];
  nextSeq: number;
}

/** Appends the entries newer than the last known seq; the daemon's `nextSeq` only moves forward. */
export function mergeTrioLogs(
  previous: TrioLogsData | undefined,
  payload: { entries: TrioLogEntry[]; nextSeq: number },
): TrioLogsData {
  const known = previous?.entries ?? [];
  const lastSeq = known.length > 0 ? (known[known.length - 1]?.seq ?? 0) : 0;
  const fresh = payload.entries.filter((entry) => entry.seq > lastSeq);
  return {
    entries: fresh.length > 0 ? [...known, ...fresh] : known,
    nextSeq: Math.max(previous?.nextSeq ?? 0, payload.nextSeq),
  };
}

export type TrioDiffLineKind = "file" | "hunk" | "add" | "remove" | "context";

export function classifyTrioDiffLine(line: string): TrioDiffLineKind {
  if (
    line.startsWith("diff --git") ||
    line.startsWith("+++ ") ||
    line.startsWith("--- ") ||
    line.startsWith("index ") ||
    line.startsWith("new file mode") ||
    line.startsWith("deleted file mode")
  ) {
    return "file";
  }
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

/** The diff's lines, capped so a huge diff cannot freeze the screen. */
export function splitTrioDiff(
  diff: string,
  maxLines = 3_000,
): { lines: string[]; hiddenLines: number } {
  const all = diff.length === 0 ? [] : diff.replace(/\n$/, "").split("\n");
  if (all.length <= maxLines) return { lines: all, hiddenLines: 0 };
  return { lines: all.slice(0, maxLines), hiddenLines: all.length - maxLines };
}

/** The latest round first. */
export function newestTrioRoundsFirst<T extends { round: number }>(rounds: readonly T[]): T[] {
  const ordered: T[] = [];
  for (let index = rounds.length - 1; index >= 0; index -= 1) {
    const round = rounds[index];
    if (round) ordered.push(round);
  }
  return ordered;
}
