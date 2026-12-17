import {
  TrioAuditSchema,
  type TrioAudit,
  type TrioDefect,
  type TrioTestResult,
} from "@getpaseo/protocol/trio/rpc-schemas";
import {
  getStructuredAgentResponse,
  StructuredAgentResponseError,
  type AgentCaller,
} from "../agent/agent-response-loop.js";

export const TRIO_AUDIT_MAX_RETRIES = 2;
const MAX_INVALID_RESPONSE_CHARS = 2_000;

export type TrioAuditOutcome =
  | { kind: "audit"; audit: TrioAudit; downgraded: boolean }
  | { kind: "invalid"; error: string };

export function isFailedTest(test: TrioTestResult): boolean {
  return test.timedOut || test.exitCode !== 0;
}

function failedTestDefect(test: TrioTestResult): TrioDefect {
  const outcome = test.timedOut ? "timeout" : `exit ${String(test.exitCode)}`;
  return { severity: "blocker", description: `Test command failed: ${test.command} (${outcome})` };
}

/**
 * A PASS is not a pass while it lists a blocker or while a configured test command of the round
 * failed. A failed test becomes a blocker defect of its own, so the coder is told to fix it.
 */
export function normalizeAudit(
  audit: TrioAudit,
  tests: readonly TrioTestResult[] = [],
): { audit: TrioAudit; downgraded: boolean } {
  if (audit.verdict !== "PASS") {
    return { audit, downgraded: false };
  }
  const failedTests = tests.filter(isFailedTest);
  const hasBlocker = audit.defects.some((defect) => defect.severity === "blocker");
  if (!hasBlocker && failedTests.length === 0) {
    return { audit, downgraded: false };
  }
  return {
    audit: {
      ...audit,
      verdict: "FAIL",
      defects: [...audit.defects, ...failedTests.map(failedTestDefect)],
    },
    downgraded: true,
  };
}

/**
 * Asks the auditor for its verdict as JSON, repairing invalid answers up to the retry limit. An
 * answer that never validates is reported as invalid; it never counts as PASS. Errors other than
 * invalid answers (timeouts, cancellation, agent failures) propagate to the caller.
 */
export async function requestTrioAudit(params: {
  caller: AgentCaller;
  prompt: string;
  /** The round's test results; a failed one blocks PASS. */
  tests?: readonly TrioTestResult[];
}): Promise<TrioAuditOutcome> {
  try {
    const audit = await getStructuredAgentResponse({
      caller: params.caller,
      prompt: params.prompt,
      schema: TrioAuditSchema,
      schemaName: "TrioAudit",
      maxRetries: TRIO_AUDIT_MAX_RETRIES,
    });
    return { kind: "audit", ...normalizeAudit(audit, params.tests) };
  } catch (error) {
    if (!(error instanceof StructuredAgentResponseError)) {
      throw error;
    }
    const lastResponse = error.lastResponse.slice(0, MAX_INVALID_RESPONSE_CHARS);
    return {
      kind: "invalid",
      error: [
        `Auditor answer was not valid audit JSON after ${TRIO_AUDIT_MAX_RETRIES + 1} attempts.`,
        ...error.validationErrors.map((message) => `- ${message}`),
        `Last answer: ${lastResponse}`,
      ].join("\n"),
    };
  }
}
