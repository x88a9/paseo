import type { TrioTestResult } from "@getpaseo/protocol/trio/rpc-schemas";
import { OutputTail } from "../../utils/output-tail.js";
import { spawnProcess } from "../../utils/spawn.js";
import {
  buildStringCommandShellInvocation,
  createStringCommandShellEnvOverlay,
} from "../../utils/string-command-shell.js";
import { terminateWithTreeKill } from "../../utils/tree-kill.js";

export const TRIO_TEST_OUTPUT_TAIL_CHARS = 20 * 1024;

/**
 * Runs one user-configured test command. Test commands are shell command lines by design, so the
 * command runs through the platform script shell in the run's worktree. A command that outlives
 * `timeoutMs` is killed and reported as timed out; `signal` kills it and rejects with the reason.
 */
export function runTrioTestCommand(params: {
  command: string;
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<TrioTestResult> {
  return new Promise<TrioTestResult>((resolvePromise, reject) => {
    const startedAt = Date.now();
    const output = new OutputTail(TRIO_TEST_OUTPUT_TAIL_CHARS);
    let settled = false;
    let timedOut = false;
    let termination: Promise<unknown> | null = null;

    const invocation = buildStringCommandShellInvocation({ command: params.command });
    const child = spawnProcess(invocation.shell, invocation.args, {
      cwd: params.cwd,
      envOverlay: createStringCommandShellEnvOverlay(),
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    function terminate(): void {
      termination ??= terminateWithTreeKill(child, {
        gracefulTimeoutMs: 1000,
        forceTimeoutMs: 1000,
        ownsProcessGroup: process.platform !== "win32",
      });
    }

    function cleanup(): void {
      clearTimeout(timer);
      params.signal.removeEventListener("abort", onAbort);
    }

    function onAbort(): void {
      if (settled) return;
      settled = true;
      cleanup();
      terminate();
      reject(params.signal.reason);
    }

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, params.timeoutMs);

    if (params.signal.aborted) {
      onAbort();
      return;
    }
    params.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer | string) => output.append(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer | string) => output.append(chunk.toString()));
    child.on("error", (error) => output.append(`${error.message}\n`));
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({
        command: params.command,
        exitCode: timedOut || typeof code !== "number" ? null : code,
        timedOut,
        // Windows shells end lines with CRLF; the auditor prompt and the app read one form.
        outputTail: output.toString().replace(/\r\n/g, "\n"),
        durationMs: Date.now() - startedAt,
      });
    });
  });
}
