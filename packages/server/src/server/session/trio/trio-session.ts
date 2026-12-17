import type pino from "pino";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import { InvalidTrioRunIdError } from "../../trio/store.js";
import {
  TrioRunNotFoundError,
  TrioStateConflictError,
  type TrioService,
} from "../../trio/service.js";

export interface TrioSessionHost {
  emit(msg: SessionOutboundMessage): void;
}

export interface TrioSessionOptions {
  host: TrioSessionHost;
  trioService: TrioService | undefined;
  logger: pino.Logger;
}

type TrioRequest = Extract<SessionInboundMessage, { type: `trio.${string}.request` }>;

class TrioUnavailableError extends Error {
  constructor() {
    super("Trio runs are not available on this daemon");
    this.name = "TrioUnavailableError";
  }
}

function errorCode(error: unknown): string {
  if (error instanceof TrioRunNotFoundError || error instanceof InvalidTrioRunIdError) {
    return "trio_run_not_found";
  }
  if (error instanceof TrioStateConflictError) {
    return "trio_state_conflict";
  }
  if (error instanceof TrioUnavailableError) {
    return "trio_unavailable";
  }
  return "trio_request_failed";
}

/** Answers the `trio.*` RPCs. Replies go to the requesting client only; nothing is broadcast. */
export class TrioSession {
  private readonly host: TrioSessionHost;
  private readonly trioService: TrioService | undefined;
  private readonly logger: pino.Logger;

  constructor(options: TrioSessionOptions) {
    this.host = options.host;
    this.trioService = options.trioService;
    this.logger = options.logger;
  }

  dispatch(msg: SessionInboundMessage): Promise<void> | undefined {
    switch (msg.type) {
      case "trio.run.start.request":
      case "trio.run.list.request":
      case "trio.run.get.request":
      case "trio.run.logs.request":
      case "trio.run.diff.request":
      case "trio.run.cancel.request":
      case "trio.run.resume.request":
      case "trio.config.get.request":
      case "trio.doctor.request":
        return this.handle(msg);
      default:
        return undefined;
    }
  }

  private async handle(request: TrioRequest): Promise<void> {
    try {
      this.host.emit(await this.answer(this.requireService(), request));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error, requestType: request.type }, "Trio request failed");
      this.host.emit({
        type: "rpc_error",
        payload: {
          requestId: request.requestId,
          requestType: request.type,
          error: message,
          code: errorCode(error),
        },
      });
    }
  }

  private requireService(): TrioService {
    if (!this.trioService) {
      throw new TrioUnavailableError();
    }
    return this.trioService;
  }

  private async answer(
    service: TrioService,
    request: TrioRequest,
  ): Promise<SessionOutboundMessage> {
    const requestId = request.requestId;
    switch (request.type) {
      case "trio.run.start.request": {
        const run = await service.startRun({
          cwd: request.cwd,
          task: request.task,
          roles: request.roles,
          maxRounds: request.maxRounds,
          testCommands: request.testCommands,
          baseRef: request.baseRef,
        });
        return { type: "trio.run.start.response", payload: { requestId, run } };
      }
      case "trio.run.list.request": {
        const runs = await service.listRuns(request.limit);
        return { type: "trio.run.list.response", payload: { requestId, runs } };
      }
      case "trio.run.get.request": {
        const run = await service.getRun(request.runId);
        return { type: "trio.run.get.response", payload: { requestId, run } };
      }
      case "trio.run.logs.request": {
        const page = await service.getLogs(request.runId, request.afterSeq);
        return { type: "trio.run.logs.response", payload: { requestId, ...page } };
      }
      case "trio.run.diff.request": {
        const diff = await service.getDiff(request.runId);
        return { type: "trio.run.diff.response", payload: { requestId, ...diff } };
      }
      case "trio.run.cancel.request": {
        const run = await service.cancelRun(request.runId);
        return { type: "trio.run.cancel.response", payload: { requestId, run } };
      }
      case "trio.run.resume.request": {
        const run = await service.resumeRun({
          runId: request.runId,
          feedback: request.feedback,
          extraRounds: request.extraRounds,
        });
        return { type: "trio.run.resume.response", payload: { requestId, run } };
      }
      case "trio.doctor.request": {
        const result = await service.runDoctor(request.cwd);
        return { type: "trio.doctor.response", payload: { requestId, ...result } };
      }
      case "trio.config.get.request": {
        const resolution = await service.getEffectiveConfig(request.cwd);
        return { type: "trio.config.get.response", payload: { requestId, ...resolution } };
      }
    }
  }
}
