import { TrioAuditSchema, type TrioAudit } from "@getpaseo/protocol/trio/rpc-schemas";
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

/** A PASS that still lists a blocker is not a pass. */
export function normalizeAudit(audit: TrioAudit): { audit: TrioAudit; downgraded: boolean } {
  const hasBlocker = audit.defects.some((defect) => defect.severity === "blocker");
  if (audit.verdict === "PASS" && hasBlocker) {
    return { audit: { ...audit, verdict: "FAIL" }, downgraded: true };
  }
  return { audit, downgraded: false };
}

/**
 * Asks the auditor for its verdict as JSON, repairing invalid answers up to the retry limit. An
 * answer that never validates is reported as invalid; it never counts as PASS. Errors other than
 * invalid answers (timeouts, cancellation, agent failures) propagate to the caller.
 */
export async function requestTrioAudit(params: {
  caller: AgentCaller;
  prompt: string;
}): Promise<TrioAuditOutcome> {
  try {
    const audit = await getStructuredAgentResponse({
      caller: params.caller,
      prompt: params.prompt,
      schema: TrioAuditSchema,
      schemaName: "TrioAudit",
      maxRetries: TRIO_AUDIT_MAX_RETRIES,
    });
    return { kind: "audit", ...normalizeAudit(audit) };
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
