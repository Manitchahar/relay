import * as DateTime from "effect/DateTime";
import type {
  ContextHandoffId,
  MessageId,
  ModelSelection,
  NodeId,
  OrchestrationProjectShell,
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RuntimeRequestId,
  RunId,
  ServerConfig,
  ServerProvider,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type { Engine, Snapshot } from "./api.ts";

// ---------------------------------------------------------------------------
// Offline demo engine (G). Deterministic, no network, no T3 server.
//
// Emits T3-shaped Snapshots (config providers, shell, thread projection) so
// D's describe() can consume them exactly like a live engine. Fixtures:
//   - three ready harnesses (Codex, Claude, Copilot) on one seed thread
//   - same-thread handoff when a dispatch carries another instance
//   - type "approval demo"  -> pending command approval, answer via
//     runtime-request.respond (allow completes the fixture turn)
//   - type "quota demo"     -> failed usage_limit run, thread recovery
//     fields set, that harness's weekly window pinned to 100%
// Every dispatch completes synchronously (no timers), so tests and the UI
// see a stable state after each command and teardown has nothing pending.
// ---------------------------------------------------------------------------

const PROJECT_ID = "project:relay-demo" as ProjectId;
/** The conversation the demo opens with. */
export const SEED_THREAD_ID = "thread:relay-demo" as ThreadId;
const CODEX = "codex" as ProviderInstanceId;
const CLAUDE = "claude" as ProviderInstanceId;
const COPILOT = "copilot" as ProviderInstanceId;
const SEL_A: ModelSelection = { instanceId: CODEX, model: "gpt-6.3-astra" };
const SEL_B: ModelSelection = { instanceId: CLAUDE, model: "claude-opus-5-5" };
const SEL_C: ModelSelection = { instanceId: COPILOT, model: "auto" };

const DEMO_CAPABILITIES: OrchestrationV2ProviderCapabilities = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: false,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: false,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: false,
    streamsReasoning: false,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: false,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: false,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: false,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: false,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: false,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: false,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: false,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "none",
    nativeTurnIds: "none",
    nativeItemIds: "none",
    nativeRequestIds: "none",
  },
  runtimePolicy: { enforcement: "client-boundary" },
};

type At = DateTime.Utc;
// Contract types are readonly; demo state mutates its own copies.
type Mut<T> = T extends unknown ? { -readonly [K in keyof T]: T[K] } : never;

interface PendingApproval {
  requestId: RuntimeRequestId;
  runId: RunId;
  commandItemId: TurnItemId;
  approvalItemId: TurnItemId;
}

interface ThreadState {
  thread: Mut<OrchestrationV2AppThread>;
  shell: Mut<OrchestrationV2ThreadShell>;
  runs: Array<Mut<OrchestrationV2Run>>;
  messages: Array<Mut<OrchestrationV2ConversationMessage>>;
  turnItems: Array<Mut<OrchestrationV2TurnItem>>;
  runtimeRequests: Array<Mut<OrchestrationV2RuntimeRequest>>;
  providerSessions: Array<Mut<OrchestrationV2ProviderSession>>;
  providerThreads: Array<Mut<OrchestrationV2ProviderThread>>;
  contextHandoffs: Array<Mut<OrchestrationV2ContextHandoff>>;
  pending: PendingApproval | undefined;
  /** Messages sent while a turn was active, oldest first. Their runs exist with status "queued". */
  queue: Array<{ run: Mut<OrchestrationV2Run>; text: string }>;
  archived: boolean;
}

export function createDemo(cwd: string): Engine {
  // Minute-floored wall-clock epoch keeps timestamps current and immediate snapshots deterministic.
  const baseMs = Math.floor(Date.now() / 60_000) * 60_000;
  const baseIso = new Date(baseMs).toISOString();
  const weeklyResetIso = new Date(baseMs + 7 * 24 * 3600_000).toISOString();
  let tick = 0;
  let seq = 0;
  let snapshotSeq = 0;
  let closed = false;
  let selectedId: string | null = SEED_THREAD_ID;
  const listeners = new Set<(state: Snapshot) => void>();

  const nowIso = (): string => new Date(baseMs + tick++ * 1000).toISOString();
  const now = (): At => DateTime.makeUnsafe(nowIso()) as At;
  const nid = (prefix: string): string => `${prefix}:relay-demo-${++seq}`;

  const projectTitle =
    cwd.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? cwd;

  const project: OrchestrationProjectShell = {
    id: PROJECT_ID,
    title: projectTitle,
    workspaceRoot: cwd,
    repositoryIdentity: null,
    defaultModelSelection: SEL_A,
    scripts: [],
    createdAt: baseIso,
    updatedAt: baseIso,
  };

  const providerA: ServerProvider = {
    instanceId: CODEX,
    driver: "codex" as ServerProvider["driver"],
    displayName: "Codex",
    continuation: { groupKey: "codex-main" },
    enabled: true,
    installed: true,
    version: "0.0.0-demo",
    status: "ready",
    auth: { status: "authenticated", label: "Demo account" },
    checkedAt: baseIso,
    models: [
      { slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", isCustom: false, isDefault: true, capabilities: null },
      { slug: "gpt-6.3-astra-mini", name: "GPT-6.3 Astra Mini", isCustom: false, capabilities: null },
    ],
    slashCommands: [{ name: "compact", description: "Compact context (demo fixture)" }],
    skills: [],
    usageLimits: {
      checkedAt: baseIso,
      windows: [
        { id: "session", kind: "session", label: "Session", usedPercent: 12 },
        { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 38, resetsAt: weeklyResetIso },
      ],
    },
  };
  const providerB: ServerProvider = {
    instanceId: CLAUDE,
    driver: "claude" as ServerProvider["driver"],
    displayName: "Claude",
    continuation: { groupKey: "claude-main" },
    enabled: true,
    installed: true,
    version: "0.0.0-demo",
    status: "ready",
    auth: { status: "authenticated", label: "Demo account" },
    checkedAt: baseIso,
    models: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, isDefault: true, capabilities: null },
    ],
    slashCommands: [{ name: "compact", description: "Compact context (demo fixture)" }],
    skills: [],
    usageLimits: {
      checkedAt: baseIso,
      windows: [
        { id: "session", kind: "session", label: "Session", usedPercent: 3 },
        { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 9, resetsAt: weeklyResetIso },
      ],
    },
  };
  const providerC: ServerProvider = {
    instanceId: COPILOT,
    driver: "acpRegistry" as ServerProvider["driver"],
    displayName: "Copilot",
    continuation: { groupKey: "copilot-main" },
    enabled: true,
    installed: true,
    version: "0.0.0-demo",
    status: "ready",
    auth: { status: "authenticated", label: "Demo account" },
    checkedAt: baseIso,
    models: [
      { slug: SEL_C.model, name: "Auto", isCustom: false, isDefault: true, capabilities: null },
    ],
    slashCommands: [{ name: "compact", description: "Compact context (demo fixture)" }],
    skills: [],
    usageLimits: {
      checkedAt: baseIso,
      windows: [
        { id: "session", kind: "session", label: "Session", usedPercent: 5 },
        { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 18, resetsAt: weeklyResetIso },
      ],
    },
  };
  let providers: ServerProvider[] = [providerA, providerB, providerC];

  // Compact config: the fields describe()/catalog() read. Remaining
  // ServerConfig fields are server-owned settings a demo never touches.
  const config = {
    environment: {
      environmentId: "environment:relay-demo",
      label: "Relay Demo",
      platform: "local",
      serverVersion: "0.0.0-demo",
      orchestrationProtocolVersion: 2,
      capabilities: { repositoryIdentity: false },
    },
    auth: { authenticated: false },
    cwd,
    hostname: "demo",
    keybindingsConfigPath: "",
    keybindings: {},
    issues: [],
    providers,
    availableEditors: [],
    observability: {},
    settings: {},
    environmentThemes: [],
  } as unknown as ServerConfig;

  const threads = new Map<string, ThreadState>();

  const providerThreadIdFor = (instanceId: string): ProviderThreadId =>
    `provider-thread:relay-demo-${instanceId}` as ProviderThreadId;
  const providerSessionIdFor = (instanceId: string): ProviderSessionId =>
    `provider-session:relay-demo-${instanceId}` as ProviderSessionId;
  const driverOf = (instanceId: string): ServerProvider["driver"] =>
    (providers.find((p) => p.instanceId === instanceId)?.driver ??
      instanceId) as ServerProvider["driver"];
  const labelOf = (instanceId: string): string =>
    providers.find((p) => p.instanceId === instanceId)?.displayName ?? instanceId;

  function ensureProviderThread(st: ThreadState, instanceId: string, at: At): ProviderThreadId {
    const id = providerThreadIdFor(instanceId);
    if (!st.providerThreads.some((t) => t.id === id)) {
      st.providerThreads.push({
        id,
        driver: driverOf(instanceId),
        providerInstanceId: instanceId as ProviderInstanceId,
        providerSessionId: providerSessionIdFor(instanceId),
        appThreadId: st.thread.id,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: st.runs.length + 1,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
      });
    }
    const sid = providerSessionIdFor(instanceId);
    if (!st.providerSessions.some((s) => s.id === sid)) {
      st.providerSessions.push({
        id: sid,
        driver: driverOf(instanceId),
        providerInstanceId: instanceId as ProviderInstanceId,
        status: "ready",
        cwd,
        model: null,
        capabilities: DEMO_CAPABILITIES,
        createdAt: at,
        updatedAt: at,
        lastError: null,
      });
    }
    return id;
  }

  function baseItem(
    st: ThreadState,
    runId: RunId | null,
    status: OrchestrationV2TurnItem["status"],
    at: At,
    completed: boolean,
  ): Omit<OrchestrationV2TurnItem, "type"> {
    return {
      id: nid("item") as TurnItemId,
      threadId: st.thread.id,
      runId,
      nodeId: null,
      providerThreadId: st.thread.activeProviderThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: st.turnItems.length,
      status,
      title: null,
      startedAt: at,
      completedAt: completed ? at : null,
      updatedAt: at,
    } as Omit<OrchestrationV2TurnItem, "type">;
  }

  function syncShell(st: ThreadState, at: At): void {
    const shell = st.shell;
    shell.title = st.thread.title;
    shell.providerInstanceId = st.thread.providerInstanceId;
    shell.modelSelection = st.thread.modelSelection;
    shell.runtimeMode = st.thread.runtimeMode;
    shell.interactionMode = st.thread.interactionMode;
    shell.branch = st.thread.branch;
    shell.worktreePath = st.thread.worktreePath;
    shell.activeProviderThreadId = st.thread.activeProviderThreadId;
    const last = st.runs[st.runs.length - 1];
    shell.latestRunId = last?.id ?? null;
    shell.activeRunId = st.pending?.runId ?? null;
    shell.status = st.pending ? "waiting" : last ? (last.status === "completed" ? "idle" : last.status) : "idle";
    shell.pendingRuntimeRequest = st.pending
      ? { id: st.pending.requestId, kind: "command", createdAt: at, blocking: true }
      : null;
    const lastMsg = st.messages[st.messages.length - 1];
    shell.latestVisibleMessage = lastMsg
      ? { id: lastMsg.id, role: lastMsg.role, text: lastMsg.text, updatedAt: lastMsg.updatedAt }
      : null;
    const lastUser = [...st.messages].reverse().find((m) => m.role === "user");
    shell.latestUserMessageAt = lastUser?.createdAt ?? null;
    shell.itemCount = st.turnItems.length;
    shell.visibleItemCount = st.turnItems.length;
    shell.updatedAt = at;
    st.thread.updatedAt = at;
  }

  function clearLimit(st: ThreadState): void {
    st.shell.lastError = null;
    st.shell.lastErrorClass = null;
    st.shell.lastErrorCode = null;
    st.shell.usageLimitResetAt = null;
    st.shell.limitRecovery = null;
  }

  function addAssistant(st: ThreadState, run: Mut<OrchestrationV2Run>, text: string, at: At): void {
    const messageId = nid("message") as MessageId;
    st.messages.push({
      id: messageId,
      threadId: st.thread.id,
      runId: run.id,
      nodeId: null,
      role: "assistant",
      text,
      attachments: [],
      streaming: false,
      createdBy: "agent",
      creationSource: "provider",
      createdAt: at,
      updatedAt: at,
    });
    st.turnItems.push({
      ...baseItem(st, run.id, "completed", at, true),
      type: "assistant_message",
      messageId,
      text,
      streaming: false,
    } as OrchestrationV2TurnItem);
  }

  function makeRun(
    st: ThreadState,
    selection: ModelSelection,
    userMessageId: MessageId,
    status: OrchestrationV2Run["status"],
    at: At,
    completed: boolean,
    contextHandoffId: ContextHandoffId | null,
  ): Mut<OrchestrationV2Run> {
    const run: Mut<OrchestrationV2Run> = {
      id: nid("run") as RunId,
      threadId: st.thread.id,
      ordinal: st.runs.length + 1,
      providerInstanceId: selection.instanceId,
      modelSelection: selection,
      providerThreadId: ensureProviderThread(st, selection.instanceId, at),
      userMessageId,
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: at,
      startedAt: at,
      completedAt: completed ? at : null,
      checkpointId: null,
      contextHandoffId,
    };
    st.runs.push(run);
    return run;
  }

  function finishRun(st: ThreadState, run: Mut<OrchestrationV2Run>, at: At): void {
    run.status = "completed";
    run.completedAt = at;
    const pt = st.providerThreads.find((t) => t.id === run.providerThreadId);
    if (pt) { pt.lastRunOrdinal = run.ordinal; pt.updatedAt = at; pt.status = "idle"; }
  }

  // --- seed thread ----------------------------------------------------------
  {
    const at = now();
    const thread: Mut<OrchestrationV2AppThread> = {
      id: SEED_THREAD_ID,
      projectId: PROJECT_ID,
      title: "Demo: handoff, approval, quota",
      providerInstanceId: CODEX,
      modelSelection: SEL_A,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadIdFor(CODEX),
      lineage: { rootThreadId: SEED_THREAD_ID, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    const shell: Mut<OrchestrationV2ThreadShell> = {
      ...thread,
      latestRunId: null,
      activeRunId: null,
      status: "idle",
      pendingRuntimeRequest: null,
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 0,
      visibleItemCount: 0,
    };
    const st: ThreadState = {
      thread, shell, runs: [], messages: [], turnItems: [], runtimeRequests: [],
      providerSessions: [], providerThreads: [], contextHandoffs: [], pending: undefined, queue: [], archived: false,
    };
    threads.set(SEED_THREAD_ID, st);
    ensureProviderThread(st, CODEX, at);

    const run = makeRun(st, SEL_A, nid("message") as MessageId, "completed", at, true, null);
    const userId = run.userMessageId;
    st.messages[0] = {
      id: userId, threadId: SEED_THREAD_ID, runId: run.id, nodeId: null, role: "user",
      text: "Summarize this repo so another harness can continue it.",
      attachments: [], streaming: false, createdBy: "user", creationSource: "web",
      createdAt: at, updatedAt: at,
    };
    // Rebuild seed items in transcript order with stable ids.
    st.turnItems = [];
    st.turnItems.push({
      ...baseItem(st, null, "completed", at, true), type: "system_notice",
      message: "[demo] Offline fixture, no T3 server. Tab to Claude or Copilot then send for a handoff; type \"approval demo\" or \"quota demo\".",
    } as OrchestrationV2TurnItem);
    st.turnItems.push({
      ...baseItem(st, run.id, "completed", at, true), type: "user_message",
      createdBy: "user", creationSource: "web", messageId: userId, inputIntent: "turn_start",
      text: "Summarize this repo so another harness can continue it.", attachments: [],
    } as OrchestrationV2TurnItem);
    st.turnItems.push({
      ...baseItem(st, run.id, "completed", at, true), type: "command_execution",
      input: "npm test", output: "fixture: all demo tests pass", exitCode: 0,
    } as OrchestrationV2TurnItem);
    st.turnItems.push({
      ...baseItem(st, run.id, "completed", at, true), type: "file_change",
      fileName: "src/demo.ts", additions: 42, deletions: 3,
    } as OrchestrationV2TurnItem);
    addAssistant(st, run, "Fixture reply (Codex): this is the demo project; one seed thread, three fixture harnesses, nothing leaves this machine.", at);
    syncShell(st, at);
  }

  function getThread(threadId: string): ThreadState {
    const st = threads.get(threadId);
    if (!st) throw new Error(`demo: unknown thread ${threadId}`);
    return st;
  }

  /** What the last started turn before `run` ran on; that turn holds the context to hand off. */
  function previousSelection(st: ThreadState, run: OrchestrationV2Run): ModelSelection | undefined {
    return st.runs.findLast((r) => r !== run && r.ordinal < run.ordinal && r.startedAt !== null)?.modelSelection;
  }

  function needsDemoHandoff(prev: ModelSelection | undefined, to: ModelSelection): prev is ModelSelection {
    if (!prev || prev.instanceId === to.instanceId) return false;
    const from = providers.find((p) => p.instanceId === prev.instanceId);
    const into = providers.find((p) => p.instanceId === to.instanceId);
    // Same driver + same continuation group needs no handoff (upstream rule).
    if (from && into && from.driver === into.driver &&
        (from.continuation?.groupKey ?? "") === (into.continuation?.groupKey ?? "")) return false;
    return true;
  }

  function applyHandoff(
    st: ThreadState, run: Mut<OrchestrationV2Run>, fromSelection: ModelSelection, to: ModelSelection, at: At,
  ): ContextHandoffId {
    const handoffId = nid("context-handoff") as ContextHandoffId;
    const fromPT = providerThreadIdFor(fromSelection.instanceId);
    const toPT = ensureProviderThread(st, to.instanceId, at);
    const summary = `[demo] Context handed off ${labelOf(fromSelection.instanceId)} (${fromSelection.model}) -> ${labelOf(to.instanceId)} (${to.model}); same thread continues.`;
    st.turnItems.push({
      ...baseItem(st, run.id, "completed", at, true), type: "handoff",
      contextHandoffId: handoffId,
      fromProviderThreadIds: [fromPT],
      toProviderThreadId: toPT,
      fromProviderInstanceIds: [fromSelection.instanceId],
      toProviderInstanceId: to.instanceId,
      fromModelSelections: [fromSelection],
      toModel: to.model,
      strategy: "full_thread_summary",
      summary,
    } as OrchestrationV2TurnItem);
    st.contextHandoffs.push({
      id: handoffId,
      threadId: st.thread.id,
      targetRunId: run.id,
      fromProviderThreadIds: [fromPT],
      toProviderThreadId: toPT,
      coveredRunOrdinals: { from: 1, to: Math.max(1, run.ordinal - 1) },
      strategy: "full_thread_summary",
      status: "ready",
      summaryMessageId: null,
      summaryText: summary,
      detailInTurnItem: true,
      createdByProviderInstanceId: fromSelection.instanceId,
      createdAt: at,
      updatedAt: at,
    });
    run.contextHandoffId = handoffId;
    st.thread.providerInstanceId = to.instanceId;
    st.thread.modelSelection = to;
    st.thread.activeProviderThreadId = toPT;
    return handoffId;
  }

  function setSelection(st: ThreadState, selection: ModelSelection, at: At): void {
    st.thread.providerInstanceId = selection.instanceId;
    st.thread.modelSelection = selection;
    st.thread.activeProviderThreadId = ensureProviderThread(st, selection.instanceId, at);
  }

  function pinQuota(instanceId: string, resetAtIso: string): void {
    providers = providers.map((p) => p.instanceId !== instanceId || !p.usageLimits
      ? p
      : {
          ...p,
          usageLimits: {
            ...p.usageLimits,
            windows: p.usageLimits.windows.map((w) =>
              w.kind === "weekly" ? { ...w, usedPercent: 100, resetsAt: resetAtIso } : w),
          },
        });
    (config as unknown as { providers: ServerProvider[] }).providers = providers;
  }

  function dispatchMessage(st: ThreadState, text: string, messageId: MessageId, selection: ModelSelection): void {
    const at = now();
    // Like T3, a message sent during a turn waits for it; the two never run at once.
    const queued = st.pending !== undefined;
    st.messages.push({
      id: messageId, threadId: st.thread.id, runId: null, nodeId: null, role: "user",
      text, attachments: [], streaming: false, createdBy: "user", creationSource: "web",
      createdAt: at, updatedAt: at,
    });
    const run = makeRun(st, selection, messageId, queued ? "queued" : "running", at, false, null);
    const userIdx = st.messages.length - 1;
    st.messages[userIdx]!.runId = run.id;

    if (queued) {
      run.startedAt = null;
      st.queue.push({ run, text });
      syncShell(st, at);
      return;
    }
    for (const { run: held } of st.queue) held.queueHeld = false;
    startRun(st, run, text, at);
    drainQueue(st); // what an earlier Stop put on hold follows this message
  }

  function startRun(st: ThreadState, run: Mut<OrchestrationV2Run>, text: string, at: At): void {
    const selection = run.modelSelection;
    const scene = text.trim().replace(/\s+/g, " ").toLowerCase();
    const isQuota = scene === "quota demo";
    const isApproval = scene === "approval demo";
    const from = previousSelection(st, run);
    const handoff = !isQuota && needsDemoHandoff(from, selection);
    run.status = "running";
    run.startedAt = at;
    // Like T3, a message enters the transcript when its turn starts, not while it is queued.
    st.turnItems.push({
      ...baseItem(st, run.id, "completed", at, true), type: "user_message",
      createdBy: "user", creationSource: "web", messageId: run.userMessageId, inputIntent: "turn_start",
      text, attachments: [],
    } as OrchestrationV2TurnItem);

    if (handoff) applyHandoff(st, run, from, selection, at);
    else setSelection(st, selection, at);

    if (isQuota) {
      const resetAtIso = new Date(baseMs + 2 * 3600_000).toISOString();
      addAssistant(st, run, "Partial fixture reply before the limit was hit-", at);
      st.turnItems.push({
        ...baseItem(st, run.id, "failed", at, true), type: "error",
        failure: {
          class: "usage_limit",
          message: `[demo] ${labelOf(selection.instanceId)} weekly limit reached.`,
          code: "demo_usage_limit",
          retryable: false,
          resetAt: resetAtIso,
        },
      } as OrchestrationV2TurnItem);
      run.status = "failed";
      run.completedAt = at;
      st.shell.lastError = `[demo] ${labelOf(selection.instanceId)} limit reached; resets ${resetAtIso}. Tab to the other harness to continue this thread.`;
      st.shell.lastErrorClass = "usage_limit";
      st.shell.lastErrorCode = "demo_usage_limit";
      st.shell.usageLimitResetAt = resetAtIso;
      st.shell.limitRecovery = { runId: run.id, resetAt: resetAtIso, autoResume: false };
      pinQuota(selection.instanceId, resetAtIso);
      syncShell(st, at);
      return;
    }

    if (isApproval) {
      run.status = "waiting";
      const requestId = nid("runtime-request") as RuntimeRequestId;
      const commandItem = {
        ...baseItem(st, run.id, "running", at, false), type: "command_execution",
        input: "npm test",
      } as OrchestrationV2TurnItem;
      st.turnItems.push(commandItem); // before the next item is built, which takes its ordinal from the length
      const approvalItem = {
        ...baseItem(st, run.id, "waiting", at, false), type: "approval_request",
        requestId, requestKind: "command",
        prompt: "Allow fixture command `npm test`?",
        reason: "Demo approval: nothing runs without your decision.",
        options: [
          { decision: "accept", label: "Allow once" },
          { decision: "acceptForSession", label: "Allow for session" },
          { decision: "decline", label: "Decline" },
        ],
      } as OrchestrationV2TurnItem;
      st.turnItems.push(approvalItem);
      st.runtimeRequests.push({
        id: requestId,
        nodeId: nid("node") as NodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: "command",
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: providerSessionIdFor(selection.instanceId),
          supportsFeedback: true,
        },
        createdAt: at,
        resolvedAt: null,
      });
      st.pending = { requestId, runId: run.id, commandItemId: commandItem.id, approvalItemId: approvalItem.id };
      syncShell(st, at);
      return;
    }

    finishRun(st, run, at);
    clearLimit(st);
    const snippet = text.replace(/\s+/g, " ").slice(0, 120);
    addAssistant(
      st, run,
      handoff
        ? `[demo] Context handed off ${labelOf(from.instanceId)} -> ${labelOf(selection.instanceId)}. Continuing in this thread on ${selection.model}; fixture reply to: ${snippet}`
        : `[demo] (${labelOf(selection.instanceId)} via ${selection.model}) Fixture reply to: ${snippet}`,
      at,
    );
    syncShell(st, at);
  }

  /** Start waiting messages in order, until one of them needs an approval. */
  function drainQueue(st: ThreadState): void {
    while (!st.pending) {
      const next = st.queue.shift();
      if (!next) return;
      startRun(st, next.run, next.text, now());
    }
  }

  function resolvePending(st: ThreadState, requestId: string, allow: boolean, at: At): void {
    const pending = st.pending;
    const req = st.runtimeRequests.find((r) => r.id === requestId);
    if (!pending || pending.requestId !== requestId || !req || req.status !== "pending") {
      throw new Error(`demo: request ${requestId} is not pending`);
    }
    req.status = "resolved";
    req.resolvedAt = at;
    req.decision = allow ? "accept" : "decline";
    for (const item of st.turnItems) {
      if (item.id === pending.approvalItemId) { item.status = "completed"; item.completedAt = at; item.updatedAt = at; }
      if (item.id === pending.commandItemId) {
        item.status = allow ? "completed" : "failed";
        item.completedAt = at; item.updatedAt = at;
        if (item.type === "command_execution") {
          item.output = allow ? "fixture: tests pass" : "skipped: declined in demo";
          item.exitCode = allow ? 0 : undefined;
        }
      }
    }
    const run = st.runs.find((r) => r.id === pending.runId);
    st.pending = undefined;
    if (run) {
      finishRun(st, run, at);
      clearLimit(st);
      addAssistant(st, run, allow
        ? "[demo] Allowed. Fixture command finished; tests pass."
        : "[demo] Declined. Fixture command was not run; tell me how to continue.", at);
    }
    syncShell(st, at);
    drainQueue(st);
  }

  function interruptRun(st: ThreadState, runId: string | undefined, at: At, holdQueue = false): void {
    const run = st.runs.find((r) => r.id === runId);
    if (!run) return;
    if (run.status === "queued") {
      st.queue = st.queue.filter((q) => q.run !== run);
      run.status = "cancelled";
      run.completedAt = at;
      syncShell(st, at);
      return;
    }
    if (run.status !== "running" && run.status !== "waiting") return; // already over
    if (st.pending?.runId === run.id) {
      const req = st.runtimeRequests.find((r) => r.id === st.pending!.requestId);
      if (req?.status === "pending") { req.status = "cancelled"; req.resolvedAt = at; req.decision = "cancel"; }
      for (const item of st.turnItems) {
        if (item.id === st.pending!.approvalItemId || item.id === st.pending!.commandItemId) {
          item.status = "interrupted"; item.completedAt = at; item.updatedAt = at;
        }
      }
      st.pending = undefined;
    }
    run.status = "interrupted";
    run.completedAt = at;
    st.turnItems.push({
      ...baseItem(st, run.id, "completed", at, true), type: "run_interrupt_result",
      message: "[demo] Fixture turn interrupted.",
    } as OrchestrationV2TurnItem);
    syncShell(st, at);
    // Like T3: after Stop the queue waits for the user's next message.
    if (holdQueue) for (const { run: queued } of st.queue) queued.queueHeld = true;
    else drainQueue(st);
  }

  function buildSnapshot(): Snapshot {
    if (closed) return { connection: "disconnected" };
    const shell: OrchestrationV2ShellSnapshot = {
      schemaVersion: 1,
      snapshotSequence: ++snapshotSeq,
      projects: [project],
      threads: [...threads.values()].filter((s) => !s.archived).map((s) => ({ ...s.shell })),
      archivedThreads: [...threads.values()].filter((s) => s.archived).map((s) => ({ ...s.shell })),
    };
    const st = selectedId ? threads.get(selectedId) : undefined;
    let projection: OrchestrationV2ThreadProjection | undefined;
    if (st) {
      const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = st.turnItems.map((item, i) => ({
        position: i,
        visibility: "local",
        sourceThreadId: st.thread.id,
        sourceItemId: item.id,
        item,
      }));
      projection = {
        thread: { ...st.thread },
        runs: [...st.runs],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [...st.providerSessions],
        providerThreads: [...st.providerThreads],
        providerTurns: [],
        runtimeRequests: [...st.runtimeRequests],
        messages: [...st.messages],
        plans: [],
        turnItems: [...st.turnItems],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [...st.contextHandoffs],
        contextTransfers: [],
        visibleTurnItems,
        updatedAt: st.thread.updatedAt,
      };
    }
    return { connection: "ready", config, shell, ...(projection ? { projection } : {}) };
  }

  /** A listener's own failure must not undo a command that already happened or silence the others. */
  function tell(listener: (state: Snapshot) => void, state: Snapshot): void {
    try { listener(state); } catch { /* the listener's problem */ }
  }

  function emit(): void {
    const snap = buildSnapshot();
    for (const l of [...listeners]) tell(l, snap);
  }

  async function dispatch(command: OrchestrationV2Command): Promise<void> {
    if (closed) throw new Error("demo engine is closed");
    const at = now();
    switch (command.type) {
      case "thread.create": {
        if (threads.has(command.threadId)) throw new Error(`demo: thread ${command.threadId} already exists`);
        const thread: Mut<OrchestrationV2AppThread> = {
          id: command.threadId,
          projectId: command.projectId,
          title: command.title,
          providerInstanceId: command.modelSelection.instanceId,
          modelSelection: command.modelSelection,
          runtimeMode: command.runtimeMode,
          interactionMode: command.interactionMode,
          branch: command.branch,
          worktreePath: command.worktreePath,
          activeProviderThreadId: providerThreadIdFor(command.modelSelection.instanceId),
          lineage: { rootThreadId: command.threadId, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdBy: command.createdBy ?? "user",
          creationSource: command.creationSource ?? "web",
          createdAt: at,
          updatedAt: at,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        };
        const shell: Mut<OrchestrationV2ThreadShell> = {
          ...thread, latestRunId: null, activeRunId: null, status: "idle",
          pendingRuntimeRequest: null, latestVisibleMessage: null, latestUserMessageAt: null,
          hasActionableProposedPlan: false, itemCount: 0, visibleItemCount: 0,
        };
        const st: ThreadState = {
          thread, shell, runs: [], messages: [], turnItems: [], runtimeRequests: [],
          providerSessions: [], providerThreads: [], contextHandoffs: [], pending: undefined, queue: [], archived: false,
        };
        threads.set(command.threadId, st);
        ensureProviderThread(st, command.modelSelection.instanceId, at);
        selectedId = command.threadId;
        syncShell(st, at);
        if (command.initialMessage) {
          dispatchMessage(st, command.initialMessage.text, command.initialMessage.messageId, command.modelSelection);
        }
        emit();
        return;
      }
      case "message.dispatch": {
        const st = getThread(command.threadId);
        dispatchMessage(
          st,
          command.text,
          command.messageId,
          command.modelSelection ?? st.thread.modelSelection,
        );
        emit();
        return;
      }
      case "runtime-request.respond": {
        const st = getThread(command.threadId);
        if (command.answers !== undefined) {
          // Fixture approvals are command kind; record answers and allow.
          resolvePending(st, command.requestId, true, at);
        } else {
          const allow = command.decision === "accept" || command.decision === "acceptForSession" || command.decision === "acceptAlways";
          resolvePending(st, command.requestId, allow, at);
        }
        emit();
        return;
      }
      case "thread.user-input.dismiss": {
        const st = getThread(command.threadId);
        if (!st.runtimeRequests.some((r) => r.id === command.requestId)) throw new Error(`demo: unknown request ${command.requestId}`);
        emit(); // leaving the request pending, like the web client
        return;
      }
      case "run.interrupt": {
        const st = getThread(command.threadId);
        interruptRun(st, command.runId, at, command.holdQueue);
        emit();
        return;
      }
      case "thread.stop": {
        const st = getThread(command.threadId);
        interruptRun(st, st.pending?.runId, at);
        emit();
        return;
      }
      case "thread.interaction-mode.set": {
        const st = getThread(command.threadId);
        st.thread.interactionMode = command.interactionMode;
        syncShell(st, at);
        emit();
        return;
      }
      case "thread.runtime-mode.set": {
        const st = getThread(command.threadId);
        st.thread.runtimeMode = command.runtimeMode;
        syncShell(st, at);
        emit();
        return;
      }
      case "thread.model-selection.set": {
        const st = getThread(command.threadId);
        setSelection(st, command.modelSelection, at);
        syncShell(st, at);
        emit();
        return;
      }
      case "provider.switch": {
        const st = getThread(command.threadId);
        setSelection(st, command.modelSelection, at); // the next turn hands off
        syncShell(st, at);
        emit();
        return;
      }
      case "thread.archive": {
        const st = getThread(command.threadId);
        st.archived = true;
        st.shell.archivedAt = at;
        st.thread.archivedAt = at;
        syncShell(st, at);
        emit();
        return;
      }
      case "thread.unarchive": {
        const st = getThread(command.threadId);
        st.archived = false;
        st.shell.archivedAt = null;
        st.thread.archivedAt = null;
        syncShell(st, at);
        emit();
        return;
      }
      case "thread.delete": {
        getThread(command.threadId);
        threads.delete(command.threadId);
        if (selectedId === command.threadId) selectedId = threads.keys().next().value ?? null;
        emit();
        return;
      }
      default:
        throw new Error(`demo: unsupported command ${command.type}`);
    }
  }

  return {
    subscribe(listener) {
      if (closed) {
        tell(listener, { connection: "disconnected" });
        return () => {};
      }
      listeners.add(listener);
      tell(listener, buildSnapshot());
      return () => { listeners.delete(listener); };
    },
    select(threadId) {
      if (closed) return;
      selectedId = threadId;
      emit();
    },
    dispatch,
    async close() {
      closed = true;
      listeners.clear();
    },
  };
}
