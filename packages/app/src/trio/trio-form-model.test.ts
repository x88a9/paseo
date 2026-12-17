import { describe, expect, it } from "vitest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { TrioEffectiveConfig } from "@getpaseo/protocol/trio/rpc-schemas";
import type { ScheduleProjectTarget } from "@/schedules/schedule-project-targets";
import { openTrioForm, resolveRoleDisplay, type TrioFormSnapshot } from "./trio-form-model";

const HOST = { serverId: "srv-1", label: "Laptop" };
const OTHER_HOST = { serverId: "srv-2", label: "Desktop" };

const PROJECT: ScheduleProjectTarget = {
  optionId: "project:srv-1:repo",
  serverId: "srv-1",
  serverName: "Laptop",
  projectViewKey: "repo",
  projectName: "repo",
  cwd: "/work/repo",
  isGit: true,
};

const NON_GIT_PROJECT: ScheduleProjectTarget = {
  ...PROJECT,
  optionId: "project:srv-1:notes",
  projectViewKey: "notes",
  projectName: "notes",
  cwd: "/work/notes",
  isGit: false,
};

const CONFIG: TrioEffectiveConfig = {
  roles: {
    instructor: { provider: "claude", model: "fable" },
    coder: { provider: "opencode", model: "openrouter/deepseek/deepseek-v4-pro-0813" },
    auditor: { provider: "claude", model: "opus" },
  },
  maxRounds: 3,
  testCommands: ["npm test"],
  phaseTimeoutMinutes: 30,
  testTimeoutMinutes: 10,
};

const ENTRIES: ProviderSnapshotEntry[] = [
  {
    provider: "claude",
    label: "Claude Code",
    status: "ready",
    enabled: true,
    models: [{ provider: "claude", id: "opus", label: "Opus" }],
  } as ProviderSnapshotEntry,
  {
    provider: "trio-fake",
    label: "Trio Fake",
    status: "ready",
    enabled: true,
    models: [],
  } as ProviderSnapshotEntry,
];

function snapshot(overrides: Partial<TrioFormSnapshot["defaults"]> = {}): TrioFormSnapshot {
  return {
    hosts: [HOST, OTHER_HOST],
    defaults: {
      serverId: "srv-1",
      cwd: "/work/repo",
      projectTargets: [PROJECT, NON_GIT_PROJECT],
      ...overrides,
    },
  };
}

describe("openTrioForm", () => {
  it("seeds host, directory and project from the defaults and asks for config", () => {
    const model = openTrioForm(snapshot());
    const state = model.getState();
    expect(state.selectedServerId).toBe("srv-1");
    expect(state.cwd).toBe("/work/repo");
    expect(state.projectDisplay).toEqual({ label: "repo" });
    expect(state.request).toEqual({ serverId: "srv-1", cwd: "/work/repo" });
    expect(state.configStatus).toEqual({ kind: "pending" });
    expect(state.projectOptions.map((option) => option.label)).toEqual(["repo"]);
  });

  it("falls back to the first trio host when the default host has no trio", () => {
    const model = openTrioForm(snapshot({ serverId: "srv-9" }));
    expect(model.getState().selectedServerId).toBe("srv-1");
    expect(model.getState().cwd).toBe("");
    expect(model.getState().request).toBeNull();
  });

  it("fills untouched fields from config and keeps what the user changed", () => {
    const model = openTrioForm(snapshot());
    model.setRoleModel("coder", "trio-fake", "");
    model.setMaxRounds("1");
    model.applyConfig({ serverId: "srv-1", cwd: "/work/repo" }, { config: CONFIG });
    const state = model.getState();
    expect(state.roles.instructor.provider).toBe("claude");
    expect(state.roles.instructor.model).toBe("fable");
    expect(state.roles.coder.provider).toBe("trio-fake");
    expect(state.maxRounds).toBe("1");
    expect(state.testCommands).toBe("npm test");
    expect(state.configStatus).toEqual({ kind: "loaded", projectError: null, globalError: null });
  });

  it("ignores config for a request it no longer makes", () => {
    const model = openTrioForm(snapshot());
    model.setCwd("/work/other");
    model.commitCwd();
    model.applyConfig({ serverId: "srv-1", cwd: "/work/repo" }, { config: CONFIG });
    expect(model.getState().roles.instructor.provider).toBeNull();
    expect(model.getState().configStatus).toEqual({ kind: "pending" });
  });

  it("names roles from the provider snapshot", () => {
    const model = openTrioForm(snapshot());
    model.applyConfig({ serverId: "srv-1", cwd: "/work/repo" }, { config: CONFIG });
    model.applyProviderSnapshot({ serverId: "srv-1", cwd: "/work/repo" }, ENTRIES);
    const state = model.getState();
    expect(state.roles.auditor.display).toEqual({ label: "Claude Code · Opus" });
    expect(state.roles.coder.display).toEqual({
      label: "opencode · openrouter/deepseek/deepseek-v4-pro-0813",
    });
    expect(state.providerStatus).toBe("loaded");
    expect(state.roles.auditor.selectorProviders.map((provider) => provider.id)).toEqual([
      "claude",
      "trio-fake",
    ]);
  });

  it("selecting a project replaces the directory and asks for its config", () => {
    const model = openTrioForm(snapshot({ cwd: "" }));
    expect(model.getState().request).toBeNull();
    model.setProject(PROJECT.optionId, { label: "repo" });
    const state = model.getState();
    expect(state.cwd).toBe("/work/repo");
    expect(state.cwdResetKey).toBe(1);
    expect(state.request).toEqual({ serverId: "srv-1", cwd: "/work/repo" });
  });

  it("changing host clears the directory", () => {
    const model = openTrioForm(snapshot());
    model.setHost("srv-2");
    const state = model.getState();
    expect(state.selectedServerId).toBe("srv-2");
    expect(state.cwd).toBe("");
    expect(state.request).toBeNull();
    expect(state.projectOptions).toEqual([]);
  });

  it("submits only with a task, directory and valid round limit", () => {
    const model = openTrioForm(snapshot());
    expect(model.getState().canSubmit).toBe(false);
    model.setTask("  Fix the bug  ");
    expect(model.getState().canSubmit).toBe(true);
    model.setMaxRounds("0");
    expect(model.getState().maxRoundsError).not.toBeNull();
    expect(model.getState().canSubmit).toBe(false);
    expect(model.buildSubmission()).toBeNull();
  });

  it("builds a start request with the chosen roles and only the fields the user set", () => {
    const model = openTrioForm(snapshot());
    model.applyConfig({ serverId: "srv-1", cwd: "/work/repo" }, { config: CONFIG });
    model.setTask("Demo [fake:fail-once]");
    for (const role of ["instructor", "coder", "auditor"] as const) {
      model.setRoleModel(role, "trio-fake", "");
    }
    expect(model.buildSubmission()).toEqual({
      cwd: "/work/repo",
      task: "Demo [fake:fail-once]",
      roles: {
        instructor: { provider: "trio-fake" },
        coder: { provider: "trio-fake" },
        auditor: { provider: "trio-fake" },
      },
    });
    model.setMaxRounds("2");
    model.setTestCommands("npm test\n\nnpm run lint");
    expect(model.buildSubmission()).toMatchObject({
      maxRounds: 2,
      testCommands: ["npm test", "npm run lint"],
    });
  });

  it("blocks a second submit while one is in flight and reports failures", () => {
    const model = openTrioForm(snapshot());
    model.setTask("Task");
    model.beginSubmit();
    expect(model.getState().canSubmit).toBe(false);
    model.failSubmit("boom");
    expect(model.getState().submitError).toBe("boom");
    expect(model.getState().canSubmit).toBe(true);
  });
});

describe("resolveRoleDisplay", () => {
  it("names the default model when none is chosen", () => {
    expect(resolveRoleDisplay({ entries: ENTRIES, provider: "trio-fake", model: "" })).toEqual({
      label: "Trio Fake · Default model",
    });
    expect(resolveRoleDisplay({ entries: ENTRIES, provider: null, model: "" })).toBeNull();
  });
});
