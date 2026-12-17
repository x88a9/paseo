#!/usr/bin/env node
// Trio fake agent: a dependency-free ACP agent over stdio that plays all three Trio roles, so a
// trio run can be tried and tested without any model login. Register it as a custom provider in
// $PASEO_HOME/config.json (use absolute paths):
//
//   "agents": { "providers": { "trio-fake": {
//     "extends": "acp",
//     "label": "Trio Fake",
//     "command": ["node", "/abs/path/to/packages/server/scripts/trio-fake-agent.mjs"]
//   } } }
//
// It reads the `TRIO_ROLE:` and `TRIO_ROUND:` header lines Paseo puts at the top of every trio
// prompt. A scenario marker anywhere in the task picks the behaviour:
//   [fake:pass]         (default) the auditor answers PASS
//   [fake:fail-once]    the auditor answers FAIL in round 1, then PASS
//   [fake:always-fail]  the auditor always answers FAIL
//   [fake:invalid-json] the auditor never answers JSON, also not when asked to repair its answer
//   [fake:invalid-json-once] the first audit (with its repairs) is not JSON; later ones PASS
//   [fake:permission]   the coder asks for a permission Paseo cannot auto-accept and waits
//   [fake:slow]         every turn waits TRIO_FAKE_DELAY_MS (default 4000) before answering
// The coder writes `trio-fake-output.txt` ("round <n>") into its working directory.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const OUTPUT_FILE = "trio-fake-output.txt";
const sessions = new Map();

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

function readHeader(text, name) {
  const match = text.match(new RegExp(`^${name}:\\s*(\\S+)`, "m"));
  return match ? match[1] : null;
}

function readScenario(text) {
  for (const scenario of [
    "fail-once",
    "always-fail",
    "invalid-json-once",
    "invalid-json",
    "pass",
  ]) {
    if (text.includes(`[fake:${scenario}]`)) return scenario;
  }
  return "pass";
}

function auditAnswer(text, scenario, round, session) {
  // Repair prompts belong to the audit they repair.
  if (!text.includes("Previous response was invalid")) session.audits = (session.audits ?? 0) + 1;
  if (scenario === "invalid-json" || (scenario === "invalid-json-once" && session.audits === 1)) {
    return "I looked at the change and I think it is fine overall. (This is deliberately not JSON.)";
  }
  const fail =
    scenario === "always-fail" || (scenario === "fail-once" && Number.parseInt(round, 10) <= 1);
  const audit = fail
    ? {
        verdict: "FAIL",
        summary: `Fake audit for round ${round}: the change is incomplete.`,
        defects: [
          {
            severity: "major",
            description: `Fake defect found in round ${round}`,
            file: OUTPUT_FILE,
          },
        ],
      }
    : {
        verdict: "PASS",
        summary: `Fake audit for round ${round}: all acceptance criteria are met.`,
        defects: [],
      };
  return JSON.stringify(audit);
}

function answer(text, session) {
  const role = readHeader(text, "TRIO_ROLE");
  const round = readHeader(text, "TRIO_ROUND") ?? "1";
  const scenario = readScenario(text);
  switch (role) {
    case "instructor":
      return [
        "## Plan",
        `1. Write \`${OUTPUT_FILE}\` with the current round number.`,
        "",
        "## Coder brief",
        `Create or overwrite \`${OUTPUT_FILE}\` in the repository root.`,
        "",
        "## Acceptance criteria",
        `- [ ] \`${OUTPUT_FILE}\` exists and names the round.`,
      ].join("\n");
    case "coder":
      writeFileSync(join(session.cwd, OUTPUT_FILE), `round ${round}\n`);
      return `Fake coder: wrote ${OUTPUT_FILE} for round ${round}.`;
    case "auditor":
      return auditAnswer(text, scenario, round, session);
    default:
      return "Fake agent: this prompt has no TRIO_ROLE header.";
  }
}

function delayFor(text) {
  if (!text.includes("[fake:slow]")) return 0;
  const configured = Number.parseInt(process.env.TRIO_FAKE_DELAY_MS ?? "", 10);
  return Number.isFinite(configured) && configured >= 0 ? configured : 4000;
}

function finishPrompt(id, sessionId, text) {
  const session = sessions.get(sessionId);
  if (session) session.pending = null;
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });
  send({ id, result: { stopReason: "end_turn" } });
}

function handlePrompt(id, params) {
  const sessionId = params.sessionId;
  const session = sessions.get(sessionId) ?? { cwd: process.cwd(), pending: null };
  sessions.set(sessionId, session);
  const text = (params.prompt ?? []).map((block) => block.text ?? "").join("");
  if (readHeader(text, "TRIO_ROLE") === "coder" && text.includes("[fake:permission]")) {
    requestPermission(sessionId);
    // The turn stays open until Paseo cancels it.
    session.pending = { id, timer: null };
    return;
  }
  const delay = delayFor(text);
  const respond = () => {
    try {
      finishPrompt(id, sessionId, answer(text, session));
    } catch (error) {
      session.pending = null;
      send({
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      });
    }
  };
  if (delay === 0) {
    respond();
    return;
  }
  session.pending = { id, timer: setTimeout(respond, delay) };
}

// Two options of the same allow kind make a chooser, which Paseo never auto-accepts.
function requestPermission(sessionId) {
  send({
    id: `trio-fake-permission-${randomUUID()}`,
    method: "session/request_permission",
    params: {
      sessionId,
      toolCall: {
        toolCallId: `trio-fake-tool-${randomUUID()}`,
        title: "Write a file",
        kind: "edit",
      },
      options: [
        { optionId: "allow-here", name: "Allow here", kind: "allow_once" },
        { optionId: "allow-there", name: "Allow there", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    },
  });
}

function handleCancel(params) {
  const session = sessions.get(params?.sessionId);
  if (!session?.pending) return;
  clearTimeout(session.pending.timer);
  send({ id: session.pending.id, result: { stopReason: "cancelled" } });
  session.pending = null;
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  // Answers to this agent's own requests, such as a permission request, need no reply.
  if (method === undefined) return;
  if (id === undefined) {
    if (method === "session/cancel") handleCancel(params);
    return;
  }
  switch (method) {
    case "initialize":
      send({
        id,
        result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] },
      });
      return;
    case "session/new": {
      const sessionId = `trio-fake-${randomUUID()}`;
      sessions.set(sessionId, { cwd: params?.cwd ?? process.cwd(), pending: null });
      send({ id, result: { sessionId } });
      return;
    }
    case "session/load":
      sessions.set(params.sessionId, { cwd: params?.cwd ?? process.cwd(), pending: null });
      send({ id, result: {} });
      return;
    case "session/prompt":
      handlePrompt(id, params);
      return;
    default:
      send({ id, result: {} });
  }
});
