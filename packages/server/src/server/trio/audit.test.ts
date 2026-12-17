import { describe, expect, test } from "vitest";
import { requestTrioAudit } from "./audit.js";

function scriptedCaller(answers: string[]) {
  const prompts: string[] = [];
  const caller = async (prompt: string) => {
    prompts.push(prompt);
    const answer = answers[prompts.length - 1];
    if (answer === undefined) throw new Error("No scripted answer left");
    return answer;
  };
  return { caller, prompts };
}

describe("trio audit parsing", () => {
  test("a valid PASS is a pass", async () => {
    const { caller } = scriptedCaller([
      JSON.stringify({ verdict: "PASS", summary: "All good", defects: [] }),
    ]);
    expect(await requestTrioAudit({ caller, prompt: "audit" })).toEqual({
      kind: "audit",
      audit: { verdict: "PASS", summary: "All good", defects: [] },
      downgraded: false,
    });
  });

  test("a FAIL keeps its defects", async () => {
    const audit = {
      verdict: "FAIL",
      summary: "Missing tests",
      defects: [{ severity: "major", description: "No test covers the change", file: "a.ts" }],
    };
    const { caller } = scriptedCaller(["```json\n" + JSON.stringify(audit) + "\n```"]);
    expect(await requestTrioAudit({ caller, prompt: "audit" })).toEqual({
      kind: "audit",
      audit,
      downgraded: false,
    });
  });

  test("a PASS listing a blocker counts as FAIL", async () => {
    const { caller } = scriptedCaller([
      JSON.stringify({
        verdict: "PASS",
        summary: "Looks fine",
        defects: [{ severity: "blocker", description: "Deletes user data" }],
      }),
    ]);
    expect(await requestTrioAudit({ caller, prompt: "audit" })).toEqual({
      kind: "audit",
      audit: {
        verdict: "FAIL",
        summary: "Looks fine",
        defects: [{ severity: "blocker", description: "Deletes user data" }],
      },
      downgraded: true,
    });
  });

  test("an answer that never validates is invalid after the repair attempts, never a pass", async () => {
    const { caller, prompts } = scriptedCaller([
      "PASS",
      '{"verdict": "PASS"}',
      '{"verdict": "OK", "summary": "fine", "defects": []}',
    ]);
    const outcome = await requestTrioAudit({ caller, prompt: "audit" });
    expect(outcome.kind).toBe("invalid");
    expect(outcome.kind === "invalid" ? outcome.error : "").toContain("after 3 attempts");
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toContain("Previous response was invalid");
  });

  test("an invalid first answer repaired on retry is accepted", async () => {
    const { caller } = scriptedCaller([
      "not json",
      JSON.stringify({ verdict: "FAIL", summary: "Broken", defects: [] }),
    ]);
    expect(await requestTrioAudit({ caller, prompt: "audit" })).toEqual({
      kind: "audit",
      audit: { verdict: "FAIL", summary: "Broken", defects: [] },
      downgraded: false,
    });
  });

  test("a PASS while a test command failed counts as FAIL with a blocker per failed test", async () => {
    const { caller } = scriptedCaller([
      JSON.stringify({
        verdict: "PASS",
        summary: "Looks fine",
        defects: [{ severity: "minor", description: "Typo" }],
      }),
    ]);
    const testResult = (command: string, exitCode: number | null, timedOut: boolean) => ({
      command,
      exitCode,
      timedOut,
      outputTail: "",
      durationMs: 10,
    });
    expect(
      await requestTrioAudit({
        caller,
        prompt: "audit",
        tests: [
          testResult("npm run lint", 0, false),
          testResult("npm test", 1, false),
          testResult("npm run e2e", null, true),
        ],
      }),
    ).toEqual({
      kind: "audit",
      audit: {
        verdict: "FAIL",
        summary: "Looks fine",
        defects: [
          { severity: "minor", description: "Typo" },
          { severity: "blocker", description: "Test command failed: npm test (exit 1)" },
          { severity: "blocker", description: "Test command failed: npm run e2e (timeout)" },
        ],
      },
      downgraded: true,
    });
  });

  test("a PASS with only passing tests stays a pass", async () => {
    const { caller } = scriptedCaller([
      JSON.stringify({ verdict: "PASS", summary: "All good", defects: [] }),
    ]);
    expect(
      await requestTrioAudit({
        caller,
        prompt: "audit",
        tests: [
          { command: "npm test", exitCode: 0, timedOut: false, outputTail: "", durationMs: 5 },
        ],
      }),
    ).toEqual({
      kind: "audit",
      audit: { verdict: "PASS", summary: "All good", defects: [] },
      downgraded: false,
    });
  });
});
