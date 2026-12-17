import type { Command } from "commander";
import { usesJsonOutput } from "../../output/json-lines.js";
import { createJsonLineWriter } from "../../output/json-lines.js";
import {
  connectTrioClient,
  drainTrioLogs,
  fetchRun,
  formatLogEntry,
  isTerminalStatus,
  sleep,
  TRIO_POLL_INTERVAL_MS,
  type TrioCommandOptions,
} from "./shared.js";

export interface TrioLogsOptions extends TrioCommandOptions {
  follow?: boolean;
}

/** Prints the run's log. JSON output is one entry per line (NDJSON) so a stream can be piped. */
export async function runTrioLogsCommand(
  runId: string,
  options: TrioLogsOptions,
  _command: Command,
): Promise<void> {
  const client = await connectTrioClient(options.daemonTarget);
  try {
    const json = usesJsonOutput(options);
    const writer = createJsonLineWriter();
    const print = (entries: Parameters<typeof formatLogEntry>[0][]) => {
      for (const entry of entries) {
        if (json) writer.push(entry);
        else process.stdout.write(`${formatLogEntry(entry)}\n`);
      }
    };
    let afterSeq = await drainTrioLogs({ client, runId, afterSeq: 0, onEntries: print });
    if (!options.follow) return;
    for (;;) {
      const run = await fetchRun(client, runId);
      afterSeq = await drainTrioLogs({ client, runId, afterSeq, onEntries: print });
      if (isTerminalStatus(run.status)) {
        await drainTrioLogs({ client, runId, afterSeq, onEntries: print });
        return;
      }
      await sleep(TRIO_POLL_INTERVAL_MS);
    }
  } finally {
    await client.close().catch(() => {});
  }
}
