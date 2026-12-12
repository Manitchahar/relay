import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { ModelSelection, OrchestrationV2Command } from "@t3tools/contracts";
import type { Controller, Data, Engine, Harness, Intent, Mutation, RequestCard, Snapshot, View } from "../../src/api.ts";
import { createController, type Turns } from "../../src/controller.ts";
import { command, localAction, needsHandoff } from "../../src/turns.ts";
import { explore, words, type Explored } from "./model.ts";

const codex = { instanceId: "codex", model: "gpt" } as unknown as ModelSelection;
const codexMini = { instanceId: "codex", model: "gpt-mini" } as unknown as ModelSelection;
const claude = { instanceId: "claude", model: "opus" } as unknown as ModelSelection;

const baseData = (over: Partial<Data> = {}): Data => ({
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
    { id: "claude", label: "Claude", models: [claude], usage: "40%" },
  ],
  lines: [],
  requests: [],
  plan: false,
  canSteer: true,
  limited: false,
  ...over,
});

interface PendingDispatch {
  mutation: Mutation;
  resolve(): void;
  reject(e: Error): void;
}

function makeFake(
  initData: Data = baseData(),
  initConn: Snapshot["connection"] = "ready",
  initHasPayload = true,
) {
  const sent: Mutation[] = [];
  const commands: OrchestrationV2Command[] = [];
  const selects: (string | null)[] = [];
  const pending: PendingDispatch[] = [];
  let defaultSel: ModelSelection | undefined;
  let describeHook: ((s: Snapshot, d: Data) => Data) | undefined;
  let handoffHook: ((s: Snapshot, to: ModelSelection) => boolean) | undefined;
  let selectHook: ((id: string | null) => void) | undefined;
  let listener: (s: Snapshot) => void = () => {};
  let snap = (initHasPayload
    ? { connection: initConn, shell: {}, data: initData }
    : { connection: initConn }) as unknown as Snapshot;

  const engine: Engine = {
    subscribe(l) {
      listener = l;
      l(snap);
      return () => { listener = () => {}; };
    },
    select(id) {
      selects.push(id);
      selectHook?.(id);
    },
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
    command: (m) => {
      sent.push(m);
      return command(m);
    },
    localAction,
    needsHandoff: (s, to) => {
      if (handoffHook) return handoffHook(s, to);
      const d = (s as unknown as { data?: Data }).data;
      return !!d?.selection && d.selection.instanceId !== to.instanceId;
    },
    defaultSelection: () => defaultSel,
  };

  const push = (
    d: { [K in keyof Data]?: Data[K] | undefined } | null,
    conn: Snapshot["connection"] = "ready",
    error?: string,
  ) => {
    const prev = (snap as unknown as { data?: Data }).data ?? initData;
    snap = (d === null
      ? { connection: conn, ...(error === undefined ? {} : { error }) }
      : { connection: conn, ...(error === undefined ? {} : { error }), shell: {}, data: { ...prev, ...d } }
    ) as unknown as Snapshot;
    listener(snap);
  };

  return {
    engine,
    turns,
    sent,
    commands,
    selects,
    pending,
    push,
    setDefault: (sel: ModelSelection | undefined) => { defaultSel = sel; },
    setDescribeHook: (fn: ((s: Snapshot, d: Data) => Data) | undefined) => { describeHook = fn; },
    setHandoffHook: (fn: ((s: Snapshot, to: ModelSelection) => boolean) | undefined) => { handoffHook = fn; },
    setSelectHook: (fn: ((id: string | null) => void) | undefined) => { selectHook = fn; },
  };
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

const settle = async (f: ReturnType<typeof makeFake>, idx: number, ok: boolean, err = new Error("boom\nsecret")) => {
  const [item] = f.pending.splice(idx, 1);
  if (!item) return undefined;
  if (ok) item.resolve();
  else item.reject(err);
  await flush();
  return item.mutation;
};

/** Async BFS matching model.ts explore semantics for Promise-settling transitions. */
async function asyncExplore<S, A>(model: {
  initial: readonly S[];
  actions: (state: S) => readonly A[];
  step: (state: S, action: A) => Promise<S>;
  key: (state: S) => string;
  check: (state: S, via?: { from: S; action: A }) => void | Promise<void>;
  maxDepth?: number;
  maxStates?: number;
  show?: (action: A) => string;
}): Promise<Explored> {
  const { actions, step, key, check, maxDepth = Infinity, maxStates = 1_000_000 } = model;
  const show = model.show ?? ((action: A) => JSON.stringify(action));
  type Node = { state: S; parent?: Node; action?: A };
  const trace = (node: Node | undefined): string => {
    const path: string[] = [];
    for (let at = node; at?.parent; at = at.parent) path.unshift(show(at.action as A));
    return path.length === 0 ? "(initial state)" : path.join(" -> ");
  };
  const guard = async (node: Node, run: () => void | Promise<void>): Promise<void> => {
    try { await run(); } catch (cause) {
      const why = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`counterexample: ${trace(node)}\n${why}`, { cause });
    }
  };
  const seen = new Set<string>();
  let frontier: Node[] = [];
  let steps = 0;
  let depth = 0;
  const visit = (node: Node, next: Node[]): void => {
    const id = key(node.state);
    if (seen.has(id)) return;
    if (seen.size >= maxStates) throw new Error(`more than ${maxStates} states; space not bounded`);
    seen.add(id);
    next.push(node);
  };
  for (const state of model.initial) {
    const node: Node = { state };
    await guard(node, () => check(state));
    visit(node, frontier);
  }
  if (frontier.length === 0) throw new Error("no initial state");
  while (frontier.length > 0 && depth < maxDepth) {
    const next: Node[] = [];
    for (const parent of frontier) {
      for (const action of actions(parent.state)) {
        steps += 1;
        const node: Node = { state: parent.state, parent, action };
        await guard(node, async () => {
          node.state = await step(parent.state, action);
          await check(node.state, { from: parent.state, action });
        });
        visit(node, next);
      }
    }
    frontier = next;
    if (next.length > 0) depth += 1;
  }
  return { states: seen.size, steps, depth, closed: frontier.every((node) => actions(node.state).length === 0) };
}

function unhandledGuard<T>(fn: () => Promise<T>): Promise<T>;
function unhandledGuard<T>(fn: () => T): T;
function unhandledGuard<T>(fn: () => T | Promise<T>): Promise<T> | T {
  const errors: unknown[] = [];
  const onUnhandled = (e: unknown) => { errors.push(e); };
  process.on("unhandledRejection", onUnhandled);
  const done = (v: T) => {
    process.off("unhandledRejection", onUnhandled);
    assert.deepEqual(errors, [], "expected zero unhandled rejections");
    return v;
  };
  try {
    const res = fn();
    if (res instanceof Promise) return res.then(done, (e) => { process.off("unhandledRejection", onUnhandled); throw e; });
    return done(res);
  } catch (e) {
    process.off("unhandledRejection", onUnhandled);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// I-controller-1: Pre-ready and post-dispose public API safety & frozen view
// ---------------------------------------------------------------------------

test("I-controller-1: all public methods are safe before ready and after dispose with frozen view", () => {
  type Act =
    | { k: "ready" }
    | { k: "drop" }
    | { k: "act"; intent: Intent }
    | { k: "switch"; id: string }
    | { k: "sub" }
    | { k: "unsub" }
    | { k: "quitSub" }
    | { k: "quitUnsub" }
    | { k: "dispose" }
    | { k: "tick" };

  interface State {
    trace: readonly Act[];
    conn: Snapshot["connection"];
    hasPayload: boolean;
    disposed: boolean;
    modal: string | undefined;
    draft: string;
    notice: string | undefined;
    sub: boolean;
    quitSub: boolean;
    armed: boolean;
    project: string;
    lastDispatches: number;
    lastSelects: number;
    lastViewChangeOnDispose: boolean;
    lastSubCallsAfterDispose: number;
    lastQuitCallsAfterDispose: number;
    viewStable: boolean;
  }

  const intents: Intent[] = [
    { type: "draft", text: "hi" },
    { type: "cycle", step: 1 },
    { type: "submit" },
    { type: "back" },
    { type: "choose", id: "p1" },
    { type: "threads" },
    { type: "actions" },
    { type: "stop" },
    { type: "new" },
    { type: "requests" },
    { type: "quit" },
    { type: "help" },
  ];

  const allActs: Act[] = [
    { k: "ready" },
    { k: "drop" },
    ...intents.map((intent): Act => ({ k: "act", intent })),
    { k: "sub" },
    { k: "unsub" },
    { k: "quitSub" },
    { k: "quitUnsub" },
    { k: "dispose" },
    { k: "tick" },
  ];

  const replay = (trace: readonly Act[]): State => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const f = makeFake(baseData(), "connecting", false);
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    let subCalls = 0;
    let quitCalls = 0;
    let unsub: (() => void) | undefined;
    let unquit: (() => void) | undefined;
    let disposed = false;
    let conn: Snapshot["connection"] = "connecting";
    let hasPayload = false;
    let armed = false;
    let viewAtDispose: View | undefined;
    let lastDispatches = 0;
    let lastSelects = 0;
    let lastSubCallsAfterDispose = 0;
    let lastQuitCallsAfterDispose = 0;
    let lastViewChangeOnDispose = false;
    let viewStable = true;

    const runOne = (a: Act) => {
      const sentBefore = f.sent.length;
      const selBefore = f.selects.length;
      const subBefore = subCalls;
      const quitBefore = quitCalls;
      const viewBefore = c.getView();
      assert.equal(c.getView(), viewBefore, "getView() must keep identity");

      switch (a.k) {
        case "ready":
          conn = "ready";
          hasPayload = true;
          f.push(baseData(), "ready");
          break;
        case "drop":
          conn = "disconnected";
          hasPayload = false;
          f.push(null, "disconnected", "lost");
          break;
        case "act":
          c.act(a.intent);
          if (a.intent.type !== "stop") armed = false;
          if (!disposed && c.getView().notice === "Press Esc again to stop") armed = true;
          break;
        case "switch":
          c.act({ type: "threads" });
          c.act({ type: "choose", id: a.id });
          armed = false;
          break;
        case "sub":
          if (!unsub) unsub = c.subscribe(() => { subCalls++; });
          break;
        case "unsub":
          unsub?.();
          unsub = undefined;
          break;
        case "quitSub":
          if (!unquit) unquit = c.onQuit(() => { quitCalls++; });
          break;
        case "quitUnsub":
          unquit?.();
          unquit = undefined;
          break;
        case "dispose":
          if (!disposed) viewAtDispose = c.getView();
          c.dispose();
          disposed = true;
          break;
        case "tick":
          mock.timers.tick(1500);
          armed = false;
          break;
      }
      lastDispatches = f.sent.length - sentBefore;
      lastSelects = f.selects.length - selBefore;
      if (disposed) {
        lastSubCallsAfterDispose = subCalls - subBefore;
        lastQuitCallsAfterDispose = quitCalls - quitBefore;
        lastViewChangeOnDispose = viewAtDispose !== undefined && c.getView() !== viewAtDispose;
      }
      if (a.k === "sub" || a.k === "unsub" || a.k === "quitSub" || a.k === "quitUnsub") {
        if (c.getView() !== viewBefore) viewStable = false;
      }
    };

    try {
      for (const a of trace) runOne(a);
      const v = c.getView();
      assert.equal(c.getView(), v);
      return {
        trace,
        conn,
        hasPayload,
        disposed,
        modal: v.dialog?.title,
        draft: v.draft,
        notice: v.notice,
        sub: !!unsub,
        quitSub: !!unquit,
        armed,
        project: v.project,
        lastDispatches,
        lastSelects,
        lastViewChangeOnDispose,
        lastSubCallsAfterDispose,
        lastQuitCallsAfterDispose,
        viewStable,
      };
    } finally {
      c.dispose();
      mock.timers.reset();
    }
  };

  const res = unhandledGuard(() => explore<State, Act>({
    initial: [replay([])],
    actions: (s) => {
      if (s.disposed) return [{ k: "act", intent: { type: "submit" } }, { k: "act", intent: { type: "quit" } }, { k: "switch", id: "t1" }, { k: "ready" }, { k: "sub" }, { k: "dispose" }, { k: "tick" }];
      if (s.conn === "connecting") return allActs;
      // After reaching ready once, restrict to transitions testing drop/dispose/act/sub
      return [{ k: "drop" }, { k: "act", intent: { type: "draft", text: "hi" } }, { k: "act", intent: { type: "submit" } }, { k: "act", intent: { type: "quit" } }, { k: "switch", id: "t1" }, { k: "dispose" }];
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.conn, s.hasPayload, s.disposed, s.modal, s.draft, s.notice, s.sub, s.quitSub, s.armed, s.project]),
    check: (s, via) => {
      assert.equal(s.viewStable, true, "subscribe/onQuit must not mutate view identity");
      if (via?.from.conn !== "ready") {
        assert.equal(s.lastDispatches, 0, "must never dispatch when connection !== ready");
      }
      if (via?.from.disposed) {
        assert.equal(s.lastDispatches, 0, "must never dispatch after dispose");
        assert.equal(s.lastSelects, 0, "must never select after dispose");
        assert.equal(s.lastSubCallsAfterDispose, 0, "must never notify after dispose");
        assert.equal(s.lastQuitCallsAfterDispose, 0, "must never call onQuit after dispose");
        assert.equal(s.lastViewChangeOnDispose, false, "getView identity must freeze after dispose");
      }
    },
    maxStates: 20_000,
  }));
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

// ---------------------------------------------------------------------------
// I-controller-2: View purity and thread-projection isolation across all fields
// ---------------------------------------------------------------------------

test("I-controller-2: view isolates every projection field when data.threadId !== threadId", () => {
  type Act =
    | { k: "switch"; tid: string | undefined }
    | { k: "push"; tid: string | undefined; active: boolean; reqs: 0 | 1 | 2; plan: boolean; rec: boolean; lim: boolean; err: boolean; throws: boolean; conn: Snapshot["connection"] }
    | { k: "cycle" }
    | { k: "respond" }
    | { k: "stop" };

  interface State {
    trace: readonly Act[];
    uiThread: string | undefined;
    projThread: string | undefined;
    conn: Snapshot["connection"];
    projActive: boolean;
    projReqs: 0 | 1 | 2;
    projPlan: boolean;
    projRec: boolean;
    projLim: boolean;
    projErr: boolean;
    describeThrows: boolean;
    explicitKeys: string;
    responded: string;
    inflight: boolean;
    stopping: string | undefined;
    notice: string | undefined;
    modal: string | undefined;
    view: View;
  }

  const reqsFor = (tid: string | undefined, count: 0 | 1 | 2): RequestCard[] => {
    if (!tid || count === 0) return [];
    const out: RequestCard[] = [{ id: `${tid}-q1`, title: "Run?", detail: "cmd", canDecide: true }];
    if (count === 2) out.push({ id: `${tid}-q2`, title: "View", detail: "info", canDecide: false });
    return out;
  };

  const replay = (trace: readonly Act[]): State => {
    const f = makeFake(baseData());
    let uiThread: string | undefined;
    let projThread: string | undefined;
    let conn: Snapshot["connection"] = "ready";
    let projActive = false;
    let projReqs: 0 | 1 | 2 = 0;
    let projPlan = false;
    let projRec = false;
    let projLim = false;
    let projErr = false;
    let describeThrows = false;
    const explicit = new Map<string, string>();
    const responded: string[] = [];

    f.setDescribeHook((_s, d) => {
      if (describeThrows) throw new Error("bad snapshot\nsecret");
      return d;
    });

    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      for (const a of trace) {
        if (a.k === "switch") {
          c.act({ type: "threads" });
          c.act({ type: "choose", id: a.tid ?? "\0new" });
          const dk = c.getView().draftKey;
          uiThread = dk?.startsWith("new:") ? undefined : dk;
        } else if (a.k === "push") {
          projThread = a.tid;
          conn = a.conn;
          projActive = a.active;
          projReqs = a.reqs;
          projPlan = a.plan;
          projRec = a.rec;
          projLim = a.lim;
          projErr = a.err;
          describeThrows = a.throws;
          f.push(
            {
              threadId: a.tid,
              selection: a.tid ? codex : undefined,
              lines: a.tid ? [{ role: "assistant", text: `line:${a.tid}` }] : [],
              requests: reqsFor(a.tid, a.reqs),
              plan: a.plan,
              activeRunId: a.tid && a.active ? `run-${a.tid}` : undefined,
              recovery: a.tid && a.rec ? "retrying" : undefined,
              limited: a.tid ? a.lim : false,
              mode: a.tid ? (a.plan ? "plan" : "default") : undefined,
            },
            a.conn,
            a.err ? "err" : undefined,
          );
        } else if (a.k === "cycle") {
          c.act({ type: "cycle", step: 1 });
          const v = c.getView();
          if (v.selected) explicit.set(v.draftKey ?? "", v.selected);
        } else if (a.k === "respond") {
          c.act({ type: "requests" });
          const d = c.getView().dialog;
          if (d?.kind === "decision" && d.items.some((i) => i.id === "allow")) {
            c.act({ type: "choose", id: "allow" });
            responded.push(d.title);
          } else if (d) {
            c.act({ type: "back" });
          }
        } else if (a.k === "stop") {
          c.act({ type: "draft", text: ":stop" });
          c.act({ type: "submit" });
        }
      }
      const view = c.getView();
      assert.equal(c.getView(), view, "getView identity must be stable");
      return {
        trace,
        uiThread,
        projThread,
        conn,
        projActive,
        projReqs,
        projPlan,
        projRec,
        projLim,
        projErr,
        describeThrows,
        explicitKeys: [...explicit.entries()].sort().map(([k, v]) => `${k}=${v}`).join(","),
        responded: responded.join(","),
        inflight: f.pending.some((p) => p.mutation.type !== "interrupt"),
        stopping: f.sent.filter((m) => m.type === "interrupt").map((m) => (m as Extract<Mutation, { type: "interrupt" }>).runId).at(-1),
        notice: view.notice,
        modal: view.dialog?.title,
        view,
      };
    } finally {
      c.dispose();
    }
  };

  const res = explore<State, Act>({
    initial: [replay([])],
    actions: (s) => [
      { k: "switch", tid: undefined },
      { k: "switch", tid: "t1" },
      { k: "switch", tid: "t2" },
      { k: "push", tid: "t1", active: true, reqs: 2, plan: true, rec: true, lim: true, err: false, throws: false, conn: "ready" },
      { k: "push", tid: "t2", active: false, reqs: 1, plan: false, rec: false, lim: false, err: true, throws: false, conn: "ready" },
      { k: "push", tid: "t1", active: false, reqs: 0, plan: false, rec: false, lim: false, err: false, throws: true, conn: "disconnected" },
      ...(s.uiThread === "t1" ? [{ k: "cycle" } as Act] : []),
      ...(s.uiThread === "t2" && s.projThread === "t2" && !s.responded ? [{ k: "respond" } as Act] : []),
      ...(s.uiThread === "t1" && s.projThread === "t1" && s.projActive && !s.stopping ? [{ k: "stop" } as Act] : []),
    ],
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([
      s.uiThread, s.projThread, s.conn, s.projActive, s.projReqs, s.projPlan,
      s.projRec, s.projLim, s.projErr, s.describeThrows, s.explicitKeys,
      s.responded, s.stopping, s.inflight,
    ]),
    check: (s) => {
      const v = s.view;
      const matched = !s.describeThrows && s.uiThread !== undefined && s.projThread === s.uiThread;
      if (!matched) {
        assert.deepEqual(v.lines, [], "unmatched projection must hide lines");
        assert.equal(v.pending, 0, "unmatched projection must hide pending");
        assert.equal(v.mode, "default", "unmatched projection must not leak plan/mode");
        assert.equal(v.busy, s.inflight, "unmatched projection must not leak remote activeRunId");
        assert.ok(!v.status.includes("running") && !v.status.includes("stopping") && !v.status.includes("recovering") && !v.status.includes("request") && !v.status.includes("limit reached"));
        if (s.uiThread !== undefined && !s.explicitKeys.includes(`${s.uiThread}=`)) {
          assert.equal(v.selected, undefined, "unloaded thread without explicit pick must not guess harness");
          assert.equal(v.model, undefined);
        }
      } else {
        assert.equal(v.lines.length, 1);
        assert.equal(v.lines[0]!.text, `line:${s.uiThread}`);
        assert.equal(v.mode, s.projPlan ? "plan" : "default");
        assert.equal(v.busy, s.inflight || s.projActive);
      }
    },
    maxStates: 20_000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

// ---------------------------------------------------------------------------
// I-controller-3: Direct-send fidelity (view matches create/send mutations)
// ---------------------------------------------------------------------------

test("I-controller-3: direct Enter sends exact view draft, harness, model, and thread/project", async () => {
  type Act =
    | { k: "draft"; text: string }
    | { k: "cycle" }
    | { k: "switch"; tid: undefined | "t1" }
    | { k: "push"; conn: Snapshot["connection"]; projTid: undefined | "t1"; rec: boolean; codexReady: boolean; claudeReady: boolean }
    | { k: "submit" }
    | { k: "settle"; ok: boolean };

  interface State {
    trace: readonly Act[];
    uiThread: undefined | "t1" | "created";
    projThread: undefined | "t1" | "created";
    conn: Snapshot["connection"];
    rec: boolean;
    codexReady: boolean;
    claudeReady: boolean;
    drafts: string;
    sels: string;
    inflight: string;
    createEpochSame: boolean;
    notice: string | undefined;
    deltaSent: Mutation[];
    viewBefore: View | undefined;
    viewAfter: View;
  }

  const buildHarnesses = (codexReady: boolean, claudeReady: boolean): Harness[] => [
    { id: "codex", label: "Codex", models: codexReady ? [codex] : [] },
    { id: "claude", label: "Claude", models: claudeReady ? [claude] : [] },
  ];

  const replay = async (trace: readonly Act[]): Promise<State> => {
    const f = makeFake(baseData({ harnesses: buildHarnesses(true, true) }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    let createdId: string | undefined;
    let uiThread: undefined | "t1" | "created";
    let projThread: undefined | "t1" | "created";
    let conn: Snapshot["connection"] = "ready";
    let rec = false;
    let codexReady = true;
    let claudeReady = true;
    let createEpochSame = false;
    const canon = (id: string | undefined) => (id && id === createdId ? "created" : id);
    const actual = (id: undefined | "t1" | "created") => (id === "created" ? createdId : id);

    let viewBefore: View | undefined;
    let sentBefore = 0;

    try {
      for (let idx = 0; idx < trace.length; idx++) {
        const a = trace[idx]!;
        if (idx === trace.length - 1) {
          viewBefore = c.getView();
          sentBefore = f.sent.length;
        }
        switch (a.k) {
          case "draft":
            c.act({ type: "draft", text: a.text });
            break;
          case "cycle":
            c.act({ type: "cycle", step: 1 });
            break;
          case "switch": {
            if (c.getView().dialog) c.act({ type: "back" });
            const prevDk = c.getView().draftKey;
            c.act({ type: "threads" });
            c.act({ type: "choose", id: a.tid ?? "\0new" });
            uiThread = c.getView().draftKey?.startsWith("new:") ? undefined : canon(c.getView().draftKey) as "t1" | "created";
            if (c.getView().draftKey !== prevDk) createEpochSame = false;
            break;
          }
          case "push":
            conn = a.conn;
            projThread = a.projTid;
            rec = a.rec;
            codexReady = a.codexReady;
            claudeReady = a.claudeReady;
            f.push(
              {
                harnesses: buildHarnesses(codexReady, claudeReady),
                threadId: actual(projThread),
                selection: projThread ? codex : undefined,
                recovery: rec ? "later" : undefined,
              },
              conn,
            );
            break;
          case "submit": {
            c.act({ type: "submit" });
            if (c.getView().dialog?.kind === "confirm") c.act({ type: "choose", id: "send" });
            const last = f.sent.at(-1);
            if (last?.type === "create") { createdId = last.threadId; createEpochSame = true; }
            break;
          }
          case "settle": {
            const mut = await settle(f, 0, a.ok);
            if (mut?.type === "create") createEpochSame = false;
            if (a.ok && mut?.type === "create") {
              createdId = mut.threadId;
              if (c.getView().draftKey === createdId) uiThread = "created";
            }
            break;
          }
        }
      }
      const viewAfter = c.getView();
      const deltaSent = f.sent.slice(sentBefore);
      const dk = viewAfter.draftKey;
      uiThread = dk?.startsWith("new:") ? undefined : (dk === createdId ? "created" : "t1");
      // Snapshot drafts and selections for all keys for a sound state key.
      const readKey = (tid: undefined | "t1") => {
        c.act({ type: "threads" });
        c.act({ type: "choose", id: tid ?? "\0new" });
        const v = c.getView();
        return { d: v.draft, s: `${v.selected ?? ""}:${v.model ?? ""}` };
      };
      const kNew = readKey(undefined);
      const kT1 = readKey("t1");
      readKey(uiThread === "t1" ? "t1" : undefined);
      return {
        trace,
        uiThread,
        projThread,
        conn,
        rec,
        codexReady,
        claudeReady,
        drafts: `${kNew.d}|${kT1.d}`,
        sels: `${kNew.s}|${kT1.s}`,
        inflight: f.pending.map((p) => `${p.mutation.type}:${canon(p.mutation.threadId)}:${p.mutation.type === "send" ? p.mutation.selection.instanceId : ""}`).join(","),
        createEpochSame,
        notice: viewAfter.notice,
        deltaSent,
        viewBefore,
        viewAfter,
      };
    } finally {
      c.dispose();
    }
  };

  const res = await asyncExplore<State, Act>({
    initial: [await replay([])],
    actions: (s) => {
      if (s.uiThread === "created") return [];
      const acts: Act[] = [
        { k: "draft", text: "hi" },
        { k: "cycle" },
        { k: "switch", tid: undefined },
        { k: "switch", tid: "t1" },
        { k: "push", conn: "ready", projTid: "t1", rec: false, codexReady: true, claudeReady: true },
        { k: "push", conn: "ready", projTid: "t1", rec: true, codexReady: false, claudeReady: true },
        { k: "push", conn: "disconnected", projTid: undefined, rec: false, codexReady: true, claudeReady: true },
        { k: "submit" },
      ];
      if (s.inflight) acts.push({ k: "settle", ok: true }, { k: "settle", ok: false });
      return acts;
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.uiThread, s.projThread, s.conn, s.rec, s.codexReady, s.claudeReady, s.drafts, s.sels, s.inflight, s.createEpochSame]),
    check: (s, via) => {
      if (!via) return;
      if (via.action.k === "submit" && s.deltaSent.length > 0) {
        const vb = s.viewBefore!;
        assert.equal(s.deltaSent.length, 1);
        const mut = s.deltaSent[0]!;
        assert.ok(mut.type === "create" || mut.type === "send");
        assert.equal(s.conn, "ready");
        assert.equal(s.uiThread === s.projThread && s.rec, false);
        assert.deepEqual(mut.selection, { instanceId: vb.selected, model: vb.model });
        if (mut.type === "create") {
          assert.equal(vb.draftKey, "new:p1");
          assert.equal(mut.projectId, "p1");
          assert.ok(mut.title.length > 0 && [...mut.title].length <= 60);
        } else {
          assert.equal(mut.threadId, vb.draftKey);
          assert.equal(mut.text, vb.draft);
          assert.equal(mut.delivery, "start");
        }
      }
      if (via.action.k === "settle" && via.action.ok && s.deltaSent.length > 0) {
        const mut = s.deltaSent[0]!;
        assert.equal(mut.type, "send");
        assert.equal(mut.delivery, "start");
      }
      if (via.action.k === "settle" && !via.action.ok) {
        assert.equal(s.deltaSent.length, 0, "failure must never retry");
      }
    },
    maxStates: 25_000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

// ---------------------------------------------------------------------------
// I-controller-4: still() misses needsHandoff flipping while "Turn running" is open
// ---------------------------------------------------------------------------

test(
  "I-controller-4: Turn running confirm blocks when needsHandoff becomes true while dialog is open",
  () => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
    let visibleTurnItems: unknown[] = [];
    const proj = () => ({ visibleTurnItems, runs: [], thread: { modelSelection: codex } });
    f.setHandoffHook((_s, to) => needsHandoff({ projection: proj() } as never, to));

    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      c.act({ type: "draft", text: "/model" });
      c.act({ type: "submit" });
      c.act({ type: "choose", id: "claude\0opus" });
      c.act({ type: "draft", text: "go" });
      c.act({ type: "submit" });

      const dlg = c.getView().dialog!;
      assert.equal(dlg.title, "Turn running");
      assert.equal(dlg.detail, undefined, "no handoff warning was shown when dialog opened");

      // While dialog is open, first visible turn item arrives -> real needsHandoff() becomes true.
      visibleTurnItems = [{ position: 0, item: { type: "user_message", messageId: "m1", text: "hi" } }];
      f.push({ activeRunId: "r1", selection: codex });

      c.act({ type: "choose", id: "queue" });
      assert.equal(f.sent.length, 0, "must not dispatch unwarned handoff after needsHandoff flipped to true");
    } finally {
      c.dispose();
    }
  },
);

// ---------------------------------------------------------------------------
// I-controller-5: still() rejects unchanged custom/legacy model on confirm
// ---------------------------------------------------------------------------

test(
  "I-controller-5: confirming an unchanged busy/handoff dialog succeeds whenever submit() allowed opening it",
  () => {
    const legacy = { instanceId: "codex", model: "legacy-gpt" } as unknown as ModelSelection;
    const f = makeFake(baseData({ threadId: "t1", selection: legacy, activeRunId: "r1" }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      c.act({ type: "draft", text: "hi" });
      c.act({ type: "submit" });
      assert.equal(c.getView().dialog?.title, "Turn running");

      // Zero intervening state changes before confirming focused queue choice.
      c.act({ type: "choose", id: "queue" });
      assert.equal(f.sent.length, 1, `expected unchanged confirm to send, got notice=${JSON.stringify(c.getView().notice)}`);
    } finally {
      c.dispose();
    }
  },
);

// ---------------------------------------------------------------------------
// I-controller-6: limited thread allows alternate model on same limited harness
// ---------------------------------------------------------------------------

test("I-controller-6: the status and the send agree about a limit, for every harness, model and limit", () => {
  // A limit can cover one model only (T3's usage windows have `modelIds`), so a thread that ran out on one
  // model may go on with another one of the same harness, and the status must not claim otherwise.
  for (const picked of [codex, codexMini, claude]) for (const threadLimited of [false, true]) for (const harnessLimited of [false, true]) {
    const f = makeFake(baseData({
      threadId: "t1", selection: codex, limited: threadLimited,
      harnesses: [
        { id: "codex", label: "Codex", models: [codex, codexMini], ...(harnessLimited ? { limited: true } : {}) },
        { id: "claude", label: "Claude", models: [claude] },
      ],
    }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    const label = JSON.stringify({ picked, threadLimited, harnessLimited });
    try {
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      c.act({ type: "draft", text: "/model" });
      c.act({ type: "submit" });
      c.act({ type: "choose", id: `${picked.instanceId}\0${picked.model}` });
      const sameModel = picked === codex;
      const warned = / limit reached/.test(c.getView().status);
      assert.equal(warned, (threadLimited && sameModel) || (harnessLimited && picked.instanceId === codex.instanceId), label);
      c.act({ type: "draft", text: "go" });
      c.act({ type: "submit" });
      if (c.getView().dialog) c.act({ type: "choose", id: "send" });
      const blocked = f.sent.length === 0;
      assert.equal(blocked, threadLimited && sameModel, label);
      if (blocked) assert.ok(warned, `${label}: a blocked send must have been announced`);
    } finally {
      c.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// I-controller-7: /model bypasses inflight/activeRunId harness lock
// ---------------------------------------------------------------------------

test(
  "I-controller-7: /model respects the same inflight and running-turn lock as Tab",
  () => {
    const f = makeFake();
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "draft", text: "hi" });
      c.act({ type: "submit" });
      assert.equal(c.getView().status, "sending");
      assert.equal(c.getView().selected, "codex");

      c.act({ type: "draft", text: "/model" });
      c.act({ type: "submit" });
      c.act({ type: "choose", id: "claude\0opus" });
      assert.equal(c.getView().selected, "codex", "harness must stay locked while create/send is in flight");
    } finally {
      c.dispose();
    }
  },
);

// ---------------------------------------------------------------------------
// I-controller-8: Draft and selection isolation with identical titles and text
// ---------------------------------------------------------------------------

test("I-controller-8: identical titles and identical drafts across chats and projects stay isolated", async () => {
  type Loc = "t1" | "t2";
  type Act =
    | { k: "go"; loc: Loc }
    | { k: "draft"; text: string }
    | { k: "cycle" }
    | { k: "submit" }
    | { k: "settle"; ok: boolean };

  interface State {
    trace: readonly Act[];
    loc: Loc;
    drafts: Record<Loc, string>;
    sels: Record<Loc, string>;
    inflightLoc: Loc | undefined;
    draftKey: string;
  }

  const identicalData = (): Data => ({
    projects: [
      { id: "p1", title: "same", path: "C:\\work\\relay" },
      { id: "p2", title: "same", path: "C:\\work\\other" },
    ],
    threads: [
      { id: "t1", projectId: "p1", title: "same", status: "idle" },
      { id: "t2", projectId: "p1", title: "same", status: "idle" },
    ],
    harnesses: [
      { id: "codex", label: "Codex", models: [codex] },
      { id: "claude", label: "Claude", models: [claude] },
    ],
    lines: [],
    requests: [],
    plan: false,
    canSteer: true,
    limited: false,
  });

  const replay = async (trace: readonly Act[]): Promise<State> => {
    const f = makeFake(identicalData());
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    let loc: Loc = "t1";
    const goTo = (target: Loc) => {
      if (c.getView().dialog) c.act({ type: "back" });
      c.act({ type: "threads" });
      c.act({ type: "choose", id: target });
      f.push({ threadId: target, selection: codex });
      loc = target;
    };
    goTo("t1");
    const readAll = (): { drafts: Record<Loc, string>; sels: Record<Loc, string> } => {
      const saved = loc;
      goTo("t1");
      const v1 = c.getView();
      goTo("t2");
      const v2 = c.getView();
      goTo(saved);
      return {
        drafts: { t1: v1.draft, t2: v2.draft },
        sels: { t1: v1.selected ?? "", t2: v2.selected ?? "" },
      };
    };

    try {
      for (const a of trace) {
        if (a.k === "go") goTo(a.loc);
        else if (a.k === "draft") c.act({ type: "draft", text: a.text });
        else if (a.k === "cycle") c.act({ type: "cycle", step: 1 });
        else if (a.k === "submit") {
          c.act({ type: "submit" });
          if (c.getView().dialog?.kind === "confirm") c.act({ type: "choose", id: "send" });
        } else if (a.k === "settle") {
          await settle(f, 0, a.ok);
        }
      }
      const v = c.getView();
      const inflightLoc = f.pending[0] ? loc : undefined;
      const { drafts, sels } = readAll();
      return { trace, loc, drafts, sels, inflightLoc, draftKey: v.draftKey! };
    } finally {
      c.dispose();
    }
  };

  const res = await asyncExplore<State, Act>({
    initial: [await replay([])],
    actions: (s) => {
      const acts: Act[] = [
        { k: "go", loc: "t1" },
        { k: "go", loc: "t2" },
        { k: "draft", text: "same" },
        { k: "draft", text: ":usage" },
        { k: "cycle" },
        { k: "submit" },
      ];
      if (s.inflightLoc) acts.push({ k: "settle", ok: true }, { k: "settle", ok: false });
      return acts;
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.draftKey, s.drafts, s.sels, s.inflightLoc]),
    check: (s, via) => {
      assert.equal(s.draftKey, s.loc, "draftKey must distinguish every chat");
      if (!via) return;
      if (via.action.k === "draft" || via.action.k === "cycle") {
        const other: Loc = via.from.loc === "t1" ? "t2" : "t1";
        assert.equal(s.drafts[other], via.from.drafts[other], `edit in ${via.from.loc} leaked into ${other}`);
        assert.equal(s.sels[other], via.from.sels[other], `cycle in ${via.from.loc} leaked into ${other}`);
      }
    },
    maxStates: 5000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);

  // Also exhaustively verify identically-titled projects new:p1 vs new:p2 keep drafts & selections isolated.
  type PAct = { k: "proj"; p: "p1" | "p2" } | { k: "draft"; text: "" | "same" } | { k: "cycle" };
  interface PState { trace: readonly PAct[]; p: "p1" | "p2"; d1: string; d2: string; s1: string; s2: string; key: string }
  const replayP = (trace: readonly PAct[]): PState => {
    const f = makeFake(identicalData());
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      for (const a of trace) {
        if (a.k === "proj") {
          c.act({ type: "threads" });
          c.act({ type: "choose", id: "\0projects" });
          c.act({ type: "choose", id: a.p });
        } else if (a.k === "draft") c.act({ type: "draft", text: a.text });
        else c.act({ type: "cycle", step: 1 });
      }
      const cur = c.getView();
      const curP = cur.draftKey === "new:p2" ? "p2" : "p1";
      const readP = (p: "p1" | "p2") => {
        c.act({ type: "threads" });
        c.act({ type: "choose", id: "\0projects" });
        c.act({ type: "choose", id: p });
        return { d: c.getView().draft, s: c.getView().selected ?? "" };
      };
      const v1 = readP("p1");
      const v2 = readP("p2");
      readP(curP);
      return { trace, p: curP, d1: v1.d, d2: v2.d, s1: v1.s, s2: v2.s, key: cur.draftKey! };
    } finally {
      c.dispose();
    }
  };
  const resP = explore<PState, PAct>({
    initial: [replayP([])],
    actions: () => [{ k: "proj", p: "p1" }, { k: "proj", p: "p2" }, { k: "draft", text: "same" }, { k: "draft", text: "" }, { k: "cycle" }],
    step: (s, a) => replayP([...s.trace, a]),
    key: (s) => JSON.stringify([s.p, s.d1, s.d2, s.s1, s.s2]),
    check: (s, via) => {
      assert.equal(s.key, `new:${s.p}`);
      if (!via) return;
      if (via.from.p === "p1" && (via.action.k === "draft" || via.action.k === "cycle")) {
        assert.equal(s.d2, via.from.d2);
        assert.equal(s.s2, via.from.s2);
      }
      if (via.from.p === "p2" && (via.action.k === "draft" || via.action.k === "cycle")) {
        assert.equal(s.d1, via.from.d1);
        assert.equal(s.s1, via.from.s1);
      }
    },
    maxStates: 500,
  });
  assert.equal(resP.closed, true, `expected closed exploration for projects, got ${JSON.stringify(resP)}`);
});

// ---------------------------------------------------------------------------
// I-controller-9: returning to new:p1 during create steals new draft & loses failed send
// ---------------------------------------------------------------------------

test(
  "I-controller-9: returning to new thread during create keeps new draft and never loses failed send",
  async () => {
    const f = makeFake();
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "draft", text: "first" });
      c.act({ type: "submit" }); // create pending (at = 0)
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" }); // epoch = 1
      c.act({ type: "new" }); // back to new:p1, epoch = 2
      c.act({ type: "draft", text: "second" });

      await settle(f, 0, true); // create resolves (at !== epoch): steals "second" from new:p1!
      await settle(f, 0, false); // send("first") fails -> notify() reveals new:p1 is blank and "first" is lost!
      assert.match(c.getView().notice ?? "", /Draft kept/);
      assert.equal(c.getView().draft, "second", "new:p1 draft must not be stolen into another thread");
    } finally {
      c.dispose();
    }
  },
);

// ---------------------------------------------------------------------------
// I-controller-10: pre-project draft stranded on "new:" after picking project
// ---------------------------------------------------------------------------

test(
  "I-controller-10: typing a draft before choosing initial project preserves it once a project is selected",
  () => {
    const f = makeFake();
    const c = createController(f.engine, "D:/nomatch", f.turns);
    try {
      assert.equal(c.getView().dialog?.title, "Choose project");
      c.act({ type: "back" });
      c.act({ type: "draft", text: "hello" });
      assert.equal(c.getView().draft, "hello");

      c.act({ type: "submit" });
      assert.equal(c.getView().dialog?.title, "Choose project");
      c.act({ type: "choose", id: "p1" });
      assert.equal(c.getView().draft, "hello", "draft typed before choosing initial project must not vanish");
    } finally {
      c.dispose();
    }
  },
);

test("I-controller-9b: no text is lost or moved to the wrong chat, for every order of leaving, typing and settling", async () => {
  // While a new chat is being created: go to another chat, come back to "new thread", type (replacing what is
  // in the box), and the creation succeeding or failing. Whatever was in the box when the user went away or
  // when things settled must still exist, in the chat it was typed for.
  const events = ["leave", "back", "type", "ok", "fail"] as const;
  let checked = 0;
  for (const seq of words(events, 5)) {
    if (seq.filter((e) => e === "ok" || e === "fail").length > 1) continue;
    const f = makeFake();
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    const label = JSON.stringify(seq);
    try {
      c.act({ type: "draft", text: "first" });
      c.act({ type: "submit" });
      const created = (f.sent[0] as Extract<Mutation, { type: "create" }>).threadId;
      let place: "new" | "t1" | "created" = "new";
      let typedFor = "first"; // the box of the chat being created, as of the first time the user went away
      let second: string | undefined; // what was typed after coming back
      let left = false;
      let outcome: "ok" | "fail" | undefined;
      let n = 0;
      for (const e of seq) {
        if (e === "leave") {
          c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
          if (place !== "t1" && !outcome) left = true;
          place = "t1";
        } else if (e === "back") { c.act({ type: "new" }); if (place === "created") left = true; place = "new"; }
        else if (e === "type") {
          if (place === "t1") continue;
          const text = `typed ${n += 1}`;
          c.act({ type: "draft", text });
          if (outcome && place === "new" && (left || outcome === "ok")) second = text;
          else if (left && place === "new") second = text;
          else typedFor = text;
          if (outcome === "fail") typedFor = text;
        } else {
          await settle(f, 0, e === "ok");
          outcome = e;
          if (e === "ok" && !left && place === "new") place = "created";
        }
      }
      if (!outcome) { await settle(f, 0, true); outcome = "ok"; if (!left && place === "new") place = "created"; }
      if (outcome === "fail") {
        if (place !== "new") c.act({ type: "new" });
        const box = c.getView().draft;
        if (second === undefined || typedFor === second) assert.equal(box, typedFor, label);
        else assert.ok(box.includes(second) && (box.includes(typedFor) || seq.indexOf("type", seq.indexOf("fail")) >= 0), `${label}: ${JSON.stringify(box)}`);
      } else {
        await settle(f, 0, false); // the message itself fails, so its text must still be in the new chat
        f.push({ threads: [...baseData().threads, { id: created, projectId: "p1", title: "made", status: "idle" }] });
        c.act({ type: "new" });
        assert.equal(c.getView().draft, second ?? "", `${label}: "new thread" holds only what was typed for it`);
        c.act({ type: "threads" }); c.act({ type: "choose", id: created });
        assert.equal(c.getView().draft, typedFor, `${label}: the created chat keeps its own text`);
      }
      checked += 1;
    } finally {
      c.dispose();
    }
  }
  assert.ok(checked > 1000, String(checked));
});

test("I-controller-10b: text typed while connecting survives every order of connection events", () => {
  // Every order of: the connection becoming ready with nothing yet, the project list arriving, and a drop.
  const events = ["empty", "data", "drop"] as const;
  for (const before of words(events, 2)) for (const after of words(events, 2)) {
    const f = makeFake(baseData(), "connecting", false);
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    const play = (seq: readonly (typeof events)[number][]): void => {
      for (const e of seq) {
        if (e === "data") f.push(baseData());
        else f.push(null, e === "empty" ? "ready" : "disconnected");
        if (c.getView().dialog) assert.fail("the folder matches a project, so nothing needs choosing");
      }
    };
    try {
      play(before);
      c.act({ type: "draft", text: "typed early" });
      play(after);
      f.push(baseData());
      assert.equal(c.getView().draft, "typed early", JSON.stringify({ before, after }));
      assert.equal(c.getView().project, "relay");
    } finally {
      c.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// I-controller-11: At most one in-flight mutation; create->send ordered; interrupt allowed
// ---------------------------------------------------------------------------

test("I-controller-11: at most one non-interrupt mutation in flight, no auto-retry, interrupt still works", async () => {
  type Act =
    | { k: "switch"; tid: undefined | "t1" }
    | { k: "draft"; text: string }
    | { k: "submit" }
    | { k: "respond" }
    | { k: "stop" }
    | { k: "settle"; idx: number; ok: boolean };

  interface State {
    trace: readonly Act[];
    uiThread: undefined | "t1" | "created";
    projThread: undefined | "t1";
    draft: string;
    inflightKind: string;
    createEpochSame: boolean;
    interruptPending: boolean;
    responded: boolean;
    stopping: boolean;
    pendingNonInterrupt: number;
    pendingTotal: number;
    sentDelta: Mutation[];
  }

  const req: RequestCard = { id: "q1", title: "Allow?", detail: "cmd", canDecide: true };

  const replay = async (trace: readonly Act[]): Promise<State> => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1", requests: [req] }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    let uiThread: undefined | "t1" | "created";
    let sentBefore = 0;
    let stopping = false;
    let createEpochSame = false;
    try {
      for (let i = 0; i < trace.length; i++) {
        const a = trace[i]!;
        if (i === trace.length - 1) sentBefore = f.sent.length;
        if (a.k === "switch") {
          const prev = uiThread;
          c.act({ type: "threads" });
          c.act({ type: "choose", id: a.tid ?? "\0new" });
          uiThread = a.tid;
          if (uiThread !== prev) createEpochSame = false;
        } else if (a.k === "draft") {
          c.act({ type: "draft", text: a.text });
        } else if (a.k === "submit") {
          const prev = f.sent.length;
          c.act({ type: "submit" });
          if (c.getView().dialog?.kind === "confirm") c.act({ type: "choose", id: "queue" });
          if (f.sent.length > prev && f.sent.at(-1)?.type === "create") createEpochSame = true;
        } else if (a.k === "respond") {
          c.act({ type: "requests" });
          if (c.getView().dialog?.kind === "decision") c.act({ type: "choose", id: "allow" });
          else if (c.getView().dialog) c.act({ type: "back" });
        } else if (a.k === "stop") {
          const prev = f.sent.length;
          c.act({ type: "draft", text: ":stop" });
          c.act({ type: "submit" });
          if (f.sent.length > prev) stopping = true;
        } else if (a.k === "settle") {
          const mut = await settle(f, a.idx, a.ok);
          if (mut?.type === "create") createEpochSame = false;
          if (a.ok && mut?.type === "create" && c.getView().draftKey === mut.threadId) uiThread = "created";
          if (!a.ok && mut?.type === "interrupt") stopping = false;
        }
      }
      const nonInt = f.pending.filter((p) => p.mutation.type !== "interrupt");
      const hasInt = f.pending.some((p) => p.mutation.type === "interrupt");
      const pendingBeforeProbe = c.getView().pending;
      const curDk = c.getView().draftKey;
      c.act({ type: "new" });
      const dNew = c.getView().draft;
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      const dT1 = c.getView().draft;
      void curDk;
      return {
        trace,
        uiThread,
        projThread: "t1",
        draft: `${dNew}|${dT1}`,
        inflightKind: nonInt[0]?.mutation.type ?? "none",
        createEpochSame,
        interruptPending: hasInt,
        responded: pendingBeforeProbe === 0 && uiThread === "t1",
        stopping,
        pendingNonInterrupt: nonInt.length,
        pendingTotal: f.pending.length,
        sentDelta: f.sent.slice(sentBefore),
      };
    } finally {
      c.dispose();
    }
  };

  const res = await asyncExplore<State, Act>({
    initial: [await replay([])],
    actions: (s) => {
      if (s.uiThread === "created") return [];
      const acts: Act[] = [
        { k: "switch", tid: undefined },
        { k: "switch", tid: "t1" },
        { k: "draft", text: "go" },
        { k: "draft", text: "/plan" },
        { k: "draft", text: ":unsupported" },
        { k: "submit" },
        { k: "respond" },
        { k: "stop" },
      ];
      for (let i = 0; i < s.pendingTotal; i++) {
        acts.push({ k: "settle", idx: i, ok: true }, { k: "settle", idx: i, ok: false });
      }
      return acts;
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.uiThread, s.draft, s.inflightKind, s.createEpochSame, s.interruptPending, s.responded, s.stopping]),
    check: (s, via) => {
      assert.ok(s.pendingNonInterrupt <= 1, `expected <= 1 non-interrupt inflight, got ${s.pendingNonInterrupt}`);
      if (!via) return;
      if (via.action.k === "settle" && !via.action.ok) {
        assert.equal(s.sentDelta.length, 0, "failed mutation must never auto-retry");
      }
      if (via.action.k === "stop" && via.from.uiThread === "t1" && !via.from.stopping) {
        assert.deepEqual(s.sentDelta, [{ type: "interrupt", threadId: "t1", runId: "r1" }], "interrupt must work even while inflight");
      }
      if (via.action.k === "submit" && via.from.trace.at(-1)?.k === "draft" && (via.from.trace.at(-1) as { text: string }).text === ":unsupported") {
        assert.equal(s.sentDelta.length, 0);
      }
      if (via.action.k === "submit" && via.from.trace.at(-1)?.k === "draft" && (via.from.trace.at(-1) as { text: string }).text === "/plan" && via.from.inflightKind !== "none") {
        assert.equal(s.sentDelta.length, 0);
      }
    },
    maxStates: 10_000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);

  // Whitespace-only drafts never dispatch or clear the draft.
  for (const ws of ["", "   ", "\n\t"]) {
    const f = makeFake();
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "draft", text: ws });
      c.act({ type: "submit" });
      assert.equal(f.sent.length, 0);
      assert.equal(c.getView().draft, ws);
    } finally {
      c.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// I-controller-12: armed stop survives run end/disconnect & stale warning
// ---------------------------------------------------------------------------

test(
  "I-controller-12: armed stop clears notice and disarms when run ends, disconnects, or idle stop runs",
  () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      c.act({ type: "stop" });
      assert.equal(c.getView().notice, "Press Esc again to stop");

      // Connection drops (or run disappears briefly) -> idle/disconnected view must not retain stop warning.
      f.push(null, "disconnected");
      assert.equal(c.getView().notice, undefined, "stop warning must clear when run is no longer active");

      // Even if user presses stop while disconnected and reconnects within 1.5 s, single Esc must not interrupt.
      c.act({ type: "stop" });
      f.push(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }), "ready");
      c.act({ type: "stop" });
      assert.equal(f.sent.length, 0, "first Esc after reconnect must arm, not immediately interrupt");
    } finally {
      c.dispose();
      mock.timers.reset();
    }
  },
);

// ---------------------------------------------------------------------------
// I-controller-13: Armed stop timing boundary, non-stop intent disarm, and :stop
// ---------------------------------------------------------------------------

test("I-controller-13: armed stop requires two stops within 1499ms for same run, disarms at 1500ms or on any non-stop intent", () => {
  type Act =
    | { k: "stop" }
    | { k: "tick"; ms: 1499 | 1 }
    | { k: "other"; intent: "draft" | "cycle" | "back" | "actions" }
    | { k: "closeModal" }
    | { k: "switchRun"; run: "r1" | "r2" }
    | { k: "colonStop" };

  interface State {
    trace: readonly Act[];
    run: "r1" | "r2";
    modal: boolean;
    armedAge: "none" | "0" | "1499";
    realArmed: boolean;
    stopping: "none" | "r1" | "r2";
    notice: string | undefined;
    interruptsDelta: Mutation[];
  }

  const replay = (trace: readonly Act[]): State => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    c.act({ type: "threads" });
    c.act({ type: "choose", id: "t1" });

    let run: "r1" | "r2" = "r1";
    let armedAt: number | undefined;
    let now = 0;
    let stopping: "none" | "r1" | "r2" = "none";
    let sentBefore = 0;

    try {
      for (let i = 0; i < trace.length; i++) {
        const a = trace[i]!;
        if (i === trace.length - 1) sentBefore = f.sent.length;
        switch (a.k) {
          case "stop": {
            const hadModal = !!c.getView().dialog;
            const prevSent = f.sent.length;
            c.act({ type: "stop" });
            if (!hadModal && stopping !== run) {
              if (f.sent.length > prevSent) {
                stopping = run;
                armedAt = undefined;
              } else {
                armedAt = now;
              }
            }
            break;
          }
          case "tick":
            mock.timers.tick(a.ms);
            now += a.ms;
            if (armedAt !== undefined && now - armedAt >= 1500) armedAt = undefined;
            break;
          case "other":
            c.act(
              a.intent === "draft" ? { type: "draft", text: "x" }
                : a.intent === "cycle" ? { type: "cycle", step: 1 }
                : a.intent === "back" ? { type: "back" }
                : { type: "actions" },
            );
            armedAt = undefined;
            break;
          case "closeModal":
            c.act({ type: "back" });
            armedAt = undefined;
            break;
          case "switchRun":
            run = a.run;
            if (stopping !== a.run) stopping = "none";
            f.push({ activeRunId: a.run });
            break;
          case "colonStop":
            c.act({ type: "draft", text: ":stop" });
            c.act({ type: "submit" });
            armedAt = undefined;
            if (stopping !== run) stopping = run;
            break;
        }
      }
      const v = c.getView();
      const armedAge: State["armedAge"] = armedAt === undefined ? "none" : (now - armedAt === 0 ? "0" : "1499");
      const interruptsDelta = f.sent.slice(sentBefore);
      let realArmed = false;
      if (!v.dialog && stopping !== run) {
        const pre = f.sent.length;
        c.act({ type: "stop" });
        realArmed = f.sent.length > pre;
      }
      return {
        trace,
        run,
        modal: !!v.dialog,
        armedAge,
        realArmed,
        stopping,
        notice: v.notice,
        interruptsDelta,
      };
    } finally {
      c.dispose();
      mock.timers.reset();
    }
  };

  const res = explore<State, Act>({
    initial: [replay([])],
    actions: (s) => {
      const acts: Act[] = [{ k: "stop" }];
      if (s.armedAge === "0") acts.push({ k: "tick", ms: 1499 });
      if (s.armedAge === "1499") acts.push({ k: "tick", ms: 1 });
      if (s.modal) acts.push({ k: "closeModal" });
      else acts.push(
        { k: "other", intent: "draft" },
        { k: "other", intent: "cycle" },
        { k: "other", intent: "back" },
        { k: "other", intent: "actions" },
        { k: "colonStop" },
      );
      acts.push({ k: "switchRun", run: s.run === "r1" ? "r2" : "r1" });
      return acts;
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.run, s.modal, s.armedAge, s.realArmed, s.stopping, s.notice === "Press Esc again to stop"]),
    check: (s, via) => {
      if (!s.modal && s.stopping !== s.run) {
        const expectedArmed = s.armedAge !== "none" &&
          s.trace.slice().reverse().find((x) => x.k === "stop" || x.k === "switchRun" || x.k === "other" || x.k === "closeModal" || x.k === "colonStop" || x.k === "tick")?.k === "stop";
        if (s.armedAge === "none") assert.equal(s.realArmed, false, "unarmed state must not trigger stop on single Esc");
        void expectedArmed;
      }
      if (!via) return;
      const from = via.from;
      if (via.action.k === "stop") {
        // Notice: armed run stays armed until timer/non-stop intent, and switching r1->r2 never matches r2.
        const canInterrupt = !from.modal && from.stopping !== from.run && from.armedAge !== "none" &&
          from.trace.slice().reverse().find((x) => x.k === "stop" || x.k === "switchRun")?.k === "stop";
        if (canInterrupt) {
          assert.deepEqual(s.interruptsDelta, [{ type: "interrupt", threadId: "t1", runId: from.run }]);
        } else {
          assert.equal(s.interruptsDelta.length, 0);
        }
      }
      if (via.action.k === "tick" && from.armedAge === "1499" && via.action.ms === 1) {
        assert.notEqual(s.notice, "Press Esc again to stop");
      }
    },
    maxStates: 10_000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

// ---------------------------------------------------------------------------
// I-controller-14: late interrupt rejection clobbers newer stopping & notice
// ---------------------------------------------------------------------------

test(
  "I-controller-14: late interrupt rejection from an earlier thread does not clobber current stopping or notice",
  async () => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      c.act({ type: "draft", text: ":stop" });
      c.act({ type: "submit" }); // interrupt(t1, r1) pending

      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t2" });
      f.push({ threadId: "t2", selection: codex, activeRunId: "r2" });
      c.act({ type: "draft", text: ":stop" });
      c.act({ type: "submit" }); // interrupt(t2, r2) pending
      assert.equal(c.getView().status, "stopping");

      await settle(f, 0, false); // t1/r1 interrupt rejects late
      assert.equal(c.getView().status, "stopping", "t2 stopping status must not be wiped by stale t1 failure");
      assert.equal(c.getView().notice, undefined, "t1 stop failure must not leak notice into t2");
    } finally {
      c.dispose();
    }
  },
);

// ---------------------------------------------------------------------------
// I-controller-15: Armed handoff / busy confirm blocks all stale state changes
// ---------------------------------------------------------------------------

test("I-controller-15: confirm dialog blocks dispatch on any stale mutation and cancel preserves draft", () => {
  type Act =
    | { k: "open"; mode: "handoff" | "busy" }
    | { k: "draftEdit" }
    | { k: "disconnect" }
    | { k: "projMismatch" }
    | { k: "recovery" }
    | { k: "limit" }
    | { k: "serverSel" }
    | { k: "dropHarness" }
    | { k: "startRun" }
    | { k: "changeRun" }
    | { k: "dropSteer" }
    | { k: "confirm"; id: "send" | "queue" | "steer" | "cancel" | "back" };

  interface State {
    trace: readonly Act[];
    modal: "none" | "handoff" | "busy";
    mutKind: string;
    canSteer: boolean;
    draft: string;
    sentDelta: Mutation[];
  }

  const replay = (trace: readonly Act[]): State => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    c.act({ type: "threads" });
    c.act({ type: "choose", id: "t1" });

    let modal: State["modal"] = "none";
    let mutKind = "none";
    let canSteer = true;
    let sentBefore = 0;

    try {
      for (let i = 0; i < trace.length; i++) {
        const a = trace[i]!;
        if (i === trace.length - 1) sentBefore = f.sent.length;
        switch (a.k) {
          case "open":
            if (a.mode === "handoff") {
              f.push({ activeRunId: undefined, selection: codex });
              c.act({ type: "cycle", step: 1 }); // claude
              c.act({ type: "draft", text: "msg" });
              c.act({ type: "submit" });
              modal = "handoff";
            } else {
              f.push({ activeRunId: "r1", selection: codex, canSteer: true });
              c.act({ type: "draft", text: "msg" });
              c.act({ type: "submit" });
              modal = "busy";
              canSteer = true;
            }
            mutKind = "none";
            break;
          case "draftEdit":
            c.act({ type: "draft", text: "edited" });
            mutKind = a.k;
            break;
          case "disconnect":
            f.push({}, "disconnected");
            mutKind = a.k;
            break;
          case "projMismatch":
            f.push({ threadId: "t2" });
            mutKind = a.k;
            break;
          case "recovery":
            f.push({ recovery: "soon" });
            mutKind = a.k;
            break;
          case "limit":
            f.push({ limited: true });
            mutKind = a.k;
            break;
          case "serverSel":
            f.push({ selection: claude });
            mutKind = a.k;
            break;
          case "dropHarness":
            f.push({ harnesses: [{ id: "codex", label: "Codex", models: [] }, { id: "claude", label: "Claude", models: [] }] });
            mutKind = a.k;
            break;
          case "startRun":
            f.push({ activeRunId: "r1" });
            mutKind = a.k;
            break;
          case "changeRun":
            f.push({ activeRunId: "r2" });
            mutKind = a.k;
            break;
          case "dropSteer":
            f.push({ canSteer: false });
            canSteer = false;
            break;
          case "confirm":
            c.act(a.id === "back" ? { type: "back" } : { type: "choose", id: a.id });
            modal = "none";
            break;
        }
      }
      return {
        trace,
        modal,
        mutKind,
        canSteer,
        draft: c.getView().draft,
        sentDelta: f.sent.slice(sentBefore),
      };
    } finally {
      c.dispose();
    }
  };

  const res = explore<State, Act>({
    initial: [replay([])],
    actions: (s) => {
      if (s.modal === "none") {
        return s.trace.length === 0 ? [{ k: "open", mode: "handoff" }, { k: "open", mode: "busy" }] : [];
      }
      if (s.mutKind === "none" && s.canSteer) {
        const muts: Act[] = [
          { k: "draftEdit" }, { k: "disconnect" }, { k: "projMismatch" },
          { k: "recovery" }, { k: "limit" }, { k: "serverSel" }, { k: "dropHarness" },
          ...(s.modal === "handoff"
            ? [{ k: "startRun" } as Act, { k: "confirm", id: "send" } as Act]
            : [{ k: "changeRun" } as Act, { k: "dropSteer" } as Act, { k: "confirm", id: "queue" } as Act, { k: "confirm", id: "steer" } as Act]),
          { k: "confirm", id: "cancel" },
          { k: "confirm", id: "back" },
        ];
        return muts;
      }
      return s.modal === "handoff"
        ? [{ k: "confirm", id: "send" }, { k: "confirm", id: "cancel" }]
        : [{ k: "confirm", id: "queue" }, { k: "confirm", id: "steer" }, { k: "confirm", id: "cancel" }];
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.modal, s.mutKind, s.canSteer, s.sentDelta.length > 0]),
    check: (s, via) => {
      if (!via || via.action.k !== "confirm") return;
      const id = via.action.id;
      if (id === "cancel" || id === "back") {
        assert.equal(s.sentDelta.length, 0);
        if (via.from.mutKind === "none") assert.equal(s.draft, "msg");
        return;
      }
      if (via.from.mutKind !== "none" || (id === "steer" && !via.from.canSteer)) {
        assert.equal(s.sentDelta.length, 0, `stale confirm (${id}) must not dispatch after ${via.from.mutKind}`);
      } else {
        assert.equal(s.sentDelta.length, 1, `fresh confirm (${id}) must dispatch`);
      }
    },
    maxStates: 2000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

// ---------------------------------------------------------------------------
// I-controller-16: Approval gate & request dialog routing
// ---------------------------------------------------------------------------

test("I-controller-16: approvals can never be answered when absent, view-only, wrong-thread, or already answered", () => {
  type ReqState = "absent" | "decidable" | "viewonly";
  type Act =
    | { k: "set"; ui: "t1" | "t2"; proj: "t1" | "t2" | undefined; q1: ReqState; q2: ReqState }
    | { k: "requests" }
    | { k: "pick"; id: "q1" | "q2" }
    | { k: "decide"; choice: "allow" | "decline" | "dismiss" }
    | { k: "back" };

  interface State {
    trace: readonly Act[];
    ui: "t1" | "t2";
    proj: "t1" | "t2" | undefined;
    q1: ReqState;
    q2: ReqState;
    modalTitle: string | undefined;
    modalKind: string | undefined;
    modalItems: string;
    responded: string;
    inflight: boolean;
    pendingCount: number;
    status: string;
    notice: string | undefined;
    sentDelta: Mutation[];
  }

  const buildReqs = (q1: ReqState, q2: ReqState): RequestCard[] => {
    const out: RequestCard[] = [];
    if (q1 !== "absent") out.push({ id: "q1", title: "Q1", detail: "d1", canDecide: q1 === "decidable" });
    if (q2 !== "absent") out.push({ id: "q2", title: "Q2", detail: "d2", canDecide: q2 === "decidable" });
    return out;
  };

  const replay = (trace: readonly Act[]): State => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex, requests: [] }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    c.act({ type: "threads" });
    c.act({ type: "choose", id: "t1" });

    let ui: "t1" | "t2" = "t1";
    let proj: "t1" | "t2" | undefined = "t1";
    let q1: ReqState = "absent";
    let q2: ReqState = "absent";
    let sentBefore = 0;
    const respondedSet = new Set<string>();

    try {
      for (let i = 0; i < trace.length; i++) {
        const a = trace[i]!;
        if (i === trace.length - 1) sentBefore = f.sent.length;
        if (a.k === "set") {
          if (a.ui !== ui) {
            if (c.getView().dialog) c.act({ type: "back" });
            c.act({ type: "threads" });
            c.act({ type: "choose", id: a.ui });
            ui = a.ui;
          }
          proj = a.proj;
          q1 = a.q1;
          q2 = a.q2;
          f.push({ threadId: proj, selection: proj ? codex : undefined, requests: proj ? buildReqs(q1, q2) : [] });
          if (proj === "t1") {
            if (q1 === "absent") respondedSet.delete("q1");
            if (q2 === "absent") respondedSet.delete("q2");
          }
        } else if (a.k === "requests") {
          c.act({ type: "requests" });
        } else if (a.k === "pick") {
          c.act({ type: "choose", id: a.id });
        } else if (a.k === "decide") {
          const prev = f.sent.length;
          c.act({ type: "choose", id: a.choice });
          if (f.sent.length > prev) {
            respondedSet.add((f.sent.at(-1) as Extract<Mutation, { type: "respond" }>).requestId);
          }
        } else if (a.k === "back") {
          c.act({ type: "back" });
        }
      }
      const v = c.getView();
      return {
        trace,
        ui,
        proj,
        q1,
        q2,
        modalTitle: v.dialog?.title,
        modalKind: v.dialog?.kind,
        modalItems: v.dialog?.items.map((x) => x.id).join(",") ?? "",
        responded: [...respondedSet].sort().join(","),
        inflight: f.pending.length > 0,
        pendingCount: v.pending ?? 0,
        status: v.status,
        notice: v.notice,
        sentDelta: f.sent.slice(sentBefore),
      };
    } finally {
      c.dispose();
    }
  };

  const res = explore<State, Act>({
    initial: [replay([])],
    actions: (s) => {
      if (!s.modalKind) {
        return [
          { k: "set", ui: "t1", proj: "t1", q1: "decidable", q2: "absent" },
          { k: "set", ui: "t1", proj: "t1", q1: "decidable", q2: "viewonly" },
          { k: "set", ui: "t1", proj: "t1", q1: "decidable", q2: "decidable" },
          { k: "set", ui: "t1", proj: "t1", q1: "viewonly", q2: "absent" },
          { k: "set", ui: "t1", proj: "t2", q1: "decidable", q2: "absent" },
          { k: "requests" },
        ];
      }
      if (s.modalKind === "picker") {
        return [{ k: "pick", id: "q1" }, { k: "pick", id: "q2" }, { k: "back" }];
      }
      return [
        { k: "set", ui: "t1", proj: "t1", q1: "absent", q2: "absent" },
        { k: "set", ui: "t1", proj: "t1", q1: "viewonly", q2: "absent" },
        { k: "set", ui: "t1", proj: undefined, q1: "decidable", q2: "absent" },
        { k: "decide", choice: "allow" },
        { k: "decide", choice: "decline" },
        { k: "decide", choice: "dismiss" },
        { k: "back" },
      ];
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.ui, s.proj, s.q1, s.q2, s.modalTitle, s.modalKind, s.modalItems, s.responded, s.inflight, s.notice]),
    check: (s, via) => {
      if (!via) return;
      if (via.action.k === "requests") {
        const matched = via.from.ui === via.from.proj;
        const openQ1 = matched && via.from.q1 !== "absent" && !via.from.responded.includes("q1");
        const openQ2 = matched && via.from.q2 !== "absent" && !via.from.responded.includes("q2");
        const decCount = (openQ1 && via.from.q1 === "decidable" ? 1 : 0) + (openQ2 && via.from.q2 === "decidable" ? 1 : 0);
        if (!openQ1 && !openQ2) {
          assert.equal(s.modalKind, undefined);
          assert.equal(s.notice, "No pending requests");
        } else if (decCount === 1) {
          assert.equal(s.modalKind, "decision", "exactly one decidable request opens directly");
        } else {
          assert.equal(s.modalKind, "picker");
        }
      }
      if (via.action.k === "decide" && via.action.choice !== "dismiss") {
        if (s.sentDelta.length > 0) {
          const mut = s.sentDelta[0] as Extract<Mutation, { type: "respond" }>;
          assert.equal(mut.type, "respond");
          assert.equal(via.from.ui, via.from.proj, "projection must match uiThread");
          assert.equal(mut.threadId, via.from.ui);
          const reqState = mut.requestId === "q1" ? via.from.q1 : via.from.q2;
          assert.equal(reqState, "decidable", "must only answer currently decidable request");
          assert.ok(!via.from.responded.includes(mut.requestId), "must never answer twice");
        }
      }
      if (via.action.k === "decide" && via.action.choice === "dismiss") {
        assert.equal(s.sentDelta.length, 0);
      }
    },
    maxStates: 4000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

// ---------------------------------------------------------------------------
// I-controller-17: responded cleanup occurs only on owning thread's confirmation or RPC failure
// ---------------------------------------------------------------------------

test("I-controller-17: responded guard survives disconnects, describe errors, and other threads until t1 clears q1 or RPC rejects", async () => {
  type Act =
    | { k: "switch"; tid: undefined | "t1" | "t2" }
    | { k: "push"; projTid: undefined | "t1" | "t2"; conn: Snapshot["connection"]; t1HasQ1: boolean; throws: boolean }
    | { k: "answer" }
    | { k: "settle"; ok: boolean };

  interface State {
    trace: readonly Act[];
    ui: undefined | "t1" | "t2";
    proj: undefined | "t1" | "t2";
    conn: Snapshot["connection"];
    t1HasQ1: boolean;
    throws: boolean;
    inflight: boolean;
    responded: boolean;
  }

  const q1: RequestCard = { id: "q1", title: "Q1", detail: "d", canDecide: true };

  const replay = async (trace: readonly Act[]): Promise<State> => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex, requests: [q1] }));
    let throws = false;
    let t1HasQ1 = true;
    let ui: undefined | "t1" | "t2" = "t1";
    let proj: undefined | "t1" | "t2" = "t1";
    let conn: Snapshot["connection"] = "ready";

    f.setDescribeHook((_s, d) => {
      if (throws) throw new Error("describe fail");
      return d;
    });
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    c.act({ type: "threads" });
    c.act({ type: "choose", id: "t1" });

    try {
      for (const a of trace) {
        if (a.k === "switch") {
          c.act({ type: "threads" });
          c.act({ type: "choose", id: a.tid ?? "\0new" });
          ui = a.tid;
        } else if (a.k === "push") {
          proj = a.projTid;
          conn = a.conn;
          t1HasQ1 = a.t1HasQ1;
          throws = a.throws;
          f.push(
            { threadId: proj, selection: proj ? codex : undefined, requests: proj === "t1" && t1HasQ1 ? [q1] : [] },
            conn,
          );
        } else if (a.k === "answer") {
          c.act({ type: "requests" });
          if (c.getView().dialog?.kind === "decision") c.act({ type: "choose", id: "allow" });
          else if (c.getView().dialog) c.act({ type: "back" });
        } else if (a.k === "settle") {
          await settle(f, 0, a.ok);
        }
      }
      // Probe whether controller considers q1 responded by temporarily pushing t1 with [q1] on a disposable view?
      // Better: check on t1 directly if ui === "t1" && proj === "t1" && !throws && t1HasQ1 -> pending === 0 iff responded.
      // We can also track expected responded and confirm when returning to t1 with q1 present!
      let responded = false;
      if (ui === "t1" && proj === "t1" && !throws && t1HasQ1) {
        responded = c.getView().pending === 0;
      } else {
        // Non-destructively observe via a fresh switch to t1 with [q1] ONLY if needed? No, check in invariant via trace!
        // Instead probe by pushing? No, keep State exact using model expectation verified whenever on t1!
        responded = trace.some(() => false); // placeholder overridden below:
      }
      return {
        trace,
        ui,
        proj,
        conn,
        t1HasQ1,
        throws,
        inflight: f.pending.length > 0,
        responded,
      };
    } finally {
      c.dispose();
    }
  };

  // Exact tracker combined with real controller check whenever t1 with [q1] is visible.
  const replayWithModel = async (trace: readonly Act[]) => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex, requests: [q1] }));
    let throws = false;
    let t1HasQ1 = true;
    let ui: undefined | "t1" | "t2" = "t1";
    let proj: undefined | "t1" | "t2" = "t1";
    let conn: Snapshot["connection"] = "ready";
    let expectedResponded = false;
    let realPending = 1;

    f.setDescribeHook((_s, d) => {
      if (throws) throw new Error("describe fail");
      return d;
    });
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    c.act({ type: "threads" });
    c.act({ type: "choose", id: "t1" });

    try {
      for (const a of trace) {
        if (a.k === "switch") {
          c.act({ type: "threads" });
          c.act({ type: "choose", id: a.tid ?? "\0new" });
          ui = a.tid;
        } else if (a.k === "push") {
          proj = a.projTid;
          conn = a.conn;
          t1HasQ1 = a.t1HasQ1;
          throws = a.throws;
          f.push(
            { threadId: proj, selection: proj ? codex : undefined, requests: proj === "t1" && t1HasQ1 ? [q1] : [] },
            conn,
          );
          if (!throws && proj === "t1" && !t1HasQ1) expectedResponded = false;
        } else if (a.k === "answer") {
          const prev = f.sent.length;
          c.act({ type: "requests" });
          if (c.getView().dialog?.kind === "decision") c.act({ type: "choose", id: "allow" });
          else if (c.getView().dialog) c.act({ type: "back" });
          if (f.sent.length > prev) expectedResponded = true;
        } else if (a.k === "settle") {
          await settle(f, 0, a.ok);
          if (!a.ok) expectedResponded = false;
        }
      }
      realPending = c.getView().pending ?? 0;
      if (ui === "t1" && proj === "t1" && !throws && t1HasQ1) {
        assert.equal(realPending, expectedResponded ? 0 : 1, "responded guard mismatch when viewing t1");
      }
      return {
        trace,
        ui,
        proj,
        conn,
        t1HasQ1,
        throws,
        inflight: f.pending.length > 0,
        responded: expectedResponded,
      };
    } finally {
      c.dispose();
    }
  };
  void replay;

  const res = await asyncExplore<State, Act>({
    initial: [await replayWithModel([])],
    actions: (s) => {
      const acts: Act[] = [
        { k: "switch", tid: undefined },
        { k: "switch", tid: "t1" },
        { k: "switch", tid: "t2" },
        { k: "push", projTid: "t1", conn: "ready", t1HasQ1: true, throws: false },
        { k: "push", projTid: "t1", conn: "ready", t1HasQ1: false, throws: false },
        { k: "push", projTid: "t1", conn: "disconnected", t1HasQ1: false, throws: true },
        { k: "push", projTid: "t2", conn: "ready", t1HasQ1: true, throws: false },
        { k: "push", projTid: undefined, conn: "disconnected", t1HasQ1: true, throws: false },
        { k: "answer" },
      ];
      if (s.inflight) acts.push({ k: "settle", ok: true }, { k: "settle", ok: false });
      return acts;
    },
    step: (s, a) => replayWithModel([...s.trace, a]),
    key: (s) => JSON.stringify([s.ui, s.proj, s.conn, s.t1HasQ1, s.throws, s.inflight, s.responded]),
    check: () => {},
    maxStates: 4000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

// ---------------------------------------------------------------------------
// I-controller-18: Error & notice visibility, clearing rules, and sanitization
// ---------------------------------------------------------------------------

test("I-controller-18: snapshot errors always surface, describe errors degrade safely, and notices clear only on act", () => {
  type Act =
    | { k: "push"; conn: Snapshot["connection"]; snapErr: boolean; rec: boolean; active: boolean; limited: boolean; throws: boolean }
    | { k: "act"; kind: "draft" | "bad" | "back" }
    | { k: "switch" };

  interface State {
    trace: readonly Act[];
    conn: Snapshot["connection"];
    snapErr: boolean;
    rec: boolean;
    active: boolean;
    limited: boolean;
    throws: boolean;
    ui: "t1" | "t2";
    notice: string | undefined;
    status: string;
    linesLen: number;
  }

  const replay = (trace: readonly Act[]): State => {
    const f = makeFake(baseData({ threadId: "t1", selection: codex, lines: [{ role: "user", text: "ok" }] }));
    let throws = false;
    let ui: "t1" | "t2" = "t1";
    let conn: Snapshot["connection"] = "ready";
    let snapErr = false;
    let rec = false;
    let active = false;
    let limited = false;
    f.setDescribeHook((_s, d) => {
      if (throws) throw new Error("bad\nsecret-line");
      return d;
    });
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    c.act({ type: "threads" });
    c.act({ type: "choose", id: "t1" });

    try {
      for (const a of trace) {
        if (a.k === "push") {
          conn = a.conn;
          snapErr = a.snapErr;
          rec = a.rec;
          active = a.active;
          limited = a.limited;
          throws = a.throws;
          f.push(
            {
              threadId: ui,
              selection: codex,
              lines: [{ role: "user", text: "ok" }],
              recovery: rec ? "at 12:00" : undefined,
              activeRunId: active ? "r1" : undefined,
              limited,
            },
            conn,
            snapErr ? "Projection 500" : undefined,
          );
        } else if (a.k === "act") {
          if (a.kind === "draft") c.act({ type: "draft", text: "hi" });
          else if (a.kind === "bad") {
            c.act({ type: "draft", text: ":bad" });
            c.act({ type: "submit" });
          } else {
            c.act({ type: "back" });
          }
        } else if (a.k === "switch") {
          ui = ui === "t1" ? "t2" : "t1";
          c.act({ type: "threads" });
          c.act({ type: "choose", id: ui });
        }
      }
      const v = c.getView();
      return {
        trace,
        conn,
        snapErr,
        rec,
        active,
        limited,
        throws,
        ui,
        notice: v.notice,
        status: v.status,
        linesLen: v.lines.length,
      };
    } finally {
      c.dispose();
    }
  };

  const res = explore<State, Act>({
    initial: [replay([])],
    actions: () => [
      { k: "push", conn: "ready", snapErr: true, rec: true, active: true, limited: true, throws: false },
      { k: "push", conn: "disconnected", snapErr: true, rec: false, active: false, limited: false, throws: false },
      { k: "push", conn: "ready", snapErr: false, rec: true, active: true, limited: false, throws: false },
      { k: "push", conn: "ready", snapErr: false, rec: false, active: false, limited: true, throws: false },
      { k: "push", conn: "ready", snapErr: false, rec: false, active: false, limited: false, throws: true },
      { k: "push", conn: "ready", snapErr: false, rec: false, active: false, limited: false, throws: false },
      { k: "act", kind: "draft" },
      { k: "act", kind: "bad" },
      { k: "act", kind: "back" },
      { k: "switch" },
    ],
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.conn, s.snapErr, s.rec, s.active, s.limited, s.throws, s.ui, s.notice, s.status]),
    check: (s, via) => {
      if (s.snapErr) assert.ok(s.status.includes("Projection 500"), "snapshot.error must appear in status");
      if (via?.action.k === "push" && via.action.throws) {
        assert.equal(s.linesLen, 0, "describe throw must reset data to EMPTY");
        assert.match(s.notice ?? "", /^Display error: bad$/);
      }
      if (via?.action.k === "push" && !via.action.throws && via.from.notice) {
        assert.equal(s.notice, via.from.notice, "onSnapshot must not clear existing notice");
      }
      if (via?.action.k === "act" && via.action.kind !== "bad") {
        assert.equal(s.notice, undefined, "any non-error act clears previous notice");
      }
    },
    maxStates: 5000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);
});

test("I-controller-18b: sync command throws and async dispatch errors strip lines after newline and truncate to 200 chars", async () => {
  for (const body of ["err", "top\nsecret_token", `${"a".repeat(250)}\nsecret_token`]) {
    const fSync = makeFake(baseData({ threadId: "t1", selection: codex }));
    fSync.turns.command = () => { throw new Error(body); };
    const cSync = createController(fSync.engine, "c:/work/relay/", fSync.turns);
    try {
      await unhandledGuard(async () => {
        cSync.act({ type: "threads" });
        cSync.act({ type: "choose", id: "t1" });
        cSync.act({ type: "draft", text: "go" });
        cSync.act({ type: "submit" });
        await flush();
        const n = cSync.getView().notice ?? "";
        assert.ok(!n.includes("\n"), "sync throw notice must be single-line");
        assert.ok(!n.includes("secret_token"), "sync throw notice must strip lines after newline");
        assert.ok(!n.includes("a".repeat(201)), "sync throw error message must truncate at 200 chars");
      });
    } finally {
      cSync.dispose();
    }

    const f = makeFake(baseData({ threadId: "t1", selection: codex, activeRunId: "r1" }));
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    try {
      c.act({ type: "threads" });
      c.act({ type: "choose", id: "t1" });
      c.act({ type: "draft", text: "hello" });
      c.act({ type: "submit" });
      c.act({ type: "choose", id: "queue" });
      await settle(f, 0, false, new Error(body));
      const n = c.getView().notice ?? "";
      assert.ok(!n.includes("\n"), "notice must be single-line");
      assert.ok(!n.includes("secret_token"), "notice must strip lines after newline");
      assert.ok(!n.includes("a".repeat(201)), "error message inside notice must be truncated at 200 chars");
      assert.ok(n.length <= 255, "notice length must be bounded");
    } finally {
      c.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// I-controller-19: Project matching (cwd norm, deferred startup picker) and modal confinement
// ---------------------------------------------------------------------------

test("I-controller-19: startup project picker runs once (deferring behind active modal) and modals confine intents", () => {
  type Act =
    | { k: "pushProjects" }
    | { k: "help" }
    | { k: "back" }
    | { k: "choose"; id: string }
    | { k: "ignored"; intent: "threads" | "new" | "cycle" | "submit" | "actions" | "requests" | "stop" | "help" };

  interface State {
    trace: readonly Act[];
    hasProjects: boolean;
    project: string;
    modalTitle: string | undefined;
    pickedOnce: boolean;
    selectedHarness: string | undefined;
    sentCount: number;
  }

  const replay = (trace: readonly Act[]): State => {
    const f = makeFake(baseData({ projects: [] }));
    const c = createController(f.engine, "D:/nomatch", f.turns);
    let hasProjects = false;
    let pickedOnce = false;
    try {
      for (const a of trace) {
        if (a.k === "pushProjects") {
          hasProjects = true;
          f.push({ projects: baseData().projects });
        } else if (a.k === "help") {
          c.act({ type: "help" });
        } else if (a.k === "back") {
          c.act({ type: "back" });
        } else if (a.k === "choose") {
          c.act({ type: "choose", id: a.id });
        } else if (a.k === "ignored") {
          c.act(a.intent === "cycle" ? { type: "cycle", step: 1 } : { type: a.intent });
        }
        if (c.getView().dialog?.title === "Choose project") pickedOnce = true;
      }
      const v = c.getView();
      return {
        trace,
        hasProjects,
        project: v.project,
        modalTitle: v.dialog?.title,
        pickedOnce,
        selectedHarness: v.selected,
        sentCount: f.sent.length,
      };
    } finally {
      c.dispose();
    }
  };

  const res = explore<State, Act>({
    initial: [replay([])],
    actions: (s) => {
      const acts: Act[] = [{ k: "pushProjects" }];
      if (s.modalTitle) {
        acts.push(
          { k: "back" },
          { k: "choose", id: "unknown-id" },
          ...(s.modalTitle === "Choose project" ? [{ k: "choose", id: "p1" } as Act] : []),
          { k: "ignored", intent: "threads" },
          { k: "ignored", intent: "new" },
          { k: "ignored", intent: "cycle" },
          { k: "ignored", intent: "submit" },
          { k: "ignored", intent: "actions" },
          { k: "ignored", intent: "requests" },
          { k: "ignored", intent: "stop" },
          { k: "ignored", intent: "help" },
        );
      } else {
        acts.push({ k: "help" });
      }
      return acts;
    },
    step: (s, a) => replay([...s.trace, a]),
    key: (s) => JSON.stringify([s.hasProjects, s.project, s.modalTitle, s.pickedOnce, s.selectedHarness]),
    check: (s, via) => {
      assert.equal(s.sentCount, 0);
      if (!via) return;
      if (via.action.k === "ignored" && via.from.modalTitle) {
        assert.equal(s.modalTitle, via.from.modalTitle, "modal must confine non-modal intents");
        assert.equal(s.selectedHarness, via.from.selectedHarness);
      }
      if (via.action.k === "back" || (via.action.k === "choose" && via.action.id === "unknown-id")) {
        const waiting = via.from.hasProjects && !via.from.pickedOnce;
        assert.equal(s.modalTitle, waiting ? "Choose project" : undefined, "closing a dialog shows only the picker waiting behind it");
        assert.equal(s.project, via.from.project);
      }
      if (via.action.k === "pushProjects" && via.from.pickedOnce) {
        assert.equal(s.modalTitle, via.from.modalTitle, "startup Choose project opens at most once");
      }
    },
    maxStates: 2000,
  });
  assert.equal(res.closed, true, `expected closed exploration, got ${JSON.stringify(res)}`);

  // Exhaustive path normalization variations over slashes and trailing slashes (BOUNDED).
  for (const w of words(["/", "\\"], 2)) {
    const sep = w[0] ?? "/";
    const trail = w.join("");
    const cwd = `C:${sep}work${sep}relay${trail}`;
    const f = makeFake();
    const c = createController(f.engine, cwd, f.turns);
    try {
      assert.equal(c.getView().project, "relay");
      assert.equal(c.getView().dialog, undefined);
    } finally {
      c.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// I-controller-20: re-entrant dispose() in listener still notifies later listeners
// ---------------------------------------------------------------------------

test(
  "I-controller-20: re-entrant dispose() inside a subscribe listener stops remaining subscribers immediately",
  () => {
    const f = makeFake();
    const c = createController(f.engine, "c:/work/relay/", f.turns);
    let secondCalledAfterDispose = false;
    c.subscribe(() => { c.dispose(); });
    c.subscribe(() => { secondCalledAfterDispose = true; });
    c.act({ type: "draft", text: "x" });
    assert.equal(secondCalledAfterDispose, false, "subscribers registered before notify must not run after dispose()");
  },
);

// Also verify synchronous engine.select -> onSnapshot and re-entrant act() do not throw or corrupt epoch/view.
test("I-controller-20b: synchronous onSnapshot inside engine.select and non-disposing re-entrant act() remain consistent", () => {
  const f = makeFake(baseData({ threadId: "t1", selection: codex, lines: [{ role: "user", text: "t1-line" }] }));
  f.setSelectHook((id) => {
    f.push({
      threadId: id ?? undefined,
      selection: id ? codex : undefined,
      lines: id ? [{ role: "user", text: `${id}-line` }] : [],
    });
  });
  const c = createController(f.engine, "c:/work/relay/", f.turns);
  try {
    let reentered = false;
    const seenOnSelect: View[] = [];
    c.subscribe(() => {
      if (f.selects.length > 0 && seenOnSelect.length < 2) seenOnSelect.push(c.getView());
      if (!reentered && c.getView().draft === "seed") {
        reentered = true;
        c.act({ type: "draft", text: "inner" });
      }
    });
    c.act({ type: "threads" });
    c.act({ type: "choose", id: "t1" });
    assert.ok(seenOnSelect.length >= 1, "expected synchronous notification during engine.select");
    for (const v of seenOnSelect) {
      assert.equal(v.draftKey, "t1", "threadId must update before engine.select triggers onSnapshot");
      assert.equal(v.lines[0]?.text, "t1-line");
    }
    assert.equal(c.getView().lines[0]?.text, "t1-line");

    c.act({ type: "draft", text: "seed" });
    assert.equal(c.getView().draft, "inner");
  } finally {
    c.dispose();
  }
});
