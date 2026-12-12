import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import type { Engine, Snapshot, View } from "../src/api.ts";
import { createDemo } from "../src/demo.ts";
import {
  formatExitSummary,
  HELP_TEXT,
  hostMode,
  parseArgs,
  runMain,
  teardownStack,
  type LaunchedStack,
  type LaunchStack,
} from "../src/main.tsx";

const cmd = (v: unknown): OrchestrationV2Command => v as OrchestrationV2Command;
const sel = (instanceId: string, model: string): ModelSelection =>
  ({ instanceId, model }) as unknown as ModelSelection;

function snap(engine: Engine): Snapshot {
  let latest: Snapshot | undefined;
  const off = engine.subscribe((s) => { latest = s; });
  off();
  assert.ok(latest, "subscribe must emit current snapshot immediately");
  return latest;
}

function projection(engine: Engine): OrchestrationV2ThreadProjection {
  const p = snap(engine).projection;
  assert.ok(p, "demo snapshot must carry a thread projection");
  return p;
}

const send = (threadId: string, text: string, selection: ModelSelection, messageId = `message:test-${text.length}-${Math.abs([...text].reduce((a, c) => a + c.charCodeAt(0) * 31, 0))}`) =>
  cmd({
    type: "message.dispatch",
    commandId: `command:test-${messageId}`,
    threadId,
    messageId,
    text,
    attachments: [],
    modelSelection: selection,
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });

const A = (): ModelSelection => sel("codex", "gpt-5.4-codex");
const B = (): ModelSelection => sel("claude", "claude-sonnet-4-5");

// --- demo: shape -----------------------------------------------------------

test("demo emits a ready T3-shaped snapshot for the cwd project", () => {
  const cwd = resolve("C:/work/demo-proj");
  const engine = createDemo(cwd);
  const s = snap(engine);
  assert.equal(s.connection, "ready");
  assert.equal(s.shell?.projects[0]?.workspaceRoot, cwd);
  const seed = s.shell?.threads.find((t) => t.id === s.projection?.thread.id);
  assert.ok(seed, "shell must list the projected thread");
  assert.equal(seed?.providerInstanceId, "codex");
  const providers = s.config?.providers ?? [];
  assert.ok(providers.length >= 2, "demo must expose at least two providers");
  for (const p of providers) {
    assert.ok(p.models.length > 0, `${p.instanceId} needs models`);
    assert.equal(p.enabled, true);
    assert.equal(p.installed, true);
    assert.equal(p.status, "ready");
  }
  assert.ok((s.projection?.messages ?? []).some((m) => m.role === "assistant"));
  assert.ok((s.projection?.visibleTurnItems ?? []).length >= 4);
});

test("demo initial snapshot is deterministic", () => {
  const cwd = resolve("C:/work/demo-proj");
  assert.equal(JSON.stringify(snap(createDemo(cwd))), JSON.stringify(snap(createDemo(cwd))));
});

test("demo normal send replies on the same harness", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = String(projection(engine).thread.id);
  await engine.dispatch(send(threadId, "hello there", A(), "message:hello-1"));
  const p = projection(engine);
  const reply = p.messages.at(-1);
  assert.equal(reply?.role, "assistant");
  assert.match(reply?.text ?? "", /Fixture reply/);
  assert.equal(p.runs.at(-1)?.status, "completed");
});

// --- demo: handoff ---------------------------------------------------------

test("demo hands off in the same thread when the instance changes", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = String(projection(engine).thread.id);
  await engine.dispatch(send(threadId, "continue please", B(), "message:handoff-1"));
  const s = snap(engine);
  const p = s.projection!;
  const handoff = p.turnItems.find((i) => i.type === "handoff");
  assert.ok(handoff && handoff.type === "handoff");
  assert.deepEqual(handoff.fromProviderInstanceIds, ["codex"]);
  assert.deepEqual(handoff.toProviderInstanceId, "claude");
  assert.equal(p.thread.id, threadId, "handoff stays in the same thread");
  assert.equal(s.shell?.threads[0]?.providerInstanceId, "claude");
  assert.match(p.messages.at(-1)?.text ?? "", /handed off/i);
  assert.ok(p.contextHandoffs.length >= 1);
});

// --- demo: approval --------------------------------------------------------

test("demo approval fixture waits, then completes on allow", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = String(projection(engine).thread.id);
  await engine.dispatch(send(threadId, "approval demo", A(), "message:approval-1"));
  let p = projection(engine);
  const req = p.runtimeRequests.find((r) => r.status === "pending");
  assert.ok(req, "approval must create a pending runtime request");
  assert.equal(req?.kind, "command");
  assert.equal(req?.responseCapability.type, "live");
  assert.equal(p.runs.at(-1)?.status, "waiting");
  assert.ok(p.turnItems.some((i) => i.type === "approval_request" && i.requestId === req?.id));
  assert.equal(snap(engine).shell?.threads[0]?.pendingRuntimeRequest?.id, req?.id);

  await engine.dispatch(cmd({
    type: "runtime-request.respond",
    commandId: "command:respond-1",
    threadId,
    requestId: req!.id,
    decision: "accept",
  }));
  p = projection(engine);
  assert.equal(p.runtimeRequests.find((r) => r.id === req?.id)?.status, "resolved");
  assert.equal(p.runs.at(-1)?.status, "completed");
  assert.match(p.messages.at(-1)?.text ?? "", /Allowed/);

  await assert.rejects(
    engine.dispatch(cmd({
      type: "runtime-request.respond",
      commandId: "command:respond-2",
      threadId,
      requestId: req!.id,
      decision: "accept",
    })),
    /not pending/,
  );
});

test("demo approval decline completes the turn without running", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = String(projection(engine).thread.id);
  await engine.dispatch(send(threadId, "approval demo", A(), "message:approval-2"));
  const req = projection(engine).runtimeRequests.find((r) => r.status === "pending")!;
  await engine.dispatch(cmd({
    type: "runtime-request.respond", commandId: "command:respond-3",
    threadId, requestId: req.id, decision: "decline",
  }));
  const p = projection(engine);
  assert.match(p.messages.at(-1)?.text ?? "", /Declined/);
  assert.equal(p.runs.at(-1)?.status, "completed");
});

test("demo interrupt cancels a waiting approval fixture", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = String(projection(engine).thread.id);
  await engine.dispatch(send(threadId, "approval demo", A(), "message:approval-3"));
  const run = projection(engine).runs.at(-1)!;
  await engine.dispatch(cmd({
    type: "run.interrupt", commandId: "command:int-1", threadId, runId: run.id,
  }));
  const p = projection(engine);
  assert.equal(p.runs.at(-1)?.status, "interrupted");
  assert.equal(p.runtimeRequests.at(-1)?.status, "cancelled");
  assert.equal(snap(engine).shell?.threads[0]?.activeRunId, null);
});

// --- demo: quota -----------------------------------------------------------

test("demo quota fixture fails with usage_limit recovery, then B continues", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = String(projection(engine).thread.id);
  await engine.dispatch(send(threadId, "quota demo", A(), "message:quota-1"));
  let s = snap(engine);
  const shell = s.shell!.threads[0]!;
  assert.equal(shell.status, "failed");
  assert.equal(shell.lastErrorClass, "usage_limit");
  assert.ok(shell.usageLimitResetAt);
  assert.equal(shell.limitRecovery?.runId, projection(engine).runs.at(-1)?.id);
  const codex = s.config!.providers.find((p) => p.instanceId === "codex")!;
  assert.equal(codex.usageLimits?.windows.find((w) => w.kind === "weekly")?.usedPercent, 100);
  assert.ok(s.projection!.turnItems.some((i) => i.type === "error"));

  await engine.dispatch(send(threadId, "continue on the other harness", B(), "message:quota-2"));
  s = snap(engine);
  assert.equal(s.shell!.threads[0]?.status, "idle");
  assert.equal(s.shell!.threads[0]?.lastErrorClass, null);
  assert.ok(s.projection!.turnItems.some((i) => i.type === "handoff"));
  assert.equal(s.projection!.runs.at(-1)?.status, "completed");
});

// --- demo: create / mode / lifecycle ---------------------------------------

test("demo honours thread.create ids and selection, then serves the new thread", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = "thread:created-by-test";
  await engine.dispatch(cmd({
    type: "thread.create",
    commandId: "command:create-1",
    threadId,
    projectId: "project:relay-demo",
    title: "Created in test",
    modelSelection: B(),
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  }));
  const s = snap(engine);
  assert.ok(s.shell!.threads.some((t) => t.id === threadId));
  assert.equal(s.projection?.thread.id, threadId);
  await engine.dispatch(send(threadId, "hello new thread", B(), "message:new-1"));
  assert.match(projection(engine).messages.at(-1)?.text ?? "", /Fixture reply/);
});

test("demo applies interaction-mode changes", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  const threadId = String(projection(engine).thread.id);
  await engine.dispatch(cmd({
    type: "thread.interaction-mode.set", commandId: "command:mode-1",
    threadId, interactionMode: "plan",
  }));
  assert.equal(projection(engine).thread.interactionMode, "plan");
  assert.equal(snap(engine).shell!.threads[0]?.interactionMode, "plan");
});

test("demo rejects unknown threads/commands and refuses work after close", async () => {
  const engine = createDemo(resolve("C:/work/demo-proj"));
  await assert.rejects(
    engine.dispatch(send("thread:nope", "hi", A(), "message:x-1")),
    /unknown thread/,
  );
  await assert.rejects(
    engine.dispatch(cmd({ type: "thread.pin", commandId: "command:x", threadId: "thread:relay-demo" })),
    /unsupported command/,
  );
  await engine.close();
  await engine.close();
  assert.equal(snap(engine).connection, "disconnected");
  await assert.rejects(
    engine.dispatch(send("thread:relay-demo", "hi", A(), "message:x-2")),
    /closed/,
  );
});

// --- parseArgs -------------------------------------------------------------

test("parseArgs defaults to cwd and resolves flags/project", () => {
  const cwd = resolve("C:/work/base");
  assert.deepEqual(parseArgs([], cwd), {
    demo: false, start: false, attach: false, ephemeral: false, project: cwd, help: false,
  });
  const o = parseArgs(["--start", "--t3-home", "home/x", "--t3-bin=bin/t3", "proj"], cwd);
  assert.equal(o.start, true);
  assert.equal(o.t3Home, resolve(cwd, "home/x"));
  assert.equal(o.t3Bin, resolve(cwd, "bin/t3"));
  assert.equal(o.project, resolve(cwd, "proj"));
  assert.equal(parseArgs(["--demo"], cwd).demo, true);
  assert.equal(parseArgs(["--help"], cwd).help, true);
  assert.equal(parseArgs(["-h"], cwd).help, true);
  assert.equal(parseArgs(["--", "--weird-dir"], cwd).project, resolve(cwd, "--weird-dir"));
});

test("parseArgs rejects invalid combinations", () => {
  const cwd = resolve("C:/work/base");
  const bad: string[][] = [
    ["--nope"],
    ["--t3-home"],
    ["--t3-home", "--demo"],
    ["--t3-bin="],
    ["--demo", "--demo"],
    ["--start", "--start"],
    ["proj-a", "proj-b"],
    ["--demo", "--start"],
    ["--demo", "--t3-home", "x"],
    ["--demo", "--attach"],
    ["--demo", "--ephemeral"],
    ["--attach", "--start"],
    ["--attach", "--ephemeral"],
    ["--ephemeral", "--t3-home", "x"],
    ["--ephemeral=1"],
    ["--demo=1"],
    ["-x"],
  ];
  for (const argv of bad) {
    assert.throws(() => parseArgs(argv, cwd), /./, JSON.stringify(argv));
  }
});

test("server flags select the host mode and are documented", () => {
  const mode = (...argv: string[]) => hostMode(parseArgs(argv, tmpdir()));
  assert.equal(mode(), "auto");
  assert.equal(mode("--t3-home", "x"), "auto");
  assert.equal(mode("--start"), "own");
  assert.equal(mode("--attach"), "attach");
  assert.equal(mode("--ephemeral"), "ephemeral");
  assert.equal(mode("--start", "--ephemeral"), "ephemeral");
  for (const flag of ["--start", "--attach", "--ephemeral", "--t3-home"]) assert.ok(HELP_TEXT.includes(flag));
});

// --- runMain ---------------------------------------------------------------

function capture(): { out: string[]; err: string[]; writeOut: (s: string) => void; writeErr: (s: string) => void } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out, err,
    writeOut: (s) => { out.push(s); },
    writeErr: (s) => { err.push(s); },
  };
}

test("runMain --help prints help without a TTY", async () => {
  const io = capture();
  const code = await runMain(["--help"], { ...io, isTTY: false });
  assert.equal(code, 0);
  assert.match(io.out.join(""), /--demo/);
  assert.match(HELP_TEXT, /--t3-home/);
});

test("runMain usage errors exit 2", async () => {
  const io = capture();
  assert.equal(await runMain(["--bogus"], { ...io, isTTY: true }), 2);
  assert.match(io.err.join(""), /unknown option/);
});

test("runMain fails safely without a TTY", async () => {
  const io = capture();
  assert.equal(await runMain(["--demo"], { ...io, isTTY: false }), 2);
  assert.match(io.err.join(""), /interactive terminal/);
});

test("runMain rejects a missing project directory", async () => {
  const io = capture();
  const missing = join(tmpdir(), `relay-g-missing-${Date.now()}`);
  const code = await runMain(["--demo", missing], { ...io, isTTY: true, cwd: tmpdir() });
  assert.equal(code, 2);
  assert.match(io.err.join(""), /project/);
});

function fakeStack(log: string[], captured: { quit?: () => void; opts?: unknown }): LaunchStack {
  return async (opts) => {
    captured.opts = opts;
    let resolveExit!: () => void;
    const exited = new Promise<void>((r) => { resolveExit = r; });
    const stack: LaunchedStack = {
      host: {
        owned: true,
        prepare: async () => { throw new Error("unused"); },
        close: async () => { log.push("host-close"); },
      },
      engine: {
        subscribe: () => () => {},
        select: () => {},
        dispatch: async () => {},
        close: async () => { log.push("engine-close"); },
      },
      controller: {
        getView: () => { throw new Error("unused"); },
        subscribe: () => () => {},
        act: () => {},
        onQuit: (l: () => void) => { captured.quit = l; return () => {}; },
        dispose: () => { log.push("dispose"); },
      } as unknown as LaunchedStack["controller"],
      app: {
        unmount: () => { log.push("unmount"); resolveExit(); },
        waitUntilExit: () => exited,
      },
    };
    return stack;
  };
}

test("runMain wires the demo stack and tears down once, in order", async (t) => {
  const io = capture();
  const log: string[] = [];
  const captured: { quit?: () => void; opts?: unknown } = {};
  const project = await mkdtemp(join(tmpdir(), "relay-g-"));
  t.after(() => rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const running = runMain(["--demo"], {
    ...io,
    isTTY: true,
    cwd: project,
    launch: fakeStack(log, captured),
    signals: false,
  });
  // Let launch + wiring settle, then quit twice: teardown must run once.
  for (const end = Date.now() + 10_000; !captured.quit && Date.now() < end;) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(captured.quit, "runMain must register a quit listener");
  captured.quit();
  captured.quit();
  assert.equal(await running, 0);
  assert.deepEqual(log, ["unmount", "dispose", "engine-close", "host-close"]);
  const opts = captured.opts as { demo: boolean; project: string };
  assert.equal(opts.demo, true);
  assert.equal(opts.project, resolve(project));
});

test("runMain reports launch failure as exit 1", async () => {
  const io = capture();
  const code = await runMain([], {
    ...io, isTTY: true, cwd: tmpdir(), checkProject: async () => {},
    launch: async () => { throw new Error("no t3 server listening"); },
    signals: false,
  });
  assert.equal(code, 1);
  assert.match(io.err.join(""), /no t3 server/);
});

test("teardownStack is idempotent and continues past failures", async () => {
  const log: string[] = [];
  const guard = { done: false };
  const stack = {
    engine: { close: async () => { log.push("engine"); throw new Error("boom"); } },
    controller: { dispose: () => { log.push("dispose"); } },
    app: { unmount: () => { log.push("unmount"); }, waitUntilExit: async () => {} },
    host: { close: async () => { log.push("host"); } },
  } as unknown as LaunchedStack;
  await teardownStack(stack, guard);
  await teardownStack(stack, guard);
  assert.deepEqual(log, ["unmount", "dispose", "engine", "host"]);
});

test("formatExitSummary formats sanitized thread and harness summary", () => {
  const view: View = {
    project: "relay",
    thread: "fix\x1b[31m parser\x07",
    status: "idle",
    mode: "default",
    harnesses: [{ id: "codex", label: "Codex\x1b]0;x\x07" }],
    selected: "codex",
    lines: [],
    draft: "",
    busy: false,
  };
  assert.equal(formatExitSummary(view), "relay · fix parser · Codex");
  const noHarnessView: View = {
    project: "relay",
    thread: "fix\x1b[31m parser\x07",
    status: "idle",
    mode: "default",
    harnesses: [],
    lines: [],
    draft: "",
    busy: false,
  };
  assert.equal(formatExitSummary(noHarnessView), "relay · fix parser");
});

test("runMain prints exit summary line after teardown and handles SIGHUP cleanly", async (t) => {
  const io = capture();
  const log: string[] = [];
  const project = await mkdtemp(join(tmpdir(), "relay-g-summary-"));
  t.after(() => rm(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const beforeSighup = process.listenerCount("SIGHUP");

  const ready = Promise.withResolvers<void>();
  const running = runMain(["--demo"], {
    ...io,
    isTTY: true,
    cwd: project,
    signals: true,
    launch: async () => {
      let resolveExit!: () => void;
      const exited = new Promise<void>((r) => { resolveExit = r; });
      return {
        engine: {
          subscribe: () => () => {},
          select: () => {},
          dispatch: async () => {},
          close: async () => { log.push("engine-close"); },
        },
        controller: {
          getView: () => ({
            project: "relay",
            thread: "Demo thread",
            status: "idle",
            mode: "default",
            harnesses: [{ id: "codex", label: "Codex" }],
            selected: "codex",
            lines: [],
            draft: "",
            busy: false,
          }),
          subscribe: () => () => {},
          act: () => {},
          onQuit: () => { ready.resolve(); return () => {}; },
          dispose: () => { log.push("dispose"); },
        },
        app: {
          unmount: () => { log.push("unmount"); resolveExit(); },
          waitUntilExit: () => exited,
        },
      };
    },
  });

  await Promise.race([ready.promise, running]);
  assert.equal(process.listenerCount("SIGHUP"), beforeSighup + 1);
  process.emit("SIGHUP");
  assert.equal(await running, 0);
  assert.equal(process.listenerCount("SIGHUP"), beforeSighup);
  assert.deepEqual(log, ["unmount", "dispose", "engine-close"]);
  assert.equal(io.out.join(""), "relay · Demo thread · Codex\n");
});

test("runMain shows launch notices on stderr, before the UI and without control codes", async () => {
  const io = capture();
  const code = await runMain([], {
    ...io, isTTY: true, cwd: tmpdir(), checkProject: async () => {}, signals: false,
    launch: async (_opts, { notify }) => {
      notify("relay: using your running T3 Code (C:\\x\x1b[31m)");
      throw new Error("stop here");
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(io.err, ["relay: using your running T3 Code (C:\\x)\n", "relay: stop here\n"]);
});

test("runMain cancels a launch in progress on SIGINT and exits 130 quietly", async () => {
  const io = capture();
  const before = process.listenerCount("SIGINT");
  const code = await runMain([], {
    ...io, isTTY: true, cwd: tmpdir(), checkProject: async () => {},
    launch: (_opts, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("Cancelled.")));
      setImmediate(() => process.emit("SIGINT"));
    }),
  });
  assert.equal(code, 130);
  assert.deepEqual(io.err, []);
  assert.equal(process.listenerCount("SIGINT"), before);
});

test("relay runs when started through a link, as npm's global command is", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "relay-link-"));
  try {
    const link = join(dir, "src");
    await symlink(join(root, "src"), link, "junction");
    const run = spawnSync(
      process.execPath,
      ["--import", "tsx", join(link, "main.tsx"), "--help"],
      { cwd: root, encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Usage:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- regression (appended): B44 usage faults, B46 bounded summary ---------

test("regression B44: usage errors never echo control characters from argv", () => {
  const cwd = resolve("C:/work/base");
  const CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/;
  const cases: Array<[string[], string]> = [
    [["--bad\u001b[31m\u0007\ufeff"], "unknown option --bad"],
    [["proj", "evil\u001b[31m\u0007arg"], "unexpected extra argument evilarg"],
    [["proj", "\u0000\u001b]0;pwn\u0007"], "unexpected extra argument"],
  ];
  for (const [argv, message] of cases) {
    assert.throws(
      () => parseArgs(argv, cwd),
      (e: unknown) => e instanceof Error && e.message === message && !CTRL_RE.test(e.message),
      JSON.stringify(argv),
    );
  }
});

test("regression B46: exit summary is trimmed and bounded to 200 code points", () => {
  const mkView = (thread: string, label: string, selected?: string): View => ({
    project: "relay",
    thread,
    status: "idle",
    mode: "default",
    harnesses: label ? [{ id: "h1", label }] : [],
    ...(selected !== undefined ? { selected } : {}),
    lines: [],
    draft: "",
    busy: false,
  });
  const CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/;
  const longViews = [
    mkView("x".repeat(500), ""),
    mkView("x".repeat(500), "y".repeat(500), "h1"),
    mkView(`${"x".repeat(191)} ${"y".repeat(100)}`, ""),
    mkView("✦".repeat(300), "ü".repeat(300), "h1"),
  ];
  for (const view of longViews) {
    const summary = formatExitSummary(view);
    assert.ok([...summary].length <= 200, `length ${[...summary].length}`);
    assert.ok(summary.startsWith("relay · "), JSON.stringify(summary.slice(0, 40)));
    assert.ok(!CTRL_RE.test(summary), JSON.stringify(summary.slice(0, 40)));
    assert.ok(!/\s$/u.test(summary), "summary must not end with whitespace");
    assert.ok(!summary.endsWith("·"), "summary must not end with a dangling separator");
  }
  assert.equal(formatExitSummary(mkView("\u001b[31m\u0007\ufeff  ", "")), "relay · new thread");
  assert.equal(formatExitSummary(mkView("  Demo thread  ", "  Codex  ", "h1")), "relay · Demo thread · Codex");
});
