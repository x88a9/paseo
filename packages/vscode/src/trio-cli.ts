// Pure logic and the process wrapper for the paseo-trio CLI. This file must not import "vscode",
// so the smoke script and the unit tests can load it in plain Node.
import { execFile, type ExecFileException } from "node:child_process";

export type RunStatus = "running" | "passed" | "needs_user" | "failed" | "canceled";

export interface RoleSpec {
  provider: string;
  model?: string;
}

export interface Defect {
  severity: string;
  description: string;
  file?: string;
}

export interface Round {
  round: number;
  audit?: { verdict: string; summary: string; defects: Defect[] };
  auditError?: string;
  userFeedback?: string;
}

export interface RunSummary {
  id: string;
  task: string;
  cwd: string;
  status: RunStatus;
  phase: string;
  round: number;
  maxRounds: number;
  branch?: string;
  worktreePath?: string;
  needsUserReason?: string;
  error?: string;
  lastVerdict?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunRecord extends RunSummary {
  rounds: Round[];
}

export interface LogEntry {
  seq: number;
  at: string;
  level: string;
  phase: string;
  round: number;
  message: string;
}

export interface DiffResult {
  runId: string;
  branch: string | null;
  baseRef: string | null;
  truncated: boolean;
  diff: string;
}

export interface DoctorCheck {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail";
  detail: string;
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  partial: boolean;
  checks: DoctorCheck[];
}

export interface CliSettings {
  /** Empty means the default name for the platform. */
  cliPath: string;
  /** Optional --host value. */
  host: string;
}

export type CliErrorKind = "cli_missing" | "daemon_not_running" | "unsupported_host" | "failed";

export class CliError extends Error {
  constructor(
    readonly kind: CliErrorKind,
    message: string,
    readonly code?: string,
    readonly stdout?: string,
  ) {
    super(message);
    this.name = "CliError";
  }
}

export const DAEMON_START_HINT = "paseo-trio daemon start";

export function defaultCliName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "paseo-trio.cmd" : "paseo-trio";
}

export function resolveCliPath(
  settings: CliSettings,
  platform: NodeJS.Platform = process.platform,
): string {
  return settings.cliPath.trim() || defaultCliName(platform);
}

function withHost(args: string[], settings: CliSettings): string[] {
  const host = settings.host.trim();
  return host ? [...args, "--host", host] : args;
}

// ---------- argument builders (arrays only, never shell strings) ----------

export interface StartRunInput {
  task: string;
  cwd: string;
  instructor?: string;
  coder?: string;
  auditor?: string;
  maxRounds?: number;
  testCommands?: string[];
  base?: string;
}

export function buildRunArgs(input: StartRunInput, settings: CliSettings): string[] {
  const task = input.task.trim();
  if (!task) throw new CliError("failed", "The task cannot be empty.");
  const args = ["trio", "run", task, "--cwd", input.cwd, "--json"];
  for (const [flag, value] of [
    ["--instructor", input.instructor],
    ["--coder", input.coder],
    ["--auditor", input.auditor],
  ] as const) {
    if (value?.trim()) args.push(flag, value.trim());
  }
  if (input.maxRounds && input.maxRounds > 0) args.push("--max-rounds", String(input.maxRounds));
  for (const command of input.testCommands ?? []) {
    if (command.trim()) args.push("--test", command.trim());
  }
  if (input.base?.trim()) args.push("--base", input.base.trim());
  return withHost(args, settings);
}

export function buildListArgs(settings: CliSettings): string[] {
  return withHost(["trio", "status", "--json"], settings);
}

export function buildStatusArgs(runId: string, settings: CliSettings): string[] {
  return withHost(["trio", "status", runId, "--json"], settings);
}

export function buildLogsArgs(runId: string, settings: CliSettings, follow = false): string[] {
  const args = ["trio", "logs", runId, "--json"];
  if (follow) args.push("--follow");
  return withHost(args, settings);
}

export function buildDiffArgs(runId: string, settings: CliSettings): string[] {
  return withHost(["trio", "diff", runId, "--json"], settings);
}

export function buildCancelArgs(runId: string, settings: CliSettings): string[] {
  return withHost(["trio", "cancel", runId, "--json"], settings);
}

export interface ResumeInput {
  runId: string;
  feedback?: string;
  extraRounds?: number;
}

export function buildResumeArgs(input: ResumeInput, settings: CliSettings): string[] {
  const args = ["trio", "resume", input.runId];
  if (input.feedback?.trim()) args.push("--feedback", input.feedback.trim());
  if (input.extraRounds && input.extraRounds > 0) {
    args.push("--extra-rounds", String(input.extraRounds));
  }
  args.push("--json");
  return withHost(args, settings);
}

export function buildDoctorArgs(cwd: string | undefined, settings: CliSettings): string[] {
  const args = ["trio", "doctor", "--json"];
  if (cwd) args.push("--cwd", cwd);
  return withHost(args, settings);
}

// ---------- JSON parsing ----------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError("failed", `The CLI returned invalid JSON for ${what}.`);
  }
}

const STATUSES = new Set(["running", "passed", "needs_user", "failed", "canceled"]);

function toSummary(value: unknown): RunSummary {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.task !== "string" ||
    typeof value.status !== "string" ||
    !STATUSES.has(value.status)
  ) {
    throw new CliError("failed", "The CLI returned a run in an unexpected format.");
  }
  const str = (key: string): string | undefined =>
    typeof value[key] === "string" ? (value[key] as string) : undefined;
  const num = (key: string, fallback: number): number =>
    typeof value[key] === "number" ? (value[key] as number) : fallback;
  return {
    id: value.id,
    task: value.task,
    cwd: str("cwd") ?? "",
    status: value.status as RunStatus,
    phase: str("phase") ?? "",
    round: num("round", 1),
    maxRounds: num("maxRounds", 1),
    branch: str("branch"),
    worktreePath: str("worktreePath"),
    needsUserReason: str("needsUserReason"),
    error: str("error"),
    lastVerdict: str("lastVerdict"),
    createdAt: str("createdAt") ?? "",
    updatedAt: str("updatedAt") ?? "",
  };
}

function toRound(value: unknown): Round {
  if (!isRecord(value) || typeof value.round !== "number") {
    throw new CliError("failed", "The CLI returned a round in an unexpected format.");
  }
  const round: Round = { round: value.round };
  const audit = value.audit;
  if (isRecord(audit) && typeof audit.verdict === "string") {
    const defects = Array.isArray(audit.defects) ? audit.defects : [];
    round.audit = {
      verdict: audit.verdict,
      summary: typeof audit.summary === "string" ? audit.summary : "",
      defects: defects.filter(isRecord).map((defect) => ({
        severity: typeof defect.severity === "string" ? defect.severity : "major",
        description: typeof defect.description === "string" ? defect.description : "",
        file: typeof defect.file === "string" ? defect.file : undefined,
      })),
    };
  }
  if (typeof value.auditError === "string") round.auditError = value.auditError;
  if (typeof value.userFeedback === "string") round.userFeedback = value.userFeedback;
  return round;
}

export function parseRunList(stdout: string): RunSummary[] {
  const data = parseJson(stdout, "the run list");
  if (!Array.isArray(data)) throw new CliError("failed", "The CLI did not return a run list.");
  return data.map(toSummary);
}

export function parseRun(stdout: string): RunRecord {
  const data = parseJson(stdout, "a run");
  const summary = toSummary(data);
  const rounds = isRecord(data) && Array.isArray(data.rounds) ? data.rounds.map(toRound) : [];
  return { ...summary, rounds };
}

export function parseDiff(stdout: string): DiffResult {
  const data = parseJson(stdout, "the diff");
  if (!isRecord(data) || typeof data.diff !== "string" || typeof data.runId !== "string") {
    throw new CliError("failed", "The CLI returned a diff in an unexpected format.");
  }
  return {
    runId: data.runId,
    branch: typeof data.branch === "string" ? data.branch : null,
    baseRef: typeof data.baseRef === "string" ? data.baseRef : null,
    truncated: data.truncated === true,
    diff: data.diff,
  };
}

/** Logs are one JSON object per line. Lines that are not valid entries are skipped. */
export function parseLogLines(stdout: string): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (isRecord(value) && typeof value.seq === "number" && typeof value.message === "string") {
      entries.push({
        seq: value.seq,
        at: typeof value.at === "string" ? value.at : "",
        level: typeof value.level === "string" ? value.level : "info",
        phase: typeof value.phase === "string" ? value.phase : "",
        round: typeof value.round === "number" ? value.round : 1,
        message: value.message,
      });
    }
  }
  return entries;
}

export function parseDoctor(stdout: string): DoctorReport {
  const data = parseJson(stdout, "the doctor report");
  if (!isRecord(data) || !Array.isArray(data.checks)) {
    throw new CliError("failed", "The CLI returned a doctor report in an unexpected format.");
  }
  const checks: DoctorCheck[] = data.checks.filter(isRecord).map((check) => ({
    id: String(check.id ?? ""),
    label: String(check.label ?? ""),
    status: check.status === "ok" || check.status === "warn" ? check.status : "fail",
    detail: String(check.detail ?? ""),
    fix: typeof check.fix === "string" ? check.fix : undefined,
  }));
  return { ok: data.ok === true, partial: data.partial === true, checks };
}

export function formatLogEntry(entry: LogEntry): string {
  const level = entry.level === "info" ? "" : ` ${entry.level.toUpperCase()}`;
  return `${entry.at} [r${entry.round} ${entry.phase}]${level} ${entry.message}`;
}

// ---------- display helpers ----------

export function statusIconId(run: Pick<RunSummary, "status">): string {
  switch (run.status) {
    case "running":
      return "sync~spin";
    case "passed":
      return "pass";
    case "needs_user":
      return "question";
    case "failed":
      return "error";
    case "canceled":
      return "circle-slash";
  }
}

export function describeRun(run: RunSummary): string {
  const parts: string[] = [run.status.replace("_", " ")];
  if (run.status === "running") parts.push(run.phase);
  parts.push(`round ${run.round}/${run.maxRounds}`);
  return parts.join(", ");
}

export function statusBarText(runs: RunSummary[], selectedId?: string): string {
  const run = runs.find((candidate) => candidate.id === selectedId) ?? runs[0];
  if (!run) return "Trio: no runs";
  return `Trio: ${describeRun(run)}`;
}

/** The daemon resumes runs that need the user or failed. */
export function canResume(run: Pick<RunSummary, "status">): boolean {
  return run.status === "needs_user" || run.status === "failed";
}

export function hasRunning(runs: RunSummary[]): boolean {
  return runs.some((run) => run.status === "running");
}

// ---------- failure classification ----------

export interface ParsedCliError {
  code?: string;
  message: string;
  details?: string;
}

/** The CLI prints `{ "error": { code, message, ... } }` to stdout (or stderr) with --json. */
export function parseCliErrorOutput(output: string): ParsedCliError | undefined {
  const text = output.trim();
  if (!text) return undefined;
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(start));
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !isRecord(value.error)) return undefined;
  const error = value.error;
  const rawMessage = [error.userMessage, error.message].find((m) => typeof m === "string");
  if (typeof rawMessage !== "string") return undefined;
  const message = rawMessage;
  return {
    code: typeof error.code === "string" ? error.code : undefined,
    message,
    details: typeof error.details === "string" ? error.details : undefined,
  };
}

export function classifyFailure(params: {
  stdout: string;
  stderr: string;
  spawnErrorCode?: string;
  cliPath: string;
}): CliError {
  if (params.spawnErrorCode === "ENOENT") {
    return new CliError(
      "cli_missing",
      `Could not find the Paseo Trio CLI "${params.cliPath}". Install the fork with scripts/install-trio.sh (macOS, Linux) or scripts/install-trio.ps1 (Windows), or set paseoTrio.cliPath.`,
      "ENOENT",
    );
  }
  const parsed = parseCliErrorOutput(params.stdout) ?? parseCliErrorOutput(params.stderr);
  if (parsed?.code === "DAEMON_NOT_RUNNING") {
    return new CliError(
      "daemon_not_running",
      `The Paseo Trio daemon is not running. Start it with: ${DAEMON_START_HINT}`,
      parsed.code,
    );
  }
  if (parsed?.code === "UNSUPPORTED_HOST") {
    return new CliError(
      "unsupported_host",
      `${parsed.message} ${parsed.details ?? ""}`.trim(),
      parsed.code,
    );
  }
  if (parsed) {
    return new CliError("failed", parsed.message, parsed.code);
  }
  const fallback = (params.stderr || params.stdout).trim().split("\n").slice(-3).join("\n");
  return new CliError(
    "failed",
    fallback || "The Paseo Trio CLI failed without a message.",
    undefined,
    params.stdout,
  );
}

// ---------- process execution ----------

/**
 * Node refuses to start .cmd/.bat files without a shell. The only safe route is cmd.exe with a
 * command line we quote ourselves, so characters cmd.exe treats specially inside quotes are
 * replaced first. This only affects Windows wrappers (paseo-trio.cmd).
 */
export function sanitizeForCmd(value: string): string {
  return value
    .replace(/\r?\n/g, " ")
    .replace(/"/g, "'")
    .replace(/%/g, "\uFF05")
    .replace(/!/g, "\uFF01")
    .replace(/\^/g, "\uFF3E")
    .replace(/\\+$/, (match) => match.replace(/\\/g, "/"));
}

export function isWindowsBatch(cliPath: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" && /\.(cmd|bat)$/i.test(cliPath);
}

export interface SpawnPlan {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

export function planSpawn(
  cliPath: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
): SpawnPlan {
  if (!isWindowsBatch(cliPath, platform)) {
    return { file: cliPath, args, windowsVerbatimArguments: false };
  }
  const quoted = [cliPath, ...args].map((part) => `"${sanitizeForCmd(part)}"`).join(" ");
  return {
    file: "cmd.exe",
    args: ["/d", "/s", "/c", `"${quoted}"`],
    windowsVerbatimArguments: true,
  };
}

export interface CliResult {
  stdout: string;
  stderr: string;
}

export interface RunCliOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const MAX_BUFFER = 64 * 1024 * 1024;

export function runCli(
  settings: CliSettings,
  args: string[],
  options: RunCliOptions = {},
): Promise<CliResult> {
  const cliPath = resolveCliPath(settings);
  const plan = planSpawn(cliPath, args);
  return new Promise((resolve, reject) => {
    execFile(
      plan.file,
      plan.args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        windowsVerbatimArguments: plan.windowsVerbatimArguments,
        signal: options.signal,
        encoding: "utf8",
      },
      (error: ExecFileException | null, stdout: string, stderr: string) => {
        if (!error) {
          resolve({ stdout, stderr });
          return;
        }
        const code = typeof error.code === "string" ? error.code : undefined;
        // `cmd.exe` reports a missing wrapper as exit code 1 with this text.
        const missingOnWindows =
          plan.file === "cmd.exe" && /not recognized|nicht erkannt/i.test(stderr);
        reject(
          classifyFailure({
            stdout,
            stderr: error.killed ? `Timed out. ${stderr}` : stderr,
            spawnErrorCode: code === "ENOENT" || missingOnWindows ? "ENOENT" : code,
            cliPath,
          }),
        );
      },
    );
  });
}

/** Parses JSON that the CLI printed, treating non-zero exits as already rejected by runCli. */
export async function runJson<T>(
  settings: CliSettings,
  args: string[],
  parse: (stdout: string) => T,
  options?: RunCliOptions,
): Promise<T> {
  const { stdout } = await runCli(settings, args, options);
  return parse(stdout);
}

/** Doctor exits non-zero when a check fails but still prints the report; show that report. */
export async function runDoctor(
  settings: CliSettings,
  args: string[],
  options?: RunCliOptions,
): Promise<DoctorReport> {
  try {
    return parseDoctor((await runCli(settings, args, options)).stdout);
  } catch (error) {
    if (error instanceof CliError && error.kind === "failed" && error.stdout) {
      try {
        return parseDoctor(error.stdout);
      } catch {
        // Not a report; report the original failure.
      }
    }
    throw error;
  }
}
