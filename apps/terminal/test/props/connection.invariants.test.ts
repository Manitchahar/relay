import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CALM_HOST_PRESSURE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EnvironmentTheme,
  EnvironmentThemeId,
  EventId,
  HostPressure,
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationProjectShell,
  OrchestrationV2Command,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadStreamItem,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ServerConfig,
  ServerConfigStreamEvent,
  ServerProvider,
  ThreadId,
  TurnItemId,
  UsageLimitSourceId,
  UsageLimitSourceSnapshot,
  WS_METHODS,
  type CompactServerConfig,
  type ExecutionEnvironmentDescriptor,
  type ServerConfigStreamEvent as ServerConfigStreamEventType,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";

import type { Engine, Host, Snapshot } from "../../src/api.ts";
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
import { explore, words } from "./model.ts";

// ---------------------------------------------------------------------------
// Fixtures & purity helpers
// ---------------------------------------------------------------------------

const ENV_ID = EnvironmentId.make("env-inv-1");
const PROJECT_A = ProjectId.make("proj-inv-a");
const PROJECT_B = ProjectId.make("proj-inv-b");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const CODEX = ProviderInstanceId.make("codex");
const CLAUDE = ProviderInstanceId.make("claude");
const MSG_A = MessageId.make("msg-thread-a");
const ITEM_A = TurnItemId.make("item-thread-a");
const REASON_ITEM_A = TurnItemId.make("reason-thread-a");
const PLAN_A = PlanId.make("plan-thread-a");
const PLAN_ITEM_A = TurnItemId.make("plan-item-thread-a");
const RUN_A = RunId.make("run-thread-a");
const NOW = DateTime.makeUnsafe("2026-12-12T00:00:00.000Z");

const DESCRIPTOR: ExecutionEnvironmentDescriptor = {
  environmentId: ENV_ID,
  label: "Invariant Test Host",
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
  models: [
    {
      slug: "gpt-5",
      name: "GPT-5",
      isCustom: false,
      capabilities: null,
    },
  ],
  slashCommands: [],
});

const PROVIDER_CLAUDE = Schema.decodeSync(ServerProvider)({
  instanceId: "claude",
  driver: "claudeAgent",
  enabled: true,
  installed: true,
  version: "2.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-12T00:00:00.000Z",
  models: [{ slug: "claude-sonnet", name: "Sonnet", isCustom: false, capabilities: null }],
  slashCommands: [],
});

const BASE_SERVER_CONFIG: ServerConfig = {
  environment: {
    environmentId: ENV_ID,
    label: "Invariant Test Host",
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

const THEME_DARK = Schema.decodeSync(EnvironmentTheme)({
  id: EnvironmentThemeId.make("theme-dark"),
  name: "Dark",
  appearance: "dark",
  canvas: "#111111",
  accent: "#33aaee",
});

const USAGE_SOURCE_1 = Schema.decodeSync(UsageLimitSourceSnapshot)({
  id: UsageLimitSourceId.make("source-1"),
  kind: "http",
  label: "Usage Hub",
  checkedAt: "2026-12-12T00:00:00.000Z",
  accounts: [
    {
      id: "acct-1",
      driver: ProviderDriverKind.make("codex"),
      usageLimits: {
        checkedAt: "2026-12-12T00:00:00.000Z",
        windows: [],
      },
    },
  ],
});

const PRESSURE_ELEVATED: HostPressure = {
  ...CALM_HOST_PRESSURE,
  memory: "elevated",
};

const encodeConfigEvent = Schema.encodeSync(ServerConfigStreamEvent);
const encodeShellItem = Schema.encodeSync(OrchestrationV2ShellStreamItem);
const encodeThreadItem = Schema.encodeSync(OrchestrationV2ThreadStreamItem);

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function makeProjectShell(
  id: ProjectId,
  workspaceRoot: string,
  repositoryIdentity?: OrchestrationProjectShell["repositoryIdentity"],
): OrchestrationProjectShell {
  return {
    id,
    title: id,
    workspaceRoot,
    defaultModelSelection: { instanceId: CODEX, model: "gpt-5" },
    scripts: [],
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
    ...(repositoryIdentity !== undefined ? { repositoryIdentity } : {}),
  };
}

function makeThreadShell(id: ThreadId, title: string, projectId: ProjectId = PROJECT_A): OrchestrationV2ThreadShell {
  return Schema.decodeSync(OrchestrationV2ThreadShell)({
    createdBy: "user",
    creationSource: "web",
    id,
    projectId,
    title,
    providerInstanceId: CODEX,
    modelSelection: { instanceId: CODEX, model: "gpt-5" },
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
  projects: ReadonlyArray<OrchestrationProjectShell> = [makeProjectShell(PROJECT_A, "C:\\workspace\\demo")],
  archivedThreads: ReadonlyArray<OrchestrationV2ThreadShell> = [],
): OrchestrationV2ShellSnapshot {
  return {
    schemaVersion: 1,
    snapshotSequence: sequence,
    projects: [...projects],
    threads: [...threads],
    archivedThreads: [...archivedThreads],
  };
}

function makeThreadProjection(
  id: ThreadId,
  title: string,
  text: string,
  options: {
    readonly streaming?: boolean;
    readonly reasoningText?: string;
    readonly planMarkdown?: string;
    readonly planCompleted?: boolean;
  } = {},
): OrchestrationV2ThreadProjection {
  const streaming = options.streaming ?? true;
  const msgId = id === THREAD_A ? MSG_A : MessageId.make(`msg-${id}`);
  const itemId = id === THREAD_A ? ITEM_A : TurnItemId.make(`item-${id}`);
  const runId = id === THREAD_A ? RUN_A : RunId.make(`run-${id}`);
  const messages = text.length > 0 || options.streaming !== undefined
    ? [
        {
          createdBy: "agent" as const,
          creationSource: "provider" as const,
          id: msgId,
          threadId: id,
          runId,
          nodeId: null,
          role: "assistant" as const,
          text,
          attachments: [],
          streaming,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ]
    : [];
  const turnItems: Array<OrchestrationV2ThreadProjection["turnItems"][number]> = [];
  if (messages.length > 0) {
    turnItems.push({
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
      status: streaming ? "running" : "completed",
      title: null,
      startedAt: NOW,
      completedAt: streaming ? null : NOW,
      updatedAt: NOW,
      messageId: msgId,
      text,
      streaming,
    });
  }
  if (options.reasoningText !== undefined) {
    turnItems.push({
      id: REASON_ITEM_A,
      threadId: id,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      type: "reasoning",
      status: streaming ? "running" : "completed",
      title: null,
      startedAt: NOW,
      completedAt: streaming ? null : NOW,
      updatedAt: NOW,
      text: options.reasoningText,
      streaming,
    });
  }
  const plans: ReadonlyArray<OrchestrationV2ThreadProjection["plans"][number]> =
    options.planMarkdown !== undefined
      ? [
          {
            id: PLAN_A,
            threadId: id,
            runId,
            nodeId: NodeId.make("node-thread-a"),
            kind: "proposed_plan" as const,
            status: options.planCompleted ? ("completed" as const) : ("active" as const),
            markdown: options.planMarkdown,
          },
        ]
      : [];
  if (options.planMarkdown !== undefined) {
    turnItems.push({
      id: PLAN_ITEM_A,
      threadId: id,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 3,
      type: "proposed_plan",
      status: options.planCompleted ? "completed" : "running",
      title: "Plan",
      startedAt: NOW,
      completedAt: options.planCompleted ? NOW : null,
      updatedAt: NOW,
      planId: PLAN_A,
      markdown: options.planMarkdown,
      streaming: !(options.planCompleted ?? false),
    });
  }

  return Schema.decodeSync(OrchestrationV2ThreadProjection)({
    thread: {
      createdBy: "user",
      creationSource: "web",
      id,
      projectId: PROJECT_A,
      title,
      providerInstanceId: CODEX,
      modelSelection: { instanceId: CODEX, model: "gpt-5" },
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
    runs:
      messages.length > 0 || options.reasoningText !== undefined || options.planMarkdown !== undefined
        ? [
            {
              id: runId,
              threadId: id,
              ordinal: 1,
              providerInstanceId: CODEX,
              modelSelection: { instanceId: CODEX, model: "gpt-5" },
              providerThreadId: null,
              userMessageId: msgId,
              rootNodeId: null,
              activeAttemptId: null,
              status: streaming ? "running" : "completed",
              requestedAt: NOW,
              startedAt: NOW,
              completedAt: streaming ? null : NOW,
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
    messages,
    plans,
    turnItems,
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: NOW,
  });
}

// ---------------------------------------------------------------------------
// Controlled MockSocket & VirtualClock harness (reusing connection.prop.test.ts style)
// ---------------------------------------------------------------------------

type RpcWireRequest = {
  readonly _tag: "Request";
  readonly id: string | number;
  readonly tag: string;
  readonly payload: Record<string, unknown>;
};

const origSetImmediate = globalThis.setImmediate;
const waitMacro = () => new Promise<void>((resolve) => origSetImmediate(resolve));

interface VirtualClock {
  readonly activeTimers: ReadonlyMap<number, number>;
  readonly scheduledDelays: ReadonlyArray<number>;
  tick(ms: number): void;
  settle(done?: () => boolean, label?: string): Promise<void>;
  restore(): void;
}

function createVirtualClock(t: { mock: { timers: { enable: (opts: { apis: ["setTimeout", "Date"]; now: number }) => void; tick: (ms: number) => void; reset: () => void } } }): VirtualClock {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const mockSetTimeout = globalThis.setTimeout;
  const mockClearTimeout = globalThis.clearTimeout;
  const activeTimers = new Map<number, number>();
  const scheduledDelays: number[] = [];
  let seq = 0;

  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const id = ++seq;
    activeTimers.set(id, ms);
    scheduledDelays.push(ms);
    const handle = mockSetTimeout(() => {
      activeTimers.delete(id);
      fn(...args);
    }, ms);
    return {
      __timerId: id,
      __handle: handle,
      ref() {
        return this;
      },
      unref() {
        return this;
      },
    } as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;

  globalThis.clearTimeout = ((handle: ReturnType<typeof setTimeout> | undefined) => {
    if (handle !== undefined && handle !== null && typeof handle === "object" && "__timerId" in handle) {
      const wrapped = handle as unknown as { __timerId: number; __handle: ReturnType<typeof setTimeout> };
      activeTimers.delete(wrapped.__timerId);
      return mockClearTimeout(wrapped.__handle);
    }
    return mockClearTimeout(handle);
  }) as typeof clearTimeout;

  return {
    activeTimers,
    scheduledDelays,
    tick(ms: number) {
      t.mock.timers.tick(ms);
    },
    async settle(done?: () => boolean, label = "settle") {
      for (let round = 0; round < 30; round += 1) {
        for (let j = 0; j < 24; j += 1) await Promise.resolve();
        if (done === undefined || done()) return;
        await waitMacro();
      }
      for (let j = 0; j < 24; j += 1) await Promise.resolve();
      if (done !== undefined && !done()) {
        throw new Error(`settle timed out waiting for ${label}`);
      }
    },
    restore() {
      globalThis.setTimeout = mockSetTimeout;
      globalThis.clearTimeout = mockClearTimeout;
      t.mock.timers.reset();
    },
  };
}

class ControlledSocket implements Socket.WebSocketLike {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = ControlledSocket.CONNECTING;
  readonly url: string;
  readonly sessionIndex: number;
  readonly requests: RpcWireRequest[] = [];
  readonly interrupts: Array<string | number> = [];
  readonly openRequests = new Map<string | number, { readonly tag: string; readonly threadId?: string }>();
  readonly retiredThreadReqs: Array<{ readonly id: string | number; readonly threadId: string }> = [];
  readonly retiredShellReqs: Array<string | number> = [];
  readonly retiredConfigReqs: Array<string | number> = [];

  private readonly listeners = new Map<string, Set<(event: Socket.WebSocketEvent) => void>>();
  private readonly onRequestCallback: ((socket: ControlledSocket, req: RpcWireRequest) => void) | undefined;
  private readonly onInterruptCallback: ((socket: ControlledSocket, reqId: string | number) => void) | undefined;

  constructor(
    url: string,
    sessionIndex: number,
    handlers: {
      readonly onRequest?: (socket: ControlledSocket, req: RpcWireRequest) => void;
      readonly onInterrupt?: (socket: ControlledSocket, reqId: string | number) => void;
      readonly deferOpen?: boolean;
    },
  ) {
    this.url = url;
    this.sessionIndex = sessionIndex;
    this.onRequestCallback = handlers.onRequest;
    this.onInterruptCallback = handlers.onInterrupt;
    if (!handlers.deferOpen) {
      queueMicrotask(() => {
        this.openNow();
      });
    }
  }

  openNow(): void {
    if (this.readyState === ControlledSocket.CONNECTING) {
      this.readyState = ControlledSocket.OPEN;
      this.emit("open", { type: "open" });
    }
  }

  addEventListener(
    type: "open" | "message" | "error" | "close",
    listener: (event: Socket.WebSocketEvent) => void,
    options?: { readonly once?: boolean },
  ): void {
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
  ): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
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
      const threadId = typeof req.payload.threadId === "string" ? req.payload.threadId : undefined;
      this.openRequests.set(req.id, { tag: req.tag, ...(threadId !== undefined ? { threadId } : {}) });
      queueMicrotask(() => {
        this.onRequestCallback?.(this, req);
      });
    } else if (parsed._tag === "Interrupt") {
      const reqId = parsed.requestId as string | number;
      this.interrupts.push(reqId);
      const existing = this.openRequests.get(reqId);
      if (existing !== undefined) {
        this.retire(reqId, existing);
        this.openRequests.delete(reqId);
      }
      queueMicrotask(() => {
        this.onInterruptCallback?.(this, reqId);
      });
    }
  }

  private retire(reqId: string | number, entry: { readonly tag: string; readonly threadId?: string }) {
    if (entry.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread && entry.threadId !== undefined) {
      this.retiredThreadReqs.push({ id: reqId, threadId: entry.threadId });
    } else if (entry.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
      this.retiredShellReqs.push(reqId);
    } else if (entry.tag === WS_METHODS.subscribeServerConfig) {
      this.retiredConfigReqs.push(reqId);
    }
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === ControlledSocket.CLOSED) return;
    this.readyState = ControlledSocket.CLOSED;
    for (const [id, entry] of this.openRequests) {
      this.retire(id, entry);
    }
    this.openRequests.clear();
    this.emit("close", { type: "close", code, reason });
  }

  sendJson(value: unknown, allowClosed = false): void {
    if (!allowClosed && this.readyState !== ControlledSocket.OPEN) return;
    this.emit("message", { type: "message", data: JSON.stringify(value) });
  }

  sendChunk(requestId: string | number, values: ReadonlyArray<unknown>, allowClosed = false): void {
    this.sendJson({ _tag: "Chunk", requestId, values }, allowClosed);
  }

  sendExitSuccess(requestId: string | number, value: unknown): void {
    const existing = this.openRequests.get(requestId);
    if (existing !== undefined) {
      this.retire(requestId, existing);
      this.openRequests.delete(requestId);
    }
    this.sendJson({ _tag: "Exit", requestId, exit: { _tag: "Success", value } });
  }

  sendExitFailure(requestId: string | number, cause: unknown): void {
    const existing = this.openRequests.get(requestId);
    if (existing !== undefined) {
      this.retire(requestId, existing);
      this.openRequests.delete(requestId);
    }
    this.sendJson({ _tag: "Exit", requestId, exit: { _tag: "Failure", cause } });
  }

  countOpen(tag: string): number {
    let n = 0;
    for (const req of this.openRequests.values()) {
      if (req.tag === tag) n += 1;
    }
    return n;
  }

  private emit(type: string, event: Socket.WebSocketEvent): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

function makeSimpleHost(opts: {
  readonly ticketPrefix?: string;
  readonly onPrepare?: () => Promise<ExecutionEnvironmentDescriptor> | ExecutionEnvironmentDescriptor;
  readonly onHostClose?: () => void;
} = {}): { readonly host: Host; readonly getPrepareCalls: () => number; readonly isHostClosed: () => boolean } {
  let prepareCalls = 0;
  let hostClosed = false;
  const prefix = opts.ticketPrefix ?? "secret-ticket-";
  const host: Host = {
    owned: true,
    async prepare() {
      prepareCalls += 1;
      const descriptor = opts.onPrepare ? await opts.onPrepare() : DESCRIPTOR;
      return {
        descriptor,
        httpBaseUrl: "http://127.0.0.1:4567",
        socketUrl: `ws://127.0.0.1:4567/ws?wsTicket=${prefix}${prepareCalls}`,
      };
    },
    async close() {
      hostClosed = true;
      opts.onHostClose?.();
    },
  };
  return {
    host,
    getPrepareCalls: () => prepareCalls,
    isHostClosed: () => hostClosed,
  };
}

function assertSnapshotShape(snap: Snapshot): void {
  for (const key of ["error", "config", "shell", "projection"] as const) {
    if (snap[key] === undefined) {
      assert.equal(Object.hasOwn(snap, key), false, `I-connection-12: undefined key ${key} must be omitted`);
    }
  }
  if (snap.error !== undefined) {
    assert.ok(snap.error.length > 0, "I-connection-12: error must be non-empty");
    assert.equal(snap.error.trim(), snap.error, "I-connection-12: error must be trimmed");
    assert.equal(/[\r\n]|\s{2,}/.test(snap.error), false, "I-connection-12: error must be single-line collapsed");
    assert.equal(/(wsTicket|ticket|token)=secret-/i.test(snap.error), false, "I-connection-12: secret leaked in error");
    const maxLen = snap.error.startsWith("Thread updates failed (") ? 333 : 300;
    assert.ok(snap.error.length <= maxLen, `I-connection-12: error length ${snap.error.length} > ${maxLen}`);
  }
}

// ---------------------------------------------------------------------------
// Known counterexamples (real bugs left visible with { todo })
// ---------------------------------------------------------------------------

test(
  "I-connection-1: reconnect backoff resets after a healthy session lasting >= BACKOFF_RESET_AFTER_MS",
  async (t) => {
    const clock = createVirtualClock(t);
    const sockets: ControlledSocket[] = [];
    const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
      const sock = new ControlledSocket(url, sockets.length, {
        onRequest(s, req) {
          if (req.tag === WS_METHODS.subscribeServerConfig) {
            s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: SERVER_CONFIG_DEFAULT })]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            s.sendChunk(req.id, [
              encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]) }),
              encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
            ]);
          }
        },
      });
      sockets.push(sock);
      return sock;
    });
    const SERVER_CONFIG_DEFAULT = BASE_SERVER_CONFIG;
    const { host } = makeSimpleHost();
    const engine = await connect(host, {
      webSocketLayer: wsLayer,
      startupTimeoutMs: 15_000,
      retryBaseDelayMs: 100,
      retryMaxDelayMs: 5_000,
      pingIntervalMs: 120_000,
    });
    let lastSnap: Snapshot | undefined;
    const off = engine.subscribe((s) => {
      lastSnap = s;
    });
    try {
      await clock.settle(() => lastSnap?.connection === "ready");
      // Shortest counterexample: ready -> drop -> tick(100) -> ready -> advance 35s -> drop -> retry delay should be 100, actually 200
      sockets[0]!.close(1006, "drop-1");
      await clock.settle(() => lastSnap?.connection === "disconnected");
      clock.tick(100);
      await clock.settle(() => sockets.length === 2 && lastSnap?.connection === "ready");
      assert.equal(sockets.length, 2);
      assert.equal(lastSnap?.connection, "ready");

      // Stay connected longer than BACKOFF_RESET_AFTER_MS (30_000 ms)
      clock.tick(35_000);
      await clock.settle();
      const delaysBeforeDrop2 = clock.scheduledDelays.length;
      sockets[1]!.close(1006, "drop-2");
      await clock.settle();
      const retryDelays = clock.scheduledDelays.slice(delaysBeforeDrop2).filter((d) => d < 10_000);
      assert.deepEqual(retryDelays, [100]);
    } finally {
      off();
      await engine.close();
      clock.restore();
    }
  },
);

test(
  "I-connection-2: select(null) while connecting interrupts eager subscribeThread once ready",
  async (t) => {
    const clock = createVirtualClock(t);
    const sockets: ControlledSocket[] = [];
    let holdShell = false;
    let releaseShell: (() => void) | undefined;

    const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
      const idx = sockets.length;
      const sock = new ControlledSocket(url, idx, {
        onRequest(s, req) {
          if (req.tag === WS_METHODS.subscribeServerConfig) {
            s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            const send = () =>
              s.sendChunk(req.id, [
                encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(idx + 1, [makeThreadShell(THREAD_A, "A")]) }),
                encodeShellItem({ kind: "synchronized", throughSequence: idx + 1 }),
              ]);
            if (holdShell) releaseShell = send;
            else send();
          }
        },
      });
      sockets.push(sock);
      return sock;
    });

    const { host } = makeSimpleHost();
    const engine = await connect(host, {
      webSocketLayer: wsLayer,
      startupTimeoutMs: 15_000,
      retryBaseDelayMs: 50,
      retryMaxDelayMs: 500,
      pingIntervalMs: 120_000,
    });
    try {
      engine.select(THREAD_A);
      await clock.settle();
      // Shortest counterexample: ready -> select(A) -> drop -> tick -> open+configSnap -> select(null) -> shellSnap
      holdShell = true;
      sockets[0]!.close(1006, "drop");
      await clock.settle();
      clock.tick(50);
      await clock.settle(() => sockets.length === 2 && sockets[1]!.countOpen(ORCHESTRATION_V2_WS_METHODS.subscribeThread) === 1);
      assert.equal(sockets.length, 2);
      assert.equal(sockets[1]!.countOpen(ORCHESTRATION_V2_WS_METHODS.subscribeThread), 1);

      await clock.settle(() => releaseShell !== undefined, "the chat list request");
      let now: Snapshot | undefined;
      engine.subscribe((s) => { now = s; });
      assert.equal(now?.connection, "connecting");
      engine.select(null);
      releaseShell!();
      await clock.settle(() => now?.connection === "ready", "ready");
      await clock.settle(() => sockets[1]!.countOpen(ORCHESTRATION_V2_WS_METHODS.subscribeThread) === 0, "the old thread's unsubscribe");
      assert.equal(
        sockets[1]!.countOpen(ORCHESTRATION_V2_WS_METHODS.subscribeThread),
        0,
        "subscribeThread must be interrupted once ready with select(null)",
      );
    } finally {
      await engine.close();
      clock.restore();
    }
  },
);

test(
  "I-connection-3: re-entrant emit() skips unsubscribed siblings and preserves consistent snapshot stream",
  async (t) => {
    const clock = createVirtualClock(t);
    const sockets: ControlledSocket[] = [];
    let threadReqId: string | number = 0;

    const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
      const sock = new ControlledSocket(url, sockets.length, {
        onRequest(s, req) {
          if (req.tag === WS_METHODS.subscribeServerConfig) {
            s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            s.sendChunk(req.id, [
              encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]) }),
              encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
            ]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
            threadReqId = req.id;
            s.sendChunk(req.id, [
              encodeThreadItem({
                kind: "snapshot",
                snapshotSequence: 10,
                projection: makeThreadProjection(req.payload.threadId as ThreadId, "T", "hi"),
              }),
              encodeThreadItem({ kind: "synchronized" }),
            ]);
          }
        },
      });
      sockets.push(sock);
      return sock;
    });

    const { host } = makeSimpleHost();
    const engine = await connect(host, {
      webSocketLayer: wsLayer,
      startupTimeoutMs: 15_000,
      retryBaseDelayMs: 50,
      retryMaxDelayMs: 500,
      pingIntervalMs: 120_000,
    });
    try {
      // Sub-case A: L1 unsubscribes L2 inside emit(); L2 must not be invoked afterward.
      engine.select(THREAD_A);
      await clock.settle();

      const l2CallsAfterUnsub: Snapshot[] = [];
      let unsub2: (() => void) | undefined;
      let triggeredUnsub = false;
      const unsub1 = engine.subscribe(() => {
        if (!triggeredUnsub && unsub2 !== undefined) {
          triggeredUnsub = true;
          unsub2();
        }
      });
      unsub2 = engine.subscribe((s) => {
        if (triggeredUnsub) l2CallsAfterUnsub.push(s);
      });
      engine.select(null);
      unsub1();
      assert.equal(l2CallsAfterUnsub.length, 0, "unsubscribed listener must never be called");

      // Sub-case B: L1 calls select(THREAD_B) inside emit() when error arrives; L2 must not see duplicate snapshots.
      engine.select(THREAD_A);
      await clock.settle();
      const l1Errors: Array<string | undefined> = [];
      const l2Errors: Array<string | undefined> = [];
      let reentered = false;
      const off1 = engine.subscribe((s) => {
        l1Errors.push(s.error);
        if (!reentered && s.error !== undefined) {
          reentered = true;
          engine.select(THREAD_B);
        }
      });
      const off2 = engine.subscribe((s) => {
        l2Errors.push(s.error);
      });
      sockets[0]!.sendExitSuccess(threadReqId, null);
      await clock.settle();
      off1();
      off2();
      assert.deepEqual(l2Errors, l1Errors);
    } finally {
      await engine.close();
      clock.restore();
    }
  },
);

test(
  "I-connection-4: applyConfigStreamEvent compactSnapshot preserves carried themes, usageLimitSources, and hostPressure",
  () => {
    const withThemes = applyConfigStreamEvent(
      applyConfigStreamEvent(undefined, { version: 1, type: "snapshot", config: BASE_SERVER_CONFIG }),
      { version: 1, type: "environmentThemesUpdated", payload: { themes: [THEME_DARK] } },
    );
    const compact: CompactServerConfig = {
      ...BASE_SERVER_CONFIG,
      environment: {
        ...BASE_SERVER_CONFIG.environment,
        capabilities: { ...BASE_SERVER_CONFIG.environment.capabilities, hostPressure: true },
      },
    };
    const fromFull = applyConfigStreamEvent(withThemes, {
      version: 1,
      type: "snapshot",
      config: { ...BASE_SERVER_CONFIG, environment: compact.environment },
    });
    const fromCompact = applyConfigStreamEvent(withThemes, {
      version: 1,
      type: "compactSnapshot",
      config: compact,
    });
    assert.deepEqual(fromCompact?.environmentThemes, fromFull?.environmentThemes);
  },
);

test(
  "I-connection-5: applyShellStreamItem synchronized never clears needsSnapshot without an authoritative snapshot",
  () => {
    const s1 = applyShellStreamItem(INITIAL_SHELL_STATE, {
      kind: "snapshot",
      snapshot: makeShellSnapshot(10, []),
    });
    const sMissing = applyShellStreamItem(s1, {
      kind: "thread.patched",
      sequence: 11,
      location: "active",
      threadId: THREAD_A,
      patch: { title: "Missing" },
    });
    assert.equal(sMissing.needsSnapshot, true);
    const sAfterSync = applyShellStreamItem(sMissing, {
      kind: "synchronized",
      throughSequence: 11,
    });
    assert.equal(sAfterSync.needsSnapshot, true);
  },
);

// ---------------------------------------------------------------------------
// I-connection-6..12: Connection State Machine (explore + real connect replay)
// ---------------------------------------------------------------------------

type FsmAction =
  | "open"
  | "welcome"
  | "shellSnap"
  | "shellGap"
  | "threadSnap"
  | "threadDelta"
  | "threadGap"
  | "threadFail"
  | "threadEnd"
  | "threadTick"
  | "configFail"
  | "drop"
  | "tick"
  | "selectA"
  | "selectB"
  | "selectNull"
  | "dispatch"
  | "replyOk"
  | "replyFail"
  | "close";

interface FsmState {
  readonly phase: "connecting" | "ready" | "disconnected";
  readonly closed: boolean;
  readonly socket: "none" | "opening" | "open";
  readonly hasConfig: boolean;
  readonly hasShell: boolean;
  readonly selected: "none" | "A" | "B";
  readonly threadSub: "none" | "A" | "B";
  readonly hasProj: boolean;
  readonly threadRetry: boolean;
  readonly connRetry: boolean;
  readonly inflight: boolean;
}

const FSM_INITIAL: FsmState = {
  phase: "connecting",
  closed: false,
  socket: "opening",
  hasConfig: false,
  hasShell: false,
  selected: "none",
  threadSub: "none",
  hasProj: false,
  threadRetry: false,
  connRetry: false,
  inflight: false,
};

function fsmActions(s: FsmState): readonly FsmAction[] {
  if (s.closed) return [];
  const out: FsmAction[] = [];
  if (s.socket === "opening") out.push("open");
  if (s.socket === "open" && !s.hasConfig) out.push("welcome");
  if (s.socket === "open" && s.hasConfig && !s.hasShell) out.push("shellSnap");
  if (s.socket === "open" && s.hasConfig && s.hasShell) out.push("shellGap");
  if (s.socket === "open" && s.threadSub !== "none" && !s.threadRetry) {
    out.push("threadSnap");
    if (s.hasProj) out.push("threadDelta", "threadGap");
    out.push("threadFail", "threadEnd");
  }
  if (s.socket === "open" && s.threadRetry) out.push("threadTick");
  if (s.socket === "open" && s.hasConfig) out.push("configFail");
  if (s.socket !== "none") out.push("drop");
  if (s.connRetry) out.push("tick");
  if (s.selected !== "A") out.push("selectA");
  if (s.selected !== "B") out.push("selectB");
  // Exclude selectNull while connecting with active eager threadSub (captured separately as I-connection-2).
  if (s.selected !== "none" && !(s.phase === "connecting" && s.threadSub !== "none")) {
    out.push("selectNull");
  }
  if (s.phase === "ready" && !s.inflight) out.push("dispatch");
  if (s.inflight) out.push("replyOk", "replyFail");
  out.push("close");
  return out;
}

function fsmStep(s: FsmState, action: FsmAction): FsmState {
  switch (action) {
    case "open":
      return { ...s, socket: "open" };
    case "welcome":
      return {
        ...s,
        hasConfig: true,
        threadSub: s.selected,
      };
    case "shellSnap":
      return {
        ...s,
        hasShell: true,
        phase: "ready",
        threadSub: s.selected,
      };
    case "shellGap":
      return s;
    case "threadSnap":
      return { ...s, hasProj: true };
    case "threadDelta":
    case "threadGap":
      return s;
    case "threadFail":
    case "threadEnd":
      return s.threadSub !== s.selected
        ? { ...s, threadSub: "none", threadRetry: false }
        : { ...s, threadRetry: true };
    case "threadTick":
      return { ...s, threadRetry: false };
    case "configFail":
    case "drop":
      return {
        ...s,
        phase: "disconnected",
        socket: "none",
        hasConfig: false,
        hasShell: false,
        threadSub: "none",
        threadRetry: false,
        connRetry: true,
        inflight: false,
      };
    case "tick":
      return {
        ...s,
        phase: "connecting",
        socket: "opening",
        connRetry: false,
      };
    case "selectA":
      return {
        ...s,
        selected: "A",
        hasProj: false,
        threadRetry: false,
        threadSub: s.phase === "ready" ? "A" : s.threadSub,
      };
    case "selectB":
      return {
        ...s,
        selected: "B",
        hasProj: false,
        threadRetry: false,
        threadSub: s.phase === "ready" ? "B" : s.threadSub,
      };
    case "selectNull":
      return {
        ...s,
        selected: "none",
        hasProj: false,
        threadRetry: false,
        threadSub: s.phase === "ready" ? "none" : s.threadSub,
      };
    case "dispatch":
      return { ...s, inflight: true };
    case "replyOk":
    case "replyFail":
      return { ...s, inflight: false };
    case "close":
      return {
        phase: "disconnected",
        closed: true,
        socket: "none",
        hasConfig: false,
        hasShell: false,
        selected: s.selected,
        threadSub: "none",
        hasProj: false,
        threadRetry: false,
        connRetry: false,
        inflight: false,
      };
  }
}

function fsmKey(s: FsmState): string {
  return [
    s.phase,
    s.closed ? 1 : 0,
    s.socket,
    s.hasConfig ? 1 : 0,
    s.hasShell ? 1 : 0,
    s.selected,
    s.threadSub,
    s.hasProj ? 1 : 0,
    s.threadRetry ? 1 : 0,
    s.connRetry ? 1 : 0,
    s.inflight ? 1 : 0,
  ].join(":");
}

const ALLOWED_PHASE_EDGES = new Set([
  "connecting->connecting",
  "connecting->ready",
  "connecting->disconnected",
  "ready->ready",
  "ready->disconnected",
  "disconnected->connecting",
  "disconnected->disconnected",
]);

interface HarnessDriver {
  readonly clock: VirtualClock;
  readonly sockets: ControlledSocket[];
  readonly snapshots: Snapshot[];
  readonly getPrepareCalls: () => number;
  readonly getEngine: () => Engine;
  readonly runAction: (action: FsmAction) => Promise<void>;
  readonly checkInvariants: (afterClose?: boolean) => void;
  readonly cleanup: () => Promise<void>;
}

async function startHarness(
  t: { mock: { timers: { enable: (opts: { apis: ["setTimeout", "Date"]; now: number }) => void; tick: (ms: number) => void; reset: () => void } } },
  options: { readonly deferFirstConnect?: boolean } = {},
): Promise<HarnessDriver> {
  const clock = createVirtualClock(t);
  const sockets: ControlledSocket[] = [];
  const snapshots: Snapshot[] = [];
  const serverText: Record<string, string> = { [THREAD_A]: "initA", [THREAD_B]: "initB" };
  let cmdCounter = 0;

  interface SessionRefs {
    readonly sock: ControlledSocket;
    configReqId?: string | number;
    shellReqId?: string | number;
    threadReqId?: string | number;
    threadId?: ThreadId;
    threadSeq: number;
    threadText: string;
    dispatchReqId?: string | number;
    dispatchPromise?: Promise<void>;
    dispatchSettled: boolean;
  }

  const sessions: SessionRefs[] = [];
  let shellSeq = 1;
  let deferNextOpen = options.deferFirstConnect ?? false;
  let autoWelcome = !(options.deferFirstConnect ?? false);
  let autoShell = !(options.deferFirstConnect ?? false);
  let selectedModel: ThreadId | null = null;
  let closedModel = false;
  let seenSnapshotCount = 0;

  const currentSession = (): SessionRefs | undefined => {
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
      if (sessions[i]!.sock.readyState !== ControlledSocket.CLOSED) return sessions[i];
    }
    return undefined;
  };

  const sendConfigSnap = (s: ControlledSocket, id: string | number, sessionIdx: number) => {
    s.sendChunk(id, [
      encodeConfigEvent({
        version: 1,
        type: "snapshot",
        config: { ...BASE_SERVER_CONFIG, cwd: `C:\\workspace\\s${sessionIdx}` },
      }),
    ]);
  };

  const sendShellSnap = (s: ControlledSocket, id: string | number) => {
    const seq = ++shellSeq;
    s.sendChunk(id, [
      encodeShellItem({
        kind: "snapshot",
        snapshot: makeShellSnapshot(seq, [
          makeThreadShell(THREAD_A, `A-${seq}`),
          makeThreadShell(THREAD_B, `B-${seq}`),
        ]),
      }),
      encodeShellItem({ kind: "synchronized", throughSequence: seq }),
    ]);
  };

  const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
    const sessionIdx = sockets.length;
    const ref: SessionRefs = {
      sock: undefined as unknown as ControlledSocket,
      threadSeq: 10,
      threadText: "",
      dispatchSettled: true,
    };
    const sock = new ControlledSocket(url, sessionIdx, {
      deferOpen: deferNextOpen,
      onRequest(s, req) {
        if (s.readyState !== ControlledSocket.OPEN) return;
        if (req.tag === WS_METHODS.subscribeServerConfig) {
          ref.configReqId = req.id;
          if (autoWelcome) sendConfigSnap(s, req.id, sessionIdx);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
          ref.shellReqId = req.id;
          if (autoShell) sendShellSnap(s, req.id);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
          ref.threadReqId = req.id;
          ref.threadId = req.payload.threadId as ThreadId;
          ref.threadSeq = 10;
          ref.threadText = serverText[ref.threadId]!;
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
          ref.dispatchReqId = req.id;
        }
      },
    });
    (ref as { sock: ControlledSocket }).sock = sock;
    sockets.push(sock);
    sessions.push(ref);
    return sock;
  });

  const { host, getPrepareCalls } = makeSimpleHost();
  const engine = await connect(host, {
    webSocketLayer: wsLayer,
    startupTimeoutMs: 15_000,
    retryBaseDelayMs: 50,
    retryMaxDelayMs: 400,
    pingIntervalMs: 120_000,
  });
  await clock.settle();
  autoWelcome = false;
  autoShell = false;
  deferNextOpen = true;

  const unsub = engine.subscribe((snap) => {
    assertSnapshotShape(snap);
    const prev = snapshots.at(-1);
    if (prev !== undefined) {
      assert.equal(
        prev.connection === snap.connection &&
          prev.error === snap.error &&
          prev.config === snap.config &&
          prev.shell === snap.shell &&
          prev.projection === snap.projection,
        false,
        "I-connection-12: emit must never notify twice with identical snapshot",
      );
      const edge = `${prev.connection}->${snap.connection}`;
      assert.ok(ALLOWED_PHASE_EDGES.has(edge), `I-connection-6: illegal phase transition ${edge}`);
    }
    snapshots.push(snap);
  });

  const probeStaleStreams = () => {
    const beforeCount = snapshots.length;
    const current = currentSession();
    // Probe recent closed sockets and recently retired requests on the active socket (O(1) per step)
    const closedSessions = sessions.filter((r) => r.sock.readyState === ControlledSocket.CLOSED).slice(-2);
    for (const ref of closedSessions) {
      if (ref.threadReqId !== undefined && ref.threadId !== undefined) {
        ref.sock.sendChunk(
          ref.threadReqId,
          [
            encodeThreadItem({
              kind: "snapshot",
              snapshotSequence: 999,
              projection: makeThreadProjection(ref.threadId, "STALE_SOCK", "stale"),
            }),
          ],
          true,
        );
      }
    }
    if (current !== undefined) {
      const s = current.sock;
      for (const retired of s.retiredThreadReqs.slice(-2)) {
        s.sendChunk(retired.id, [
          encodeThreadItem({
            kind: "snapshot",
            snapshotSequence: 998,
            projection: makeThreadProjection(retired.threadId as ThreadId, "STALE_EPOCH", "stale"),
          }),
        ]);
      }
      for (const retiredShell of s.retiredShellReqs.slice(-2)) {
        s.sendChunk(retiredShell, [
          encodeShellItem({
            kind: "snapshot",
            snapshot: makeShellSnapshot(999, [makeThreadShell(THREAD_A, "STALE_SHELL")]),
          }),
        ]);
      }
    }
    assert.equal(
      snapshots.length,
      beforeCount,
      "I-connection-11: stale socket/stream/epoch frames must not emit or alter state",
    );
    if (current && closedModel) {
      assert.equal(snapshots.length, seenSnapshotCount);
    }
  };

  const checkInvariants = (afterClose = false) => {
    const live = sockets.filter((s) => s.readyState !== ControlledSocket.CLOSED);
    assert.ok(live.length <= 1, `I-connection-7: expected <= 1 live socket, got ${live.length}`);
    for (let i = 0; i < sockets.length - 1; i += 1) {
      assert.equal(
        sockets[i]!.readyState,
        ControlledSocket.CLOSED,
        `I-connection-7: earlier socket #${i} still open`,
      );
    }

    const active = live[0];
    if (active !== undefined) {
      assert.ok(
        active.countOpen(WS_METHODS.subscribeServerConfig) <= 1,
        "I-connection-10: > 1 open subscribeServerConfig",
      );
      assert.ok(
        active.countOpen(ORCHESTRATION_V2_WS_METHODS.subscribeShell) <= 1,
        "I-connection-10: > 1 open subscribeShell",
      );
      assert.ok(
        active.countOpen(ORCHESTRATION_V2_WS_METHODS.subscribeThread) <= 1,
        "I-connection-10: > 1 open subscribeThread",
      );
    }

    const retryTimers = [...clock.activeTimers.values()].filter((ms) => ms < 10_000);
    const snap = snapshots.at(-1)!;
    if (afterClose) {
      assert.equal(live.length, 0, "I-connection-7: live socket remained after close");
      assert.equal(clock.activeTimers.size, 0, "I-connection-8: pending timers remained after close");
      assert.equal(snap.connection, "disconnected", "I-connection-12: closed phase must be disconnected");
      assert.equal(snap.error, undefined, "I-connection-12: closed error must be undefined");
    } else {
      assert.ok(retryTimers.length <= 2, `I-connection-8: unexpected extra retry timers: ${retryTimers.length}`);
      if (snap.connection === "ready") {
        assert.equal(retryTimers.length <= 1, true);
        if (selectedModel === null) {
          assert.equal(snap.projection, undefined, "I-connection-12: projection must be undefined when selected is null");
          assert.equal(snap.error, undefined, "I-connection-12: error must be undefined when selected is null while ready");
        }
        if (snap.projection !== undefined) {
          assert.equal(snap.projection.thread.id, selectedModel, "I-connection-12: ready projection matches selectedThreadId");
          assert.equal(
            snap.projection.thread.title,
            `s${sockets.length - 1}`,
            "I-connection-12: ready projection must come from current session",
          );
        }
      } else if (snap.connection === "disconnected") {
        assert.ok(
          typeof snap.error === "string" && snap.error.length > 0,
          "I-connection-12: disconnected before close must have non-empty error",
        );
      }
    }
    probeStaleStreams();
  };

  const closeEngine = async () => {
    closedModel = true;
    const cp = engine.close();
    let done = false;
    void cp.then(() => {
      done = true;
    });
    await clock.settle(() => {
      if (!done && clock.activeTimers.size > 0) {
        clock.tick(1000);
      }
      return done;
    }, "close");
    await cp;
  };

  const runAction = async (action: FsmAction): Promise<void> => {
    const cur = currentSession();
    switch (action) {
      case "open": {
        cur?.sock.openNow();
        await clock.settle(() => cur === undefined || cur.configReqId !== undefined, "open");
        break;
      }
      case "welcome": {
        if (cur && cur.configReqId !== undefined) {
          sendConfigSnap(cur.sock, cur.configReqId, cur.sock.sessionIndex);
          await clock.settle(
            () =>
              cur.shellReqId !== undefined &&
              (selectedModel === null || cur.threadReqId !== undefined),
            "welcome",
          );
        }
        break;
      }
      case "shellSnap": {
        if (cur && cur.shellReqId !== undefined) {
          sendShellSnap(cur.sock, cur.shellReqId);
          await clock.settle(
            () =>
              snapshots.at(-1)?.connection === "ready" &&
              (selectedModel === null || cur.threadReqId !== undefined),
            "shellSnap",
          );
        }
        break;
      }
      case "shellGap": {
        if (cur && cur.shellReqId !== undefined) {
          const prevReqId = cur.shellReqId;
          cur.sock.sendChunk(prevReqId, [encodeShellItem({ kind: "snapshot-required" })]);
          await clock.settle();
          if (cur.shellReqId !== undefined && cur.shellReqId !== prevReqId) {
            sendShellSnap(cur.sock, cur.shellReqId);
            await clock.settle();
          }
        }
        break;
      }
      case "threadSnap": {
        if (cur && cur.threadReqId !== undefined && cur.threadId !== undefined) {
          const text = serverText[cur.threadId]!;
          cur.threadText = text;
          cur.sock.sendChunk(cur.threadReqId, [
            encodeThreadItem({
              kind: "snapshot",
              snapshotSequence: cur.threadSeq,
              projection: makeThreadProjection(cur.threadId, `s${cur.sock.sessionIndex}`, text),
            }),
            encodeThreadItem({ kind: "synchronized" }),
          ]);
          await clock.settle();
        }
        break;
      }
      case "threadDelta": {
        if (cur && cur.threadReqId !== undefined && cur.threadId !== undefined) {
          const chunk = "+d";
          cur.threadSeq += 1;
          cur.sock.sendChunk(cur.threadReqId, [
            encodeThreadItem({
              kind: "text-delta",
              sequence: cur.threadSeq,
              target: "message",
              id: cur.threadId === THREAD_A ? MSG_A : MessageId.make(`msg-${cur.threadId}`),
              mirrorItemId: cur.threadId === THREAD_A ? ITEM_A : TurnItemId.make(`item-${cur.threadId}`),
              offset: cur.threadText.length,
              chunk,
              occurredAt: NOW,
            }),
          ]);
          cur.threadText += chunk;
          serverText[cur.threadId] = cur.threadText;
          await clock.settle();
        }
        break;
      }
      case "threadGap": {
        if (cur && cur.threadReqId !== undefined && cur.threadId !== undefined) {
          const prevReqId = cur.threadReqId;
          cur.threadSeq += 1;
          cur.sock.sendChunk(prevReqId, [
            encodeThreadItem({
              kind: "text-delta",
              sequence: cur.threadSeq,
              target: "message",
              id: cur.threadId === THREAD_A ? MSG_A : MessageId.make(`msg-${cur.threadId}`),
              mirrorItemId: cur.threadId === THREAD_A ? ITEM_A : TurnItemId.make(`item-${cur.threadId}`),
              offset: cur.threadText.length + 10,
              chunk: "gap",
              occurredAt: NOW,
            }),
          ]);
          await clock.settle();
          if (cur.threadReqId !== undefined && cur.threadReqId !== prevReqId) {
            cur.sock.sendChunk(cur.threadReqId, [
              encodeThreadItem({
                kind: "snapshot",
                snapshotSequence: ++cur.threadSeq,
                projection: makeThreadProjection(cur.threadId, `s${cur.sock.sessionIndex}`, cur.threadText),
              }),
              encodeThreadItem({ kind: "synchronized" }),
            ]);
            await clock.settle();
          }
        }
        break;
      }
      case "threadFail": {
        if (cur && cur.threadReqId !== undefined) {
          cur.sock.sendExitFailure(cur.threadReqId, [{ _tag: "Die", defect: "thread-boom" }]);
          await clock.settle();
        }
        break;
      }
      case "threadEnd": {
        if (cur && cur.threadReqId !== undefined) {
          cur.sock.sendExitSuccess(cur.threadReqId, null);
          await clock.settle();
        }
        break;
      }
      case "threadTick": {
        const prevThreadReq = cur?.threadReqId;
        clock.tick(400);
        if (prevThreadReq !== undefined) {
          await clock.settle(() => cur === undefined || cur.threadReqId !== prevThreadReq, "threadTick");
        } else {
          await clock.settle();
        }
        break;
      }
      case "configFail": {
        if (cur && cur.configReqId !== undefined) {
          cur.sock.sendExitFailure(cur.configReqId, [{ _tag: "Die", defect: "config-boom" }]);
          await clock.settle(() => snapshots.at(-1)?.connection === "disconnected", "configFail");
        }
        break;
      }
      case "drop": {
        cur?.sock.close(1006, "drop");
        await clock.settle(() => snapshots.at(-1)?.connection === "disconnected", "drop");
        break;
      }
      case "tick": {
        const before = sockets.length;
        clock.tick(400);
        await clock.settle(() => sockets.length > before, "tick");
        break;
      }
      case "selectA": {
        selectedModel = THREAD_A;
        engine.select(THREAD_A);
        await clock.settle(
          () =>
            snapshots.at(-1)?.connection !== "ready" ||
            cur?.threadId === THREAD_A,
          "selectA",
        );
        break;
      }
      case "selectB": {
        selectedModel = THREAD_B;
        engine.select(THREAD_B);
        await clock.settle(
          () =>
            snapshots.at(-1)?.connection !== "ready" ||
            cur?.threadId === THREAD_B,
          "selectB",
        );
        break;
      }
      case "selectNull": {
        selectedModel = null;
        engine.select(null);
        await clock.settle();
        break;
      }
      case "dispatch": {
        if (cur) {
          const cmd = Schema.decodeSync(OrchestrationV2Command)({
            commandId: `cmd-fsm-${++cmdCounter}`,
            type: "thread.archive",
            threadId: THREAD_A,
          });
          cur.dispatchSettled = false;
          cur.dispatchPromise = engine.dispatch(cmd).then(
            () => {
              cur.dispatchSettled = true;
            },
            () => {
              cur.dispatchSettled = true;
            },
          );
          await clock.settle();
        }
        break;
      }
      case "replyOk": {
        if (cur && cur.dispatchReqId !== undefined) {
          cur.sock.sendExitSuccess(cur.dispatchReqId, { sequence: ++shellSeq });
          await clock.settle();
          assert.equal(cur.dispatchSettled, true);
        }
        break;
      }
      case "replyFail": {
        if (cur && cur.dispatchReqId !== undefined) {
          cur.sock.sendExitFailure(cur.dispatchReqId, [{ _tag: "Die", defect: "cmd-fail" }]);
          await clock.settle();
          assert.equal(cur.dispatchSettled, true);
        }
        break;
      }
      case "close": {
        await closeEngine();
        seenSnapshotCount = snapshots.length;
        await clock.settle();
        for (const s of sessions) {
          if (s.dispatchPromise) await s.dispatchPromise;
          assert.equal(s.dispatchSettled, true);
        }
        break;
      }
    }
    checkInvariants(closedModel);
  };

  return {
    clock,
    sockets,
    snapshots,
    getPrepareCalls,
    getEngine: () => engine,
    runAction,
    checkInvariants,
    async cleanup() {
      await closeEngine();
      await clock.settle();
      seenSnapshotCount = snapshots.length;
      unsub();
      checkInvariants(true);
      clock.restore();
    },
  };
}

test("I-connection-6..12 (FSM exploration + real connect() replay): phase edges, single socket/timer/stream, stale isolation, snapshot consistency", async (t) => {
  // 1. Exhaustively explore the finite state machine (`closed: true`) and record shortest paths to every state + all edges.
  const statePaths = new Map<string, readonly FsmAction[]>();
  const allNonCloseEdges = new Set<string>();
  const adj = new Map<string, Array<{ readonly action: FsmAction; readonly next: FsmState; readonly nextKey: string }>>();

  const explored = explore<FsmState, FsmAction>({
    initial: [FSM_INITIAL],
    actions: fsmActions,
    step: fsmStep,
    key: fsmKey,
    check(state, via) {
      const k = fsmKey(state);
      if (via) {
        const edge = `${via.from.phase}->${state.phase}`;
        assert.ok(ALLOWED_PHASE_EDGES.has(edge), `FSM illegal phase edge ${edge}`);
        const fromKey = fsmKey(via.from);
        if (!statePaths.has(k)) {
          statePaths.set(k, [...(statePaths.get(fromKey) ?? []), via.action]);
        }
        const list = adj.get(fromKey) ?? [];
        list.push({ action: via.action, next: state, nextKey: k });
        adj.set(fromKey, list);
        if (via.action !== "close") {
          allNonCloseEdges.add(`${fromKey}::${via.action}`);
        }
      } else {
        statePaths.set(k, []);
      }
      assert.equal(state.socket === "none" && state.hasConfig, false);
      assert.equal(state.closed && state.connRetry, false);
    },
  });
  assert.equal(explored.closed, true, "connection FSM exploration must cover all reachable states");

  // 2a. Cover EVERY non-close transition of ALL reachable states on real connect() via a shortest-BFS transition-covering walk.
  {
    const drv = await startHarness(t);
    try {
      await drv.runAction("drop");
      await drv.runAction("tick");
      assert.equal(drv.snapshots.at(-1)?.connection, "connecting");

      let curKey = fsmKey(FSM_INITIAL);
      const visitedEdges = new Set<string>();

      while (visitedEdges.size < allNonCloseEdges.size) {
        // BFS from curKey (using only non-close edges) to reach the nearest state with an unvisited edge
        const queue: Array<{ key: string; path: FsmAction[] }> = [{ key: curKey, path: [] }];
        const seen = new Set<string>([curKey]);
        let found: { path: FsmAction[]; nextKey: string; edgeId: string } | undefined;

        while (queue.length > 0 && found === undefined) {
          const item = queue.shift()!;
          for (const e of adj.get(item.key) ?? []) {
            if (e.action === "close") continue;
            const edgeId = `${item.key}::${e.action}`;
            if (!visitedEdges.has(edgeId)) {
              found = { path: [...item.path, e.action], nextKey: e.nextKey, edgeId };
              break;
            }
            if (!seen.has(e.nextKey)) {
              seen.add(e.nextKey);
              queue.push({ key: e.nextKey, path: [...item.path, e.action] });
            }
          }
        }
        assert.ok(found !== undefined, "all non-close edges must be reachable from any non-closed FSM state");
        let walkKey = curKey;
        for (const act of found.path) {
          await drv.runAction(act);
          visitedEdges.add(`${walkKey}::${act}`);
          const edgeObj = (adj.get(walkKey) ?? []).find((e) => e.action === act);
          if (edgeObj) walkKey = edgeObj.nextKey;
        }
        curKey = found.nextKey;
      }
      assert.equal(visitedEdges.size, allNonCloseEdges.size);
    } finally {
      await drv.cleanup();
    }
  }

  // 2b. Cover `close` from EVERY non-closed reachable state on fresh real connect() instances.
  for (const [stateKey, path] of statePaths) {
    const canClose = (adj.get(stateKey) ?? []).some((e) => e.action === "close");
    if (!canClose) continue;
    const drv = await startHarness(t);
    try {
      await drv.runAction("drop");
      await drv.runAction("tick");
      assert.equal(drv.snapshots.at(-1)?.connection, "connecting");
      for (const act of path) await drv.runAction(act);
      await drv.runAction("close");
    } finally {
      await drv.cleanup();
    }
  }
});

test("I-connection-6..12 (bounded words): all length-0..3 interleavings over core connection actions on real connect()", async (t) => {
  const CORE_ALPHABET = [
    "selectA",
    "selectB",
    "selectNull",
    "threadGap",
    "threadFail",
    "drop",
  ] as const satisfies readonly FsmAction[];

  const allWords = [...words(CORE_ALPHABET, 3)];
  for (const word of allWords) {
    const drv = await startHarness(t);
    try {
      for (const act of word) {
        if (act === "drop") {
          await drv.runAction("drop");
          await drv.runAction("tick");
          await drv.runAction("open");
          await drv.runAction("welcome");
          await drv.runAction("shellSnap");
        } else {
          await drv.runAction(act);
        }
      }
    } finally {
      await drv.cleanup();
    }
  }
});

test("I-connection-11: events from stale socket, stream, and selection epoch of the same thread never change state", async (t) => {
  const clock = createVirtualClock(t);
  const sockets: ControlledSocket[] = [];
  let holdShell = false;
  let releaseShell: (() => void) | undefined;
  const threadReqs: Array<{ session: number; id: string | number; threadId: ThreadId }> = [];
  const shellReqs: Array<{ session: number; id: string | number }> = [];
  const configReqs: Array<{ session: number; id: string | number }> = [];

  const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
    const session = sockets.length;
    const sock = new ControlledSocket(url, session, {
      onRequest(s, req) {
        if (req.tag === WS_METHODS.subscribeServerConfig) {
          configReqs.push({ session, id: req.id });
          s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
          shellReqs.push({ session, id: req.id });
          const send = () =>
            s.sendChunk(req.id, [
              encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(session + 1, [makeThreadShell(THREAD_A, `S${session}`)]) }),
              encodeShellItem({ kind: "synchronized", throughSequence: session + 1 }),
            ]);
          if (holdShell && session === 1) releaseShell = send;
          else send();
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
          threadReqs.push({ session, id: req.id, threadId: req.payload.threadId as ThreadId });
        }
      },
    });
    sockets.push(sock);
    return sock;
  });

  const { host } = makeSimpleHost();
  const engine = await connect(host, {
    webSocketLayer: wsLayer,
    startupTimeoutMs: 15_000,
    retryBaseDelayMs: 50,
    retryMaxDelayMs: 500,
    pingIntervalMs: 120_000,
  });
  const snaps: Snapshot[] = [];
  const unsub = engine.subscribe((s) => snaps.push(s));

  try {
    engine.select(THREAD_A);
    await clock.settle(() => threadReqs.length === 1);
    const oldSockReq = threadReqs[0]!;
    sockets[0]!.sendChunk(oldSockReq.id, [
      encodeThreadItem({ kind: "snapshot", snapshotSequence: 10, projection: makeThreadProjection(THREAD_A, "S0", "s0") }),
      encodeThreadItem({ kind: "synchronized" }),
    ]);
    await clock.settle(() => snaps.at(-1)?.projection?.thread.title === "S0");

    // Reconnect with held shell -> eager subscribeThread(A, epoch 1) starts on socket 1
    holdShell = true;
    sockets[0]!.close(1006, "drop");
    await clock.settle(() => snaps.at(-1)?.connection === "disconnected");
    clock.tick(50);
    await clock.settle(() => threadReqs.length === 2 && releaseShell !== undefined);
    const staleEpoch1Req = threadReqs[1]!;
    assert.equal(staleEpoch1Req.session, 1);
    assert.equal(staleEpoch1Req.threadId, THREAD_A);

    // Switch A -> B -> A while still connecting: selectedThreadId is THREAD_A again, but epoch changed!
    engine.select(THREAD_B);
    engine.select(THREAD_A);
    await clock.settle();

    // Inject late snapshot on stale epoch-1 request of THREAD_A (still open on socket 1) AND on closed socket 0
    const countBeforeStale = snaps.length;
    sockets[1]!.sendChunk(staleEpoch1Req.id, [
      encodeThreadItem({ kind: "snapshot", snapshotSequence: 20, projection: makeThreadProjection(THREAD_A, "STALE_EPOCH_1", "bad") }),
    ]);
    sockets[0]!.sendChunk(
      oldSockReq.id,
      [encodeThreadItem({ kind: "snapshot", snapshotSequence: 99, projection: makeThreadProjection(THREAD_A, "STALE_SOCK_0", "bad") })],
      true,
    );
    await clock.settle();
    assert.equal(snaps.length, countBeforeStale, "stale-epoch and stale-socket chunks must not emit");
    assert.equal(snaps.some((s) => s.projection?.thread.title.startsWith("STALE_")), false);

    // Release shell -> becomes ready and subscribes fresh epoch-3 request for THREAD_A
    releaseShell?.();
    await clock.settle(() => snaps.at(-1)?.connection === "ready" && threadReqs.length === 3);
    const freshEpoch3Req = threadReqs[2]!;
    assert.equal(freshEpoch3Req.threadId, THREAD_A);
    sockets[1]!.sendChunk(freshEpoch3Req.id, [
      encodeThreadItem({ kind: "snapshot", snapshotSequence: 30, projection: makeThreadProjection(THREAD_A, "FRESH_EPOCH_3", "ok") }),
      encodeThreadItem({ kind: "synchronized" }),
    ]);
    await clock.settle(() => snaps.at(-1)?.projection?.thread.title === "FRESH_EPOCH_3");

    // Stale config/shell requests on closed socket 0 must also be ignored
    const countBeforeOldStreams = snaps.length;
    sockets[0]!.sendChunk(
      configReqs[0]!.id,
      [encodeConfigEvent({ version: 1, type: "snapshot", config: { ...BASE_SERVER_CONFIG, cwd: "C:\\stale" } })],
      true,
    );
    sockets[0]!.sendChunk(
      shellReqs[0]!.id,
      [encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(999, []) })],
      true,
    );
    await clock.settle();
    assert.equal(snaps.length, countBeforeOldStreams);
  } finally {
    unsub();
    await engine.close();
    clock.restore();
  }
});

// ---------------------------------------------------------------------------
// I-connection-9: Bounded exponential backoff schedule (20 consecutive failures)
// ---------------------------------------------------------------------------

test("I-connection-9: reconnect and thread-stream backoff delays follow min(base * 2^min(k, 16), max) and stay <= retryMaxDelayMs", async (t) => {
  const clock = createVirtualClock(t);
  const sockets: ControlledSocket[] = [];
  let failPrepare = false;
  let activeThreadReqId: string | number = 0;

  const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
    const sock = new ControlledSocket(url, sockets.length, {
      onRequest(s, req) {
        if (req.tag === WS_METHODS.subscribeServerConfig) {
          s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
          s.sendChunk(req.id, [
            encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]) }),
            encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
          ]);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
          activeThreadReqId = req.id;
        }
      },
    });
    sockets.push(sock);
    return sock;
  });

  const host: Host = {
    owned: true,
    async prepare() {
      if (failPrepare) throw new Error("transient prepare error");
      return {
        descriptor: DESCRIPTOR,
        httpBaseUrl: "http://127.0.0.1:4567",
        socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=backoff-ticket",
      };
    },
    async close() {},
  };

  const base = 10;
  const max = 5_000;
  const engine = await connect(host, {
    webSocketLayer: wsLayer,
    startupTimeoutMs: 15_000,
    retryBaseDelayMs: base,
    retryMaxDelayMs: max,
    pingIntervalMs: 120_000,
  });

  try {
    await clock.settle();

    // 1. Thread-stream backoff across 20 consecutive failures (attempt 0..19)
    engine.select(THREAD_A);
    await clock.settle();
    for (let k = 0; k < 20; k += 1) {
      const before = clock.scheduledDelays.length;
      sockets[0]!.sendExitFailure(activeThreadReqId, [{ _tag: "Die", defect: "boom" }]);
      await clock.settle();
      const delays = clock.scheduledDelays.slice(before).filter((d) => d <= max);
      const expected = Math.min(base * 2 ** Math.min(k, 16), max);
      assert.deepEqual(delays, [expected], `thread retry #${k} delay`);
      assert.ok(delays[0]! <= max);
      const prevId = activeThreadReqId;
      clock.tick(expected);
      await clock.settle(() => activeThreadReqId !== prevId);
    }

    // 2. Connection-level backoff across 20 consecutive failures (attempt 0..19)
    failPrepare = true;
    const beforeDrop = clock.scheduledDelays.length;
    sockets[0]!.close(1006, "drop");
    await clock.settle();
    for (let k = 0; k < 20; k += 1) {
      const expected = Math.min(base * 2 ** Math.min(k, 16), max);
      const latest = clock.scheduledDelays.slice(beforeDrop).filter((d) => d <= max).at(-1);
      assert.equal(latest, expected, `connection retry #${k} delay`);
      assert.ok(latest! <= max);
      const lenBefore = clock.scheduledDelays.length;
      clock.tick(expected);
      await clock.settle(() => clock.scheduledDelays.length > lenBefore);
    }
  } finally {
    await engine.close();
    await clock.settle();
    assert.equal(clock.activeTimers.size, 0, "I-connection-8: all backoff timers cleared after close");
    clock.restore();
  }
});

// ---------------------------------------------------------------------------
// I-connection-13: Blocked failures fail fast without retrying
// ---------------------------------------------------------------------------

test("I-connection-13: blocked failures never retry across all (kind x timing x source) combinations", async (t) => {
  type Kind = "protocol" | "ConnectionBlockedError" | "EnvironmentAuthorizationError";
  type Timing = "initial" | "reconnect";
  type Source = "prepare" | "rpc";

  const kinds: readonly Kind[] = ["protocol", "ConnectionBlockedError", "EnvironmentAuthorizationError"];
  const timings: readonly Timing[] = ["initial", "reconnect"];
  const sources: readonly Source[] = ["prepare", "rpc"];

  for (const kind of kinds) {
    for (const timing of timings) {
      for (const source of sources) {
        if (kind === "protocol" && source === "rpc") continue; // protocol check only happens on prepared descriptor
        const clock = createVirtualClock(t);
        const sockets: ControlledSocket[] = [];
        let prepareCalls = 0;
        let blockedMode = timing === "initial";

        const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
          const sock = new ControlledSocket(url, sockets.length, {
            onRequest(s, req) {
              if (req.tag === WS_METHODS.subscribeServerConfig) {
                if (blockedMode && source === "rpc") {
                  if (kind === "EnvironmentAuthorizationError") {
                    s.sendExitFailure(req.id, [
                      {
                        _tag: "Fail",
                        error: {
                          _tag: "EnvironmentAuthorizationError",
                          message: "blocked-auth",
                          requiredScope: "orchestration:read",
                        },
                      },
                    ]);
                  } else {
                    // Environment ID mismatch on initialConfig causes session.ts to fail with ConnectionBlockedError
                    s.sendChunk(req.id, [
                      encodeConfigEvent({
                        version: 1,
                        type: "snapshot",
                        config: {
                          ...BASE_SERVER_CONFIG,
                          environment: {
                            ...BASE_SERVER_CONFIG.environment,
                            environmentId: EnvironmentId.make("wrong-env"),
                          },
                        },
                      }),
                    ]);
                  }
                  return;
                }
                s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
              } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
                s.sendChunk(req.id, [
                  encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, []) }),
                  encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
                ]);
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
            if (blockedMode && source === "prepare") {
              if (kind === "protocol") {
                return {
                  descriptor: { ...DESCRIPTOR, orchestrationProtocolVersion: 1 },
                  httpBaseUrl: "http://127.0.0.1:4567",
                  socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=blocked-1",
                };
              }
              throw { _tag: kind, message: `blocked-${kind}`, detail: `blocked-${kind}` };
            }
            return {
              descriptor: DESCRIPTOR,
              httpBaseUrl: "http://127.0.0.1:4567",
              socketUrl: `ws://127.0.0.1:4567/ws?wsTicket=ok-${prepareCalls}`,
            };
          },
          async close() {},
        };

        try {
          if (timing === "initial") {
            await assert.rejects(() =>
              connect(host, {
                webSocketLayer: wsLayer,
                startupTimeoutMs: 15_000,
                retryBaseDelayMs: 50,
                retryMaxDelayMs: 200,
                pingIntervalMs: 120_000,
              }),
            );
            await clock.settle();
            assert.equal(prepareCalls, 1, `initial ${kind}/${source} must not retry prepare`);
            clock.tick(5_000);
            await clock.settle();
            assert.equal(prepareCalls, 1);
            assert.equal(clock.activeTimers.size, 0);
            assert.equal(sockets.every((s) => s.readyState === ControlledSocket.CLOSED), true);
          } else {
            const engine = await connect(host, {
              webSocketLayer: wsLayer,
              startupTimeoutMs: 15_000,
              retryBaseDelayMs: 50,
              retryMaxDelayMs: 200,
              pingIntervalMs: 120_000,
            });
            const snaps: Snapshot[] = [];
            const unsub = engine.subscribe((s) => snaps.push(s));
            try {
              await clock.settle(() => snaps.at(-1)?.connection === "ready");
              blockedMode = true;
              sockets[0]!.close(1006, "drop");
              await clock.settle(() => snaps.at(-1)?.connection === "disconnected");
              clock.tick(50);
              await clock.settle(() => prepareCalls >= 2 && snaps.at(-1)?.connection === "disconnected");

              const callsAtBlocked = prepareCalls;
              assert.equal(callsAtBlocked, 2);
              assert.equal(snaps.at(-1)?.connection, "disconnected");
              assert.ok(snaps.at(-1)?.error);

              // Advancing virtual time arbitrarily far must never schedule or run another retry
              clock.tick(10_000);
              await clock.settle();
              assert.equal(prepareCalls, callsAtBlocked, `reconnect ${kind}/${source} must not retry`);
              assert.equal(clock.activeTimers.size, 0);
            } finally {
              unsub();
              await engine.close();
            }
          }
        } finally {
          clock.restore();
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// I-connection-14: Listener fault isolation & subscribe semantics
// ---------------------------------------------------------------------------

test("I-connection-14: throwing listeners and duplicate unsubscribes never disrupt other listeners or engine state", async (t) => {
  const clock = createVirtualClock(t);
  const sockets: ControlledSocket[] = [];
  const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
    const sock = new ControlledSocket(url, sockets.length, {
      onRequest(s, req) {
        if (req.tag === WS_METHODS.subscribeServerConfig) {
          s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
          s.sendChunk(req.id, [
            encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]) }),
            encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
          ]);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
          s.sendChunk(req.id, [
            encodeThreadItem({
              kind: "snapshot",
              snapshotSequence: 10,
              projection: makeThreadProjection(req.payload.threadId as ThreadId, "T", "hello"),
            }),
            encodeThreadItem({ kind: "synchronized" }),
          ]);
        }
      },
    });
    sockets.push(sock);
    return sock;
  });

  const { host } = makeSimpleHost();
  const engine = await connect(host, {
    webSocketLayer: wsLayer,
    startupTimeoutMs: 15_000,
    retryBaseDelayMs: 50,
    retryMaxDelayMs: 200,
    pingIntervalMs: 120_000,
  });

  try {
    const seenAfterThrow: Snapshot[] = [];
    const lateListenerCalls: Snapshot[] = [];
    let addedLate = false;

    const offThrow = engine.subscribe((s) => {
      if (!addedLate && s.projection !== undefined) {
        addedLate = true;
        // Adding a subscriber inside emit() sends immediate snapshot to new subscriber without double-notifying in outer loop
        engine.subscribe((x) => lateListenerCalls.push(x));
      }
      throw new Error("listener-crash");
    });

    const offHealthy = engine.subscribe((s) => seenAfterThrow.push(s));
    assert.equal(seenAfterThrow.length, 1);

    engine.select(THREAD_A);
    await clock.settle();
    assert.ok(seenAfterThrow.some((s) => s.projection?.thread.id === THREAD_A));
    assert.equal(lateListenerCalls.length, 1);
    assert.equal(lateListenerCalls[0]?.projection?.thread.id, THREAD_A);

    // Double unsubscribe is idempotent
    offThrow();
    offThrow();
    offHealthy();
    offHealthy();

    const countBefore = seenAfterThrow.length;
    engine.select(THREAD_B);
    await clock.settle();
    assert.equal(seenAfterThrow.length, countBefore);
  } finally {
    await engine.close();
    clock.restore();
  }
});

// ---------------------------------------------------------------------------
// I-connection-15: Promise settlement & single-dispatch under races
// ---------------------------------------------------------------------------

test("I-connection-15: every dispatch(), close(), and failed connect() promise settles exactly once across all races", async (t) => {
  type DispatchRace = "offline" | "closed" | "pendingClose" | "succeed" | "rpcFail" | "domainFail" | "dropInFlight" | "closeInFlight";

  for (const race of [
    "offline",
    "closed",
    "pendingClose",
    "succeed",
    "rpcFail",
    "domainFail",
    "dropInFlight",
    "closeInFlight",
  ] as const satisfies readonly DispatchRace[]) {
    const clock = createVirtualClock(t);
    const sockets: ControlledSocket[] = [];
    const dispatchedIds: string[] = [];
    let pendingCmdReq: { sock: ControlledSocket; id: string | number } | undefined;

    const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
      const sock = new ControlledSocket(url, sockets.length, {
        onRequest(s, req) {
          if (req.tag === WS_METHODS.subscribeServerConfig) {
            s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            s.sendChunk(req.id, [
              encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]) }),
              encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
            ]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
            dispatchedIds.push(req.payload.commandId as string);
            pendingCmdReq = { sock: s, id: req.id };
          }
        },
      });
      sockets.push(sock);
      return sock;
    });

    const { host, isHostClosed } = makeSimpleHost();
    const engine = await connect(host, {
      webSocketLayer: wsLayer,
      startupTimeoutMs: 15_000,
      retryBaseDelayMs: 50,
      retryMaxDelayMs: 200,
      pingIntervalMs: 120_000,
    });

    try {
      await clock.settle();
      const cmd = Schema.decodeSync(OrchestrationV2Command)({
        commandId: `cmd-race-${race}`,
        type: "thread.archive",
        threadId: THREAD_A,
      });

      let settlements = 0;
      const track = (p: Promise<void>) =>
        p.then(
          () => {
            settlements += 1;
            return "ok" as const;
          },
          (e) => {
            settlements += 1;
            return e as Error;
          },
        );

      if (race === "offline") {
        sockets[0]!.close(1006, "drop");
        await clock.settle();
        const res = await track(engine.dispatch(cmd));
        assert.ok(res instanceof Error);
        assert.match(res.message, /Not connected/);
        assert.equal(dispatchedIds.length, 0);
      } else if (race === "closed") {
        const c1 = engine.close();
        const c2 = engine.close();
        assert.equal(c1, c2, "concurrent close() must return the same promise");
        await c1;
        const res = await track(engine.dispatch(cmd));
        assert.ok(res instanceof Error);
        assert.match(res.message, /closed/);
        assert.equal(dispatchedIds.length, 0);
      } else if (race === "pendingClose") {
        const closing = engine.close();
        const res = await track(engine.dispatch(cmd));
        await closing;
        assert.ok(res instanceof Error);
        assert.match(res.message, /closed/);
        assert.equal(dispatchedIds.length, 0);
      } else if (race === "succeed") {
        const p = track(engine.dispatch(cmd));
        await clock.settle();
        assert.equal(dispatchedIds.length, 1);
        pendingCmdReq!.sock.sendExitSuccess(pendingCmdReq!.id, { sequence: 2 });
        await clock.settle();
        assert.equal(await p, "ok");
      } else if (race === "rpcFail") {
        const p = track(engine.dispatch(cmd));
        await clock.settle();
        pendingCmdReq!.sock.sendExitFailure(pendingCmdReq!.id, [{ _tag: "Die", defect: "rpc-boom" }]);
        await clock.settle();
        const res = await p;
        assert.ok(res instanceof Error);
      } else if (race === "domainFail") {
        const p = track(engine.dispatch(cmd));
        await clock.settle();
        pendingCmdReq!.sock.sendExitFailure(pendingCmdReq!.id, [
          { _tag: "Fail", error: { _tag: "OrchestrationV2DispatchCommandError", message: "bad command" } },
        ]);
        await clock.settle();
        const res = await p;
        assert.ok(res instanceof Error);
      } else if (race === "dropInFlight") {
        const p = track(engine.dispatch(cmd));
        await clock.settle();
        pendingCmdReq!.sock.close(1006, "drop-mid-write");
        await clock.settle();
        const res = await p;
        assert.ok(res instanceof Error);
        assert.match(res.message, /Connection lost|Transport error/);
        assert.equal(dispatchedIds.length, 1);
      } else if (race === "closeInFlight") {
        const p = track(engine.dispatch(cmd));
        await clock.settle();
        await engine.close();
        await clock.settle();
        const res = await p;
        assert.ok(res instanceof Error);
        assert.equal(dispatchedIds.length, 1);
      }
      assert.equal(settlements, 1, `dispatch(${race}) must settle exactly once`);
    } finally {
      await engine.close();
      await clock.settle();
      assert.equal(isHostClosed(), false, "engine.close() must never close host");
      assert.equal(clock.activeTimers.size, 0);
      clock.restore();
    }
  }

  // Startup failure modes: prepare reject, initialConfig timeout, shell timeout, pre-ready socket close
  for (const mode of ["prepareReject", "configTimeout", "shellTimeout", "earlyClose"] as const) {
    const clock = createVirtualClock(t);
    const sockets: ControlledSocket[] = [];
    const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
      const sock = new ControlledSocket(url, sockets.length, {
        onRequest(s, req) {
          if (req.tag === WS_METHODS.subscribeServerConfig) {
            if (mode === "configTimeout") return;
            if (mode === "earlyClose") {
              s.close(1006, "early-drop");
              return;
            }
            s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
          } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
            if (mode === "shellTimeout") return;
            s.sendChunk(req.id, [
              encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, []) }),
              encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
            ]);
          }
        },
      });
      sockets.push(sock);
      return sock;
    });
    const host: Host = {
      owned: true,
      async prepare() {
        if (mode === "prepareReject") throw new Error("prepare failed");
        return {
          descriptor: DESCRIPTOR,
          httpBaseUrl: "http://127.0.0.1:4567",
          socketUrl: "ws://127.0.0.1:4567/ws?wsTicket=startup-secret",
        };
      },
      async close() {},
    };
    try {
      const p = connect(host, {
        webSocketLayer: wsLayer,
        startupTimeoutMs: 200,
        retryBaseDelayMs: 50,
        retryMaxDelayMs: 200,
        pingIntervalMs: 120_000,
      });
      let rejected = false;
      const checked = p.catch((err) => {
        rejected = true;
        assert.ok(err instanceof Error);
      });
      await clock.settle();
      if (mode === "configTimeout" || mode === "shellTimeout") {
        clock.tick(200);
        await clock.settle();
      }
      await checked;
      assert.equal(rejected, true, `connect(${mode}) must reject`);
      assert.equal(clock.activeTimers.size, 0, `connect(${mode}) failure must leave zero timers`);
      assert.equal(sockets.every((s) => s.readyState === ControlledSocket.CLOSED), true);
    } finally {
      clock.restore();
    }
  }
});

// ---------------------------------------------------------------------------
// I-connection-16: Thread gap resync degrades acceptTextDeltas & resets retries
// ---------------------------------------------------------------------------

test("I-connection-16: thread stream drops acceptTextDeltas after 2 gap resyncs and resets retry backoff on snapshot", async (t) => {
  const clock = createVirtualClock(t);
  const sockets: ControlledSocket[] = [];
  const subPayloads: Array<Record<string, unknown>> = [];
  const threadReqIds: Array<string | number> = [];

  const wsLayer = Layer.succeed(Socket.WebSocketConstructor, (url: string): Socket.WebSocketLike => {
    const sock = new ControlledSocket(url, sockets.length, {
      onRequest(s, req) {
        if (req.tag === WS_METHODS.subscribeServerConfig) {
          s.sendChunk(req.id, [encodeConfigEvent({ version: 1, type: "snapshot", config: BASE_SERVER_CONFIG })]);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
          s.sendChunk(req.id, [
            encodeShellItem({ kind: "snapshot", snapshot: makeShellSnapshot(1, [makeThreadShell(THREAD_A, "A")]) }),
            encodeShellItem({ kind: "synchronized", throughSequence: 1 }),
          ]);
        } else if (req.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
          subPayloads.push(req.payload);
          threadReqIds.push(req.id);
          s.sendChunk(req.id, [
            encodeThreadItem({
              kind: "snapshot",
              snapshotSequence: 10,
              projection: makeThreadProjection(THREAD_A, "T", "hi"),
            }),
            encodeThreadItem({ kind: "synchronized" }),
          ]);
        }
      },
    });
    sockets.push(sock);
    return sock;
  });

  const { host } = makeSimpleHost();
  const engine = await connect(host, {
    webSocketLayer: wsLayer,
    startupTimeoutMs: 15_000,
    retryBaseDelayMs: 25,
    retryMaxDelayMs: 500,
    pingIntervalMs: 120_000,
  });

  try {
    engine.select(THREAD_A);
    await clock.settle();
    assert.equal(subPayloads.length, 1);
    assert.equal(subPayloads[0]!.acceptTextDeltas, true);

    // Gap 1 -> resync #1 still asks for acceptTextDeltas: true
    sockets[0]!.sendChunk(threadReqIds.at(-1)!, [
      encodeThreadItem({
        kind: "text-delta",
        sequence: 11,
        target: "message",
        id: MSG_A,
        mirrorItemId: ITEM_A,
        offset: 99,
        chunk: "x",
        occurredAt: NOW,
      }),
    ]);
    await clock.settle();
    assert.equal(subPayloads.length, 2);
    assert.equal(subPayloads[1]!.acceptTextDeltas, true);

    // Gap 2 -> resync #2 stops requesting acceptTextDeltas
    sockets[0]!.sendChunk(threadReqIds.at(-1)!, [
      encodeThreadItem({
        kind: "text-delta",
        sequence: 12,
        target: "message",
        id: MSG_A,
        mirrorItemId: ITEM_A,
        offset: 99,
        chunk: "y",
        occurredAt: NOW,
      }),
    ]);
    await clock.settle();
    assert.equal(subPayloads.length, 3);
    assert.equal("acceptTextDeltas" in subPayloads[2]!, false);

    // Snapshot resets thread retries to 0: fail -> 25ms -> snapshot -> fail -> 25ms again (not 50ms)
    const beforeFail1 = clock.scheduledDelays.length;
    const reqBeforeFail1 = threadReqIds.at(-1)!;
    sockets[0]!.sendExitFailure(reqBeforeFail1, [{ _tag: "Die", defect: "boom" }]);
    await clock.settle();
    assert.deepEqual(clock.scheduledDelays.slice(beforeFail1).filter((d) => d <= 500), [25]);
    clock.tick(25);
    await clock.settle(() => threadReqIds.at(-1) !== reqBeforeFail1);

    const beforeFail2 = clock.scheduledDelays.length;
    sockets[0]!.sendExitFailure(threadReqIds.at(-1)!, [{ _tag: "Die", defect: "boom-2" }]);
    await clock.settle();
    assert.deepEqual(clock.scheduledDelays.slice(beforeFail2).filter((d) => d <= 500), [25]);
  } finally {
    await engine.close();
    clock.restore();
  }
});

// ---------------------------------------------------------------------------
// I-connection-17..18: Config reducer invariants
// ---------------------------------------------------------------------------

test("I-connection-17 (PROVED): applyConfigStreamEvent(undefined, event) returns defined iff snapshot or compactSnapshot across all 12 variants", () => {
  const providerDelta = {
    instanceId: CODEX,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready" as const,
    auth: { status: "authenticated" as const },
    checkedAt: "2026-12-12T00:00:00.000Z",
  };

  const allEvents: readonly ServerConfigStreamEventType[] = [
    { version: 1, type: "snapshot", config: BASE_SERVER_CONFIG },
    { version: 1, type: "compactSnapshot", config: { ...BASE_SERVER_CONFIG, keybindingsOverridesOnly: true } },
    { version: 1, type: "keybindingsUpdated", payload: { keybindings: [], issues: [] } },
    { version: 1, type: "providerStatuses", payload: { providers: [PROVIDER_READY] } },
    { version: 1, type: "providerStatusDeltas", payload: { providers: [providerDelta] } },
    { version: 1, type: "settingsUpdated", payload: { settings: DEFAULT_SERVER_SETTINGS } },
    { version: 1, type: "settingsPatched", payload: { set: { defaultThreadEnvMode: "worktree" } } },
    { version: 1, type: "environmentThemesUpdated", payload: { themes: [THEME_DARK] } },
    { version: 1, type: "usageLimitSourcesUpdated", payload: { sources: [USAGE_SOURCE_1] } },
    { version: 1, type: "hostPressureUpdated", payload: PRESSURE_ELEVATED },
    { version: 1, type: "discoveryUpdated", payload: { availableEditors: [] } },
    { version: 1, type: "checkStampsUpdated", payload: {} },
  ];
  // Assert complete coverage of all 12 ServerConfigStreamEvent variants
  assert.equal(new Set(allEvents.map((e) => e.type)).size, 12);

  for (const event of allEvents) {
    const frozenEvent = deepFreeze(structuredClone(event));
    const result = applyConfigStreamEvent(undefined, frozenEvent);
    if (event.type === "snapshot" || event.type === "compactSnapshot") {
      assert.notEqual(result, undefined, `${event.type} must materialize ServerConfig from undefined`);
    } else {
      assert.equal(result, undefined, `${event.type} must return undefined before snapshot`);
    }
  }
});

test("I-connection-18 (BOUNDED): config reducer purity, no-op identity, carried fields, and idempotency over words(configAlphabet, 3)", () => {
  const checkedAt2 = "2026-12-12T01:00:00.000Z";
  const configCapPressure: ServerConfig = {
    ...BASE_SERVER_CONFIG,
    environment: {
      ...BASE_SERVER_CONFIG.environment,
      capabilities: { ...BASE_SERVER_CONFIG.environment.capabilities, hostPressure: true },
    },
  };
  const rawConfigAlphabet: readonly ServerConfigStreamEventType[] = [
    { version: 1, type: "snapshot", config: BASE_SERVER_CONFIG },
    { version: 1, type: "snapshot", config: configCapPressure },
    { version: 1, type: "keybindingsUpdated", payload: { keybindings: [], issues: [], overridesOnly: true } },
    { version: 1, type: "providerStatuses", payload: { providers: [PROVIDER_READY, PROVIDER_CLAUDE] } },
    {
      version: 1,
      type: "providerStatusDeltas",
      payload: {
        providers: [
          {
            instanceId: CODEX,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: "1.0.1",
            status: "warning",
            auth: { status: "authenticated" },
            checkedAt: checkedAt2,
          },
        ],
      },
    },
    { version: 1, type: "settingsPatched", payload: { set: { defaultThreadEnvMode: "worktree" } } },
    { version: 1, type: "environmentThemesUpdated", payload: { themes: [THEME_DARK] } },
    { version: 1, type: "usageLimitSourcesUpdated", payload: { sources: [USAGE_SOURCE_1] } },
    { version: 1, type: "usageLimitSourcesUpdated", payload: { sources: [] } },
    { version: 1, type: "hostPressureUpdated", payload: PRESSURE_ELEVATED },
    { version: 1, type: "hostPressureUpdated", payload: CALM_HOST_PRESSURE },
    {
      version: 1,
      type: "discoveryUpdated",
      payload: { availableEditors: [], shellRevealInFileManager: true },
    },
    {
      version: 1,
      type: "checkStampsUpdated",
      payload: {
        providers: [{ instanceId: CODEX, checkedAt: checkedAt2 }],
        usageLimitSources: [{ id: USAGE_SOURCE_1.id, checkedAt: checkedAt2 }],
      },
    },
  ];
  const configAlphabet = rawConfigAlphabet.map((e) => deepFreeze(e));

  for (const seq of words(configAlphabet, 3)) {
    let cfg: ServerConfig | undefined;
    for (const ev of seq) {
      const beforeClone = structuredClone(cfg);
      const next = applyConfigStreamEvent(cfg, ev);
      assert.deepEqual(cfg, beforeClone, "applyConfigStreamEvent mutated current config");
      if (next !== undefined) {
        deepFreeze(next);
        const dup = applyConfigStreamEvent(next, ev);
        assert.deepEqual(dup, next, `config event ${ev.type} is not idempotent`);
      }
      // Carried fields on snapshot
      if (ev.type === "snapshot" && cfg !== undefined && next !== undefined) {
        assert.deepEqual(next.environmentThemes, cfg.environmentThemes);
        assert.deepEqual(next.usageLimitSources, cfg.usageLimitSources);
        if (ev.config.environment.capabilities.hostPressure === true) {
          assert.deepEqual(next.hostPressure, cfg.hostPressure);
        } else {
          assert.equal(next.hostPressure, undefined);
        }
      }
      // No-op reference identity checks
      if (cfg !== undefined) {
        if (ev.type === "hostPressureUpdated" && ev.payload === CALM_HOST_PRESSURE && cfg.hostPressure === undefined) {
          assert.equal(next, cfg, "calm hostPressureUpdated when absent must preserve reference");
        }
        const noopDiscovery = applyConfigStreamEvent(cfg, deepFreeze({ version: 1, type: "discoveryUpdated", payload: {} }));
        assert.equal(noopDiscovery, cfg, "empty discoveryUpdated must preserve reference");
        const noopStamps = applyConfigStreamEvent(cfg, deepFreeze({ version: 1, type: "checkStampsUpdated", payload: {} }));
        assert.equal(noopStamps, cfg, "empty checkStampsUpdated must preserve reference");
      }
      cfg = next;
    }
  }
});

// ---------------------------------------------------------------------------
// I-connection-19..20: Shell reducer invariants (explore + words)
// ---------------------------------------------------------------------------

test("I-connection-19 & I-connection-20 (BOUNDED): shell reducer purity, sequence monotonicity, stale ref identity, disjoint sets, repo identity, idempotency", () => {
  const repoId1 = {
    canonicalKey: "repo-1",
    locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: "https://github.com/o/r.git" },
  };
  const threadA1 = makeThreadShell(THREAD_A, "A1");
  const threadA2 = makeThreadShell(THREAD_A, "A2");
  const threadB1 = makeThreadShell(THREAD_B, "B1");
  const projRoot1WithRepo = makeProjectShell(PROJECT_A, "C:\\ws\\a", repoId1);
  const projRoot1NoRepo = makeProjectShell(PROJECT_A, "C:\\ws\\a");
  const projRoot2NoRepo = makeProjectShell(PROJECT_A, "C:\\ws\\b");

  const rawShellItems: readonly OrchestrationV2ShellStreamItem[] = [
    { kind: "snapshot", snapshot: makeShellSnapshot(10, [threadA1], [projRoot1WithRepo]) },
    {
      kind: "snapshot",
      snapshot: makeShellSnapshot(10, [], [makeProjectShell(PROJECT_A, "C:\\ws\\a", repoId1)]),
      resolvedRepositoryIdentityRoots: ["C:\\ws\\a"],
    },
    { kind: "snapshot-required" },
    { kind: "cursor", sequence: 10 },
    { kind: "cursor", sequence: 11 },
    { kind: "project.updated", sequence: 11, project: projRoot1NoRepo },
    { kind: "project.updated", sequence: 12, project: projRoot2NoRepo },
    { kind: "project.removed", sequence: 12, projectId: PROJECT_A },
    { kind: "thread.updated", sequence: 11, location: "active", thread: threadB1 },
    { kind: "thread.updated", sequence: 12, location: "archive", thread: threadA2 },
    { kind: "thread.patched", sequence: 11, location: "active", threadId: THREAD_A, patch: { title: "PatchedA" } },
    { kind: "thread.patched", sequence: 12, location: "active", threadId: THREAD_B, patch: {} },
    { kind: "thread.patched", sequence: 12, location: "archive", threadId: THREAD_A, patch: { title: "Arch" } },
    { kind: "thread.removed", sequence: 12, location: "active", threadId: THREAD_A },
  ];
  const shellItems = rawShellItems.map((item) => deepFreeze(item));

  const shellKey = (s: ShellReducerState): string =>
    JSON.stringify({
      seq: s.snapshot?.snapshotSequence ?? null,
      sync: s.synchronized,
      need: s.needsSnapshot,
      projects: s.snapshot?.projects.map((p) => [p.id, p.workspaceRoot, p.repositoryIdentity?.canonicalKey ?? null]) ?? [],
      threads: s.snapshot?.threads.map((t) => [t.id, t.title]) ?? [],
      archived: s.snapshot?.archivedThreads.map((t) => t.id) ?? [],
    });

  const res = explore<ShellReducerState, OrchestrationV2ShellStreamItem>({
    initial: [deepFreeze(INITIAL_SHELL_STATE)],
    actions: () => shellItems,
    step: (state, item) => deepFreeze(applyShellStreamItem(state, item)),
    key: shellKey,
    check(next, via) {
      if (!via) return;
      const { from, action: item } = via;
      const prevSeq = from.snapshot?.snapshotSequence;
      const nextSeq = next.snapshot?.snapshotSequence;

      // I-connection-19: sequence monotonicity for non-snapshot items & stale/pre-snapshot ref identity
      if (item.kind !== "snapshot") {
        if (prevSeq !== undefined && nextSeq !== undefined) {
          assert.ok(nextSeq >= prevSeq, `I-connection-19: shell sequence regressed ${prevSeq} -> ${nextSeq}`);
        }
        if ("sequence" in item && (from.snapshot === undefined || item.sequence <= from.snapshot.snapshotSequence)) {
          assert.equal(next, from, "I-connection-19: stale or pre-snapshot shell delta must return exact same state ref");
        }
      } else if (item.resolvedRepositoryIdentityRoots !== undefined) {
        if (from.snapshot === undefined) {
          assert.equal(next, from, "I-connection-19: enrichment before snapshot must return exact same state ref");
        } else {
          assert.equal(next.snapshot?.snapshotSequence, from.snapshot.snapshotSequence);
          assert.equal(next.needsSnapshot, from.needsSnapshot);
        }
      }

      // I-connection-20: entity uniqueness & disjointness
      if (next.snapshot !== undefined) {
        const activeIds = next.snapshot.threads.map((x) => x.id);
        const archivedIds = next.snapshot.archivedThreads.map((x) => x.id);
        assert.equal(new Set(activeIds).size, activeIds.length, "I-connection-20: duplicate active thread IDs");
        assert.equal(new Set(archivedIds).size, archivedIds.length, "I-connection-20: duplicate archived thread IDs");
        for (const id of activeIds) {
          assert.equal(archivedIds.includes(id), false, `I-connection-20: thread ${id} in both active and archived`);
        }
      }

      // I-connection-20: repositoryIdentity retention vs workspaceRoot change
      if (
        item.kind === "project.updated" &&
        from.snapshot !== undefined &&
        item.sequence > from.snapshot.snapshotSequence
      ) {
        const prevProj = from.snapshot.projects.find((p) => p.id === item.project.id);
        const nextProj = next.snapshot?.projects.find((p) => p.id === item.project.id);
        if (prevProj?.repositoryIdentity != null && item.project.repositoryIdentity == null) {
          if (prevProj.workspaceRoot === item.project.workspaceRoot) {
            assert.deepEqual(nextProj?.repositoryIdentity, prevProj.repositoryIdentity);
          } else {
            assert.equal(nextProj?.repositoryIdentity, undefined);
          }
        }
      }

      // I-connection-20: unknown active thread.patched leaves snapshot/seq untouched & flags needsSnapshot; empty patch retains thread ref
      if (
        item.kind === "thread.patched" &&
        item.location === "active" &&
        from.snapshot !== undefined &&
        item.sequence > from.snapshot.snapshotSequence
      ) {
        const existing = from.snapshot.threads.find((th) => th.id === item.threadId);
        if (existing === undefined) {
          assert.equal(next.needsSnapshot, true);
          assert.equal(next.snapshot, from.snapshot);
        } else if (Object.keys(item.patch).length === 0) {
          const updated = next.snapshot?.threads.find((th) => th.id === item.threadId);
          assert.equal(updated, existing, "I-connection-20: empty patch must retain thread object ref");
        }
      }

      // I-connection-20: idempotency for sequenced and snapshot-required items
      if ("sequence" in item || item.kind === "snapshot-required") {
        const dup = applyShellStreamItem(next, item);
        assert.deepEqual(dup, next, "I-connection-20: shell item must be idempotent");
        if (
          !(
            item.kind === "thread.patched" &&
            item.location === "active" &&
            next.snapshot?.threads.some((th) => th.id === item.threadId) === false
          )
        ) {
          assert.equal(dup, next, "I-connection-20: re-applying shell item must return same ref");
        }
      }
    },
  });
  assert.equal(res.closed, true, "shell finite exploration must cover all reachable states");

  // Also check all length-4 words over a 6-item core shell alphabet
  const CORE_SHELL_WORDS = shellItems.filter(
    (x) =>
      (x.kind === "snapshot" && x.resolvedRepositoryIdentityRoots === undefined) ||
      x.kind === "project.updated" ||
      x.kind === "thread.updated" ||
      x.kind === "thread.patched" ||
      x.kind === "thread.removed",
  ).slice(0, 6);
  for (const seq of words(CORE_SHELL_WORDS, 4)) {
    let s = deepFreeze(INITIAL_SHELL_STATE);
    for (const item of seq) {
      const prevSeq = s.snapshot?.snapshotSequence;
      s = deepFreeze(applyShellStreamItem(s, item));
      if (item.kind !== "snapshot" && prevSeq !== undefined && s.snapshot !== undefined) {
        assert.ok(s.snapshot.snapshotSequence >= prevSeq);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// I-connection-21: Thread reducer invariants (explore + words)
// ---------------------------------------------------------------------------

test("I-connection-21 (BOUNDED): thread reducer purity (including failed mirrorItemId), sequence monotonicity, needsResync characterization, and idempotency", () => {
  const snapSeq1Empty = makeThreadProjection(THREAD_A, "T", "");
  const snapSeq1Hi = makeThreadProjection(THREAD_A, "T", "hi", { streaming: true, reasoningText: "think" });
  const snapSeq2Done = makeThreadProjection(THREAD_A, "T", "hi", { streaming: false });
  const snapOtherThread = makeThreadProjection(THREAD_B, "B", "b");

  const rawThreadItems: readonly OrchestrationV2ThreadStreamItem[] = [
    { kind: "snapshot", snapshotSequence: 1, projection: snapSeq1Hi },
    { kind: "snapshot", snapshotSequence: 1, projection: snapSeq1Empty },
    { kind: "snapshot", snapshotSequence: 2, projection: snapSeq2Done },
    { kind: "synchronized" },
    { kind: "unknown-event", sequence: 2, eventType: "future.event" },
    {
      kind: "text-delta",
      sequence: 2,
      target: "message",
      id: MSG_A,
      mirrorItemId: ITEM_A,
      offset: 2,
      chunk: "!",
      occurredAt: NOW,
    },
    // Offset mismatch on message
    {
      kind: "text-delta",
      sequence: 3,
      target: "message",
      id: MSG_A,
      mirrorItemId: ITEM_A,
      offset: 99,
      chunk: "?",
      occurredAt: NOW,
    },
    // Valid message offset, broken mirrorItemId (tests purity of partial update rollback)
    {
      kind: "text-delta",
      sequence: 3,
      target: "message",
      id: MSG_A,
      mirrorItemId: TurnItemId.make("missing-mirror"),
      offset: 2,
      chunk: "Z",
      occurredAt: NOW,
    },
    // Valid reasoning turn-item delta
    {
      kind: "text-delta",
      sequence: 3,
      target: "turn-item",
      id: REASON_ITEM_A,
      offset: 5,
      chunk: ".",
      occurredAt: NOW,
      done: true,
    },
    // Event for a DIFFERENT thread (must not mutate projection, yet advances sequence)
    {
      kind: "event",
      sequence: 3,
      event: {
        type: "thread.metadata-updated",
        id: EventId.make("ev-other"),
        threadId: THREAD_B,
        occurredAt: NOW,
        payload: snapOtherThread.thread,
      },
    },
  ];
  const threadItems = rawThreadItems.map((item) => deepFreeze(item));

  const threadKey = (s: ThreadStreamState): string =>
    JSON.stringify({
      seq: s.sequence,
      hasProj: s.projection !== null,
      msg: s.projection?.messages[0]?.text ?? null,
      msgStreaming: s.projection?.messages[0]?.streaming ?? null,
      reason: s.projection?.turnItems.find((i) => i.id === REASON_ITEM_A)?.type === "reasoning"
        ? (s.projection?.turnItems.find((i) => i.id === REASON_ITEM_A) as { text: string; streaming: boolean }).text
        : null,
      title: s.projection?.thread.title ?? null,
    });

  const res = explore<ThreadStreamState, OrchestrationV2ThreadStreamItem>({
    initial: [deepFreeze(initialThreadStreamState)],
    actions: () => threadItems,
    step: (state, item) => deepFreeze(reduceThreadStreamItem(state, item).state),
    key: threadKey,
    check(next, via) {
      if (!via) return;
      const { from, action: item } = via;
      const result = reduceThreadStreamItem(from, item);
      assert.deepEqual(result.state, next);

      // Monotonic sequence for non-snapshot items
      if (item.kind !== "snapshot") {
        assert.ok(result.state.sequence >= from.sequence, "I-connection-21: thread sequence must never go backwards");
      }

      // Stale / synchronized identity
      if (item.kind === "synchronized" || ("sequence" in item && item.sequence <= from.sequence)) {
        assert.equal(result.state, from, "I-connection-21: stale/synchronized must return exact same state ref");
        assert.equal(result.needsResync, false);
      }

      // Exact needsResync characterization
      const expectedResync = item.kind === "text-delta" && item.sequence > from.sequence && result.state === from;
      assert.equal(result.needsResync, expectedResync, "I-connection-21: needsResync mismatch");
      if (result.needsResync) {
        assert.equal(result.state, from, "I-connection-21: needsResync must keep state ref unchanged");
      }

      // Different-thread event never alters projection
      if (item.kind === "event" && item.event.threadId !== from.projection?.thread.id) {
        assert.equal(result.state.projection, from.projection, "I-connection-21: foreign thread event altered projection");
      }

      // Idempotency
      const replay = reduceThreadStreamItem(result.state, item);
      assert.equal(replay.needsResync, result.needsResync);
      assert.deepEqual(replay.state, result.state);
      if (item.kind !== "snapshot" && !result.needsResync) {
        assert.equal(replay.state, result.state);
      }
    },
  });
  assert.equal(res.closed, true, "thread finite exploration must cover all reachable states");

  // Also check all length-4 words over a 6-item core thread alphabet
  const CORE_THREAD_WORDS = threadItems.slice(0, 6);
  for (const seq of words(CORE_THREAD_WORDS, 4)) {
    let s = deepFreeze(initialThreadStreamState);
    for (const item of seq) {
      const r = reduceThreadStreamItem(s, item);
      if (item.kind !== "snapshot") assert.ok(r.state.sequence >= s.sequence);
      s = deepFreeze(r.state);
    }
  }
});

// ---------------------------------------------------------------------------
// I-connection-22: Snapshot-then-delta equivalence to later snapshot
// ---------------------------------------------------------------------------

test("I-connection-22 (BOUNDED): snapshot-then-deltas equals later authoritative snapshot for thread and shell reducers", () => {
  // 1. Thread stream: message + mirrorItemId, reasoning turn-item, and plan deltas over all words up to length 4
  type ThreadDeltaOp =
    | { readonly kind: "msg"; readonly chunk: string }
    | { readonly kind: "reason"; readonly chunk: string }
    | { readonly kind: "plan"; readonly chunk: string };

  const threadOps: readonly ThreadDeltaOp[] = [
    { kind: "msg", chunk: "A" },
    { kind: "reason", chunk: "R" },
    { kind: "plan", chunk: "P" },
  ];

  for (const opSeq of words(threadOps, 4)) {
    const initialProj = makeThreadProjection(THREAD_A, "T", "0", {
      streaming: true,
      reasoningText: "0",
      planMarkdown: "0",
      planCompleted: false,
    });
    let state = reduceThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      snapshotSequence: 10,
      projection: initialProj,
    }).state;

    let msgText = "0";
    let reasonText = "0";
    let planText = "0";
    let seq = 10;

    for (let i = 0; i < opSeq.length; i += 1) {
      const op = opSeq[i]!;
      seq += 1;
      const isLast = i === opSeq.length - 1;
      if (op.kind === "msg") {
        const r = reduceThreadStreamItem(state, {
          kind: "text-delta",
          sequence: seq,
          target: "message",
          id: MSG_A,
          mirrorItemId: ITEM_A,
          offset: msgText.length,
          chunk: op.chunk,
          occurredAt: NOW,
          ...(isLast ? { done: true as const } : {}),
        });
        assert.equal(r.needsResync, false);
        msgText += op.chunk;
        state = r.state;
      } else if (op.kind === "reason") {
        const r = reduceThreadStreamItem(state, {
          kind: "text-delta",
          sequence: seq,
          target: "turn-item",
          id: REASON_ITEM_A,
          offset: reasonText.length,
          chunk: op.chunk,
          occurredAt: NOW,
          ...(isLast ? { done: true as const } : {}),
        });
        assert.equal(r.needsResync, false);
        reasonText += op.chunk;
        state = r.state;
      } else {
        const r = reduceThreadStreamItem(state, {
          kind: "text-delta",
          sequence: seq,
          target: "plan",
          id: PLAN_A,
          mirrorItemId: PLAN_ITEM_A,
          offset: planText.length,
          chunk: op.chunk,
          occurredAt: NOW,
        });
        assert.equal(r.needsResync, false);
        planText += op.chunk;
        state = r.state;
      }
    }

    const lastOp = opSeq.at(-1);
    const directSnapshot = reduceThreadStreamItem(initialThreadStreamState, {
      kind: "snapshot",
      snapshotSequence: seq,
      projection: makeThreadProjection(THREAD_A, "T", msgText, {
        streaming: lastOp?.kind !== "msg" && lastOp?.kind !== "reason",
        reasoningText: reasonText,
        planMarkdown: planText,
        planCompleted: false,
      }),
    }).state;

    assert.equal(state.sequence, directSnapshot.sequence);
    assert.equal(state.projection?.messages[0]?.text, directSnapshot.projection?.messages[0]?.text);
    const actualPlan = state.projection?.plans[0];
    const expectedPlan = directSnapshot.projection?.plans[0];
    assert.equal(
      actualPlan?.kind === "proposed_plan" ? actualPlan.markdown : undefined,
      expectedPlan?.kind === "proposed_plan" ? expectedPlan.markdown : undefined,
    );
    assert.equal(
      (state.projection?.turnItems.find((x) => x.id === REASON_ITEM_A) as { text: string }).text,
      (directSnapshot.projection?.turnItems.find((x) => x.id === REASON_ITEM_A) as { text: string }).text,
    );
    if (lastOp?.kind === "msg") {
      assert.equal(state.projection?.messages[0]?.streaming, false);
      assert.equal(state.projection?.turnItems.find((x) => x.id === ITEM_A)?.status, "completed");
    } else if (lastOp?.kind === "reason") {
      assert.equal(state.projection?.turnItems.find((x) => x.id === REASON_ITEM_A)?.status, "completed");
    }
  }

  // 2. Shell stream: snapshot + sequence of project/thread deltas === direct authoritative snapshot
  type ShellDeltaOp = "upsertA" | "patchA" | "removeA" | "upsertProjB" | "removeProjB" | "cursor";
  const shellOps: readonly ShellDeltaOp[] = ["upsertA", "patchA", "removeA", "upsertProjB", "removeProjB", "cursor"];
  const projA = makeProjectShell(PROJECT_A, "C:\\ws\\a");
  const projB = makeProjectShell(PROJECT_B, "C:\\ws\\b");

  for (const opSeq of words(shellOps, 4)) {
    const startSnap = makeShellSnapshot(10, [makeThreadShell(THREAD_B, "B0")], [projA]);
    let state = applyShellStreamItem(INITIAL_SHELL_STATE, { kind: "snapshot", snapshot: startSnap });
    const projects = new Map<ProjectId, OrchestrationProjectShell>([[PROJECT_A, projA]]);
    const threads = new Map<ThreadId, OrchestrationV2ThreadShell>([[THREAD_B, makeThreadShell(THREAD_B, "B0")]]);
    let seq = 10;

    for (const op of opSeq) {
      seq += 1;
      if (op === "upsertA") {
        const th = makeThreadShell(THREAD_A, `A-${seq}`);
        threads.set(THREAD_A, th);
        state = applyShellStreamItem(state, { kind: "thread.updated", sequence: seq, location: "active", thread: th });
      } else if (op === "patchA") {
        if (threads.has(THREAD_A)) {
          const updated = { ...threads.get(THREAD_A)!, title: `Patched-${seq}` };
          threads.set(THREAD_A, updated);
          state = applyShellStreamItem(state, {
            kind: "thread.patched",
            sequence: seq,
            location: "active",
            threadId: THREAD_A,
            patch: { title: `Patched-${seq}` },
          });
        } else {
          seq -= 1; // do not inject missing-thread error here
        }
      } else if (op === "removeA") {
        threads.delete(THREAD_A);
        state = applyShellStreamItem(state, { kind: "thread.removed", sequence: seq, location: "active", threadId: THREAD_A });
      } else if (op === "upsertProjB") {
        projects.set(PROJECT_B, projB);
        state = applyShellStreamItem(state, { kind: "project.updated", sequence: seq, project: projB });
      } else if (op === "removeProjB") {
        projects.delete(PROJECT_B);
        state = applyShellStreamItem(state, { kind: "project.removed", sequence: seq, projectId: PROJECT_B });
      } else {
        state = applyShellStreamItem(state, { kind: "cursor", sequence: seq });
      }
    }

    const directSnap = makeShellSnapshot(seq, [...threads.values()], [...projects.values()]);
    assert.deepEqual(state.snapshot, directSnap);
  }
});
