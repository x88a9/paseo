import { describe, expect, it } from "vitest";
import {
  parsePositiveInteger,
  parseTrioRoleOverrides,
  parseTrioRoleSpec,
  resolveTrioCwd,
} from "./parse.js";
import { exitCodeForStatus } from "./shared.js";

describe("parseTrioRoleSpec", () => {
  it("treats a value without slash as a provider only", () => {
    expect(parseTrioRoleSpec("claude", "--instructor")).toEqual({ provider: "claude" });
  });

  it("splits on the first slash only so model ids keep their slashes", () => {
    expect(
      parseTrioRoleSpec("opencode/openrouter/deepseek/deepseek-v4-pro-0813", "--coder"),
    ).toEqual({ provider: "opencode", model: "openrouter/deepseek/deepseek-v4-pro-0813" });
  });

  it.each(["", "  ", "/model", "claude/", "claude/  "])("rejects %j", (value) => {
    expect(() => parseTrioRoleSpec(value, "--coder")).toThrowError(
      expect.objectContaining({ code: "INVALID_ROLE" }),
    );
  });
});

describe("parseTrioRoleOverrides", () => {
  it("returns undefined when no role flag is set and only the named roles otherwise", () => {
    expect(parseTrioRoleOverrides({})).toBeUndefined();
    expect(parseTrioRoleOverrides({ auditor: "claude/claude-opus-5-5" })).toEqual({
      auditor: { provider: "claude", model: "claude-opus-5-5" },
    });
  });
});

describe("helpers", () => {
  it("parses positive integers strictly", () => {
    expect(parsePositiveInteger("3", "--max-rounds")).toBe(3);
    for (const bad of ["0", "-1", "2.5", "abc", ""]) {
      expect(() => parsePositiveInteger(bad, "--max-rounds")).toThrowError(
        expect.objectContaining({ code: "INVALID_NUMBER" }),
      );
    }
  });

  it("resolves the working directory to an absolute path", () => {
    expect(resolveTrioCwd(undefined)).toBe(process.cwd());
    expect(resolveTrioCwd("/tmp/x/../y")).toBe("/tmp/y");
  });

  it("maps run status to exit codes", () => {
    expect(exitCodeForStatus("passed")).toBe(0);
    expect(exitCodeForStatus("needs_user")).toBe(2);
    expect(exitCodeForStatus("failed")).toBe(1);
    expect(exitCodeForStatus("canceled")).toBe(1);
  });
});
