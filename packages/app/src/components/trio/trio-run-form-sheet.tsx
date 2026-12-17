import { useCallback, useMemo, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
import type { TrioRole, TrioRunRecord } from "@getpaseo/protocol/trio/rpc-schemas";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import {
  SelectField,
  SelectFieldTrigger,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";
import { TRIO_ROLES, formatTrioRoleLabel } from "@/trio/trio-format";
import type {
  TrioFormModel,
  TrioFormRoleState,
  TrioFormSnapshot,
  TrioFormState,
} from "@/trio/trio-form-model";
import { useTrioMutations } from "@/trio/use-trio";
import {
  useTrioFormConfig,
  useTrioFormModel,
  useTrioFormProviderSnapshot,
  useTrioFormState,
} from "@/trio/use-trio-form-model";
import { toErrorMessage } from "@/utils/error-messages";

export interface TrioRunFormSheetProps {
  visible: boolean;
  snapshot: TrioFormSnapshot;
  onClose: () => void;
  onDismiss: () => void;
  onStarted: (serverId: string, run: TrioRunRecord) => void;
}

/** Mounted fresh for each open (the parent keys it), so one open never sees another's input. */
export function TrioRunFormSheet({
  visible,
  snapshot,
  onClose,
  onDismiss,
  onStarted,
}: TrioRunFormSheetProps): ReactElement {
  const model = useTrioFormModel(snapshot);
  const state = useTrioFormState(model);
  useTrioFormConfig(model, state.request);
  const providerSnapshot = useTrioFormProviderSnapshot(model, state.request);
  const { start } = useTrioMutations(state.selectedServerId ?? "");
  const startRun = start.mutateAsync;

  const handleSubmit = useCallback(async () => {
    const serverId = model.getState().selectedServerId;
    const submission = model.buildSubmission();
    if (!serverId || !submission) return;
    model.beginSubmit();
    try {
      const run = await startRun(submission);
      onStarted(serverId, run);
    } catch (error) {
      model.failSubmit(toErrorMessage(error));
    }
  }, [model, onStarted, startRun]);

  const handleSubmitPress = useCallback(() => {
    void handleSubmit();
  }, [handleSubmit]);

  const header = useMemo<SheetHeader>(() => ({ title: "New Trio run" }), []);

  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button
          style={styles.footerButton}
          variant="secondary"
          onPress={onClose}
          disabled={state.isSubmitting}
        >
          Cancel
        </Button>
        <Button
          style={styles.footerButton}
          variant="default"
          onPress={handleSubmitPress}
          disabled={!state.canSubmit}
          loading={state.isSubmitting}
          testID="trio-form-submit"
        >
          Start run
        </Button>
      </View>
    ),
    [handleSubmitPress, onClose, state.canSubmit, state.isSubmitting],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      footer={footer}
      testID="trio-form-sheet"
    >
      <TrioFormFields
        model={model}
        state={state}
        providersLoading={providerSnapshot.isLoading || providerSnapshot.isFetching}
        onRetryProvider={providerSnapshot.refresh}
        isRetryingProvider={providerSnapshot.isRefreshing}
      />
    </AdaptiveModalSheet>
  );
}

function TrioFormFields({
  model,
  state,
  providersLoading,
  onRetryProvider,
  isRetryingProvider,
}: {
  model: TrioFormModel;
  state: TrioFormState;
  providersLoading: boolean;
  onRetryProvider: (providers?: AgentProvider[]) => Promise<void>;
  isRetryingProvider: boolean;
}): ReactElement {
  const hostOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      state.hosts.map((host) => ({
        id: host.serverId,
        value: host.serverId,
        label: host.label,
        testID: `trio-host-option-${host.serverId}`,
      })),
    [state.hosts],
  );
  const selectedHostDisplay = useMemo<SelectFieldDisplay | null>(() => {
    const host = state.hosts.find((entry) => entry.serverId === state.selectedServerId);
    return host ? { label: host.label } : null;
  }, [state.hosts, state.selectedServerId]);
  const projectOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      state.projectOptions.map((option) => ({
        id: option.id,
        value: option.value,
        label: option.label,
        description: option.description,
        testID: `trio-project-option-${option.label}`,
      })),
    [state.projectOptions],
  );
  const handleSelectProject = useCallback(
    (optionId: string, display: SelectFieldDisplay) => {
      model.setProject(optionId, { label: display.label });
    },
    [model],
  );
  const configMessage = describeConfigStatus(state);

  return (
    <>
      {state.hosts.length > 1 ? (
        <SelectField
          label="Host"
          value={state.selectedServerId}
          selectedDisplay={selectedHostDisplay}
          options={hostOptions}
          onChange={model.setHost}
          placeholder="Select host"
          emptyText="No hosts with Trio"
          searchable={false}
          title="Host"
          triggerTestID="trio-host-trigger"
        />
      ) : null}

      <Field label="Task">
        <FormTextInput
          testID="trio-task-input"
          accessibilityLabel="Task"
          initialValue={state.task}
          onChangeText={model.setTask}
          placeholder="What should the coder build or fix?"
          style={styles.multilineInput}
          multiline
          numberOfLines={5}
          textAlignVertical="top"
        />
      </Field>

      {projectOptions.length > 0 ? (
        <SelectField
          label="Project"
          value={state.selectedProjectOptionId || null}
          selectedDisplay={state.projectDisplay}
          options={projectOptions}
          onChange={handleSelectProject}
          placeholder="Select project"
          emptyText="No projects found"
          searchable
          searchPlaceholder="Search projects..."
          title="Select project"
          triggerTestID="trio-project-trigger"
        />
      ) : null}

      <Field label="Directory" error={configMessage}>
        <FormTextInput
          testID="trio-cwd-input"
          accessibilityLabel="Directory"
          initialValue={state.cwd}
          resetKey={state.cwdResetKey}
          onChangeText={model.setCwd}
          onBlur={model.commitCwd}
          onSubmitEditing={model.commitCwd}
          placeholder="/path/to/git/repository"
          autoCapitalize="none"
          autoCorrect={false}
          monospace
        />
      </Field>

      {TRIO_ROLES.map((role) => (
        <TrioRoleField
          key={role}
          role={role}
          selection={state.roles[role]}
          serverId={state.selectedServerId}
          disabled={!state.request}
          isLoading={providersLoading}
          onSelect={model.setRoleModel}
          onRetryProvider={onRetryProvider}
          isRetryingProvider={isRetryingProvider}
        />
      ))}

      <Field label="Max rounds" error={state.maxRoundsError}>
        <FormTextInput
          testID="trio-max-rounds-input"
          accessibilityLabel="Max rounds"
          initialValue={state.maxRounds}
          resetKey={state.defaultsResetKey}
          onChangeText={model.setMaxRounds}
          placeholder="3"
          keyboardType="number-pad"
        />
      </Field>

      <Field label="Test commands">
        <FormTextInput
          testID="trio-test-commands-input"
          accessibilityLabel="Test commands"
          initialValue={state.testCommands}
          resetKey={state.defaultsResetKey}
          onChangeText={model.setTestCommands}
          placeholder="One command per line"
          style={styles.multilineInput}
          multiline
          numberOfLines={3}
          textAlignVertical="top"
          autoCapitalize="none"
          autoCorrect={false}
          monospace
        />
      </Field>

      {state.submitError ? (
        <Text style={styles.submitError} testID="trio-form-error">
          {state.submitError}
        </Text>
      ) : null}
    </>
  );
}

function describeConfigStatus(state: TrioFormState): string | null {
  const status = state.configStatus;
  if (status.kind === "error") return status.message;
  if (status.kind === "loaded") return status.projectError ?? status.globalError;
  return null;
}

function TrioRoleField({
  role,
  selection,
  serverId,
  disabled,
  isLoading,
  onSelect,
  onRetryProvider,
  isRetryingProvider,
}: {
  role: TrioRole;
  selection: TrioFormRoleState;
  serverId: string | null;
  disabled: boolean;
  isLoading: boolean;
  onSelect: (role: TrioRole, provider: string, model: string) => void;
  onRetryProvider: (providers?: AgentProvider[]) => Promise<void>;
  isRetryingProvider: boolean;
}): ReactElement {
  const label = formatTrioRoleLabel(role);
  const placeholder = disabled ? "Enter a directory first" : "Select provider and model";
  const handleSelect = useCallback(
    (provider: AgentProvider, modelId: string) => {
      onSelect(role, provider, modelId);
    },
    [onSelect, role],
  );
  const handleRetry = useCallback(
    (provider: AgentProvider) => {
      void onRetryProvider([provider]);
    },
    [onRetryProvider],
  );
  const renderTrigger = useCallback(
    (input: {
      disabled: boolean;
      isOpen: boolean;
      hovered: boolean;
      pressed: boolean;
    }): ReactNode => (
      <SelectFieldTrigger
        label={selection.display?.label ?? placeholder}
        isPlaceholder={!selection.provider}
        placeholder={placeholder}
        disabled={input.disabled}
        active={input.hovered || input.pressed || input.isOpen}
        testID={`trio-role-${role}-trigger`}
      />
    ),
    [placeholder, role, selection.display, selection.provider],
  );

  return (
    <Field label={label}>
      <CombinedModelSelector
        providers={selection.selectorProviders}
        selectedProvider={selection.provider ?? ""}
        selectedModel={selection.model}
        onSelect={handleSelect}
        isLoading={isLoading}
        renderTrigger={renderTrigger}
        triggerFill
        serverId={serverId}
        disabled={disabled}
        onRetryProvider={handleRetry}
        isRetryingProvider={isRetryingProvider}
      />
    </Field>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    flex: 1,
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  footerButton: {
    flex: 1,
  },
  multilineInput: {
    minHeight: 96,
  },
  submitError: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
}));
