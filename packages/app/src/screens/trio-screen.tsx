import { useCallback, useMemo, useState, type ReactElement } from "react";
import { ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import Plus from "lucide-react-native/icons/plus";
import { TrioIcon } from "@/components/trio/trio-sidebar-row";
import { StyleSheet } from "react-native-unistyles";
import type { TrioRunRecord } from "@getpaseo/protocol/trio/rpc-schemas";
import { MenuHeader } from "@/components/headers/menu-header";
import { HostFilter } from "@/components/hosts/host-filter";
import { TrioRunFormSheet } from "@/components/trio/trio-run-form-sheet";
import { TrioRunsList } from "@/components/trio/trio-runs-list";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useProjects } from "@/hooks/use-projects";
import { buildScheduleProjectTargets } from "@/schedules/schedule-project-targets";
import { useLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspace } from "@/stores/session-store-hooks/selectors";
import type { TrioFormSnapshot } from "@/trio/trio-form-model";
import { buildTrioRunRoute } from "@/trio/trio-routes";
import { useTrioHosts, useTrioRuns } from "@/trio/use-trio";
import { toErrorMessage } from "@/utils/error-messages";

interface FormState {
  mounted: boolean;
  open: boolean;
  key: number;
  snapshot: TrioFormSnapshot | null;
}

const CLOSED_FORM: FormState = { mounted: false, open: false, key: 0, snapshot: null };

export function TrioScreen(): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) {
    return <View style={styles.container} />;
  }
  return <TrioScreenContent />;
}

function TrioScreenContent(): ReactElement {
  const { trioHosts, pending } = useTrioHosts();
  const lastWorkspace = useLastWorkspaceSelection();
  const [chosenHost, setChosenHost] = useState<string | null>(null);
  const selectedServerId = useMemo(() => {
    if (chosenHost && trioHosts.some((host) => host.serverId === chosenHost)) return chosenHost;
    const lastHost = lastWorkspace?.serverId;
    if (lastHost && trioHosts.some((host) => host.serverId === lastHost)) return lastHost;
    return trioHosts[0]?.serverId ?? null;
  }, [chosenHost, lastWorkspace?.serverId, trioHosts]);

  const { projects } = useProjects();
  const projectTargets = useMemo(() => buildScheduleProjectTargets(projects), [projects]);
  const [form, setForm] = useState<FormState>(CLOSED_FORM);

  const openForm = useCallback(() => {
    const sessionState = useSessionStore.getState();
    const workspace =
      lastWorkspace && lastWorkspace.serverId === selectedServerId
        ? selectWorkspace(sessionState, lastWorkspace.serverId, lastWorkspace.workspaceId)
        : null;
    const snapshot: TrioFormSnapshot = {
      hosts: trioHosts.map((host) => ({ serverId: host.serverId, label: host.label })),
      defaults: {
        serverId: selectedServerId,
        cwd: workspace?.projectRootPath ?? "",
        projectTargets,
      },
    };
    setForm((current) => ({ mounted: true, open: true, key: current.key + 1, snapshot }));
  }, [lastWorkspace, projectTargets, selectedServerId, trioHosts]);
  const closeForm = useCallback(() => {
    setForm((current) => ({ ...current, open: false }));
  }, []);
  const dismissForm = useCallback(() => {
    setForm((current) => ({ ...current, mounted: false, open: false, snapshot: null }));
  }, []);
  const handleStarted = useCallback((serverId: string, run: TrioRunRecord) => {
    setForm((current) => ({ ...current, open: false }));
    router.push(buildTrioRunRoute(serverId, run.id));
  }, []);

  const canStart = selectedServerId !== null;
  const headerActions = useMemo(
    () =>
      canStart ? (
        <Button variant="outline" leftIcon={Plus} onPress={openForm} testID="trio-new">
          New run
        </Button>
      ) : null,
    [canStart, openForm],
  );

  return (
    <View style={styles.container}>
      <MenuHeader title="Trio" rightContent={headerActions} />
      <TrioScreenBody
        pending={pending}
        hosts={trioHosts}
        selectedServerId={selectedServerId}
        onSelectHost={setChosenHost}
        onCreate={openForm}
      />
      {form.mounted && form.snapshot ? (
        <TrioRunFormSheet
          key={form.key}
          visible={form.open}
          snapshot={form.snapshot}
          onClose={closeForm}
          onDismiss={dismissForm}
          onStarted={handleStarted}
        />
      ) : null}
    </View>
  );
}

function TrioScreenBody({
  pending,
  hosts,
  selectedServerId,
  onSelectHost,
  onCreate,
}: {
  pending: boolean;
  hosts: ReturnType<typeof useTrioHosts>["trioHosts"];
  selectedServerId: string | null;
  onSelectHost: (serverId: string) => void;
  onCreate: () => void;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const runsQuery = useTrioRuns(selectedServerId);
  const refetchRuns = runsQuery.refetch;
  const handleRetry = useCallback(() => {
    void refetchRuns();
  }, [refetchRuns]);
  const handleOpenRun = useCallback(
    (runId: string) => {
      if (selectedServerId) router.push(buildTrioRunRoute(selectedServerId, runId));
    },
    [selectedServerId],
  );

  if (!selectedServerId) {
    if (pending) {
      return (
        <View style={styles.centered}>
          <LoadingSpinner size="large" color={styles.spinner.color} />
        </View>
      );
    }
    return (
      <View style={styles.centered} testID="trio-unsupported">
        <TrioIcon size={styles.emptyIcon.width} color={styles.emptyIcon.color} />
        <Text style={styles.emptyTitle}>No connected host runs Trio</Text>
        <Text style={styles.emptyDescription}>
          Update the host to a Paseo daemon with Trio mode, then reconnect.
        </Text>
      </View>
    );
  }

  let content: ReactElement;
  if (runsQuery.data === undefined) {
    content = runsQuery.isError ? (
      <View style={styles.centered}>
        <Text style={styles.message}>{toErrorMessage(runsQuery.error)}</Text>
        <Button variant="ghost" onPress={handleRetry} testID="trio-retry">
          Try again
        </Button>
      </View>
    ) : (
      <View style={styles.centered}>
        <LoadingSpinner size="large" color={styles.spinner.color} />
      </View>
    );
  } else if (runsQuery.data.length === 0) {
    content = (
      <View style={styles.centered} testID="trio-empty">
        <TrioIcon size={styles.emptyIcon.width} color={styles.emptyIcon.color} />
        <Text style={styles.emptyTitle}>No Trio runs yet</Text>
        <Text style={styles.emptyDescription}>
          An instructor plans, a coder implements in its own worktree, and an auditor checks the
          result.
        </Text>
        <Button variant="outline" leftIcon={Plus} onPress={onCreate} testID="trio-empty-new">
          New run
        </Button>
      </View>
    );
  } else {
    content = <TrioRunsList runs={runsQuery.data} onOpenRun={handleOpenRun} />;
  }

  return (
    <View style={styles.body}>
      {hosts.length > 1 ? (
        <View
          style={[
            styles.filterRow,
            isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide,
          ]}
        >
          <HostFilter
            hosts={hosts}
            selectedHost={selectedServerId}
            onSelectHost={onSelectHost}
            includeAllHost={false}
            triggerTestID="trio-host-filter-trigger"
          />
        </View>
      ) : null}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        testID="trio-list"
      >
        {content}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  centered: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[6],
  },
  horizontalGutterCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  horizontalGutterWide: {
    paddingHorizontal: theme.spacing[6],
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: theme.spacing[4],
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  emptyDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    maxWidth: 420,
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
  emptyIcon: {
    color: theme.colors.foregroundMuted,
    width: theme.iconSize.lg,
  },
}));
