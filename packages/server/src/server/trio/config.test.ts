import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_TRIO_CONFIG,
  requireTrioConfig,
  resolveGlobalTrioConfigPath,
  resolveTrioConfig,
  TrioConfigError,
} from "./config.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function writeGlobal(paseoHome: string, config: unknown): void {
  const filePath = resolveGlobalTrioConfigPath(paseoHome);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, typeof config === "string" ? config : JSON.stringify(config));
}

function writeProject(repoRoot: string, config: unknown): void {
  writeFileSync(path.join(repoRoot, "paseo.json"), JSON.stringify(config));
}

describe("trio config", () => {
  test("uses the defaults when no file configures trio", async () => {
    const paseoHome = tempDir("trio-home-");
    const repoRoot = tempDir("trio-repo-");
    writeProject(repoRoot, { scripts: {} });

    expect(await resolveTrioConfig({ paseoHome, repoRoot })).toEqual({
      config: DEFAULT_TRIO_CONFIG,
      sources: { global: false, project: false },
    });
  });

  test("request beats project beats global beats defaults, and a named role replaces the whole role", async () => {
    const paseoHome = tempDir("trio-home-");
    const repoRoot = tempDir("trio-repo-");
    writeGlobal(paseoHome, {
      roles: { coder: { provider: "codex" }, auditor: { provider: "claude", model: "opus" } },
      maxRounds: 5,
      testCommands: ["npm test"],
      phaseTimeoutMinutes: 10,
    });
    writeProject(repoRoot, {
      trio: { maxRounds: 4, testCommands: ["npm run lint"], testTimeoutMinutes: 2 },
    });

    const resolution = await resolveTrioConfig({
      paseoHome,
      repoRoot,
      request: { maxRounds: 2, roles: { instructor: { provider: "trio-fake" } } },
    });

    expect(resolution).toEqual({
      config: {
        roles: {
          instructor: { provider: "trio-fake" },
          coder: { provider: "codex" },
          auditor: { provider: "claude", model: "opus" },
        },
        maxRounds: 2,
        testCommands: ["npm run lint"],
        phaseTimeoutMinutes: 10,
        testTimeoutMinutes: 2,
      },
      sources: { global: true, project: true },
    });
  });

  test("an invalid global file is reported and fails a run start, without throwing on read", async () => {
    const paseoHome = tempDir("trio-home-");
    writeGlobal(paseoHome, { maxRounds: 0, roles: { coder: { provider: "x", modle: "typo" } } });

    const resolution = await resolveTrioConfig({ paseoHome, repoRoot: null });
    expect(resolution.config).toEqual(DEFAULT_TRIO_CONFIG);
    expect(resolution.sources).toEqual({ global: false, project: false });
    expect(resolution.globalError).toContain("maxRounds");
    expect(resolution.globalError).toContain("roles.coder");

    await expect(requireTrioConfig({ paseoHome, repoRoot: null })).rejects.toBeInstanceOf(
      TrioConfigError,
    );
  });

  test("a project file that is not JSON is reported as a project error", async () => {
    const paseoHome = tempDir("trio-home-");
    const repoRoot = tempDir("trio-repo-");
    writeFileSync(path.join(repoRoot, "paseo.json"), "{ not json");

    const resolution = await resolveTrioConfig({ paseoHome, repoRoot });
    expect(resolution.sources.project).toBe(false);
    expect(resolution.projectError).toContain("could not be read");
    await expect(requireTrioConfig({ paseoHome, repoRoot })).rejects.toThrow(
      resolution.projectError!,
    );
  });
});
