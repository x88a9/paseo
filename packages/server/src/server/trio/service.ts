import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Logger } from "pino";
import type {
  TrioEffectiveConfig,
  TrioLogEntry,
  TrioNeedsUserReason,
  TrioRole,
  TrioRoleConfig,
  TrioRoleOverrides,
  TrioRound,
  TrioRunRecord,
  TrioRunSummary,
  TrioTestResult,
} from "@getpaseo/protocol/trio/rpc-schemas";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import { expandUserPath } from "../path-utils.js";
import type { CreatePaseoWorktreeInput } from "../paseo-worktree-service.js";
import type { CreatePaseoWorktreeWorkflowResult } from "../worktree-session.js";
import { TRIO_ROLE_LABEL, TRIO_ROUND_LABEL, TRIO_RUN_LABEL } from "./agent-labels.js";
import { isFailedTest, requestTrioAudit } from "./audit.js";
import { runTrioDoctor, type TrioDoctorProviders } from "./doctor.js";
import { requireTrioConfig, resolveTrioConfig, type TrioConfigResolution } from "./config.js";
import {
  canonicalWorktreePath,
  findWorktreeForBranch,
  localBranchExists,
  readWorktreeDiff,
  resolveCommit,
  resolveRepoRoot,
  type WorktreeDiff,
} from "./git.js";
import {
  buildAuditorPrompt,
  buildCoderPrompt,
  buildInstructorPrompt,
  TRIO_AUDIT_DIFF_MAX_BYTES,
} from "./prompts.js";
import { generateTrioRunId, TrioRunStore, type TrioLogPage } from "./store.js";
import { runTrioTestCommand } from "./test-commands.js";

export const TRIO_DIFF_MAX_BYTES = 500 * 1024;
const MAX_CODER_TEXT_CHARS = 20 * 1024;
const MAX_LIST_LIMIT = 200;

export type TrioAgentManager = Pick<
  AgentManager,
  | "cancelAgentRun"
  | "createAgentFromRecord"
  | "getAgent"
  | "getRegisteredProviderIds"
  | "resumeAgentFromPersistence"
  | "runAgent"
  | "subscribe"
  | "waitForAgentClose"
>;

/** A new branch off the base commit, or a checkout of the run's branch when it already exists. */
export type TrioWorktreeInput = Pick<
  CreatePaseoWorktreeInput,
  "cwd" | "action" | "branchName" | "refName" | "worktreeSlug" | "baseBranch"
>;

interface TrioWorktree {
  worktreePath: string;
  workspaceId?: string;
  repoRoot: string;
  branch: string;
}

export interface TrioServiceOptions {
  paseoHome: string;
  logger: Logger;
  agentManager: TrioAgentManager;
  agentStorage: AgentStorage;
  createAgent: BoundCreateAgentCommand;
  createWorktreeWorkspace: (input: TrioWorktreeInput) => Promise<CreatePaseoWorktreeWorkflowResult>;
  /** Provider inspection for `trio.doctor`. Without it the doctor RPC reports it is unavailable. */
  doctorProviders?: TrioDoctorProviders;
  now?: () => Date;
}

export interface StartTrioRunInput {
  cwd: string;
  task: string;
  roles?: TrioRoleOverrides;
  maxRounds?: number;
  testCommands?: string[];
  baseRef?: string;
}

export interface ResumeTrioRunInput {
  runId: string;
  feedback?: string;
  extraRounds?: number;
}

export interface TrioRunDiff extends WorktreeDiff {
  baseRef?: string;
  branch?: string;
}

export class TrioRunNotFoundError extends Error {
  constructor(readonly runId: string) {
    super(`Trio run not found: ${runId}`);
    this.name = "TrioRunNotFoundError";
  }
}

export class TrioStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrioStateConflictError";
  }
}

export class TrioStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrioStartError";
  }
}

/** Why a run's loop stopped mid-step. A timeout is the phase's own deadline. */
export class TrioInterrupt extends Error {
  constructor(
    readonly kind: "shutdown" | "cancel" | "timeout",
    message: string,
  ) {
    super(message);
    this.name = "TrioInterrupt";
  }
}

class TrioPermissionRequestError extends Error {
  constructor(readonly role: TrioRole) {
    super(`The ${role} agent asked for a permission; answer it in Paseo, then resume the run`);
    this.name = "TrioPermissionRequestError";
  }
}

class TrioSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrioSetupError";
  }
}

class TrioAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrioAgentError";
  }
}

interface ActiveRun {
  controller: AbortController;
  done: Promise<void>;
}

interface RoleAgent {
  agentId: string;
  created: boolean;
}

type TrioRunPatch = Partial<Omit<TrioRunRecord, "id">>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function slugifyTask(task: string): string {
  const slug = task
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "run";
}

function currentRound(run: TrioRunRecord): TrioRound | undefined {
  return run.rounds.find((round) => round.round === run.round);
}

function replaceCurrentRound(run: TrioRunRecord, patch: Partial<TrioRound>): TrioRound[] {
  return run.rounds.map((round) => (round.round === run.round ? { ...round, ...patch } : round));
}

function toSummary(run: TrioRunRecord): TrioRunSummary {
  const lastVerdict = run.rounds.findLast((round) => round.audit)?.audit?.verdict;
  return {
    id: run.id,
    task: run.task,
    cwd: run.cwd,
    status: run.status,
    phase: run.phase,
    round: run.round,
    maxRounds: run.maxRounds,
    roles: run.roles,
    ...(run.branch ? { branch: run.branch } : {}),
    ...(run.worktreePath ? { worktreePath: run.worktreePath } : {}),
    ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
    ...(run.needsUserReason ? { needsUserReason: run.needsUserReason } : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(lastVerdict ? { lastVerdict } : {}),
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

function describeRole(role: TrioRoleConfig): string {
  return role.model ? `${role.provider} (${role.model})` : role.provider;
}

function describeTestResult(result: TrioTestResult): string {
  if (result.timedOut) {
    return `Test command timed out: ${result.command}`;
  }
  return `Test command exited with ${String(result.exitCode)}: ${result.command}`;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function normalizeRoles(roles: TrioRoleOverrides | undefined): TrioRoleOverrides | undefined {
  if (!roles) {
    return undefined;
  }
  const normalized: TrioRoleOverrides = {};
  for (const name of ["instructor", "coder", "auditor"] as const) {
    const role = roles[name];
    if (!role) continue;
    const provider = role.provider.trim();
    const model = role.model?.trim();
    const modeId = role.modeId?.trim();
    normalized[name] = {
      provider,
      ...(model ? { model } : {}),
      ...(modeId ? { modeId } : {}),
    };
  }
  return normalized;
}

/**
 * Drives trio runs: setup -> instructing -> coding -> testing -> auditing, looping back to coding
 * on FAIL until the round limit. Every transition is persisted before the next step starts, so a
 * daemon restart resumes a run at the step it was in.
 */
export class TrioService {
  private readonly store: TrioRunStore;
  private readonly logger: Logger;
  private readonly paseoHome: string;
  private readonly agentManager: TrioAgentManager;
  private readonly agentStorage: AgentStorage;
  private readonly createAgent: BoundCreateAgentCommand;
  private readonly createWorktreeWorkspace: TrioServiceOptions["createWorktreeWorkspace"];
  private readonly doctorProviders: TrioDoctorProviders | undefined;
  private readonly now: () => Date;
  private readonly active = new Map<string, ActiveRun>();
  private readonly pendingRecovery: string[] = [];
  private recovered: Promise<void> | null = null;
  private stopping = false;

  constructor(options: TrioServiceOptions) {
    this.logger = options.logger.child({ module: "trio-service" });
    this.paseoHome = options.paseoHome;
    this.store = new TrioRunStore(join(options.paseoHome, "trio", "runs"), this.logger);
    this.agentManager = options.agentManager;
    this.agentStorage = options.agentStorage;
    this.createAgent = options.createAgent;
    this.createWorktreeWorkspace = options.createWorktreeWorkspace;
    this.doctorProviders = options.doctorProviders;
    this.now = options.now ?? (() => new Date());
  }

  async runDoctor(cwd?: string) {
    if (!this.doctorProviders) {
      throw new Error("Provider inspection is not available on this daemon");
    }
    return runTrioDoctor({
      paseoHome: this.paseoHome,
      ...(cwd ? { cwd: resolve(expandUserPath(cwd)) } : {}),
      providers: this.doctorProviders,
    });
  }

  /** Finds runs a previous daemon left running. `start()` resumes them. */
  recover(): Promise<void> {
    this.recovered ??= this.recoverRuns();
    return this.recovered;
  }

  private async recoverRuns(): Promise<void> {
    for (const run of await this.store.list()) {
      if (run.status !== "running") continue;
      if (run.phase !== "setup" && (!run.worktreePath || !(await isDirectory(run.worktreePath)))) {
        await this.finish(run.id, {
          status: "needs_user",
          needsUserReason: "interrupted",
          error: `The run was interrupted by a daemon restart and its worktree is gone: ${run.worktreePath ?? "(none)"}`,
        });
        continue;
      }
      await this.log(run, "info", "Resumed after daemon restart");
      this.pendingRecovery.push(run.id);
    }
  }

  async start(): Promise<void> {
    await this.recover();
    for (const runId of this.pendingRecovery.splice(0)) {
      this.launch(runId);
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const running = [...this.active.values()];
    for (const entry of running) {
      entry.controller.abort(new TrioInterrupt("shutdown", "The daemon is shutting down"));
    }
    await Promise.allSettled(running.map((entry) => entry.done));
  }

  async getEffectiveConfig(cwd?: string): Promise<TrioConfigResolution> {
    const repoRoot = cwd ? await this.resolveRepoRootOrNull(cwd) : null;
    return resolveTrioConfig({ paseoHome: this.paseoHome, repoRoot });
  }

  private async resolveRepoRootOrNull(cwd: string): Promise<string | null> {
    const resolvedCwd = resolve(expandUserPath(cwd));
    if (!(await isDirectory(resolvedCwd))) {
      return null;
    }
    return resolveRepoRoot(resolvedCwd);
  }

  async startRun(input: StartTrioRunInput): Promise<TrioRunRecord> {
    if (this.stopping) {
      throw new TrioStartError("The daemon is shutting down");
    }
    const task = input.task.trim();
    if (!task) {
      throw new TrioStartError("Task is required");
    }
    const cwd = resolve(expandUserPath(input.cwd));
    if (!(await isDirectory(cwd))) {
      throw new TrioStartError(`Directory not found: ${cwd}`);
    }
    const repoRoot = await resolveRepoRoot(cwd);
    if (!repoRoot) {
      throw new TrioStartError(`${cwd} is not inside a git repository`);
    }
    const testCommands = input.testCommands
      ?.map((command) => command.trim())
      .filter((command) => command.length > 0);
    const config = await requireTrioConfig({
      paseoHome: this.paseoHome,
      repoRoot,
      request: {
        roles: normalizeRoles(input.roles),
        maxRounds: input.maxRounds,
        testCommands,
      },
    });
    this.assertProviders(config);
    const requestedBase = input.baseRef?.trim();
    const baseRef = await resolveCommit(cwd, requestedBase || "HEAD");
    if (!baseRef) {
      throw new TrioStartError(
        requestedBase
          ? `Base ref not found: ${requestedBase}`
          : "The repository has no commits yet; commit once before starting a trio run",
      );
    }

    const id = generateTrioRunId();
    const now = this.now().toISOString();
    const run = await this.store.create({
      id,
      task,
      cwd,
      repoRoot,
      branch: `trio/${slugifyTask(task)}-${id.slice(0, 6)}`,
      baseRef,
      status: "running",
      phase: "setup",
      round: 1,
      maxRounds: config.maxRounds,
      roles: config.roles,
      agentIds: {},
      testCommands: config.testCommands,
      phaseTimeoutMinutes: config.phaseTimeoutMinutes,
      testTimeoutMinutes: config.testTimeoutMinutes,
      rounds: [],
      createdAt: now,
      updatedAt: now,
    });
    await this.log(
      run,
      "info",
      `Run created: instructor ${describeRole(run.roles.instructor)}, coder ${describeRole(run.roles.coder)}, auditor ${describeRole(run.roles.auditor)}, max ${run.maxRounds} rounds`,
    );
    this.launch(run.id);
    return run;
  }

  private assertProviders(config: TrioEffectiveConfig): void {
    const registered = new Set(this.agentManager.getRegisteredProviderIds());
    for (const name of ["instructor", "coder", "auditor"] as const) {
      const provider = config.roles[name].provider;
      if (!provider) {
        throw new TrioStartError(`The ${name} role has no provider`);
      }
      if (!registered.has(provider)) {
        throw new TrioStartError(
          `Unknown provider "${provider}" for the ${name} role. Available: ${[...registered].join(", ")}`,
        );
      }
    }
  }

  async listRuns(limit?: number): Promise<TrioRunSummary[]> {
    const runs = await this.store.list();
    return runs.slice(0, Math.min(limit ?? MAX_LIST_LIMIT, MAX_LIST_LIMIT)).map(toSummary);
  }

  async getRun(runId: string): Promise<TrioRunRecord> {
    const run = await this.store.get(runId);
    if (!run) {
      throw new TrioRunNotFoundError(runId);
    }
    return run;
  }

  async getLogs(runId: string, afterSeq?: number): Promise<TrioLogPage> {
    await this.getRun(runId);
    return this.store.readLogs(runId, afterSeq);
  }

  async getDiff(runId: string): Promise<TrioRunDiff> {
    const run = await this.getRun(runId);
    const refs = {
      ...(run.baseRef ? { baseRef: run.baseRef } : {}),
      ...(run.branch ? { branch: run.branch } : {}),
    };
    if (!run.worktreePath || !run.baseRef) {
      return { diff: "", truncated: false, ...refs };
    }
    if (!(await isDirectory(run.worktreePath))) {
      throw new TrioStateConflictError(`The run's worktree no longer exists: ${run.worktreePath}`);
    }
    const diff = await readWorktreeDiff(run.worktreePath, run.baseRef, TRIO_DIFF_MAX_BYTES);
    return { ...diff, ...refs };
  }

  async cancelRun(runId: string): Promise<TrioRunRecord> {
    const existing = await this.getRun(runId);
    const updated = await this.store.update(runId, (run) => {
      if (run.status === "canceled" || run.status === "passed") {
        return null;
      }
      const now = this.now().toISOString();
      return {
        ...run,
        status: "canceled",
        needsUserReason: undefined,
        updatedAt: now,
        finishedAt: now,
      };
    });
    this.active.get(runId)?.controller.abort(new TrioInterrupt("cancel", "The run was canceled"));
    if (!updated) {
      return (await this.store.get(runId)) ?? existing;
    }
    await this.log(updated, "warn", "Run canceled by user");
    return updated;
  }

  async resumeRun(input: ResumeTrioRunInput): Promise<TrioRunRecord> {
    const feedback = input.feedback?.trim();
    const extraRounds = input.extraRounds ?? 1;
    await this.getRun(input.runId);
    let conflict: string | null = null;
    let ignoredFeedback = false;
    const updated = await this.store.update(input.runId, (run) => {
      if (run.status !== "needs_user" && run.status !== "failed") {
        conflict = `Only runs that need attention or failed can be resumed; this run is ${run.status}`;
        return null;
      }
      const now = this.now().toISOString();
      const base: TrioRunRecord = {
        ...run,
        status: "running",
        needsUserReason: undefined,
        error: undefined,
        finishedAt: undefined,
        updatedAt: now,
      };
      // Before the plan exists there is no coder to send feedback to; repeat the step.
      // Without feedback, a run that stopped mid-step (an invalid audit, a timeout, an agent
      // error) repeats that step in the same round. Only the round limit or feedback start a new
      // coder round.
      const repeatStep =
        run.plan === undefined || (!feedback && run.needsUserReason !== "max_rounds");
      if (repeatStep) {
        ignoredFeedback = Boolean(feedback);
        return {
          ...base,
          rounds: replaceCurrentRound(run, { auditError: undefined, finishedAt: undefined }),
        };
      }
      const round = run.round + 1;
      const rounds = run.rounds.map((entry) =>
        entry.round === run.round && !entry.finishedAt ? { ...entry, finishedAt: now } : entry,
      );
      return {
        ...base,
        phase: "coding",
        round,
        maxRounds: Math.max(run.maxRounds, run.round + extraRounds),
        rounds: [
          ...rounds,
          { round, tests: [], startedAt: now, ...(feedback ? { userFeedback: feedback } : {}) },
        ],
      };
    });
    if (!updated) {
      throw new TrioStateConflictError(conflict ?? `Trio run cannot be resumed: ${input.runId}`);
    }
    let message = "Resumed by user";
    if (ignoredFeedback) {
      message = "Resumed by user; the feedback is dropped because the plan is not written yet";
    } else if (feedback) {
      message = `Resumed by user with feedback: ${feedback}`;
    }
    await this.log(updated, "info", `${message}; ${updated.phase} round ${updated.round}`);
    this.launch(updated.id);
    return updated;
  }

  private launch(runId: string): void {
    if (this.stopping) {
      return;
    }
    const previous = this.active.get(runId);
    const controller = new AbortController();
    // A loop that just stopped may still be settling; the next one starts after it.
    const done = (previous?.done ?? Promise.resolve())
      .then(() => this.drive(runId, controller.signal))
      .catch((error: unknown) => {
        this.logger.error({ err: error, runId }, "Trio run loop failed");
      })
      .finally(() => {
        if (this.active.get(runId)?.controller === controller) {
          this.active.delete(runId);
        }
      });
    this.active.set(runId, { controller, done });
  }

  private async drive(runId: string, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const run = await this.store.get(runId);
      if (!run || run.status !== "running") {
        return;
      }
      try {
        await this.step(run, signal);
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        await this.handleStepError(run, error);
        return;
      }
    }
  }

  private async step(run: TrioRunRecord, signal: AbortSignal): Promise<void> {
    switch (run.phase) {
      case "setup":
        return this.setup(run, signal);
      case "instructing":
        return this.instruct(run, signal);
      case "coding":
        return this.code(run, signal);
      case "testing":
        return this.test(run, signal);
      case "auditing":
        return this.audit(run, signal);
      case "done":
        await this.finish(run.id, { status: "passed" });
        return;
    }
  }

  private async handleStepError(run: TrioRunRecord, error: unknown): Promise<void> {
    const message = errorMessage(error);
    if (error instanceof TrioSetupError) {
      await this.finish(run.id, { status: "failed", error: message });
      await this.log(run, "error", `Setup failed: ${message}`);
      return;
    }
    let reason: TrioNeedsUserReason = "agent_error";
    if (error instanceof TrioInterrupt && error.kind === "timeout") {
      reason = "phase_timeout";
    } else if (error instanceof TrioPermissionRequestError) {
      reason = "permission_request";
    }
    await this.finish(run.id, { status: "needs_user", needsUserReason: reason, error: message });
    await this.log(run, "error", `Needs attention (${reason}): ${message}`);
  }

  private async setup(run: TrioRunRecord, signal: AbortSignal): Promise<void> {
    const branch = run.branch ?? `trio/run-${run.id}`;
    const baseRef = run.baseRef;
    if (!baseRef) {
      throw new TrioSetupError("The run has no base commit");
    }
    // Recording runs inside the deadline's operation, so a worktree that appears after a cancel
    // or timeout is still recorded and a resumed setup reuses it.
    await this.withPhaseDeadline(run, signal, async () => {
      const worktree = await this.prepareWorktree(run, branch, baseRef);
      const updated = await this.store.update(run.id, (current) => ({
        ...current,
        worktreePath: worktree.worktreePath,
        ...(worktree.workspaceId ? { workspaceId: worktree.workspaceId } : {}),
        repoRoot: worktree.repoRoot,
        branch: worktree.branch,
        phase: current.status === "running" ? "instructing" : current.phase,
        updatedAt: this.now().toISOString(),
      }));
      if (updated) {
        await this.log(
          updated,
          "info",
          `Worktree ready at ${worktree.worktreePath} on branch ${worktree.branch}`,
        );
      }
    });
  }

  /**
   * Creates the run's worktree, or reuses it when an interrupted setup already made it: setup
   * repeats after a daemon restart or a resume, and the branch name is fixed per run.
   */
  private async prepareWorktree(
    run: TrioRunRecord,
    branch: string,
    baseRef: string,
  ): Promise<TrioWorktree> {
    const repoRoot = run.repoRoot ?? run.cwd;
    const listed = await findWorktreeForBranch(repoRoot, branch);
    if (listed && (await isDirectory(listed))) {
      const existing = await canonicalWorktreePath(listed);
      await this.log(run, "info", `Reusing the existing worktree at ${existing}`);
      return {
        worktreePath: existing,
        ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
        repoRoot,
        branch,
      };
    }
    const worktreeSlug = branch.replace(/\//g, "-");
    const input: TrioWorktreeInput = (await localBranchExists(repoRoot, branch))
      ? { cwd: run.cwd, action: "checkout", refName: branch, worktreeSlug }
      : {
          cwd: run.cwd,
          action: "branch-off",
          branchName: branch,
          worktreeSlug,
          baseBranch: baseRef,
        };
    let created: CreatePaseoWorktreeWorkflowResult;
    try {
      // Like any Paseo worktree, this starts the project's worktree setup scripts in the
      // background; the instructor may start before they finish.
      created = await this.createWorktreeWorkspace(input);
    } catch (error) {
      throw new TrioSetupError(`Could not create the worktree: ${errorMessage(error)}`);
    }
    return {
      worktreePath: await canonicalWorktreePath(created.worktree.worktreePath),
      workspaceId: created.workspace.workspaceId,
      repoRoot: created.repoRoot,
      branch: created.worktree.branchName ?? branch,
    };
  }

  private async instruct(run: TrioRunRecord, signal: AbortSignal): Promise<void> {
    await this.log(run, "info", "Instructor is writing the plan");
    const plan = await this.withPhaseDeadline(run, signal, async (phaseSignal) => {
      const agent = await this.ensureRoleAgent(run, "instructor");
      return this.runTurn({
        agentId: agent.agentId,
        role: "instructor",
        prompt: buildInstructorPrompt(run),
        signal: phaseSignal,
      });
    });
    if (!plan.trim()) {
      throw new TrioAgentError("The instructor answered with an empty plan");
    }
    const now = this.now().toISOString();
    const updated = await this.updateRunning(run.id, (current) => ({
      plan,
      phase: "coding",
      rounds: currentRound(current)
        ? current.rounds
        : [...current.rounds, { round: current.round, tests: [], startedAt: now }],
    }));
    if (updated) {
      await this.log(updated, "info", "Plan ready; coder starts");
    }
  }

  private async code(run: TrioRunRecord, signal: AbortSignal): Promise<void> {
    await this.log(run, "info", `Coder is working on round ${run.round}`);
    const text = await this.withPhaseDeadline(run, signal, async (phaseSignal) => {
      const agent = await this.ensureRoleAgent(run, "coder");
      return this.runTurn({
        agentId: agent.agentId,
        role: "coder",
        prompt: buildCoderPrompt({ run, isNewAgent: agent.created }),
        signal: phaseSignal,
      });
    });
    const updated = await this.updateRunning(run.id, (current) => ({
      phase: "testing",
      rounds: replaceCurrentRound(current, {
        coderAgentTurnText: text.slice(0, MAX_CODER_TEXT_CHARS),
      }),
    }));
    if (updated) {
      await this.log(updated, "info", "Coder finished");
    }
  }

  private async test(run: TrioRunRecord, signal: AbortSignal): Promise<void> {
    const worktreePath = this.requireWorktree(run);
    const timeoutMs = (run.testTimeoutMinutes ?? 15) * 60_000;
    const results: TrioTestResult[] = [];
    for (const command of run.testCommands) {
      await this.log(run, "info", `Running test command: ${command}`);
      const result = await runTrioTestCommand({ command, cwd: worktreePath, timeoutMs, signal });
      results.push(result);
      const passed = result.exitCode === 0;
      await this.log(run, passed ? "info" : "warn", describeTestResult(result));
    }
    await this.updateRunning(run.id, (current) => ({
      phase: "auditing",
      rounds: replaceCurrentRound(current, { tests: results }),
    }));
  }

  private async audit(run: TrioRunRecord, signal: AbortSignal): Promise<void> {
    const worktreePath = this.requireWorktree(run);
    if (!run.baseRef) {
      throw new TrioAgentError("The run has no base commit to diff against");
    }
    const round = currentRound(run);
    const tests = round?.tests ?? [];
    const diff = await readWorktreeDiff(worktreePath, run.baseRef, TRIO_AUDIT_DIFF_MAX_BYTES);
    await this.log(run, "info", `Auditor is reviewing round ${run.round}`);
    const outcome = await this.withPhaseDeadline(run, signal, async (phaseSignal) => {
      const agent = await this.ensureRoleAgent(run, "auditor");
      return requestTrioAudit({
        tests,
        caller: (prompt) =>
          this.runTurn({ agentId: agent.agentId, role: "auditor", prompt, signal: phaseSignal }),
        prompt: buildAuditorPrompt({
          run,
          diff: diff.diff,
          diffTruncated: diff.truncated,
          tests,
          coderSummary: round?.coderAgentTurnText,
        }),
      });
    });
    const now = this.now().toISOString();

    if (outcome.kind === "invalid") {
      const updated = await this.updateRunning(run.id, (current) => ({
        status: "needs_user",
        needsUserReason: "invalid_audit",
        error: "The auditor did not answer with valid audit JSON",
        finishedAt: now,
        rounds: replaceCurrentRound(current, { auditError: outcome.error, finishedAt: now }),
      }));
      if (updated) {
        await this.log(updated, "error", outcome.error);
      }
      return;
    }

    const { audit } = outcome;
    if (outcome.downgraded) {
      const cause = tests.some(isFailedTest)
        ? "while a test command failed"
        : "with a blocker defect";
      await this.log(run, "warn", `Auditor answered PASS ${cause}; counted as FAIL`);
    }
    const defectCount = `${audit.defects.length} defect${audit.defects.length === 1 ? "" : "s"}`;
    if (audit.verdict === "PASS") {
      const updated = await this.updateRunning(run.id, (current) => ({
        status: "passed",
        phase: "done",
        finishedAt: now,
        rounds: replaceCurrentRound(current, { audit, finishedAt: now }),
      }));
      if (updated) {
        await this.log(
          updated,
          "info",
          `Round ${run.round}: PASS (${defectCount}). ${audit.summary}`,
        );
      }
      return;
    }
    if (run.round < run.maxRounds) {
      const next = run.round + 1;
      const updated = await this.updateRunning(run.id, (current) => ({
        phase: "coding",
        round: next,
        rounds: [
          ...replaceCurrentRound(current, { audit, finishedAt: now }),
          { round: next, tests: [], startedAt: now },
        ],
      }));
      if (updated) {
        await this.log(
          updated,
          "warn",
          `Round ${run.round}: FAIL (${defectCount}); back to the coder for round ${next}`,
        );
      }
      return;
    }
    const updated = await this.updateRunning(run.id, (current) => ({
      status: "needs_user",
      needsUserReason: "max_rounds",
      error: `The auditor still reports defects after ${run.maxRounds} rounds`,
      finishedAt: now,
      rounds: replaceCurrentRound(current, { audit, finishedAt: now }),
    }));
    if (updated) {
      await this.log(
        updated,
        "warn",
        `Round ${run.round}: FAIL (${defectCount}); round limit ${run.maxRounds} reached`,
      );
    }
  }

  private requireWorktree(run: TrioRunRecord): string {
    if (!run.worktreePath) {
      throw new TrioAgentError("The run has no worktree");
    }
    return run.worktreePath;
  }

  private async ensureRoleAgent(run: TrioRunRecord, role: TrioRole): Promise<RoleAgent> {
    const existing = run.agentIds[role];
    if (existing) {
      await ensureAgentLoaded(existing, {
        agentManager: this.agentManager,
        agentStorage: this.agentStorage,
        logger: this.logger,
      });
      return { agentId: existing, created: false };
    }
    const worktreePath = this.requireWorktree(run);
    const config = run.roles[role];
    const created = await this.createAgent({
      kind: "mcp",
      provider: config.provider,
      ...(config.model ? { config: { model: config.model } } : {}),
      cwd: worktreePath,
      ...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
      title: `Trio ${role}: ${run.task}`.slice(0, 60),
      labels: {
        [TRIO_RUN_LABEL]: run.id,
        [TRIO_ROLE_LABEL]: role,
        [TRIO_ROUND_LABEL]: String(run.round),
      },
      ...(config.modeId ? { mode: config.modeId } : {}),
      unattended: true,
      promptFailure: "return-error",
      subscribe: false,
    });
    const agentId = created.snapshot.id;
    // The agent exists from here on; record it even when the run was canceled meanwhile.
    await this.store.update(run.id, (current) => ({
      ...current,
      agentIds: { ...current.agentIds, [role]: agentId },
      updatedAt: this.now().toISOString(),
    }));
    await this.log(run, "info", `Created ${role} agent ${agentId} (${describeRole(config)})`);
    return { agentId, created: true };
  }

  /**
   * Runs one turn and returns its final text. A permission request ends the turn: an unattended
   * run has nobody to answer it. Aborting `signal` cancels the turn and rejects with its reason.
   */
  private runTurn(params: {
    agentId: string;
    role: TrioRole;
    prompt: string;
    signal: AbortSignal;
  }): Promise<string> {
    const { agentId, role, signal } = params;
    if (signal.aborted) {
      return Promise.reject(signal.reason);
    }
    return new Promise<string>((resolvePromise, reject) => {
      let settled = false;
      const cancelTurn = () => {
        void this.agentManager.cancelAgentRun(agentId).catch((error: unknown) => {
          this.logger.warn({ err: error, agentId }, "Failed to cancel trio agent turn");
        });
      };
      const settle = (complete: () => void) => {
        if (settled) return;
        settled = true;
        unsubscribe();
        signal.removeEventListener("abort", onAbort);
        complete();
      };
      const onAbort = () =>
        settle(() => {
          const reason: unknown = signal.reason;
          if (!(reason instanceof TrioInterrupt && reason.kind === "shutdown")) {
            cancelTurn();
          }
          reject(reason);
        });
      const onPermission = () =>
        settle(() => {
          cancelTurn();
          reject(new TrioPermissionRequestError(role));
        });
      const unsubscribe = this.agentManager.subscribe(
        (event) => {
          if (event.type === "agent_stream" && event.event.type === "permission_requested") {
            onPermission();
          } else if (event.type === "agent_state" && event.agent.pendingPermissions.size > 0) {
            onPermission();
          }
        },
        { agentId, replayState: false },
      );
      signal.addEventListener("abort", onAbort, { once: true });
      this.agentManager.runAgent(agentId, params.prompt).then(
        (result) =>
          settle(() => {
            if (result.canceled) {
              reject(new TrioAgentError(`The ${role} agent's turn was canceled`));
              return;
            }
            resolvePromise(result.finalText);
          }),
        (error: unknown) =>
          settle(() =>
            reject(new TrioAgentError(`The ${role} agent failed: ${errorMessage(error)}`)),
          ),
      );
    });
  }

  private async withPhaseDeadline<T>(
    run: TrioRunRecord,
    signal: AbortSignal,
    operation: (phaseSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const minutes = run.phaseTimeoutMinutes ?? 45;
    const controller = new AbortController();
    const forward = () => controller.abort(signal.reason);
    if (signal.aborted) {
      forward();
    } else {
      signal.addEventListener("abort", forward, { once: true });
    }
    const timer = setTimeout(() => {
      controller.abort(
        new TrioInterrupt("timeout", `The ${run.phase} phase exceeded ${minutes} minutes`),
      );
    }, minutes * 60_000);
    timer.unref?.();
    try {
      // The deadline also bounds steps that do not watch the signal, such as opening an agent.
      return await Promise.race([
        operation(controller.signal),
        new Promise<never>((_, reject) => {
          if (controller.signal.aborted) {
            reject(controller.signal.reason);
            return;
          }
          controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
            once: true,
          });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", forward);
    }
  }

  /** Applies a patch only while the run is still running, so a concurrent cancel wins. */
  private updateRunning(
    runId: string,
    patch: (run: TrioRunRecord) => TrioRunPatch,
  ): Promise<TrioRunRecord | null> {
    return this.store.update(runId, (run) => {
      if (run.status !== "running") {
        return null;
      }
      return { ...run, ...patch(run), updatedAt: this.now().toISOString() };
    });
  }

  private finish(
    runId: string,
    outcome:
      | { status: "passed" }
      | { status: "failed"; error: string }
      | { status: "needs_user"; needsUserReason: TrioNeedsUserReason; error: string },
  ): Promise<TrioRunRecord | null> {
    return this.updateRunning(runId, () => ({
      ...outcome,
      ...(outcome.status === "passed" ? { phase: "done" as const } : {}),
      finishedAt: this.now().toISOString(),
    }));
  }

  private async log(
    run: Pick<TrioRunRecord, "id" | "phase" | "round">,
    level: TrioLogEntry["level"],
    message: string,
  ): Promise<void> {
    this.logger[level]({ runId: run.id, phase: run.phase, round: run.round }, message);
    try {
      await this.store.appendLog(run.id, {
        at: this.now().toISOString(),
        level,
        phase: run.phase,
        round: run.round,
        message,
      });
    } catch (error) {
      this.logger.warn({ err: error, runId: run.id }, "Failed to append trio run log");
    }
  }
}
