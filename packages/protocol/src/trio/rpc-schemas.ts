import { z } from "zod";

// Trio runs: an instructor plans, a coder implements in its own worktree, test commands run, and an
// auditor answers PASS or FAIL. The daemon drives the loop; clients start, poll and steer runs.

export const TrioRoleSchema = z.enum(["instructor", "coder", "auditor"]);
export type TrioRole = z.infer<typeof TrioRoleSchema>;

export const TrioRoleConfigSchema = z.object({
  provider: z.string(),
  model: z.string().optional(),
  modeId: z.string().optional(),
});
export type TrioRoleConfig = z.infer<typeof TrioRoleConfigSchema>;

export const TrioRolesSchema = z.object({
  instructor: TrioRoleConfigSchema,
  coder: TrioRoleConfigSchema,
  auditor: TrioRoleConfigSchema,
});
export type TrioRoles = z.infer<typeof TrioRolesSchema>;

export const TrioRoleOverridesSchema = z.object({
  instructor: TrioRoleConfigSchema.optional(),
  coder: TrioRoleConfigSchema.optional(),
  auditor: TrioRoleConfigSchema.optional(),
});
export type TrioRoleOverrides = z.infer<typeof TrioRoleOverridesSchema>;

export const TrioRunStatusSchema = z.enum([
  "running",
  "passed",
  "needs_user",
  "failed",
  "canceled",
]);
export type TrioRunStatus = z.infer<typeof TrioRunStatusSchema>;

export const TrioPhaseSchema = z.enum([
  "setup",
  "instructing",
  "coding",
  "testing",
  "auditing",
  "done",
]);
export type TrioPhase = z.infer<typeof TrioPhaseSchema>;

export const TrioNeedsUserReasonSchema = z.enum([
  "max_rounds",
  "invalid_audit",
  "phase_timeout",
  "permission_request",
  "agent_error",
  "interrupted",
]);
export type TrioNeedsUserReason = z.infer<typeof TrioNeedsUserReasonSchema>;

export const TrioDefectSchema = z.object({
  severity: z.enum(["blocker", "major", "minor"]),
  description: z.string(),
  file: z.string().optional(),
});
export type TrioDefect = z.infer<typeof TrioDefectSchema>;

export const TrioAuditSchema = z.object({
  verdict: z.enum(["PASS", "FAIL"]),
  summary: z.string(),
  defects: z.array(TrioDefectSchema),
});
export type TrioAudit = z.infer<typeof TrioAuditSchema>;

export const TrioTestResultSchema = z.object({
  command: z.string(),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  outputTail: z.string(),
  durationMs: z.number(),
});
export type TrioTestResult = z.infer<typeof TrioTestResultSchema>;

export const TrioRoundSchema = z.object({
  round: z.number().int().positive(),
  coderAgentTurnText: z.string().optional(),
  tests: z.array(TrioTestResultSchema),
  audit: TrioAuditSchema.optional(),
  auditError: z.string().optional(),
  userFeedback: z.string().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
});
export type TrioRound = z.infer<typeof TrioRoundSchema>;

export const TrioAgentIdsSchema = z.object({
  instructor: z.string().optional(),
  coder: z.string().optional(),
  auditor: z.string().optional(),
});
export type TrioAgentIds = z.infer<typeof TrioAgentIdsSchema>;

export const TrioRunRecordSchema = z.object({
  id: z.string(),
  task: z.string(),
  cwd: z.string(),
  repoRoot: z.string().optional(),
  worktreePath: z.string().optional(),
  branch: z.string().optional(),
  /** The commit the worktree branched from, as a full sha. */
  baseRef: z.string().optional(),
  workspaceId: z.string().optional(),
  status: TrioRunStatusSchema,
  phase: TrioPhaseSchema,
  round: z.number().int().positive(),
  maxRounds: z.number().int().positive(),
  roles: TrioRolesSchema,
  agentIds: TrioAgentIdsSchema,
  testCommands: z.array(z.string()),
  phaseTimeoutMinutes: z.number().positive().optional(),
  testTimeoutMinutes: z.number().positive().optional(),
  plan: z.string().optional(),
  rounds: z.array(TrioRoundSchema),
  needsUserReason: TrioNeedsUserReasonSchema.optional(),
  error: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().optional(),
});
export type TrioRunRecord = z.infer<typeof TrioRunRecordSchema>;

export const TrioRunSummarySchema = z.object({
  id: z.string(),
  task: z.string(),
  cwd: z.string(),
  status: TrioRunStatusSchema,
  phase: TrioPhaseSchema,
  round: z.number().int().positive(),
  maxRounds: z.number().int().positive(),
  roles: TrioRolesSchema,
  branch: z.string().optional(),
  worktreePath: z.string().optional(),
  workspaceId: z.string().optional(),
  needsUserReason: TrioNeedsUserReasonSchema.optional(),
  error: z.string().optional(),
  lastVerdict: z.enum(["PASS", "FAIL"]).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TrioRunSummary = z.infer<typeof TrioRunSummarySchema>;

export const TrioLogEntrySchema = z.object({
  seq: z.number().int().positive(),
  at: z.string(),
  level: z.enum(["info", "warn", "error"]),
  phase: TrioPhaseSchema,
  round: z.number().int().positive(),
  message: z.string(),
});
export type TrioLogEntry = z.infer<typeof TrioLogEntrySchema>;

export const TrioEffectiveConfigSchema = z.object({
  roles: TrioRolesSchema,
  maxRounds: z.number().int().positive(),
  testCommands: z.array(z.string()),
  phaseTimeoutMinutes: z.number().positive(),
  testTimeoutMinutes: z.number().positive(),
});
export type TrioEffectiveConfig = z.infer<typeof TrioEffectiveConfigSchema>;

export const TrioRunStartRequestSchema = z.object({
  type: z.literal("trio.run.start.request"),
  requestId: z.string(),
  cwd: z.string(),
  task: z.string(),
  roles: TrioRoleOverridesSchema.optional(),
  maxRounds: z.number().int().positive().optional(),
  testCommands: z.array(z.string()).optional(),
  baseRef: z.string().optional(),
});

export const TrioRunListRequestSchema = z.object({
  type: z.literal("trio.run.list.request"),
  requestId: z.string(),
  limit: z.number().int().positive().optional(),
});

export const TrioRunGetRequestSchema = z.object({
  type: z.literal("trio.run.get.request"),
  requestId: z.string(),
  runId: z.string(),
});

export const TrioRunLogsRequestSchema = z.object({
  type: z.literal("trio.run.logs.request"),
  requestId: z.string(),
  runId: z.string(),
  /** Return only entries whose seq is greater than this. */
  afterSeq: z.number().int().nonnegative().optional(),
});

export const TrioRunDiffRequestSchema = z.object({
  type: z.literal("trio.run.diff.request"),
  requestId: z.string(),
  runId: z.string(),
});

export const TrioRunCancelRequestSchema = z.object({
  type: z.literal("trio.run.cancel.request"),
  requestId: z.string(),
  runId: z.string(),
});

export const TrioRunResumeRequestSchema = z.object({
  type: z.literal("trio.run.resume.request"),
  requestId: z.string(),
  runId: z.string(),
  feedback: z.string().optional(),
  extraRounds: z.number().int().positive().optional(),
});

export const TrioConfigGetRequestSchema = z.object({
  type: z.literal("trio.config.get.request"),
  requestId: z.string(),
  cwd: z.string().optional(),
});

export const TrioDoctorRequestSchema = z.object({
  type: z.literal("trio.doctor.request"),
  requestId: z.string(),
  cwd: z.string().optional(),
});

export const TrioDoctorCheckSchema = z.object({
  /** Stable machine id such as `provider.coder.auth`. */
  id: z.string(),
  label: z.string(),
  status: z.enum(["ok", "warn", "fail"]),
  detail: z.string(),
  /** A concrete next step. Present on `warn` and `fail`. */
  fix: z.string().optional(),
});
export type TrioDoctorCheck = z.infer<typeof TrioDoctorCheckSchema>;

export const TrioDoctorResponseSchema = z.object({
  type: z.literal("trio.doctor.response"),
  payload: z.object({
    requestId: z.string(),
    checks: z.array(TrioDoctorCheckSchema),
    /** False when any check failed. Warnings do not fail the run. */
    ok: z.boolean(),
  }),
});

export const TrioRunStartResponseSchema = z.object({
  type: z.literal("trio.run.start.response"),
  payload: z.object({
    requestId: z.string(),
    run: TrioRunRecordSchema,
  }),
});

export const TrioRunListResponseSchema = z.object({
  type: z.literal("trio.run.list.response"),
  payload: z.object({
    requestId: z.string(),
    runs: z.array(TrioRunSummarySchema),
  }),
});

export const TrioRunGetResponseSchema = z.object({
  type: z.literal("trio.run.get.response"),
  payload: z.object({
    requestId: z.string(),
    run: TrioRunRecordSchema,
  }),
});

export const TrioRunLogsResponseSchema = z.object({
  type: z.literal("trio.run.logs.response"),
  payload: z.object({
    requestId: z.string(),
    entries: z.array(TrioLogEntrySchema),
    /** The highest seq returned so far; pass it back as `afterSeq` to read only newer entries. */
    nextSeq: z.number().int().nonnegative(),
  }),
});

export const TrioRunDiffResponseSchema = z.object({
  type: z.literal("trio.run.diff.response"),
  payload: z.object({
    requestId: z.string(),
    diff: z.string(),
    truncated: z.boolean(),
    baseRef: z.string().optional(),
    branch: z.string().optional(),
  }),
});

export const TrioRunCancelResponseSchema = z.object({
  type: z.literal("trio.run.cancel.response"),
  payload: z.object({
    requestId: z.string(),
    run: TrioRunRecordSchema,
  }),
});

export const TrioRunResumeResponseSchema = z.object({
  type: z.literal("trio.run.resume.response"),
  payload: z.object({
    requestId: z.string(),
    run: TrioRunRecordSchema,
  }),
});

export const TrioConfigGetResponseSchema = z.object({
  type: z.literal("trio.config.get.response"),
  payload: z.object({
    requestId: z.string(),
    config: TrioEffectiveConfigSchema,
    sources: z.object({
      global: z.boolean(),
      project: z.boolean(),
    }),
    globalError: z.string().optional(),
    projectError: z.string().optional(),
  }),
});
