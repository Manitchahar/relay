import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2Command,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadStreamItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ServerConfig,
  ServerConfigStreamEvent,
  ServerProvider,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

import type { Host, Snapshot } from "../../src/api.ts";
import {
  applyConfigStreamEvent,
  applyShellStreamItem,
  connect,
  INITIAL_SHELL_STATE,
  initialThreadStreamState,
  reduceThreadStreamItem,
  type ShellReducerState,
  type ThreadStreamState,
} from "../../src/t3/index.ts";
import { fc, options } from "./support.ts";

const ENV_ID = EnvironmentId.make("env-prop-1");
const PROJECT_ID = ProjectId.make("proj-prop-1");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const CODEX_INSTANCE = ProviderInstanceId.make("codex");
const NOW = DateTime.makeUnsafe("2026-12-12T00:00:00.000Z");

const DESCRIPTOR: ExecutionEnvironmentDescriptor = {
  environmentId: ENV_ID,
  label: "Prop Test Host",
  platform: { os: "windows", arch: "x64" },
  serverVersion: "0.1.15",
  orchestrationProtocolVersion: 2,
  capabilities: {
    repositoryIdentity: true,
    connectionProbe: true,
  },
};

const PROVIDER_READY = Schema.decodeSync(ServerProvider)({
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-12T00:00:00.000Z",
  models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
  slashCommands: [],
});

const SERVER_CONFIG: ServerConfig = {
  environment: {
    environmentId: ENV_ID,
    label: "Prop Test Host",
    platform: { os: "windows", arch: "x64" },
    serverVersion: "0.1.15",
    capabilities: { repositoryIdentity: true, connectionProbe: true },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["bearer-access-token"],
    sessionCookieName: "t3_session",
  },
  cwd: "C:\\workspace\\demo",
  keybindingsConfigPath: "C:\\workspace\\demo\\keybindings.json",
  keybindings: [],
  issues: [],
  providers: [PROVIDER_READY],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "C:\\logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
  },
  settings: DEFAULT_SERVER_SETTINGS,
};

const encodeConfigEvent = Schema.encodeSync(ServerConfigStreamEvent);
const encodeShellItem = Schema.encodeSync(OrchestrationV2ShellStreamItem);
const encodeThreadItem = Schema.encodeSync(OrchestrationV2ThreadStreamItem);

function makeThreadShell(id: ThreadId, title: string): OrchestrationV2ThreadShell {
  return Schema.decodeSync(OrchestrationV2ThreadShell)({
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: PROJECT_ID,
    title,
    providerInstanceId: CODEX_INSTANCE,
    modelSelection: { instanceId: CODEX_INSTANCE, model: "gpt-5" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
  });
}

function makeShellSnapshot(
  sequence: number,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: 1,
    snapshotSequence: sequence,
    projects: [
      {
        id: PROJECT_ID,
        title: "demo",
        workspaceRoot: "C:\\workspace\\demo",
        defaultModelSelection: { instanceId: CODEX_INSTANCE, model: "gpt-5" },
        scripts: [],
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ],
    threads: [...threads],
    archivedThreads: [],
  };
}

function makeThreadProjection(
  id: ThreadId,
  title: string,
  text: string,
): OrchestrationV2ThreadProjection {
  const msgId = MessageId.make(`msg-${id}`);
  const runId = RunId.make(`run-${id}`);
  const itemId = TurnItemId.make(`item-${id}`);
  return Schema.decodeSync(OrchestrationV2ThreadProjection)({
    thread: {
      createdBy: "user",
      creationSource: "web",
      id,
      projectId: PROJECT_ID,
      title,
      providerInstanceId: CODEX_INSTANCE,
      modelSelection: { instanceId: CODEX_INSTANCE, model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: id,
      },
      forkedFrom: null,
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      deletedAt: null,
      settledAt: null,
    },
    runs: text
      ? [
          {
            id: runId,
            threadId: id,
            ordinal: 1,
            providerInstanceId: CODEX_INSTANCE,
            modelSelection: { instanceId: CODEX_INSTANCE, model: "gpt-5" },
            providerThreadId: null,
            userMessageId: msgId,
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: NOW,
            startedAt: NOW,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        ]
      : [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: text
      ? [
          {
            createdBy: "agent",
            creationSource: "provider",
            id: msgId,
            threadId: id,
            runId,
            nodeId: null,
            role: "assistant",
            text,
            attachments: [],
            streaming: true,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ]
      : [],
    plans: [],
    turnItems: text
      ? [
          {
            id: itemId,
            threadId: id,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            type: "assistant_message",
            status: "running",
            title: null,
            startedAt: NOW,
            completedAt: null,
            updatedAt: NOW,
            messageId: msgId,
            text,
            streaming: true,
          },
        ]
      : [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: NOW,
  });
}

type RpcWireRequest = {
  readonly _tag: "Request";
  readonly id: string | number;
  readonly tag: string;
  readonly payload: Record<string, unknown>;
};

class MockSocket implements Socket.WebSocketLike {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = MockSocket.CONNECTING;
  readonly url: string;
  readonly requests: RpcWireRequest[] = [];
  readonly interrupts: Array<string | number> = [];
  readonly sentRaw: string[] = [];
  private readonly listeners = new Map<string, Set<(event: Socket.WebSocketEvent) => void>>();
  private readonly onRequestCallback: ((socket: MockSocket, req: RpcWireRequest) => void) | undefined;
  private readonly onInterruptCallback: ((socket: MockSocket, reqId: string | number) => void) | undefined;

  constructor(
    url: string,
    handlers: {
      onRequest?: ((socket: MockSocket, req: RpcWireRequest) => void) | undefined;
      onInterrupt?: ((socket: MockSocket, reqId: string | number) => void) | undefined;
      deferOpen?: boolean | undefined;
    },
  ) {
    this.url = url;
    this.onRequestCallback = handlers.onRequest;
    this.onInterruptCallback = handlers.onInterrupt;
    if (!handlers.deferOpen) {
      queueMicrotask(() => {
        this.openNow();
      });
    }
  }

  openNow() {
    if (this.readyState === MockSocket.CONNECTING) {
      this.readyState = MockSocket.OPEN;
      this.emit("open", { type: "open" });
    }
  }

  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: Socket.WebSocketEvent) => void,
    options?: { readonly once?: boolean },
  ) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    if (options?.once) {
      const wrapped = (event: Socket.WebSocketEvent) => {
        set.delete(wrapped);
        listener(event);
      };
      set.add(wrapped);
      return;
    }
    set.add(listener);
  }

  removeEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: Socket.WebSocketEvent) => void,
  ) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string | Uint8Array<ArrayBuffer>) {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    this.sentRaw.push(text);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (parsed._tag === "Ping") {
      this.sendJson({ _tag: "Pong" });
      return;
    }
    if (parsed._tag === "Request") {
      const req = parsed as unknown as RpcWireRequest;
      this.requests.push(req);
      queueMicrotask(() => {
        this.onRequestCallback?.(this, req);
      });
    } else if (parsed._tag === "Interrupt") {
      const reqId = parsed.requestId as string | number;
      this.interrupts.push(reqId);
      queueMicrotask(() => {
        this.onInterruptCallback?.(this, reqId);
      });
    }
  }

  close(code = 1000, reason = "") {
    if (this.readyState === MockSocket.CLOSED) return;
    this.readyState = MockSocket.CLOSED;
    this.emit("close", { type: "close", code, reason });
  }

  sendJson(value: unknown) {
    if (this.readyState !== MockSocket.OPEN) return;
    this.emit("message", { type: "message", data: JSON.stringify(value) });
  }

  sendChunk(requestId: string | number, values: ReadonlyArray<unknown>) {
    this.sendJson({ _tag: "Chunk", requestId, values });
  }

  sendExitSuccess(requestId: string | number, value: unknown) {
    this.sendJson({
      _tag: "Exit",
      requestId,
      exit: { _tag: "Success", value },
    });
  }

  sendExitFailure(requestId: string | number, cause: unknown) {
    this.sendJson({
      _tag: "Exit",
      requestId,
      exit: { _tag: "Failure", cause },
    });
  }

  private emit(type: string, event: Socket.WebSocketEvent) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 4));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const safeTextChunkArb = fc.stringMatching(/^[a-zA-Z0-9 _!-]{1,10}$/);

describe("C · T3 connection & reducer property tests", () => {
  it("B1-B4: model-based connection lifecycle (stream faults, select while connecting, stale projections, no write replay, fresh tickets)", async () => {
    type Action =
      | { readonly kind: "select"; readonly target: ThreadId | null }
      | { readonly kind: "updateText"; readonly threadId: ThreadId; readonly suffix: string; readonly viaDelta: boolean }
      | { readonly kind: "streamFail" }
      | { readonly kind: "streamEnd" }
      | { readonly kind: "dropSocket"; readonly holdNextShell: boolean; readonly waitForConnecting: boolean }
      | { readonly kind: "releaseShell" }
      | { readonly kind: "dispatch"; readonly mode: "succeed" | "dropBeforeReply" | "rpcFail" };

    const actionArb: fc.Arbitrary<Action> = fc.oneof(
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("select" as const),
          target: fc.constantFrom<ThreadId | null>(THREAD_A, THREAD_B, null),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("updateText" as const),
          threadId: fc.constantFrom(THREAD_A, THREAD_B),
          suffix: safeTextChunkArb,
          viaDelta: fc.boolean(),
        }),
      },
      { weight: 2, arbitrary: fc.constant({ kind: "streamFail" as const }) },
      { weight: 2, arbitrary: fc.constant({ kind: "streamEnd" as const }) },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("dropSocket" as const),
          holdNextShell: fc.boolean(),
          waitForConnecting: fc.boolean(),
        }),
      },
      { weight: 2, arbitrary: fc.constant({ kind: "releaseShell" as const }) },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("dispatch" as const),
          mode: fc.constantFrom<"succeed" | "dropBeforeReply" | "rpcFail">(
            "succeed",
            "dropBeforeReply",
            "rpcFail",
          ),
        }),
      },
    );

    const stats = {
      streamFailures: 0,
      streamEnds: 0,
      selectWhileConnecting: 0,
      reconnects: 0,
      writesSucceeded: 0,
      writesDropped: 0,
      writesRejectedOffline: 0,
    };

    await fc.assert(
      fc.asyncProperty(
        fc.array(actionArb, { minLength: 6, maxLength: 16 }),
        async (actions) => {
          const sockets: MockSocket[] = [];
          const ticketsSeen = new Set<string>();
          const dispatchCounts = new Map<string, number>();
          const serverText: Record<string, string> = {
            [THREAD_A]: "initA",
            [THREAD_B]: "initB",
          };

          let prepareCalls = 0;
          let shellSeq = 1;
          let holdNextShell = false;
          type PendingShell = { socket: MockSocket; reqId: string | number; session: number };
          let pendingShell: PendingShell | null = null;
          let nextDispatchMode: "succeed" | "dropBeforeReply" | "rpcFail" = "succeed";
          let cmdCounter = 0;

          type ThreadSub = {
            socket: MockSocket;
            reqId: string | number;
            threadId: ThreadId;
            session: number;
            seq: number;
            sentText: string;
            ended: boolean;
          };
          let activeSub: ThreadSub | null = null;
          // Accessors prevent TS control-flow analysis from narrowing closure-assigned state to `null`.
          const getPendingShell = (): PendingShell | null => pendingShell;
          const getActiveSub = (): ThreadSub | null => activeSub;

          const sendShellNow = (socket: MockSocket, reqId: string | number) => {
            const seq = ++shellSeq;
            const snap = makeShellSnapshot(seq, [
              makeThreadShell(THREAD_A, `A-${seq}`),
              makeThreadShell(THREAD_B, `B-${seq}`),
            ]);
            socket.sendChunk(reqId, [
              encodeShellItem({ kind: "snapshot", snapshot: snap }),
              encodeShellItem({ kind: "synchronized", throughSequence: seq }),
            ]);
          };

          const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
            const session = sockets.length;
            const ticket = new URL(url).searchParams.get("wsTicket") ?? "";
            assert.ok(ticket.startsWith("secret-ticket-"), `expected prepared ticket, got ${url}`);
            assert.equal(ticketsSeen.has(ticket), false, `ticket ${ticket} was reused across connections`);
            ticketsSeen.add(ticket);

            const sock = new MockSocket(url, {
              onRequest(s, req) {
                if (s.readyState !== MockSocket.OPEN) return;
                if (req.tag === WS_METHODS.subscribeServerConfig) {
                  s.sendChunk(req.id, [
                    encodeConfigEvent({
                      version: 1,
                      type: "snapshot",
                      config: { ...SERVER_CONFIG, cwd: `C:\\workspace\\s${session}` },
                    }),
                  ]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
                  if (holdNextShell) {
                    holdNextShell = false;
                    pendingShell = { socket: s, reqId: req.id, session };
                  } else {
                    sendShellNow(s, req.id);
                  }
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
                  const tid = req.payload.threadId as ThreadId;
                  const text = serverText[tid]!;
                  const seq = 10;
                  activeSub = {
                    socket: s,
                    reqId: req.id,
                    threadId: tid,
                    session,
                    seq,
                    sentText: text,
                    ended: false,
                  };
                  s.sendChunk(req.id, [
                    encodeThreadItem({
                      kind: "snapshot",
                      snapshotSequence: seq,
                      projection: makeThreadProjection(tid, `s${session}`, text),
                    }),
                    encodeThreadItem({ kind: "synchronized" }),
                  ]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
                  const cmdId = req.payload.commandId as string;
                  dispatchCounts.set(cmdId, (dispatchCounts.get(cmdId) ?? 0) + 1);
                  if (nextDispatchMode === "dropBeforeReply") {
                    stats.writesDropped += 1;
                    pendingShell = null;
                    if (activeSub?.socket === s) activeSub = null;
                    s.close(1006, "drop-during-write");
                  } else if (nextDispatchMode === "rpcFail") {
                    s.sendExitFailure(req.id, [{ _tag: "Die", defect: "write-failed" }]);
                  } else {
                    stats.writesSucceeded += 1;
                    s.sendExitSuccess(req.id, { sequence: ++shellSeq });
                  }
                }
              },
              onInterrupt(s, reqId) {
                if (activeSub && activeSub.socket === s && activeSub.reqId === reqId) {
                  activeSub.ended = true;
                  activeSub = null;
                }
              },
            });
            sockets.push(sock);
            return sock;
          });

          const host: Host = {
            owned: true,
            async prepare() {
              prepareCalls += 1;
              return {
                descriptor: DESCRIPTOR,
                httpBaseUrl: "http://127.0.0.1:4567",
                socketUrl: `ws://127.0.0.1:4567/ws?wsTicket=secret-ticket-${prepareCalls}`,
              };
            },
            async close() {},
          };

          const engine = await connect(host, {
            webSocketLayer: wsLayer,
            startupTimeoutMs: 2000,
            retryBaseDelayMs: 5,
            retryMaxDelayMs: 12,
          });

          let modelSelected: ThreadId | null = null;
          const readyViolations: string[] = [];
          let lastSnapshot: Snapshot | undefined;

          const unsub = engine.subscribe((snap) => {
            lastSnapshot = snap;
            if (snap.error?.includes("secret-ticket")) {
              readyViolations.push(`secret leaked in error: ${snap.error}`);
            }
            if (snap.connection === "ready" && snap.projection !== undefined) {
              const currentSession = sockets.length - 1;
              if (snap.projection.thread.id !== modelSelected) {
                readyViolations.push(
                  `ready showed unselected thread ${snap.projection.thread.id} (expected ${modelSelected})`,
                );
              }
              if (snap.projection.thread.title !== `s${currentSession}`) {
                readyViolations.push(
                  `ready showed stale connection projection ${snap.projection.thread.title} on s${currentSession}`,
                );
              }
            }
          });

          try {
            for (const action of actions) {
              switch (action.kind) {
                case "select": {
                  if (lastSnapshot?.connection === "connecting") {
                    stats.selectWhileConnecting += 1;
                  }
                  modelSelected = action.target;
                  engine.select(action.target);
                  break;
                }
                case "updateText": {
                  const nextText = `${serverText[action.threadId]!}${action.suffix}`;
                  serverText[action.threadId] = nextText;
                  const sub = getActiveSub();
                  if (
                    sub !== null &&
                    !sub.ended &&
                    sub.socket.readyState === MockSocket.OPEN &&
                    sub.threadId === action.threadId &&
                    sub.session === sockets.length - 1
                  ) {
                    sub.seq += 1;
                    if (action.viaDelta && sub.sentText.length > 0) {
                      sub.socket.sendChunk(sub.reqId, [
                        encodeThreadItem({
                          kind: "text-delta",
                          sequence: sub.seq,
                          target: "message",
                          id: MessageId.make(`msg-${action.threadId}`),
                          mirrorItemId: TurnItemId.make(`item-${action.threadId}`),
                          offset: sub.sentText.length,
                          chunk: action.suffix,
                          occurredAt: NOW,
                        }),
                      ]);
                    } else {
                      sub.socket.sendChunk(sub.reqId, [
                        encodeThreadItem({
                          kind: "snapshot",
                          snapshotSequence: sub.seq,
                          projection: makeThreadProjection(
                            action.threadId,
                            `s${sub.session}`,
                            nextText,
                          ),
                        }),
                      ]);
                    }
                    sub.sentText = nextText;
                  }
                  break;
                }
                case "streamFail": {
                  const sub = getActiveSub();
                  if (
                    sub !== null &&
                    !sub.ended &&
                    sub.socket.readyState === MockSocket.OPEN
                  ) {
                    stats.streamFailures += 1;
                    sub.ended = true;
                    sub.socket.sendExitFailure(sub.reqId, [
                      { _tag: "Die", defect: "stream-boom" },
                    ]);
                  }
                  break;
                }
                case "streamEnd": {
                  const sub = getActiveSub();
                  if (
                    sub !== null &&
                    !sub.ended &&
                    sub.socket.readyState === MockSocket.OPEN
                  ) {
                    stats.streamEnds += 1;
                    sub.ended = true;
                    sub.socket.sendExitSuccess(sub.reqId, null);
                  }
                  break;
                }
                case "dropSocket": {
                  const current = sockets.at(-1);
                  if (current && current.readyState !== MockSocket.CLOSED) {
                    const beforeCount = sockets.length;
                    holdNextShell = action.holdNextShell;
                    pendingShell = null;
                    activeSub = null;
                    current.close(1006, "dropped");
                    stats.reconnects += 1;
                    if (action.waitForConnecting && action.holdNextShell) {
                      await waitFor(
                        () => sockets.length > beforeCount && getPendingShell() !== null,
                        1500,
                        "reconnect with held shell",
                      );
                    }
                  }
                  break;
                }
                case "releaseShell": {
                  const held = getPendingShell();
                  if (held !== null && held.socket.readyState === MockSocket.OPEN) {
                    const { socket, reqId } = held;
                    pendingShell = null;
                    sendShellNow(socket, reqId);
                  }
                  break;
                }
                case "dispatch": {
                  const cmdId = `cmd-prop-${++cmdCounter}`;
                  const cmd = Schema.decodeSync(OrchestrationV2Command)({
                    commandId: cmdId,
                    type: "thread.archive",
                    threadId: THREAD_A,
                  });
                  nextDispatchMode = action.mode;
                  if (lastSnapshot?.connection !== "ready") {
                    stats.writesRejectedOffline += 1;
                    await assert.rejects(() => engine.dispatch(cmd), /Not connected/);
                    assert.equal(dispatchCounts.get(cmdId) ?? 0, 0);
                  } else if (action.mode === "succeed") {
                    await engine.dispatch(cmd);
                  } else {
                    await assert.rejects(() => engine.dispatch(cmd));
                  }
                  break;
                }
              }
              await delay(1);
            }

            // Settle: ensure no shell snapshot stays held, then wait for ready + exact state
            holdNextShell = false;
            const heldAtSettle = getPendingShell();
            if (heldAtSettle !== null) {
              const { socket, reqId } = heldAtSettle;
              pendingShell = null;
              if (socket.readyState === MockSocket.OPEN) {
                sendShellNow(socket, reqId);
              }
            }

            await waitFor(() => {
              const held = getPendingShell();
              if (held !== null) {
                const { socket, reqId } = held;
                pendingShell = null;
                if (socket.readyState === MockSocket.OPEN) {
                  sendShellNow(socket, reqId);
                }
              }
              if (!lastSnapshot || lastSnapshot.connection !== "ready") return false;
              if (lastSnapshot.error !== undefined) return false;
              if (modelSelected === null) return lastSnapshot.projection === undefined;
              const currentSession = sockets.length - 1;
              return (
                lastSnapshot.projection?.thread.id === modelSelected &&
                lastSnapshot.projection.thread.title === `s${currentSession}` &&
                lastSnapshot.projection.messages[0]?.text === serverText[modelSelected]
              );
            }, 2500, "settled ready state matching model");

            assert.deepEqual(readyViolations, []);
            assert.equal(prepareCalls, sockets.length, "each socket must use one freshly prepared ticket");
            for (const [cmdId, count] of dispatchCounts) {
              assert.ok(count <= 1, `write ${cmdId} was replayed (${count} times)`);
            }
          } finally {
            unsub();
            await engine.close();
          }
        },
      ),
      options<[Action[]]>(35, {
        // Ends on a selection made while connecting (held shell), with no later select,
        // so settling depends on that selection being subscribed once ready.
        examples: [[[
          { kind: "select", target: THREAD_A },
          { kind: "updateText", threadId: THREAD_A, suffix: "x", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "y", viaDelta: false },
          { kind: "streamFail" },
          { kind: "select", target: THREAD_B },
          { kind: "updateText", threadId: THREAD_B, suffix: "x", viaDelta: false },
          { kind: "updateText", threadId: THREAD_B, suffix: "y", viaDelta: false },
          { kind: "streamEnd" },
          { kind: "select", target: THREAD_A },
          { kind: "updateText", threadId: THREAD_A, suffix: "z", viaDelta: false },
          { kind: "dispatch", mode: "succeed" },
          { kind: "dispatch", mode: "dropBeforeReply" },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "updateText", threadId: THREAD_A, suffix: "f", viaDelta: false },
          { kind: "dropSocket", holdNextShell: true, waitForConnecting: true },
          { kind: "select", target: THREAD_B },
          { kind: "releaseShell" },
          { kind: "updateText", threadId: THREAD_B, suffix: "q", viaDelta: false },
        ]]],
      }),
    );

    assert.ok(stats.streamFailures > 0, "expected stream failures to be exercised");
    assert.ok(stats.streamEnds > 0, "expected stream ends to be exercised");
    assert.ok(stats.selectWhileConnecting > 0, "expected select() during connecting to be exercised");
    assert.ok(stats.reconnects > 0, "expected reconnects to be exercised");
    assert.ok(stats.writesSucceeded > 0, "expected successful dispatches");
    assert.ok(stats.writesDropped > 0, "expected in-flight dropped dispatches");
  });

  it("B1: live thread stream failure or clean end surfaces error while ready and recovers on same socket", async () => {
    const stats = { failed: 0, ended: 0 };

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            mode: fc.constantFrom<"fail" | "end">("fail", "end"),
            initialText: safeTextChunkArb,
            recoveredText: safeTextChunkArb,
          }),
          { minLength: 1, maxLength: 4 },
        ),
        async (faults) => {
          const sockets: MockSocket[] = [];
          let calls = 0;
          let activeReqId: string | number = 0;
          let currentText = faults[0]!.initialText;

          const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
            const sock = new MockSocket(url, {
              onRequest(s, req) {
                if (req.tag === WS_METHODS.subscribeServerConfig) {
                  s.sendChunk(req.id, [
                    encodeConfigEvent({ version: 1, type: "snapshot", config: SERVER_CONFIG }),
                  ]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
                  const snap = makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]);
                  s.sendChunk(req.id, [
                    encodeShellItem({ kind: "snapshot", snapshot: snap }),
                    encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
                  ]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
                  calls += 1;
                  activeReqId = req.id;
                  s.sendChunk(req.id, [
                    encodeThreadItem({
                      kind: "snapshot",
                      snapshotSequence: calls * 10,
                      projection: makeThreadProjection(THREAD_A, "A", currentText),
                    }),
                    encodeThreadItem({ kind: "synchronized" }),
                  ]);
                }
              },
            });
            sockets.push(sock);
            return sock;
          });

          const host: Host = {
            owned: true,
            prepare: async () => ({
              descriptor: DESCRIPTOR,
              httpBaseUrl: "http://127.0.0.1:4567",
              socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=b1-ticket",
            }),
            close: async () => {},
          };

          const engine = await connect(host, {
            webSocketLayer: wsLayer,
            startupTimeoutMs: 2000,
            retryBaseDelayMs: 5,
            retryMaxDelayMs: 10,
          });
          const snapshots: Snapshot[] = [];
          const unsub = engine.subscribe((s) => snapshots.push(s));

          try {
            engine.select(THREAD_A);
            await waitFor(
              () => snapshots.at(-1)?.projection?.messages[0]?.text === currentText,
              1500,
              "initial B1 projection",
            );

            for (const fault of faults) {
              const startIdx = snapshots.length;
              const prevCalls = calls;
              const nextText = `${fault.recoveredText}-${prevCalls}`;
              currentText = nextText;

              if (fault.mode === "fail") {
                stats.failed += 1;
                sockets[0]!.sendExitFailure(activeReqId, [{ _tag: "Die", defect: "boom" }]);
              } else {
                stats.ended += 1;
                sockets[0]!.sendExitSuccess(activeReqId, null);
              }

              await waitFor(
                () =>
                  calls > prevCalls &&
                  snapshots.at(-1)?.projection?.messages[0]?.text === nextText &&
                  snapshots.at(-1)?.error === undefined,
                1500,
                "B1 stream recovery",
              );

              const duringFault = snapshots.slice(startIdx);
              assert.equal(sockets.length, 1, "socket must stay up during thread stream retry");
              assert.ok(
                duringFault.some(
                  (s) =>
                    s.connection === "ready" &&
                    /Thread updates (failed|stopped)/.test(s.error ?? ""),
                ),
                "thread stream fault must emit an error while ready instead of freezing silently",
              );
            }
          } finally {
            unsub();
            await engine.close();
          }
        },
      ),
      options<[{ mode: "fail" | "end"; initialText: string; recoveredText: string }[]]>(25, {
        examples: [[[
          { mode: "fail", initialText: "init", recoveredText: "recA" },
          { mode: "end", initialText: "init", recoveredText: "recB" },
        ]]],
      }),
    );

    assert.ok(stats.failed > 0);
    assert.ok(stats.ended > 0);
  });

  it("B1: the chat list and settings keep updating after their live stream fails or ends", async () => {
    const seen = { shellfail: 0, shellend: 0, configfail: 0, configend: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({ stream: fc.constantFrom<"shell" | "config">("shell", "config"), mode: fc.constantFrom<"fail" | "end">("fail", "end") }),
          { minLength: 1, maxLength: 3 },
        ),
        async (faults) => {
          let version = 1;
          const live: Partial<Record<"shell" | "config", { socket: MockSocket; id: string | number }>> = {};
          const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike =>
            new MockSocket(url, {
              onRequest(s, req) {
                if (req.tag === WS_METHODS.subscribeServerConfig) {
                  live.config = { socket: s, id: req.id };
                  s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: { ...SERVER_CONFIG, cwd: `v${version}` } })]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
                  live.shell = { socket: s, id: req.id };
                  s.sendChunk(req.id, [
                    encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(version, [makeThreadShell(THREAD_A, `v${version}`)]) }),
                    encodeShellItem({ kind: "synchronized", throughSequence: version }),
                  ]);
                }
              },
            }));
          let tickets = 0;
          const host: Host = {
            owned: true,
            prepare: async () => ({ descriptor: DESCRIPTOR, httpBaseUrl: "http://127.0.0.1:4567", socketUrl: `ws://127.0.0.1:4567/ws?wsTicket=t${++tickets}` }),
            close: async () => {},
          };
          const engine = await connect(host, { webSocketLayer: wsLayer, startupTimeoutMs: 2000, retryBaseDelayMs: 5, retryMaxDelayMs: 10 });
          let last: Snapshot | undefined;
          engine.subscribe((s) => { last = s; });
          const title = () => last?.shell?.threads.find((t) => t.id === THREAD_A)?.title;
          try {
            await waitFor(() => title() === "v1" && last?.config?.cwd === "v1", 1500, "first chat list and settings");
            for (const { stream, mode } of faults) {
              version += 1; // the server moved on: only a live subscription can learn this
              seen[`${stream}${mode}`] += 1;
              const { socket, id } = live[stream]!;
              if (mode === "fail") socket.sendExitFailure(id, [{ _tag: "Die", defect: "boom" }]);
              else socket.sendExitSuccess(id, null);
              await waitFor(
                () => last?.connection === "ready" && (stream === "shell" ? title() : last.config?.cwd) === `v${version}`,
                1500, `${stream} updates after the stream ${mode}s`,
              );
            }
          } finally {
            await engine.close();
          }
        },
      ),
      options<[{ stream: "shell" | "config"; mode: "fail" | "end" }[]]>(20, {
        examples: [[[
          { stream: "shell", mode: "fail" },
          { stream: "shell", mode: "end" },
          { stream: "config", mode: "fail" },
          { stream: "config", mode: "end" },
        ]]],
      }),
    );
    for (const [name, count] of Object.entries(seen)) assert.ok(count > 0, `${name} was exercised`);
  });

  it("B3: thread projection error clears old copy and is never masked while ready", async () => {
    const stats = { whileReady: 0, whileConnecting: 0 };

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<"whileReady" | "whileConnecting">("whileReady", "whileConnecting"),
        fc.stringMatching(/^[a-zA-Z0-9]{3,10}( [a-zA-Z0-9]{2,8})?$/),
        async (timing, reason) => {
          const sockets: MockSocket[] = [];
          let holdShell = false;
          let releaseShell: (() => void) | undefined;
          let failWithProjectionError = false;
          let liveThreadReqId: string | number = 0;

          const sendProjectionError = (s: MockSocket, id: string | number) => {
            s.sendExitFailure(id, [
              {
                _tag: "Fail",
                error: {
                  _tag: "OrchestrationV2GetThreadProjectionError",
                  threadId: THREAD_A,
                  message: reason,
                },
              },
            ]);
          };

          const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
            const session = sockets.length;
            const sock = new MockSocket(url, {
              onRequest(s, req) {
                if (req.tag === WS_METHODS.subscribeServerConfig) {
                  s.sendChunk(req.id, [
                    encodeConfigEvent({ version: 1, type: "snapshot", config: SERVER_CONFIG }),
                  ]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
                  const send = () => {
                    const snap = makeShellSnapshot(session + 1, [makeThreadShell(THREAD_A, "A")]);
                    s.sendChunk(req.id, [
                      encodeShellItem({ kind: "snapshot", snapshot: snap }),
                      encodeShellItem({ kind: "synchronized", throughSequence: session + 1 }),
                    ]);
                  };
                  if (holdShell) {
                    releaseShell = send;
                  } else {
                    send();
                  }
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
                  liveThreadReqId = req.id;
                  if (failWithProjectionError) {
                    sendProjectionError(s, req.id);
                  } else {
                    s.sendChunk(req.id, [
                      encodeThreadItem({
                        kind: "snapshot",
                        snapshotSequence: 10,
                        projection: makeThreadProjection(THREAD_A, `s${session}`, "old-text"),
                      }),
                      encodeThreadItem({ kind: "synchronized" }),
                    ]);
                  }
                }
              },
            });
            sockets.push(sock);
            return sock;
          });

          const host: Host = {
            owned: true,
            prepare: async () => ({
              descriptor: DESCRIPTOR,
              httpBaseUrl: "http://127.0.0.1:4567",
              socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=b3-ticket",
            }),
            close: async () => {},
          };

          const engine = await connect(host, {
            webSocketLayer: wsLayer,
            startupTimeoutMs: 2000,
            retryBaseDelayMs: 5,
            retryMaxDelayMs: 10,
          });
          let last: Snapshot | undefined;
          const unsub = engine.subscribe((s) => {
            last = s;
          });

          try {
            engine.select(THREAD_A);
            await waitFor(
              () => last?.projection?.messages[0]?.text === "old-text",
              1500,
              "initial thread A projection",
            );

            if (timing === "whileReady") {
              stats.whileReady += 1;
              sendProjectionError(sockets[0]!, liveThreadReqId);
              await waitFor(
                () => last?.projection === undefined && last?.error !== undefined,
                1500,
                "projection error while ready",
              );
              assert.equal(last?.connection, "ready");
              assert.equal(last?.projection, undefined);
              assert.ok(last?.error?.includes(reason), `expected error containing ${reason}, got ${last?.error}`);
            } else {
              stats.whileConnecting += 1;
              holdShell = true;
              failWithProjectionError = true;
              sockets[0]!.close(1006, "drop");
              await waitFor(() => releaseShell !== undefined, 1500, "shell held on reconnect");
              // Let the eager subscribeThread projection error arrive before shell completes
              await delay(15);
              releaseShell!();
              await waitFor(() => last?.connection === "ready", 1500, "ready after reconnect");
              assert.equal(last?.projection, undefined);
              assert.ok(
                last?.error?.includes(reason),
                `thread projection error arriving before shell snapshot was masked on ready (error=${String(last?.error)})`,
              );
            }
          } finally {
            unsub();
            await engine.close();
          }
        },
      ),
      options<["whileReady" | "whileConnecting", string]>(20, {
        examples: [
          ["whileReady", "reason1"],
          ["whileConnecting", "reason1"],
        ],
      }),
    );

    assert.ok(stats.whileReady > 0);
    assert.ok(stats.whileConnecting > 0);
  });

  it("B5: engine.close() resolves from any state and stops all further sockets, prepare() calls, and notifications", async () => {
    const states = [
      "connected", "wsConnecting", "initialConfigPending", "shellPending", "waitingToRetry", "threadRetrySleep",
    ] as const;
    type CloseState = typeof states[number];

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...states),
        async (targetState) => {
          const sockets: MockSocket[] = [];
          let prepareCalls = 0;
          let holdSocketOpen = false;
          let holdInitialConfig = false;
          let holdShell = false;
          let configSeenOnReconnect = false;
          let shellSeenOnReconnect = false;
          let activeThreadReqId: string | number = 0;

          const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
            const session = sockets.length;
            const sock = new MockSocket(url, {
              deferOpen: session > 0 && holdSocketOpen,
              onRequest(s, req) {
                if (req.tag === WS_METHODS.subscribeServerConfig) {
                  if (session > 0 && holdInitialConfig) {
                    configSeenOnReconnect = true;
                    return;
                  }
                  s.sendChunk(req.id, [
                    encodeConfigEvent({ version: 1, type: "snapshot", config: SERVER_CONFIG }),
                  ]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
                  if (session > 0 && holdShell) {
                    shellSeenOnReconnect = true;
                    return;
                  }
                  const snap = makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]);
                  s.sendChunk(req.id, [
                    encodeShellItem({ kind: "snapshot", snapshot: snap }),
                    encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
                  ]);
                } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
                  activeThreadReqId = req.id;
                  s.sendChunk(req.id, [
                    encodeThreadItem({
                      kind: "snapshot",
                      snapshotSequence: 10,
                      projection: makeThreadProjection(THREAD_A, `s${session}`, "live"),
                    }),
                    encodeThreadItem({ kind: "synchronized" }),
                  ]);
                }
              },
            });
            sockets.push(sock);
            return sock;
          });

          const host: Host = {
            owned: true,
            prepare: async () => {
              prepareCalls += 1;
              return {
                descriptor: DESCRIPTOR,
                httpBaseUrl: "http://127.0.0.1:4567",
                socketUrl: `ws://127.0.0.1:4567/ws?wsTicket=b5-${prepareCalls}`,
              };
            },
            close: async () => {},
          };

          const engine = await connect(host, {
            webSocketLayer: wsLayer,
            startupTimeoutMs: 2000,
            retryBaseDelayMs: targetState === "waitingToRetry" ? 40 : 6,
            retryMaxDelayMs: targetState === "waitingToRetry" ? 80 : 12,
          });
          let notifications = 0;
          const unsub = engine.subscribe(() => {
            notifications += 1;
          });

          try {
            if (targetState === "connected") {
              engine.select(THREAD_A);
              await waitFor(() => activeThreadReqId !== 0, 1500, "connected thread sub");
            } else if (targetState === "waitingToRetry") {
              sockets[0]!.close(1006, "drop");
              await delay(8); // inside retry sleep (40ms)
            } else if (targetState === "wsConnecting") {
              holdSocketOpen = true;
              sockets[0]!.close(1006, "drop");
              await waitFor(() => sockets.length >= 2, 1500, "second socket connecting");
            } else if (targetState === "initialConfigPending") {
              holdInitialConfig = true;
              sockets[0]!.close(1006, "drop");
              await waitFor(() => configSeenOnReconnect, 1500, "initialConfig pending");
            } else if (targetState === "shellPending") {
              holdShell = true;
              sockets[0]!.close(1006, "drop");
              await waitFor(() => shellSeenOnReconnect, 1500, "shell pending");
            } else if (targetState === "threadRetrySleep") {
              engine.select(THREAD_A);
              await waitFor(() => activeThreadReqId !== 0, 1500, "thread sub active");
              sockets[0]!.sendExitSuccess(activeThreadReqId, null);
              await delay(2); // inside thread retry sleep
            }

            await Promise.race([
              engine.close(),
              delay(1500).then(() => {
                throw new Error(`engine.close() hung in state ${targetState}`);
              }),
            ]);

            const socketsAfter = sockets.length;
            const preparesAfter = prepareCalls;
            const notificationsAfter = notifications;

            // Exercise post-close stillness and reject late activity
            engine.select(THREAD_B);
            for (const s of sockets) {
              assert.equal(s.readyState, MockSocket.CLOSED);
              s.sendJson({ _tag: "Chunk", requestId: 1, values: [] });
            }
            await delay(60);

            assert.equal(sockets.length, socketsAfter, `new socket opened after close() in ${targetState}`);
            assert.equal(prepareCalls, preparesAfter, `new prepare() called after close() in ${targetState}`);
            assert.equal(notifications, notificationsAfter, `notification fired after close() in ${targetState}`);
          } finally {
            unsub();
            await engine.close();
          }
        },
      ),
      // Exercise every shutdown point before random repetitions probe timing races.
      options<[CloseState]>(30, { examples: states.map(state => [state]) }),
    );
  });

  it("B6: shell reducer ignores duplicates/out-of-order deltas and requests fresh snapshot on missing patch target or snapshot-required", () => {
    type ShellOp =
      | { readonly kind: "snapshot"; readonly seq: number; readonly threads: ReadonlyArray<{ id: ThreadId; title: string }> }
      | { readonly kind: "upsert"; readonly seq: number; readonly id: ThreadId; readonly title: string }
      | { readonly kind: "patch"; readonly seq: number; readonly id: ThreadId; readonly title: string }
      | { readonly kind: "remove"; readonly seq: number; readonly id: ThreadId }
      | { readonly kind: "stale"; readonly deltaBack: number; readonly id: ThreadId }
      | { readonly kind: "snapshotRequired" }
      | { readonly kind: "synchronized"; readonly throughSeq: number };

    const threadIdArb = fc.constantFrom(THREAD_A, THREAD_B, ThreadId.make("thread-c"));
    const shellOpArb: fc.Arbitrary<ShellOp> = fc.oneof(
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("snapshot" as const),
          seq: fc.integer({ min: 1, max: 20 }),
          threads: fc.uniqueArray(
            fc.record({ id: threadIdArb, title: safeTextChunkArb }),
            { selector: (t) => t.id, maxLength: 3 },
          ),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant("upsert" as const),
          seq: fc.integer({ min: 1, max: 5 }),
          id: threadIdArb,
          title: safeTextChunkArb,
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("patch" as const),
          seq: fc.integer({ min: 1, max: 5 }),
          id: threadIdArb,
          title: safeTextChunkArb,
        }),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("remove" as const),
          seq: fc.integer({ min: 1, max: 5 }),
          id: threadIdArb,
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("stale" as const),
          deltaBack: fc.integer({ min: 0, max: 5 }),
          id: threadIdArb,
        }),
      },
      { weight: 2, arbitrary: fc.constant({ kind: "snapshotRequired" as const }) },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("synchronized" as const),
          throughSeq: fc.integer({ min: 0, max: 5 }),
        }),
      },
    );

    const stats = { staleIgnored: 0, missingPatchFlagged: 0, snapshotClearedFlag: 0, preSnapshotSyncFlagged: 0 };

    fc.assert(
      fc.property(fc.array(shellOpArb, { minLength: 3, maxLength: 25 }), (ops) => {
        let state: ShellReducerState = INITIAL_SHELL_STATE;
        const modelThreads = new Map<ThreadId, string>();
        let modelSeq = 0;
        let modelNeedsSnapshot = false;

        for (const op of ops) {
          if (op.kind === "snapshot") {
            modelSeq = Math.max(modelSeq + 1, op.seq);
            modelThreads.clear();
            for (const t of op.threads) modelThreads.set(t.id, t.title);
            modelNeedsSnapshot = false;
            const snap = makeShellSnapshot(
              modelSeq,
              op.threads.map((t) => makeThreadShell(t.id, t.title)),
            );
            state = applyShellStreamItem(state, { kind: "snapshot", snapshot: snap });
            if (state.needsSnapshot === false) stats.snapshotClearedFlag += 1;
            assert.equal(state.needsSnapshot, false);
          } else if (op.kind === "stale") {
            const staleSeq = Math.max(0, modelSeq - op.deltaBack);
            const prev = state;
            const next = applyShellStreamItem(state, {
              kind: "thread.updated",
              sequence: staleSeq,
              location: "active",
              thread: makeThreadShell(op.id, "STALE"),
            });
            stats.staleIgnored += 1;
            assert.equal(next, prev, "duplicate or out-of-order shell delta must be ignored");
            state = next;
          } else if (op.kind === "snapshotRequired") {
            modelNeedsSnapshot = true;
            state = applyShellStreamItem(state, { kind: "snapshot-required" });
            assert.equal(state.needsSnapshot, true);
          } else if (op.kind === "synchronized") {
            if (state.snapshot === undefined) {
              stats.preSnapshotSyncFlagged += 1;
              modelNeedsSnapshot = true;
              state = applyShellStreamItem(state, { kind: "synchronized", throughSequence: op.throughSeq });
              assert.equal(state.needsSnapshot, true);
              assert.equal(state.synchronized, false);
            } else if (!modelNeedsSnapshot) {
              const through = Math.max(0, modelSeq + op.throughSeq - 2);
              const prevSeq = state.snapshot.snapshotSequence;
              state = applyShellStreamItem(state, { kind: "synchronized", throughSequence: through });
              modelSeq = Math.max(modelSeq, through);
              assert.equal(state.snapshot?.snapshotSequence, Math.max(prevSeq, through));
            }
          } else if (op.kind === "upsert") {
            const seq = modelSeq + op.seq;
            const prev = state;
            state = applyShellStreamItem(state, {
              kind: "thread.updated",
              sequence: seq,
              location: "active",
              thread: makeThreadShell(op.id, op.title),
            });
            if (prev.snapshot === undefined) {
              assert.equal(state, prev);
            } else {
              modelSeq = seq;
              modelThreads.set(op.id, op.title);
              assert.equal(state.snapshot?.snapshotSequence, modelSeq);
            }
          } else if (op.kind === "patch") {
            const seq = modelSeq + op.seq;
            const prev = state;
            state = applyShellStreamItem(state, {
              kind: "thread.patched",
              sequence: seq,
              location: "active",
              threadId: op.id,
              patch: { title: op.title },
            });
            if (prev.snapshot === undefined) {
              assert.equal(state, prev);
            } else if (!modelThreads.has(op.id)) {
              stats.missingPatchFlagged += 1;
              modelNeedsSnapshot = true;
              assert.equal(state.needsSnapshot, true, "patch for unknown thread must request fresh snapshot");
              assert.equal(state.snapshot?.snapshotSequence, modelSeq, "missing patch must not advance cursor");
            } else {
              modelSeq = seq;
              modelThreads.set(op.id, op.title);
              assert.equal(state.snapshot?.snapshotSequence, modelSeq);
            }
          } else if (op.kind === "remove") {
            const seq = modelSeq + op.seq;
            const prev = state;
            state = applyShellStreamItem(state, {
              kind: "thread.removed",
              sequence: seq,
              location: "active",
              threadId: op.id,
            });
            if (prev.snapshot === undefined) {
              assert.equal(state, prev);
            } else {
              modelSeq = seq;
              modelThreads.delete(op.id);
              assert.equal(state.snapshot?.snapshotSequence, modelSeq);
            }
          }

          if (state.snapshot !== undefined && !modelNeedsSnapshot) {
            const actual = new Map(state.snapshot.threads.map((t) => [t.id, t.title]));
            assert.deepEqual(actual, modelThreads);
          }
        }
      }),
      options<[ShellOp[]]>(120, {
        examples: [[[
          { kind: "synchronized", throughSeq: 0 },
          { kind: "snapshot", seq: 1, threads: [{ id: THREAD_A, title: "A" }] },
          { kind: "stale", deltaBack: 0, id: THREAD_A },
          { kind: "patch", seq: 1, id: THREAD_B, title: "B" },
        ]]],
      }),
    );

    assert.ok(stats.staleIgnored > 0);
    assert.ok(stats.missingPatchFlagged > 0);
    assert.ok(stats.snapshotClearedFlag > 0);
    assert.ok(stats.preSnapshotSyncFlagged > 0);
  });

  it("B6: thread reducer flags text-delta gaps/pre-snapshot deltas for resync and ignores duplicate/out-of-order items", () => {
    type ThreadOp =
      | { readonly kind: "snapshot"; readonly seq: number; readonly text: string }
      | { readonly kind: "deltaValid"; readonly seqStep: number; readonly chunk: string }
      | { readonly kind: "deltaGap"; readonly seqStep: number; readonly wrongOffset: number; readonly chunk: string }
      | { readonly kind: "deltaStale"; readonly back: number; readonly chunk: string }
      | { readonly kind: "eventStale"; readonly back: number };

    const threadOpArb: fc.Arbitrary<ThreadOp> = fc.oneof(
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("snapshot" as const),
          seq: fc.integer({ min: 1, max: 20 }),
          text: safeTextChunkArb,
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("deltaValid" as const),
          seqStep: fc.integer({ min: 1, max: 4 }),
          chunk: safeTextChunkArb,
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("deltaGap" as const),
          seqStep: fc.integer({ min: 1, max: 4 }),
          wrongOffset: fc.integer({ min: 1, max: 20 }),
          chunk: safeTextChunkArb,
        }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant("deltaStale" as const),
          back: fc.integer({ min: 0, max: 5 }),
          chunk: safeTextChunkArb,
        }),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant("eventStale" as const),
          back: fc.integer({ min: 0, max: 5 }),
        }),
      },
    );

    const stats = { validDeltas: 0, gapsFlagged: 0, staleIgnored: 0, preSnapshotFlagged: 0 };

    fc.assert(
      fc.property(fc.array(threadOpArb, { minLength: 3, maxLength: 20 }), (ops) => {
        let state: ThreadStreamState = initialThreadStreamState;
        let modelText: string | undefined;
        let modelSeq = 0;

        for (const op of ops) {
          if (op.kind === "snapshot") {
            modelSeq = Math.max(modelSeq + 1, op.seq);
            modelText = op.text;
            const res = reduceThreadStreamItem(state, {
              kind: "snapshot",
              snapshotSequence: modelSeq,
              projection: makeThreadProjection(THREAD_A, "T", op.text),
            });
            assert.equal(res.needsResync, false);
            state = res.state;
          } else if (op.kind === "deltaValid") {
            const seq = modelSeq + op.seqStep;
            const res = reduceThreadStreamItem(state, {
              kind: "text-delta",
              sequence: seq,
              target: "message",
              id: MessageId.make(`msg-${THREAD_A}`),
              mirrorItemId: TurnItemId.make(`item-${THREAD_A}`),
              offset: modelText?.length ?? 0,
              chunk: op.chunk,
              occurredAt: NOW,
            });
            if (modelText === undefined) {
              stats.preSnapshotFlagged += 1;
              assert.equal(res.needsResync, true, "text-delta before snapshot must request resync");
              assert.equal(res.state, state);
            } else {
              stats.validDeltas += 1;
              modelSeq = seq;
              modelText += op.chunk;
              assert.equal(res.needsResync, false);
              state = res.state;
            }
          } else if (op.kind === "deltaGap") {
            const seq = modelSeq + op.seqStep;
            const badOffset = (modelText?.length ?? 0) + op.wrongOffset;
            const res = reduceThreadStreamItem(state, {
              kind: "text-delta",
              sequence: seq,
              target: "message",
              id: MessageId.make(`msg-${THREAD_A}`),
              mirrorItemId: TurnItemId.make(`item-${THREAD_A}`),
              offset: badOffset,
              chunk: op.chunk,
              occurredAt: NOW,
            });
            stats.gapsFlagged += 1;
            assert.equal(res.needsResync, true, "offset-gap text-delta must request resync");
            assert.equal(res.state, state, "gap must not corrupt projection or advance sequence");
          } else if (op.kind === "deltaStale") {
            const staleSeq = Math.max(0, modelSeq - op.back);
            const res = reduceThreadStreamItem(state, {
              kind: "text-delta",
              sequence: staleSeq,
              target: "message",
              id: MessageId.make(`msg-${THREAD_A}`),
              mirrorItemId: TurnItemId.make(`item-${THREAD_A}`),
              offset: modelText?.length ?? 0,
              chunk: op.chunk,
              occurredAt: NOW,
            });
            stats.staleIgnored += 1;
            assert.equal(res.needsResync, false);
            assert.equal(res.state, state, "duplicate/out-of-order text-delta must be ignored");
          } else if (op.kind === "eventStale") {
            const staleSeq = Math.max(0, modelSeq - op.back);
            const res = reduceThreadStreamItem(state, {
              kind: "unknown-event",
              sequence: staleSeq,
              eventType: "future.event",
            });
            stats.staleIgnored += 1;
            assert.equal(res.needsResync, false);
            assert.equal(res.state, state, "duplicate/out-of-order event must be ignored");
          }

          if (modelText !== undefined) {
            assert.equal(state.projection?.messages[0]?.text, modelText);
            assert.equal(state.sequence, modelSeq);
          } else {
            assert.equal(state.projection, null);
          }
        }
      }),
      options<[ThreadOp[]]>(120, {
        examples: [[[
          { kind: "deltaValid", seqStep: 1, chunk: "x" },
          { kind: "snapshot", seq: 1, text: "hello" },
          { kind: "deltaValid", seqStep: 1, chunk: "!" },
          { kind: "deltaGap", seqStep: 1, wrongOffset: 5, chunk: "?" },
          { kind: "deltaStale", back: 1, chunk: "z" },
        ]]],
      }),
    );

    assert.ok(stats.validDeltas > 0);
    assert.ok(stats.gapsFlagged > 0);
    assert.ok(stats.staleIgnored > 0);
    assert.ok(stats.preSnapshotFlagged > 0);
  });

  it("B6: config reducer ignores deltas before initial snapshot and applies snapshots/deltas idempotently", () => {
    type ConfigOp =
      | { readonly kind: "snapshot"; readonly cwd: string }
      | { readonly kind: "providerStatus"; readonly status: "ready" | "warning" | "error" }
      | { readonly kind: "providerDeltaUnknown" }
      | { readonly kind: "settingsUpdated"; readonly defaultThreadEnvMode: "local" | "worktree" }
      | { readonly kind: "usageLimitEmpty" };

    const opArb: fc.Arbitrary<ConfigOp> = fc.oneof(
      fc.record({ kind: fc.constant("snapshot" as const), cwd: safeTextChunkArb }),
      fc.record({
        kind: fc.constant("providerStatus" as const),
        status: fc.constantFrom<"ready" | "warning" | "error">("ready", "warning", "error"),
      }),
      fc.constant({ kind: "providerDeltaUnknown" as const }),
      fc.record({
        kind: fc.constant("settingsUpdated" as const),
        defaultThreadEnvMode: fc.constantFrom<"local" | "worktree">("local", "worktree"),
      }),
      fc.constant({ kind: "usageLimitEmpty" as const }),
    );

    const stats = { preSnapshotIgnored: 0, snapshotsApplied: 0, duplicateIdempotent: 0 };

    fc.assert(
      fc.property(fc.array(opArb, { minLength: 3, maxLength: 15 }), (ops) => {
        let config: ServerConfig | undefined;

        for (const op of ops) {
          let event: ServerConfigStreamEvent;
          if (op.kind === "snapshot") {
            event = { version: 1, type: "snapshot", config: { ...SERVER_CONFIG, cwd: op.cwd } };
          } else if (op.kind === "providerStatus") {
            const p = Schema.decodeSync(ServerProvider)({ ...PROVIDER_READY, status: op.status });
            event = { version: 1, type: "providerStatuses", payload: { providers: [p] } };
          } else if (op.kind === "providerDeltaUnknown") {
            event = {
              version: 1,
              type: "providerStatusDeltas",
              payload: {
                providers: [
                  {
                    instanceId: ProviderInstanceId.make("unknown-provider"),
                    driver: ProviderDriverKind.make("claudeAgent"),
                    enabled: true,
                    installed: true,
                    version: "1.0.0",
                    status: "ready",
                    auth: { status: "authenticated" },
                    checkedAt: "2026-12-12T00:00:00.000Z",
                  },
                ],
              },
            };
          } else if (op.kind === "settingsUpdated") {
            event = {
              version: 1,
              type: "settingsUpdated",
              payload: {
                settings: { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: op.defaultThreadEnvMode },
              },
            };
          } else {
            event = { version: 1, type: "usageLimitSourcesUpdated", payload: { sources: [] } };
          }

          const next = applyConfigStreamEvent(config, event);
          if (config === undefined && op.kind !== "snapshot") {
            stats.preSnapshotIgnored += 1;
            assert.equal(next, undefined, "delta before config snapshot must not fabricate partial config");
          } else {
            assert.ok(next !== undefined);
            if (op.kind === "snapshot") {
              stats.snapshotsApplied += 1;
              assert.equal(next.cwd, op.cwd);
            }
            if (op.kind === "providerDeltaUnknown") {
              assert.equal(
                next.providers.length,
                0,
                "incomplete delta for unknown provider must be dropped cleanly",
              );
            }
            const dup = applyConfigStreamEvent(next, event);
            stats.duplicateIdempotent += 1;
            assert.deepEqual(dup, next, "replaying config event must be idempotent");
          }
          config = next;
        }
      }),
      options<[ConfigOp[]]>(100, {
        examples: [[[
          { kind: "providerStatus", status: "ready" },
          { kind: "snapshot", cwd: "work" },
        ]]],
      }),
    );

    assert.ok(stats.preSnapshotIgnored > 0);
    assert.ok(stats.snapshotsApplied > 0);
    assert.ok(stats.duplicateIdempotent > 0);
  });
});
