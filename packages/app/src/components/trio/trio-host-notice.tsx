import type { ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { TrioIcon } from "@/components/trio/trio-sidebar-row";

const COPY = {
  unsupported: {
    title: "No connected host runs Trio",
    description: "Update the host to a Paseo daemon with Trio mode, then reconnect.",
    testID: "trio-unsupported",
  },
  offline: {
    title: "No host connected",
    description: "Connect to a host that runs a Paseo daemon with Trio mode.",
    testID: "trio-offline",
  },
} as const;

/** Why Trio is unavailable: the host lacks `features.trio`, or no host is connected. */
export function TrioHostNotice({
  reason,
  title,
}: {
  reason: "unsupported" | "offline";
  /** Overrides the default title, e.g. when a single named host was addressed. */
  title?: string;
}): ReactElement {
  const copy = COPY[reason];
  return (
    <View style={styles.centered} testID={copy.testID}>
      <TrioIcon size={styles.icon.width} color={styles.icon.color} />
      <Text style={styles.title}>{title ?? copy.title}</Text>
      <Text style={styles.description}>{copy.description}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  centered: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[6],
  },
  icon: {
    color: theme.colors.foregroundMuted,
    width: theme.iconSize.lg,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    maxWidth: 420,
  },
}));
