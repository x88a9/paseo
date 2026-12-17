import type { Command } from "commander";
import type { TrioRunRecord } from "@getpaseo/protocol/trio/rpc-schemas";
import type { OutputSchema, SingleResult } from "../../output/index.js";
import { parsePositiveInteger } from "./parse.js";
import { trioRunSchema } from "./render.js";
import { connectTrioClient, type TrioCommandOptions } from "./shared.js";

export interface TrioDiffRow {
  runId: string;
  branch: string | null;
  baseRef: string | null;
  truncated: boolean;
  diff: string;
}

export const trioDiffSchema: OutputSchema<TrioDiffRow> = {
  idField: "runId",
  columns: [{ header: "RUN ID", field: "runId" }],
  renderHuman: (result) => {
    if (result.type !== "single") return "";
    const { diff, truncated } = result.data;
    if (!diff) return "(no changes yet)";
    return truncated ? `${diff}\n[diff truncated]` : diff.replace(/\n$/, "");
  },
};

export async function runTrioDiffCommand(
  runId: string,
  options: TrioCommandOptions,
  _command: Command,
): Promise<SingleResult<TrioDiffRow>> {
  const client = await connectTrioClient(options.daemonTarget);
  try {
    const payload = await client.trioGetDiff({ runId });
    return {
      type: "single",
      data: {
        runId,
        branch: payload.branch ?? null,
        baseRef: payload.baseRef ?? null,
        truncated: payload.truncated,
        diff: payload.diff,
      },
      schema: trioDiffSchema,
    };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function runTrioCancelCommand(
  runId: string,
  options: TrioCommandOptions,
  _command: Command,
): Promise<SingleResult<TrioRunRecord>> {
  const client = await connectTrioClient(options.daemonTarget);
  try {
    const { run } = await client.trioCancelRun({ runId });
    return { type: "single", data: run, schema: trioRunSchema };
  } finally {
    await client.close().catch(() => {});
  }
}

export interface TrioResumeOptions extends TrioCommandOptions {
  feedback?: string;
  extraRounds?: string;
}

export async function runTrioResumeCommand(
  runId: string,
  options: TrioResumeOptions,
  _command: Command,
): Promise<SingleResult<TrioRunRecord>> {
  const extraRounds = options.extraRounds
    ? parsePositiveInteger(options.extraRounds, "--extra-rounds")
    : undefined;
  const feedback = options.feedback?.trim();
  const client = await connectTrioClient(options.daemonTarget);
  try {
    const { run } = await client.trioResumeRun({
      runId,
      ...(feedback ? { feedback } : {}),
      ...(extraRounds ? { extraRounds } : {}),
    });
    return { type: "single", data: run, schema: trioRunSchema };
  } finally {
    await client.close().catch(() => {});
  }
}
