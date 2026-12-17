import { resolve } from "node:path";
import type { TrioRoleConfig, TrioRoleOverrides } from "@getpaseo/protocol/trio/rpc-schemas";
import type { CommandError } from "../../output/index.js";

/**
 * `provider` or `provider/model`. The split is on the FIRST slash only, because model ids
 * carry slashes themselves: `opencode/openrouter/deepseek/x` is provider `opencode`, model
 * `openrouter/deepseek/x`.
 */
export function parseTrioRoleSpec(value: string, flag: string): TrioRoleConfig {
  const trimmed = value.trim();
  const slash = trimmed.indexOf("/");
  const provider = (slash === -1 ? trimmed : trimmed.slice(0, slash)).trim();
  const model = slash === -1 ? undefined : trimmed.slice(slash + 1).trim();
  if (!provider || (slash !== -1 && !model)) {
    throw {
      code: "INVALID_ROLE",
      message: `Invalid ${flag} value: "${value}"`,
      details: `Use ${flag} <provider> or ${flag} <provider>/<model>, for example ${flag} claude/claude-opus-5-5`,
    } satisfies CommandError;
  }
  return { provider, ...(model ? { model } : {}) };
}

export interface TrioRoleFlags {
  instructor?: string;
  coder?: string;
  auditor?: string;
}

export function parseTrioRoleOverrides(flags: TrioRoleFlags): TrioRoleOverrides | undefined {
  const roles: TrioRoleOverrides = {};
  if (flags.instructor !== undefined) {
    roles.instructor = parseTrioRoleSpec(flags.instructor, "--instructor");
  }
  if (flags.coder !== undefined) roles.coder = parseTrioRoleSpec(flags.coder, "--coder");
  if (flags.auditor !== undefined) roles.auditor = parseTrioRoleSpec(flags.auditor, "--auditor");
  return Object.keys(roles).length > 0 ? roles : undefined;
}

export function parsePositiveInteger(value: string, flag: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(parsed) || parsed < 1) {
    throw {
      code: "INVALID_NUMBER",
      message: `${flag} must be a positive whole number`,
      details: `Got "${value}"`,
    } satisfies CommandError;
  }
  return parsed;
}

export function resolveTrioCwd(cwd: string | undefined): string {
  return resolve(cwd?.trim() || process.cwd());
}
