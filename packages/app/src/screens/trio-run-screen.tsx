import { useCallback, useMemo, useState, type ReactElement } from "react";
import { ScrollView, Text, View } from "react-native";
import { router } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import ExternalLinkIcon from "lucide-react-native/icons/square-arrow-out-up-right";
import { StyleSheet } from "react-native-unistyles";
import type {
  TrioLogEntry,
  TrioRole,
  TrioRound,
  TrioRunRecord,
} from "@getpaseo/protocol/trio/rpc-schemas";
import { BackHeader } from "@/components/headers/back-header";
import { TrioHostNotice } from "@/components/trio/trio-host-notice";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { StatusBadge } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { settingsStyles } from "@/styles/settings";
import {
  TRIO_ROLES,
  classifyTrioDiffLine,
  formatTrioExitCode,
  formatTrioNeedsUserReason,
  formatTrioPhaseLabel,
  formatTrioRoleLabel,
  formatTrioRound,
  formatTrioStatusLabel,
  newestTrioRoundsFirst,
  parsePositiveInteger,
  sortTrioDefects,
  splitTrioDiff,
  trioDefectVariant,
  trioRunActions,
  trioRunErrorTone,
  trioStatusVariant,
  type TrioDiffLineKind,
} from "@/trio/trio-format";
import { buildTrioRoute } from "@/trio/trio-routes";
import {
  useTrioDiff,
  useTrioHostGate,
  useTrioLogs,
  useTrioMutations,
  useTrioRun,
} from "@/trio/use-trio";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";

type TrioRunSection = "rounds" | "plan" | "diff" | "log";

const SECTION_OPTIONS: SegmentedControlOption<TrioRunSection>[] = [
  { value: "rounds", label: "Rounds", testID: "trio-section-rounds" },
  { value: "plan", label: "Plan", testID: "trio-section-plan" },
  { value: "diff", label: "Diff", testID: "trio-section-diff" },
  { value: "log", label: "Log", testID: "trio-section-log" },
];

function handleBack(): void {
  if (router.canGoBack()) {
    router.back();
    return;
  }
  router.replace(buildTrioRoute());
}

export function TrioRunScreen({
  serverId,
  runId,
}: {
  serverId: string;
  runId: string;
}): ReactElement {
  const isFocused = useIsFocused();
  return (
    <View style={styles.container}>
      <BackHeader title="Trio run" onBack={handleBack} />
      {isFocused ? <TrioRunContent serverId={serverId} runId={runId} /> : null}
    </View>
  );
}

function TrioRunContent({ serverId, runId }: { serverId: string; runId: string }): ReactElement {
  const gate = useTrioHostGate(serverId);
  if (gate === "ready") return <TrioRunDetail serverId={serverId} runId={runId} />;
  if (gate === "checking") {
    return (
      <View style={styles.centered}>
        <LoadingSpinner size="large" color={styles.spinner.color} />
      </View>
    );
  }
  return (
    <TrioHostNotice
      reason={gate}
      title={
        gate === "offline" ? "This run's host is not connected" : "This host does not run Trio"
      }
    />
  );
}

function TrioRunDetail({ serverId, runId }: { serverId: string; runId: string }): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const runQuery = useTrioRun(serverId, runId);
  const run = runQuery.data;
  const [section, setSection] = useState<TrioRunSection>("rounds");

  if (!run) {
    return (
      <View style={styles.centered}>
        {runQuery.isError ? (
          <>
            <Text style={styles.message}>{toErrorMessage(runQuery.error)}</Text>
            <Button variant="ghost" onPress={handleBack}>
              Back to Trio
            </Button>
          </>
        ) : (
          <LoadingSpinner size="large" color={styles.spinner.color} />
        )}
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[
        styles.scrollContent,
        isCompact ? styles.gutterCompact : styles.gutterWide,
      ]}
      keyboardShouldPersistTaps="handled"
      testID="trio-run-detail"
    >
      <TrioRunHeader serverId={serverId} run={run} />
      <TrioRunActions serverId={serverId} run={run} />
      <SegmentedControl
        value={section}
        onValueChange={setSection}
        options={SECTION_OPTIONS}
        fill={isCompact}
        testID="trio-run-sections"
      />
      {section === "rounds" ? <TrioRounds run={run} /> : null}
      {section === "plan" ? <TrioPlan plan={run.plan} /> : null}
      {section === "diff" ? <TrioDiff serverId={serverId} run={run} /> : null}
      {section === "log" ? <TrioLog serverId={serverId} run={run} /> : null}
    </ScrollView>
  );
}

function TrioRunHeader({ serverId, run }: { serverId: string; run: TrioRunRecord }) {
  const updatedAgo = useTimeAgo(new Date(run.updatedAt));
  const openWorkspace = useCallback(() => {
    if (!run.workspaceId) return;
    navigateToWorkspace({ serverId, workspaceId: run.workspaceId });
  }, [run.workspaceId, serverId]);

  return (
    <View style={styles.headerCard} testID="trio-run-header">
      <View style={styles.statusLine}>
        <StatusBadge
          label={formatTrioStatusLabel(run.status)}
          variant={trioStatusVariant(run.status)}
          testID="trio-run-status"
        />
        <Text style={styles.statusText} testID="trio-run-phase">
          {[
            run.status === "running" ? formatTrioPhaseLabel(run.phase) : null,
            formatTrioRound(run),
            `Updated ${updatedAgo}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>
      <Text style={styles.task} selectable testID="trio-run-task">
        {run.task}
      </Text>
      {run.needsUserReason ? (
        <Text style={styles.warningText} testID="trio-run-needs-user">
          {formatTrioNeedsUserReason(run.needsUserReason)}
        </Text>
      ) : null}
      {run.error ? (
        <Text
          style={trioRunErrorTone(run.status) === "notice" ? styles.noticeText : styles.errorText}
          selectable
          testID="trio-run-error"
        >
          {run.error}
        </Text>
      ) : null}
      <View style={styles.facts}>
        <Fact label="Project" value={run.cwd} />
        {run.branch ? <Fact label="Branch" value={run.branch} /> : null}
        {run.worktreePath ? <Fact label="Worktree" value={run.worktreePath} /> : null}
        {TRIO_ROLES.map((role) => (
          <Fact key={role} label={formatTrioRoleLabel(role)} value={describeRole(run, role)} />
        ))}
      </View>
      {run.workspaceId ? (
        <View style={styles.headerActions}>
          <Button
            variant="outline"
            leftIcon={ExternalLinkIcon}
            onPress={openWorkspace}
            testID="trio-open-workspace"
          >
            Open workspace
          </Button>
        </View>
      ) : null}
    </View>
  );
}

function describeRole(run: TrioRunRecord, role: TrioRole): string {
  const selection = run.roles[role];
  return selection.model ? `${selection.provider} · ${selection.model}` : selection.provider;
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={styles.factValue} selectable numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

function TrioRunActions({ serverId, run }: { serverId: string; run: TrioRunRecord }) {
  const { cancel, resume } = useTrioMutations(serverId);
  const actions = trioRunActions(run.status);
  const [feedback, setFeedback] = useState("");
  const [extraRounds, setExtraRounds] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const extraRoundsValue = parsePositiveInteger(extraRounds);
  const extraRoundsError =
    extraRounds.trim() && extraRoundsValue === null ? "Enter a whole number of at least 1" : null;
  const cancelRun = cancel.mutate;
  const resumeRun = resume.mutate;

  const handleCancel = useCallback(() => {
    void (async () => {
      const confirmed = await confirmDialog({
        title: "Cancel Trio run",
        message: "Stop this run? Its worktree and branch stay for you to inspect.",
        confirmLabel: "Cancel run",
        cancelLabel: "Keep running",
        destructive: true,
      });
      if (confirmed) cancelRun(run.id);
    })();
  }, [cancelRun, run.id]);

  const handleResume = useCallback(() => {
    const trimmed = feedback.trim();
    resumeRun(
      {
        runId: run.id,
        ...(trimmed ? { feedback: trimmed } : {}),
        ...(extraRoundsValue !== null ? { extraRounds: extraRoundsValue } : {}),
      },
      {
        onSuccess: () => {
          setFeedback("");
          setExtraRounds("");
          setResetKey((key) => key + 1);
        },
      },
    );
  }, [extraRoundsValue, feedback, resumeRun, run.id]);

  if (actions.canCancel) {
    return (
      <View style={styles.actionsRow}>
        <Button
          variant="destructive"
          onPress={handleCancel}
          loading={cancel.isPending}
          testID="trio-cancel"
        >
          Cancel run
        </Button>
        {cancel.error ? <Text style={styles.errorText}>{toErrorMessage(cancel.error)}</Text> : null}
      </View>
    );
  }

  if (!actions.canResume) return null;

  return (
    <View style={styles.resumeCard} testID="trio-resume-form">
      <Text style={styles.sectionTitle}>Resume</Text>
      <Field label="Feedback for the coder">
        <FormTextInput
          testID="trio-resume-feedback"
          accessibilityLabel="Feedback for the coder"
          initialValue=""
          resetKey={resetKey}
          onChangeText={setFeedback}
          placeholder="What should the coder fix next?"
          style={styles.multilineInput}
          multiline
          numberOfLines={3}
          textAlignVertical="top"
        />
      </Field>
      <Field label="Extra rounds" error={extraRoundsError}>
        <FormTextInput
          testID="trio-resume-extra-rounds"
          accessibilityLabel="Extra rounds"
          initialValue=""
          resetKey={resetKey}
          onChangeText={setExtraRounds}
          placeholder="1"
          keyboardType="number-pad"
        />
      </Field>
      <View style={styles.actionsRow}>
        <Button
          variant="default"
          onPress={handleResume}
          loading={resume.isPending}
          disabled={extraRoundsError !== null}
          testID="trio-resume-submit"
        >
          Resume run
        </Button>
      </View>
      {resume.error ? (
        <Text style={styles.errorText} testID="trio-resume-error">
          {toErrorMessage(resume.error)}
        </Text>
      ) : null}
    </View>
  );
}

function TrioRounds({ run }: { run: TrioRunRecord }) {
  if (run.rounds.length === 0) {
    return <Text style={styles.message}>No round has started yet.</Text>;
  }
  return (
    <View style={styles.sectionStack} testID="trio-rounds">
      {newestTrioRoundsFirst(run.rounds).map((round) => (
        <TrioRoundCard
          key={round.round}
          round={round}
          maxRounds={run.maxRounds}
          isRunning={run.status === "running"}
        />
      ))}
    </View>
  );
}

function TrioRoundCard({
  round,
  maxRounds,
  isRunning,
}: {
  round: TrioRound;
  maxRounds: number;
  isRunning: boolean;
}) {
  const defects = useMemo(() => sortTrioDefects(round.audit?.defects ?? []), [round.audit]);
  return (
    <View style={styles.roundCard} testID={`trio-round-${round.round}`}>
      <View style={styles.statusLine}>
        <Text style={styles.sectionTitle}>
          {formatTrioRound({ round: round.round, maxRounds })}
        </Text>
        {round.audit ? (
          <StatusBadge
            label={round.audit.verdict}
            variant={round.audit.verdict === "PASS" ? "success" : "error"}
            testID={`trio-round-${round.round}-verdict`}
          />
        ) : null}
      </View>
      {round.userFeedback ? (
        <Text style={styles.body} selectable>{`Your feedback: ${round.userFeedback}`}</Text>
      ) : null}
      {round.tests.length > 0 ? (
        <View style={styles.subsection}>
          <Text style={styles.factLabel}>Tests</Text>
          {round.tests.map((test) => (
            <View key={test.command} style={styles.testRow}>
              <StatusBadge
                size="xs"
                label={formatTrioExitCode(test)}
                variant={test.exitCode === 0 && !test.timedOut ? "success" : "error"}
              />
              <Text style={styles.mono} selectable numberOfLines={2}>
                {test.command}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {round.audit ? (
        <View style={styles.subsection}>
          <Text style={styles.factLabel}>Audit</Text>
          <Text style={styles.body} selectable>
            {round.audit.summary}
          </Text>
          {defects.map((defect) => (
            <View
              key={`${defect.severity}:${defect.file ?? ""}:${defect.description}`}
              style={styles.defectRow}
              testID={`trio-round-${round.round}-defect`}
            >
              <StatusBadge
                size="xs"
                label={defect.severity}
                variant={trioDefectVariant(defect.severity)}
              />
              <View style={styles.defectText}>
                <Text style={styles.body} selectable>
                  {defect.description}
                </Text>
                {defect.file ? <Text style={styles.monoMuted}>{defect.file}</Text> : null}
              </View>
            </View>
          ))}
        </View>
      ) : null}
      {round.auditError ? (
        <Text style={styles.errorText} selectable>
          {round.auditError}
        </Text>
      ) : null}
      {isRunning && !round.audit && !round.auditError && !round.finishedAt ? (
        <Text style={styles.message}>In progress</Text>
      ) : null}
    </View>
  );
}

function TrioPlan({ plan }: { plan: string | undefined }) {
  if (!plan) {
    return <Text style={styles.message}>The instructor has not written a plan yet.</Text>;
  }
  return (
    <View style={styles.codeSurface} testID="trio-plan">
      <Text style={styles.planText} selectable>
        {plan}
      </Text>
    </View>
  );
}

function TrioDiff({ serverId, run }: { serverId: string; run: TrioRunRecord }) {
  const diffQuery = useTrioDiff(serverId, run.id, run.worktreePath ? run.updatedAt : null);
  const diff = diffQuery.data;
  const split = useMemo(() => {
    const result = splitTrioDiff(diff?.diff ?? "");
    // Line numbers are the identity of a line in a fixed diff text.
    return { ...result, lines: result.lines.map((text, at) => ({ key: `L${at}`, text })) };
  }, [diff?.diff]);

  if (!run.worktreePath) {
    return <Text style={styles.message}>The worktree is not ready yet.</Text>;
  }
  if (!diff) {
    return diffQuery.isError ? (
      <Text style={styles.errorText}>{toErrorMessage(diffQuery.error)}</Text>
    ) : (
      <LoadingSpinner size="small" color={styles.spinner.color} />
    );
  }
  if (split.lines.length === 0) {
    return <Text style={styles.message}>No changes yet.</Text>;
  }
  return (
    <View style={styles.sectionStack} testID="trio-diff">
      {diff.truncated || split.hiddenLines > 0 ? (
        <Text style={styles.warningText} testID="trio-diff-truncated">
          {split.hiddenLines > 0
            ? `Showing the first ${split.lines.length} lines; ${split.hiddenLines} more are hidden. Open the workspace for the full diff.`
            : "The daemon truncated this diff. Open the workspace for the full diff."}
        </Text>
      ) : null}
      <View style={styles.codeSurface}>
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <View>
            {split.lines.map((line) => (
              <DiffLine key={line.key} line={line.text} kind={classifyTrioDiffLine(line.text)} />
            ))}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

function DiffLine({ line, kind }: { line: string; kind: TrioDiffLineKind }) {
  return (
    <Text style={[styles.diffLine, diffLineStyle(kind)]} selectable>
      {line.length > 0 ? line : " "}
    </Text>
  );
}

function TrioLog({ serverId, run }: { serverId: string; run: TrioRunRecord }) {
  const logsQuery = useTrioLogs(serverId, run.id, run.status);
  const entries = logsQuery.data?.entries;
  if (!entries) {
    return logsQuery.isError ? (
      <Text style={styles.errorText}>{toErrorMessage(logsQuery.error)}</Text>
    ) : (
      <LoadingSpinner size="small" color={styles.spinner.color} />
    );
  }
  if (entries.length === 0) {
    return <Text style={styles.message}>No log entries yet.</Text>;
  }
  return (
    <View style={[styles.codeSurface, settingsStyles.card]} testID="trio-log">
      {entries.map((entry) => (
        <LogLine key={entry.seq} entry={entry} />
      ))}
    </View>
  );
}

function LogLine({ entry }: { entry: TrioLogEntry }) {
  const time = useMemo(() => formatLogTime(entry.at), [entry.at]);
  let levelStyle = null;
  if (entry.level === "error") levelStyle = styles.logError;
  else if (entry.level === "warn") levelStyle = styles.logWarn;
  return (
    <Text style={[styles.logLine, levelStyle]} selectable>
      {`${time}  R${entry.round} ${entry.phase.padEnd(11)} ${entry.message}`}
    </Text>
  );
}

function formatLogTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return date.toLocaleTimeString(undefined, { hour12: false });
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[6],
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    gap: theme.spacing[4],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[8],
    width: "100%",
    maxWidth: 1100,
    alignSelf: "center",
  },
  gutterCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  gutterWide: {
    paddingHorizontal: theme.spacing[6],
  },
  headerCard: {
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  statusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  task: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  facts: {
    gap: theme.spacing[2],
  },
  fact: {
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  factLabel: {
    width: 88,
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  factValue: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
  },
  headerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  actionsRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  resumeCard: {
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
  },
  multilineInput: {
    minHeight: 72,
  },
  sectionStack: {
    gap: theme.spacing[3],
  },
  sectionTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  roundCard: {
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
  },
  subsection: {
    gap: theme.spacing[2],
  },
  testRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  defectRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  defectText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  body: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  mono: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
  },
  monoMuted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.code,
    fontFamily: theme.fontFamily.mono,
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  warningText: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
  noticeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  errorText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  codeSurface: {
    padding: theme.spacing[3],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
  },
  planText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
  },
  diffLine: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.code,
    lineHeight: 18,
    fontFamily: theme.fontFamily.mono,
  },
  diffFile: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  diffHunk: {
    color: theme.colors.foregroundMuted,
  },
  diffAdd: {
    color: theme.colors.diffAddition,
  },
  diffRemove: {
    color: theme.colors.diffDeletion,
  },
  diffContext: {},
  logLine: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.code,
    lineHeight: 18,
    fontFamily: theme.fontFamily.mono,
  },
  logWarn: {
    color: theme.colors.statusWarning,
  },
  logError: {
    color: theme.colors.palette.red[300],
  },
  spinner: {
    color: theme.colors.foregroundMuted,
  },
}));

// Reads the style proxies at render time; a module-scope lookup table would
// materialize them before the persisted theme loads (docs/unistyles.md).
function diffLineStyle(kind: TrioDiffLineKind) {
  switch (kind) {
    case "file":
      return styles.diffFile;
    case "hunk":
      return styles.diffHunk;
    case "add":
      return styles.diffAdd;
    case "remove":
      return styles.diffRemove;
    case "context":
      return styles.diffContext;
  }
}
