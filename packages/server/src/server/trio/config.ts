import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  TrioRoleConfigSchema,
  type TrioEffectiveConfig,
  type TrioRoleOverrides,
  type TrioRoles,
} from "@getpaseo/protocol/trio/rpc-schemas";
import { resolvePaseoConfigPath } from "../../utils/paseo-config-file.js";

/*
 * Roles run unattended: every role agent is created with `unattended: true`, and each provider
 * resolves that to its own no-questions setup (see `resolveCreateConfig` per provider):
 *   claude   -> mode `bypassPermissions` (the claude mode flagged `isUnattended` in provider-manifest)
 *   opencode -> its default agent with the `auto_accept` option on (OpenCode has no unattended mode)
 *   acp      -> the `auto_accept` option on (custom ACP providers such as `trio-fake`)
 * A role's `modeId` is passed as the explicit mode and wins over that default.
 */

export const DEFAULT_TRIO_CONFIG: TrioEffectiveConfig = {
  roles: {
    // The claude catalog's newest Fable entry (agent/providers/claude/model-manifest.ts).
    instructor: { provider: "claude", model: "claude-fable-5-2" },
    coder: { provider: "opencode", model: "openrouter/deepseek/deepseek-v4-pro-0813" },
    // The claude catalog's newest Opus entry.
    auditor: { provider: "claude", model: "claude-opus-5-5" },
  },
  maxRounds: 3,
  testCommands: [],
  phaseTimeoutMinutes: 45,
  testTimeoutMinutes: 15,
};

// Local files the user edits: strict, so a typo is reported instead of silently ignored.
const TrioRoleFileSchema = TrioRoleConfigSchema.extend({
  provider: z.string().trim().min(1),
  model: z.string().trim().min(1).optional(),
  modeId: z.string().trim().min(1).optional(),
}).strict();

export const TrioConfigFileSchema = z
  .object({
    roles: z
      .object({
        instructor: TrioRoleFileSchema.optional(),
        coder: TrioRoleFileSchema.optional(),
        auditor: TrioRoleFileSchema.optional(),
      })
      .strict()
      .optional(),
    maxRounds: z.number().int().positive().max(20).optional(),
    testCommands: z.array(z.string().trim().min(1)).optional(),
    phaseTimeoutMinutes: z.number().positive().optional(),
    testTimeoutMinutes: z.number().positive().optional(),
  })
  .strict();
export type TrioConfigFile = z.infer<typeof TrioConfigFileSchema>;

export type TrioConfigSourceResult =
  | { status: "absent" }
  | { status: "ok"; config: TrioConfigFile }
  | { status: "invalid"; error: string };

export interface TrioConfigResolution {
  config: TrioEffectiveConfig;
  sources: { global: boolean; project: boolean };
  globalError?: string;
  projectError?: string;
}

export type TrioRequestOverrides = Pick<TrioConfigFile, "maxRounds" | "testCommands"> & {
  roles?: TrioRoleOverrides;
};

export class TrioConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrioConfigError";
  }
}

export function resolveGlobalTrioConfigPath(paseoHome: string): string {
  return join(paseoHome, "trio", "config.json");
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
    .join("; ");
}

async function readJsonFile(
  path: string,
): Promise<{ found: false } | { found: true; json: unknown }> {
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { found: false };
    }
    throw error;
  }
  return { found: true, json: JSON.parse(content) };
}

function parseTrioConfig(value: unknown, label: string): TrioConfigSourceResult {
  const parsed = TrioConfigFileSchema.safeParse(value);
  if (!parsed.success) {
    return { status: "invalid", error: `${label} is invalid: ${formatIssues(parsed.error)}` };
  }
  return { status: "ok", config: parsed.data };
}

async function readConfigSource(params: {
  path: string;
  label: string;
  select: (json: unknown) => unknown;
}): Promise<TrioConfigSourceResult> {
  let file: Awaited<ReturnType<typeof readJsonFile>>;
  try {
    file = await readJsonFile(params.path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: "invalid", error: `${params.label} could not be read: ${message}` };
  }
  if (!file.found) {
    return { status: "absent" };
  }
  const selected = params.select(file.json);
  if (selected === undefined) {
    return { status: "absent" };
  }
  return parseTrioConfig(selected, params.label);
}

export function readGlobalTrioConfig(paseoHome: string): Promise<TrioConfigSourceResult> {
  const path = resolveGlobalTrioConfigPath(paseoHome);
  return readConfigSource({ path, label: path, select: (json) => json });
}

/** The `trio` key of the repository's `paseo.json`. */
export function readProjectTrioConfig(repoRoot: string): Promise<TrioConfigSourceResult> {
  const path = resolvePaseoConfigPath(repoRoot);
  return readConfigSource({
    path,
    label: `"trio" in ${path}`,
    select: (json) =>
      json !== null && typeof json === "object" && !Array.isArray(json)
        ? (json as Record<string, unknown>).trio
        : undefined,
  });
}

function configOf(source: TrioConfigSourceResult): TrioConfigFile {
  return source.status === "ok" ? source.config : {};
}

function errorOf(source: TrioConfigSourceResult): string | undefined {
  return source.status === "invalid" ? source.error : undefined;
}

/**
 * Precedence per field: request > project > global > defaults. A role named at a level replaces
 * the whole role below it, so a project that switches the coder to another provider does not
 * inherit the default coder's model.
 */
export function mergeTrioConfig(layers: readonly TrioConfigFile[]): TrioEffectiveConfig {
  const roles: TrioRoles = { ...DEFAULT_TRIO_CONFIG.roles };
  let { maxRounds, testCommands, phaseTimeoutMinutes, testTimeoutMinutes } = DEFAULT_TRIO_CONFIG;
  for (const layer of layers) {
    if (layer.roles?.instructor) roles.instructor = layer.roles.instructor;
    if (layer.roles?.coder) roles.coder = layer.roles.coder;
    if (layer.roles?.auditor) roles.auditor = layer.roles.auditor;
    maxRounds = layer.maxRounds ?? maxRounds;
    testCommands = layer.testCommands ?? testCommands;
    phaseTimeoutMinutes = layer.phaseTimeoutMinutes ?? phaseTimeoutMinutes;
    testTimeoutMinutes = layer.testTimeoutMinutes ?? testTimeoutMinutes;
  }
  return {
    roles,
    maxRounds,
    testCommands: [...testCommands],
    phaseTimeoutMinutes,
    testTimeoutMinutes,
  };
}

export async function resolveTrioConfig(params: {
  paseoHome: string;
  repoRoot: string | null;
  request?: TrioRequestOverrides;
}): Promise<TrioConfigResolution> {
  const global = await readGlobalTrioConfig(params.paseoHome);
  const project: TrioConfigSourceResult = params.repoRoot
    ? await readProjectTrioConfig(params.repoRoot)
    : { status: "absent" };
  const globalError = errorOf(global);
  const projectError = errorOf(project);
  return {
    config: mergeTrioConfig([configOf(global), configOf(project), params.request ?? {}]),
    sources: { global: global.status === "ok", project: project.status === "ok" },
    ...(globalError ? { globalError } : {}),
    ...(projectError ? { projectError } : {}),
  };
}

/** The configuration a new run starts with. An invalid config file fails the start. */
export async function requireTrioConfig(params: {
  paseoHome: string;
  repoRoot: string | null;
  request?: TrioRequestOverrides;
}): Promise<TrioEffectiveConfig> {
  const resolution = await resolveTrioConfig(params);
  const error = resolution.globalError ?? resolution.projectError;
  if (error) {
    throw new TrioConfigError(error);
  }
  return resolution.config;
}
