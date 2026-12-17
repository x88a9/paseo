import { describe, expect, it } from "vitest";
import {
  TRIO_ACTIVE_POLL_MS,
  TRIO_IDLE_POLL_MS,
  classifyTrioDiffLine,
  formatTrioExitCode,
  formatTrioRound,
  formatTrioTaskExcerpt,
  mergeTrioLogs,
  parsePositiveInteger,
  parseTrioTestCommands,
  resolveTrioHostGate,
  sortTrioDefects,
  sortTrioRuns,
  splitTrioDiff,
  trioListPollInterval,
  trioProjectName,
  trioRunActions,
  trioRunErrorTone,
  trioRunPollInterval,
} from "./trio-format";

describe("formatTrioTaskExcerpt", () => {
  it("uses the first non-empty line with whitespace collapsed", () => {
    expect(formatTrioTaskExcerpt("\n\n  Fix   the\tbug  \nsecond line")).toBe("Fix the bug");
  });

  it("cuts long lines with an ellipsis", () => {
    const excerpt = formatTrioTaskExcerpt("a".repeat(200), 10);
    expect(excerpt).toBe(`${"a".repeat(9)}…`);
    expect(excerpt).toHaveLength(10);
  });
});

describe("trioProjectName", () => {
  it("returns the last segment of posix and windows paths", () => {
    expect(trioProjectName("/home/me/repo/")).toBe("repo");
    expect(trioProjectName("C:\\work\\demo")).toBe("demo");
  });
});

describe("sortTrioRuns", () => {
  it("orders newest first and keeps ties stable", () => {
    const runs = [
      { id: "a", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "b", createdAt: "2026-01-03T00:00:00.000Z" },
      { id: "c", createdAt: "2026-01-02T00:00:00.000Z" },
      { id: "d", createdAt: "2026-01-02T00:00:00.000Z" },
    ];
    expect(sortTrioRuns(runs).map((run) => run.id)).toEqual(["b", "c", "d", "a"]);
  });
});

describe("sortTrioDefects", () => {
  it("orders blockers, then major, then minor, keeping auditor order inside a severity", () => {
    const defects = [
      { severity: "minor" as const, description: "m1" },
      { severity: "blocker" as const, description: "b1" },
      { severity: "major" as const, description: "j1" },
      { severity: "blocker" as const, description: "b2" },
    ];
    expect(sortTrioDefects(defects).map((defect) => defect.description)).toEqual([
      "b1",
      "b2",
      "j1",
      "m1",
    ]);
  });
});

describe("polling", () => {
  it("polls the list fast while a run is running", () => {
    expect(trioListPollInterval([{ status: "passed" }, { status: "running" }])).toBe(
      TRIO_ACTIVE_POLL_MS,
    );
    expect(trioListPollInterval([{ status: "passed" }])).toBe(TRIO_IDLE_POLL_MS);
    expect(trioListPollInterval([])).toBe(TRIO_IDLE_POLL_MS);
  });

  it("polls a run only while it runs", () => {
    expect(trioRunPollInterval("running")).toBe(TRIO_ACTIVE_POLL_MS);
    expect(trioRunPollInterval("needs_user")).toBe(false);
    expect(trioRunPollInterval(undefined)).toBe(false);
  });
});

describe("trioRunActions", () => {
  it("offers cancel while running and resume after needs_user or failed", () => {
    expect(trioRunActions("running")).toEqual({ canCancel: true, canResume: false });
    expect(trioRunActions("needs_user")).toEqual({ canCancel: false, canResume: true });
    expect(trioRunActions("failed")).toEqual({ canCancel: false, canResume: true });
    expect(trioRunActions("passed")).toEqual({ canCancel: false, canResume: false });
    expect(trioRunActions("canceled")).toEqual({ canCancel: false, canResume: false });
  });
});

describe("parsing", () => {
  it("reads one test command per line and drops blank lines", () => {
    expect(parseTrioTestCommands("npm test\n\n  npm run lint  \r\n")).toEqual([
      "npm test",
      "npm run lint",
    ]);
  });

  it("accepts only positive whole numbers", () => {
    expect(parsePositiveInteger("3")).toBe(3);
    expect(parsePositiveInteger(" 12 ")).toBe(12);
    expect(parsePositiveInteger("0")).toBeNull();
    expect(parsePositiveInteger("-1")).toBeNull();
    expect(parsePositiveInteger("1.5")).toBeNull();
    expect(parsePositiveInteger("")).toBeNull();
  });
});

describe("labels", () => {
  it("formats rounds and exit codes", () => {
    expect(formatTrioRound({ round: 2, maxRounds: 3 })).toBe("Round 2/3");
    expect(formatTrioExitCode({ exitCode: 0, timedOut: false })).toBe("exit 0");
    expect(formatTrioExitCode({ exitCode: null, timedOut: true })).toBe("timed out");
    expect(formatTrioExitCode({ exitCode: null, timedOut: false })).toBe("no exit code");
  });
});

describe("mergeTrioLogs", () => {
  const entry = (seq: number) => ({
    seq,
    at: "2026-01-01T00:00:00.000Z",
    level: "info" as const,
    phase: "coding" as const,
    round: 1,
    message: `m${seq}`,
  });

  it("appends only entries newer than the last known one", () => {
    const first = mergeTrioLogs(undefined, { entries: [entry(1), entry(2)], nextSeq: 2 });
    const second = mergeTrioLogs(first, { entries: [entry(2), entry(3)], nextSeq: 3 });
    expect(second.entries.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(second.nextSeq).toBe(3);
  });

  it("keeps the same entries array when nothing is new", () => {
    const first = mergeTrioLogs(undefined, { entries: [entry(1)], nextSeq: 1 });
    const second = mergeTrioLogs(first, { entries: [], nextSeq: 1 });
    expect(second.entries).toBe(first.entries);
  });
});

describe("diff helpers", () => {
  it("classifies diff lines", () => {
    expect(classifyTrioDiffLine("diff --git a/x b/x")).toBe("file");
    expect(classifyTrioDiffLine("+++ b/x")).toBe("file");
    expect(classifyTrioDiffLine("--- a/x")).toBe("file");
    expect(classifyTrioDiffLine("@@ -1 +1 @@")).toBe("hunk");
    expect(classifyTrioDiffLine("+added")).toBe("add");
    expect(classifyTrioDiffLine("-removed")).toBe("remove");
    expect(classifyTrioDiffLine(" same")).toBe("context");
  });

  it("caps the number of rendered lines", () => {
    expect(splitTrioDiff("")).toEqual({ lines: [], hiddenLines: 0 });
    expect(splitTrioDiff("a\nb\n")).toEqual({ lines: ["a", "b"], hiddenLines: 0 });
    expect(splitTrioDiff("a\nb\nc\nd", 2)).toEqual({ lines: ["a", "b"], hiddenLines: 2 });
  });
});

describe("resolveTrioHostGate", () => {
  it("is ready as soon as one host supports Trio", () => {
    expect(resolveTrioHostGate([null, false, true], false)).toBe("ready");
  });

  it("reports an unsupported host once one is connected, even while others are offline", () => {
    expect(resolveTrioHostGate([null, false], false)).toBe("unsupported");
  });

  it("waits for offline hosts only during the grace period", () => {
    expect(resolveTrioHostGate([null, null], false)).toBe("checking");
    expect(resolveTrioHostGate([null, null], true)).toBe("offline");
  });

  it("is offline without any saved host", () => {
    expect(resolveTrioHostGate([], false)).toBe("offline");
  });
});

describe("trioRunErrorTone", () => {
  it("shows the error of a run that needs the user as a notice", () => {
    expect(trioRunErrorTone("needs_user")).toBe("notice");
    expect(trioRunErrorTone("failed")).toBe("error");
  });
});
