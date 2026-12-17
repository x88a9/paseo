import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import type { TrioRunRecord } from "@getpaseo/protocol/trio/rpc-schemas";
import { InvalidTrioRunIdError, TrioRunStore } from "./store.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "trio-store-"));
  dirs.push(dir);
  return dir;
}

function runRecord(id: string, createdAt: string): TrioRunRecord {
  return {
    id,
    task: "Do the thing",
    cwd: "/repo",
    status: "running",
    phase: "coding",
    round: 1,
    maxRounds: 3,
    roles: {
      instructor: { provider: "claude", model: "claude-fable-5-2" },
      coder: { provider: "opencode", model: "openrouter/deepseek/deepseek-v4-pro-0813" },
      auditor: { provider: "claude" },
    },
    agentIds: { coder: "agent-1" },
    testCommands: ["npm test"],
    rounds: [{ round: 1, tests: [], startedAt: createdAt }],
    createdAt,
    updatedAt: createdAt,
  };
}

describe("trio run store", () => {
  test("runs survive a new store instance and list newest first", async () => {
    const dir = tempDir();
    const logger = pino({ level: "silent" });
    const store = new TrioRunStore(dir, logger);
    await store.create(runRecord("older", "2026-12-17T10:00:00.000Z"));
    await store.create(runRecord("newer", "2026-12-17T11:00:00.000Z"));
    await store.update("older", (run) => ({ ...run, status: "passed", phase: "done" }));

    const reloaded = new TrioRunStore(dir, logger);
    expect((await reloaded.list()).map((run) => [run.id, run.status])).toEqual([
      ["newer", "running"],
      ["older", "passed"],
    ]);
    expect(await reloaded.get("newer")).toEqual(runRecord("newer", "2026-12-17T11:00:00.000Z"));
    expect(JSON.parse(readFileSync(path.join(dir, "older.json"), "utf8")).status).toBe("passed");
  });

  test("an updater returning null leaves the run unchanged", async () => {
    const store = new TrioRunStore(tempDir(), pino({ level: "silent" }));
    await store.create(runRecord("run1", "2026-12-17T10:00:00.000Z"));
    expect(await store.update("run1", () => null)).toBeNull();
    expect((await store.get("run1"))?.status).toBe("running");
  });

  test("log entries get increasing seqs, read after a cursor, and skip a torn line", async () => {
    const dir = tempDir();
    const store = new TrioRunStore(dir, pino({ level: "silent" }));
    const base = { at: "2026-12-17T10:00:00.000Z", phase: "setup", round: 1 } as const;
    await store.appendLog("run1", { ...base, level: "info", message: "first" });
    writeFileSync(path.join(dir, "run1.log.jsonl"), '{"seq": 2, "at"', { flag: "a" });
    writeFileSync(path.join(dir, "run1.log.jsonl"), "\n", { flag: "a" });

    const fresh = new TrioRunStore(dir, pino({ level: "silent" }));
    await fresh.appendLog("run1", { ...base, level: "warn", message: "second" });

    expect(await fresh.readLogs("run1")).toEqual({
      entries: [
        { ...base, seq: 1, level: "info", message: "first" },
        { ...base, seq: 2, level: "warn", message: "second" },
      ],
      nextSeq: 2,
    });
    expect(await fresh.readLogs("run1", 1)).toEqual({
      entries: [{ ...base, seq: 2, level: "warn", message: "second" }],
      nextSeq: 2,
    });
    expect(await fresh.readLogs("run1", 2)).toEqual({ entries: [], nextSeq: 2 });
  });

  test("ids that could escape the runs directory are rejected", async () => {
    const store = new TrioRunStore(tempDir(), pino({ level: "silent" }));
    await expect(store.get("../escape")).rejects.toBeInstanceOf(InvalidTrioRunIdError);
  });
});
