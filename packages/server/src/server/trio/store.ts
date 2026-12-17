import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Logger } from "pino";
import {
  TrioLogEntrySchema,
  TrioRunRecordSchema,
  type TrioLogEntry,
  type TrioRunRecord,
} from "@getpaseo/protocol/trio/rpc-schemas";
import { isPathInsideRoot } from "../../utils/path.js";
import { writeJsonFileAtomic } from "../atomic-file.js";

const TRIO_RUN_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

export class InvalidTrioRunIdError extends Error {
  constructor(id: string) {
    super(`Invalid trio run id: ${JSON.stringify(id)}`);
    this.name = "InvalidTrioRunIdError";
  }
}

export function isValidTrioRunId(id: string): boolean {
  return TRIO_RUN_ID_PATTERN.test(id);
}

export function generateTrioRunId(): string {
  return randomBytes(5).toString("hex");
}

export type TrioRunUpdater = (run: TrioRunRecord) => TrioRunRecord | null;

export type TrioLogInput = Omit<TrioLogEntry, "seq">;

export interface TrioLogPage {
  entries: TrioLogEntry[];
  nextSeq: number;
}

async function readOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** One JSON file per run plus an append-only JSONL log, both under `$PASEO_HOME/trio/runs`. */
export class TrioRunStore {
  private readonly dir: string;
  private readonly runs = new Map<string, TrioRunRecord>();
  private loading: Promise<void> | null = null;
  private loaded = false;
  private readonly mutations = new Map<string, Promise<unknown>>();
  private readonly logSeqs = new Map<string, number>();

  constructor(
    dir: string,
    private readonly logger: Logger,
  ) {
    this.dir = resolve(dir);
  }

  private filePath(id: string, suffix: ".json" | ".log.jsonl"): string {
    if (!isValidTrioRunId(id)) {
      throw new InvalidTrioRunIdError(id);
    }
    // `this.dir` is already absolute. `resolve` with a template literal would make the daemon
    // trace (@vercel/nft, scripts/trace-daemon.mjs) glob the whole repo as assets.
    const filePath = join(this.dir, `${id}${suffix}`);
    if (
      !isPathInsideRoot(this.dir, filePath) ||
      dirname(filePath) !== this.dir ||
      basename(filePath) !== `${id}${suffix}`
    ) {
      throw new InvalidTrioRunIdError(id);
    }
    return filePath;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return;
    }
    // A failed initial load is retried by the next caller.
    this.loading ??= this.loadFromDisk().finally(() => {
      this.loading = null;
    });
    await this.loading;
  }

  private async loadFromDisk(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const entries = await readdir(this.dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        continue;
      }
      const filePath = join(this.dir, entry.name);
      const content = await readOptionalFile(filePath);
      if (content === null) {
        continue;
      }
      const parsed = parseRunRecord(content);
      if (!parsed.success) {
        this.logger.error({ err: parsed.error, filePath }, "Skipping invalid trio run file");
        continue;
      }
      if (entry.name !== `${parsed.data.id}.json`) {
        this.logger.error({ filePath }, "Skipping trio run file whose name does not match its id");
        continue;
      }
      this.runs.set(parsed.data.id, parsed.data);
    }
    this.loaded = true;
  }

  async list(): Promise<TrioRunRecord[]> {
    await this.ensureLoaded();
    return [...this.runs.values()]
      .map((run) => structuredClone(run))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async get(id: string): Promise<TrioRunRecord | null> {
    this.filePath(id, ".json");
    await this.ensureLoaded();
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async create(run: TrioRunRecord): Promise<TrioRunRecord> {
    const created = TrioRunRecordSchema.parse(run);
    return this.serialize(created.id, async () => {
      await this.ensureLoaded();
      if (this.runs.has(created.id)) {
        throw new Error(`Trio run already exists: ${created.id}`);
      }
      await this.write(created);
      return structuredClone(created);
    });
  }

  /** Applies `updater` to the stored run. An updater returning null leaves the run unchanged. */
  async update(id: string, updater: TrioRunUpdater): Promise<TrioRunRecord | null> {
    this.filePath(id, ".json");
    return this.serialize(id, async () => {
      await this.ensureLoaded();
      const existing = this.runs.get(id);
      if (!existing) {
        return null;
      }
      const next = updater(structuredClone(existing));
      if (next === null) {
        return null;
      }
      if (next.id !== id) {
        throw new Error(`Trio run update cannot change id: ${id}`);
      }
      const updated = TrioRunRecordSchema.parse(next);
      await this.write(updated);
      return structuredClone(updated);
    });
  }

  private async write(run: TrioRunRecord): Promise<void> {
    await writeJsonFileAtomic(this.filePath(run.id, ".json"), run);
    this.runs.set(run.id, structuredClone(run));
  }

  async appendLog(id: string, input: TrioLogInput): Promise<TrioLogEntry> {
    const filePath = this.filePath(id, ".log.jsonl");
    return this.serialize(`${id}:log`, async () => {
      const previous =
        this.logSeqs.get(id) ?? (await this.readLogEntries(filePath)).at(-1)?.seq ?? 0;
      const entry = TrioLogEntrySchema.parse({ ...input, seq: previous + 1 });
      await mkdir(this.dir, { recursive: true });
      await appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
      this.logSeqs.set(id, entry.seq);
      return entry;
    });
  }

  async readLogs(id: string, afterSeq = 0): Promise<TrioLogPage> {
    const filePath = this.filePath(id, ".log.jsonl");
    const entries = (await this.readLogEntries(filePath)).filter((entry) => entry.seq > afterSeq);
    return { entries, nextSeq: entries.at(-1)?.seq ?? afterSeq };
  }

  private async readLogEntries(filePath: string): Promise<TrioLogEntry[]> {
    const content = await readOptionalFile(filePath);
    if (content === null) {
      return [];
    }
    const entries: TrioLogEntry[] = [];
    for (const line of content.split("\n")) {
      if (!line.trim()) {
        continue;
      }
      const parsed = parseLogLine(line);
      if (parsed) {
        entries.push(parsed);
      }
    }
    return entries;
  }

  private async serialize<T>(key: string, mutation: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(mutation);
    this.mutations.set(key, next);
    try {
      return await next;
    } finally {
      if (this.mutations.get(key) === next) {
        this.mutations.delete(key);
      }
    }
  }
}

function parseRunRecord(
  content: string,
): { success: true; data: TrioRunRecord } | { success: false; error: unknown } {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (error) {
    return { success: false, error };
  }
  const parsed = TrioRunRecordSchema.safeParse(json);
  if (!parsed.success) {
    return parsed;
  }
  if (!isValidTrioRunId(parsed.data.id)) {
    return { success: false, error: new InvalidTrioRunIdError(parsed.data.id) };
  }
  return parsed;
}

// A line torn by a crash mid-append is skipped; the entries around it stay readable.
function parseLogLine(line: string): TrioLogEntry | null {
  try {
    const parsed = TrioLogEntrySchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
