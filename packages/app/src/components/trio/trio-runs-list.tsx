import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { TrioRunSummary } from "@getpaseo/protocol/trio/rpc-schemas";
import { createCardRowGeometry } from "@/components/ui/control-geometry";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StatusBadge } from "@/components/ui/status-badge";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { settingsStyles } from "@/styles/settings";
import {
  formatTrioPhaseLabel,
  formatTrioRound,
  formatTrioStatusLabel,
  formatTrioTaskExcerpt,
  trioProjectName,
  trioStatusVariant,
} from "@/trio/trio-format";

interface TrioRunsListProps {
  runs: readonly TrioRunSummary[];
  onOpenRun: (runId: string) => void;
}

/** Every run on the host, newest first, as one settings-style card of rows. */
export function TrioRunsList({ runs, onOpenRun }: TrioRunsListProps): ReactElement {
  const isCompact = useIsCompactFormFactor();
  return (
    <View
      style={isCompact ? styles.listContentCompact : styles.listContentWide}
      testID="trio-runs-list"
    >
      <View style={settingsStyles.card}>
        {runs.map((run, index) => (
          <TrioRunRow key={run.id} run={run} isFirst={index === 0} onOpenRun={onOpenRun} />
        ))}
      </View>
    </View>
  );
}

function buildMeta(input: { run: TrioRunSummary; updatedAgo: string }): string {
  const { run } = input;
  const parts = [
    trioProjectName(run.cwd),
    run.status === "running" ? formatTrioPhaseLabel(run.phase) : null,
    formatTrioRound(run),
    run.lastVerdict ? `Last audit ${run.lastVerdict}` : null,
    `Updated ${input.updatedAgo}`,
  ];
  return parts.filter((part): part is string => Boolean(part)).join(" · ");
}

function TrioRunRow({
  run,
  isFirst,
  onOpenRun,
}: {
  run: TrioRunSummary;
  isFirst: boolean;
  onOpenRun: (runId: string) => void;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const [isHovered, setIsHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setIsHovered(true), []);
  const handlePointerLeave = useCallback(() => setIsHovered(false), []);
  const handlePress = useCallback(() => onOpenRun(run.id), [onOpenRun, run.id]);
  const updatedAgo = useTimeAgo(new Date(run.updatedAt));
  const meta = useMemo(() => buildMeta({ run, updatedAgo }), [run, updatedAgo]);

  const rowStyle = useMemo(
    () => [
      styles.row,
      !isFirst && settingsStyles.rowBorder,
      isHovered && !isCompact && styles.rowHovered,
    ],
    [isFirst, isHovered, isCompact],
  );

  return (
    <View
      style={styles.rowContainer}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <PressHighlight
        style={rowStyle}
        highlightStyle={styles.rowPressed}
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityLabel={`Open Trio run ${formatTrioTaskExcerpt(run.task, 60)}`}
        testID={`trio-run-row-${run.id}`}
      >
        <View style={styles.textGroup}>
          <Text style={styles.title} numberOfLines={isCompact ? 2 : 1}>
            {formatTrioTaskExcerpt(run.task)}
          </Text>
          <Text style={styles.meta} numberOfLines={isCompact ? 2 : 1}>
            {meta}
          </Text>
        </View>
        <StatusBadge
          label={formatTrioStatusLabel(run.status)}
          variant={trioStatusVariant(run.status)}
          testID={`trio-run-status-${run.id}`}
        />
      </PressHighlight>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  listContentCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  listContentWide: {
    paddingHorizontal: theme.spacing[6],
  },
  rowContainer: {
    position: "relative",
  },
  row: {
    ...createCardRowGeometry(theme),
    gap: theme.spacing[3],
  },
  rowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface3,
  },
  textGroup: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
}));
