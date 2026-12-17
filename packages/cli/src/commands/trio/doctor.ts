import { execFile } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import type { Command } from "commander";
import type { TrioDoctorCheck } from "@getpaseo/protocol/trio/rpc-schemas";
import { connectToDaemon } from "../../utils/client.js";
import type { OutputSchema, SingleResult } from "../../output/index.js";
import { resolveTrioCwd } from "./parse.js";
import { cliName, type TrioCommandOptions } from "./shared.js";

const execFileAsync = promisify(execFile);
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 16;

export interface TrioDoctorOptions extends TrioCommandOptions {
  cwd?: string;
}

export interface TrioDoctorReport {
  ok: boolean;
  /** True when the daemon could not be reached and only local checks ran. */
  partial: boolean;
  checks: TrioDoctorCheck[];
}

const MARKS: Record<TrioDoctorCheck["status"], string> = { ok: "✓", warn: "!", fail: "✗" };

export function renderTrioDoctor(report: TrioDoctorReport): string {
  const lines: string[] = [];
  if (report.partial) {
    lines.push("PARTIAL RESULT: the daemon was not checked, only this machine.", "");
  }
  for (const check of report.checks) {
    lines.push(`${MARKS[check.status]} ${check.label}: ${check.detail}`);
    if (check.fix) lines.push(`    Fix: ${check.fix}`);
  }
  const failed = report.checks.filter((check) => check.status === "fail").length;
  const warned = report.checks.filter((check) => check.status === "warn").length;
  lines.push("", failed > 0 ? `${failed} check(s) failed.` : "No failed checks.");
  if (warned > 0) lines.push(`${warned} warning(s).`);
  return lines.join("\n");
}

export const trioDoctorSchema: OutputSchema<TrioDoctorReport> = {
  idField: (report) => (report.ok ? "ok" : "failed"),
  columns: [{ header: "OK", field: "ok" }],
  renderHuman: (result) => (result.type === "single" ? renderTrioDoctor(result.data) : ""),
};

async function isExecutable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Looks the binary up on PATH the way a shell would, without running it. */
export async function findOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? ["", ...(env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)]
      : [""];
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

async function localChecks(): Promise<TrioDoctorCheck[]> {
  const checks: TrioDoctorCheck[] = [];
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const nodeOk = major > MIN_NODE_MAJOR || (major === MIN_NODE_MAJOR && minor >= MIN_NODE_MINOR);
  checks.push(
    nodeOk
      ? {
          id: "local.node",
          label: "Node.js",
          status: "ok",
          detail: `v${process.versions.node}`,
        }
      : {
          id: "local.node",
          label: "Node.js",
          status: "fail",
          detail: `v${process.versions.node} is older than ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0`,
          fix: "Install Node.js 22.16 or newer from https://nodejs.org and open a new terminal.",
        },
  );
  try {
    const { stdout } = await execFileAsync("git", ["--version"], { timeout: 5000 });
    checks.push({ id: "local.git", label: "git", status: "ok", detail: stdout.trim() });
  } catch {
    checks.push({
      id: "local.git",
      label: "git",
      status: "fail",
      detail: "git was not found",
      fix: "Install git from https://git-scm.com/downloads and make sure `git --version` works.",
    });
  }
  const claude = await findOnPath("claude");
  checks.push(
    claude
      ? { id: "local.claude", label: "claude", status: "ok", detail: claude }
      : {
          id: "local.claude",
          label: "claude (Claude Code)",
          status: "warn",
          detail: "not found on PATH",
          fix: "Install Claude Code from https://code.claude.com/docs/en/setup#install-claude-code, then run `claude auth login`.",
        },
  );
  const opencode = await findOnPath("opencode");
  checks.push(
    opencode
      ? { id: "local.opencode", label: "opencode", status: "ok", detail: opencode }
      : {
          id: "local.opencode",
          label: "opencode (OpenCode)",
          status: "warn",
          detail: "not found on PATH",
          fix: "Install OpenCode with `npm install -g opencode-ai`, then run `opencode auth login` and add OpenRouter.",
        },
  );
  return checks;
}

function partialReport(reason: string, local: TrioDoctorCheck[]): TrioDoctorReport {
  const checks: TrioDoctorCheck[] = [
    {
      id: "daemon.reachable",
      label: "Paseo daemon",
      status: "fail",
      detail: reason,
      fix: `Start the local daemon with \`${cliName()} daemon start\` (with a remote --host, start it on that machine), then run \`${cliName()} trio doctor\` again.`,
    },
    ...local,
  ];
  return { ok: checks.every((check) => check.status !== "fail"), partial: true, checks };
}

export async function runTrioDoctorCommand(
  options: TrioDoctorOptions,
  _command: Command,
): Promise<SingleResult<TrioDoctorReport>> {
  // Only a cwd the user named is sent: the process directory means nothing to a remote daemon.
  const cwd = options.cwd?.trim() ? resolveTrioCwd(options.cwd) : undefined;
  const client = await connectToDaemon({ target: options.daemonTarget }).catch((error: unknown) => {
    const message =
      error && typeof error === "object" && "message" in error
        ? String((error as { message: unknown }).message)
        : String(error);
    return { unreachable: message };
  });
  let report: TrioDoctorReport;
  if ("unreachable" in client) {
    report = partialReport(client.unreachable, await localChecks());
  } else {
    try {
      if (client.getLastServerInfoMessage()?.features?.trio !== true) {
        report = partialReport(
          "The daemon is reachable but has no trio support (it is not the trio fork build)",
          await localChecks(),
        );
      } else {
        const result = await client.trioDoctor(cwd ? { cwd } : {});
        report = { ok: result.ok, partial: false, checks: result.checks };
      }
    } finally {
      await client.close().catch(() => {});
    }
  }
  if (!report.ok) process.exitCode = 1;
  return { type: "single", data: report, schema: trioDoctorSchema };
}
