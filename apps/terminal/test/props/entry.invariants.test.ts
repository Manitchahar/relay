// B66–B76 (bugs found by hand, checked on current code) and I-entry-1..23
// (implicit invariants of src/main.tsx and src/demo.ts).
//
// Evidence is BOUNDED unless a test says otherwise: every enumeration states
// its alphabet and bound. See ledger/entry.md for the written arguments.
// Tests marked todo execute their assertions and fail today; node:test
// reports them as todo so the suite stays green while the bug stays visible.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ModelSelection, OrchestrationV2Command } from "@t3tools/contracts";
import type { Engine, Snapshot, View } from "../../src/api.ts";
import { createController } from "../../src/controller.ts";
import { createDemo, SEED_THREAD_ID } from "../../src/demo.ts";
import {
  formatExitSummary,
  HELP_TEXT,
  hostMode,
  parseArgs,
  runMain,
  teardownStack,
  UsageError,
  type CliOptions,
  type LaunchedStack,
} from "../../src/main.tsx";
import { words } from "./model.ts";
import { fc, options } from "./support.ts";

const APP_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CWD = resolve(APP_ROOT, "prop-base");
const CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/;
const cmd = (v: unknown): OrchestrationV2Command => v as OrchestrationV2Command;
const sel = (instanceId: string, model: string): ModelSelection =>
  ({ instanceId, model }) as unknown as ModelSelection;
const CODEX = sel("codex", "gpt-6.3-astra");
const CLAUDE = sel("claude", "claude-opus-5-5");
const SEED = "thread:relay-demo";
const tick = async (n = 1): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
};
async function waitFor(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await new Promise<void>((r) => setImmediate(r));
  }
  assert.fail(`timed out waiting for ${what}`);
}

function startDemo(cwd: string = CWD): { engine: Engine; snaps: Snapshot[]; latest: () => Snapshot } {
  const engine = createDemo(cwd);
  const snaps: Snapshot[] = [];
  engine.subscribe((s) => { snaps.push(s); });
  return { engine, snaps, latest: () => snaps[snaps.length - 1]! };
}

let msgN = 0;
async function send(
  engine: Engine, text: string, selection: ModelSelection,
  mode: unknown = { type: "start_immediately" }, threadId: string = SEED,
): Promise<void> {
  msgN += 1;
  await engine.dispatch(cmd({
    type: "message.dispatch", commandId: `command:inv-${msgN}`, threadId,
    messageId: `message:inv-${msgN}`, text, attachments: [], modelSelection: selection,
    dispatchMode: mode, createdBy: "user", creationSource: "web",
  }));
}

async function respond(engine: Engine, requestId: string, decision: string, threadId: string = SEED): Promise<void> {
  msgN += 1;
  await engine.dispatch(cmd({
    type: "runtime-request.respond", commandId: `command:inv-${msgN}`, threadId, requestId, decision,
  }));
}

const proj = (s: Snapshot) => {
  assert.ok(s.projection, `expected a projection, connection=${s.connection}`);
  return s.projection;
};
const shellOf = (s: Snapshot, tid: string = SEED) => {
  const t = s.shell?.threads.find((x) => x.id === tid) ?? s.shell?.archivedThreads.find((x) => x.id === tid);
  assert.ok(t, `shell must list ${tid}`);
  return t;
};

/** Timestamp-free semantic view of the selected thread's snapshot. */
function semantic(s: Snapshot): unknown {
  const p = s.projection;
  if (!p) return { connection: s.connection };
  const pick = (o: object): Record<string, unknown> => {
    const r: Record<string, unknown> = {};
    for (const k of ["type", "status", "text", "message", "summary", "input", "output", "requestId"]) {
      if (k in o) r[k] = (o as Record<string, unknown>)[k] ?? null;
    }
    return r;
  };
  return {
    connection: s.connection,
    thread: { id: p.thread.id, instance: p.thread.providerInstanceId, model: p.thread.modelSelection.model, interaction: p.thread.interactionMode },
    runs: p.runs.map((r) => ({ id: r.id, ordinal: r.ordinal, status: r.status, instance: r.providerInstanceId, model: r.modelSelection.model, handoff: r.contextHandoffId })),
    messages: p.messages.map((m) => ({ id: m.id, role: m.role, text: m.text, runId: m.runId })),
    requests: p.runtimeRequests.map((r) => ({ id: r.id, status: r.status, decision: r.decision ?? null })),
    items: p.turnItems.map(pick),
    handoffs: p.contextHandoffs.map((h) => ({ id: h.id, to: h.targetRunId, summary: h.summaryText })),
    shellThreads: (s.shell?.threads ?? []).map((t) => ({ id: t.id, status: t.status, activeRunId: t.activeRunId, latestRunId: t.latestRunId, pending: t.pendingRuntimeRequest?.id ?? null, instance: t.providerInstanceId, lastErrorClass: t.lastErrorClass ?? null })),
    providers: (s.config?.providers ?? []).map((pr) => ({ id: pr.instanceId, weekly: pr.usageLimits?.windows.find((w) => w.kind === "weekly")?.usedPercent ?? null })),
  };
}

// ---------------------------------------------------------------------------
// B66: demo startup and the first message (README.md:128-129, --help text)
// ---------------------------------------------------------------------------

test(
  "B66: demo startup opens the seed thread so the first Tab+send hands off in the same thread",
  async () => {
    const { engine } = startDemo();
    const controller = createController(engine, CWD, undefined, SEED_THREAD_ID); // as defaultLaunch does
    try {
      await tick(10);
      assert.equal(controller.getView().thread, "Demo: handoff, approval, quota",
        "demo must open on its seed thread, not an empty draft");
      controller.act({ type: "cycle", step: 1 });
      controller.act({ type: "draft", text: "continue on the other harness" });
      controller.act({ type: "submit" });
      await tick(20);
      const dlg = controller.getView().dialog;
      if (dlg && dlg.kind === "confirm") {
        const sendItem = dlg.items.find((i) => i.id === "send") ?? dlg.items[1];
        controller.act({ type: "choose", id: sendItem!.id });
        await tick(20);
      }
      const snaps: Snapshot[] = [];
      engine.subscribe((s) => { snaps.push(s); });
      const p = proj(snaps[snaps.length - 1]!);
      assert.equal(p.thread.id, SEED, "first message must land in the seed thread");
      assert.equal(p.contextHandoffs.length, 1, "Tab+send on the seed thread must hand off once");
      assert.ok(p.messages.some((m) => m.text === "continue on the other harness"));
    } finally {
      controller.dispose();
      await engine.close();
    }
  },
);

// ---------------------------------------------------------------------------
// B67: scene triggers (demo.ts dispatchMessage)
// ---------------------------------------------------------------------------

test(
  "B67: demo scenes trigger only on the exact scene phrases, not on mere mentions",
  async () => {
    // The documented exact phrases must still trigger their scenes.
    {
      const { engine, latest } = startDemo();
      await send(engine, "quota demo", CODEX);
      assert.equal(proj(latest()).runs.at(-1)?.status, "failed");
      assert.equal(shellOf(latest()).lastErrorClass, "usage_limit");
      await engine.close();
    }
    {
      const { engine, latest } = startDemo();
      await send(engine, "approval demo", CODEX);
      assert.equal(proj(latest()).runtimeRequests.length, 1);
      assert.equal(proj(latest()).runtimeRequests[0]?.status, "pending");
      await engine.close();
    }
    // Mere mentions are ordinary messages.
    const mentions: [string, string][] = [
      ["Please summarize the quota policy for this repo", "quota"],
      ["Explain the approval process in this repo; do not run anything", "approval"],
      ["What is a disapproval from leadership?", "approval-substring"],
      ["quotas are discussed in chapter three", "quota-substring"],
      ["What does the quota demo show?", "quota-phrase"],
      ["Do not start an approval demo yet", "approval-phrase"],
    ];
    for (const [text, label] of mentions) {
      const { engine, latest } = startDemo();
      await send(engine, text, CODEX);
      const p = proj(latest());
      assert.equal(p.runs.at(-1)?.status, "completed", `${label} mention must complete normally: ${text}`);
      assert.equal(p.runtimeRequests.filter((r) => r.status === "pending").length, 0, `${label} mention must not open a request`);
      assert.ok(!p.turnItems.some((i) => i.type === "error"), `${label} mention must not fail with an error item`);
      const codexWeekly = latest().config?.providers.find((x) => x.instanceId === "codex")?.usageLimits?.windows.find((w) => w.kind === "weekly")?.usedPercent;
      assert.notEqual(codexWeekly, 100, `${label} mention must not pin the harness at 100%`);
      await engine.close();
    }
  },
);

// ---------------------------------------------------------------------------
// B68: queue_after_active (turns.ts maps "queue" delivery to this mode)
// ---------------------------------------------------------------------------

test(
  "B68: a message chosen to queue after this turn does not run until the active turn finishes",
  async () => {
    // Queueing while idle behaves like a normal send.
    {
      const { engine, latest } = startDemo();
      await send(engine, "queued while idle", CODEX, { type: "queue_after_active" });
      assert.equal(proj(latest()).runs.at(-1)?.status, "completed");
      await engine.close();
    }
    const { engine, latest } = startDemo();
    await send(engine, "approval demo", CODEX);
    const pendingId = shellOf(latest()).pendingRuntimeRequest!.id;
    await send(engine, "second message", CODEX, { type: "queue_after_active" });
    const p1 = proj(latest());
    const answeredSecond = p1.messages.some((m) => m.role === "assistant" && m.text.includes("second message"));
    assert.equal(answeredSecond, false, "queued message must not be answered while the active turn waits");
    assert.equal(p1.runs.find((r) => r.status === "waiting")?.id, shellOf(latest()).activeRunId);
    await respond(engine, pendingId, "accept");
    const p2 = proj(latest());
    const assistantTexts = p2.messages.filter((m) => m.role === "assistant").map((m) => m.text);
    const allowedIdx = assistantTexts.findIndex((t) => t.includes("Allowed"));
    const secondIdx = assistantTexts.findIndex((t) => t.includes("second message"));
    assert.ok(allowedIdx >= 0 && secondIdx > allowedIdx,
      `queued reply must come after the active turn's reply: ${JSON.stringify(assistantTexts)}`);
    await engine.close();
  },
);

// ---------------------------------------------------------------------------
// B69: linked entry point (bundled relay through directory links)
// ---------------------------------------------------------------------------

const DIST_BUNDLE = join(APP_ROOT, "dist", "relay.mjs");

test(
  "B69: the bundled relay reached through directory links runs and returns the documented codes",
  { skip: existsSync(DIST_BUNDLE) ? false : "dist/relay.mjs not built in this checkout" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "relay entry link ä-"));
    try {
      let target = join(APP_ROOT, "dist");
      for (let i = 0; i < 2; i++) {
        const link = join(dir, `bundle link ${i} ä`);
        await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
        target = link;
      }
      // Dot segments and a foreign cwd: reaching the same file the long way.
      const entry = join(target, "..", "bundle link 1 ä", ".", "relay.mjs");
      const help = spawnSync(process.execPath, [entry, "--help"], { cwd: dir, encoding: "utf8", timeout: 30_000 });
      assert.equal(help.status, 0, `linked --help stderr=${help.stderr}`);
      assert.match(help.stdout, /Usage:/);
      const bogus = spawnSync(process.execPath, [entry, "--bogus"], { cwd: dir, encoding: "utf8", timeout: 30_000 });
      assert.equal(bogus.status, 2, `linked --bogus stdout=${bogus.stdout} stderr=${bogus.stderr}`);
      assert.match(bogus.stderr, /unknown option --bogus/);
      assert.equal(bogus.stdout, "");
      const bare = spawnSync(process.execPath, [entry], { cwd: dir, encoding: "utf8", timeout: 30_000 });
      assert.equal(bare.status, 2, `linked bare run stdout=${bare.stdout} stderr=${bare.stderr}`);
      assert.match(bare.stderr, /interactive terminal/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

// ---------------------------------------------------------------------------
// B70: demo Engine contract over exhaustive sequences (rules that hold)
// ---------------------------------------------------------------------------

type DemoOp = "sendCodex" | "sendApproval" | "sendQuota" | "sendClaude" | "approve" | "decline" | "interrupt" | "queueIdle";
const B70_OPS: readonly DemoOp[] = ["sendCodex", "sendApproval", "sendQuota", "sendClaude", "approve", "decline", "interrupt", "queueIdle"];

async function runB70Sequence(seq: readonly DemoOp[]): Promise<void> {
  const { engine, latest } = startDemo();
  const terminalStatus = new Map<string, string>();
  const validate = (ctx: string): void => {
    const p = proj(latest());
    p.runs.forEach((r, i) => assert.equal(r.ordinal, i + 1, `${ctx}: run ordinal`));
    assert.equal(new Set(p.runs.map((r) => r.id)).size, p.runs.length, `${ctx}: run ids unique`);
    assert.equal(new Set(p.messages.map((m) => m.id)).size, p.messages.length, `${ctx}: message ids unique`);
    for (const r of p.runs) {
      const before = terminalStatus.get(r.id);
      if (before) assert.equal(r.status, before, `${ctx}: terminal run ${r.id} changed ${before} -> ${r.status}`);
      if (["completed", "failed", "interrupted", "cancelled"].includes(r.status)) terminalStatus.set(r.id, r.status);
    }
  };
  validate("initial");
  for (let i = 0; i < seq.length; i++) {
    const op = seq[i]!;
    try {
      if (op === "sendCodex" || op === "sendApproval" || op === "sendQuota" || op === "sendClaude" || op === "queueIdle") {
        const text = op === "sendApproval" ? "approval demo" : op === "sendQuota" ? "quota demo" : "hello there";
        const selection = op === "sendClaude" ? CLAUDE : CODEX;
        await send(engine, text, selection, op === "queueIdle" ? { type: "queue_after_active" } : { type: "start_immediately" });
      } else if (op === "approve" || op === "decline") {
        const pendingId = shellOf(latest()).pendingRuntimeRequest?.id;
        if (pendingId) {
          const first = op === "approve" ? "accept" : "decline";
          const second = op === "approve" ? "decline" : "accept";
          await respond(engine, pendingId, first);
          // One answer per approval: the same request can never be answered twice.
          await assert.rejects(respond(engine, pendingId, second), Error, "second answer must be refused");
          await assert.rejects(respond(engine, pendingId, first), Error, "repeated answer must be refused");
        }
      } else {
        const p = proj(latest());
        const lastRun = p.runs[p.runs.length - 1];
        const pendingId = shellOf(latest()).pendingRuntimeRequest?.id;
        const pendingRunId = shellOf(latest()).activeRunId;
        const targetedPending = pendingId !== undefined && pendingRunId === lastRun?.id;
        if (lastRun) {
          msgN += 1;
          await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: SEED, runId: lastRun.id }));
        }
        if (pendingId) {
          const req = proj(latest()).runtimeRequests.find((r) => r.id === pendingId);
          if (targetedPending) {
            assert.equal(req?.status, "cancelled", "interrupting the pending run must cancel its request");
            await assert.rejects(respond(engine, pendingId, "accept"), Error, "interrupted request must not be answerable");
          } else {
            assert.equal(req?.status, "pending", "interrupting another run must leave the pending request alone");
          }
        }
      }
    } catch (e) {
      if (e instanceof assert.AssertionError) throw e;
      assert.fail(`op ${i} ${op} rejected unexpectedly: ${e instanceof Error ? e.message : String(e)}`);
    }
    validate(`op ${i} ${op}`);
  }
  await engine.close();
  await engine.close();
}

test("B70: demo contract holds over exhaustive sequences: one answer per approval, stop, handoff-by-send, close", async () => {
  let count = 0;
  for (const seq of words(B70_OPS, 3)) {
    count += 1;
    await runB70Sequence(seq);
  }
  assert.equal(count, 1 + 8 + 64 + 512);

  // Handoff by send: exactly one, attributed to the new run on the new harness.
  const { engine, latest } = startDemo();
  await send(engine, "hello codex", CODEX);
  await send(engine, "hello claude", CLAUDE);
  const p = proj(latest());
  assert.equal(p.thread.id, SEED);
  assert.equal(p.contextHandoffs.length, 1);
  const handoffRun = p.runs.at(-1)!;
  assert.equal(handoffRun.providerInstanceId, "claude");
  assert.equal(p.contextHandoffs[0]?.targetRunId, handoffRun.id);
  assert.equal(handoffRun.contextHandoffId, p.contextHandoffs[0]?.id);
  await engine.close();
});

// ---------------------------------------------------------------------------
// B71–B74: further demo-contract defects found by the same enumeration
// ---------------------------------------------------------------------------

test(
  "B71: a second approval does not orphan the first pending request",
  async () => {
    const { engine, latest } = startDemo();
    await send(engine, "approval demo", CODEX);
    const firstId = proj(latest()).runtimeRequests[0]!.id;
    await send(engine, "approval demo", CODEX);
    const p = proj(latest());
    const pending = p.runtimeRequests.filter((r) => r.status === "pending");
    assert.deepEqual(pending.map((r) => r.id), [firstId], "the second approval waits for the first");
    // Answering one starts the next; every request that is ever pending must accept an answer.
    for (let left = 2; left > 0; left -= 1) {
      const req = proj(latest()).runtimeRequests.find((r) => r.status === "pending");
      assert.ok(req, "each approval is asked once");
      assert.equal(shellOf(latest()).pendingRuntimeRequest?.id, req.id, "the pending request is the one shown");
      await respond(engine, req.id, "accept");
    }
    assert.equal(proj(latest()).runtimeRequests.filter((r) => r.status === "pending").length, 0,
      "every pending request must be answerable");
    await engine.close();
  },
);

test(
  "B72: interrupt with an unknown runId does not interrupt the latest run",
  async () => {
    const { engine, latest } = startDemo();
    // Unknown id on an idle thread is a harmless no-op.
    const itemsBefore = proj(latest()).turnItems.length;
    msgN += 1;
    await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: SEED, runId: "run:bogus" }));
    assert.equal(proj(latest()).turnItems.length, itemsBefore);
    // Unknown id while an approval waits must not cancel it.
    await send(engine, "approval demo", CODEX);
    const pendingId = shellOf(latest()).pendingRuntimeRequest!.id;
    msgN += 1;
    await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: SEED, runId: "run:bogus" }));
    assert.equal(proj(latest()).runtimeRequests.find((r) => r.id === pendingId)?.status, "pending",
      "unknown runId must leave the pending request alone");
    assert.equal(proj(latest()).runs.at(-1)?.status, "waiting");
    await engine.close();
  },
);

test(
  "B73: provider.switch hands off once, on the next run, with the right endpoints",
  async () => {
    const { engine, latest } = startDemo();
    msgN += 1;
    await engine.dispatch(cmd({
      type: "provider.switch", commandId: `command:inv-${msgN}`, threadId: SEED, modelSelection: CLAUDE,
    }));
    await send(engine, "hello after switch", CLAUDE);
    const p = proj(latest());
    const handoffItems = p.turnItems.filter((i) => i.type === "handoff");
    assert.equal(handoffItems.length, 1, `switch+send must hand off exactly once, got ${handoffItems.length}`);
    assert.equal(p.contextHandoffs.length, 1);
    const item = handoffItems[0] as unknown as { fromProviderInstanceIds: string[]; toProviderInstanceId: string; runId: string };
    assert.deepEqual(item.fromProviderInstanceIds, ["codex"]);
    assert.equal(item.toProviderInstanceId, "claude");
    const targetRun = p.runs.find((r) => r.id === item.runId);
    assert.equal(targetRun?.providerInstanceId, "claude", "handoff must be attributed to a run on the target harness");
    await engine.close();
  },
);

test(
  "B74: thread.create with an existing threadId does not silently destroy the thread",
  async () => {
    const { engine, latest } = startDemo();
    msgN += 1;
    await engine.dispatch(cmd({
      type: "thread.create", commandId: `command:inv-${msgN}`, threadId: "thread:dup", projectId: "project:relay-demo",
      title: "Original", modelSelection: CODEX, runtimeMode: "approval-required", interactionMode: "default",
      branch: null, worktreePath: null,
    }));
    await send(engine, "hello in original", CODEX, { type: "start_immediately" }, "thread:dup");
    assert.ok(proj(latest()).messages.some((m) => m.text === "hello in original"));
    msgN += 1;
    await assert.rejects(engine.dispatch(cmd({
      type: "thread.create", commandId: `command:inv-${msgN}`, threadId: "thread:dup", projectId: "project:relay-demo",
      title: "Overwrite", modelSelection: CLAUDE, runtimeMode: "approval-required", interactionMode: "default",
      branch: null, worktreePath: null,
    })), Error, "duplicate thread.create must be refused");
    assert.ok(proj(latest()).messages.some((m) => m.text === "hello in original"), "history must survive");
    await engine.close();
  },
);

test(
  "B75: turn item ordinals are 0..n-1 with no duplicates after an approval",
  async () => {
    const { engine, latest } = startDemo();
    await send(engine, "approval demo", CODEX);
    const p = proj(latest());
    p.turnItems.forEach((item, i) => {
      assert.equal(item.ordinal, i, `turn item ${i} (${item.type}) has ordinal ${item.ordinal}`);
    });
    await engine.close();
  },
);

test(
  "B76: interrupting a terminal run (failed or already interrupted) changes nothing",
  async () => {
    // Failed run via the quota scene.
    {
      const { engine, latest } = startDemo();
      await send(engine, "quota demo", CODEX);
      const failedRun = proj(latest()).runs.at(-1)!;
      const itemsBefore = proj(latest()).turnItems.length;
      msgN += 1;
      await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: SEED, runId: failedRun.id }));
      const after = proj(latest()).runs.find((r) => r.id === failedRun.id);
      assert.equal(after?.status, "failed", "a failed run must stay failed when interrupted");
      assert.equal(proj(latest()).turnItems.length, itemsBefore, "no interrupt item may be appended for a terminal run");
      msgN += 1;
      await engine.dispatch(cmd({ type: "thread.stop", commandId: `command:inv-${msgN}`, threadId: SEED }));
      assert.equal(proj(latest()).runs.find((r) => r.id === failedRun.id)?.status, "failed", "thread.stop must not rewrite a failed run");
      await engine.close();
    }
    // Already-interrupted run: a second interrupt appends nothing.
    {
      const { engine, latest } = startDemo();
      await send(engine, "approval demo", CODEX);
      const runId = proj(latest()).runs.at(-1)!.id;
      msgN += 1;
      await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: SEED, runId }));
      assert.equal(proj(latest()).runs.at(-1)?.status, "interrupted");
      const itemsBefore = proj(latest()).turnItems.length;
      msgN += 1;
      await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: SEED, runId }));
      assert.equal(proj(latest()).turnItems.length, itemsBefore, "second interrupt of an interrupted run must be a no-op");
      await engine.close();
    }
  },
);

// ---------------------------------------------------------------------------
// I-entry-1: parseArgs exhaustive oracle, length <= 4 over a 16-token alphabet
// ---------------------------------------------------------------------------

const PARSE_ALPHABET = [
  "--demo", "--start", "--attach", "--ephemeral", "--help", "-h",
  "--t3-home", "--t3-bin", "--t3-home=hx", "--t3-home=", "--demo=1",
  "--bogus", "--", "-", "proj", "",
] as const;

/** Independent oracle written from README.md:66-71 and HELP_TEXT, not from parseArgs. */
function specParse(argv: readonly string[], cwd: string): CliOptions | undefined {
  const opts: CliOptions = { demo: false, start: false, attach: false, ephemeral: false, project: resolve(cwd), help: false };
  const seen = new Set<string>();
  let positional: string | undefined;
  let onlyPositional = false;
  const take = (flag: string): void => { if (seen.has(flag)) throw new Error("dup"); seen.add(flag); };
  const boolFlags = new Set(["--demo", "--start", "--attach", "--ephemeral"]);
  const valueFlags = new Map<string, "t3Home" | "t3Bin">([["--t3-home", "t3Home"], ["--t3-bin", "t3Bin"]]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!onlyPositional && arg === "--") { onlyPositional = true; continue; }
    if (!onlyPositional && (arg === "-h" || arg === "--help")) { take("--help"); opts.help = true; continue; }
    if (!onlyPositional && arg.startsWith("-") && arg !== "-") {
      const eq = arg.indexOf("=");
      const flag = eq === -1 ? arg : arg.slice(0, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      if (boolFlags.has(flag)) {
        take(flag);
        if (inline !== undefined) throw new Error("bool value");
        opts[flag.slice(2) as "demo" | "start" | "attach" | "ephemeral"] = true;
        continue;
      }
      const key = valueFlags.get(flag);
      if (key) {
        take(flag);
        let value = inline;
        if (value === undefined) {
          const next = argv[i + 1];
          if (next === undefined || (next.startsWith("-") && next !== "-")) throw new Error("missing value");
          value = next;
          i++;
        }
        if (!value.trim()) throw new Error("empty value");
        opts[key] = resolve(cwd, value);
        continue;
      }
      throw new Error("unknown");
    }
    if (positional !== undefined) throw new Error("extra positional");
    positional = arg;
  }
  if (positional !== undefined) {
    if (!positional.trim()) throw new Error("empty project");
    opts.project = resolve(cwd, positional);
  }
  if (opts.demo && (opts.start || opts.attach || opts.ephemeral || opts.t3Home !== undefined || opts.t3Bin !== undefined)) throw new Error("demo conflict");
  if (opts.attach && (opts.start || opts.ephemeral)) throw new Error("attach conflict");
  if (opts.ephemeral && opts.t3Home !== undefined) throw new Error("ephemeral conflict");
  return opts;
}

test("I-entry-1: parseArgs matches the documented rules for every argv up to length 4", () => {
  let count = 0;
  let okCount = 0;
  let errCount = 0;
  for (const argvSeq of words(PARSE_ALPHABET, 4)) {
    count += 1;
    const argv = [...argvSeq];
    let expected: CliOptions | undefined;
    let expectedError = false;
    try { expected = specParse(argv, CWD); } catch { expectedError = true; }
    if (expectedError) {
      errCount += 1;
      assert.throws(
        () => parseArgs(argv, CWD),
        (e: unknown) => e instanceof UsageError && e.exitCode === 2 && !CTRL_RE.test(e.message) && [...e.message].length <= 200,
        `argv=${JSON.stringify(argv)} must throw a bounded clean UsageError`,
      );
    } else {
      okCount += 1;
      assert.deepEqual(parseArgs(argv, CWD), expected, `argv=${JSON.stringify(argv)}`);
    }
  }
  assert.equal(count, 69_905);
  assert.ok(okCount > 0 && errCount > 0, `ok=${okCount} err=${errCount}`);
});

// ---------------------------------------------------------------------------
// I-entry-2: hostMode mapping over every parseable combination (bounded)
// ---------------------------------------------------------------------------

test("I-entry-2: hostMode maps every parseable flag set to the documented server choice", () => {
  const toks = ["--start", "--attach", "--ephemeral", "--demo", "--help", "proj", "--t3-home=hx"] as const;
  const modes = new Set<string>();
  let checked = 0;
  for (const seq of words(toks, 4)) {
    let opts: CliOptions;
    try { opts = parseArgs([...seq], CWD); } catch { continue; }
    if (opts.demo) continue; // demo never reaches hostMode (main.tsx defaultLaunch)
    checked += 1;
    const expected = opts.attach ? "attach" : opts.ephemeral ? "ephemeral" : opts.start ? "own" : "auto";
    assert.equal(hostMode(opts), expected, `argv=${JSON.stringify(seq)} opts=${JSON.stringify(opts)}`);
    modes.add(expected);
  }
  assert.ok(checked > 0);
  assert.deepEqual([...modes].sort(), ["attach", "auto", "ephemeral", "own"]);
});

// ---------------------------------------------------------------------------
// I-entry-3: --help anywhere never launches, never checks the project
// ---------------------------------------------------------------------------

test("I-entry-3: any argv containing --help/-h never starts a server or touches the project path", async () => {
  const toks = ["--help", "-h", "--bogus", "--demo", "--start", "proj", "--t3-home", "--version"] as const;
  let run = 0;
  for (const seq of words(toks, 3)) {
    const argv = [...seq];
    if (!argv.includes("--help") && !argv.includes("-h")) continue;
    run += 1;
    let launchCalls = 0;
    let checkCalls = 0;
    const out: string[] = [];
    const err: string[] = [];
    let expectedHelp = false;
    let expectedThrow = false;
    try { expectedHelp = parseArgs(argv, CWD).help; } catch { expectedThrow = true; }
    const code = await runMain(argv, {
      writeOut: (s) => { out.push(s); },
      writeErr: (s) => { err.push(s); },
      cwd: CWD,
      isTTY: false,
      signals: false,
      checkProject: async () => { checkCalls += 1; throw new Error("project must not be touched for --help"); },
      launch: async () => { launchCalls += 1; throw new Error("launch must not run for --help"); },
    });
    assert.equal(launchCalls, 0, `argv=${JSON.stringify(argv)}`);
    assert.equal(checkCalls, 0, `argv=${JSON.stringify(argv)}`);
    if (expectedThrow) {
      assert.equal(code, 2, `argv=${JSON.stringify(argv)}`);
      assert.equal(out.join(""), "");
    } else {
      assert.equal(expectedHelp, true, `argv=${JSON.stringify(argv)}`);
      assert.equal(code, 0, `argv=${JSON.stringify(argv)}`);
      assert.equal(out.join(""), HELP_TEXT);
      assert.equal(err.join(""), "");
    }
  }
  assert.ok(run > 100, `expected many help sequences, ran ${run}`);
});

// ---------------------------------------------------------------------------
// I-entry-4: documented flags are exactly the parsed long flags
// ---------------------------------------------------------------------------

test("I-entry-4: the long flags in HELP_TEXT and the README options table are exactly the flags parseArgs accepts", () => {
  const helpSection = HELP_TEXT.slice(HELP_TEXT.indexOf("Options:"), HELP_TEXT.indexOf("Arguments:"));
  const helpFlags = new Set([...helpSection.matchAll(/--[a-z][a-z0-9-]*/g)].map((m) => m[0]));
  assert.ok(helpSection.includes("-h"), "HELP_TEXT must document -h");

  const documented = new Set(helpFlags);
  const readmePath = join(APP_ROOT, "README.md");
  if (existsSync(readmePath)) {
    const readme = readFileSync(readmePath, "utf8");
    for (const line of readme.split(/\r?\n/)) {
      if (!line.startsWith("| `")) continue;
      for (const m of line.matchAll(/--[a-z][a-z0-9-]*/g)) documented.add(m[0]);
    }
  }
  const expected = new Set(["--demo", "--start", "--attach", "--ephemeral", "--t3-home", "--t3-bin", "--help"]);
  assert.deepEqual([...documented].sort(), [...expected].sort());

  // Every documented flag parses; undocumented candidates are usage errors.
  for (const flag of expected) {
    if (flag === "--t3-home" || flag === "--t3-bin") {
      assert.doesNotThrow(() => parseArgs([flag, "somepath"], CWD), flag);
      assert.doesNotThrow(() => parseArgs([`${flag}=somepath`], CWD), `${flag}=`);
    } else {
      assert.doesNotThrow(() => parseArgs([flag], CWD), flag);
    }
  }
  for (const flag of ["--version", "-v", "--ver", "--force", "--port", "--home", "--bin", "--demo2", "--ephemeral2"]) {
    assert.throws(() => parseArgs([flag], CWD), (e: unknown) => e instanceof UsageError, flag);
  }
  assert.throws(() => parseArgs(["--demo=1"], CWD), (e: unknown) => e instanceof UsageError);
});

// ---------------------------------------------------------------------------
// Fake launched stacks for runMain invariants
// ---------------------------------------------------------------------------

const STEP_NAMES = ["unmount", "dispose", "engine-close", "host-close"] as const;
interface FakeOpts {
  hasHost?: boolean;
  failWait?: boolean;
  viewThrows?: boolean;
  engineCloseGate?: Promise<void>;
}
function fakeStack(events: string[], o: FakeOpts = {}) {
  const captured: { quit?: () => void; resolveExit?: () => void } = {};
  let resolveExit!: () => void;
  const exited = new Promise<void>((r) => { resolveExit = r; });
  captured.resolveExit = resolveExit;
  const stack = {
    ...(o.hasHost ?? true ? {
      host: {
        owned: true,
        prepare: async () => { throw new Error("unused"); },
        close: async () => { events.push("host-close"); },
      },
    } : {}),
    engine: {
      subscribe: () => () => {},
      select: () => {},
      dispatch: async () => {},
      close: async () => {
        events.push("engine-close");
        if (o.engineCloseGate) await o.engineCloseGate;
      },
    },
    controller: {
      getView: (): View => {
        if (o.viewThrows) throw new Error("view unavailable");
        return {
          project: "relay", thread: "Demo thread", status: "idle", mode: "default",
          harnesses: [{ id: "codex", label: "Codex" }], selected: "codex",
          lines: [], draft: "", busy: false,
        };
      },
      subscribe: () => () => {},
      act: () => {},
      onQuit: (l: () => void) => { captured.quit = l; return () => {}; },
      dispose: () => { events.push("dispose"); },
    },
    app: {
      unmount: () => { events.push("unmount"); resolveExit(); },
      waitUntilExit: o.failWait
        ? async () => { throw new Error("ink died"); }
        : () => exited,
    },
  } as unknown as LaunchedStack;
  return { stack, captured };
}
const expectedSteps = (hasHost: boolean): string[] => (hasHost ? [...STEP_NAMES] : [...STEP_NAMES.slice(0, 3)]);
const signalCounts = (): Record<string, number> => ({
  SIGINT: process.listenerCount("SIGINT"),
  SIGTERM: process.listenerCount("SIGTERM"),
  SIGHUP: process.listenerCount("SIGHUP"),
});
function ioFake(events: string[], extra: Partial<Parameters<typeof runMain>[1]> = {}): Parameters<typeof runMain>[1] {
  return {
    writeOut: (s) => { events.push(`out:${s.trimEnd()}`); },
    writeErr: (s) => { events.push(`err:${s.trimEnd()}`); },
    cwd: CWD,
    isTTY: true,
    checkProject: async () => {},
    signals: true,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// I-entry-5: pre-launch exits restore signal listeners, keep streams separate
// ---------------------------------------------------------------------------

test("I-entry-5: every pre-launch exit path restores the process signal listeners", async () => {
  const paths: { name: string; run: () => Promise<number>; expectCode: number }[] = [
    {
      name: "usage", expectCode: 2,
      run: async () => runMain(["--bogus"], ioFake([], { launch: async () => { throw new Error("must not launch"); } })),
    },
    {
      name: "help", expectCode: 0,
      run: async () => runMain(["--help"], ioFake([], { launch: async () => { throw new Error("must not launch"); } })),
    },
    {
      name: "noTTY", expectCode: 2,
      run: async () => runMain(["--demo"], ioFake([], { isTTY: false, launch: async () => { throw new Error("must not launch"); } })),
    },
    {
      name: "projectFail", expectCode: 2,
      run: async () => runMain(["--demo"], ioFake([], {
        checkProject: async () => { throw new Error("missing dir"); },
        launch: async () => { throw new Error("must not launch"); },
      })),
    },
    {
      name: "launchFail", expectCode: 1,
      run: async () => runMain(["--demo"], ioFake([], { launch: async () => { throw new Error("no server"); } })),
    },
    {
      name: "interruptedLaunch", expectCode: 130,
      run: async () => runMain(["--demo"], ioFake([], {
        launch: async (_opts, io2) => new Promise<LaunchedStack>((_res, reject) => {
          io2.signal.addEventListener("abort", () => reject(new Error("Cancelled.")));
          setImmediate(() => process.emit("SIGINT"));
        }),
      })),
    },
  ];
  for (const p of paths) {
    const before = signalCounts();
    const code = await p.run();
    assert.equal(code, p.expectCode, p.name);
    assert.deepEqual(signalCounts(), before, `${p.name} leaked signal listeners`);
  }
});

// ---------------------------------------------------------------------------
// I-entry-6: signals while running quit with 0, tear down once, restore listeners
// ---------------------------------------------------------------------------

test("I-entry-6: SIGINT/SIGTERM/SIGHUP while running quit 0 after exactly one ordered teardown", async () => {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  let idx = 0;
  for (const sig of signals) {
    for (const mode of ["signal", "quit", "waitExit"] as const) {
      idx += 1;
      const hasHost = idx % 2 === 0;
      const events: string[] = [];
      const { stack, captured } = fakeStack(events, { hasHost });
      const before = signalCounts();
      const running = runMain(["--demo"], ioFake(events, { launch: async () => stack }));
      await waitFor(() => captured.quit !== undefined, "quit listener");
      if (mode === "signal") process.emit(sig);
      else if (mode === "quit") captured.quit!();
      else captured.resolveExit!();
      const code = await running;
      assert.equal(code, 0, `${sig}/${mode}`);
      const steps = events.filter((e) => (STEP_NAMES as readonly string[]).includes(e));
      assert.deepEqual(steps, expectedSteps(hasHost), `${sig}/${mode}: ${JSON.stringify(events)}`);
      const outs = events.filter((e) => e.startsWith("out:"));
      assert.equal(outs.length, 1, `${sig}/${mode} summary exactly once`);
      assert.ok(events.indexOf(outs[0]!) > events.lastIndexOf(expectedSteps(hasHost).at(-1)!), `${sig}/${mode} summary after teardown`);
      assert.deepEqual(signalCounts(), before, `${sig}/${mode} listeners restored`);
    }
  }
});

// ---------------------------------------------------------------------------
// I-entry-7: interrupted start is silent 130 for every signal
// ---------------------------------------------------------------------------

test("I-entry-7: a start interrupted by SIGINT/SIGTERM/SIGHUP exits 130 silently and restores listeners", async () => {
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const events: string[] = [];
    const before = signalCounts();
    const code = await runMain(["--demo"], ioFake(events, {
      launch: async (_opts, io2) => new Promise<LaunchedStack>((_res, reject) => {
        io2.signal.addEventListener("abort", () => reject(new Error("Cancelled.")));
        setImmediate(() => process.emit(sig));
      }),
    }));
    assert.equal(code, 130, sig);
    assert.deepEqual(events, [], `${sig}: interrupted start must print nothing`);
    assert.deepEqual(signalCounts(), before, sig);
  }
});

// ---------------------------------------------------------------------------
// I-entry-8: nothing reaches stdout while the alternate screen is mounted
// ---------------------------------------------------------------------------

test("I-entry-8: the exit summary reaches stdout only after the UI unmounts", async () => {
  for (const mode of ["quit", "waitExit", "signal"] as const) {
    const events: string[] = [];
    const { stack, captured } = fakeStack(events, {});
    const running = runMain(["--demo"], ioFake(events, { launch: async () => stack }));
    await waitFor(() => captured.quit !== undefined, "quit listener");
    if (mode === "quit") captured.quit!();
    else if (mode === "waitExit") captured.resolveExit!();
    else process.emit("SIGINT");
    assert.equal(await running, 0, mode);
    const unmountIdx = events.indexOf("unmount");
    assert.ok(unmountIdx >= 0, mode);
    for (const [i, e] of events.entries()) {
      if (e.startsWith("out:")) assert.ok(i > unmountIdx, `${mode}: stdout inside alternate screen: ${JSON.stringify(events)}`);
    }
  }
});

// ---------------------------------------------------------------------------
// I-entry-9: stderr while mounted on waitUntilExit failure
// ---------------------------------------------------------------------------

test(
  "I-entry-9: nothing is printed while the alternate screen is mounted, including the wait failure",
  async () => {
    const events: string[] = [];
    const { stack } = fakeStack(events, { failWait: true });
    const code = await runMain(["--demo"], ioFake(events, { launch: async () => stack }));
    assert.equal(code, 1);
    const unmountIdx = events.indexOf("unmount");
    for (const [i, e] of events.entries()) {
      assert.ok(i > unmountIdx || !e.startsWith("err:"), `stderr inside alternate screen: ${JSON.stringify(events)}`);
    }
  },
);

// ---------------------------------------------------------------------------
// I-entry-10: error lines must carry no control characters
// ---------------------------------------------------------------------------

test(
  "I-entry-10: every stderr line is free of control characters even when errors echo hostile text",
  async () => {
    const violations: string[] = [];
    const check = (label: string, err: string[]): void => {
      for (const line of err) {
        const body = line.endsWith("\n") ? line.slice(0, -1) : line;
        if (CTRL_RE.test(body)) violations.push(`${label}: ${JSON.stringify(body)}`);
      }
    };
    // Launch failure whose message carries terminal controls.
    {
      const err: string[] = [];
      const code = await runMain(["--demo"], {
        writeOut: () => {}, writeErr: (s) => { err.push(s); }, cwd: CWD, isTTY: true, signals: false,
        checkProject: async () => {},
        launch: async () => { throw new Error("boom \u001b[31mred\u0007bell\u202espun"); },
      });
      assert.equal(code, 1);
      check("launch", err);
    }
    // Project path itself carries ESC (echoed from argv).
    {
      const err: string[] = [];
      const dirty = join(CWD, "x\u001b[31my");
      const code = await runMain([dirty], {
        writeOut: () => {}, writeErr: (s) => { err.push(s); }, cwd: CWD, isTTY: true, signals: false,
        checkProject: async () => { throw new Error("ENOENT"); },
        launch: async () => { throw new Error("must not launch"); },
      });
      assert.equal(code, 2);
      check("project", err);
    }
    // Launch notice (notify) carrying U+FEFF, which sanitizeControlText keeps.
    {
      const err: string[] = [];
      const code = await runMain(["--demo"], {
        writeOut: () => {}, writeErr: (s) => { err.push(s); }, cwd: CWD, isTTY: true, signals: false,
        checkProject: async () => {},
        launch: async (_opts, io2) => { io2.notify("starting \ufeffnow"); throw new Error("stop"); },
      });
      assert.equal(code, 1);
      check("notify", err);
    }
    assert.deepEqual(violations, [], `control characters reached stderr: ${violations.join(" | ")}`);
  },
);

// ---------------------------------------------------------------------------
// I-entry-11: runtime errors are one truncated line, never a stack trace
// ---------------------------------------------------------------------------

test("I-entry-11: runtime error output is a single first line, bounded, with no stack frames", async () => {
  {
    const err: string[] = [];
    const code = await runMain(["--demo"], {
      writeOut: () => {}, writeErr: (s) => { err.push(s); }, cwd: CWD, isTTY: true, signals: false,
      checkProject: async () => {},
      launch: async () => { throw new Error("boom\n    at hidden (/secret/place:1:1)\nsecond line"); },
    });
    assert.equal(code, 1);
    assert.deepEqual(err, ["relay: boom\n"]);
  }
  {
    const err: string[] = [];
    const code = await runMain(["--demo"], {
      writeOut: () => {}, writeErr: (s) => { err.push(s); }, cwd: CWD, isTTY: true, signals: false,
      checkProject: async () => {},
      launch: async () => { throw new Error("x".repeat(2000)); },
    });
    assert.equal(code, 1);
    assert.equal(err.length, 1);
    assert.equal(err[0], `relay: ${"x".repeat(600)}\n`);
  }
});

// ---------------------------------------------------------------------------
// I-entry-12: teardown is bounded when a step hangs
// ---------------------------------------------------------------------------

test("I-entry-12: whichever teardown steps hang, the server stop is still attempted and Relay exits", { timeout: 30_000 }, async () => {
  const never = new Promise<void>(() => {});
  // Every subset of hanging steps. `dispose` is synchronous in the contract, so it cannot hang.
  for (let mask = 0; mask < 8; mask += 1) {
    const hangs = { unmount: !!(mask & 1), engine: !!(mask & 2), host: !!(mask & 4) };
    const label = JSON.stringify(hangs);
    const events: string[] = [];
    const { stack, captured } = fakeStack(events);
    const real = { unmount: stack.app.unmount, engine: stack.engine.close, host: stack.host!.close };
    stack.app.unmount = (() => { real.unmount(); return hangs.unmount ? never : undefined; }) as never;
    stack.engine.close = async () => { await real.engine(); if (hangs.engine) await never; };
    stack.host!.close = async () => { await real.host(); if (hangs.host) await never; };
    const running = runMain(["--demo"], ioFake(events, { launch: async () => stack, limits: { step: 15, host: 30 } }));
    await waitFor(() => captured.quit !== undefined, "quit listener");
    captured.quit!();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.emit(signal);
    assert.equal(await running, 0, label);
    assert.deepEqual(events.filter((e) => (STEP_NAMES as readonly string[]).includes(e)), [...STEP_NAMES], label);
    assert.equal(events.some((e) => e.startsWith("err:") && /may still be running/.test(e)), hangs.host,
      `${label}: the user is told exactly when the server may be left behind`);
  }
});

// ---------------------------------------------------------------------------
// I-entry-13: signals during teardown never skip a step
// ---------------------------------------------------------------------------

test("I-entry-13: signals during teardown do not skip or reorder any step; the owned host stops exactly once", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const events: string[] = [];
  const { stack, captured } = fakeStack(events, { engineCloseGate: gate });
  const running = runMain(["--demo"], ioFake(events, { launch: async () => stack }));
  await waitFor(() => captured.quit !== undefined && events.includes("engine-close") === false, "quit listener");
  captured.quit!();
  await waitFor(() => events.includes("engine-close"), "engine-close entered");
  process.emit("SIGINT");
  process.emit("SIGINT");
  process.emit("SIGTERM");
  await tick(20);
  assert.deepEqual(events.filter((e) => (STEP_NAMES as readonly string[]).includes(e)), ["unmount", "dispose", "engine-close"]);
  release();
  assert.equal(await running, 0);
  assert.deepEqual(events.filter((e) => (STEP_NAMES as readonly string[]).includes(e)), [...STEP_NAMES]);
});

// ---------------------------------------------------------------------------
// I-entry-14: concurrent teardownStack awaits completion
// ---------------------------------------------------------------------------

test(
  "I-entry-14: a concurrent teardownStack call does not resolve until the steps have finished",
  async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const events: string[] = [];
    const { stack } = fakeStack(events, { engineCloseGate: gate });
    const guard = { done: false };
    let secondResolved = false;
    const first = teardownStack(stack, guard);
    const second = teardownStack(stack, guard).then(() => { secondResolved = true; });
    await tick(50);
    const resolvedEarly = secondResolved;
    release();
    await Promise.all([first, second]);
    assert.equal(resolvedEarly, false, "duplicate teardown must wait for the in-flight steps");
    assert.deepEqual(events, [...STEP_NAMES], "steps run exactly once");
  },
);

// ---------------------------------------------------------------------------
// I-entry-15: --demo touches no network, home, fs, or processes
// ---------------------------------------------------------------------------

test("I-entry-15: the demo engine imports nothing that can touch network, home, fs, or a process", async () => {
  const src = readFileSync(join(APP_ROOT, "src", "demo.ts"), "utf8");
  const specifiers = [...src.matchAll(/(?:from\s+|import\s+)["']([^"']+)["']/g)].map((m) => m[1]!);
  assert.deepEqual([...new Set(specifiers)].sort(), ["./api.ts", "@t3tools/contracts", "effect/DateTime"]);
  assert.ok(!specifiers.some((s) => s.startsWith("node:")), `demo imports a node builtin: ${specifiers.join(",")}`);
  assert.ok(!src.includes("import("), "demo must not dynamically import");
  assert.ok(!/\bcreateRequire\b/.test(src), "demo must not createRequire");
  // Behavioural half: a cwd that does not exist still works (no fs reads).
  const { engine, latest } = startDemo(join(tmpdir(), "relay-demo-no-such-dir-xyz"));
  assert.equal(latest().connection, "ready");
  await send(engine, "hello offline", CODEX);
  assert.equal(proj(latest()).runs.at(-1)?.status, "completed");
  await engine.close();
});

// ---------------------------------------------------------------------------
// I-entry-16: demo determinism over exhaustive sequences (depth <= 3)
// ---------------------------------------------------------------------------

const DET_OPS = ["normal", "approval", "quota", "claude", "approve", "decline", "interrupt", "queue"] as const;
async function runDetSequence(seq: readonly string[]): Promise<unknown> {
  const { engine, latest } = startDemo();
  const results: string[] = [];
  // Per-sequence ids: caller-supplied message ids must replay identically.
  const sendDet = async (i: number, text: string, selection: ModelSelection, mode: unknown = { type: "start_immediately" }): Promise<void> => {
    await engine.dispatch(cmd({
      type: "message.dispatch", commandId: `command:det-${i}`, threadId: SEED,
      messageId: `message:det-${i}`, text, attachments: [], modelSelection: selection,
      dispatchMode: mode, createdBy: "user", creationSource: "web",
    }));
  };
  const respondDet = async (i: number, requestId: string, decision: string): Promise<void> => {
    await engine.dispatch(cmd({
      type: "runtime-request.respond", commandId: `command:det-${i}`, threadId: SEED, requestId, decision,
    }));
  };
  for (let i = 0; i < seq.length; i++) {
    const op = seq[i]!;
    try {
      if (op === "normal") await sendDet(i, "hello there", CODEX);
      else if (op === "approval") await sendDet(i, "approval demo", CODEX);
      else if (op === "quota") await sendDet(i, "quota demo", CODEX);
      else if (op === "claude") await sendDet(i, "hello claude", CLAUDE);
      else if (op === "queue") await sendDet(i, "queued hello", CODEX, { type: "queue_after_active" });
      else if (op === "approve" || op === "decline") {
        const pendingId = shellOf(latest()).pendingRuntimeRequest?.id;
        if (pendingId) await respondDet(i, pendingId, op === "approve" ? "accept" : "decline");
        else results.push(`${op}:skip`);
      } else {
        const lastRun = proj(latest()).runs.at(-1);
        if (lastRun) {
          await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:det-${i}`, threadId: SEED, runId: lastRun.id }));
        } else results.push("interrupt:skip");
      }
      if (!results[i]) results.push("ok");
    } catch (e) {
      results.push(`reject:${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const out = { results, final: semantic(latest()) };
  await engine.close();
  return out;
}

test("I-entry-16: the same demo command sequence always produces the same semantic result", async () => {
  let count = 0;
  for (const seq of words(DET_OPS, 3)) {
    count += 1;
    const first = await runDetSequence(seq);
    const second = await runDetSequence(seq);
    assert.deepEqual(second, first, `sequence ${JSON.stringify(seq)}`);
  }
  assert.equal(count, 1 + 8 + 64 + 512);
});

// ---------------------------------------------------------------------------
// I-entry-17: shell/projection consistency over exhaustive sequences (depth <= 4)
// ---------------------------------------------------------------------------

type SweepOp = "normal" | "approval" | "quota" | "claude" | "approve" | "decline" | "interrupt" | "queue" | "switch" | "newThread";
const SWEEP_OPS: readonly SweepOp[] = ["normal", "approval", "quota", "claude", "approve", "decline", "interrupt", "queue", "switch", "newThread"];

test("I-entry-17: shell and projection agree after every step of every demo sequence up to length 4", async () => {
  let sequences = 0;
  for (const seq of words(SWEEP_OPS, 4)) {
    sequences += 1;
    const { engine, latest } = startDemo();
    let tid = SEED;
    const terminalStatus = new Map<string, string>();
    const validate = (ctx: string): void => {
      const s = latest();
      const p = proj(s);
      assert.equal(p.thread.id, tid, `${ctx}: projected thread is the current thread`);
      const shell = shellOf(s, tid);
      assert.equal(shell.providerInstanceId, p.thread.providerInstanceId, `${ctx}: shell instance mirrors thread`);
      assert.equal(shell.modelSelection.instanceId, p.thread.modelSelection.instanceId, `${ctx}: shell model instance`);
      assert.equal(shell.modelSelection.model, p.thread.modelSelection.model, `${ctx}: shell model`);
      assert.equal(shell.title, p.thread.title, `${ctx}: shell title`);
      assert.equal(shell.interactionMode, p.thread.interactionMode, `${ctx}: shell interaction mode`);
      assert.equal(shell.latestRunId, p.runs.at(-1)?.id ?? null, `${ctx}: shell latestRunId`);
      const pendingId = shell.pendingRuntimeRequest?.id ?? null;
      if (pendingId) {
        const req = p.runtimeRequests.find((r) => r.id === pendingId);
        assert.equal(req?.status, "pending", `${ctx}: shell pending request is pending`);
        const item = p.turnItems.find((i) => i.type === "approval_request" && "requestId" in i && i.requestId === pendingId);
        assert.ok(item, `${ctx}: approval item exists for shell pending`);
        const itemRunId = (item as unknown as { runId: string }).runId;
        assert.equal(shell.activeRunId, itemRunId, `${ctx}: shell active run is the pending run`);
        assert.equal(p.runs.find((r) => r.id === itemRunId)?.status, "waiting", `${ctx}: pending run waits`);
      } else {
        assert.equal(shell.activeRunId, null, `${ctx}: no pending request => no active run`);
      }
      p.runs.forEach((r, i) => assert.equal(r.ordinal, i + 1, `${ctx}: run ordinals`));
      assert.equal(new Set(p.runs.map((r) => r.id)).size, p.runs.length, `${ctx}: run ids unique`);
      assert.equal(new Set(p.messages.map((m) => m.id)).size, p.messages.length, `${ctx}: message ids unique`);
      p.turnItems.forEach((item, i) => assert.equal(item.ordinal, i, `${ctx}: item ordinal ${i}`));
      assert.ok(pendingId || !p.runs.some((r) => r.status === "queued"), `${ctx}: nothing stays queued on an idle thread`);
      p.visibleTurnItems.forEach((v, i) => {
        assert.equal(v.position, i, `${ctx}: visible position ${i}`);
        assert.equal(v.sourceItemId, p.turnItems[i]!.id, `${ctx}: visible item ${i}`);
      });
      for (const h of p.contextHandoffs) {
        assert.ok(p.runs.some((r) => r.id === h.targetRunId), `${ctx}: handoff target run exists`);
      }
      for (const r of p.runs) {
          const before = terminalStatus.get(r.id);
        if (before) assert.equal(r.status, before, `${ctx}: terminal run ${r.id} immutable`);
        if (["completed", "failed", "interrupted", "cancelled"].includes(r.status)) terminalStatus.set(r.id, r.status);
      }
    };
    validate("initial");
    for (let i = 0; i < seq.length; i++) {
      const op = seq[i]!;
      try {
        if (op === "normal") await send(engine, "hello there", CODEX, { type: "start_immediately" }, tid);
        else if (op === "approval") await send(engine, "approval demo", CODEX, { type: "start_immediately" }, tid);
        else if (op === "quota") await send(engine, "quota demo", CODEX, { type: "start_immediately" }, tid);
        else if (op === "claude") await send(engine, "hello claude", CLAUDE, { type: "start_immediately" }, tid);
        else if (op === "queue") await send(engine, "queued hello", CODEX, { type: "queue_after_active" }, tid);
        else if (op === "approve" || op === "decline") {
          const pendingId = shellOf(latest(), tid).pendingRuntimeRequest?.id;
          if (pendingId) await respond(engine, pendingId, op === "approve" ? "accept" : "decline", tid);
        } else if (op === "interrupt") {
          const lastRun = proj(latest()).runs.at(-1);
          if (lastRun) {
            msgN += 1;
            await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: tid, runId: lastRun.id }));
          }
        } else if (op === "switch") {
          msgN += 1;
          await engine.dispatch(cmd({ type: "provider.switch", commandId: `command:inv-${msgN}`, threadId: tid, modelSelection: CLAUDE }));
        } else {
          const newId = `thread:sweep-${i}`;
          msgN += 1;
          await engine.dispatch(cmd({
            type: "thread.create", commandId: `command:inv-${msgN}`, threadId: newId, projectId: "project:relay-demo",
            title: `Sweep ${i}`, modelSelection: CODEX, runtimeMode: "approval-required", interactionMode: "default",
            branch: null, worktreePath: null,
          }));
          tid = newId;
        }
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        assert.fail(`seq=${JSON.stringify(seq)} op ${i} ${op} rejected: ${e instanceof Error ? e.message : String(e)}`);
      }
      validate(`seq=${JSON.stringify(seq)} op${i}=${op}`);
    }
    await engine.close();
  }
  assert.equal(sequences, 1 + 10 + 100 + 1000 + 10000);
});

// ---------------------------------------------------------------------------
// I-entry-18: exit summary grapheme-safe truncation
// ---------------------------------------------------------------------------

test("I-entry-18: formatExitSummary never exceeds 200 code points, stays well-formed, never dangles a separator", async () => {
  const fragArb = fc.oneof(
    fc.constantFrom("x", "word ", "·", " ", "✦", "ünïcödé", "👨‍👩‍👧‍👦", "🇺🇸", "👋🏽", "e\u0301", "a".repeat(40)),
  );
  const longArb = fc.array(fragArb, { minLength: 1, maxLength: 60 }).map((p) => p.join(""));
  const check = (view: View, label: string): void => {
    const summary = formatExitSummary(view);
    assert.ok([...summary].length <= 200, `${label}: ${[...summary].length} code points`);
    assert.ok(summary.isWellFormed(), `${label}: lone surrogates in ${JSON.stringify(summary.slice(0, 80))}`);
    assert.equal(summary, summary.trimEnd(), label);
    assert.ok(summary.startsWith("relay · "), label);
    assert.ok(!CTRL_RE.test(summary), label);
  };
  // The no-dangling-separator rule is a property of the truncation branch
  // (src/main.tsx:231-236): a short summary may legitimately end with a
  // harness literally labelled "·", which is reproduced exactly.
  const checkTruncated = (view: View, label: string): void => {
    const summary = formatExitSummary(view);
    assert.ok(!summary.endsWith("·"), `${label}: dangling separator after truncation: ${JSON.stringify(summary.slice(-20))}`);
    assert.equal(summary, summary.trimEnd(), label);
  };
  await fc.assert(
    fc.property(
      fc.record({ thread: longArb, label: longArb, mode: fc.integer({ min: 0, max: 2 }) }),
      (m) => {
        const view: View = {
          project: "relay", thread: m.thread, status: "idle", mode: "default",
          harnesses: [{ id: "h1", label: m.label }],
          ...(m.mode === 0 ? { selected: "h1" } : m.mode === 1 ? { selected: m.thread } : {}),
          lines: [], draft: "", busy: false,
        };
        check(view, JSON.stringify(m).slice(0, 120));
      },
    ),
    options(200),
  );
  // Mandatory boundary lengths around the 200-code-point cut.
  for (let n = 175; n <= 215; n++) {
    const view: View = {
      project: "relay", thread: `${"x".repeat(n)} · tail tail`, status: "idle", mode: "default",
      harnesses: [{ id: "codex", label: "Codex" }], selected: "codex", lines: [], draft: "", busy: false,
    };
    check(view, `boundary n=${n}`);
    if (n >= 190) checkTruncated(view, `boundary n=${n}`);
    // Separator-glued labels must never dangle after a truncation cut.
    const glued: View = {
      project: "relay", thread: `${"x".repeat(n)}${" ·".repeat(30)}`, status: "idle", mode: "default",
      harnesses: [{ id: "codex", label: "·".repeat(10) }], selected: "codex", lines: [], draft: "", busy: false,
    };
    check(glued, `glued n=${n}`);
    checkTruncated(glued, `glued n=${n}`);
  }
  // Mandatory multi-code-point graphemes: whole clusters only.
  const family = formatExitSummary({
    project: "relay", thread: "👨‍👩‍👧‍👦".repeat(60), status: "idle", mode: "default",
    harnesses: [], lines: [], draft: "", busy: false,
  });
  assert.ok(family.isWellFormed());
  assert.equal(([...family].length - [..."relay · "].length) % 7, 0, "cut must fall on a grapheme boundary");
});

// ---------------------------------------------------------------------------
// I-entry-19: close refuses every command type, emits nothing further
// ---------------------------------------------------------------------------

test("I-entry-19: after close every command type is refused, select is silent, close is idempotent", async () => {
  const { engine, snaps, latest } = startDemo();
  await send(engine, "approval demo", CODEX);
  const pendingId = shellOf(latest()).pendingRuntimeRequest!.id;
  const beforeClose = snaps.length;
  await engine.close();
  await engine.close();
  await engine.close();
  assert.equal(snaps.length, beforeClose, "close must not emit");
  const probes: unknown[] = [
    { type: "message.dispatch", threadId: SEED, messageId: "message:closed", text: "hi", attachments: [], modelSelection: CODEX, dispatchMode: { type: "start_immediately" } },
    { type: "thread.create", threadId: "thread:closed", projectId: "project:relay-demo", title: "x", modelSelection: CODEX, runtimeMode: "approval-required", interactionMode: "default", branch: null, worktreePath: null },
    { type: "runtime-request.respond", threadId: SEED, requestId: pendingId, decision: "accept" },
    { type: "thread.user-input.dismiss", threadId: SEED, requestId: pendingId },
    { type: "run.interrupt", threadId: SEED, runId: "run:any" },
    { type: "thread.stop", threadId: SEED },
    { type: "thread.interaction-mode.set", threadId: SEED, interactionMode: "plan" },
    { type: "thread.runtime-mode.set", threadId: SEED, runtimeMode: "full-access" },
    { type: "thread.model-selection.set", threadId: SEED, modelSelection: CLAUDE },
    { type: "provider.switch", threadId: SEED, modelSelection: CLAUDE },
    { type: "thread.archive", threadId: SEED },
    { type: "thread.unarchive", threadId: SEED },
    { type: "thread.delete", threadId: SEED },
    { type: "bogus.command", threadId: SEED },
  ];
  for (const probe of probes) {
    await assert.rejects(engine.dispatch(cmd({ commandId: "command:closed", ...(probe as object) })), /closed/, JSON.stringify(probe));
  }
  engine.select(SEED);
  engine.select(null);
  assert.equal(snaps.length, beforeClose, "select after close must not emit");
  const late: Snapshot[] = [];
  engine.subscribe((s) => { late.push(s); });
  assert.deepEqual(late, [{ connection: "disconnected" }]);
});

// ---------------------------------------------------------------------------
// I-entry-20: unknown threads/commands/requests are refused without changes
// ---------------------------------------------------------------------------

test("I-entry-20: commands naming an unknown thread, request, or type are refused and change nothing", async () => {
  const { engine, latest } = startDemo();
  const before = semantic(latest());
  const bogusThreadProbes: unknown[] = [
    { type: "message.dispatch", threadId: "thread:nope", messageId: "message:bogus", text: "hi", attachments: [], modelSelection: CODEX, dispatchMode: { type: "start_immediately" } },
    { type: "runtime-request.respond", threadId: "thread:nope", requestId: "runtime-request:nope", decision: "accept" },
    { type: "run.interrupt", threadId: "thread:nope", runId: "run:nope" },
    { type: "thread.stop", threadId: "thread:nope" },
    { type: "thread.interaction-mode.set", threadId: "thread:nope", interactionMode: "plan" },
    { type: "thread.runtime-mode.set", threadId: "thread:nope", runtimeMode: "full-access" },
    { type: "thread.model-selection.set", threadId: "thread:nope", modelSelection: CLAUDE },
    { type: "provider.switch", threadId: "thread:nope", modelSelection: CLAUDE },
    { type: "thread.archive", threadId: "thread:nope" },
    { type: "thread.unarchive", threadId: "thread:nope" },
    { type: "thread.delete", threadId: "thread:nope" },
  ];
  for (const probe of bogusThreadProbes) {
    await assert.rejects(engine.dispatch(cmd({ commandId: "command:bogus", ...(probe as object) })), Error, JSON.stringify(probe));
  }
  await assert.rejects(engine.dispatch(cmd({ type: "bogus.command", commandId: "command:bogus2", threadId: SEED })), /unsupported/);
  await assert.rejects(respond(engine, "runtime-request:nope", "accept"), Error);
  assert.deepEqual(semantic(latest()), before, "refused commands must not change state");
  await engine.close();
});

// ---------------------------------------------------------------------------
// I-entry-21: scenes are reachable and can be left
// ---------------------------------------------------------------------------

test("I-entry-21: each demo scene can be entered and left (accept, decline, interrupt, quota recovery)", async () => {
  // Approval -> accept completes the run on the allowed path.
  {
    const { engine, latest } = startDemo();
    await send(engine, "approval demo", CODEX);
    const reqId = shellOf(latest()).pendingRuntimeRequest!.id;
    await respond(engine, reqId, "accept");
    const p = proj(latest());
    assert.equal(p.runs.at(-1)?.status, "completed");
    assert.equal(p.runtimeRequests[0]?.status, "resolved");
    assert.equal(p.runtimeRequests[0]?.decision, "accept");
    assert.ok(p.messages.some((m) => m.text.includes("Allowed")));
    assert.equal(shellOf(latest()).pendingRuntimeRequest, null);
    await engine.close();
  }
  // Approval -> decline completes the run on the declined path.
  {
    const { engine, latest } = startDemo();
    await send(engine, "approval demo", CODEX);
    await respond(engine, shellOf(latest()).pendingRuntimeRequest!.id, "decline");
    const p = proj(latest());
    assert.equal(p.runs.at(-1)?.status, "completed");
    assert.equal(p.runtimeRequests[0]?.decision, "decline");
    assert.ok(p.messages.some((m) => m.text.includes("Declined")));
    assert.equal(shellOf(latest()).pendingRuntimeRequest, null);
    await engine.close();
  }
  // Approval -> interrupt cancels the request and frees the thread.
  {
    const { engine, latest } = startDemo();
    await send(engine, "approval demo", CODEX);
    const runId = proj(latest()).runs.at(-1)!.id;
    const reqId = shellOf(latest()).pendingRuntimeRequest!.id;
    msgN += 1;
    await engine.dispatch(cmd({ type: "run.interrupt", commandId: `command:inv-${msgN}`, threadId: SEED, runId }));
    const p = proj(latest());
    assert.equal(p.runs.at(-1)?.status, "interrupted");
    assert.equal(p.runtimeRequests.find((r) => r.id === reqId)?.status, "cancelled");
    assert.equal(shellOf(latest()).pendingRuntimeRequest, null);
    await send(engine, "after stop", CODEX);
    assert.equal(proj(latest()).runs.at(-1)?.status, "completed");
    await engine.close();
  }
  // Quota -> pin + recovery state, then leave via the other harness.
  {
    const { engine, latest } = startDemo();
    await send(engine, "quota demo", CODEX);
    const shell = shellOf(latest());
    assert.equal(shell.lastErrorClass, "usage_limit");
    assert.ok(shell.limitRecovery, "quota scene must set recovery state");
    const weekly = (id: string) => latest().config?.providers.find((x) => x.instanceId === id)?.usageLimits?.windows.find((w) => w.kind === "weekly")?.usedPercent;
    assert.equal(weekly("codex"), 100);
    assert.notEqual(weekly("claude"), 100);
    await send(engine, "continue elsewhere", CLAUDE);
    const p = proj(latest());
    assert.equal(p.runs.at(-1)?.status, "completed");
    assert.equal(p.contextHandoffs.length, 1, "leaving quota via the other harness hands off in the same thread");
    assert.equal(shellOf(latest()).lastErrorClass, null);
    await engine.close();
  }
});

// ---------------------------------------------------------------------------
// I-entry-22: one throwing listener must not break the engine
// ---------------------------------------------------------------------------

test(
  "I-entry-22: a throwing subscriber cannot break dispatch or starve other subscribers",
  async () => {
    const { engine, snaps } = startDemo();
    let threwOnSubscribe = false;
    try {
      engine.subscribe(() => { throw new Error("listener boom"); });
    } catch {
      threwOnSubscribe = true;
    }
    const lateSnaps: Snapshot[] = [];
    engine.subscribe((s) => { lateSnaps.push(s); });
    await send(engine, "hello listeners", CODEX);
    const p = proj(snaps[snaps.length - 1]!);
    assert.ok(p.messages.some((m) => m.text === "hello listeners"), "state applied");
    assert.ok(lateSnaps.some((s) => s.projection?.messages.some((m) => m.text === "hello listeners")),
      "subscriber registered after the thrower must still be notified");
    assert.equal(threwOnSubscribe, false, "subscribe must not throw because a listener throws on the first snapshot");
    await engine.close();
  },
);

// ---------------------------------------------------------------------------
// I-entry-23: user-input.dismiss validates its thread/request
// ---------------------------------------------------------------------------

test(
  "I-entry-23: thread.user-input.dismiss naming an unknown thread or request is refused like every other command",
  async () => {
    const { engine, latest } = startDemo();
    const before = semantic(latest());
    msgN += 1;
    await assert.rejects(engine.dispatch(cmd({
      type: "thread.user-input.dismiss", commandId: `command:inv-${msgN}`,
      threadId: "thread:nope", requestId: "runtime-request:nope",
    })), Error, "dismiss on an unknown thread must be refused");
    await send(engine, "approval demo", CODEX);
    const pendingId = shellOf(latest()).pendingRuntimeRequest!.id;
    msgN += 1;
    await assert.rejects(engine.dispatch(cmd({
      type: "thread.user-input.dismiss", commandId: `command:inv-${msgN}`,
      threadId: "thread:nope", requestId: pendingId,
    })), Error, "dismissing a real request via a bogus thread must be refused");
    assert.equal(proj(latest()).runtimeRequests.find((r) => r.id === pendingId)?.status, "pending");
    assert.notDeepEqual(semantic(latest()), before, "sanity: the approval changed state after the baseline");
    await engine.close();
  },
);
