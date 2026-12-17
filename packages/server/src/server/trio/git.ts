import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runGitCommand } from "../../utils/run-git-command.js";

export async function resolveRepoRoot(cwd: string): Promise<string | null> {
  const result = await runGitCommand(["rev-parse", "--show-toplevel"], {
    cwd,
    acceptExitCodes: [0, 128],
  });
  if (result.exitCode !== 0) {
    return null;
  }
  const root = result.stdout.trim();
  return root.length > 0 ? root : null;
}

export async function resolveCommit(cwd: string, ref: string): Promise<string | null> {
  const result = await runGitCommand(
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`],
    { cwd, acceptExitCodes: [0, 1, 128] },
  );
  if (result.exitCode !== 0) {
    return null;
  }
  const sha = result.stdout.trim();
  return sha.length > 0 ? sha : null;
}

export interface WorktreeDiff {
  diff: string;
  truncated: boolean;
}

/**
 * The worktree's changes against `baseRef`, committed or not, including untracked files. A
 * throwaway index stages the working tree so the coder's own index is never touched.
 */
export async function readWorktreeDiff(
  worktreePath: string,
  baseRef: string,
  maxBytes: number,
): Promise<WorktreeDiff> {
  const indexDir = await mkdtemp(join(tmpdir(), "paseo-trio-index-"));
  const envOverlay = { GIT_INDEX_FILE: join(indexDir, "index") };
  try {
    await runGitCommand(["read-tree", baseRef], { cwd: worktreePath, envOverlay });
    await runGitCommand(["add", "--all", "--", "."], { cwd: worktreePath, envOverlay });
    const result = await runGitCommand(
      ["diff", "--cached", "--no-color", "--no-ext-diff", "--binary", baseRef],
      { cwd: worktreePath, envOverlay, maxOutputBytes: maxBytes },
    );
    return { diff: result.stdout, truncated: result.truncated };
  } finally {
    await rm(indexDir, { recursive: true, force: true });
  }
}

/**
 * One spelling of a worktree path, whichever source it came from. The worktree service and
 * `git worktree list` can name the same directory differently (on Windows an 8.3 short name with
 * backslashes against the long name with forward slashes). The promise `realpath` is the native
 * one, which expands short names and uses the platform separator.
 */
export async function canonicalWorktreePath(worktreePath: string): Promise<string> {
  try {
    return await realpath(worktreePath);
  } catch {
    return resolve(worktreePath);
  }
}

/** The checked-out worktree of `branch` in the repository at `repoRoot`, if any. */
export async function findWorktreeForBranch(
  repoRoot: string,
  branch: string,
): Promise<string | null> {
  const result = await runGitCommand(["worktree", "list", "--porcelain"], { cwd: repoRoot });
  let worktreePath: string | null = null;
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      worktreePath = line.slice("worktree ".length);
    } else if (line === `branch refs/heads/${branch}`) {
      return worktreePath;
    }
  }
  return null;
}

export async function localBranchExists(repoRoot: string, branch: string): Promise<boolean> {
  return (await resolveCommit(repoRoot, `refs/heads/${branch}`)) !== null;
}
