/** Labels on every agent a trio run creates. */
export const TRIO_RUN_LABEL = "paseo.trio-run";
export const TRIO_ROLE_LABEL = "paseo.trio-role";
export const TRIO_ROUND_LABEL = "paseo.trio-round";

/**
 * Trio agents are prompted only by the trio service, which resumes its own runs after a restart.
 * The daemon's restart recovery must skip them: a "Resume working." prompt would race the run's
 * own retry of the interrupted turn.
 */
export function isTrioAgentRecord(record: { labels?: Record<string, string> }): boolean {
  return record.labels?.[TRIO_RUN_LABEL] !== undefined;
}
