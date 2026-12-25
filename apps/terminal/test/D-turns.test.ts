import { test } from "node:test";
import assert from "node:assert/strict";
import { DateTime } from "effect";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type {
  ModelSelection, OrchestrationV2Command, OrchestrationV2ThreadProjection, ServerConfig, ServerProvider,
} from "@t3tools/contracts";
import type { Mutation, Snapshot } from "../src/api.ts";
import { command, defaultSelection, describe, localAction, needsHandoff } from "../src/turns.ts";
import { createDemo } from "../src/demo.ts";

// --- helpers ---------------------------------------------------------------

type Dispatch = Extract<OrchestrationV2Command, { type: "message.dispatch" }>;
/** The demo's own default model for an instance, so its fixtures can change freely. */
const fixture = (instanceId: string): ModelSelection => {
  let found: ModelSelection | undefined;
  createDemo("C:\\work\\relay").subscribe((s) => {
    const p = s.config!.providers.find((x) => x.instanceId === instanceId)!;
    found = { instanceId: p.instanceId, model: p.models.find((m) => m.isDefault)!.slug };
  })();
  return found!;
};
const codex = fixture("codex");
const claude = fixture("claude");

/** Drive the offline demo engine (real contract shapes) with commands built by turns.command. */
async function demo() {
  const engine = createDemo("C:\\work\\relay");
  let snap: Snapshot = { connection: "connecting" };
  const off = engine.subscribe((s) => { snap = s; });
  const run = async (m: Mutation) => engine.dispatch(command(m));
  return {
    get snap() { return snap; },
    get data() { return describe(snap); },
    run,
    close: async () => { off(); await engine.close(); },
  };
}

/** Override fields of a real demo snapshot without re-typing the whole contract. */
function withProviders(s: Snapshot, edit: (p: ServerProvider[]) => ServerProvider[]): Snapshot {
  const config = { ...s.config!, providers: edit([...s.config!.providers]) } as ServerConfig;
  return { ...s, config };
}
function withProjection(s: Snapshot, edit: (p: OrchestrationV2ThreadProjection) => OrchestrationV2ThreadProjection): Snapshot {
  return { ...s, projection: edit(s.projection!) };
}

// --- thread rows -------------------------------------------------------------

test("thread rows are reused for an unchanged shell, and never stale or shared", async () => {
  const d = await demo();
  try {
    const shell = d.snap.shell!;
    const openId = d.snap.projection!.thread.id;
    const uncached = (s: Snapshot) => describe({ ...s, shell: { ...s.shell!, threads: [...s.shell!.threads] } }).threads;
    const first = describe(d.snap).threads;
    assert.deepEqual(first, uncached(d.snap));

    // A caller that changes its rows must not change the next answer.
    first[0]!.title = "changed by a caller";
    first.pop();
    assert.deepEqual(describe(d.snap).threads, uncached(d.snap));

    // The same array with another open thread, and a new array with a renamed thread.
    const archived = { ...shell, threads: shell.threads.map((t) => ({ ...t, archivedAt: t.updatedAt })) };
    const open: Snapshot = { ...d.snap, shell: archived };
    const { projection: _, ...closed } = open;
    assert.deepEqual(describe(open).threads.map((t) => t.id), [openId]);
    assert.deepEqual(describe(closed).threads, []);
    assert.deepEqual(describe(open).threads.map((t) => t.id), [openId]);
    const renamed: Snapshot = { ...d.snap, shell: { ...shell, threads: shell.threads.map((t) => ({ ...t, title: "renamed" })) } };
    assert.ok(describe(renamed).threads.every((t) => t.title.startsWith("renamed")));
  } finally { await d.close(); }
});

// --- localAction -------------------------------------------------------------

test("colon commands are Relay-local; unknown ones are unsupported and never sent", () => {
  for (const c of ["new", "threads", "stop", "requests", "help", "quit", "actions", "models", "usage"]) {
    assert.equal(localAction(`:${c}`), c);
    assert.equal(localAction(`  :${c.toUpperCase()}  `), c);
  }
  assert.equal(localAction(":frobnicate"), "unsupported");
  assert.equal(localAction(":usage now"), "unsupported");
  assert.equal(localAction(":) thanks"), "send", "an emoticon is text, not a command");
});

test("T3 client controls are mirrored; other local-only drafts are blocked", () => {
  assert.equal(localAction("/model"), "models");
  assert.equal(localAction("/usage-limits"), "usage");
  assert.equal(localAction("/USAGE-LIMITS "), "usage");
  assert.equal(localAction("/plan"), "plan");
  assert.equal(localAction("/default"), "default");
  for (const t of ["/side what is this", "/btw", "/clear", "/feedback slow", "/plan do it"]) {
    assert.equal(localAction(t), "unsupported", t);
  }
});

test("provider slash commands, skills-looking text and money are sent unchanged", () => {
  for (const t of ["/compact", "/goal ship it", "/reload-skills", "/src/a.ts is broken", "$25", "costs $25 a month", "$deploy now"]) {
    assert.equal(localAction(t), "send", t);
  }
});

// --- command -----------------------------------------------------------------

test("create: approval-required default thread with the instance-scoped selection and options", () => {
  const sel: ModelSelection = { instanceId: ProviderInstanceId.make("codex_work"), model: "gpt-5.4", options: [{ id: "reasoningEffort", value: "high" }] };
  const c = command({ type: "create", threadId: "t1", projectId: "p1", selection: sel, title: "  Fix it  " });
  assert.ok(c.type === "thread.create");
  assert.equal(c.threadId, "t1");
  assert.equal(c.projectId, "p1");
  assert.equal(c.title, "Fix it");
  assert.equal(c.modelSelection, sel, "persisted options pass through untouched");
  assert.deepEqual([c.runtimeMode, c.interactionMode, c.branch, c.worktreePath], ["approval-required", "default", null, null]);
  assert.deepEqual([c.createdBy, c.creationSource], ["user", "web"]);
  assert.ok(c.commandId);
});

test("send: start, queue and steer map to T3 dispatch modes; fresh ids each time", () => {
  const base = { type: "send", threadId: "t1", text: "go", selection: claude } as const;
  const start = command({ ...base, delivery: "start" }) as Dispatch;
  const again = command({ ...base, delivery: "start" }) as Dispatch;
  assert.equal(start.type, "message.dispatch");
  assert.deepEqual(start.dispatchMode, { type: "start_immediately" });
  assert.deepEqual([start.text, start.attachments, start.modelSelection], ["go", [], claude]);
  assert.notEqual(start.commandId, again.commandId);
  assert.notEqual(start.messageId, again.messageId);
  assert.deepEqual((command({ ...base, delivery: "queue" }) as Dispatch).dispatchMode, { type: "queue_after_active" });
  assert.deepEqual((command({ ...base, delivery: "steer", runId: "r1" }) as Dispatch).dispatchMode,
    { type: "steer_active", targetRunId: "r1" });
});

test("steering a native slash command is downgraded to queue_after_active", () => {
  const c = command({ type: "send", threadId: "t1", text: "/compact", selection: claude, delivery: "steer", runId: "r1" }) as Dispatch;
  assert.deepEqual(c.dispatchMode, { type: "queue_after_active" });
  assert.equal(c.text, "/compact", "forwarded unchanged");
  const path = command({ type: "send", threadId: "t1", text: "/src/a.ts fails", selection: claude, delivery: "steer", runId: "r1" }) as Dispatch;
  assert.equal(path.dispatchMode.type, "steer_active", "a path is not a command");
});

test("interrupt, respond and mode commands", () => {
  assert.deepEqual(
    (({ commandId, ...rest }) => rest)(command({ type: "interrupt", threadId: "t1", runId: "r1" }) as Extract<OrchestrationV2Command, { type: "run.interrupt" }>),
    { type: "run.interrupt", threadId: "t1", runId: "r1", holdQueue: true });
  const allow = command({ type: "respond", threadId: "t1", requestId: "q1", allow: true });
  const deny = command({ type: "respond", threadId: "t1", requestId: "q1", allow: false });
  assert.ok(allow.type === "runtime-request.respond" && deny.type === "runtime-request.respond");
  assert.deepEqual([allow.requestId, allow.decision, deny.decision], ["q1", "accept", "decline"]);
  assert.equal("answers" in allow, false, "approvals never carry answers");
  const plan = command({ type: "mode", threadId: "t1", plan: true });
  const def = command({ type: "mode", threadId: "t1", plan: false });
  assert.ok(plan.type === "thread.interaction-mode.set" && def.type === "thread.interaction-mode.set");
  assert.deepEqual([plan.interactionMode, def.interactionMode], ["plan", "default"]);
});

test("command throws on invalid shapes", () => {
  const bad: unknown[] = [
    null,
    { type: "send", threadId: "", text: "x", selection: claude, delivery: "start" },
    { type: "send", threadId: "t1", text: "   ", selection: claude, delivery: "start" },
    { type: "send", threadId: "t1", text: "x", selection: claude, delivery: "later" },
    { type: "send", threadId: "t1", text: "x", selection: claude, delivery: "steer" },
    { type: "send", threadId: "t1", text: "x", selection: { instanceId: "Bad Id", model: "m" }, delivery: "start" },
    { type: "send", threadId: "t1", text: "x", selection: { instanceId: "codex", model: "" }, delivery: "start" },
    { type: "create", threadId: "t1", projectId: "p1", selection: claude, title: "  " },
    { type: "create", threadId: "t1", projectId: "", selection: claude, title: "t" },
    { type: "respond", threadId: "t1", requestId: "", allow: true },
    { type: "respond", threadId: "t1", requestId: "q", allow: "yes" },
    { type: "mode", threadId: "t1" },
    { type: "interrupt", threadId: "t1" },
    { type: "explode", threadId: "t1" },
  ];
  for (const m of bad) assert.throws(() => command(m as Mutation), Error, JSON.stringify(m));
});

// --- describe ----------------------------------------------------------------

test("describe maps projects, threads, instance-scoped harnesses and known usage", async () => {
  const d = await demo();
  const data = d.data;
  assert.deepEqual(data.projects.map((p) => [p.title, p.path]), [["relay", "C:\\work\\relay"]]);
  assert.ok(data.threads.length >= 1);
  assert.deepEqual(data.harnesses.slice(0, 2).map((h) => [h.id, h.label]), [["codex", "Codex"], ["claude", "Claude"]]);
  assert.deepEqual(data.harnesses[0]!.models[0], codex, "default model first");
  assert.equal(data.harnesses[0]!.usage, "session 12% used · weekly 38% used");
  assert.equal(data.threadId, d.snap.projection!.thread.id);
  assert.deepEqual(data.selection, codex);
  assert.equal(data.plan, false);
  assert.match(data.mode!, /^default · /);
  assert.equal(data.limited, false);
  assert.equal(data.activeRunId, undefined);
  await d.close();
});

test("usage is never guessed: missing, unavailable, access-needed or windowless limits stay unknown", async () => {
  const d = await demo();
  const variants: Array<(p: ServerProvider) => ServerProvider> = [
    ({ usageLimits, ...p }) => p as ServerProvider,
    (p) => ({ ...p, usageLimits: { checkedAt: p.usageLimits!.checkedAt, windows: [] } }),
    (p) => ({ ...p, usageLimits: { ...p.usageLimits!, unavailable: { reason: "probeFailed" } } }),
    (p) => ({ ...p, usageLimits: { ...p.usageLimits!, needsUsageAccess: true } }),
  ];
  for (const v of variants) {
    const h = describe(withProviders(d.snap, (ps) => ps.map((p) => (p.instanceId === "codex" ? v(p) : p)))).harnesses;
    assert.equal(h[0]!.usage, undefined);
    assert.equal("usage" in h[0]!, false);
    assert.ok(h[1]!.usage, "the other harness keeps its real usage");
  }
  await d.close();
});

test("two instances of one driver stay distinct; unusable providers offer no models", async () => {
  const d = await demo();
  const s = withProviders(d.snap, (ps) => [
    ...ps.slice(0, 2),
    { ...ps[0]!, instanceId: "codex_work" as ServerProvider["instanceId"], continuation: { groupKey: "codex-work" } },
    { ...ps[1]!, instanceId: "claude_off" as ServerProvider["instanceId"], displayName: "Claude Off", auth: { status: "unauthenticated" } },
  ]);
  const h = describe(s).harnesses;
  assert.deepEqual(h.map((x) => x.label), ["Codex (codex)", "Claude", "Codex (codex_work)", "Claude Off"]);
  assert.equal(h[2]!.models[0]!.instanceId, "codex_work");
  assert.deepEqual(h[3]!.models, []);
  await d.close();
});

test("persisted model options are kept in the harness model list and selection", async () => {
  const d = await demo();
  const opts = { ...codex, options: [{ id: "reasoningEffort", value: "high" }] } as ModelSelection;
  const s = withProjection(d.snap, (p) => ({ ...p, thread: { ...p.thread, modelSelection: opts } }));
  const shell = { ...s.shell!, threads: s.shell!.threads.map((t) => (t.id === s.projection!.thread.id ? { ...t, modelSelection: opts } : t)) };
  const data = describe({ ...s, shell });
  assert.equal(data.selection, opts);
  assert.equal(data.harnesses[0]!.models[0], opts);
  await d.close();
});

test("same-thread harness switch: handoff predicted, committed and shown", async () => {
  const d = await demo();
  const threadId = d.data.threadId!;
  const empty = withProjection(d.snap, (p) => ({ ...p, visibleTurnItems: [] }));
  assert.equal(needsHandoff(empty, claude), false, "empty thread has nothing to hand off");
  const before = d.data.lines.filter((l) => l.role === "user").length;
  await d.run({ type: "send", threadId, text: "first", selection: codex, delivery: "start" });
  assert.equal(needsHandoff(d.snap, codex), false);
  assert.equal(needsHandoff(d.snap, { ...codex, model: "other-model" } as ModelSelection), false, "same instance model change");
  assert.equal(needsHandoff(d.snap, claude), true);
  await d.run({ type: "send", threadId, text: "continue", selection: claude, delivery: "start" });
  const data = d.data;
  assert.equal(data.threadId, threadId, "still one thread");
  assert.deepEqual(data.selection, claude);
  assert.ok(data.lines.some((l) => l.label === "handoff" && /Codex → Claude/.test(l.text)), JSON.stringify(data.lines));
  assert.deepEqual(data.lines.filter((l) => l.role === "user").slice(before).map((l) => l.text), ["first", "continue"]);
  assert.equal(data.lines.filter((l) => l.role === "assistant").at(-1)!.label, "Claude");
  await d.close();
});

test("a same-account instance switch still needs confirmation", async () => {
  const d = await demo();
  const threadId = d.data.threadId!;
  await d.run({ type: "send", threadId, text: "first", selection: codex, delivery: "start" });
  const twin = { instanceId: "codex_twin", model: codex.model } as ModelSelection;
  const shared = withProviders(d.snap, (ps) => [...ps, { ...ps[0]!, instanceId: twin.instanceId }]);
  assert.equal(needsHandoff(shared, twin), true);
  await d.close();
});

test("approval request: live is decidable with detail and scope; stale or rejected is view-only", async () => {
  const d = await demo();
  const threadId = d.data.threadId!;
  await d.run({ type: "send", threadId, text: "approval demo", selection: codex, delivery: "start" });
  let data = d.data;
  assert.ok(data.activeRunId);
  assert.equal(data.requests.length, 1);
  const r = data.requests[0]!;
  assert.equal(r.title, "Codex wants to run a command");
  assert.match(r.detail, /^Allow fixture command `npm test`\?\n/, "the full command is always in the detail");
  assert.ok(data.lines.some((l) => l.label === "approval" && l.text.startsWith("run a command · ")));
  assert.match(r.detail, /nothing runs without your decision/);
  assert.match(r.detail, /Codex · approval-required/);
  assert.equal(r.canDecide, true);
  // A request that can no longer be answered in place.
  const stale = withProjection(d.snap, (p) => ({
    ...p, runtimeRequests: p.runtimeRequests.map((q) => ({ ...q, responseCapability: { type: "not_resumable" as const, reason: "session restarted" } })),
  }));
  const card = describe(stale).requests[0]!;
  assert.equal(card.canDecide, false);
  assert.match(card.detail, /session restarted/);
  // Expired requests disappear.
  const expired = withProjection(d.snap, (p) => ({ ...p, runtimeRequests: p.runtimeRequests.map((q) => ({ ...q, status: "expired" as const })) }));
  assert.deepEqual(describe(expired).requests, []);
  // Answering it resolves it; a second answer to the same id is rejected by the server.
  await d.run({ type: "respond", threadId, requestId: r.id, allow: true });
  data = d.data;
  assert.deepEqual(data.requests, []);
  assert.equal(data.activeRunId, undefined);
  await assert.rejects(d.run({ type: "respond", threadId, requestId: r.id, allow: true }));
  await d.close();
});

test("file approval shows the full path and what would be written", async () => {
  const d = await demo();
  await d.run({ type: "send", threadId: d.data.threadId!, text: "approval demo", selection: codex, delivery: "start" });
  const s = withProjection(d.snap, (p) => {
    const ask = p.turnItems.find((i) => i.type === "approval_request")!;
    const { requestId: _r, requestKind: _k, prompt: _p, options: _o, ...rest } = ask as typeof ask & Record<string, unknown>;
    const body = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join("\n");
    const edit = { ...rest, id: `${ask.id}:edit`, type: "file_change", status: "running", fileName: "C:\\elsewhere\\hello.txt", newStr: body } as unknown as typeof ask;
    return {
      ...p,
      turnItems: [...p.turnItems.map((i) => (i === ask ? { ...i, requestKind: "file-change" as const, prompt: "hello.txt" } as typeof i : i)), edit],
      runtimeRequests: p.runtimeRequests.map((q) => ({ ...q, kind: "file-change" as const })),
    };
  });
  const card = describe(s).requests[0]!;
  assert.equal(card.title, "Codex wants to change a file");
  const detail = card.detail.split("\n");
  assert.deepEqual(detail.slice(0, 2), ["C:\\elsewhere\\hello.txt", "+ line 1"]);
  assert.ok(detail.includes("… 3 more lines"), card.detail);
  await d.close();
});

test("user input is shown but never decidable here", async () => {
  const d = await demo();
  await d.run({ type: "send", threadId: d.data.threadId!, text: "approval demo", selection: codex, delivery: "start" });
  const s = withProjection(d.snap, (p) => ({
    ...p,
    runtimeRequests: p.runtimeRequests.map((q) => ({ ...q, kind: "user_input" as const })),
    turnItems: p.turnItems.map((i) => (i.type === "approval_request"
      ? { ...i, type: "user_input_request", questions: [{ id: "q", header: "H", question: "Q?", options: [] }] } as unknown as typeof i : i)),
  }));
  const card = describe(s).requests[0]!;
  assert.equal(card.canDecide, false);
  await d.close();
});

test("interrupted turn: run cleared, partial output kept, interrupt shown", async () => {
  const d = await demo();
  const threadId = d.data.threadId!;
  await d.run({ type: "send", threadId, text: "approval demo", selection: codex, delivery: "start" });
  const runId = d.data.activeRunId!;
  assert.equal(d.data.canSteer, false, "demo provider declares no steering");
  await d.run({ type: "interrupt", threadId, runId });
  const data = d.data;
  assert.equal(data.activeRunId, undefined);
  assert.deepEqual(data.requests, []);
  assert.ok(data.lines.some((l) => l.role === "user" && l.text === "approval demo"));
  assert.ok(data.lines.some((l) => l.role === "system" && /interrupted/i.test(l.text)));
  await d.close();
});

test("steering follows declared provider capabilities", async () => {
  const d = await demo();
  await d.run({ type: "send", threadId: d.data.threadId!, text: "approval demo", selection: codex, delivery: "start" });
  const s = withProjection(d.snap, (p) => ({
    ...p,
    providerSessions: p.providerSessions.map((x) => ({
      ...x, capabilities: { ...x.capabilities, turns: { ...x.capabilities.turns, supportsActiveSteering: true } },
    })),
  }));
  assert.equal(describe(s).canSteer, true);
  const none = withProjection(s, (p) => ({ ...p, providerSessions: [] }));
  assert.equal(describe(none).canSteer, true, "before the session attaches, T3 keeps the message for its turn");
  await d.close();
});

test("usage-limit failure marks the thread limited; scheduled auto-resume is surfaced", async () => {
  const d = await demo();
  const threadId = d.data.threadId!;
  await d.run({ type: "send", threadId, text: "quota demo", selection: codex, delivery: "start" });
  // A clock inside the fixture's limit: one hour before the reset the demo reports.
  const reset = Date.parse(d.snap.shell!.threads.find((t) => t.id === threadId)!.usageLimitResetAt!);
  const now = reset - 3600_000;
  let data = describe(d.snap, now);
  assert.equal(data.limited, true);
  assert.equal(data.harnesses[0]!.limited, true);
  assert.equal(data.harnesses[1]!.limited, undefined, "only the limited instance is marked");
  assert.match(data.harnesses[0]!.resets!, /^resets /);
  assert.equal(describe(d.snap, reset + 1).limited, false, "a limit that has reset no longer blocks");
  assert.equal(data.recovery, undefined, "armed without auto-resume is not a race");
  assert.ok(data.lines.some((l) => l.label === "limit"));
  assert.match(data.harnesses[0]!.usage!, /weekly 100% used$/);
  assert.doesNotMatch(JSON.stringify([data.harnesses, data.lines.filter((l) => l.label === "limit")]), /\d{4}-\d\d-\d\dT/, "no raw ISO times");
  const shell = { ...d.snap.shell!, threads: d.snap.shell!.threads.map((t) => (t.id === threadId && t.limitRecovery ? { ...t, limitRecovery: { ...t.limitRecovery, autoResume: true } } : t)) };
  data = describe({ ...d.snap, shell }, now);
  assert.match(data.recovery!, /^auto-resume at /);
  await d.close();
});

test("server text cannot inject terminal control sequences", async () => {
  const d = await demo();
  await d.run({ type: "send", threadId: d.data.threadId!, text: "hi \u001b[31mred\u001b[0m\u0007 there", selection: codex, delivery: "start" });
  const user = d.data.lines.findLast((l) => l.role === "user")!;
  assert.equal(user.text, "hi red there");
  await d.close();
});

test("no shell or projection yields empty data without guessing", () => {
  const data = describe({ connection: "ready" });
  assert.deepEqual([data.projects, data.threads, data.harnesses, data.lines, data.requests], [[], [], [], [], []]);
  assert.equal(data.threadId, undefined);
  assert.equal(data.limited, false);
});

test("limited and resets come from exhausted windows, in human local time", async () => {
  const d = await demo();
  const now = new Date(2026, 11, 11, 2, 0).getTime(); // a Friday, local time
  const at = (day: number, h: number, m: number) => new Date(2026, 11, day, h, m).toISOString();
  const codexWith = (windows: object[]) => describe(withProviders(d.snap, (ps) => ps.map((p) =>
    (p.instanceId === "codex" ? { ...p, usageLimits: { ...p.usageLimits!, windows } } as ServerProvider : p))), now).harnesses[0]!;
  const win = (kind: string, usedPercent: number, resetsAt?: string, extra = {}) =>
    ({ id: kind, kind, label: kind === "session" ? "Session" : "Weekly", usedPercent, ...(resetsAt ? { resetsAt } : {}), ...extra });

  let h = codexWith([win("session", 100, at(11, 6, 56)), win("weekly", 16, at(12, 7, 30))]);
  assert.deepEqual([h.usage, h.limited, h.resets], ["session 100% used · weekly 16% used", true, "resets 6:56 AM"]);
  h = codexWith([win("session", 100, at(11, 6, 56)), win("weekly", 100, at(12, 7, 30))]);
  assert.equal(h.resets, "resets Sat 7:30 AM", "the last blocking window decides");
  h = codexWith([win("session", 100, at(11, 1, 0))]);
  assert.equal(h.limited, undefined, "a window past its reset is not a limit");
  h = codexWith([win("weekly", 100, at(25, 7, 30))]);
  assert.equal(h.resets, "resets Dec 25, 7:30 AM");
  h = codexWith([win("weekly", 100, at(12, 7, 30), { modelIds: [codex.model] })]);
  assert.equal(h.limited, undefined, "a cap on one model does not limit the harness");
  await d.close();
});

test("T3's configured default is used for new threads when it can run; missing settings are fine", async () => {
  const d = await demo();
  const projectId = d.data.projects[0]!.id;
  assert.equal(defaultSelection({ connection: "ready" }, projectId), undefined);
  assert.equal(defaultSelection(d.snap, "unknown"), undefined);
  const withSettings = (settings: object, edit = (p: ServerProvider) => p): Snapshot => {
    const s = withProviders(d.snap, (ps) => ps.map(edit));
    return { ...s, config: { ...s.config!, settings: { ...DEFAULT_SERVER_SETTINGS, projectSettingsFolded: true, ...settings } } as ServerConfig };
  };
  assert.deepEqual(defaultSelection(withSettings({ defaultModelSelection: claude }), projectId), claude);
  assert.deepEqual(defaultSelection(withSettings({ defaultModelSelection: claude, projectSettingsOverrides: { [projectId]: { defaultModelSelection: codex } } }), projectId), codex);
  const starting = withSettings({ defaultModelSelection: claude }, (p) => (p.instanceId === "claude" ? { ...p, status: "warning", models: [] } : p));
  assert.deepEqual(defaultSelection(starting, projectId), claude, "kept while it starts up");
  const signedOut = withSettings({ defaultModelSelection: claude }, (p) => (p.instanceId === "claude" ? { ...p, auth: { status: "unauthenticated" } } : p));
  assert.equal(defaultSelection(signedOut, projectId), undefined);
  await d.close();
});

test("the empty thread a T3 server creates for itself is labelled", async () => {
  const d = await demo();
  const threads = d.snap.shell!.threads.map((t) => ({
    ...t, title: "New thread", createdBy: "system" as const, creationSource: "server" as const, itemCount: 0, latestUserMessageAt: null,
  }));
  const s = { ...d.snap, shell: { ...d.snap.shell!, threads } };
  assert.equal(describe(s).threads[0]!.title, "New thread (empty, made by T3)");
  const used = { ...d.snap, shell: { ...d.snap.shell!, threads: threads.map((t) => ({ ...t, itemCount: 2 })) } };
  assert.equal(describe(used).threads[0]!.title, "New thread");
  await d.close();
});

test("chat list: newest first; agents' own threads and archived ones are hidden unless open", async () => {
  const d = await demo();
  const base = d.snap.shell!.threads[0]!;
  const at = (iso: string) => DateTime.makeUnsafe(iso);
  const make = (id: string, over: object) => ({ ...base, id: ThreadId.make(id), title: id, latestUserMessageAt: at("2026-12-01T00:00:00Z"), ...over });
  const child = { ...base.lineage, parentThreadId: ThreadId.make("old"), relationshipToParent: "subagent" as const };
  const threads = [
    make("old", {}), make("child", { lineage: child }), make("archived", { archivedAt: at("2026-12-02T00:00:00Z") }),
    make("new", { latestUserMessageAt: at("2026-12-05T00:00:00Z") }),
    make("untouched", { latestUserMessageAt: null, updatedAt: at("2026-12-03T00:00:00Z") }),
    make("fork", { latestUserMessageAt: at("2026-11-01T00:00:00Z"), lineage: { ...child, relationshipToParent: "fork" as const } }),
  ];
  const { projection: _, ...rest } = d.snap;
  const s = { ...rest, shell: { ...d.snap.shell!, threads } } as Snapshot;
  assert.deepEqual(describe(s).threads.map((t) => t.id), ["new", "untouched", "old", "fork"]);
  await d.close();
});
