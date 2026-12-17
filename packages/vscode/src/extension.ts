import * as vscode from "vscode";
import {
  buildCancelArgs,
  buildDiffArgs,
  buildDoctorArgs,
  buildListArgs,
  buildLogsArgs,
  buildResumeArgs,
  buildRunArgs,
  buildStatusArgs,
  canResume,
  CliError,
  describeRun,
  formatLogEntry,
  hasRunning,
  parseDiff,
  parseLogLines,
  parseRun,
  parseRunList,
  runCli,
  runDoctor,
  runJson,
  statusBarText,
  statusIconId,
  type CliSettings,
  type DoctorReport,
  type RunRecord,
  type RunSummary,
} from "./trio-cli";

type TreeNode =
  | { kind: "run"; run: RunSummary }
  | { kind: "info"; label: string; description?: string; icon: string; tooltip?: string };

interface RunTarget {
  run?: RunSummary;
  id?: string;
}

function readSettings(): CliSettings {
  const config = vscode.workspace.getConfiguration("paseoTrio");
  return { cliPath: config.get<string>("cliPath", ""), host: config.get<string>("host", "") };
}

function workspaceCwd(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

async function offerCopyStartCommand(message: string): Promise<void> {
  const choice = await vscode.window.showErrorMessage(message, "Copy start command");
  if (choice) await vscode.env.clipboard.writeText("paseo-trio daemon start");
}

function showCliError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof CliError && error.kind === "daemon_not_running") {
    void offerCopyStartCommand(message);
    return;
  }
  void vscode.window.showErrorMessage(`Paseo Trio: ${message}`);
}

class RunsProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly changed = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  runs: RunSummary[] = [];
  error: string | undefined;
  private details = new Map<string, RunRecord>();

  setData(runs: RunSummary[], details: Map<string, RunRecord>): void {
    this.runs = runs;
    this.details = details;
    this.error = undefined;
    this.changed.fire(undefined);
  }

  setError(message: string): void {
    this.error = message;
    this.runs = [];
    this.changed.fire(undefined);
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    if (node.kind === "info") {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
      item.description = node.description;
      item.tooltip = node.tooltip ?? node.label;
      item.iconPath = new vscode.ThemeIcon(node.icon);
      return item;
    }
    const { run } = node;
    const label = run.task.replace(/\s+/g, " ").slice(0, 60);
    const hasChildren = this.childrenOf(run).length > 0;
    const item = new vscode.TreeItem(
      label,
      hasChildren
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    item.id = run.id;
    item.description = describeRun(run);
    item.iconPath = new vscode.ThemeIcon(statusIconId(run));
    item.contextValue = `run.${run.status}`;
    item.tooltip = new vscode.MarkdownString(
      `**${run.id}**  \n${run.task}  \nBranch: ${run.branch ?? "-"}  \n${describeRun(run)}`,
    );
    return item;
  }

  getChildren(node?: TreeNode): TreeNode[] {
    if (!node) {
      if (this.error) {
        return [{ kind: "info", label: this.error, icon: "warning", tooltip: this.error }];
      }
      if (this.runs.length === 0) {
        return [{ kind: "info", label: "No runs yet. Use Start Run.", icon: "info" }];
      }
      return this.runs.map((run) => ({ kind: "run", run }));
    }
    return node.kind === "run" ? this.childrenOf(node.run) : [];
  }

  private childrenOf(run: RunSummary): TreeNode[] {
    const record = this.details.get(run.id);
    if (!record) return [];
    const nodes: TreeNode[] = [];
    if (run.error) {
      nodes.push({ kind: "info", label: run.error, icon: "error", tooltip: run.error });
    }
    const audited = record.rounds.findLast((round) => round.audit);
    if (audited?.audit) {
      for (const defect of audited.audit.defects) {
        nodes.push({
          kind: "info",
          label: defect.description.replace(/\s+/g, " "),
          description: [defect.severity, defect.file].filter(Boolean).join(" "),
          icon: defect.severity === "blocker" ? "error" : "warning",
          tooltip: `${defect.severity}${defect.file ? ` (${defect.file})` : ""}: ${defect.description}`,
        });
      }
    }
    const last = record.rounds[record.rounds.length - 1];
    if (last?.auditError) {
      nodes.push({
        kind: "info",
        label: `Audit invalid: ${last.auditError}`,
        icon: "warning",
        tooltip: last.auditError,
      });
    }
    return nodes;
  }
}

class TrioController implements vscode.Disposable {
  readonly provider = new RunsProvider();
  private readonly statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    50,
  );
  private readonly logChannel = vscode.window.createOutputChannel("Paseo Trio Log");
  private readonly doctorChannel = vscode.window.createOutputChannel("Paseo Trio Doctor");
  private timer: NodeJS.Timeout | undefined;
  private refreshing = false;
  private selectedId: string | undefined;
  private followers = new Map<string, { cancelled: boolean }>();
  private disposed = false;

  constructor() {
    this.statusBar.command = "paseoTrio.refresh";
    this.statusBar.text = "Trio: ...";
    this.statusBar.show();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const follower of this.followers.values()) follower.cancelled = true;
    this.statusBar.dispose();
    this.logChannel.dispose();
    this.doctorChannel.dispose();
  }

  async refresh(): Promise<void> {
    if (this.refreshing || this.disposed) return;
    this.refreshing = true;
    try {
      const settings = readSettings();
      const runs = await runJson(settings, buildListArgs(settings), parseRunList);
      const details = new Map<string, RunRecord>();
      // Defects need the detail view; load it for runs that can have an audit.
      await Promise.all(
        runs.slice(0, 20).map(async (run) => {
          try {
            details.set(
              run.id,
              await runJson(settings, buildStatusArgs(run.id, settings), parseRun),
            );
          } catch {
            // The list is still useful when one detail call fails.
          }
        }),
      );
      this.provider.setData(runs, details);
      this.statusBar.text = statusBarText(runs, this.selectedId);
      this.statusBar.tooltip = "Paseo Trio. Click to refresh.";
      this.statusBar.backgroundColor = undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.provider.setError(message);
      this.statusBar.text = "Trio: not connected";
      this.statusBar.tooltip = message;
    } finally {
      this.refreshing = false;
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed || !hasRunning(this.provider.runs)) return;
    const seconds = vscode.workspace
      .getConfiguration("paseoTrio")
      .get<number>("pollIntervalSeconds", 3);
    this.timer = setTimeout(() => void this.refresh(), Math.max(1, seconds) * 1000);
  }

  private async pickRun(target: RunTarget | undefined, filter?: (run: RunSummary) => boolean) {
    const fromTree = target && "run" in target ? target.run : undefined;
    if (fromTree) return fromTree;
    const candidates = this.provider.runs.filter(filter ?? (() => true));
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage("Paseo Trio: no matching run.");
      return undefined;
    }
    if (candidates.length === 1) return candidates[0];
    const picked = await vscode.window.showQuickPick(
      candidates.map((run) => ({
        label: run.task.replace(/\s+/g, " ").slice(0, 70),
        description: `${run.id}  ${describeRun(run)}`,
        run,
      })),
      { placeHolder: "Select a trio run" },
    );
    return picked?.run;
  }

  async startRun(): Promise<void> {
    const cwd = workspaceCwd();
    if (!cwd) {
      void vscode.window.showErrorMessage("Paseo Trio: open a folder with a git repository first.");
      return;
    }
    const task = await vscode.window.showInputBox({
      title: "Paseo Trio: Start Run",
      prompt: "What should the coder build?",
      ignoreFocusOut: true,
    });
    if (!task?.trim()) return;
    const config = vscode.workspace.getConfiguration("paseoTrio");
    const settings = readSettings();
    const testCommands = config.get<string[]>("testCommands", []);
    const maxRounds = config.get<number>("maxRounds", 0);
    try {
      const run = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Starting trio run..." },
        () =>
          runJson(
            settings,
            buildRunArgs(
              {
                task,
                cwd,
                instructor: config.get<string>("roles.instructor", ""),
                coder: config.get<string>("roles.coder", ""),
                auditor: config.get<string>("roles.auditor", ""),
                maxRounds,
                testCommands,
              },
              settings,
            ),
            parseRun,
          ),
      );
      this.selectedId = run.id;
      void vscode.window.showInformationMessage(`Trio run ${run.id} started.`);
      await this.refresh();
    } catch (error) {
      showCliError(error);
    }
  }

  async showLog(target?: RunTarget): Promise<void> {
    const run = await this.pickRun(target);
    if (!run) return;
    this.selectedId = run.id;
    const existing = this.followers.get(run.id);
    if (existing) existing.cancelled = true;
    const follower = { cancelled: false };
    this.followers.set(run.id, follower);
    this.logChannel.clear();
    this.logChannel.appendLine(`Log of trio run ${run.id}: ${run.task}`);
    this.logChannel.show(true);
    const settings = readSettings();
    let afterSeq = 0;
    try {
      // The CLI has no --after flag, so each poll re-reads the log and prints only new entries.
      for (;;) {
        afterSeq = await this.printNewLogEntries(settings, run.id, afterSeq);
        if (follower.cancelled || this.disposed) return;
        const current = await runJson(settings, buildStatusArgs(run.id, settings), parseRun);
        if (current.status !== "running") {
          await this.printNewLogEntries(settings, run.id, afterSeq);
          this.logChannel.appendLine(`-- run ${current.status} --`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (follower.cancelled || this.disposed) return;
      }
    } catch (error) {
      this.logChannel.appendLine(error instanceof Error ? error.message : String(error));
      showCliError(error);
    } finally {
      if (this.followers.get(run.id) === follower) this.followers.delete(run.id);
    }
  }

  private async printNewLogEntries(
    settings: CliSettings,
    runId: string,
    afterSeq: number,
  ): Promise<number> {
    const { stdout } = await runCli(settings, buildLogsArgs(runId, settings));
    let last = afterSeq;
    for (const entry of parseLogLines(stdout)) {
      if (entry.seq > last) {
        this.logChannel.appendLine(formatLogEntry(entry));
        last = entry.seq;
      }
    }
    return last;
  }

  async openDiff(target?: RunTarget): Promise<void> {
    const run = await this.pickRun(target);
    if (!run) return;
    const settings = readSettings();
    try {
      const result = await runJson(settings, buildDiffArgs(run.id, settings), parseDiff);
      const header = `# Run ${run.id}${result.branch ? ` (${result.branch})` : ""}${
        result.truncated ? " - diff truncated" : ""
      }\n`;
      const content = result.diff ? result.diff : "# No changes yet.\n";
      const document = await vscode.workspace.openTextDocument({
        language: "diff",
        content: `${header}${content}`,
      });
      await vscode.window.showTextDocument(document, { preview: false });
    } catch (error) {
      showCliError(error);
    }
  }

  async cancelRun(target?: RunTarget): Promise<void> {
    const run = await this.pickRun(target, (candidate) => candidate.status === "running");
    if (!run) return;
    const settings = readSettings();
    try {
      await runCli(settings, buildCancelArgs(run.id, settings));
      void vscode.window.showInformationMessage(`Trio run ${run.id} canceled.`);
      await this.refresh();
    } catch (error) {
      showCliError(error);
    }
  }

  async sendFeedback(target?: RunTarget): Promise<void> {
    const run = await this.pickRun(target, (candidate) => canResume(candidate));
    if (!run) return;
    const feedback = await vscode.window.showInputBox({
      title: `Paseo Trio: feedback for run ${run.id}`,
      prompt: "What should the coder change in the next round? Leave empty to continue as is.",
      ignoreFocusOut: true,
    });
    if (feedback === undefined) return;
    const settings = readSettings();
    const extraRounds = run.needsUserReason === "max_rounds" ? 2 : undefined;
    try {
      await runCli(settings, buildResumeArgs({ runId: run.id, feedback, extraRounds }, settings));
      void vscode.window.showInformationMessage(`Trio run ${run.id} resumed.`);
      this.selectedId = run.id;
      await this.refresh();
    } catch (error) {
      showCliError(error);
    }
  }

  async doctor(): Promise<void> {
    const settings = readSettings();
    this.doctorChannel.clear();
    this.doctorChannel.show(true);
    this.doctorChannel.appendLine("Running paseo-trio trio doctor ...");
    try {
      this.writeDoctor(await runDoctor(settings, buildDoctorArgs(workspaceCwd(), settings)));
    } catch (error) {
      this.doctorChannel.appendLine(error instanceof Error ? error.message : String(error));
      showCliError(error);
    }
  }

  private writeDoctor(report: DoctorReport): void {
    const marks = { ok: "OK  ", warn: "WARN", fail: "FAIL" } as const;
    if (report.partial) {
      this.doctorChannel.appendLine("PARTIAL: the daemon was not checked, only this machine.");
    }
    for (const check of report.checks) {
      this.doctorChannel.appendLine(`[${marks[check.status]}] ${check.label}: ${check.detail}`);
      if (check.fix) this.doctorChannel.appendLine(`       Fix: ${check.fix}`);
    }
    this.doctorChannel.appendLine(report.ok ? "All checks passed." : "Some checks failed.");
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const controller = new TrioController();
  const tree = vscode.window.createTreeView("paseoTrio.runs", {
    treeDataProvider: controller.provider,
  });
  const command = (id: string, handler: (arg?: TreeNode) => Promise<void>) =>
    vscode.commands.registerCommand(id, (arg?: TreeNode) =>
      handler(arg && arg.kind === "run" ? arg : undefined),
    );
  context.subscriptions.push(
    controller,
    tree,
    command("paseoTrio.startRun", () => controller.startRun()),
    command("paseoTrio.refresh", () => controller.refresh()),
    command("paseoTrio.showLog", (node) => controller.showLog(node as RunTarget | undefined)),
    command("paseoTrio.openDiff", (node) => controller.openDiff(node as RunTarget | undefined)),
    command("paseoTrio.cancelRun", (node) => controller.cancelRun(node as RunTarget | undefined)),
    command("paseoTrio.sendFeedback", (node) =>
      controller.sendFeedback(node as RunTarget | undefined),
    ),
    command("paseoTrio.doctor", () => controller.doctor()),
    tree.onDidChangeVisibility((event) => {
      if (event.visible) void controller.refresh();
    }),
  );
  void controller.refresh();
}

export function deactivate(): void {}
