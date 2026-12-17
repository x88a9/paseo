import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type {
  TrioEffectiveConfig,
  TrioRole,
  TrioRoleOverrides,
} from "@getpaseo/protocol/trio/rpc-schemas";
import {
  buildSelectableProviderSelectorProviders,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import type { ScheduleProjectTarget } from "@/schedules/schedule-project-targets";
import { TRIO_ROLES, parsePositiveInteger, parseTrioTestCommands } from "./trio-format";

// The New Trio run form, after docs/forms.md: a plain model with commands, late data applied as
// explicit inputs, and derived state recomputed on every publish. The sheet renders state and
// dispatches intent.

export interface TrioFormDisplay {
  label: string;
}

export interface TrioFormHost {
  serverId: string;
  label: string;
}

export interface TrioFormSnapshot {
  /** Hosts that advertise `features.trio`. */
  hosts: readonly TrioFormHost[];
  defaults: {
    serverId: string | null;
    /** The active workspace's project root on that host, when there is one. */
    cwd: string;
    projectTargets: readonly ScheduleProjectTarget[];
  };
}

export interface TrioFormRoleState {
  provider: string | null;
  model: string;
  display: TrioFormDisplay | null;
  selectorProviders: ProviderSelectorProvider[];
}

export type TrioFormRoles = Record<TrioRole, TrioFormRoleState>;

export interface TrioFormProjectOption {
  id: string;
  value: string;
  label: string;
  description: string;
}

/** The trio config the form last asked for and whether it arrived. */
export type TrioFormConfigStatus =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "loaded"; projectError: string | null; globalError: string | null }
  | { kind: "error"; message: string };

export interface TrioFormRequest {
  serverId: string;
  cwd: string;
}

export interface TrioFormState {
  hosts: readonly TrioFormHost[];
  selectedServerId: string | null;
  task: string;
  /** The directory text as typed. */
  cwd: string;
  /** Bumped when the model replaces the directory text, so the input re-seeds. */
  cwdResetKey: number;
  projectOptions: TrioFormProjectOption[];
  selectedProjectOptionId: string;
  projectDisplay: TrioFormDisplay | null;
  roles: TrioFormRoles;
  maxRounds: string;
  maxRoundsError: string | null;
  testCommands: string;
  /** Bumped when config defaults replace untouched fields, so their inputs re-seed. */
  defaultsResetKey: number;
  /** What to read config and provider snapshot for: the committed directory on the host. */
  request: TrioFormRequest | null;
  configStatus: TrioFormConfigStatus;
  providerStatus: "idle" | "pending" | "loaded";
  isSubmitting: boolean;
  submitError: string | null;
  canSubmit: boolean;
}

export interface TrioStartInput {
  cwd: string;
  task: string;
  roles: TrioRoleOverrides;
  maxRounds?: number;
  testCommands?: string[];
}

export interface TrioFormModel {
  getState: () => TrioFormState;
  subscribe: (listener: () => void) => () => void;
  close: () => void;
  setHost: (serverId: string) => void;
  setTask: (task: string) => void;
  setCwd: (cwd: string) => void;
  /** Commits the typed directory: config and providers are read for it. */
  commitCwd: () => void;
  setProject: (optionId: string, display: TrioFormDisplay) => void;
  setRoleModel: (role: TrioRole, provider: string, model: string) => void;
  setMaxRounds: (value: string) => void;
  setTestCommands: (value: string) => void;
  applyHosts: (hosts: readonly TrioFormHost[]) => void;
  applyProjectTargets: (targets: readonly ScheduleProjectTarget[]) => void;
  applyProviderSnapshot: (request: TrioFormRequest, entries: ProviderSnapshotEntry[]) => void;
  applyConfig: (request: TrioFormRequest, config: TrioConfigInput) => void;
  applyConfigError: (request: TrioFormRequest, message: string) => void;
  /** The start request for the current input, or null when it cannot be submitted. */
  buildSubmission: () => TrioStartInput | null;
  beginSubmit: () => void;
  failSubmit: (message: string) => void;
}

export interface TrioConfigInput {
  config: TrioEffectiveConfig;
  projectError?: string;
  globalError?: string;
}

interface UserModified {
  roles: Record<TrioRole, boolean>;
  maxRounds: boolean;
  testCommands: boolean;
}

const EMPTY_ROLE: TrioFormRoleState = {
  provider: null,
  model: "",
  display: null,
  selectorProviders: [],
};

function emptyRoles(): TrioFormRoles {
  return { instructor: EMPTY_ROLE, coder: EMPTY_ROLE, auditor: EMPTY_ROLE };
}

function sameRequest(a: TrioFormRequest | null, b: TrioFormRequest | null): boolean {
  return a?.serverId === b?.serverId && a?.cwd === b?.cwd;
}

function buildRequest(serverId: string | null, cwd: string): TrioFormRequest | null {
  const trimmed = cwd.trim();
  if (!serverId || !trimmed) return null;
  return { serverId, cwd: trimmed };
}

function buildProjectOptions(
  targets: readonly ScheduleProjectTarget[],
  serverId: string | null,
): TrioFormProjectOption[] {
  if (!serverId) return [];
  return targets
    .filter((target) => target.serverId === serverId && target.isGit)
    .map((target) => ({
      id: target.optionId,
      value: target.optionId,
      label: target.projectName,
      description: target.cwd,
    }));
}

/** Names a role's choice: provider label, then the model's label or the provider's default. */
export function resolveRoleDisplay(input: {
  entries: readonly ProviderSnapshotEntry[];
  provider: string | null;
  model: string;
}): TrioFormDisplay | null {
  if (!input.provider) return null;
  const entry = input.entries.find((candidate) => candidate.provider === input.provider);
  const providerLabel = entry?.label ?? input.provider;
  const modelId = input.model.trim();
  if (!modelId) return { label: `${providerLabel} · Default model` };
  const model = entry?.models?.find((candidate) => candidate.id === modelId);
  return { label: `${providerLabel} · ${model?.label ?? modelId}` };
}

function deriveRoles(
  roles: TrioFormRoles,
  entries: readonly ProviderSnapshotEntry[],
): TrioFormRoles {
  const next = emptyRoles();
  for (const role of TRIO_ROLES) {
    const current = roles[role];
    next[role] = {
      ...current,
      display: resolveRoleDisplay({ entries, provider: current.provider, model: current.model }),
      selectorProviders: buildSelectableProviderSelectorProviders([...entries], {
        selectedProvider: current.provider,
      }),
    };
  }
  return next;
}

function resolveMaxRoundsError(value: string): string | null {
  if (!value.trim()) return null;
  return parsePositiveInteger(value) === null ? "Enter a whole number of at least 1" : null;
}

export function openTrioForm(snapshot: TrioFormSnapshot): TrioFormModel {
  const listeners = new Set<() => void>();
  let closed = false;
  let hosts = snapshot.hosts;
  let projectTargets = snapshot.defaults.projectTargets;
  let providerEntries: ProviderSnapshotEntry[] = [];
  const userModified: UserModified = {
    roles: { instructor: false, coder: false, auditor: false },
    maxRounds: false,
    testCommands: false,
  };

  const initialServerId =
    snapshot.defaults.serverId &&
    snapshot.hosts.some((host) => host.serverId === snapshot.defaults.serverId)
      ? snapshot.defaults.serverId
      : (snapshot.hosts[0]?.serverId ?? null);
  const initialCwd = initialServerId === snapshot.defaults.serverId ? snapshot.defaults.cwd : "";
  const initialTarget = projectTargets.find(
    (target) => target.serverId === initialServerId && target.cwd === initialCwd.trim(),
  );

  let state: TrioFormState = derive({
    hosts,
    selectedServerId: initialServerId,
    task: "",
    cwd: initialCwd,
    cwdResetKey: 0,
    projectOptions: [],
    selectedProjectOptionId: initialTarget?.optionId ?? "",
    projectDisplay: initialTarget ? { label: initialTarget.projectName } : null,
    roles: emptyRoles(),
    maxRounds: "",
    maxRoundsError: null,
    testCommands: "",
    defaultsResetKey: 0,
    request: buildRequest(initialServerId, initialCwd),
    configStatus: { kind: "idle" },
    providerStatus: "idle",
    isSubmitting: false,
    submitError: null,
    canSubmit: false,
  });
  state = withRequestStatus(state, null);

  function derive(next: TrioFormState): TrioFormState {
    const maxRoundsError = resolveMaxRoundsError(next.maxRounds);
    return {
      ...next,
      hosts,
      projectOptions: buildProjectOptions(projectTargets, next.selectedServerId),
      roles: deriveRoles(next.roles, providerEntries),
      maxRoundsError,
      canSubmit:
        !next.isSubmitting &&
        Boolean(next.selectedServerId) &&
        next.cwd.trim().length > 0 &&
        next.task.trim().length > 0 &&
        maxRoundsError === null,
    };
  }

  /** Marks config and providers pending when the request changed. */
  function withRequestStatus(next: TrioFormState, previous: TrioFormRequest | null): TrioFormState {
    if (sameRequest(previous, next.request) && previous !== null) return next;
    if (!next.request) {
      return { ...next, configStatus: { kind: "idle" }, providerStatus: "idle" };
    }
    return { ...next, configStatus: { kind: "pending" }, providerStatus: "pending" };
  }

  function publish(next: TrioFormState): void {
    if (closed) return;
    state = derive(next);
    for (const listener of listeners) listener();
  }

  function setRequest(next: TrioFormState, request: TrioFormRequest | null): TrioFormState {
    const previous = state.request;
    if (!sameRequest(previous, request)) providerEntries = [];
    return withRequestStatus(
      { ...next, request },
      sameRequest(previous, request) ? previous : null,
    );
  }

  return {
    getState: () => state,
    subscribe(listener) {
      if (closed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      closed = true;
      listeners.clear();
    },
    setHost(serverId) {
      if (closed || state.selectedServerId === serverId) return;
      publish(
        setRequest(
          {
            ...state,
            selectedServerId: serverId,
            cwd: "",
            cwdResetKey: state.cwdResetKey + 1,
            selectedProjectOptionId: "",
            projectDisplay: null,
          },
          null,
        ),
      );
    },
    setTask(task) {
      if (closed) return;
      publish({ ...state, task, submitError: null });
    },
    setCwd(cwd) {
      if (closed || state.cwd === cwd) return;
      const target = projectTargets.find(
        (candidate) =>
          candidate.serverId === state.selectedServerId && candidate.cwd === cwd.trim(),
      );
      publish({
        ...state,
        cwd,
        selectedProjectOptionId: target?.optionId ?? "",
        projectDisplay: target ? { label: target.projectName } : null,
        submitError: null,
      });
    },
    commitCwd() {
      if (closed) return;
      publish(setRequest(state, buildRequest(state.selectedServerId, state.cwd)));
    },
    setProject(optionId, display) {
      if (closed) return;
      const target = projectTargets.find((candidate) => candidate.optionId === optionId);
      if (!target) return;
      publish(
        setRequest(
          {
            ...state,
            cwd: target.cwd,
            cwdResetKey: state.cwdResetKey + 1,
            selectedProjectOptionId: optionId,
            projectDisplay: display,
            submitError: null,
          },
          buildRequest(state.selectedServerId, target.cwd),
        ),
      );
    },
    setRoleModel(role, provider, model) {
      if (closed) return;
      userModified.roles[role] = true;
      publish({
        ...state,
        roles: { ...state.roles, [role]: { ...state.roles[role], provider, model } },
      });
    },
    setMaxRounds(value) {
      if (closed) return;
      userModified.maxRounds = true;
      publish({ ...state, maxRounds: value });
    },
    setTestCommands(value) {
      if (closed) return;
      userModified.testCommands = true;
      publish({ ...state, testCommands: value });
    },
    applyHosts(nextHosts) {
      if (closed || hosts === nextHosts) return;
      hosts = nextHosts;
      publish(state);
    },
    applyProjectTargets(nextTargets) {
      if (closed || projectTargets === nextTargets) return;
      projectTargets = nextTargets;
      publish(state);
    },
    applyProviderSnapshot(request, entries) {
      if (closed || !sameRequest(state.request, request)) return;
      providerEntries = entries;
      publish({ ...state, providerStatus: "loaded" });
    },
    applyConfig(request, input) {
      if (closed || !sameRequest(state.request, request)) return;
      const roles = { ...state.roles };
      for (const role of TRIO_ROLES) {
        if (userModified.roles[role]) continue;
        const configured = input.config.roles[role];
        roles[role] = {
          ...roles[role],
          provider: configured.provider,
          model: configured.model ?? "",
        };
      }
      publish({
        ...state,
        roles,
        maxRounds: userModified.maxRounds ? state.maxRounds : String(input.config.maxRounds),
        testCommands: userModified.testCommands
          ? state.testCommands
          : input.config.testCommands.join("\n"),
        defaultsResetKey: state.defaultsResetKey + 1,
        configStatus: {
          kind: "loaded",
          projectError: input.projectError ?? null,
          globalError: input.globalError ?? null,
        },
      });
    },
    applyConfigError(request, message) {
      if (closed || !sameRequest(state.request, request)) return;
      publish({ ...state, configStatus: { kind: "error", message } });
    },
    buildSubmission() {
      if (!state.canSubmit) return null;
      const roles: TrioRoleOverrides = {};
      for (const role of TRIO_ROLES) {
        const selection = state.roles[role];
        if (!selection.provider) continue;
        const model = selection.model.trim();
        roles[role] = { provider: selection.provider, ...(model ? { model } : {}) };
      }
      const maxRounds = parsePositiveInteger(state.maxRounds);
      return {
        cwd: state.cwd.trim(),
        task: state.task.trim(),
        roles,
        ...(userModified.maxRounds && maxRounds !== null ? { maxRounds } : {}),
        ...(userModified.testCommands
          ? { testCommands: parseTrioTestCommands(state.testCommands) }
          : {}),
      };
    },
    beginSubmit() {
      if (closed) return;
      publish({ ...state, isSubmitting: true, submitError: null });
    },
    failSubmit(message) {
      if (closed) return;
      publish({ ...state, isSubmitting: false, submitError: message });
    },
  };
}
