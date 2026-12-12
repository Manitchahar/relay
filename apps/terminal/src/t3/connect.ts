import {
  make,
  type RpcSession,
} from "../../.t3src/packages/client-runtime/src/rpc/session.ts";
import {
  PrimaryConnectionTarget,
  orchestrationProtocolCompatibilityError,
} from "@t3tools/client-runtime/connection";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { isLostTransportCause, isRpcClientError } from "@t3tools/client-runtime/rpc";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationV2Command,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadProjection,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import type { Engine, Host, Snapshot } from "../api.ts";
import {
  applyConfigStreamEvent,
  applyShellStreamItem,
  INITIAL_SHELL_STATE,
  initialThreadStreamState,
  reduceThreadStreamItem,
  type ShellReducerState,
} from "./reducers.ts";

export interface ConnectOptions {
  readonly webSocketLayer?: Layer.Layer<Socket.WebSocketConstructor>;
  readonly startupTimeoutMs?: number;
  readonly retryBaseDelayMs?: number;
  readonly retryMaxDelayMs?: number;
  readonly pingIntervalMs?: number;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;
const BACKOFF_RESET_AFTER_MS = 30_000;
const DEFAULT_CLIENT_CAPABILITIES = "settingsSecretReferences,httpUsageLimitSources";

class BlockedConnectionError extends Error {
  readonly blocked = true;
  constructor(message: string) {
    super(message);
    this.name = "BlockedConnectionError";
  }
}

class ResyncStreamSignal {
  readonly _tag = "ResyncStreamSignal";
}

interface SessionContext {
  readonly id: number;
  readonly session: RpcSession;
  readonly scope: Scope.Closeable;
  threadFiber: Fiber.Fiber<void, unknown> | undefined;
  subscribedEpoch?: number; // selection epoch the thread stream was started for
  projectedEpoch?: number; // selection epoch that has received a projection in this session
  threadError?: string | undefined; // why the subscribed thread has no live updates right now
}

function redactSecrets(text: string): string {
  return text.replace(/([?&](?:wsTicket|ticket|token)=)[^&\s"']+/gi, "$1REDACTED");
}

function extractFailureValue(error: unknown): unknown {
  if (Cause.isCause(error)) {
    for (const reason of error.reasons) {
      if (reason._tag === "Fail") return reason.error;
      if (reason._tag === "Die") return reason.defect;
    }
  }
  return error;
}

function isBlockedFailure(error: unknown): boolean {
  const value = extractFailureValue(error);
  if (value instanceof BlockedConnectionError) return true;
  if (typeof value === "object" && value !== null && "_tag" in value) {
    const tag = (value as { readonly _tag: unknown })._tag;
    return tag === "ConnectionBlockedError" || tag === "EnvironmentAuthorizationError";
  }
  return false;
}

function isThreadProjectionError(error: unknown): boolean {
  const value = extractFailureValue(error);
  return (
    typeof value === "object" &&
    value !== null &&
    "_tag" in value &&
    (value as { readonly _tag: unknown })._tag === "OrchestrationV2GetThreadProjectionError"
  );
}

function formatError(error: unknown): string {
  const value = extractFailureValue(error);
  const display = errorDisplayMessage(value);
  const raw =
    display ??
    (value instanceof Error
      ? value.message
      : Cause.isCause(error)
        ? Cause.pretty(error)
        : String(value));
  const cleaned = redactSecrets(raw).replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 300) : "Connection failed";
}

function normalizePreparedTarget(prepared: {
  readonly descriptor: ExecutionEnvironmentDescriptor;
  readonly httpBaseUrl: string;
  readonly socketUrl: string;
}): {
  readonly target: PrimaryConnectionTarget;
  readonly socketUrl: string;
} {
  const url = new URL(prepared.socketUrl);
  if (!url.searchParams.has("orchestrationProtocol")) {
    url.searchParams.set("orchestrationProtocol", String(ORCHESTRATION_PROTOCOL_VERSION));
  }
  if (!url.searchParams.has("clientCapabilities")) {
    url.searchParams.set("clientCapabilities", DEFAULT_CLIENT_CAPABILITIES);
  }
  const httpUrl = new URL(prepared.httpBaseUrl);
  httpUrl.protocol = httpUrl.protocol === "https:" ? "wss:" : "ws:";
  const target = new PrimaryConnectionTarget({
    environmentId: prepared.descriptor.environmentId,
    label: prepared.descriptor.label,
    httpBaseUrl: prepared.httpBaseUrl,
    wsBaseUrl: httpUrl.origin,
  });
  return { target, socketUrl: url.toString() };
}

function buildSnapshot(fields: {
  readonly connection: Snapshot["connection"];
  readonly error?: string | undefined;
  readonly config?: ServerConfig | undefined;
  readonly shell?: OrchestrationV2ShellSnapshot | undefined;
  readonly projection?: OrchestrationV2ThreadProjection | undefined;
}): Snapshot {
  return {
    connection: fields.connection,
    ...(fields.error !== undefined ? { error: fields.error } : {}),
    ...(fields.config !== undefined ? { config: fields.config } : {}),
    ...(fields.shell !== undefined ? { shell: fields.shell } : {}),
    ...(fields.projection !== undefined ? { projection: fields.projection } : {}),
  };
}

function sameSnapshot(a: Snapshot, b: Snapshot): boolean {
  return (
    a.connection === b.connection &&
    a.error === b.error &&
    a.config === b.config &&
    a.shell === b.shell &&
    a.projection === b.projection
  );
}

/**
 * Connects to a T3 server provided by `Host` using `@t3tools/client-runtime`'s
 * direct `RpcSessionFactory` (`make`), maintaining live `config`, `shell`, and
 * selected thread `projection` with snapshot replacement and automatic reconnect.
 */
export async function connect(host: Host, options: ConnectOptions = {}): Promise<Engine> {
  const wsLayer = options.webSocketLayer ?? Socket.layerWebSocketConstructorGlobal;
  const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const retryMaxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;

  const listeners = new Set<(state: Snapshot) => void>();
  let connection: Snapshot["connection"] = "connecting";
  let lastError: string | undefined;
  let currentConfig: ServerConfig | undefined;
  let currentShell: OrchestrationV2ShellSnapshot | undefined;
  let currentProjection: OrchestrationV2ThreadProjection | undefined;
  let snapshot: Snapshot = buildSnapshot({ connection });

  let closed = false;
  let closePromise: Promise<void> | undefined;
  let initialPending = true;
  let selectedThreadId: string | null = null;
  let selectionEpoch = 0;
  let sessionCounter = 0;
  let activeSession: SessionContext | null = null;

  // Snapshots waiting to be delivered, each with the listeners subscribed when it was made. A listener may
  // select a thread and so cause another one; everybody still sees every snapshot once and in order.
  const outbox: Array<{ state: Snapshot; to: ReadonlyArray<(state: Snapshot) => void> }> = [];
  let delivering = false;

  const emit = () => {
    const next = buildSnapshot({
      connection,
      error: lastError,
      config: currentConfig,
      shell: currentShell,
      projection: currentProjection,
    });
    if (sameSnapshot(snapshot, next)) return;
    snapshot = next;
    outbox.push({ state: next, to: [...listeners] });
    if (delivering) return;
    delivering = true;
    for (let entry = outbox.shift(); entry !== undefined; entry = outbox.shift()) {
      for (const listener of entry.to) {
        if (!listeners.has(listener)) continue;
        try {
          listener(entry.state);
        } catch {
          // Isolate listener failures so other subscribers and engine state remain healthy.
        }
      }
    }
    delivering = false;
  };

  const isCurrentSession = (sessionId: number) =>
    !closed && activeSession !== null && activeSession.id === sessionId;

  const runThreadStream = (
    ctx: SessionContext,
    threadId: string,
    epoch: number,
    previousFiber: Fiber.Fiber<void, unknown> | undefined,
  ): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      if (previousFiber !== undefined) {
        yield* Fiber.interrupt(previousFiber);
      }
      let deltaResyncs = 0;
      let retries = 0;
      const stillSelected = () =>
        isCurrentSession(ctx.id) && selectionEpoch === epoch && selectedThreadId === threadId;
      while (isCurrentSession(ctx.id) && selectionEpoch === epoch && selectedThreadId === threadId) {
        let threadState = initialThreadStreamState;
        const acceptTextDeltas = deltaResyncs < 2;
        const stream = ctx.session.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
          threadId: ThreadId.make(threadId),
          requestCompletionMarker: true,
          acceptDedupedBodies: true,
          ...(acceptTextDeltas ? { acceptTextDeltas: true as const } : {}),
        });

        const exit = yield* stream.pipe(
          Stream.runForEach((item) =>
            Effect.gen(function* () {
              if (!isCurrentSession(ctx.id) || selectionEpoch !== epoch || selectedThreadId !== threadId) {
                return yield* Effect.fail(new ResyncStreamSignal());
              }
              const reduced = reduceThreadStreamItem(threadState, item);
              threadState = reduced.state;
              if (reduced.needsResync) {
                deltaResyncs += 1;
                return yield* Effect.fail(new ResyncStreamSignal());
              }
              if (threadState.projection !== null) {
                currentProjection = threadState.projection;
                ctx.projectedEpoch = epoch;
                ctx.threadError = undefined;
                retries = 0;
                if (lastError !== undefined && connection === "ready") {
                  lastError = undefined;
                }
                emit();
              }
            }),
          ),
          Effect.exit,
        );

        if (!stillSelected()) return;
        if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
          return;
        }
        // A live thread stream never ends on its own. If it does, or it fails while the socket is
        // healthy, say so and resubscribe: otherwise the thread silently freezes while "ready".
        if (Exit.isSuccess(exit)) {
          lastError = ctx.threadError = "Thread updates stopped; reconnecting this thread";
          emit();
          yield* Effect.sleep(Duration.millis(Math.min(retryBaseDelayMs * 2 ** retries, retryMaxDelayMs)));
          retries = Math.min(retries + 1, 16);
          continue;
        }
        const failure = extractFailureValue(exit.cause);
        if (failure instanceof ResyncStreamSignal) {
          if (!isCurrentSession(ctx.id) || selectionEpoch !== epoch || selectedThreadId !== threadId) {
            return;
          }
          continue;
        }
        if (isThreadProjectionError(exit.cause)) {
          if (isCurrentSession(ctx.id) && selectionEpoch === epoch && selectedThreadId === threadId) {
            // The server no longer has (or cannot project) this thread; never keep showing an old copy.
            currentProjection = undefined;
            lastError = ctx.threadError = formatError(exit.cause);
            emit();
          }
          return;
        }
        lastError = ctx.threadError = `Thread updates failed (${formatError(exit.cause)}); retrying`;
        emit();
        yield* Effect.sleep(Duration.millis(Math.min(retryBaseDelayMs * 2 ** retries, retryMaxDelayMs)));
        retries = Math.min(retries + 1, 16);
      }
    });

  const startThreadSubscription = (ctx: SessionContext, threadId: string | null, epoch: number) => {
    const previousFiber = ctx.threadFiber;
    ctx.threadFiber = undefined;
    ctx.subscribedEpoch = epoch;
    ctx.threadError = undefined;
    if (previousFiber !== undefined) {
      previousFiber.interruptUnsafe();
    }
    if (threadId === null || !isCurrentSession(ctx.id)) {
      if (previousFiber !== undefined) {
        const cleanup = Fiber.interrupt(previousFiber).pipe(Effect.ignore);
        Effect.runFork(Effect.forkIn(cleanup, ctx.scope));
      }
      return;
    }
    const effect = runThreadStream(ctx, threadId, epoch, previousFiber).pipe(Effect.ignore);
    ctx.threadFiber = Effect.runSync(Effect.forkIn(effect, ctx.scope));
  };

  const runConfigStream = (ctx: SessionContext) =>
    Effect.gen(function* () {
      let sessionConfig: ServerConfig | undefined;
      yield* ctx.session.subscribeServerConfig().pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (!isCurrentSession(ctx.id)) return;
            sessionConfig = applyConfigStreamEvent(sessionConfig, event);
            if (sessionConfig !== undefined) {
              currentConfig = sessionConfig;
              emit();
            }
          }),
        ),
      );
    });

  const runShellStream = (
    ctx: SessionContext,
    shellReady: Deferred.Deferred<void, unknown>,
  ) =>
    Effect.gen(function* () {
      while (isCurrentSession(ctx.id)) {
        let shellState: ShellReducerState = INITIAL_SHELL_STATE;
        const stream = ctx.session.client[ORCHESTRATION_V2_WS_METHODS.subscribeShell]({
          requestCompletionMarker: true,
          acceptShellDeltas: true,
        });
        const exit = yield* stream.pipe(
          Stream.runForEach((item) =>
            Effect.gen(function* () {
              if (!isCurrentSession(ctx.id)) {
                return yield* Effect.fail(new ResyncStreamSignal());
              }
              shellState = applyShellStreamItem(shellState, item);
              if (shellState.needsSnapshot) {
                return yield* Effect.fail(new ResyncStreamSignal());
              }
              if (shellState.snapshot !== undefined) {
                currentShell = shellState.snapshot;
                yield* Deferred.succeed(shellReady, undefined);
                emit();
              }
            }),
          ),
          Effect.exit,
        );

        if (Exit.isSuccess(exit)) {
          return;
        }
        if (Cause.hasInterruptsOnly(exit.cause)) {
          return;
        }
        if (extractFailureValue(exit.cause) instanceof ResyncStreamSignal) {
          if (!isCurrentSession(ctx.id)) return;
          continue;
        }
        return yield* Effect.failCause(exit.cause);
      }
    });

  // When the current session became ready; 0 until then. A session always ends with an error, so the
  // retry loop reads this instead of a result.
  let connectedAtMs = 0;

  const runSingleSession = (isInitial: boolean) =>
    Effect.gen(function* () {
      const prepared = yield* Effect.tryPromise({
        try: () => host.prepare(),
        catch: (error) => error,
      });
      if (closed) return;

      const compatError = orchestrationProtocolCompatibilityError(prepared.descriptor);
      if (compatError !== null) {
        return yield* Effect.fail(new BlockedConnectionError(formatError(compatError)));
      }

      const { target, socketUrl } = normalizePreparedTarget(prepared);
      const sessionScope = Scope.makeUnsafe("sequential");
      const sessionId = ++sessionCounter;
      let ctx: SessionContext | undefined;

      const teardownSession = Effect.gen(function* () {
        if (activeSession?.id === sessionId) {
          activeSession = null;
        }
        yield* Scope.close(sessionScope, Exit.void).pipe(Effect.ignore);
      });

      const outcome = yield* Effect.gen(function* () {
        const factory = yield* make({
          omitKeybindings: true,
          usageLimitSources: true,
          ...(options.pingIntervalMs !== undefined
            ? { pingInterval: Duration.millis(options.pingIntervalMs) }
            : {}),
        }).pipe(Effect.provide(wsLayer));

        const session = yield* factory
          .connect({
            environmentId: prepared.descriptor.environmentId,
            label: prepared.descriptor.label,
            httpBaseUrl: prepared.httpBaseUrl,
            socketUrl,
            target,
            descriptor: prepared.descriptor,
            httpAuthorization: null,
          })
          .pipe(Scope.provide(sessionScope));

        ctx = { id: sessionId, session, scope: sessionScope, threadFiber: undefined };
        activeSession = ctx;

        const initialConfig = yield* session.initialConfig.pipe(
          Effect.timeout(Duration.millis(startupTimeoutMs)),
        );
        if (closed || !isCurrentSession(sessionId)) {
          return;
        }
        currentConfig = initialConfig;

        const shellReady = yield* Deferred.make<void, unknown>();
        const sessionFailed = yield* Deferred.make<never, unknown>();

        const reportFailure = (cause: Cause.Cause<unknown>) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Deferred.failCause(sessionFailed, cause).pipe(Effect.asVoid);

        // These streams never end on their own either. If one does while the socket is up, start a new
        // connection: otherwise settings or the chat list silently stop updating while "ready".
        const ended = (what: string) =>
          isCurrentSession(sessionId) ? reportFailure(Cause.fail(new Error(`${what} updates stopped`))) : Effect.void;

        yield* runConfigStream(ctx).pipe(
          Effect.onExit((exit) => (Exit.isFailure(exit) ? reportFailure(exit.cause) : ended("Settings"))),
          Effect.forkIn(sessionScope),
        );

        yield* runShellStream(ctx, shellReady).pipe(
          Effect.onExit((exit) =>
            Exit.isFailure(exit)
              ? Effect.all([
                  Deferred.failCause(shellReady, exit.cause).pipe(Effect.ignore),
                  reportFailure(exit.cause),
                ]).pipe(Effect.asVoid)
              : ended("Chat list"),
          ),
          Effect.forkIn(sessionScope),
        );

        if (selectedThreadId !== null) {
          startThreadSubscription(ctx, selectedThreadId, selectionEpoch);
        }

        // A subscription can end before its first snapshot while the socket stays open.
        yield* Effect.raceFirst(
          Deferred.await(shellReady),
          Effect.raceFirst(session.closed, Deferred.await(sessionFailed)),
        ).pipe(
          Effect.timeout(Duration.millis(startupTimeoutMs)),
        );

        if (closed || !isCurrentSession(sessionId)) {
          return;
        }

        connectedAtMs = Date.now();
        // A projection from the previous connection may hold answered requests or finished turns.
        if (ctx.projectedEpoch !== selectionEpoch) currentProjection = undefined;
        connection = "ready";
        // The thread may already have failed while the shell was loading; that is still true now.
        lastError = ctx.subscribedEpoch === selectionEpoch ? ctx.threadError : undefined;
        // The selection may have changed while connecting, when select() could not subscribe yet.
        // That includes having closed the thread, which must also end the stream started above.
        if (ctx.subscribedEpoch !== selectionEpoch) {
          startThreadSubscription(ctx, selectedThreadId, selectionEpoch);
        }
        emit();
        if (initialPending) {
          initialPending = false;
          yield* Deferred.succeed(initialReady, undefined);
        }

        yield* Effect.raceFirst(session.closed, Deferred.await(sessionFailed));
      }).pipe(Effect.ensuring(teardownSession), Effect.exit);

      if (Exit.isSuccess(outcome)) {
        return;
      }
      if (Cause.hasInterruptsOnly(outcome.cause)) {
        return;
      }
      if (isBlockedFailure(outcome.cause)) {
        return yield* Effect.fail(new BlockedConnectionError(formatError(outcome.cause)));
      }
      return yield* Effect.failCause(outcome.cause);
    });

  const initialReady = Effect.runSync(Deferred.make<void, Error>());

  const loopEffect = Effect.gen(function* () {
    let attempt = 0;

    while (!closed) {
      connectedAtMs = 0;
      const exit = yield* runSingleSession(initialPending).pipe(Effect.exit);

      if (closed) return;
      if (connectedAtMs > 0 && Date.now() - connectedAtMs >= BACKOFF_RESET_AFTER_MS) attempt = 0;

      if (Exit.isSuccess(exit)) {
        lastError = "Disconnected from T3 server.";
      } else {
        if (Cause.hasInterruptsOnly(exit.cause)) return;
        const message = formatError(exit.cause);
        const blocked = isBlockedFailure(exit.cause);
        if (initialPending) {
          initialPending = false;
          yield* Deferred.fail(initialReady, new Error(message));
          return;
        }
        connection = "disconnected";
        lastError = message;
        emit();
        if (blocked) {
          return;
        }
      }

      if (Exit.isSuccess(exit)) {
        connection = "disconnected";
        emit();
      }

      const delayMs = Math.min(retryBaseDelayMs * 2 ** attempt, retryMaxDelayMs);
      attempt = Math.min(attempt + 1, 16);
      yield* Effect.sleep(Duration.millis(delayMs));
      if (closed) return;

      connection = "connecting";
      lastError = undefined;
      emit();
    }
  });

  const loopFiber = Effect.runFork(loopEffect);

  const engine: Engine = {
    subscribe(listener: (state: Snapshot) => void): () => void {
      listeners.add(listener);
      try {
        listener(snapshot);
      } catch {
        // Ignore immediate listener errors.
      }
      return () => {
        listeners.delete(listener);
      };
    },

    select(threadId: string | null): void {
      if (closed || threadId === selectedThreadId) return;
      selectedThreadId = threadId;
      selectionEpoch += 1;
      const epoch = selectionEpoch;
      currentProjection = undefined;
      if (connection === "ready") lastError = undefined;
      emit();
      if (activeSession !== null && connection === "ready") {
        startThreadSubscription(activeSession, threadId, epoch);
      }
    },

    async dispatch(command: OrchestrationV2Command): Promise<void> {
      if (closed) {
        throw new Error("T3 engine is closed");
      }
      const ctx = activeSession;
      if (ctx === null || connection !== "ready") {
        throw new Error("Not connected to T3 server");
      }
      const exit = await Effect.runPromiseExit(
        ctx.session.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](command),
      );
      if (Exit.isSuccess(exit)) {
        return;
      }
      if (isLostTransportCause(exit.cause)) {
        throw new Error("Connection lost while dispatching command; command outcome is unknown");
      }
      if (isRpcClientError(extractFailureValue(exit.cause))) {
        throw new Error(`Transport error while dispatching command: ${formatError(exit.cause)}`);
      }
      throw new Error(formatError(exit.cause));
    },

    close(): Promise<void> {
      if (closePromise !== undefined) return closePromise;
      closePromise = (async () => {
        closed = true;
        sessionCounter += 1;
        selectionEpoch += 1;
        const sessionToClose = activeSession;
        activeSession = null;

        await Effect.runPromise(
          Effect.all([
            Fiber.interrupt(loopFiber).pipe(Effect.ignore),
            sessionToClose !== null
              ? Scope.close(sessionToClose.scope, Exit.void).pipe(Effect.ignore)
              : Effect.void,
          ]),
        );

        connection = "disconnected";
        lastError = undefined;
        emit();
        listeners.clear();
      })();
      return closePromise;
    },
  };

  try {
    await Effect.runPromise(Deferred.await(initialReady));
    return engine;
  } catch (error) {
    await engine.close();
    throw error instanceof Error ? error : new Error(formatError(error));
  }
}
