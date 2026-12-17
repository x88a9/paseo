import { useEffect, useState, useSyncExternalStore } from "react";
import { useFetchQuery } from "@/data/query";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { toErrorMessage } from "@/utils/error-messages";
import { openTrioForm, type TrioFormModel, type TrioFormSnapshot } from "./trio-form-model";
import { useTrioConfigReader } from "./use-trio";

/** Model lifetime: constructed once per mount, late data piped in as explicit inputs. */
export function useTrioFormModel(snapshot: TrioFormSnapshot): TrioFormModel {
  const [model] = useState(() => openTrioForm(snapshot));

  useEffect(() => {
    return () => {
      model.close();
    };
  }, [model]);

  useEffect(() => {
    model.applyHosts(snapshot.hosts);
    model.applyProjectTargets(snapshot.defaults.projectTargets);
  }, [model, snapshot.hosts, snapshot.defaults.projectTargets]);

  return model;
}

export function useTrioFormState(model: TrioFormModel) {
  return useSyncExternalStore(model.subscribe, model.getState, model.getState);
}

/** Reads the effective trio config for the form's request and applies it to the model. */
export function useTrioFormConfig(model: TrioFormModel, request: TrioFormSnapshotRequest) {
  const readConfig = useTrioConfigReader();
  const query = useFetchQuery({
    queryKey: ["trio", "config", request?.serverId ?? "", request?.cwd ?? ""] as const,
    queryFn: () => {
      if (!request) throw new Error("No directory");
      return readConfig(request.serverId, request.cwd);
    },
    dataShape: "value",
    staleTimeMs: 30_000,
    enabled: Boolean(request),
    retry: false,
  });

  useEffect(() => {
    if (!request) return;
    if (query.data) {
      model.applyConfig(request, {
        config: query.data.config,
        projectError: query.data.projectError,
        globalError: query.data.globalError,
      });
    } else if (query.error) {
      model.applyConfigError(request, toErrorMessage(query.error));
    }
  }, [model, request, query.data, query.error]);
}

type TrioFormSnapshotRequest = { serverId: string; cwd: string } | null;

/** Reads the host's providers for the form's directory and applies them to the model. */
export function useTrioFormProviderSnapshot(
  model: TrioFormModel,
  request: TrioFormSnapshotRequest,
) {
  const snapshot = useProvidersSnapshot(request?.serverId ?? null, {
    cwd: request?.cwd,
    enabled: Boolean(request),
  });

  useEffect(() => {
    if (!request || !snapshot.entries) return;
    model.applyProviderSnapshot(request, snapshot.entries);
  }, [model, request, snapshot.entries]);

  return snapshot;
}
