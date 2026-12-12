import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { ModelSelection, OrchestrationV2Command } from "@t3tools/contracts";
import type { Data, Engine, Mutation, Snapshot } from "../src/api.ts";
import { createController, type Turns } from "../src/controller.ts";
import { command, localAction } from "../src/turns.ts";

const codex = { instanceId: "codex", model: "gpt" } as any;
const claude = { instanceId: "claude", model: "opus" } as any;
const base = (over: Partial<Data> = {}): Data => ({
  projects: [{ id: "p1", title: "relay", path: "C:\\work\\relay" }, { id: "p2", title: "other", path: "C:\\work\\other" }],
  threads: [{ id: "t1", projectId: "p1", title: "fix", status: "idle" }],
  harnesses: [{ id: "codex", label: "Codex", models: [codex] }, { id: "claude", label: "Claude", models: [claude], usage: "40%" }],
  lines: [], requests: [], plan: false, canSteer: true, limited: false, ...over,
});

function fake(data: Data = base(), configured?: ModelSelection) {
  const sent: Mutation[] = []; // what the controller asked for
  const commands: OrchestrationV2Command[] = []; // what reached the engine, via the real turns.command
  const selects: (string | null)[] = [];
  const pending: { resolve(): void; reject(e: Error): void }[] = [];
  let listener: (s: Snapshot) => void = () => {};
  let snap = { connection: "ready", shell: {}, data } as any as Snapshot;
  const engine: Engine = {
    subscribe(l) { listener = l; l(snap); return () => { listener = () => {}; }; },
    select(id) { selects.push(id); },
    dispatch(c) {
      commands.push(c);
      return new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
    },
    close: async () => {},
  };
  const turns: Turns = {
    describe: (s) => (s as any).data,
    command: (m) => { sent.push(m); return command(m); },
    localAction,
    needsHandoff: (s, to) => !!(s as any).data.selection && (s as any).data.selection.instanceId !== to.instanceId,
    defaultSelection: () => configured,
  };
  const push = (d: { [K in keyof Data]?: Data[K] | undefined }, conn: Snapshot["connection"] = "ready") => {
    snap = { connection: conn, shell: {}, data: { ...(snap as any).data, ...d } } as any;
    listener(snap);
  };
  return { engine, turns, sent, commands, selects, pending, push };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (f: ReturnType<typeof fake>, ok = true) => {
  const p = f.pending.shift()!; ok ? p.resolve() : p.reject(new Error("boom\nsecret")); await tick();
};

function open(f: ReturnType<typeof fake>, cwd = "c:/work/relay/") {
  return createController(f.engine, cwd, f.turns);
}

test("cwd match selects project with no mutation; mismatch shows picker", () => {
  const f = fake();
  const c = open(f);
  assert.equal(c.getView().project, "relay");
  assert.equal(c.getView().thread, "new thread");
  assert.equal(f.sent.length, 0);
  const g = fake();
  const d = open(g, "D:/elsewhere");
  assert.equal(d.getView().dialog?.title, "Choose project");
  assert.equal(d.getView().project, "no project");
  d.act({ type: "choose", id: "p2" });
  assert.equal(d.getView().project, "other");
  assert.equal(g.sent.length, 0);
});

test("new thread: create then send once, draft cleared, repeated Enter ignored", async () => {
  const f = fake();
  const c = open(f);
  c.act({ type: "draft", text: "hello\nmore" });
  c.act({ type: "submit" });
  c.act({ type: "submit" });
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0]!.type, "create");
  assert.equal((f.sent[0] as any).title, "hello");
  assert.ok(c.getView().busy);
  await settle(f);
  assert.equal(f.sent.length, 2);
  const s = f.sent[1] as any;
  assert.deepEqual([s.type, s.text, s.delivery, s.threadId], ["send", "hello\nmore", "start", f.sent[0]!.threadId]);
  assert.equal(f.selects.at(-1), f.sent[0]!.threadId);
  await settle(f);
  assert.equal(c.getView().draft, "");
  assert.equal(f.sent.length, 2);
});

test("drafts and harness selection are kept per thread; cycle never sends", () => {
  const f = fake();
  const c = open(f);
  c.act({ type: "draft", text: "new draft" });
  c.act({ type: "cycle", step: 1 });
  assert.equal(c.getView().selected, "claude");
  c.act({ type: "cycle", step: -1 });
  c.act({ type: "cycle", step: -1 });
  assert.equal(c.getView().selected, "claude");
  c.act({ type: "threads" });
  assert.equal(c.getView().dialog?.items[0]!.id, "\0new");
  c.act({ type: "choose", id: "t1" });
  assert.equal(c.getView().draft, "");
  assert.equal(c.getView().selected, undefined, "unknown until the thread loads");
  f.push({ threadId: "t1", selection: codex });
  assert.equal(c.getView().selected, "codex");
  c.act({ type: "threads" });
  c.act({ type: "choose", id: "\0new" });
  assert.equal(c.getView().draft, "new draft");
  assert.equal(c.getView().selected, "claude");
  assert.equal(f.sent.length, 0);
});

test("cross-harness send needs confirmation; sending is the focused choice, Esc cancels", async () => {
  const f = fake(base({ threadId: "t1", selection: codex }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  c.act({ type: "cycle", step: 1 });
  c.act({ type: "draft", text: "continue" });
  c.act({ type: "submit" });
  const d = c.getView().dialog!;
  assert.match(d.detail!, /Codex → Claude/);
  assert.equal(d.kind, "confirm");
  assert.equal(d.items[d.focus!]!.label, "Switch and send");
  c.act({ type: "back" });
  assert.equal(c.getView().dialog, undefined);
  assert.equal(f.sent.length, 0);
  assert.equal(c.getView().draft, "continue");
  c.act({ type: "submit" });
  c.act({ type: "draft", text: "edited" });
  c.act({ type: "choose", id: "send" });
  assert.equal(f.sent.length, 0, "stale confirm must not send");
  c.act({ type: "submit" });
  c.act({ type: "choose", id: "send" });
  assert.equal(f.sent.length, 1);
  assert.equal((f.sent[0] as any).selection, claude);
});

test("busy: queue vs steer, steer blocked for native commands", async () => {
  const f = fake(base({ threadId: "t1", selection: codex, activeRunId: "r1" }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  c.act({ type: "draft", text: "also do x" });
  c.act({ type: "submit" });
  let items = c.getView().dialog!.items.map((i) => i.id);
  assert.deepEqual(items, ["cancel", "queue", "steer"]);
  assert.equal(c.getView().dialog!.kind, "confirm");
  assert.equal(items[c.getView().dialog!.focus!], "queue");
  c.act({ type: "choose", id: "steer" });
  assert.deepEqual([(f.sent[0] as any).delivery, (f.sent[0] as any).runId], ["steer", "r1"]);
  const steer = f.commands[0]!;
  assert.ok(steer.type === "message.dispatch");
  assert.deepEqual(steer.dispatchMode, { type: "steer_active", targetRunId: "r1" });
  await settle(f);
  c.act({ type: "draft", text: "/compact" });
  c.act({ type: "submit" });
  items = c.getView().dialog!.items.map((i) => i.id);
  assert.deepEqual(items, ["cancel", "queue"]);
  c.act({ type: "choose", id: "queue" });
  assert.equal((f.sent[1] as any).delivery, "queue");
  const queued = f.commands[1]!;
  assert.ok(queued.type === "message.dispatch");
  assert.deepEqual([queued.text, queued.dispatchMode], ["/compact", { type: "queue_after_active" }]);
  c.act({ type: "cycle", step: 1 });
  assert.match(c.getView().notice!, /locked/);
});

test("run changes between dialog and choice: no stale steer", () => {
  const f = fake(base({ threadId: "t1", selection: codex, activeRunId: "r1" }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  c.act({ type: "draft", text: "x" }); c.act({ type: "submit" });
  f.push({ activeRunId: "r2" });
  c.act({ type: "choose", id: "steer" });
  assert.equal(f.sent.length, 0);
  f.push({ activeRunId: undefined });
  c.act({ type: "submit" });
  assert.equal(c.getView().dialog, undefined);
  assert.equal((f.sent[0] as any).delivery, "start");
});

test("send failure keeps draft, never retries, recovers", async () => {
  const f = fake(base({ threadId: "t1", selection: codex }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  c.act({ type: "draft", text: "hi" }); c.act({ type: "submit" });
  f.push({}, "disconnected");
  await settle(f, false);
  assert.equal(f.sent.length, 1);
  assert.equal(c.getView().draft, "hi");
  assert.match(c.getView().notice!, /boom\. Draft kept/);
  assert.doesNotMatch(c.getView().notice!, /secret/);
  c.act({ type: "submit" });
  assert.equal(f.sent.length, 1, "no send while disconnected");
  f.push({}, "ready");
  c.act({ type: "submit" });
  assert.equal(f.sent.length, 2);
});

test("limit and recovery block unsafe sends", () => {
  const f = fake(base({ threadId: "t1", selection: codex, limited: true }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  c.act({ type: "draft", text: "go on" }); c.act({ type: "submit" });
  assert.match(c.getView().notice!, /Limit/);
  f.push({ recovery: "retry at 12:00" });
  c.act({ type: "cycle", step: 1 }); c.act({ type: "submit" });
  assert.match(c.getView().notice!, /recovery/);
  assert.equal(f.sent.length, 0);
});

function running() {
  const f = fake(base({ threadId: "t1", selection: codex, activeRunId: "r1" }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  return { f, c };
}

test("Esc stop is armed: the first press warns, a second within 1.5 s interrupts once", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { f, c } = running();
    c.act({ type: "stop" });
    assert.equal(f.sent.length, 0);
    assert.equal(c.getView().notice, "Press Esc again to stop");
    mock.timers.tick(1501);
    assert.equal(c.getView().notice, undefined, "the warning goes when it no longer applies");
    c.act({ type: "stop" });
    assert.equal(f.sent.length, 0, "too late: warns again");
    c.act({ type: "draft", text: "x" });
    c.act({ type: "stop" });
    assert.equal(f.sent.length, 0, "another action disarms");
    mock.timers.tick(1000);
    c.act({ type: "stop" }); c.act({ type: "stop" });
    assert.deepEqual(f.sent, [{ type: "interrupt", threadId: "t1", runId: "r1" }]);
    assert.equal(f.commands[0]!.type, "run.interrupt");
    assert.equal(c.getView().status, "stopping");
    c.dispose();
  } finally { mock.timers.reset(); }
});

test("closing a dialog with Esc twice does not stop the turn; :stop interrupts at once", () => {
  const { f, c } = running();
  c.act({ type: "actions" }); c.act({ type: "back" }); c.act({ type: "stop" });
  assert.equal(f.sent.length, 0);
  c.act({ type: "draft", text: ":stop" }); c.act({ type: "submit" });
  assert.deepEqual(f.sent, [{ type: "interrupt", threadId: "t1", runId: "r1" }]);
  c.dispose();
});

test("a provider becoming ready later never changes the new-thread default or what is sent", () => {
  const late = [{ id: "codex", label: "Codex", models: [] as ModelSelection[] }, { id: "claude", label: "Claude", models: [claude] }];
  const f = fake(base({ harnesses: late }));
  const c = open(f);
  assert.equal(c.getView().selected, "claude");
  f.push({ harnesses: base().harnesses });
  assert.equal(c.getView().selected, "claude", "Codex becoming ready must not change it");
  c.act({ type: "draft", text: "hi" }); c.act({ type: "submit" });
  assert.deepEqual((f.sent[0] as any).selection, claude);
});

test("T3's configured default wins over ready order, and is not replaced while it starts up", () => {
  const starting = [{ id: "codex", label: "Codex", models: [] as ModelSelection[] }, { id: "claude", label: "Claude", models: [claude] }];
  const f = fake(base({ harnesses: starting }), codex);
  const c = open(f);
  assert.deepEqual([c.getView().selected, c.getView().model], ["codex", "gpt"]);
  assert.ok(c.getView().harnesses.some((h) => h.id === "codex"), "the shown selection stays in the rail");
  c.act({ type: "draft", text: "hi" }); c.act({ type: "submit" });
  assert.equal(f.sent.length, 0);
  assert.match(c.getView().notice!, /Codex is not ready; draft kept/);
  f.push({ harnesses: base().harnesses });
  c.act({ type: "submit" });
  assert.deepEqual((f.sent[0] as any).selection, codex);
});

test("a notice lasts only until the next intent", () => {
  const c = open(fake());
  for (const next of [{ type: "draft", text: "" }, { type: "threads" }, { type: "cycle", step: 1 }] as const) {
    c.act({ type: "draft", text: ":nope" }); c.act({ type: "submit" });
    assert.match(c.getView().notice!, /nothing was sent/);
    c.act(next);
    assert.equal(c.getView().notice, undefined, next.type);
    c.act({ type: "back" });
  }
});

test("help opens a dialog listing keys and commands from the intent, :help and Actions", () => {
  const c = open(fake());
  const check = () => {
    const d = c.getView().dialog!;
    assert.deepEqual([d.kind, d.items], ["help", []]);
    for (const k of ["Tab", "Ctrl+B", "Ctrl+N", "Ctrl+P", "Ctrl+R", "Ctrl+Q", "Esc", ":new", ":threads", ":models", ":usage", ":requests", ":actions", ":stop", ":help", ":quit"]) {
      assert.ok(d.detail!.includes(k), k);
    }
    assert.equal(c.getView().notice, undefined);
    c.act({ type: "back" });
    assert.equal(c.getView().dialog, undefined);
  };
  c.act({ type: "help" }); check();
  c.act({ type: "draft", text: ":help" }); c.act({ type: "submit" }); check();
  c.act({ type: "actions" }); c.act({ type: "choose", id: "help" }); check();
});

test("limits: shown before sending, passed to the view, hinted once per harness", () => {
  const limited = { id: "codex", label: "Codex", models: [codex, { ...codex, model: "gpt-mini" }], usage: "session 100% used", limited: true, resets: "resets 6:56 AM" };
  const c = open(fake(base({ harnesses: [limited, base().harnesses[1]!] })));
  assert.equal(c.getView().status, "Codex limit reached · resets 6:56 AM · Tab to switch");
  assert.deepEqual(c.getView().harnesses[0], { id: "codex", label: "Codex", limited: true, usage: "session 100% used", resets: "resets 6:56 AM" });
  c.act({ type: "draft", text: "/model" }); c.act({ type: "submit" });
  const d = c.getView().dialog!;
  assert.equal(d.kind, "picker");
  assert.deepEqual(d.items.map((i) => i.hint), ["session 100% used · resets 6:56 AM", undefined, "40%"]);
  c.act({ type: "back" }); c.act({ type: "cycle", step: 1 });
  assert.equal(c.getView().status, "idle");
});

test("exactly one decidable request opens its decision directly", () => {
  const q = (id: string, canDecide = true) => ({ id, title: id, detail: "shell", canDecide });
  const f = fake(base({ threadId: "t1", selection: codex, requests: [q("a"), q("b")] }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  assert.equal(c.getView().pending, 2);
  c.act({ type: "requests" });
  assert.deepEqual([c.getView().dialog!.kind, c.getView().dialog!.title], ["picker", "Requests"]);
  c.act({ type: "back" });
  f.push({ requests: [q("a")] });
  assert.equal(c.getView().pending, 1);
  c.act({ type: "requests" });
  assert.deepEqual([c.getView().dialog!.kind, c.getView().dialog!.title], ["decision", "a"]);
  assert.equal(c.getView().dialog!.items[c.getView().dialog!.focus ?? 0]!.id, "dismiss");
  c.act({ type: "choose", id: "allow" });
  assert.equal(c.getView().pending, 0);
});

test("startup and browsing create nothing; the unsent thread is labelled a draft", () => {
  const f = fake();
  const c = open(f);
  c.act({ type: "threads" });
  assert.equal(c.getView().dialog!.items[0]!.label, "New thread (draft)");
  c.act({ type: "choose", id: "\0new" }); c.act({ type: "new" });
  assert.equal(f.commands.length, 0);
});

test("approvals: dismiss first, allow once, stale and view-only requests", async () => {
  const reqs = [
    { id: "q1", title: "Run npm test", detail: "shell", canDecide: true },
    { id: "q2", title: "Secret", detail: "token", canDecide: false },
  ];
  const f = fake(base({ threadId: "t1", selection: codex, requests: reqs }));
  const c = open(f);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  assert.match(c.getView().status, /2 requests/);
  assert.equal(c.getView().pending, 1, "view-only requests are not counted");
  f.push({ requests: [reqs[1]!] });
  c.act({ type: "requests" }); c.act({ type: "choose", id: "q2" });
  assert.deepEqual(c.getView().dialog!.items.map((i) => i.id), ["dismiss"]);
  assert.match(c.getView().dialog!.detail!, /owning T3 client/);
  c.act({ type: "back" });
  f.push({ requests: reqs });
  c.act({ type: "requests" });
  assert.equal(c.getView().dialog!.items[0]!.id, "dismiss");
  c.act({ type: "choose", id: "allow" });
  c.act({ type: "requests" });
  assert.deepEqual(c.getView().dialog!.items.map((i) => i.id), ["q2"]);
  c.act({ type: "back" });
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.sent[0], { type: "respond", threadId: "t1", requestId: "q1", allow: true });
  f.push({ requests: [] });
  c.act({ type: "requests" });
  assert.equal(c.getView().notice, "No pending requests");
});

test("local actions spend no turn; usage, mode, quit", async () => {
  const f = fake(base({ threadId: "t1", selection: codex }));
  const c = open(f);
  let quit = 0; c.onQuit(() => quit++);
  c.act({ type: "draft", text: ":usage" }); c.act({ type: "submit" });
  assert.match(c.getView().notice!, /Codex: unknown · Claude: 40%/);
  assert.equal(c.getView().draft, "");
  c.act({ type: "draft", text: ":unsupported" }); c.act({ type: "submit" });
  assert.match(c.getView().notice!, /nothing was sent/);
  assert.equal(c.getView().draft, ":unsupported");
  assert.equal(f.sent.length, 0);
  c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  c.act({ type: "actions" });
  assert.equal(c.getView().dialog!.items.at(-1)!.id, "quit");
  c.act({ type: "choose", id: "plan" });
  assert.deepEqual(f.sent[0], { type: "mode", threadId: "t1", plan: true });
  c.act({ type: "quit" });
  assert.equal(quit, 1);
});

test("stale projection lines hidden; dispose stops updates", () => {
  const f = fake(base({ threadId: "t1", selection: codex, lines: [{ role: "user", text: "old" }] }));
  const c = open(f);
  assert.deepEqual(c.getView().lines, [], "new thread must not show t1 lines");
  c.act({ type: "draft", text: "x" }); c.act({ type: "threads" }); c.act({ type: "choose", id: "t1" });
  assert.equal(c.getView().lines.length, 1);
  let n = 0; c.subscribe(() => n++);
  const v = c.getView();
  assert.equal(c.getView(), v);
  c.dispose();
  f.push({ lines: [] });
  assert.equal(n, 0);
});

test("new thread: a leading blank line still gives a title and sends the text unchanged", async () => {
  const f = fake();
  const c = open(f);
  c.act({ type: "draft", text: "\n  explain this\nplease" });
  c.act({ type: "submit" });
  assert.equal((f.sent[0] as any).title, "explain this");
  await settle(f);
  assert.equal((f.sent[1] as any).text, "\n  explain this\nplease");
});

test("an answered request stays answered after visiting another thread", async () => {
  const req = { id: "r1", title: "run?", detail: "", canDecide: true };
  const f = fake(base({ threads: [{ id: "t1", projectId: "p1", title: "a", status: "idle" }, { id: "t2", projectId: "p1", title: "b", status: "idle" }] }));
  const c = open(f);
  const go = (id: string, requests: Data["requests"]) => {
    c.act({ type: "threads" }); c.act({ type: "choose", id });
    f.push({ threadId: undefined, requests: [] });
    f.push({ threadId: id, selection: codex, requests });
  };
  go("t1", [req]);
  assert.equal(c.getView().pending, 1);
  c.act({ type: "requests" });
  c.act({ type: "choose", id: "allow" });
  const answers = () => f.sent.filter((m) => m.type === "respond").length;
  assert.equal(answers(), 1);
  await settle(f);
  go("t2", []);
  go("t1", [req]); // the server has not caught up yet
  assert.equal(c.getView().pending, 0);
  f.push({ requests: [] }); // now it has; the guard can go
  f.push({ requests: [req] });
  assert.equal(c.getView().pending, 1);
});

test("a thread error is shown even while the connection is ready", () => {
  const f = fake();
  const c = open(f);
  const g = fake();
  const e = { ...g.engine, subscribe(l: (s: Snapshot) => void) { l({ connection: "ready", error: "Thread updates failed; retrying", shell: {}, data: base() } as any); return () => {}; } };
  assert.match(createController(e, "c:/work/relay/", g.turns).getView().status, /Thread updates failed/);
  assert.equal(c.getView().status, "idle");
});
