import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  TrioRunRecord,
  TrioRunStatus,
  TrioRunSummary,
} from "@getpaseo/protocol/trio/rpc-schemas";
import { useFetchQuery } from "@/data/query";
import { useHostFeatureAvailability, useHostFeatureAvailabilityMap } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import type { HostProfile } from "@/types/host-connection";
import { useSessionStore } from "@/stores/session-store";
import {
  TRIO_ACTIVE_POLL_MS,
  TRIO_HOST_GRACE_MS,
  mergeTrioLogs,
  resolveTrioHostGate,
  type TrioHostGate,
  sortTrioRuns,
  type TrioLogsData,
  trioListPollInterval,
  trioRunPollInterval,
} from "./trio-format";
import type { TrioStartInput } from "./trio-form-model";

const TRIO_QUERY_ROOT = "trio" as const;

export function trioRunsQueryKey(serverId: string) {
  return [TRIO_QUERY_ROOT, "runs", serverId] as const;
}

export function trioRunQueryKey(serverId: string, runId: string) {
  return [TRIO_QUERY_ROOT, "run", serverId, runId] as const;
}

function trioLogsQueryKey(serverId: string, runId: string) {
  return [TRIO_QUERY_ROOT, "logs", serverId, runId] as const;
}

export interface TrioHostsState {
  /** Hosts whose daemon advertises `features.trio`. */
  trioHosts: HostProfile[];
  /** Why Trio is or is not available across the saved hosts. */
  gate: TrioHostGate;
}

function useTrioHostAvailability(): {
  hosts: HostProfile[];
  availability: ReadonlyMap<string, boolean | null>;
} {
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const availability = useHostFeatureAvailabilityMap(serverIds, "trio");
  return { hosts, availability };
}

/** False until TRIO_HOST_GRACE_MS after mount; offline hosts get that long to report. */
export function useTrioHostGraceElapsed(): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setElapsed(true), TRIO_HOST_GRACE_MS);
    return () => clearTimeout(timer);
  }, []);
  return elapsed;
}

/** Which hosts can run Trio. Gate once on `server_info.features.trio`; no fallback. */
export function useTrioHosts(): TrioHostsState {
  const { hosts, availability } = useTrioHostAvailability();
  const graceElapsed = useTrioHostGraceElapsed();
  return useMemo(() => {
    const trioHosts = hosts.filter((host) => availability.get(host.serverId) === true);
    const values = hosts.map((host) => availability.get(host.serverId) ?? null);
    return { trioHosts, gate: resolveTrioHostGate(values, graceElapsed) };
  }, [availability, graceElapsed, hosts]);
}

/** The Trio gate for one host, for screens that address a host directly. */
export function useTrioHostGate(serverId: string): TrioHostGate {
  const availability = useHostFeatureAvailability(serverId, "trio");
  const graceElapsed = useTrioHostGraceElapsed();
  return resolveTrioHostGate([availability], graceElapsed);
}

/** The sidebar shows Trio only when a connected host supports it. */
export function useTrioAvailable(): boolean {
  const { hosts, availability } = useTrioHostAvailability();
  return hosts.some((host) => availability.get(host.serverId) === true);
}

function useTrioClient(serverId: string): DaemonClient | null {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  return client && isConnected ? client : null;
}

function requireClient(serverId: string): DaemonClient {
  const client = useSessionStore.getState().sessions[serverId]?.client ?? null;
  if (!client) throw new Error("The host is not connected");
  return client;
}

export function useTrioRuns(serverId: string | null) {
  const client = useTrioClient(serverId ?? "");
  const query = useFetchQuery({
    queryKey: trioRunsQueryKey(serverId ?? ""),
    queryFn: async (): Promise<TrioRunSummary[]> => {
      if (!client) throw new Error("The host is not connected");
      const payload = await client.trioListRuns({});
      return sortTrioRuns(payload.runs);
    },
    dataShape: "list",
    staleTimeMs: 1_000,
    enabled: Boolean(serverId && client),
    refetchInterval: (current) => trioListPollInterval(current.state.data ?? []),
  });
  return query;
}

export function useTrioRun(serverId: string, runId: string) {
  const client = useTrioClient(serverId);
  return useFetchQuery({
    queryKey: trioRunQueryKey(serverId, runId),
    queryFn: async (): Promise<TrioRunRecord> => {
      if (!client) throw new Error("The host is not connected");
      const payload = await client.trioGetRun({ runId });
      return payload.run;
    },
    dataShape: "value",
    staleTimeMs: 1_000,
    enabled: Boolean(client),
    refetchInterval: (current) => trioRunPollInterval(current.state.data?.status),
  });
}

/** The run's diff, read again whenever the run record changes. */
export function useTrioDiff(serverId: string, runId: string, revision: string | null) {
  const client = useTrioClient(serverId);
  return useFetchQuery({
    queryKey: [TRIO_QUERY_ROOT, "diff", serverId, runId, revision ?? ""] as const,
    queryFn: async () => {
      if (!client) throw new Error("The host is not connected");
      return client.trioGetDiff({ runId });
    },
    dataShape: "value",
    staleTimeMs: 60_000,
    enabled: Boolean(client && revision),
  });
}

/** Appends entries after the cached `nextSeq`, so each poll reads only what is new. */
async function fetchTrioLogsIncrement(input: {
  client: DaemonClient;
  queryClient: QueryClient;
  serverId: string;
  runId: string;
}): Promise<TrioLogsData> {
  const key = trioLogsQueryKey(input.serverId, input.runId);
  const previous = input.queryClient.getQueryData<TrioLogsData>(key);
  const afterSeq = previous?.nextSeq ?? 0;
  const payload = await input.client.trioGetLogs({ runId: input.runId, afterSeq });
  return mergeTrioLogs(previous, payload);
}

export function useTrioLogs(serverId: string, runId: string, status: TrioRunStatus | undefined) {
  const client = useTrioClient(serverId);
  const queryClient = useQueryClient();
  return useFetchQuery({
    queryKey: trioLogsQueryKey(serverId, runId),
    queryFn: () => {
      if (!client) throw new Error("The host is not connected");
      return fetchTrioLogsIncrement({ client, queryClient, serverId, runId });
    },
    dataShape: "value",
    staleTimeMs: 1_000,
    enabled: Boolean(client && status),
    refetchInterval: status === "running" ? TRIO_ACTIVE_POLL_MS : false,
  });
}

export function useTrioConfigReader() {
  return useCallback(async (serverId: string, cwd: string) => {
    return requireClient(serverId).trioGetConfig({ cwd });
  }, []);
}

export function useTrioMutations(serverId: string) {
  const queryClient = useQueryClient();

  const storeRun = useCallback(
    (run: TrioRunRecord) => {
      queryClient.setQueryData(trioRunQueryKey(serverId, run.id), run);
      void queryClient.invalidateQueries({ queryKey: trioRunsQueryKey(serverId) });
      void queryClient.invalidateQueries({ queryKey: trioLogsQueryKey(serverId, run.id) });
    },
    [queryClient, serverId],
  );

  const start = useMutation({
    mutationFn: async (input: TrioStartInput) => {
      const payload = await requireClient(serverId).trioStartRun(input);
      return payload.run;
    },
    onSuccess: storeRun,
  });

  const cancel = useMutation({
    mutationFn: async (runId: string) => {
      const payload = await requireClient(serverId).trioCancelRun({ runId });
      return payload.run;
    },
    onSuccess: storeRun,
  });

  const resume = useMutation({
    mutationFn: async (input: { runId: string; feedback?: string; extraRounds?: number }) => {
      const payload = await requireClient(serverId).trioResumeRun(input);
      return payload.run;
    },
    onSuccess: storeRun,
  });

  return { start, cancel, resume };
}
