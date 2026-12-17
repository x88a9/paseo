import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  TrioDoctorCheck,
  TrioEffectiveConfig,
  TrioRole,
  TrioRoleConfig,
} from "@getpaseo/protocol/trio/rpc-schemas";
import type { ProviderAvailability } from "../agent/agent-manager.js";
import type { ProviderSnapshotEntry } from "../agent/agent-sdk-types.js";
import { resolveGlobalTrioConfigPath, resolveTrioConfig } from "./config.js";
import { resolveCommit, resolveRepoRoot } from "./git.js";

const execFileAsync = promisify(execFile);

const PROVIDER_CALL_TIMEOUT_MS = 30_000;
const GIT_VERSION_TIMEOUT_MS = 5_000;
const ROLES: readonly TrioRole[] = ["instructor", "coder", "auditor"];

/** The provider machinery a doctor run reads. The daemon wires these to its AgentManager. */
export interface TrioDoctorProviders {
  listProviders(providers: string[]): Promise<ProviderSnapshotEntry[]>;
  getAvailability(provider: string): Promise<ProviderAvailability>;
  getDiagnostic(provider: string): Promise<{ diagnostic: string }>;
}

export interface RunTrioDoctorInput {
  paseoHome: string;
  cwd?: string;
  providers: TrioDoctorProviders;
}

interface ProviderFacts {
  entry: ProviderSnapshotEntry | null;
  availability: ProviderAvailability | null;
  diagnostic: string | null;
  error?: string;
}

type AuthState = "ok" | "missing" | "unknown";

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function ok(id: string, label: string, detail: string): TrioDoctorCheck {
  return { id, label, status: "ok", detail };
}

function warn(id: string, label: string, detail: string, fix: string): TrioDoctorCheck {
  return { id, label, status: "warn", detail, fix };
}

function fail(id: string, label: string, detail: string, fix: string): TrioDoctorCheck {
  return { id, label, status: "fail", detail, fix };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${PROVIDER_CALL_TIMEOUT_MS / 1000}s`)),
      PROVIDER_CALL_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The value of one `  Label: value` row of a provider diagnostic, continuation lines included. */
function readDiagnosticRow(diagnostic: string, label: string): string | null {
  const lines = diagnostic.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`  ${label}:`));
  if (start === -1) return null;
  const rows: string[] = [lines[start]!.slice(`  ${label}:`.length)];
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}[A-Z][A-Za-z ]*:/.test(line)) break;
    rows.push(line);
  }
  return rows.join("\n").trim();
}

/** Reads the claude auth state. Only a boolean leaves this function, never the raw status text. */
export function parseClaudeAuthState(diagnostic: string): AuthState {
  const value = readDiagnosticRow(diagnostic, "Auth");
  if (!value) return "unknown";
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && "loggedIn" in parsed) {
      return (parsed as { loggedIn: unknown }).loggedIn === true ? "ok" : "missing";
    }
  } catch {
    // Plain text status: fall through to the phrases below.
  }
  if (/not\s+logged\s+in|not\s+authenticated|no\s+credentials|logged\s+out/i.test(value)) {
    return "missing";
  }
  if (/logged\s+in|authenticated/i.test(value)) return "ok";
  return "unknown";
}

/**
 * The provider names `opencode auth list` printed. Only names are kept: credential rows can
 * hold secret-looking text, so nothing but a lowercase word per row is read.
 */
export function parseOpenCodeCredentialProviders(diagnostic: string): string[] | null {
  const value = readDiagnosticRow(diagnostic, "Auth");
  if (value === null || /^not checked$/i.test(value) || /^error\b/i.test(value)) return null;
  const names = new Set<string>();
  for (const rawLine of value.replace(ANSI_PATTERN, "").split("\n")) {
    const line = rawLine.trim();
    // Rows look like "●  OpenRouter api" or "OpenRouter oauth". Section headers and counts
    // ("Credentials ~/.local/share/opencode/auth.json", "2 credentials") never name a provider.
    const match =
      /^[^\p{L}\p{N}]*([\p{L}][\p{L}\p{N}._-]*)(?:\s+(?:api|oauth|wellknown))?\s*$/u.exec(line);
    if (match?.[1]) names.add(match[1].toLowerCase());
  }
  // Environment-variable credentials are listed in their own section as "OpenRouter OPENROUTER_API_KEY".
  const env = /([A-Za-z][A-Za-z0-9._-]*)\s+[A-Z][A-Z0-9_]*_(?:API_)?KEY\b/g;
  for (const match of value.replace(ANSI_PATTERN, "").matchAll(env)) {
    if (match[1]) names.add(match[1].toLowerCase());
  }
  return [...names];
}

function modelListContains(entry: ProviderSnapshotEntry, model: string): boolean {
  return (entry.models ?? []).some(
    (candidate) => candidate.id === model || candidate.aliases?.includes(model) === true,
  );
}

function describeRole(role: TrioRoleConfig): string {
  return role.model ? `${role.provider} (${role.model})` : role.provider;
}

async function readProviderFacts(
  provider: string,
  providers: TrioDoctorProviders,
): Promise<ProviderFacts> {
  try {
    const availability = await withTimeout(
      providers.getAvailability(provider),
      `Availability check for ${provider}`,
    );
    const known = (await withTimeout(providers.listProviders([provider]), "Provider list"))[0];
    if (!known || !known.enabled || !availability.available) {
      return { entry: known ?? null, availability, diagnostic: null };
    }
    const { diagnostic } = await withTimeout(
      providers.getDiagnostic(provider),
      `Diagnostic for ${provider}`,
    );
    // The diagnostic refreshes the provider's catalog; read the entry again for the models.
    const refreshed = (await withTimeout(providers.listProviders([provider]), "Provider list"))[0];
    return { entry: refreshed ?? known, availability, diagnostic };
  } catch (error) {
    return { entry: null, availability: null, diagnostic: null, error: errorMessage(error) };
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function checkGit(cwd: string | undefined): Promise<{
  checks: TrioDoctorCheck[];
  repoRoot: string | null;
}> {
  const checks: TrioDoctorCheck[] = [];
  try {
    const { stdout } = await execFileAsync("git", ["--version"], {
      timeout: GIT_VERSION_TIMEOUT_MS,
    });
    checks.push(ok("git.available", "git", stdout.trim()));
  } catch {
    checks.push(
      fail(
        "git.available",
        "git",
        "git was not found on the daemon host",
        "Install git (https://git-scm.com/downloads) and make sure `git --version` works in a terminal, then restart the daemon.",
      ),
    );
    return { checks, repoRoot: null };
  }
  if (!cwd) return { checks, repoRoot: null };
  if (!(await isDirectory(cwd))) {
    checks.push(
      fail(
        "git.repo",
        "Project directory",
        `${cwd} is not a directory`,
        "Pass the path of an existing git repository with --cwd.",
      ),
    );
    return { checks, repoRoot: null };
  }
  const repoRoot = await resolveRepoRoot(cwd);
  if (!repoRoot) {
    checks.push(
      fail(
        "git.repo",
        "Git repository",
        `${cwd} is not inside a git repository`,
        `Run \`git init\` in ${cwd} and make a first commit, or pass another directory with --cwd.`,
      ),
    );
    return { checks, repoRoot: null };
  }
  checks.push(ok("git.repo", "Git repository", repoRoot));
  if ((await resolveCommit(repoRoot, "HEAD")) === null) {
    checks.push(
      fail(
        "git.commit",
        "Git commits",
        "The repository has no commit yet, so there is nothing to branch the worktree from",
        'Make a first commit: `git add -A && git commit -m "initial"`.',
      ),
    );
  } else {
    checks.push(ok("git.commit", "Git commits", "HEAD points at a commit"));
  }
  return { checks, repoRoot };
}

async function checkConfig(
  paseoHome: string,
  repoRoot: string | null,
): Promise<{ checks: TrioDoctorCheck[]; config: TrioEffectiveConfig }> {
  const resolution = await resolveTrioConfig({ paseoHome, repoRoot });
  const globalPath = resolveGlobalTrioConfigPath(paseoHome);
  const checks: TrioDoctorCheck[] = [];
  if (resolution.globalError) {
    checks.push(
      fail(
        "config.global",
        "Global trio config",
        resolution.globalError,
        `Fix the JSON in ${globalPath}. Allowed keys: roles (instructor, coder, auditor with provider and model), maxRounds, testCommands, phaseTimeoutMinutes, testTimeoutMinutes.`,
      ),
    );
  } else {
    checks.push(
      ok(
        "config.global",
        "Global trio config",
        resolution.sources.global
          ? globalPath
          : `none (defaults apply, optional file: ${globalPath})`,
      ),
    );
  }
  if (resolution.projectError) {
    checks.push(
      fail(
        "config.project",
        "Project trio config",
        resolution.projectError,
        'Fix the "trio" key in paseo.json at the repository root. It accepts the same keys as the global file.',
      ),
    );
  } else if (repoRoot) {
    checks.push(
      ok(
        "config.project",
        "Project trio config",
        resolution.sources.project
          ? 'the "trio" key of paseo.json'
          : "none (global config applies)",
      ),
    );
  }
  return { checks, config: resolution.config };
}

/** Names and paths that fix texts print, resolved for this daemon. */
interface DoctorHints {
  cli: string;
  daemonConfigPath: string;
  logPath: string;
}

function checkRoleProvider(
  role: TrioRole,
  config: TrioRoleConfig,
  facts: ProviderFacts,
  knownProviders: string[],
  hints: DoctorHints,
): { checks: TrioDoctorCheck[]; usable: boolean } {
  const label = `${role} provider`;
  const id = `role.${role}.provider`;
  if (facts.error) {
    return {
      checks: [
        fail(
          id,
          label,
          `Could not inspect provider ${config.provider}: ${facts.error}`,
          `Check the daemon log (${hints.logPath}) and try \`${hints.cli} provider diagnostic ` +
            `${config.provider}\`.`,
        ),
      ],
      usable: false,
    };
  }
  if (!facts.entry) {
    const known =
      knownProviders.length > 0 ? ` Known providers: ${knownProviders.join(", ")}.` : "";
    return {
      checks: [
        fail(
          id,
          label,
          `Provider "${config.provider}" is not configured on this daemon`,
          `Set roles.${role}.provider in the trio config to one of the providers the daemon knows (\`${hints.cli} provider ls\`).${known}`,
        ),
      ],
      usable: false,
    };
  }
  if (!facts.entry.enabled) {
    return {
      checks: [
        fail(
          id,
          label,
          `Provider "${config.provider}" is disabled`,
          `Set agents.providers.${config.provider}.enabled to true in ${hints.daemonConfigPath} (or remove the "enabled": false), then run \`${hints.cli} daemon restart\`.`,
        ),
      ],
      usable: false,
    };
  }
  return { checks: [ok(id, label, describeRole(config))], usable: true };
}

function binaryFix(provider: string, hints: DoctorHints): string {
  if (provider === "claude") {
    return `Install Claude Code from https://code.claude.com/docs/en/setup#install-claude-code, run \`claude\` once in a terminal to sign in, then \`${hints.cli} daemon restart\`. If \`claude\` is outside the daemon PATH, set agents.providers.claude.command in ${hints.daemonConfigPath}.`;
  }
  if (provider === "opencode") {
    return `Install OpenCode with \`npm install -g opencode-ai\`, check that \`opencode --version\` works in a terminal, then \`${hints.cli} daemon restart\`. If \`opencode\` is outside the daemon PATH, set agents.providers.opencode.command in ${hints.daemonConfigPath}.`;
  }
  return `Install the ${provider} CLI or point agents.providers.${provider}.command at it in ${hints.daemonConfigPath}, then \`${hints.cli} daemon restart\`. \`${hints.cli} provider diagnostic ${provider}\` shows what the daemon tried.`;
}

function checkRoleBinary(
  role: TrioRole,
  config: TrioRoleConfig,
  facts: ProviderFacts,
  hints: DoctorHints,
) {
  const id = `role.${role}.binary`;
  const label = `${role} binary`;
  if (facts.availability?.available) {
    return { check: ok(id, label, `${config.provider} is available`), usable: true };
  }
  const reason = facts.availability?.error ? `: ${facts.availability.error}` : "";
  return {
    check: fail(
      id,
      label,
      `${config.provider} is not available${reason}`,
      binaryFix(config.provider, hints),
    ),
    usable: false,
  };
}

function checkRoleAuth(
  role: TrioRole,
  config: TrioRoleConfig,
  facts: ProviderFacts,
): TrioDoctorCheck | null {
  const id = `role.${role}.auth`;
  const label = `${role} login`;
  if (!facts.diagnostic) return null;
  if (config.provider === "claude") {
    const state = parseClaudeAuthState(facts.diagnostic);
    if (state === "ok") return ok(id, label, "Claude Code reports a signed-in account");
    if (state === "missing") {
      return fail(
        id,
        label,
        "Claude Code is not signed in",
        "Run `claude auth login` (or start `claude` and sign in) on the daemon host with your own account, then run doctor again.",
      );
    }
    return warn(
      id,
      label,
      "Could not read the Claude Code login state from `claude auth status`",
      "Run `claude auth status` in a terminal. If it says you are not logged in, run `claude auth login`.",
    );
  }
  if (config.provider === "opencode") {
    const providers = parseOpenCodeCredentialProviders(facts.diagnostic);
    if (providers === null) {
      return warn(
        id,
        label,
        "Could not read the OpenCode credentials from `opencode auth list`",
        "Run `opencode auth list` in a terminal and check it lists the provider your coder model needs. Add one with `opencode auth login`.",
      );
    }
    if (providers.length === 0) {
      return fail(
        id,
        label,
        "OpenCode lists no credentials",
        "Run `opencode auth login` and add the provider for your coder model (OpenRouter for the default).",
      );
    }
    return ok(id, label, `OpenCode lists credentials for: ${providers.join(", ")}`);
  }
  return null;
}

function checkOpenRouter(coderRoles: TrioRole[], facts: ProviderFacts): TrioDoctorCheck | null {
  const id = "opencode.openrouter";
  const label = "OpenRouter credential";
  if (!facts.diagnostic) return null;
  const providers = parseOpenCodeCredentialProviders(facts.diagnostic);
  const roles = coderRoles.join(", ");
  if (providers === null) {
    return warn(
      id,
      label,
      `Could not read OpenCode credentials; the ${roles} role uses an openrouter/ model`,
      "Run `opencode auth list` and make sure OpenRouter is listed. Add it with `opencode auth login`, choose OpenRouter and paste your API key.",
    );
  }
  if (!providers.includes("openrouter")) {
    return fail(
      id,
      label,
      `OpenCode has no OpenRouter credential, but the ${roles} role uses an openrouter/ model`,
      "Run `opencode auth login`, choose OpenRouter and paste your API key. Or set a different coder model in the trio config.",
    );
  }
  return ok(id, label, "OpenCode lists an OpenRouter credential");
}

function checkRoleModel(
  role: TrioRole,
  config: TrioRoleConfig,
  facts: ProviderFacts,
  configPath: string,
  hints: DoctorHints,
): TrioDoctorCheck {
  const id = `role.${role}.model`;
  const label = `${role} model`;
  if (!config.model) {
    return ok(id, label, `No model set, ${config.provider} uses its default model`);
  }
  const entry = facts.entry;
  const listFix = `Run \`${hints.cli} provider models ${config.provider}\` to see valid model ids and set roles.${role}.model in ${configPath} (global) or in the "trio" key of paseo.json (project).`;
  if (!entry || entry.status !== "ready" || !entry.models || entry.models.length === 0) {
    const reason = entry?.error ? `: ${entry.error}` : "";
    return warn(
      id,
      label,
      `Could not list the models of ${config.provider}${reason}, so "${config.model}" is unchecked`,
      `${listFix} If the model list stays empty, check the provider login first.`,
    );
  }
  if (modelListContains(entry, config.model)) {
    return ok(id, label, `${config.model} is in the ${config.provider} model list`);
  }
  return fail(
    id,
    label,
    `Model "${config.model}" is not in the ${config.provider} model list (${entry.models.length} models)`,
    listFix,
  );
}

/** Checks everything a trio run needs before it starts and says how to fix what is missing. */
export async function runTrioDoctor(
  input: RunTrioDoctorInput,
): Promise<{ checks: TrioDoctorCheck[]; ok: boolean }> {
  const git = await checkGit(input.cwd);
  const configResult = await checkConfig(input.paseoHome, git.repoRoot);
  const configPath = resolveGlobalTrioConfigPath(input.paseoHome);
  const hints: DoctorHints = {
    cli: process.env.PASEO_CLI_NAME?.trim() || "paseo",
    daemonConfigPath: join(input.paseoHome, "config.json"),
    logPath: join(input.paseoHome, "daemon.log"),
  };
  const checks = [...git.checks, ...configResult.checks];
  const roles = configResult.config.roles;

  const providerIds = [...new Set(ROLES.map((role) => roles[role].provider))];
  const facts = new Map<string, ProviderFacts>();
  await Promise.all(
    providerIds.map(async (provider) => {
      facts.set(provider, await readProviderFacts(provider, input.providers));
    }),
  );
  const knownProviders = await withTimeout(input.providers.listProviders([]), "Provider list")
    .then((entries) => entries.map((entry) => entry.provider))
    .catch(() => []);

  for (const role of ROLES) {
    const config = roles[role];
    const providerFacts = facts.get(config.provider)!;
    const provider = checkRoleProvider(role, config, providerFacts, knownProviders, hints);
    checks.push(...provider.checks);
    if (!provider.usable) continue;
    const binary = checkRoleBinary(role, config, providerFacts, hints);
    checks.push(binary.check);
    if (!binary.usable) continue;
    const auth = checkRoleAuth(role, config, providerFacts);
    if (auth) checks.push(auth);
    checks.push(checkRoleModel(role, config, providerFacts, configPath, hints));
  }

  const openRouterRoles = ROLES.filter(
    (role) => roles[role].provider === "opencode" && roles[role].model?.startsWith("openrouter/"),
  );
  const opencodeFacts = facts.get("opencode");
  if (openRouterRoles.length > 0 && opencodeFacts?.availability?.available) {
    const openRouter = checkOpenRouter(openRouterRoles, opencodeFacts);
    if (openRouter) checks.push(openRouter);
  }

  return { checks, ok: checks.every((check) => check.status !== "fail") };
}
