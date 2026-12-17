import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../messages.js";

describe("trio RPC schemas", () => {
  it("accepts a start request with partial role overrides", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "trio.run.start.request",
      requestId: "req-1",
      cwd: "/repo",
      task: "Add a README",
      roles: { coder: { provider: "opencode", model: "openrouter/deepseek/deepseek-v4-pro-0813" } },
      maxRounds: 2,
    });
    expect(parsed).toEqual({
      type: "trio.run.start.request",
      requestId: "req-1",
      cwd: "/repo",
      task: "Add a README",
      roles: { coder: { provider: "opencode", model: "openrouter/deepseek/deepseek-v4-pro-0813" } },
      maxRounds: 2,
    });
  });

  it("parses a logs response and ignores unknown fields from newer daemons", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "trio.run.logs.response",
      payload: {
        requestId: "req-2",
        entries: [
          {
            seq: 1,
            at: "2026-12-17T10:00:00.000Z",
            level: "info",
            phase: "setup",
            round: 1,
            message: "Run created",
            futureField: true,
          },
        ],
        nextSeq: 1,
      },
    });
    expect(parsed).toEqual({
      type: "trio.run.logs.response",
      payload: {
        requestId: "req-2",
        entries: [
          {
            seq: 1,
            at: "2026-12-17T10:00:00.000Z",
            level: "info",
            phase: "setup",
            round: 1,
            message: "Run created",
          },
        ],
        nextSeq: 1,
      },
    });
  });
});
