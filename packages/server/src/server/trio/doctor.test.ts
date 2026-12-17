import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { TrioDoctorCheck } from "@getpaseo/protocol/trio/rpc-schemas";
import type { ProviderSnapshotEntry } from "../agent/agent-sdk-types.js";
import {
  parseClaudeAuthState,
  parseOpenCodeCredentialProviders,
  runTrioDoctor,
  type TrioDoctorProviders,
} from "./doctor.js";

const cleanups: string[] = [];

afterEach(async () => {
  for (const dir of cleanups.splice(0)) await rm(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanups.push(dir);
  return dir;
}

function createRepo(options: { commit: boolean }): string {
  const repo = tempDir("paseo-trio-doctor-repo-");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.email", "trio@example.com");
  git("config", "user.name", "Trio Test");
  if (options.commit) {
    writeFileSync(path.join(repo, "README.md"), "# test\n");
    git("add", "README.md");
    git("commit", "-m", "initial");
  }
  return repo;
}

interface FakeProvider {
  enabled?: boolean;
  available?: boolean;
  diagnostic?: string;
  models?: string[];
  status?: ProviderSnapshotEntry["status"];
}

function fakeProviders(table: Record<string, FakeProvider>): TrioDoctorProviders {
  const entryOf = (id: string): ProviderSnapshotEntry => {
    const fake = table[id]!;
    return {
      provider: id,
      status: fake.status ?? "ready",
      enabled: fake.enabled ?? true,
      models: (fake.models ?? []).map((model) => ({ provider: id, id: model, label: model })),
    };
  };
  return {
    async listProviders(ids) {
      return Object.keys(table)
        .filter((id) => ids.length === 0 || ids.includes(id))
        .map(entryOf);
    },
    async getAvailability(provider) {
      const fake = table[provider];
      return { provider, available: fake?.available ?? false, error: null };
    },
    async getDiagnostic(provider) {
      return { diagnostic: table[provider]?.diagnostic ?? `${provider}\n  Status: ready` };
    },
  };
}

function writeGlobalConfig(home: string, config: unknown): void {
  mkdirSync(path.join(home, "trio"), { recursive: true });
  writeFileSync(path.join(home, "trio", "config.json"), JSON.stringify(config));
}

function byId(checks: TrioDoctorCheck[], id: string): TrioDoctorCheck {
  const check = checks.find((candidate) => candidate.id === id);
  if (!check) throw new Error(`No check ${id} in ${checks.map((c) => c.id).join(", ")}`);
  return check;
}

const CLAUDE_OK = 'Claude Code\n  Auth: {\n  "loggedIn": true,\n  "authMethod": "claude.ai"\n}';
const CLAUDE_OUT = 'Claude Code\n  Auth: {\n  "loggedIn": false\n}';
const OPENCODE_WITH_OPENROUTER =
  "OpenCode\n  Auth: \n    Credentials ~/.local/share/opencode/auth.json\n    ●  OpenRouter api\n    1 credentials\n  Models: 3";
const OPENCODE_EMPTY = "OpenCode\n  Auth: \n    0 credentials";

describe("auth parsing", () => {
  test("claude loggedIn flag decides, text fallbacks work, anything else is unknown", () => {
    expect(parseClaudeAuthState(CLAUDE_OK)).toBe("ok");
    expect(parseClaudeAuthState(CLAUDE_OUT)).toBe("missing");
    expect(parseClaudeAuthState("Claude Code\n  Auth: Not logged in")).toBe("missing");
    expect(parseClaudeAuthState("Claude Code\n  Auth: weird")).toBe("unknown");
    expect(parseClaudeAuthState("Claude Code\n  Binary: ok")).toBe("unknown");
  });

  test("opencode credential names are lowercased provider names only", () => {
    expect(parseOpenCodeCredentialProviders(OPENCODE_WITH_OPENROUTER)).toContain("openrouter");
    expect(parseOpenCodeCredentialProviders(OPENCODE_EMPTY)).toEqual([]);
    expect(parseOpenCodeCredentialProviders("OpenCode\n  Auth: Not checked")).toBeNull();
    expect(parseOpenCodeCredentialProviders("OpenCode\n  Auth: Error - boom")).toBeNull();
  });
});

describe("runTrioDoctor", () => {
  test("a fully set up host passes with all roles checked", async () => {
    const repo = createRepo({ commit: true });
    const home = tempDir("paseo-trio-doctor-home-");
    const result = await runTrioDoctor({
      paseoHome: home,
      cwd: repo,
      providers: fakeProviders({
        claude: {
          available: true,
          diagnostic: CLAUDE_OK,
          models: ["claude-fable-5-2", "claude-opus-5-5"],
        },
        opencode: {
          available: true,
          diagnostic: OPENCODE_WITH_OPENROUTER,
          models: ["openrouter/deepseek/deepseek-v4-pro-0813"],
        },
      }),
    });
    expect(result.checks.filter((check) => check.status !== "ok")).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checks.map((check) => check.id)).toEqual(
      expect.arrayContaining([
        "git.available",
        "git.repo",
        "git.commit",
        "config.global",
        "config.project",
        "role.instructor.model",
        "role.coder.auth",
        "role.auditor.model",
        "opencode.openrouter",
      ]),
    );
  });

  test("missing binaries, logins and credentials fail with concrete fixes", async () => {
    const repo = createRepo({ commit: true });
    const home = tempDir("paseo-trio-doctor-home-");
    const result = await runTrioDoctor({
      paseoHome: home,
      cwd: repo,
      providers: fakeProviders({
        claude: { available: true, diagnostic: CLAUDE_OUT, models: ["claude-opus-5-5"] },
        opencode: { available: false },
      }),
    });
    expect(result.ok).toBe(false);
    expect(byId(result.checks, "role.instructor.auth")).toMatchObject({ status: "fail" });
    expect(byId(result.checks, "role.instructor.auth").fix).toContain("claude auth login");
    expect(byId(result.checks, "role.instructor.model")).toMatchObject({ status: "fail" });
    expect(byId(result.checks, "role.coder.binary").fix).toContain("npm install -g opencode-ai");
    expect(result.checks.every((check) => check.status === "ok" || check.fix)).toBe(true);
  });

  test("an openrouter model without an OpenRouter credential fails", async () => {
    const home = tempDir("paseo-trio-doctor-home-");
    const result = await runTrioDoctor({
      paseoHome: home,
      providers: fakeProviders({
        claude: {
          available: true,
          diagnostic: CLAUDE_OK,
          models: ["claude-fable-5-2", "claude-opus-5-5"],
        },
        opencode: {
          available: true,
          diagnostic: OPENCODE_EMPTY,
          models: ["openrouter/deepseek/deepseek-v4-pro-0813"],
        },
      }),
    });
    const check = byId(result.checks, "opencode.openrouter");
    expect(check.status).toBe("fail");
    expect(check.fix).toContain("opencode auth login");
    expect(result.checks.map((c) => c.id)).not.toContain("git.repo");
  });

  test("an unlistable model catalog warns instead of failing", async () => {
    const home = tempDir("paseo-trio-doctor-home-");
    writeGlobalConfig(home, {
      roles: {
        instructor: { provider: "trio-fake" },
        coder: { provider: "trio-fake", model: "some-model" },
        auditor: { provider: "trio-fake" },
      },
    });
    const result = await runTrioDoctor({
      paseoHome: home,
      providers: fakeProviders({ "trio-fake": { available: true, status: "error" } }),
    });
    expect(byId(result.checks, "role.coder.model").status).toBe("warn");
    expect(byId(result.checks, "role.instructor.model").status).toBe("ok");
    expect(result.ok).toBe(true);
  });

  test("unknown and disabled providers fail", async () => {
    const home = tempDir("paseo-trio-doctor-home-");
    writeGlobalConfig(home, {
      roles: {
        instructor: { provider: "nope" },
        coder: { provider: "off" },
        auditor: { provider: "on" },
      },
    });
    const result = await runTrioDoctor({
      paseoHome: home,
      providers: fakeProviders({
        off: { enabled: false, available: true },
        on: { available: true },
      }),
    });
    expect(byId(result.checks, "role.instructor.provider").detail).toContain("not configured");
    expect(byId(result.checks, "role.coder.provider").detail).toContain("disabled");
    expect(byId(result.checks, "role.auditor.provider").status).toBe("ok");
    expect(result.ok).toBe(false);
  });

  test("repository problems and invalid config are reported", async () => {
    const empty = createRepo({ commit: false });
    const notRepo = tempDir("paseo-trio-doctor-plain-");
    const home = tempDir("paseo-trio-doctor-home-");
    writeGlobalConfig(home, { maxRounds: "three" });
    const providers = fakeProviders({});
    const noCommit = await runTrioDoctor({ paseoHome: home, cwd: empty, providers });
    expect(byId(noCommit.checks, "git.commit").status).toBe("fail");
    expect(byId(noCommit.checks, "config.global")).toMatchObject({ status: "fail" });
    const plain = await runTrioDoctor({ paseoHome: home, cwd: notRepo, providers });
    expect(byId(plain.checks, "git.repo").status).toBe("fail");
    expect(byId(plain.checks, "git.repo").fix).toContain("git init");
  });
});
