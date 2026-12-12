// Hostile re-checks for the PROVED claims in ledger/controller.md, ledger/input.md and
// ledger/connection.md. Tests named I-<area>-<n> either strengthen a weak original test
// (must pass on the real code and fail on a kept mutant) or carry { todo } where the
// claim as written is false today. See ledger/check-controller.md for verdicts.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createElement } from "react";
import { render, useInput, type Key } from "ink";
import type { ModelSelection, OrchestrationV2Command } from "@t3tools/contracts";
import type { ServerConfigStreamEvent } from "@t3tools/contracts";
import type { Data, Engine, Intent, Mutation, Snapshot } from "../../src/api.ts";
import { createController, type Turns } from "../../src/controller.ts";
import { command, localAction } from "../../src/turns.ts";
import { classifyKey, classifyRawSequence, isPlainInput, type KeyContext } from "../../src/ui/keymap.ts";
import { applyConfigStreamEvent } from "../../src/t3/reducers.ts";

const codex = { instanceId: "codex", model: "gpt" } as unknown as ModelSelection;
const codexMini = { instanceId: "codex", model: "gpt-mini" } as unknown as ModelSelection;
const claude = { instanceId: "claude", model: "opus" } as unknown as ModelSelection;
const q1 = { id: "q1", title: "Q1", detail: "d", canDecide: true };

function baseData(over: Partial<Data> = {}): Data {
  return {
    projects: [
      { id: "p1", title: "relay", path: "C:\\work\\relay" },
      { id: "p2", title: "other", path: "C:\\work\\other" },
    ],
    threads: [
      { id: "t1", projectId: "p1", title: "fix", status: "idle" },
      { id: "t2", projectId: "p1", title: "other", status: "idle" },
    ],
    harnesses: [
      { id: "codex", label: "Codex", models: [codex] },
      { id: "claude", label: "Claude", models: [claude] },
    ],
    lines: [], requests: [], plan: false, canSteer: true, limited: false, ...over,
  };
}

interface PendingDispatch { mutation: Mutation; resolve(): void; reject(e: Error): void }

function makeFake(initData: Data = baseData(), initConn: Snapshot["connection"] = "ready", initHasPayload = true) {
  const sent: Mutation[] = [];
  const commands: OrchestrationV2Command[] = [];
  const selects: (string | null)[] = [];
  const pending: PendingDispatch[] = [];
  let listener: (s: Snapshot) => void = () => {};
  let describeHook: ((s: Snapshot, d: Data) => Data) | undefined;
  let handoffHook: ((s: Snapshot, to: ModelSelection) => boolean) | undefined;
  let snap = (initHasPayload
    ? { connection: initConn, shell: {}, data: initData }
    : { connection: initConn }) as unknown as Snapshot;
  const engine: Engine = {
    subscribe(l) { listener = l; l(snap); return () => { listener = () => {}; }; },
    select(id) { selects.push(id); },
    dispatch(c) {
      commands.push(c);
      const mutation = sent.at(-1)!;
      return new Promise<void>((resolve, reject) => pending.push({ mutation, resolve, reject }));
    },
    close: async () => {},
  };
  const turns: Turns = {
    describe: (s) => {
      const d = (s as unknown as { data?: Data }).data;
      if (!d) throw new Error("missing data");
      return describeHook ? describeHook(s, d) : d;
    },
    command: (m) => { sent.push(m); return command(m); },
    localAction,
    needsHandoff: (s, to) => {
      if (handoffHook) return handoffHook(s, to);
      const d = (s as unknown as { data?: Data }).data;
      return !!d?.selection && d.selection.instanceId !== to.instanceId;
    },
    defaultSelection: () => codex,
  };
  const push = (d: Partial<Data> | null, conn: Snapshot["connection"] = "ready", error?: string) => {
    const prev = (snap as unknown as { data?: Data }).data ?? initData;
    snap = (d === null
      ? { connection: conn, ...(error === undefined ? {} : { error }) }
      : { connection: conn, ...(error === undefined ? {} : { error }), shell: {}, data: { ...prev, ...d } }) as unknown as Snapshot;
    listener(snap);
  };
  return {
    engine, turns, sent, commands, selects, pending, push,
    setDescribeHook: (fn: ((s: Snapshot, d: Data) => Data) | undefined) => { describeHook = fn; },
    setHandoffHook: (fn: ((s: Snapshot, to: ModelSelection) => boolean) | undefined) => { handoffHook = fn; },
    setCalls: () => commands.length,
  };
}

const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
async function settle(f: ReturnType<typeof makeFake>, idx: number, ok: boolean, err = new Error("boom\nsecret")) {
  const [item] = f.pending.splice(idx, 1);
  if (!item) return undefined;
  if (ok) item.resolve(); else item.reject(err);
  await flush();
  return item.mutation;
}
function goto(c: ReturnType<typeof createController>, id: string) {
  if (c.getView().dialog) c.act({ type: "back" });
  c.act({ type: "threads" });
  c.act({ type: "choose", id });
}

// ---------------------------------------------------------------------------
// I-controller-1 (strengthened): async completions settling AFTER dispose must
// not rebuild the view, notify listeners, dispatch or select. The original
// exploration never settles a promise after dispose.
// ---------------------------------------------------------------------------
test("I-controller-1: settling an in-flight send after dispose leaves view, listeners, selects and dispatches untouched", async () => {
  const f = makeFake(baseData({ threadId: "t1", selection: codex }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    let calls = 0;
    c.subscribe(() => { calls++; });
    c.act({ type: "draft", text: "hello" });
    c.act({ type: "submit" });
    assert.equal(f.sent.length, 1, "setup: send in flight");
    c.dispose();
    const frozen = c.getView();
    const callsAtDispose = calls;
    const selectsAtDispose = f.selects.length;
    await settle(f, 0, false);
    assert.equal(c.getView(), frozen, "view identity must freeze at dispose even when the send later rejects");
    assert.equal(calls, callsAtDispose, "no listener may run after dispose");
    // Late subscriptions and every public intent after dispose are inert.
    let late = 0;
    c.subscribe(() => { late++; });
    c.onQuit(() => { late++; });
    for (const intent of [
      { type: "draft", text: "x" }, { type: "submit" }, { type: "quit" },
      { type: "stop" }, { type: "threads" }, { type: "cycle", step: 1 },
    ] as Intent[]) c.act(intent);
    assert.equal(late, 0, "listeners registered after dispose must never run");
    assert.equal(c.getView(), frozen);
    assert.equal(f.sent.length, 1, "nothing may dispatch after dispose");
    assert.equal(f.selects.length, selectsAtDispose, "nothing may select after dispose");
  } finally { c.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-2 (strengthened baseline): projection fields stay isolated on
// mismatch for the per-thread rich fields.
// ---------------------------------------------------------------------------
test("I-controller-2: mismatched projection hides lines, pending, mode, busy and recovery status", () => {
  const f = makeFake(baseData({ threadId: "t1", selection: codex }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    f.push({
      threadId: "t2", selection: claude,
      lines: [{ role: "assistant", text: "t2 line" }],
      requests: [{ id: "q9", title: "Q", detail: "d", canDecide: true }],
      plan: true, mode: "plan", activeRunId: "r2", recovery: "retrying", limited: true,
    });
    const v = c.getView();
    assert.deepEqual(v.lines, []);
    assert.equal(v.pending, 0);
    assert.equal(v.mode, "default");
    assert.equal(v.busy, false);
    assert.ok(!v.status.includes("running"), v.status);
    assert.ok(!v.status.includes("recovering"), v.status);
    assert.ok(!v.status.includes("request"), v.status);
    assert.ok(!v.status.includes("limit reached"), v.status);
    assert.equal(v.selected, undefined, "an unloaded thread must not guess a harness from another projection");
    assert.equal(v.model, undefined);
  } finally { c.dispose(); }
});

test(
  "I-controller-2: a harness at its limit is reported while another chat loads, because a limit covers the account",
  () => {
    const f = makeFake(baseData({
      threadId: "t1", selection: codex,
      harnesses: [
        { id: "codex", label: "Codex", models: [codex], limited: true },
        { id: "claude", label: "Claude", models: [claude] },
      ],
    }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      goto(c, "t1");
      c.act({ type: "cycle", step: 1 }); // explicit claude
      c.act({ type: "cycle", step: -1 }); // explicit codex
      // Usage limits belong to the account, so the harness list is shared by all
      // chats on purpose; only the other chat's own content must stay out.
      f.push({ threadId: "t2", selection: claude, lines: [{ role: "assistant", text: "t2 line" }] });
      const v = c.getView();
      assert.deepEqual(v.lines, [], "setup: lines are isolated");
      assert.equal(v.status, "Codex limit reached · Tab to switch");
      assert.equal(v.pending, 0);
      assert.equal(v.busy, false);
    } finally { c.dispose(); }
  },
);

// ---------------------------------------------------------------------------
// I-controller-3 (strengthened): the follow-up send after create must carry the
// exact captured text/selection. The original settle check asserts only type
// and delivery for that send, with a one-word draft where text == title.
// ---------------------------------------------------------------------------
test("I-controller-3: create follow-up send carries the exact multiline text and explicit selection", async () => {
  const f = makeFake();
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    const text = "x".repeat(70) + "\nsecond line that must survive verbatim";
    c.act({ type: "cycle", step: 1 }); // claude explicit
    assert.equal(c.getView().selected, "claude");
    c.act({ type: "draft", text });
    c.act({ type: "submit" });
    assert.equal(f.sent.length, 1);
    const created = f.sent[0] as Extract<Mutation, { type: "create" }>;
    assert.equal(created.type, "create");
    assert.equal(created.projectId, "p1");
    assert.deepEqual(created.selection, claude);
    assert.ok([...created.title].length <= 60, "create title is the truncated first line only");
    await settle(f, 0, true);
    assert.equal(f.sent.length, 2, "create settling must dispatch exactly the follow-up send");
    const follow = f.sent[1]!;
    assert.deepEqual(follow, {
      type: "send", threadId: created.threadId, text, selection: claude, delivery: "start",
    });
    await settle(f, 0, true);
    assert.equal(f.sent.length, 2, "no retry after success");
  } finally { c.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-8 (strengthened): when the user returns to "new thread" mid-create
// and types a second message, settling create must leave the second text in the
// new slot and put the first text only in the created thread. The original
// chats exploration reads only t1/t2 drafts and never the created draft.
// ---------------------------------------------------------------------------
test("I-controller-8: create settling keeps the second new-slot draft and the created thread's own draft apart", async () => {
  const f = makeFake();
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    c.act({ type: "cycle", step: 1 });
    c.act({ type: "draft", text: "first" });
    c.act({ type: "submit" });
    const created = (f.sent[0] as Extract<Mutation, { type: "create" }>).threadId;
    goto(c, "t1"); // leave(): the creating slot remembers "first"
    c.act({ type: "new" });
    c.act({ type: "draft", text: "second" });
    await settle(f, 0, true); // create resolves; follow-up send now pending
    assert.equal(c.getView().draft, "second", "new slot keeps its own second text");
    // Read the created thread's draft before its send settles.
    f.push({ threads: [...baseData().threads, { id: created, projectId: "p1", title: "made", status: "idle" }] });
    goto(c, created);
    assert.equal(c.getView().draft, "first", "created thread holds only the first text");
    c.act({ type: "new" });
    assert.equal(c.getView().draft, "second", "reading the created thread must not disturb the new slot");
    await settle(f, 0, true);
  } finally { c.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-11 (strengthened): while a queued send is in flight, /plan and a
// request answer must not dispatch, and :stop (interrupt) must dispatch now.
// ---------------------------------------------------------------------------
test("I-controller-11: mode and respond block while a send is in flight, interrupt does not", async () => {
  const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1", requests: [q1] }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    c.act({ type: "draft", text: "hello" });
    c.act({ type: "submit" });
    assert.equal(c.getView().dialog?.title, "Turn running");
    c.act({ type: "choose", id: "queue" });
    assert.deepEqual(f.sent.map((m) => m.type), ["send"]);
    // Mode change while inflight: no dispatch.
    c.act({ type: "draft", text: "/plan" });
    c.act({ type: "submit" });
    assert.deepEqual(f.sent.map((m) => m.type), ["send"], "mode change must not dispatch while inflight");
    assert.equal(c.getView().notice, "Still sending; wait");
    // Interrupt while inflight: dispatched immediately.
    c.act({ type: "draft", text: ":stop" });
    c.act({ type: "submit" });
    assert.deepEqual(f.sent.map((m) => m.type), ["send", "interrupt"]);
    assert.equal(f.pending.filter((p) => p.mutation.type !== "interrupt").length, 1);
    await settle(f, 0, true);
    await settle(f, 0, true);
    assert.deepEqual(f.sent.map((m) => m.type), ["send", "interrupt"], "settling must never auto-retry");
  } finally { c.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-13 (strengthened): every non-stop intent kind disarms, not only
// the four kinds in the original exploration; boundary at 1499/1500 ms.
// ---------------------------------------------------------------------------
test("I-controller-13: choose, submit, cycle, back, help and threads intents all disarm an armed stop", () => {
  const cases: { label: string; prep?: (c: ReturnType<typeof createController>) => void; act: (c: ReturnType<typeof createController>) => void }[] = [
    { label: "choose-no-modal", act: (c) => c.act({ type: "choose", id: "queue" }) },
    { label: "submit-empty", prep: (c) => c.act({ type: "draft", text: "" }), act: (c) => c.act({ type: "submit" }) },
    { label: "cycle", act: (c) => { c.act({ type: "cycle", step: 1 }); } },
    { label: "back-no-modal", act: (c) => c.act({ type: "back" }) },
    { label: "help-opens-modal", act: (c) => c.act({ type: "help" }) },
    { label: "threads-opens-modal", act: (c) => c.act({ type: "threads" }) },
    { label: "new", act: (c) => c.act({ type: "new" }) },
    { label: "actions-opens-modal", act: (c) => c.act({ type: "actions" }) },
  ];
  for (const kase of cases) {
    mock.timers.enable({ apis: ["setTimeout"] });
    const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      goto(c, "t1");
      kase.prep?.(c);
      c.act({ type: "stop" });
      assert.equal(c.getView().notice, "Press Esc again to stop", `${kase.label}: setup must arm`);
      kase.act(c);
      assert.notEqual(c.getView().notice, "Press Esc again to stop", `${kase.label}: intent must disarm`);
      if (c.getView().dialog) c.act({ type: "back" });
      if (kase.label === "new") goto(c, "t1"); // "new" left t1; re-enter it before the stop checks
      const before = f.sent.length;
      c.act({ type: "stop" });
      assert.equal(f.sent.length, before, `${kase.label}: first stop after disarm must re-arm, not interrupt`);
      assert.equal(c.getView().notice, "Press Esc again to stop", `${kase.label}: re-arm warning`);
      c.act({ type: "stop" });
      assert.equal(f.sent.length, before + 1, `${kase.label}: second stop within the window interrupts`);
      assert.deepEqual(f.sent.at(-1), { type: "interrupt", threadId: "t1", runId: "r1" });
    } finally {
      c.dispose();
      mock.timers.reset();
    }
  }
  // Boundary: 1499 ms interrupts, exactly 1500 ms has already disarmed.
  mock.timers.enable({ apis: ["setTimeout"] });
  const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    c.act({ type: "stop" });
    mock.timers.tick(1499);
    c.act({ type: "stop" });
    assert.deepEqual(f.sent, [{ type: "interrupt", threadId: "t1", runId: "r1" }]);
  } finally { c.dispose(); mock.timers.reset(); }
  mock.timers.enable({ apis: ["setTimeout"] });
  const f2 = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
  const c2 = createController(f2.engine, "c:/work/relay/", f2.turns);
  try {
    goto(c2, "t1");
    c2.act({ type: "stop" });
    mock.timers.tick(1500);
    assert.equal(c2.getView().notice, undefined, "warning must clear at 1500 ms");
    c2.act({ type: "stop" });
    assert.equal(f2.sent.length, 0, "stop at/after 1500 ms must re-arm, not interrupt");
  } finally { c2.dispose(); mock.timers.reset(); }
});

// ---------------------------------------------------------------------------
// I-controller-15 (strengthened): the offered-model clause. The selected model
// disappears from its harness (harness still ready with another model) while
// the dialog is open: confirm must block. The original dropHarness mutation
// empties every harness, so the instance-ready clause alone blocks it there.
// ---------------------------------------------------------------------------
test("I-controller-15: confirm blocks when the selected model stops being offered but its harness stays ready", () => {
  const f = makeFake(baseData({
    threadId: "t1", selection: codex, activeRunId: "r1",
    harnesses: [
      { id: "codex", label: "Codex", models: [codex, codexMini] },
      { id: "claude", label: "Claude", models: [claude] },
    ],
  }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    c.act({ type: "draft", text: "msg" });
    c.act({ type: "submit" });
    assert.equal(c.getView().dialog?.title, "Turn running");
    f.push({ harnesses: [{ id: "codex", label: "Codex", models: [codexMini] }, { id: "claude", label: "Claude", models: [claude] }] });
    c.act({ type: "choose", id: "queue" });
    assert.equal(f.sent.length, 0, "model no longer offered must block the confirm");
    assert.equal(c.getView().notice, "Draft or harness changed; press Enter again");
  } finally { c.dispose(); }
});

// I-controller-15 (strengthened): the needsHandoff clause with the selection
// itself unchanged (the I-controller-4 shape, asserted here under I-15).
test("I-controller-15: confirm blocks when needsHandoff flips while the dialog is open and selection is unchanged", () => {
  const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
  let handoff = false;
  f.setHandoffHook(() => handoff);
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    c.act({ type: "draft", text: "msg" });
    c.act({ type: "submit" });
    assert.equal(c.getView().dialog?.title, "Turn running");
    assert.equal(c.getView().dialog?.detail, undefined, "no handoff was promised at open");
    handoff = true;
    f.push({ threadId: "t1", selection: codex, activeRunId: "r1" });
    c.act({ type: "choose", id: "queue" });
    assert.equal(f.sent.length, 0, "a handoff that became necessary must block an unwarned confirm");
    assert.equal(c.getView().notice, "Draft or harness changed; press Enter again");
  } finally { c.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-16 (strengthened): answering while another mutation is in
// flight must neither dispatch nor poison the responded guard; answering
// while disconnected must not reach the engine and must stay answerable.
// ---------------------------------------------------------------------------
test("I-controller-16: respond while inflight or disconnected neither dispatches nor poisons the guard", async () => {
  // Inflight half.
  const f = makeFake(baseData({ threadId: "t1", selection: codex, requests: [q1] }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    c.act({ type: "draft", text: "hello" });
    c.act({ type: "submit" });
    assert.deepEqual(f.sent.map((m) => m.type), ["send"]);
    c.act({ type: "requests" });
    assert.equal(c.getView().dialog?.kind, "decision");
    c.act({ type: "choose", id: "allow" });
    assert.deepEqual(f.sent.map((m) => m.type), ["send"], "no respond may dispatch while inflight");
    assert.equal(c.getView().notice, "Still sending; wait");
    assert.equal(c.getView().pending, 1, "a blocked answer must not mark the request responded");
    await settle(f, 0, true);
    c.act({ type: "requests" });
    c.act({ type: "choose", id: "allow" });
    assert.deepEqual(f.sent.map((m) => m.type), ["send", "respond"], "the same request stays answerable after settling");
  } finally { c.dispose(); }

  // Disconnected half (projection retained, as the real connect emits).
  const f2 = makeFake(baseData({ threadId: "t1", selection: codex, requests: [q1] }));
  const c2 = createController(f2.engine, "c:/work/relay/", f2.turns);
  try {
    goto(c2, "t1");
    f2.push({ threadId: "t1", selection: codex, requests: [q1] }, "disconnected");
    c2.act({ type: "requests" });
    assert.equal(c2.getView().dialog?.title, "Q1");
    c2.act({ type: "choose", id: "allow" });
    await flush();
    assert.equal(f2.sent.length, 0, "dispatch must not reach turns.command/engine while disconnected");
    assert.equal(f2.pending.length, 0);
    assert.equal(c2.getView().pending, 1, "guard must clear again after the failed dispatch");
    assert.match(c2.getView().notice ?? "", /Response failed: Not connected/);
    f2.push({ threadId: "t1", selection: codex, requests: [q1] }, "ready");
    c2.act({ type: "requests" });
    c2.act({ type: "choose", id: "decline" });
    assert.deepEqual(f2.sent, [{ type: "respond", threadId: "t1", requestId: "q1", allow: false }]);
  } finally { c2.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-17 (strengthened): disconnect with the retained projection and
// other-thread updates keep the guard; only the owning thread omitting the
// request, or the RPC rejecting, clears it.
// ---------------------------------------------------------------------------
test("I-controller-17: guard survives other-thread and retained-disconnect updates, clears on RPC rejection", async () => {
  const f = makeFake(baseData({ threadId: "t1", selection: codex, requests: [q1] }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    c.act({ type: "requests" });
    c.act({ type: "choose", id: "allow" });
    assert.deepEqual(f.sent.map((m) => m.type), ["respond"]);
    assert.equal(c.getView().pending, 0);
    // Other thread's projection (which omits q1) must not clear t1's guard.
    f.push({ threadId: "t2", selection: codex, requests: [] });
    f.push({ threadId: "t1", selection: codex, requests: [q1] });
    assert.equal(c.getView().pending, 0, "other-thread omission must not clear the guard");
    // Disconnect retaining the owning projection must not clear it either.
    f.push({ threadId: "t1", selection: codex, requests: [q1] }, "disconnected");
    f.push({ threadId: "t1", selection: codex, requests: [q1] }, "ready");
    assert.equal(c.getView().pending, 0, "retained-projection disconnect must not clear the guard");
    // RPC rejection clears it and the request can be answered again.
    await settle(f, 0, false);
    assert.equal(c.getView().pending, 1, "RPC rejection must clear the guard");
    c.act({ type: "requests" });
    c.act({ type: "choose", id: "allow" });
    assert.deepEqual(f.sent.map((m) => m.type), ["respond", "respond"]);
  } finally { c.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-18 (strengthened): snapshot.error surfaces even when describe()
// throws; ordinary notices survive snapshots and clear on the next act.
// ---------------------------------------------------------------------------
test("I-controller-18: ready snapshot.error surfaces under a describe() throw and notices clear only on act", () => {
  const f = makeFake(baseData({ threadId: "t1", selection: codex, lines: [{ role: "user", text: "ok" }] }));
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    goto(c, "t1");
    let throws = false;
    f.setDescribeHook((_s, d) => { if (throws) throw new Error("bad\nsecret-line"); return d; });
    throws = true;
    f.push({ threadId: "t1", selection: codex, lines: [{ role: "user", text: "ok" }] }, "ready", "Projection 500");
    assert.ok(c.getView().status.includes("Projection 500"), `error must surface, got ${JSON.stringify(c.getView().status)}`);
    assert.deepEqual(c.getView().lines, [], "describe throw falls back to EMPTY");
    assert.equal(c.getView().notice, "Display error: bad");
    throws = false;
    f.push({ threadId: "t1", selection: codex, lines: [{ role: "user", text: "ok" }] }, "ready");
    assert.equal(c.getView().notice, "Display error: bad", "a good snapshot must not clear an existing notice");
    c.act({ type: "draft", text: ":bad" });
    assert.equal(c.getView().notice, undefined, "any act clears the prior notice first");
    c.act({ type: "submit" });
    assert.equal(c.getView().notice, "Not available in Relay yet; nothing was sent");
    f.push({ threadId: "t1", selection: codex }, "ready");
    assert.equal(c.getView().notice, "Not available in Relay yet; nothing was sent", "snapshots preserve notices");
    c.act({ type: "back" });
    assert.equal(c.getView().notice, undefined, "a non-error act clears the notice");
  } finally { c.dispose(); }
});

// ---------------------------------------------------------------------------
// I-controller-19 (strengthened): the startup picker must not replace an open
// modal, opens on the first snapshot after that modal closes, and at most once.
// The original checks only the at-most-once direction after it has opened.
// ---------------------------------------------------------------------------
test("I-controller-19: startup picker waits behind an open modal, then opens once when it closes", () => {
  const f = makeFake(baseData({ projects: [] }));
  const c = createController(f.engine, "D:/nomatch", f.turns);
  try {
    c.act({ type: "help" });
    assert.equal(c.getView().dialog?.title, "Help");
    f.push({ projects: baseData().projects });
    assert.equal(c.getView().dialog?.title, "Help", "projects arriving must not replace an open modal");
    c.act({ type: "back" });
    assert.equal(c.getView().dialog?.title, "Choose project", "closing the modal must bring up the waiting picker");
    c.act({ type: "choose", id: "unknown-id" });
    assert.equal(c.getView().dialog, undefined, "unknown choose closes safely");
    assert.equal(c.getView().project, "no project");
    f.push({ projects: baseData().projects });
    assert.equal(c.getView().dialog, undefined, "startup picker opens at most once");
  } finally { c.dispose(); }

  // Mixed separators inside the path (not only trailing) still match.
  const f2 = makeFake();
  const c2 = createController(f2.engine, "C:\\work/relay\\", f2.turns);
  try {
    assert.equal(c2.getView().project, "relay");
    assert.equal(c2.getView().dialog, undefined);
  } finally { c2.dispose(); }
});

// ---------------------------------------------------------------------------
// I-input-1 (strengthened): capsLock/numLock invariance over ALL contexts and
// the full input token set (original lock phase: 7 contexts x 9 inputs).
// ---------------------------------------------------------------------------
function makeKey(over: Partial<Key>): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false, return: false,
    escape: false, ctrl: false, shift: false, tab: false, backspace: false,
    delete: false, meta: false, super: false, hyper: false, capsLock: false, numLock: false,
    ...over,
  };
}

test("I-input-1: capsLock/numLock never change classification in any context or input", () => {
  const primaries = [
    undefined, "upArrow", "downArrow", "leftArrow", "rightArrow", "pageDown", "pageUp",
    "home", "end", "return", "escape", "tab", "backspace", "delete",
  ] as const;
  const inputs = ["", "a", "Q", "y", "Y", "?", "k", "\n", "👍🏽", "\x1b[31mhi\x07"] as const;
  const contexts: KeyContext[] = [
    { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: false },
    { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: true },
    { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false },
  ];
  for (const dialogKind of [undefined, "picker", "decision", "confirm", "help"] as const) {
    for (const dialogItemCount of [0, 1, 4]) {
      for (const hasFilter of [false, true]) {
        for (const hasDetail of [false, true]) {
          contexts.push({ hasDialog: true, dialogKind, dialogItemCount, hasFilter, hasDetail });
        }
      }
    }
  }
  assert.equal(contexts.length, 63);
  let checked = 0;
  for (const primary of primaries) {
    for (let mods = 0; mods < 128; mods++) {
      const base = makeKey({
        ctrl: Boolean(mods & 1), shift: Boolean(mods & 2), meta: Boolean(mods & 4),
        super: Boolean(mods & 8), hyper: Boolean(mods & 16), eventType: "press",
        ...(primary === undefined ? {} : { [primary]: true }),
      });
      const variants = [
        { ...base, capsLock: true },
        { ...base, numLock: true },
        { ...base, capsLock: true, numLock: true },
      ];
      for (const ctx of contexts) {
        for (const input of inputs) {
          const expected = classifyKey(input, base, ctx);
          for (const variant of variants) {
            checked++;
            assert.deepEqual(classifyKey(input, variant, ctx), expected,
              `lock changed classification for ${JSON.stringify({ input, ctx })}`);
          }
        }
      }
    }
  }
  assert.ok(checked > 3_000_000, String(checked));
});

// ---------------------------------------------------------------------------
// I-input-9 (strengthened): F1/F2 with every modifier value Ink/terminals use
// (shift/meta/ctrl/super/hyper combinations), plus release forms, exactly once
// through the raw classifier and Ink's parser. The original list uses only
// modifier 1 and 5.
// ---------------------------------------------------------------------------
class FakeStdin extends PassThrough {
  isTTY = true;
  rawMode = false;
  setRawMode(flag: boolean) { this.rawMode = flag; return this; }
}
class FakeStdout extends EventEmitter {
  columns = 80; rows = 24; isTTY = true; chunks: string[] = [];
  write(chunk: string | Uint8Array, cb?: () => void): boolean {
    this.chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    if (typeof cb === "function") cb();
    return true;
  }
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test("I-input-9: F1/F2 raw forms with shift/meta/super/hyper modifiers classify once and parse to noop", async () => {
  for (const mod of [0, 1, 2, 3, 4, 5, 6, 9, 17, 25, 99]) {
    assert.equal(classifyRawSequence(`\x1b[1;${mod}P`), "f1", `F1 mod ${mod}`);
    assert.equal(classifyRawSequence(`\x1b[11;${mod}~`), "f1", `F1~ mod ${mod}`);
    assert.equal(classifyRawSequence(`\x1b[1;${mod}Q`), "f2", `F2 mod ${mod}`);
    assert.equal(classifyRawSequence(`\x1b[12;${mod}~`), "f2", `F2~ mod ${mod}`);
    assert.equal(classifyRawSequence(`\x1b[1;${mod}:3P`), null, `F1 release mod ${mod}`);
    assert.equal(classifyRawSequence(`\x1b[12;${mod}:3~`), null, `F2 release mod ${mod}`);
  }
  const captured: { input: string; key: Key }[] = [];
  function Probe() { useInput((input, key) => { captured.push({ input, key }); }); return null; }
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  const inst = render(createElement(Probe), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false, patchConsole: false, interactive: true,
  });
  try {
    await inst.waitUntilRenderFlush();
    const seqs = ["\x1b[1;2P", "\x1b[1;9P", "\x1b[1;17P", "\x1b[11;2~", "\x1b[1;2Q", "\x1b[12;9~"];
    for (const seq of seqs) {
      const before = captured.length;
      stdin.write(seq);
      await wait(30);
      await inst.waitUntilRenderFlush();
      assert.equal(captured.length, before + 1, `${JSON.stringify(seq)} must arrive as exactly one Ink event`);
    }
    const composerCtx: KeyContext = { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: false };
    const dialogCtx: KeyContext = { hasDialog: true, dialogKind: "picker", dialogItemCount: 4, hasFilter: true, hasDetail: false };
    for (const { input, key } of captured) {
      assert.equal(classifyKey(input, key, composerCtx).kind, "noop");
      assert.equal(classifyKey(input, key, dialogCtx).kind, "noop");
      const expectedPlain = !(
        key.eventType === "release" || key.ctrl || key.meta || key.super || key.hyper ||
        key.return || key.escape || key.tab || key.backspace || key.delete ||
        key.upArrow || key.downArrow || key.leftArrow || key.rightArrow ||
        key.pageUp || key.pageDown || key.home || key.end
      );
      assert.equal(isPlainInput(key), expectedPlain);
    }
  } finally { inst.unmount(); }
});

// ---------------------------------------------------------------------------
// I-connection-17: the gate over Schema-valid representatives (passes), and
// and a compact config with neither settings nor sparseSettings is refused.
// ---------------------------------------------------------------------------
test("I-connection-17: undefined current returns defined only for snapshot/compactSnapshot over valid representatives", () => {
  const valid: [string, unknown, boolean][] = [
    ["snapshot", { version: 1, type: "snapshot", config: {} }, true],
    ["compactSnapshot", { version: 1, type: "compactSnapshot", config: { settings: {}, providers: [], environment: { capabilities: {} } } }, true],
    ["keybindingsUpdated", { version: 1, type: "keybindingsUpdated", payload: {} }, false],
    ["providerStatuses", { version: 1, type: "providerStatuses", payload: {} }, false],
    ["providerStatusDeltas", { version: 1, type: "providerStatusDeltas", payload: {} }, false],
    ["settingsUpdated", { version: 1, type: "settingsUpdated", payload: {} }, false],
    ["settingsPatched", { version: 1, type: "settingsPatched", payload: {} }, false],
    ["environmentThemesUpdated", { version: 1, type: "environmentThemesUpdated", payload: {} }, false],
    ["usageLimitSourcesUpdated", { version: 1, type: "usageLimitSourcesUpdated", payload: {} }, false],
    ["hostPressureUpdated", { version: 1, type: "hostPressureUpdated", payload: {} }, false],
    ["discoveryUpdated", { version: 1, type: "discoveryUpdated", payload: {} }, false],
    ["checkStampsUpdated", { version: 1, type: "checkStampsUpdated", payload: {} }, false],
  ];
  for (const [label, event, defined] of valid) {
    const result = applyConfigStreamEvent(undefined, event as unknown as ServerConfigStreamEvent);
    assert.equal(result !== undefined, defined, label);
  }
});

test(
  "I-connection-17: a compact config without any settings, which the schema already rejects, is refused loudly",
  () => {
    const event = {
      version: 1, type: "compactSnapshot",
      config: { providers: [], environment: { capabilities: {} } },
    } as unknown as ServerConfigStreamEvent;
    assert.throws(() => applyConfigStreamEvent(undefined, event), /must include settings/);
  },
);
