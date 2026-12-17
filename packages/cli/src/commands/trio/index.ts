import { Command } from "commander";
import { withOutput } from "../../output/index.js";
import { addJsonAndDaemonHostOptions, collectMultiple } from "../../utils/command-options.js";
import { runTrioCancelCommand, runTrioDiffCommand, runTrioResumeCommand } from "./actions.js";
import { runTrioDoctorCommand } from "./doctor.js";
import { runTrioLogsCommand } from "./logs.js";
import { runTrioRunCommand } from "./run.js";
import { runTrioStatusCommand } from "./status.js";
import { withStreamingOutput } from "./shared.js";

export function createTrioCommand(): Command {
  const trio = new Command("trio").description(
    "Run instructor, coder and auditor agents in a loop until the audit passes",
  );

  addJsonAndDaemonHostOptions(
    trio
      .command("run")
      .description("Start a trio run in its own git worktree (nothing is merged)")
      .argument("<task>", "What the coder should build")
      .option("--cwd <dir>", "Git repository to work on (default: current directory)")
      .option("--instructor <provider[/model]>", "Instructor, e.g. claude/claude-fable-5-2")
      .option("--coder <provider[/model]>", "Coder, e.g. opencode/openrouter/deepseek/<model>")
      .option("--auditor <provider[/model]>", "Auditor, e.g. claude/claude-opus-5-5")
      .option("--max-rounds <n>", "Audit rounds before the run asks you")
      .option(
        "--test <command>",
        "Test command to run each round (repeatable)",
        collectMultiple,
        [],
      )
      .option("--base <ref>", "Git ref to branch the worktree from (default: HEAD)")
      .option("--wait", "Wait for the run to finish. Exit code: 0 passed, 2 needs you, 1 otherwise")
      .option("--follow", "Stream the run log to stderr while waiting (implies --wait)"),
  ).action(withOutput(runTrioRunCommand));

  addJsonAndDaemonHostOptions(
    trio
      .command("status")
      .description("List trio runs, or show one run in detail")
      .argument("[runId]", "Run ID"),
  ).action(withOutput(runTrioStatusCommand));

  addJsonAndDaemonHostOptions(
    trio
      .command("logs")
      .description("Show the log of a run")
      .argument("<runId>", "Run ID")
      .option("-f, --follow", "Keep streaming until the run finishes"),
  ).action(withStreamingOutput(runTrioLogsCommand));

  addJsonAndDaemonHostOptions(
    trio.command("diff").description("Show the changes of a run").argument("<runId>", "Run ID"),
  ).action(withOutput(runTrioDiffCommand));

  addJsonAndDaemonHostOptions(
    trio.command("cancel").description("Cancel a running run").argument("<runId>", "Run ID"),
  ).action(withOutput(runTrioCancelCommand));

  addJsonAndDaemonHostOptions(
    trio
      .command("resume")
      .description("Continue a run that needs you, optionally with feedback or more rounds")
      .argument("<runId>", "Run ID")
      .option("--feedback <text>", "Instructions for the coder's next round")
      .option("--extra-rounds <n>", "Rounds to add to the limit"),
  ).action(withOutput(runTrioResumeCommand));

  addJsonAndDaemonHostOptions(
    trio
      .command("doctor")
      .description("Check Claude Code, OpenCode, logins, models and git for trio runs")
      .option("--cwd <dir>", "Also check this repository and its trio config"),
  ).action(withOutput(runTrioDoctorCommand));

  return trio;
}
