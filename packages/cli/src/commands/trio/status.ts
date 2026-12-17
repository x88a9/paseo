import type { Command } from "commander";
import type { TrioRunRecord, TrioRunSummary } from "@getpaseo/protocol/trio/rpc-schemas";
import type { OutputSchema, SingleResult } from "../../output/index.js";
import { renderRunFull } from "./render.js";
import {
  cliName,
  connectTrioClient,
  fetchRun,
  toRunSummaryRow,
  type TrioCommandOptions,
} from "./shared.js";

/** `status` shows either the list of runs or one run, so both travel in one result type. */
export interface TrioStatusView {
  kind: "list" | "detail";
  runs: TrioRunSummary[];
  run?: TrioRunRecord;
}

const LIST_COLUMNS = [
  ["RUN ID", "id"],
  ["STATUS", "status"],
  ["PHASE", "phase"],
  ["ROUND", "round"],
  ["VERDICT", "verdict"],
  ["TASK", "task"],
  ["AGE", "age"],
] as const;

export function renderRunTable(runs: TrioRunSummary[]): string {
  if (runs.length === 0) return `No trio runs yet. Start one with: ${cliName()} trio run "<task>"`;
  const rows = runs.map(toRunSummaryRow);
  const widths = LIST_COLUMNS.map(([header, key]) =>
    Math.max(header.length, ...rows.map((row) => row[key].length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, index) => cell.padEnd(widths[index]!))
      .join("  ")
      .trimEnd();
  return [
    line(LIST_COLUMNS.map(([header]) => header)),
    ...rows.map((row) => line(LIST_COLUMNS.map(([, key]) => row[key]))),
  ].join("\n");
}

export const trioStatusSchema: OutputSchema<TrioStatusView> = {
  idField: (view) => (view.run ? view.run.id : view.runs.map((r) => r.id).join("\n")),
  columns: [{ header: "KIND", field: "kind" }],
  renderHuman: (result) => {
    if (result.type !== "single") return "";
    const view = result.data;
    return view.run ? renderRunFull(view.run) : renderRunTable(view.runs);
  },
  serialize: (view) => view.run ?? view.runs,
};

export async function runTrioStatusCommand(
  runId: string | undefined,
  options: TrioCommandOptions,
  _command: Command,
): Promise<SingleResult<TrioStatusView>> {
  const client = await connectTrioClient(options.daemonTarget);
  try {
    if (runId) {
      const run = await fetchRun(client, runId);
      return { type: "single", data: { kind: "detail", runs: [], run }, schema: trioStatusSchema };
    }
    const { runs } = await client.trioListRuns();
    return { type: "single", data: { kind: "list", runs }, schema: trioStatusSchema };
  } finally {
    await client.close().catch(() => {});
  }
}
