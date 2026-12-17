import type {
  TrioDefect,
  TrioRole,
  TrioRunRecord,
  TrioTestResult,
} from "@getpaseo/protocol/trio/rpc-schemas";

export const TRIO_AUDIT_DIFF_MAX_BYTES = 200 * 1024;

/**
 * Every role prompt starts with machine-readable header lines, then the task. Fake agents used in
 * tests and demos read the role and round from these lines.
 */
function header(params: { role: TrioRole; round: number; runId: string; task: string }): string {
  return [
    `TRIO_ROLE: ${params.role}`,
    `TRIO_ROUND: ${params.round}`,
    `TRIO_RUN: ${params.runId}`,
    "",
    "# Task",
    params.task,
  ].join("\n");
}

export function buildInstructorPrompt(run: TrioRunRecord): string {
  return [
    header({ role: "instructor", round: run.round, runId: run.id, task: run.task }),
    "",
    "# Your role: Instructor",
    "You are the instructor of a three-role team: you plan, a coder implements, an auditor reviews.",
    "Do NOT edit, create or delete any files and do not run commands that change the repository.",
    "Read the repository as much as you need, then answer with a markdown document containing:",
    "1. `## Plan` — the approach in short, ordered steps.",
    "2. `## Coder brief` — precise instructions for the coder, including the files to touch.",
    "3. `## Acceptance criteria` — a checklist the auditor can verify against the diff and tests.",
    run.testCommands.length > 0
      ? `These test commands run after the coder finishes: ${run.testCommands.map((command) => `\`${command}\``).join(", ")}.`
      : "No test commands are configured; name the checks the auditor should do by reading the diff.",
  ].join("\n");
}

function formatDefects(defects: readonly TrioDefect[]): string {
  if (defects.length === 0) {
    return "(none listed)";
  }
  return defects
    .map(
      (defect, index) =>
        `${index + 1}. [${defect.severity}] ${defect.description}${defect.file ? ` (${defect.file})` : ""}`,
    )
    .join("\n");
}

export function buildCoderPrompt(params: { run: TrioRunRecord; isNewAgent: boolean }): string {
  const { run } = params;
  const current = run.rounds.find((round) => round.round === run.round);
  // Only the audit that ended the previous round is still open; older defects were handled.
  const previous = run.rounds.find((round) => round.round === run.round - 1 && round.audit);
  const lines = [header({ role: "coder", round: run.round, runId: run.id, task: run.task }), ""];
  if (params.isNewAgent || run.round === 1) {
    lines.push(
      "# Your role: Coder",
      "Implement the task in this working directory, following the instructor's plan below.",
      "Work only inside this directory. Do not merge, push or switch branches.",
      "When you are done, answer with a short summary of what you changed.",
      "",
      "# Instructor plan",
      run.plan ?? "(no plan)",
    );
  } else if (previous?.audit) {
    lines.push(
      `# Round ${run.round}: fix the audit findings`,
      "The auditor rejected your previous change. Fix every defect below in this working directory,",
      "then answer with a short summary of what you changed.",
    );
  } else {
    lines.push(
      `# Round ${run.round}: apply the user's feedback`,
      "The user reviewed your previous change. Apply the feedback below in this working directory,",
      "then answer with a short summary of what you changed.",
    );
  }
  if (previous?.audit) {
    lines.push(
      "",
      `# Audit of round ${previous.round}: ${previous.audit.verdict}`,
      previous.audit.summary,
      "",
      "## Defects",
      formatDefects(previous.audit.defects),
    );
  }
  if (current?.userFeedback) {
    lines.push("", "# Feedback from the user", current.userFeedback);
  }
  return lines.join("\n");
}

function formatTestResults(tests: readonly TrioTestResult[]): string {
  if (tests.length === 0) {
    return "No test commands are configured.";
  }
  return tests
    .map((test) => {
      let outcome: string;
      if (test.timedOut) {
        outcome = "TIMED OUT";
      } else if (test.exitCode === 0) {
        outcome = "exit code 0 (passed)";
      } else {
        outcome = `exit code ${String(test.exitCode)} (FAILED)`;
      }
      return [`## \`${test.command}\` — ${outcome}`, "```", test.outputTail, "```"].join("\n");
    })
    .join("\n\n");
}

export function buildAuditorPrompt(params: {
  run: TrioRunRecord;
  diff: string;
  diffTruncated: boolean;
  tests: readonly TrioTestResult[];
  coderSummary: string | undefined;
}): string {
  const { run } = params;
  return [
    header({ role: "auditor", round: run.round, runId: run.id, task: run.task }),
    "",
    "# Your role: Auditor",
    "Review the coder's change against the task, the plan and its acceptance criteria.",
    "Do NOT edit any files. Judge only; the coder fixes what you report.",
    "Answer PASS only when every acceptance criterion is met and the tests pass.",
    "A failed or timed-out test command blocks PASS: Paseo counts such a round as FAIL.",
    "Report every problem as a defect with severity blocker, major or minor.",
    "",
    "# Instructor plan and acceptance criteria",
    run.plan ?? "(no plan)",
    "",
    `# Coder summary (round ${run.round})`,
    params.coderSummary?.trim() || "(no summary)",
    "",
    "# Test results",
    formatTestResults(params.tests),
    "",
    `# Diff against the base commit${params.diffTruncated ? " (truncated)" : ""}`,
    "```diff",
    params.diff.length > 0 ? params.diff : "(no changes)",
    "```",
    "",
    "# Answer format",
    'Answer with JSON only: {"verdict": "PASS" | "FAIL", "summary": string, "defects": [{"severity": "blocker" | "major" | "minor", "description": string, "file"?: string}]}.',
  ].join("\n");
}
