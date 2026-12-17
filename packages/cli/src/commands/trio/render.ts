import type { TrioRunRecord } from "@getpaseo/protocol/trio/rpc-schemas";
import type { OutputSchema } from "../../output/index.js";
import { cliName, excerpt, formatAge, formatRoleSpec } from "./shared.js";

const PLAN_EXCERPT_CHARS = 1200;

function nextStep(run: TrioRunRecord): string[] {
  if (run.status === "needs_user") {
    const reason = run.needsUserReason ?? "unknown";
    const lines = [`Needs you (${reason})${run.error ? `: ${run.error}` : ""}`];
    lines.push(
      `  Continue with: ${cliName()} trio resume ${run.id} --feedback "<what to change>"${
        reason === "max_rounds" ? " --extra-rounds 2" : ""
      }`,
    );
    return lines;
  }
  if (run.status === "failed" && run.error) return [`Error: ${run.error}`];
  return [];
}

export function renderRunDetails(run: TrioRunRecord): string {
  const lines = [
    `Run      ${run.id}`,
    `Status   ${run.status} (phase ${run.phase}, round ${run.round}/${run.maxRounds})`,
    `Task     ${excerpt(run.task, 100)}`,
    `Roles    instructor ${formatRoleSpec(run.roles.instructor)}, coder ${formatRoleSpec(run.roles.coder)}, auditor ${formatRoleSpec(run.roles.auditor)}`,
    `Branch   ${run.branch ?? "-"}`,
    `Worktree ${run.worktreePath ?? "-"}`,
    `Age      ${formatAge(run.createdAt)}`,
  ];
  if (run.testCommands.length > 0) lines.push(`Tests    ${run.testCommands.join(" ; ")}`);
  lines.push(...nextStep(run));
  return lines.join("\n");
}

export function renderRunFull(run: TrioRunRecord): string {
  const lines = [renderRunDetails(run)];
  if (run.plan) {
    const plan = run.plan.trim();
    lines.push("", "Plan:");
    const shown = plan.length > PLAN_EXCERPT_CHARS ? `${plan.slice(0, PLAN_EXCERPT_CHARS)}…` : plan;
    lines.push(...shown.split("\n").map((line) => `  ${line}`));
  }
  for (const round of run.rounds) {
    lines.push("", `Round ${round.round}:`);
    for (const test of round.tests) {
      const mark = test.exitCode === 0 && !test.timedOut ? "✓" : "✗";
      const result = test.timedOut ? "timed out" : `exit ${String(test.exitCode)}`;
      lines.push(`  ${mark} test: ${test.command} (${result})`);
    }
    if (round.audit) {
      lines.push(`  Audit: ${round.audit.verdict} - ${excerpt(round.audit.summary, 160)}`);
      for (const defect of round.audit.defects) {
        const file = defect.file ? ` (${defect.file})` : "";
        lines.push(`    - [${defect.severity}] ${excerpt(defect.description, 200)}${file}`);
      }
    } else if (round.auditError) {
      lines.push(`  Audit invalid: ${excerpt(round.auditError, 200)}`);
    }
    if (round.userFeedback) lines.push(`  Your feedback: ${excerpt(round.userFeedback, 200)}`);
  }
  return lines.join("\n");
}

export const trioRunSchema: OutputSchema<TrioRunRecord> = {
  idField: "id",
  columns: [
    { header: "ID", field: "id" },
    { header: "STATUS", field: "status" },
  ],
  renderHuman: (result) => (result.type === "single" ? renderRunDetails(result.data) : ""),
};

export const trioRunDetailSchema: OutputSchema<TrioRunRecord> = {
  ...trioRunSchema,
  renderHuman: (result) => (result.type === "single" ? renderRunFull(result.data) : ""),
};
