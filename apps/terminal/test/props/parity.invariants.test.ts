// Parity invariants: implicit rules Relay inherits from T3's own client-runtime, contracts and
// shared packages, checked differentially against T3's real functions over enumerated spaces.
// The comments above rules 7 to 14 describe Relay as it was; all are fixed (see ledger/parity.md). Rules already owned by turns/controller/connection ledgers are
// not repeated; this file only adds the T3-facing half of each rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RUNTIME_MODE } from "@t3tools/contracts";
import { DateTime } from "effect";
import type {
  ModelSelection, OrchestrationV2Command, OrchestrationV2RuntimeRequest, OrchestrationV2RunStatus,
  OrchestrationV2ThreadProjection, OrchestrationV2TurnItem, ServerConfig, ServerProvider,
} from "@t3tools/contracts";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { threadCanSteer, resolveActiveThreadRun, deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import { sortThreads } from "@t3tools/client-runtime/state/thread-sort";
import { applyShellStreamEvent } from "@t3tools/client-runtime/state/shell";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import type { Engine, Mutation, Snapshot } from "../../src/api.ts";
import { command, describe } from "../../src/turns.ts";
import { createController } from "../../src/controller.ts";
import { createDemo } from "../../src/demo.ts";
import { applyShellStreamItem, INITIAL_SHELL_STATE } from "../../src/t3/reducers.ts";

// --- fixtures (demo snapshot, as in turns.invariants.test.ts) -----------------------------

function freshSnapshot(): Snapshot {
  let snap: Snapshot | undefined;
  const off = createDemo("C:\\work\\relay").subscribe((s) => { snap = s; });
  off();
  return snap!;
}
const BASE = freshSnapshot();
const NOW = Date.parse("2026-12-11T02:00:00.000Z");
type Run = OrchestrationV2ThreadProjection["runs"][number];
const tplItem = BASE.projection!.turnItems[0]!;
const tplRun = BASE.projection!.runs[0]!;

function mkItem(id: string, fields: Record<string, unknown>): OrchestrationV2TurnItem {
  return { ...tplItem, ...fields, id } as unknown as OrchestrationV2TurnItem;
}
function mkRun(id: string, fields: Partial<Run>): Run {
  return { ...tplRun, ...fields, id } as Run;
}
function withProjection(edit: (p: OrchestrationV2ThreadProjection) => OrchestrationV2ThreadProjection): Snapshot {
  return { ...BASE, projection: edit(BASE.projection!) };
}
function withProviders(edit: (p: ServerProvider[]) => ServerProvider[]): Snapshot {
  return { ...BASE, config: { ...BASE.config!, providers: edit([...BASE.config!.providers]) } as ServerConfig };
}
const caps = (turns: Record<string, boolean>) => ({
  sessions: {}, threads: {}, identity: {}, context: {}, streaming: {}, tools: {}, approvals: {},
  planning: {}, subagents: {}, checkpointing: {}, runtimePolicy: {},
  turns: {
    supportsQueuedMessages: false, supportsInterrupt: false, supportsActiveSteering: false,
    supportsSteeringByInterruptRestart: false, activeSteeringDuringCompaction: false,
    ...turns,
  },
}) as unknown as OrchestrationV2ThreadProjection["providerSessions"][number]["capabilities"];
function mkSession(id: string, instanceId: string, status: string, capabilities: ReturnType<typeof caps>) {
  return {
    ...BASE.projection!.providerSessions[0]!, id, providerInstanceId: instanceId, status, capabilities,
  } as unknown as OrchestrationV2ThreadProjection["providerSessions"][number];
}

// --- I-parity-1: the active-run status set is T3's -----------------------------------------
// ACTIVITY_RUN_STATUSES in threadWorkflows.ts:20 / threadExecution.ts:62 is
// {preparing, starting, running, waiting}; resolveActiveThreadRun takes the last such run.
// Enumerated: all 10 contract run statuses (orchestrationV2.ts:794-805) alone, behind and ahead
// of a running run, plus one unknown future status (fail-closed in both).

test("I-parity-1: Relay activeRunId names T3 resolveActiveThreadRun's run for every run status", () => {
  const STATUSES: OrchestrationV2RunStatus[] = [
    "preparing", "queued", "starting", "running", "waiting",
    "completed", "interrupted", "failed", "cancelled", "rolled_back",
  ];
  const failures: string[] = [];
  const check = (label: string, runs: Run[]) => {
    const snap = withProjection((p) => ({ ...p, runs }));
    const relay = describe(snap, NOW).activeRunId ?? null;
    const t3 = resolveActiveThreadRun(snap.projection!)?.id ?? null;
    if (relay !== t3) failures.push(`${label}: Relay=${relay} T3=${t3}`);
  };
  for (const status of STATUSES) {
    check(`alone:${status}`, [mkRun("run-x", { status, startedAt: tplRun.startedAt })]);
    check(`behind:${status}`, [mkRun("run-x", { status, startedAt: tplRun.startedAt }), mkRun("run-live", { status: "running", startedAt: tplRun.startedAt })]);
    check(`ahead:${status}`, [mkRun("run-live", { status: "running", startedAt: tplRun.startedAt }), mkRun("run-x", { status, startedAt: tplRun.startedAt })]);
  }
  check("unknown-future", [mkRun("run-x", { status: "future_status" as Run["status"], startedAt: tplRun.startedAt })]);
  assert.deepEqual(failures, []);
});

// --- I-parity-2: shell stream items land exactly as T3's shell reducer lands them -----------
// Differential against applyShellStreamEvent (client-runtime state/shellReducer.ts via
// state/shell.ts) over every sequenced item kind x location x present/missing target x
// fresh/stale sequence. Relay's wrapper fields (synchronized/needsSnapshot) are its own;
// the snapshot data must match.

test("I-parity-2: Relay shell snapshot equals T3 applyShellStreamEvent over enumerated items", () => {
  const shell0 = BASE.shell!;
  const th = shell0.threads[0]!;
  const proj0 = shell0.projects[0]!;
  const seq = shell0.snapshotSequence;
  const items: Array<[string, unknown]> = [];
  for (const s of [seq + 1, seq, seq - 1]) {
    items.push(
      [`cursor:${s}`, { kind: "cursor", sequence: s }],
      [`project.updated:${s}`, { kind: "project.updated", sequence: s, project: { ...proj0, title: "Renamed" } }],
      [`project.removed:${s}`, { kind: "project.removed", sequence: s, projectId: proj0.id }],
      [`thread.removed:${s}`, { kind: "thread.removed", sequence: s, threadId: th.id }],
    );
  }
  for (const loc of ["active", "archived"]) {
    for (const target of [th.id, "thread-missing"]) {
      items.push(
        [`thread.updated:${loc}:${target}`, { kind: "thread.updated", sequence: seq + 1, location: loc, thread: { ...th, id: target, title: "T" } }],
        [`thread.patched:${loc}:${target}`, { kind: "thread.patched", sequence: seq + 1, location: loc, threadId: target, patch: { title: "Patched" } }],
      );
    }
  }
  items.push([`thread.patched:noop`, { kind: "thread.patched", sequence: seq + 1, location: "active", threadId: th.id, patch: {} }]);
  const failures: string[] = [];
  for (const [name, item] of items) {
    const relay = applyShellStreamItem({ ...INITIAL_SHELL_STATE, snapshot: shell0, synchronized: true }, item as never).snapshot;
    const t3 = applyShellStreamEvent(shell0, item as never);
    const view = (s: typeof shell0) => ({
      sequence: s.snapshotSequence,
      threads: s.threads.map((t) => [t.id, t.title]),
      archived: s.archivedThreads.map((t) => t.id),
      projects: s.projects.map((p) => [p.id, p.title]),
    });
    if (JSON.stringify(view(relay!)) !== JSON.stringify(view(t3))) {
      failures.push(`${name}: Relay=${JSON.stringify(view(relay!))} T3=${JSON.stringify(view(t3))}`);
    }
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-3: steering capability formula (attached live session, no compaction/stop) ----
// With the running turn's own session attached and live, T3 threadCanSteer reduces to
// supportsActiveSteering || (supportsInterrupt && supportsSteeringByInterruptRestart)
// (threadWorkflows.ts:109-114, 136-146). Enumerated: all 8 capability-flag combinations.

test("I-parity-3: Relay canSteer equals T3 threadCanSteer for an attached live session", () => {
  const failures: string[] = [];
  for (const steer of [false, true]) for (const interrupt of [false, true]) for (const restart of [false, true]) {
    const session = mkSession("sess-1", String(tplRun.providerInstanceId), "running",
      caps({ supportsActiveSteering: steer, supportsInterrupt: interrupt, supportsSteeringByInterruptRestart: restart }));
    const pt = { ...BASE.projection!.providerThreads[0]!, id: "pt-1", providerSessionId: "sess-1" };
    const snap = withProjection((p) => ({
      ...p,
      runs: [mkRun("run-1", { status: "running", providerThreadId: pt.id as Run["providerThreadId"], startedAt: tplRun.startedAt })],
      providerThreads: [pt as never],
      providerSessions: [session],
      turnItems: [],
    }));
    const relay = describe(snap, NOW).canSteer;
    const t3 = threadCanSteer(snap.projection!, { compactCommandIsActive: false, compactionRunning: false, activeRunId: "run-1" as Run["id"] });
    if (relay !== t3) failures.push(`steer=${steer} interrupt=${interrupt} restart=${restart}: Relay=${relay} T3=${t3}`);
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-4: delivery mapping (start/queue, and slash texts never steer) ----------------
// T3's command builder maps start->start_immediately and queue->queue_after_active
// (operations/commands.ts:945, 952-955; commands.test.ts:307-313). A native slash command is
// never steered into a running turn (shared composerTrigger isSlashCommand; the stop-then-steer
// promotion also exempts slash commands, threadWorkflows.ts:220). Enumerated over a text matrix
// classified by T3's own isSlashCommand.

test("I-parity-4: Relay delivery mapping matches T3: slash texts queue instead of steering", () => {
  const sel: ModelSelection = { instanceId: tplRun.providerInstanceId, model: "gpt-6.3-astra" };
  const failures: string[] = [];
  const dispatchOf = (m: Mutation): OrchestrationV2Command => command(m);
  const start = dispatchOf({ type: "send", threadId: "t1", text: "hello", selection: sel, delivery: "start" });
  if (start.type !== "message.dispatch" || start.dispatchMode.type !== "start_immediately") failures.push(`start: ${JSON.stringify(start.type === "message.dispatch" ? start.dispatchMode : start)}`);
  const queue = dispatchOf({ type: "send", threadId: "t1", text: "hello", selection: sel, delivery: "queue" });
  if (queue.type !== "message.dispatch" || queue.dispatchMode.type !== "queue_after_active") failures.push(`queue: ${JSON.stringify(queue.type === "message.dispatch" ? queue.dispatchMode : queue)}`);
  const texts = [
    "/model", "/compact now", "/plan", "/status-check extra", " /indented", "hello", "/",
    "a/b", "/new line\nsecond", "plain", "$25", ":", "/x",
  ];
  for (const text of texts) {
    const cmd = dispatchOf({ type: "send", threadId: "t1", text, selection: sel, delivery: "steer", runId: "run-1" });
    const mode = cmd.type === "message.dispatch" ? cmd.dispatchMode.type : cmd.type;
    const expected = isSlashCommand({ text, attachments: [] }) ? "queue_after_active" : "steer_active";
    if (mode !== expected) failures.push(`steer ${JSON.stringify(text)}: Relay=${mode} T3-slash-rule=${expected}`);
    if (mode === "steer_active" && cmd.type === "message.dispatch" && cmd.dispatchMode.type === "steer_active" && cmd.dispatchMode.targetRunId !== "run-1") {
      failures.push(`steer ${JSON.stringify(text)}: target=${String(cmd.dispatchMode.targetRunId)}`);
    }
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-5: decidable approvals are exactly T3's live approvals ------------------------
// derivePendingThreadRequests (threadRequests.ts:494-551) presents the 5 ProviderRequestKinds
// as approvals regardless of item presence; only responseCapability "live" can be answered
// (non-live collapses to not_resumable, line 543). Enumerated: 5 kinds x 3 capabilities x
// approval item present/absent, with the item's requestKind matching the runtime kind.

test("I-parity-5: Relay canDecide equals T3 live-approval for every decidable kind/capability", () => {
  const KINDS = ["command", "file-read", "file-change", "mcp-elicitation", "permission"] as const;
  const CAPS = [
    { type: "live", providerSessionId: "ps-1" },
    { type: "message" },
    { type: "not_resumable", reason: "gone" },
  ] as const;
  const failures: string[] = [];
  for (const kind of KINDS) for (const cap of CAPS) for (const withItem of [true, false]) {
    const req = {
      id: "req-1", nodeId: "node-1", providerTurnId: null, nativeRequestRef: null, kind,
      status: "pending", responseCapability: cap, createdAt: tplItem.startedAt, resolvedAt: null,
    } as unknown as OrchestrationV2RuntimeRequest;
    const items = withItem
      ? [mkItem("item-ap", { type: "approval_request", requestId: "req-1", runId: "run-1", status: "waiting", requestKind: kind, prompt: "PROMPT" })]
      : [];
    const snap = withProjection((p) => ({ ...p, runtimeRequests: [req], turnItems: [...p.turnItems, ...items] }));
    const card = describe(snap, NOW).requests.find((r) => r.id === "req-1");
    const approval = derivePendingThreadRequests(snap.projection!).approvals.find((a) => a.requestId === "req-1");
    const t3CanDecide = approval !== undefined && approval.responseCapability === "live";
    if (!card || card.canDecide !== t3CanDecide) {
      failures.push(`${kind}/${cap.type}/item=${withItem}: Relay=${card?.canDecide} T3=${t3CanDecide}`);
    }
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-6: a harness is limited only when every model it offers is exhausted ----------
// Oracles are T3's exhaustedUsageWindow per model (shared usageLimits.ts:27-79): a window at
// 100% blocks its modelIds (or all models when absent) until its reset passes. Relay must mark
// the harness limited exactly when all offered models are blocked, and offer the same models
// either way (limits gate sending, not the catalog). Enumerated window shapes x reset times.

test("I-parity-6: Relay harness limited iff T3 exhausts every offered model", () => {
  const future = "2026-12-12T00:00:00.000Z";
  const past = "2026-12-01T00:00:00.000Z";
  const win = (id: string, usedPercent: number, resetsAt: string, modelIds?: string[]) => ({
    id, label: "Session", usedPercent, resetsAt, ...(modelIds ? { modelIds } : {}),
  });
  const scenarios: Array<[string, unknown[]]> = [
    ["no-windows", []],
    ["99pct", [win("session", 99, future)]],
    ["100pct-all", [win("session", 100, future)]],
    ["100pct-one-model", [win("session", 100, future, ["gpt-6.3-astra"])]],
    ["100pct-other-model", [win("session", 100, future, ["someone-else"])]],
    ["100pct-reset-passed", [win("session", 100, past)]],
    ["100pct-no-reset", [{ id: "session", label: "Session", usedPercent: 100 }]],
    ["two-windows-one-each", [win("session", 100, future, ["gpt-6.3-astra"]), win("weekly", 100, future, ["gpt-6.3-astra-mini"])]],
  ];
  const failures: string[] = [];
  for (const [name, windows] of scenarios) {
    const snap = withProviders((ps) => ps.map((p, i) => i === 0
      ? { ...p, usageLimits: { windows } } as unknown as ServerProvider
      : p));
    const provider = snap.config!.providers[0]!;
    const allBlocked = provider.models.length > 0
      && provider.models.every((m) => exhaustedUsageWindow(provider, NOW, m.slug) !== undefined);
    const harness = describe(snap, NOW).harnesses.find((h) => String(h.id) === String(provider.instanceId));
    if (!harness || !!harness.limited !== allBlocked) {
      failures.push(`${name}: Relay limited=${harness?.limited} T3-all-blocked=${allBlocked}`);
    }
    if (!harness || harness.models.length !== provider.models.length) {
      failures.push(`${name}: Relay offered models=${harness?.models.length} catalog=${provider.models.length}`);
    }
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-7: steering before the session attaches ----------------------
// T3 threadCanSteer allows a steer submitted before the session attaches ("session still
// attaching" -> true, threadWorkflows.ts:136-146 and its test), resolving the session through
// the thread's attached provider thread. Relay requires a live capability record on the run's
// own provider thread, so both shapes below lose the steer option (Queue only).

test("I-parity-7: steers before session attach", () => {
  const failures: string[] = [];
  const oracle = (snap: Snapshot) => threadCanSteer(snap.projection!, {
    compactCommandIsActive: false, compactionRunning: false, activeRunId: "run-1" as Run["id"],
  });
  // (a) no session has attached yet.
  {
    const snap = withProjection((p) => ({
      ...p,
      runs: [mkRun("run-1", { status: "running", providerThreadId: null, startedAt: tplRun.startedAt })],
      providerThreads: [], providerSessions: [], turnItems: [],
    }));
    const relay = describe(snap, NOW).canSteer;
    if (relay !== oracle(snap)) failures.push(`no-session: Relay=${relay} T3=${oracle(snap)}`);
  }
  // (b) the thread's attached provider thread names a steering-capable session, but the run has
  // no provider thread yet and the instance's latest session cannot steer.
  {
    const sessA = mkSession("sess-A", String(tplRun.providerInstanceId), "ready", caps({ supportsActiveSteering: true, supportsInterrupt: true }));
    const sessB = mkSession("sess-B", String(tplRun.providerInstanceId), "ready", caps({}));
    const ptA = { ...BASE.projection!.providerThreads[0]!, id: "pt-A", providerSessionId: "sess-A" };
    const snap = withProjection((p) => ({
      ...p,
      thread: { ...p.thread, activeProviderThreadId: ptA.id as never },
      runs: [mkRun("run-1", { status: "running", providerThreadId: null, startedAt: tplRun.startedAt })],
      providerThreads: [ptA as never], providerSessions: [sessA, sessB], turnItems: [],
    }));
    const relay = describe(snap, NOW).canSteer;
    if (relay !== oracle(snap)) failures.push(`attached-via-thread: Relay=${relay} T3=${oracle(snap)}`);
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-8: steering during provider-supported compaction -------------
// compactionBlocksSteering (composerDispatch.ts:24-46) blocks only an explicit /compact command
// or when the provider does not declare activeSteeringDuringCompaction. Relay blocks steering
// for every running compaction item, so an automatic compaction on a supporting provider still
// loses the steer option.

test("I-parity-8: steers during supported compaction", () => {
  const session = mkSession("sess-1", String(tplRun.providerInstanceId), "running",
    caps({ supportsActiveSteering: true, supportsInterrupt: true, activeSteeringDuringCompaction: true }));
  const compItem = mkItem("item-comp", { type: "compaction", runId: "run-1", status: "running" });
  const snap = withProjection((p) => ({
    ...p,
    runs: [mkRun("run-1", { status: "running", providerThreadId: null, startedAt: tplRun.startedAt })],
    providerThreads: [], providerSessions: [session], turnItems: [compItem, ...p.turnItems],
  }));
  const relay = describe(snap, NOW).canSteer;
  const t3 = threadCanSteer(snap.projection!, { compactCommandIsActive: false, compactionRunning: true, activeRunId: "run-1" as Run["id"] });
  assert.equal(relay, t3, `Relay=${relay} T3=${t3}`);
});

// --- I-parity-9: Stop does not hold the queue -------------------------------
// T3's interruptThreadTurn always sends run.interrupt with holdQueue:true
// (operations/commands.ts:1075-1081; commands.test.ts:878-883), so Stop does not immediately
// promote a queued follow-up. Relay's interrupt command omits holdQueue.

test("I-parity-9: interrupt holds the queue", () => {
  const cmd = command({ type: "interrupt", threadId: "t1", runId: "run-1" });
  assert.equal(cmd.type, "run.interrupt");
  assert.equal((cmd as { holdQueue?: boolean }).holdQueue, true);
});

// --- I-parity-10: archived/deleted threads are still sendable ---------------
// T3 deriveThreadQueueWorkflowState.canSendNow is false when the thread is archived or deleted
// (threadWorkflows.ts:230-233). Relay's controller dispatches message.dispatch on such a thread
// anyway (real turns + demo-shaped projection, fake engine capturing commands).

test("I-parity-10: archived/deleted threads cannot send", () => {
  const failures: string[] = [];
  for (const [label, patch] of [
    ["archived", { archivedAt: tplRun.startedAt }],
    ["deleted", { deletedAt: tplRun.startedAt }],
    ["normal", {}],
  ] as const) {
    const projection = {
      ...BASE.projection!,
      thread: { ...BASE.projection!.thread, ...patch },
      runs: [], runtimeRequests: [],
    };
    const snapshot: Snapshot = { ...BASE, connection: "ready", projection };
    const commands: OrchestrationV2Command[] = [];
    let listener: (s: Snapshot) => void = () => {};
    const engine: Engine = {
      subscribe(l) { listener = l; l(snapshot); return () => { listener = () => {}; }; },
      select: () => {},
      dispatch: (c) => { commands.push(c); return Promise.resolve(); },
      close: async () => {},
    };
    const c = createController(engine, BASE.shell!.projects[0]!.workspaceRoot, undefined, String(projection.thread.id));
    listener(snapshot);
    c.act({ type: "draft", text: "hello" });
    c.act({ type: "submit" });
    const dispatched = commands.some((x) => x.type === "message.dispatch");
    const t3 = deriveThreadQueueWorkflowState(projection).canSendNow;
    if (dispatched !== t3) failures.push(`${label}: Relay dispatched=${dispatched} T3 canSendNow=${t3}`);
    c.dispose();
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-11: pending requests T3 never presents ------------------------
// derivePendingThreadRequests skips auth_refresh and dynamic_tool_call requests entirely
// (threadRequests.ts:525) and skips a user_input request with no user_input_request item
// (lines 503-508). Relay shows view-only cards for all three, counted as pending, telling the
// user to answer in a client that presents nothing to answer.

test("I-parity-11: pending set equals T3 presented set", () => {
  const failures: string[] = [];
  const cases: Array<[string, string, boolean]> = [
    ["auth_refresh", "auth_refresh", false],
    ["dynamic_tool_call", "dynamic_tool_call", true],
    ["user_input-no-item", "user_input", false],
    ["command-control", "command", true],
  ];
  for (const [label, kind, withItem] of cases) {
    const req = {
      id: "req-1", nodeId: "node-1", providerTurnId: null, nativeRequestRef: null, kind,
      status: "pending", responseCapability: { type: "live", providerSessionId: "ps-1" },
      createdAt: tplItem.startedAt, resolvedAt: null,
    } as unknown as OrchestrationV2RuntimeRequest;
    const items: OrchestrationV2TurnItem[] = [];
    if (kind === "dynamic_tool_call" && withItem) {
      items.push(mkItem("item-dyn", { type: "approval_request", requestId: "req-1", runId: "run-1", status: "waiting", requestKind: "command", prompt: "PROMPT" }));
    }
    if (kind === "command" && withItem) {
      items.push(mkItem("item-ap", { type: "approval_request", requestId: "req-1", runId: "run-1", status: "waiting", requestKind: "command", prompt: "PROMPT" }));
    }
    const snap = withProjection((p) => ({ ...p, runtimeRequests: [req], turnItems: [...p.turnItems, ...items] }));
    const relayIds = describe(snap, NOW).requests.map((r) => r.id);
    const derived = derivePendingThreadRequests(snap.projection!);
    const t3Ids = [...derived.approvals.map((a) => a.requestId), ...derived.userInputs.map((u) => u.requestId)];
    if (JSON.stringify(relayIds) !== JSON.stringify(t3Ids)) {
      failures.push(`${label}: Relay=${JSON.stringify(relayIds)} T3=${JSON.stringify(t3Ids)}`);
    }
  }
  assert.deepEqual(failures, []);
});

// --- I-parity-12: duplicate approval items show the latest prompt -----------
// derivePendingThreadRequests takes the LAST approval_request item for a request
// (findLast, threadRequests.ts:526-528). Relay takes the first item carrying the requestId, so
// with two approval items for one request the card previews the stale prompt.

test("I-parity-12: approval card shows the latest item's prompt", () => {
  const req = {
    id: "req-1", nodeId: "node-1", providerTurnId: null, nativeRequestRef: null, kind: "command",
    status: "pending", responseCapability: { type: "live", providerSessionId: "ps-1" },
    createdAt: tplItem.startedAt, resolvedAt: null,
  } as unknown as OrchestrationV2RuntimeRequest;
  const i1 = mkItem("item-1", { type: "approval_request", requestId: "req-1", runId: "run-1", status: "waiting", requestKind: "command", prompt: "FIRST-PROMPT" });
  const i2 = mkItem("item-2", { type: "approval_request", requestId: "req-1", runId: "run-1", status: "waiting", requestKind: "command", prompt: "SECOND-PROMPT" });
  const snap = withProjection((p) => ({ ...p, runtimeRequests: [req], turnItems: [...p.turnItems, i1, i2] }));
  const card = describe(snap, NOW).requests.find((r) => r.id === "req-1");
  const t3Detail = derivePendingThreadRequests(snap.projection!).approvals[0]?.detail;
  assert.ok(card && t3Detail && card.detail.includes(t3Detail), `Relay detail=${JSON.stringify(card?.detail)} T3 detail=${JSON.stringify(t3Detail)}`);
});

// --- I-parity-13: thread list order is T3's updated_at order ----------------
// sortThreads (threadSort.ts:90-164, the default updated_at sidebar order) keys a thread by its
// latest USER-AUTHORED message (agents also post in the user role), falling back to
// createdAt/updatedAt, and breaks ties by descending id. Relay keys by latestUserMessageAt
// (any user-role message) then updatedAt, with input order breaking ties.

test("I-parity-13: thread order equals T3 sortThreads updated_at", () => {
  const failures: string[] = [];
  const th = BASE.shell!.threads[0]!;
  const mk = (id: string, f: Record<string, string>) => ({ ...th, ...f, id, title: id, archivedAt: null, deletedAt: null });
  // T3 sorts text dates; the shell Relay reads holds decoded ones.
  const decoded = (t: ReturnType<typeof mk>) => ({
    ...t, ...Object.fromEntries(Object.entries(t).filter(([k, v]) => k.endsWith("At") && typeof v === "string")
      .map(([k, v]) => [k, DateTime.makeUnsafe(v as unknown as string)])),
  });
  const { projection: _p, ...noProj } = BASE;
  const check = (label: string, threads: ReturnType<typeof mk>[]) => {
    const snap: Snapshot = { ...noProj, shell: { ...BASE.shell!, threads: threads.map(decoded) as never } };
    const relay = describe(snap, NOW).threads.map((t) => t.id);
    const t3 = sortThreads(threads as never, "updated_at").map((t: { id: string }) => t.id);
    if (JSON.stringify(relay) !== JSON.stringify(t3)) failures.push(`${label}: Relay=${JSON.stringify(relay)} T3=${JSON.stringify(t3)}`);
  };
  check("agent-posted-bump", [
    mk("thread-a", { latestUserMessageAt: "2026-12-10T00:00:00.000Z", latestUserAuthoredMessageAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", createdAt: "2026-11-01T00:00:00.000Z" }),
    mk("thread-b", { latestUserMessageAt: "2026-12-05T00:00:00.000Z", latestUserAuthoredMessageAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z", createdAt: "2026-11-02T00:00:00.000Z" }),
  ]);
  check("tie", [
    mk("thread-a", { latestUserMessageAt: "2026-12-05T00:00:00.000Z", latestUserAuthoredMessageAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z", createdAt: "2026-11-01T00:00:00.000Z" }),
    mk("thread-b", { latestUserMessageAt: "2026-12-05T00:00:00.000Z", latestUserAuthoredMessageAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z", createdAt: "2026-11-02T00:00:00.000Z" }),
  ]);
  check("never written in", [
    mk("thread-a", { latestUserAuthoredMessageAt: null as never, latestUserMessageAt: null as never, updatedAt: "2026-12-09T00:00:00.000Z", createdAt: "2026-11-01T00:00:00.000Z" }),
    mk("thread-b", { latestUserAuthoredMessageAt: null as never, latestUserMessageAt: null as never, updatedAt: "2026-12-05T00:00:00.000Z", createdAt: "2026-11-02T00:00:00.000Z" }),
  ]);
  assert.deepEqual(failures, []);
});

// --- I-parity-14: retained models stay offered after a failed check --------
// contracts server.ts:321-322: modelsRetained is "Set for the one failed check that follows a
// ready one: pickers keep offering models". Relay's usable() requires status ready|warning, so
// an error-status provider with modelsRetained offers nothing and leaves the ready set.

test("I-parity-14: modelsRetained keeps models offered", () => {
  const snap = withProviders((ps) => ps.map((p, i) => i === 0
    ? { ...p, status: "error" as ServerProvider["status"], modelsRetained: true } as ServerProvider
    : p));
  const provider = snap.config!.providers[0]!;
  const harness = describe(snap, NOW).harnesses.find((h) => String(h.id) === String(provider.instanceId));
  assert.equal(harness?.models.length, provider.models.length,
    `Relay offered=${harness?.models.length} catalog=${provider.models.length} (modelsRetained=true, status=error)`);
});

// --- I-parity-15: the one deliberate difference ----------------------------------------------
// T3 starts new threads in settings.defaultRuntimeMode, which is full access unless changed. The
// decoded settings do not say whether the user chose that, so Relay always starts with approvals.

test("I-parity-15: a new thread asks before acting, even where T3's own default is full access", () => {
  const cmd = command({
    type: "create", threadId: "t1", projectId: "p1",
    selection: { instanceId: tplRun.providerInstanceId, model: "gpt-6.3-astra" }, title: "hi",
  });
  assert.equal(cmd.type, "thread.create");
  assert.equal(DEFAULT_RUNTIME_MODE, "full-access");
  assert.equal(cmd.runtimeMode, "approval-required");
});

// --- I-parity-16: a queued message stays in sight --------------------------------------------
// T3 lists queued messages at its composer. Relay showed them nowhere until their turn started.

test("I-parity-16: every queued message is the last thing shown, once, in running order, and says when it is on hold", () => {
  const tplMessage = BASE.projection!.messages[0]!;
  const msg = (id: string, runId: string) => ({ ...tplMessage, id, runId, role: "user", text: `text ${id}` });
  const active = mkRun("run-now", { status: "running", ordinal: 2, userMessageId: "m-now" as never });
  for (const held of [[false, false], [true, true], [true, false]] as const) {
    for (const positions of [[1, 2], [2, 1], [undefined, undefined]] as const) {
      for (const bare of [false, true]) { // without any visible item Relay shows the plain messages
        const queued = held.map((queueHeld, i) => mkRun(`run-q${i}`, {
          status: "queued", startedAt: null, ordinal: 3 + i, userMessageId: `m-q${i}` as never,
          ...(queueHeld ? { queueHeld } : {}), ...(positions[i] === undefined ? {} : { queuePosition: positions[i] as never }),
        }));
        const snap = withProjection((p) => ({
          ...p, runs: [...p.runs, active, ...queued],
          messages: [...p.messages, msg("m-now", "run-now"), msg("m-q0", "run-q0"), msg("m-q1", "run-q1")] as never,
          // T3 can keep an entry for a message that went back to the queue.
          visibleTurnItems: bare ? [] : [...p.visibleTurnItems, ...queued.map((r, i) => ({
            ...p.visibleTurnItems[0]!, position: 100 + i, sourceItemId: `i-q${i}`,
            item: mkItem(`i-q${i}`, { type: "user_message", messageId: r.userMessageId, runId: r.id, text: `text m-q${i}`, inputIntent: "queued_turn", status: "pending" }),
          }))] as never,
        }));
        const { lines } = describe(snap, NOW);
        const order = positions[0] === 2 ? [1, 0] : [0, 1];
        const label = JSON.stringify({ held, positions, bare });
        assert.deepEqual(lines.slice(-2), order.map((i) => ({ role: "user", label: held[i] ? "on hold" : "queued", text: `text m-q${i}` })), label);
        assert.equal(lines.filter((l) => l.text.startsWith("text m-q")).length, 2, `${label}: shown once`);
      }
    }
  }
});

test("I-parity-16: in the demo a queued message shows at once and turns into a normal one when it runs", async () => {
  const engine = createDemo("C:\\work\\relay");
  const c = createController(engine, "C:\\work\\relay", undefined, String(BASE.projection!.thread.id));
  const settle = () => new Promise((r) => setImmediate(r));
  const say = async (text: string) => { c.act({ type: "draft", text }); c.act({ type: "submit" }); await settle(); };
  await say("approval demo");
  await say("then do this");
  c.act({ type: "choose", id: "queue" });
  await settle();
  assert.deepEqual(c.getView().lines.filter((l) => l.text === "then do this"), [{ role: "user", label: "queued", text: "then do this" }]);
  assert.equal(c.getView().lines.at(-1)!.label, "queued");
  c.act({ type: "requests" });
  c.act({ type: "choose", id: "allow" });
  await settle();
  const mine = c.getView().lines.filter((l) => l.text === "then do this");
  assert.deepEqual(mine.map((l) => l.label), [undefined]);

  // Stop: the waiting message stays, says so, and follows the next one.
  await say("approval demo");
  await say("after the stop");
  c.act({ type: "choose", id: "queue" });
  await settle();
  c.act({ type: "draft", text: ":stop" });
  c.act({ type: "submit" });
  await settle();
  assert.deepEqual(c.getView().lines.filter((l) => l.text === "after the stop"), [{ role: "user", label: "on hold", text: "after the stop" }]);
  assert.match(c.getView().notice ?? "", /wait until you send/);
  await say("go on");
  const texts = c.getView().lines.filter((l) => l.role === "user").map((l) => [l.label, l.text]);
  assert.deepEqual(texts.filter(([, text]) => text === "after the stop"), [[undefined, "after the stop"]]);
  assert.equal(c.getView().busy, false, "both ran");
  c.dispose();
  await engine.close();
});
