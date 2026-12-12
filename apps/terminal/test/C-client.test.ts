import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2Command,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadStreamItem,
  ProjectId,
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

import type { Host, Snapshot } from "../src/api.ts";
import {
  applyConfigStreamEvent,
  applyShellStreamItem,
  connect,
  INITIAL_SHELL_STATE,
  initialThreadStreamState,
  reduceThreadStreamItem,
} from "../src/t3/index.ts";

const ENV_ID = EnvironmentId.make("env-test-1");
const PROJECT_ID = ProjectId.make("proj-1");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const NOW = DateTime.makeUnsafe("2026-12-12T00:00:00.000Z");

const DESCRIPTOR: ExecutionEnvironmentDescriptor = {
  environmentId: ENV_ID,
  label: "Test Host",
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
    label: "Test Host",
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
const CODEX_INSTANCE = ProviderInstanceId.make("codex");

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

function makeShellSnapshot(sequence: number, threads: ReadonlyArray<OrchestrationV2ThreadShell>): OrchestrationV2ShellSnapshot {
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

function makeThreadProjection(id: ThreadId, title: string, text = ""): OrchestrationV2ThreadProjection {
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
  private readonly onRequestCallback?: ((socket: MockSocket, req: RpcWireRequest) => void) | undefined;
  private readonly onInterruptCallback?: ((socket: MockSocket, reqId: string | number) => void) | undefined;

  constructor(
    url: string,
    handlers: {
      onRequest?: ((socket: MockSocket, req: RpcWireRequest) => void) | undefined;
      onInterrupt?: ((socket: MockSocket, reqId: string | number) => void) | undefined;
    },
  ) {
    this.url = url;
    this.onRequestCallback = handlers.onRequest;
    this.onInterruptCallback = handlers.onInterrupt;
    queueMicrotask(() => {
      if (this.readyState === MockSocket.CONNECTING) {
        this.readyState = MockSocket.OPEN;
        this.emit("open", { type: "open" });
      }
    });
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
        set!.delete(wrapped);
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

  private emit(type: string, event: Socket.WebSocketEvent) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe("C · T3 reducers", () => {
  it("applies config snapshot and deltas cleanly", () => {
    const c1 = applyConfigStreamEvent(undefined, {
      version: 1,
      type: "snapshot",
      config: SERVER_CONFIG,
    });
    assert.ok(c1);
    assert.equal(c1.providers.length, 1);

    const updatedProvider = Schema.decodeSync(ServerProvider)({
      ...PROVIDER_READY,
      status: "warning",
    });
    const c2 = applyConfigStreamEvent(c1, {
      version: 1,
      type: "providerStatuses",
      payload: { providers: [updatedProvider] },
    });
    assert.equal(c2?.providers[0]?.status, "warning");
  });

  it("applies shell snapshot replacement, sequence-ordered deltas, and flags missing patch targets", () => {
    const s0 = INITIAL_SHELL_STATE;
    const snap1 = makeShellSnapshot(10, [makeThreadShell(THREAD_A, "First")]);
    const s1 = applyShellStreamItem(s0, { kind: "snapshot", snapshot: snap1 });
    assert.equal(s1.snapshot?.threads.length, 1);
    assert.equal(s1.needsSnapshot, false);

    // Stale sequence is ignored
    const sStale = applyShellStreamItem(s1, {
      kind: "thread.removed",
      sequence: 10,
      location: "active",
      threadId: THREAD_A,
    });
    assert.equal(sStale.snapshot?.threads.length, 1);

    // Patch existing thread advances sequence
    const s2 = applyShellStreamItem(s1, {
      kind: "thread.patched",
      sequence: 11,
      location: "active",
      threadId: THREAD_A,
      patch: { title: "Renamed" },
    });
    assert.equal(s2.snapshot?.threads[0]?.title, "Renamed");
    assert.equal(s2.snapshot?.snapshotSequence, 11);

    // Patch unknown thread requests fresh snapshot
    const sMissing = applyShellStreamItem(s2, {
      kind: "thread.patched",
      sequence: 12,
      location: "active",
      threadId: THREAD_B,
      patch: { title: "Ghost" },
    });
    assert.equal(sMissing.needsSnapshot, true);

    // New authoritative snapshot clears needsSnapshot and replaces threads
    const snap2 = makeShellSnapshot(20, [makeThreadShell(THREAD_B, "Fresh")]);
    const s3 = applyShellStreamItem(sMissing, { kind: "snapshot", snapshot: snap2 });
    assert.equal(s3.needsSnapshot, false);
    assert.deepEqual(
      s3.snapshot?.threads.map((t) => t.id),
      [THREAD_B],
    );
  });

  it("reduces thread stream snapshots, text-deltas, and flags offset gaps for resync", () => {
    const proj = makeThreadProjection(THREAD_A, "Chat", "Hello");
    const r1 = reduceThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      snapshotSequence: 5,
      projection: proj,
    });
    assert.equal(r1.needsResync, false);
    assert.equal(r1.state.projection?.messages[0]?.text, "Hello");

    const r2 = reduceThreadStreamItem(r1.state, {
      kind: "text-delta",
      sequence: 6,
      target: "message",
      id: MessageId.make(`msg-${THREAD_A}`),
      mirrorItemId: TurnItemId.make(`item-${THREAD_A}`),
      offset: 5,
      chunk: " world",
      occurredAt: NOW,
    });
    assert.equal(r2.needsResync, false);
    assert.equal(r2.state.projection?.messages[0]?.text, "Hello world");

    // Offset mismatch (gap) signals resync
    const rGap = reduceThreadStreamItem(r2.state, {
      kind: "text-delta",
      sequence: 7,
      target: "message",
      id: MessageId.make(`msg-${THREAD_A}`),
      mirrorItemId: TurnItemId.make(`item-${THREAD_A}`),
      offset: 99,
      chunk: "!",
      occurredAt: NOW,
    });
    assert.equal(rGap.needsResync, true);
  });
});

describe("C · T3 connect engine with mock transport", () => {
  it("streams live config/shell/thread updates, disposes stale subscriptions, and recovers with fresh ticket and snapshots without replaying writes", async () => {
    const sockets: MockSocket[] = [];
    const threadAReqIds: Array<string | number> = [];
    const threadBReqIds: Array<string | number> = [];
    const dispatchedCommands: Array<{ session: number; command: unknown }> = [];
    let prepareCalls = 0;
    let dropDispatchOnSocket0 = true;

    const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
      const sessionIndex = sockets.length;
      const sock = new MockSocket(url, {
        onRequest(s, req) {
          if (req.tag === WS_METHODS.subscribeServerConfig) {
            s.sendChunk(req.id, [
              encodeConfigEvent({
                version: 1,
                type: "snapshot",
                config: {
                  ...SERVER_CONFIG,
                  cwd: sessionIndex === 0 ? "C:\\workspace\\demo" : "C:\\workspace\\recovered",
                },
              }),
            ]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            const snap =
              sessionIndex === 0
                ? makeShellSnapshot(1, [
                    makeThreadShell(THREAD_A, "Thread A"),
                    makeThreadShell(THREAD_B, "Thread B"),
                  ])
                : makeShellSnapshot(50, [makeThreadShell(THREAD_B, "Thread B Recovered")]);
            s.sendChunk(req.id, [
              encodeShellItem({ kind: "snapshot", snapshot: snap }),
              encodeShellItem({ kind: "synchronized", throughSequence: snap.snapshotSequence }),
            ]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
            const tid = req.payload.threadId as string;
            if (tid === THREAD_A) {
              threadAReqIds.push(req.id);
              const proj = makeThreadProjection(THREAD_A, "Thread A", "Hi");
              s.sendChunk(req.id, [
                encodeThreadItem({
                  kind: "snapshot",
                  snapshotSequence: 10,
                  projection: proj,
                }),
                encodeThreadItem({ kind: "synchronized" }),
                encodeThreadItem({
                  kind: "text-delta",
                  sequence: 11,
                  target: "message",
                  id: MessageId.make(`msg-${THREAD_A}`),
                  mirrorItemId: TurnItemId.make(`item-${THREAD_A}`),
                  offset: 2,
                  chunk: " there",
                  occurredAt: NOW,
                }),
              ]);
            } else if (tid === THREAD_B) {
              threadBReqIds.push(req.id);
              const proj = makeThreadProjection(
                THREAD_B,
                sessionIndex === 0 ? "Thread B" : "Thread B Recovered",
                sessionIndex === 0 ? "Initial B" : "Fresh Snapshot B",
              );
              s.sendChunk(req.id, [
                encodeThreadItem({
                  kind: "snapshot",
                  snapshotSequence: sessionIndex === 0 ? 20 : 60,
                  projection: proj,
                }),
                encodeThreadItem({ kind: "synchronized" }),
              ]);
            }
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
            dispatchedCommands.push({ session: sessionIndex, command: req.payload });
            if (sessionIndex === 0 && dropDispatchOnSocket0) {
              dropDispatchOnSocket0 = false;
              // Drop socket BEFORE Exit arrives -> in-flight write must reject and never replay
              s.close(1006, "network drop");
            } else {
              s.sendExitSuccess(req.id, { sequence: 99 });
            }
          }
        },
      });
      sockets.push(sock);
      return sock;
    });

    let hostClosed = false;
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
      async close() {
        hostClosed = true;
      },
    };

    const engine = await connect(host, {
      webSocketLayer: wsLayer,
      startupTimeoutMs: 2000,
      retryBaseDelayMs: 30,
      retryMaxDelayMs: 60,
    });

    let unsub: (() => void) | undefined;
    try {
      const snapshots: Snapshot[] = [];
      unsub = engine.subscribe((s) => snapshots.push(s));
      // Immediate emission on subscribe
      assert.equal(snapshots.length, 1);
      assert.equal(snapshots[0]?.connection, "ready");
      assert.equal(snapshots[0]?.config?.cwd, "C:\\workspace\\demo");
      assert.equal(snapshots[0]?.shell?.threads.length, 2);

      // Select Thread A -> receives snapshot + text-delta
      engine.select(THREAD_A);
      await waitFor(
        () => snapshots.at(-1)?.projection?.messages[0]?.text === "Hi there",
        3000,
        "Thread A streaming text",
      );

      // Switch to Thread B -> interrupts Thread A, clears stale projection, loads Thread B
      engine.select(THREAD_B);
      await waitFor(
        () => sockets[0]!.interrupts.includes(threadAReqIds[0]!),
        3000,
        "Thread A interrupt sent",
      );
      await waitFor(
        () => snapshots.at(-1)?.projection?.thread.id === THREAD_B,
        3000,
        "Thread B snapshot",
      );

      // Late frame on stale Thread A requestId must be ignored
      sockets[0]!.sendChunk(threadAReqIds[0]!, [
        encodeThreadItem({
          kind: "text-delta",
          sequence: 12,
          target: "message",
          id: MessageId.make(`msg-${THREAD_A}`),
          mirrorItemId: TurnItemId.make(`item-${THREAD_A}`),
          offset: 8,
          chunk: " STALE",
          occurredAt: NOW,
        }),
      ]);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(snapshots.at(-1)?.projection?.thread.id, THREAD_B);

      // In-flight write during disconnect must reject and NEVER be replayed on reconnect
      const cmd = Schema.decodeSync(OrchestrationV2Command)({
        commandId: "cmd-no-replay-1",
        type: "thread.archive",
        threadId: THREAD_B,
      });
      await assert.rejects(
        () => engine.dispatch(cmd),
        /Connection lost|Transport error|Not connected/i,
      );

      // Saw disconnected state
      await waitFor(
        () => snapshots.some((s) => s.connection === "disconnected"),
        3000,
        "disconnected state",
      );

      // Dispatch while disconnected also rejects immediately without queueing
      await assert.rejects(() => engine.dispatch(cmd), /Not connected/);

      // Recovers with fresh ticket (prepareCalls === 2) and fresh snapshots for config, shell, and selected Thread B
      await waitFor(
        () =>
          sockets.length >= 2 &&
          snapshots.at(-1)?.connection === "ready" &&
          snapshots.at(-1)?.config?.cwd === "C:\\workspace\\recovered" &&
          snapshots.at(-1)?.shell?.snapshotSequence === 50 &&
          snapshots.at(-1)?.projection?.messages[0]?.text === "Fresh Snapshot B",
        3000,
        "session recovery with fresh snapshots",
      );

      assert.equal(prepareCalls, 2);
      assert.ok(sockets[1]!.url.includes("wsTicket=secret-ticket-2"));
      assert.equal(dispatchedCommands.length, 1); // Never replayed on socket 1!
      for (const s of snapshots) {
        assert.equal(s.error?.includes("secret-ticket") ?? false, false);
      }

      // select(null) disposes Thread B subscription and clears projection
      engine.select(null);
      await waitFor(
        () =>
          snapshots.at(-1)?.projection === undefined &&
          sockets[1]!.interrupts.includes(threadBReqIds.at(-1)!),
        3000,
        "select(null) dispose",
      );

      // Subsequent dispatch works on recovered connection
      await engine.dispatch(cmd);
      assert.equal(dispatchedCommands.length, 2);
    } finally {
      unsub?.();
      await engine.close();
      await engine.close(); // idempotent
    }
    assert.equal(hostClosed, false); // caller closes Host separately
    assert.equal(sockets[1]!.readyState, MockSocket.CLOSED);
  });

  /** A server whose shell and thread answers each test scripts per connection. */
  async function scripted(handlers: {
    shell?: (s: MockSocket, id: string | number, session: number) => void;
    thread: (s: MockSocket, id: string | number, threadId: string, session: number) => void;
  }) {
    const sockets: MockSocket[] = [];
    const sendShell = (s: MockSocket, id: string | number) =>
      s.sendChunk(id, [
        encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A"), makeThreadShell(THREAD_B, "B")]) }),
        encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
      ]);
    const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
      const session = sockets.length;
      const sock = new MockSocket(url, {
        onRequest(s, req) {
          if (req.tag === WS_METHODS.subscribeServerConfig) {
            s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: SERVER_CONFIG })]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            (handlers.shell ?? sendShell)(s, req.id, session);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
            handlers.thread(s, req.id, req.payload.threadId as string, session);
          }
        },
      });
      sockets.push(sock);
      return sock;
    });
    const host: Host = {
      owned: true,
      prepare: async () => ({ descriptor: DESCRIPTOR, httpBaseUrl: "http://127.0.0.1:4567", socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=t" }),
      close: async () => {},
    };
    const engine = await connect(host, { webSocketLayer: wsLayer, startupTimeoutMs: 2000, retryBaseDelayMs: 20, retryMaxDelayMs: 40 });
    const snapshots: Snapshot[] = [];
    engine.subscribe((x) => snapshots.push(x));
    return { engine, sockets, snapshots, sendShell, last: () => snapshots.at(-1)! };
  }
  const sendThread = (s: MockSocket, id: string | number, threadId: ThreadId, text: string) =>
    s.sendChunk(id, [
      encodeThreadItem({ kind: "snapshot", snapshotSequence: 10, projection: makeThreadProjection(threadId, "T", text) }),
      encodeThreadItem({ kind: "synchronized" }),
    ]);

  for (const [name, end] of [
    ["fails", (s: MockSocket, id: string | number) => s.sendJson({ _tag: "Exit", requestId: id, exit: { _tag: "Failure", cause: [{ _tag: "Die", defect: "boom" }] } })],
    ["ends", (s: MockSocket, id: string | number) => s.sendExitSuccess(id, null)],
  ] as const) {
    it(`resubscribes and says so when a live thread stream ${name} while the socket stays up`, async () => {
      let calls = 0;
      let liveId: string | number = 0;
      const t = await scripted({
        thread(s, id) {
          calls += 1;
          liveId = id;
          sendThread(s, id, THREAD_A, calls === 1 ? "first" : "after retry");
        },
      });
      try {
        t.engine.select(THREAD_A);
        await waitFor(() => t.last().projection?.messages[0]?.text === "first", 3000, "first projection");
        end(t.sockets[0]!, liveId);
        await waitFor(() => t.last().projection?.messages[0]?.text === "after retry", 3000, "resubscribed projection");
        assert.equal(calls, 2);
        assert.equal(t.sockets.length, 1, "the connection itself is kept");
        assert.ok(t.snapshots.some((x) => x.connection === "ready" && /Thread updates (failed|stopped)/.test(x.error ?? "")));
        assert.equal(t.last().error, undefined, "cleared once updates resume");
      } finally {
        await t.engine.close();
      }
    });
  }

  it("subscribes a thread selected while reconnecting, and drops the old connection's projection", async () => {
    let releaseShell: (() => void) | undefined;
    const subscribed: Array<[number, string]> = [];
    const t = await scripted({
      shell(s, id, session) {
        const send = () => s.sendChunk(id, [
          encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A"), makeThreadShell(THREAD_B, "B")]) }),
          encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
        ]);
        if (session === 0) queueMicrotask(send);
        else releaseShell = send;
      },
      thread(s, id, threadId, session) {
        subscribed.push([session, threadId]);
        // After reconnecting, thread A never answers: its old copy must not be shown as current.
        if (session === 0 || threadId === THREAD_B) sendThread(s, id, ThreadId.make(threadId), `s${session}`);
      },
    });
    try {
      t.engine.select(THREAD_A);
      await waitFor(() => t.last().projection?.messages[0]?.text === "s0", 3000, "thread A");
      t.sockets[0]!.close(1006, "drop");
      await waitFor(() => releaseShell !== undefined, 3000, "reconnect waiting for shell");
      t.engine.select(THREAD_B);
      t.engine.select(THREAD_A);
      t.engine.select(THREAD_B);
      releaseShell!();
      await waitFor(() => t.last().connection === "ready" && t.last().projection?.messages[0]?.text === "s1", 3000, "thread B after reconnect");
      assert.ok(subscribed.some(([n, id]) => n === 1 && id === THREAD_B));

      releaseShell = undefined;
      t.engine.select(THREAD_A);
      t.sockets[1]!.close(1006, "drop");
      await waitFor(() => releaseShell !== undefined, 3000, "second reconnect");
      releaseShell!();
      await waitFor(() => t.last().connection === "ready", 3000, "ready again");
      assert.equal(t.last().projection, undefined, "no stale projection once ready");
    } finally {
      await t.engine.close();
    }
  });

  it("fails immediately on incompatible protocol version without retrying", async () => {
    let prepareCalls = 0;
    const host: Host = {
      owned: true,
      async prepare() {
        prepareCalls += 1;
        return {
          descriptor: { ...DESCRIPTOR, orchestrationProtocolVersion: 1 },
          httpBaseUrl: "http://127.0.0.1:4567",
          socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=t1",
        };
      },
      async close() {},
    };

    await assert.rejects(() => connect(host), /newer server|Update T3 Code/i);
    assert.equal(prepareCalls, 1);
  });
});
