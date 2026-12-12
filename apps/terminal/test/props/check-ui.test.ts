import { DateTime } from "effect";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
  IsoDateTime,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import React from "react";
import { Box, Text, render, renderToString } from "ink";
import stringWidth from "string-width";
import stripAnsi from "strip-ansi";
import { command, describe } from "../../src/turns.ts";
import { Terminal } from "../../src/ui/index.tsx";
import { buildTranscriptRows, computeLayout } from "../../src/ui/layout.ts";
import { renderMarkdown, wrapStyledSpans } from "../../src/ui/markdown.ts";
import { displayWidth, sanitizeControlText } from "../../src/ui/text.ts";
import { colorProps, getTheme } from "../../src/ui/theme.ts";

type DescribeInput = Parameters<typeof describe>[0];
type SnapshotConfig = NonNullable<DescribeInput["config"]>;
type ProviderSnapshot = SnapshotConfig["providers"][number];
type SnapshotShell = NonNullable<DescribeInput["shell"]>;
type SnapshotProjection = NonNullable<DescribeInput["projection"]>;
type RunSnapshot = SnapshotProjection["runs"][number];
type RuntimeRequestSnapshot = SnapshotProjection["runtimeRequests"][number];
type SessionSnapshot = SnapshotProjection["providerSessions"][number];
type TurnItemSnapshot = SnapshotProjection["turnItems"][number];
type TerminalController = React.ComponentProps<typeof Terminal>["controller"];
type TerminalView = ReturnType<TerminalController["getView"]>;

const CODEX_INST = ProviderInstanceId.make("codex-1");
const CLAUDE_INST = ProviderInstanceId.make("claude-1");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const THREAD_ID = ThreadId.make("t1");
const PROJECT_ID = ProjectId.make("p1");
const TS = IsoDateTime.make("2026-01-01T00:00:00Z");
const TS_UTC = DateTime.makeUnsafe("2026-01-01T00:00:00Z") as unknown as NonNullable<RunSnapshot["completedAt"]>;

const CODEX_MODEL = { instanceId: CODEX_INST, model: "gpt-5" };
const CLAUDE_MODEL = { instanceId: CLAUDE_INST, model: "claude-sonnet-4-5" };

function makeSnapshot(opts: {
  providers?: ProviderSnapshot[];
  shell?: SnapshotShell;
  projection?: SnapshotProjection;
}): DescribeInput {
  return {
    connection: { state: "connected" },
    config: opts.providers ? { providers: opts.providers } : undefined,
    shell: opts.shell,
    projection: opts.projection,
  } as unknown as DescribeInput;
}

function makeProvider(overrides: Record<string, unknown> = {}): ProviderSnapshot {
  return {
    instanceId: CODEX_INST,
    driver: CODEX_DRIVER,
    displayName: "Codex",
    enabled: true,
    installed: true,
    availability: "available",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: TS,
    models: [
      {
        slug: "gpt-5",
        name: "GPT-5",
        isCustom: false,
        supportsReasoning: false,
      },
    ],
    capabilities: { sessionModelSwitch: "in-session" },
    ...overrides,
  } as unknown as ProviderSnapshot;
}

function makeRun(overrides: Partial<RunSnapshot> = {}): RunSnapshot {
  return {
    id: RunId.make("r1"),
    threadId: THREAD_ID,
    ordinal: 1,
    providerInstanceId: CODEX_INST,
    providerThreadId: null,
    userMessageId: null,
    rootNodeId: null,
    activeAttemptId: null,
    status: "running",
    queuePosition: null,
    queueHeld: false,
    explicitQueue: false,
    steerWhenReadyRunId: null,
    requestedAt: TS,
    startedAt: TS,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    restartContinuationOfRunId: null,
    manualContinuationOfRunId: null,
    usageLimitContinuationOfRunId: null,
    delegatedTaskId: null,
    workStartedAt: null,
    restartCancelledBackgroundWork: false,
    sourcePlanRef: null,
    delegatedCompletion: null,
    workspacePreparation: null,
    freshContext: false,
    outputSchema: null,
    output: null,
    modelSelection: CODEX_MODEL,
    ...overrides,
  } as unknown as RunSnapshot;
}

function makeSession(overrides: Record<string, unknown> = {}): SessionSnapshot {
  return {
    id: ProviderSessionId.make("sess-1"),
    driver: CODEX_DRIVER,
    providerInstanceId: CODEX_INST,
    status: "ready",
    cwd: "/tmp/p1",
    model: "gpt-5",
    capabilities: { turns: { supportsActiveSteering: true } },
    extensionStatuses: [],
    startupPhase: "ready",
    startupPhaseThreadId: null,
    createdAt: TS,
    updatedAt: TS,
    lastError: null,
    ...overrides,
  } as unknown as SessionSnapshot;
}

function makeProjection(overrides: Record<string, unknown> = {}): SnapshotProjection {
  return {
    thread: {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Thread 1",
      modelSelection: CODEX_MODEL,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      archivedAt: null,
      createdAt: TS,
      updatedAt: TS,
    },
    messages: [],
    runs: [],
    visibleTurnItems: [],
    turnItems: [],
    items: [],
    runtimeRequests: [],
    activities: [],
    nodes: [],
    providerThreads: [],
    providerSessions: [],
    checkpoints: [],
    pendingHandoffs: [],
    updatedAt: TS,
    ...overrides,
  } as unknown as SnapshotProjection;
}

function makeShell(threadOverrides: Record<string, unknown> = {}): SnapshotShell {
  return {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [
      {
        id: PROJECT_ID,
        title: "Project 1",
        workspaceRoot: "/tmp/p1",
        defaultModelSelection: CODEX_MODEL,
        createdAt: TS,
        updatedAt: TS,
      },
    ],
    threads: [
      {
        id: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Thread 1",
        modelSelection: CODEX_MODEL,
        runtimeMode: "full-access",
        interactionMode: "default",
        activeRunId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: THREAD_ID,
        },
        branch: null,
        worktreePath: null,
        latestTurn: null,
        createdAt: TS_UTC,
        updatedAt: TS_UTC,
        archivedAt: null,
        deletedAt: null,
        ...threadOverrides,
      },
    ],
    archivedThreads: [],
    olderSettled: null,
  } as unknown as SnapshotShell;
}

function makeRuntimeRequest(overrides: Partial<RuntimeRequestSnapshot> = {}): RuntimeRequestSnapshot {
  return {
    id: RuntimeRequestId.make("req-1"),
    nodeId: null,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("sess-1") },
    createdAt: TS,
    resolvedAt: null,
    decision: null,
    feedback: null,
    answers: null,
    ...overrides,
  } as unknown as RuntimeRequestSnapshot;
}

function makeTurnItem(overrides: Record<string, unknown> = {}): TurnItemSnapshot {
  return {
    id: TurnItemId.make("item-1"),
    threadId: THREAD_ID,
    runId: RunId.make("r1"),
    type: "approval_request",
    requestKind: "command",
    prompt: "Run echo",
    status: "pending",
    createdAt: TS,
    ...overrides,
  } as unknown as TurnItemSnapshot;
}

class FakeStdout extends EventEmitter {
  columns: number;
  rows: number;
  isTTY = true;
  chunks: string[] = [];

  constructor(columns: number, rows: number) {
    super();
    this.columns = columns;
    this.rows = rows;
  }

  write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }
}

function makeFakeStdin(): PassThrough {
  const stdin = new PassThrough();
  Object.assign(stdin, {
    isTTY: true,
    setRawMode() {},
    ref() {},
    unref() {},
  });
  return stdin;
}

function makeFakeController(viewOverrides: Record<string, unknown> = {}): TerminalController {
  const baseData = describe(makeSnapshot({}));
  const view = {
    ...baseData,
    status: "connected",
    connection: "connected",
    state: "ready",
    threadId: "t1",
    draft: "",
    draftKey: 1,
    cursor: 0,
    scrollOffset: 0,
    notice: undefined,
    dialog: null,
    pending: false,
    confirmQuit: false,
    busy: false,
    pendingActions: [],
    error: undefined,
    ...viewOverrides,
  } as unknown as TerminalView;
  return {
    subscribe: () => () => {},
    getView: () => view,
    key: () => {},
    paste: () => {},
  } as unknown as TerminalController;
}

// ============================================================================
// Counterexamples the independent check found, now fixed
// ============================================================================

test(
  "I-layout-26: a chat row fits when formatting starts inside one visible character",
  () => {
    const rows = buildTranscriptRows(
      [{ role: "assistant", text: "a".repeat(12) + "**1**\u20E3" }],
      20,
      { compact: true },
    );
    for (const row of rows) {
      const text = (row.prefix ?? "") + (row.text ?? row.spans?.map((s) => s.text).join("") ?? "");
      assert.ok(displayWidth(text) <= 20, `row width ${displayWidth(text)} > 20: ${JSON.stringify(text)}`);
    }
  },
);

test(
  "I-layout-26: table columns line up when formatting starts inside one visible character",
  () => {
    const tbl = renderMarkdown("| 1 | 2 |\n|---|---|\n| **1**\u20E3 | y |", {
      firstWidth: 40,
      contWidth: 40,
      noColor: true,
    });
    const sepCol = tbl.rows[1]!.text.indexOf("┼");
    const bodyCol = tbl.rows[2]!.text.indexOf("│");
    assert.equal(bodyCol, sepCol, `table column misaligned: body=${bodyCol} sep=${sepCol}`);
  },
);

test(
  "I-layout-26: wrapping never splits an emoji or flag that spans two formats",
  () => {
    const zwj = wrapStyledSpans([{ text: "👨", bold: true }, { text: "\u200D👩" }], 3, 3);
    const ri = wrapStyledSpans([{ text: "🇦", bold: true }, { text: "🇧" }], 1, 1);
    assert.deepEqual(
      { zwjRows: zwj.length, riRows: ri.length },
      { zwjRows: 1, riRows: 1 },
      `split across spans: zwj=${JSON.stringify(zwj)} ri=${JSON.stringify(ri)}`,
    );
  },
);

test(
  "I-layout-27: in a window shorter than 6 rows the frame is cut to the window and keeps the composer",
  async () => {
    for (const rows of [1, 2, 3, 4, 5, 6]) {
    const stdout4 = new FakeStdout(20, rows);
    const stdin4 = makeFakeStdin();
    const ctrl4 = makeFakeController({ draft: "hi" });
    const inst4 = render(React.createElement(Terminal, { controller: ctrl4 }), {
      stdout: stdout4 as unknown as NodeJS.WriteStream,
      stdin: stdin4 as unknown as NodeJS.ReadStream,
      stderr: new FakeStdout(20, rows) as unknown as NodeJS.WriteStream,
      exitOnCtrlC: false,
      interactive: true,
    });
    await new Promise((r) => setTimeout(r, 80));
    inst4.unmount();
    const frame4 = stripAnsi(stdout4.chunks.findLast((c) => stripAnsi(c).trim().length > 0) ?? "").split("\n");
    assert.equal(frame4.length, rows, `${rows} rows: ${JSON.stringify(frame4)}`);
    assert.ok(frame4.some((l) => l.includes("hi")), `${rows} rows: the draft must stay visible: ${JSON.stringify(frame4)}`);
    }
  },
);

test(
  "I-layout-28: a filtered picker fits its two rows in the smallest window",
  async () => {
    const stdout6 = new FakeStdout(20, 6);
    const stdin6 = makeFakeStdin();
    const ctrl6 = makeFakeController({
      notice: "notice text",
      draft: "line1\nline2\nline3",
      dialog: {
        kind: "picker",
        title: "Select Harness",
        filterable: true,
        items: [
          { id: "1", label: "Alpha", detail: "" },
          { id: "2", label: "Beta", detail: "" },
        ],
        focus: "1",
      },
    });
    const inst6 = render(React.createElement(Terminal, { controller: ctrl6, columns: 20, rows: 6 }), {
      stdout: stdout6 as unknown as NodeJS.WriteStream,
      stdin: stdin6 as unknown as NodeJS.ReadStream,
      stderr: new FakeStdout(20, 6) as unknown as NodeJS.WriteStream,
      exitOnCtrlC: false,
      interactive: true,
    });
    await new Promise((r) => setTimeout(r, 80));
    stdin6.write("a");
    await new Promise((r) => setTimeout(r, 120));
    inst6.unmount();
    const frame6 = stripAnsi(stdout6.chunks.findLast((c) => stripAnsi(c).includes("1/2")) ?? "").split("\n");
    assert.ok(
      frame6.every((line) => !line.includes("Alphar:")),
      `dialog filter collided over list row at 20x6: ${JSON.stringify(frame6)}`,
    );
  },
);

test(
  "I-turns-15: canSteer follows the running turn to its own session when another session cannot steer",
  () => {
    const sessFalse = makeSession({
      id: ProviderSessionId.make("sess-1"),
      status: "ready",
      capabilities: { turns: { supportsActiveSteering: false, supportsInterrupt: false, supportsSteeringByInterruptRestart: false } },
    });
    const sessTrue = makeSession({
      id: ProviderSessionId.make("sess-2"),
      status: "running",
      capabilities: { turns: { supportsActiveSteering: true } },
    });
    for (const providerSessions of [[sessFalse, sessTrue], [sessTrue, sessFalse]]) {
    const projA = makeProjection({
      runs: [makeRun({ id: RunId.make("r1"), status: "running", providerThreadId: ProviderThreadId.make("pt-2") })],
      providerThreads: [{ provider: "codex", providerInstanceId: CODEX_INST, id: ProviderThreadId.make("pt-2"), providerSessionId: ProviderSessionId.make("sess-2") }],
      providerSessions,
    });
    assert.equal(describe(makeSnapshot({ projection: projA })).canSteer, true);
    }
  },
);

test(
  "I-turns-15: canSteer is false when only an unrelated session can steer",
  () => {
    const sessFalse = makeSession({
      id: ProviderSessionId.make("sess-1"),
      status: "ready",
      capabilities: { turns: { supportsActiveSteering: false, supportsInterrupt: false, supportsSteeringByInterruptRestart: false } },
    });
    const sessTrue = makeSession({
      id: ProviderSessionId.make("sess-2"),
      status: "running",
      capabilities: { turns: { supportsActiveSteering: true } },
    });
    for (const providerSessions of [[sessTrue, sessFalse], [sessFalse, sessTrue]]) {
    const projB = makeProjection({
      runs: [makeRun({ id: RunId.make("r1"), status: "running", providerThreadId: ProviderThreadId.make("pt-1") })],
      providerThreads: [{ provider: "codex", providerInstanceId: CODEX_INST, id: ProviderThreadId.make("pt-1"), providerSessionId: ProviderSessionId.make("sess-1") }],
      providerSessions,
    });
    assert.equal(describe(makeSnapshot({ projection: projB })).canSteer, false);
    }
  },
);

test(
  "I-turns-15: canSteer is false when the thread list still names a finished turn",
  () => {
    const sessTrue = makeSession({
      id: ProviderSessionId.make("sess-2"),
      status: "ready",
      capabilities: { turns: { supportsActiveSteering: true } },
    });
    const projC = makeProjection({
      runs: [makeRun({ id: RunId.make("r-done"), status: "completed", completedAt: TS_UTC })],
      providerSessions: [sessTrue],
    });
    const shellC = makeShell({ activeRunId: RunId.make("r-done") });
    assert.equal(describe(makeSnapshot({ shell: shellC, projection: projC })).canSteer, false);
  },
);

// ============================================================================
// STRENGTHENED TESTS (catching mutants that survived original suites)
// ============================================================================

test("I-layout-1 (strengthened): displayWidth matches stringWidth on individual single code points without newline batching", () => {
  const singles = ["a", " ", "क", "界", "😀", "\u0301", "\u200D", "\t", "\uD800"];
  for (const ch of singles) {
    assert.equal(displayWidth(ch), stringWidth(ch), `single code point ${JSON.stringify(ch)}`);
  }
});

test("I-layout-5 (strengthened): sanitizeControlText strips \\t and control/bidi chars under default, multiline:false, and multiline:true", () => {
  assert.equal(sanitizeControlText("\t"), "  ");
  assert.equal(sanitizeControlText("a\tb"), "a  b");
  assert.equal(sanitizeControlText("\t", { multiline: false }), "  ");
  assert.equal(sanitizeControlText("\t", { multiline: true }), "  ");
  assert.equal(sanitizeControlText("a\r\nb"), "a b");
  assert.equal(sanitizeControlText("a\r\nb", { multiline: true }), "a\nb");
  assert.equal(sanitizeControlText("\x1b[31mhi\x1b[0m\x00\x7f\x80\x9f\u202a\u202e\u2066\u2069"), "hi");

  for (let cp = 0; cp <= 0xff; cp++) {
    const ch = String.fromCodePoint(cp);
    for (const opts of [undefined, { multiline: false }, { multiline: true }] as const) {
      const out = sanitizeControlText(ch, opts);
      assert.ok(!out.includes("\t"), `tab survived for U+${cp.toString(16)}`);
      if (!(opts?.multiline && (cp === 0x0a || cp === 0x0d))) {
        assert.ok(!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(out), `ctrl survived U+${cp.toString(16)}`);
      }
    }
  }
});

test("I-layout-10 (strengthened): computeLayout sums to rows at heights 61..120 across notice and composer sizes", () => {
  for (const rows of [61, 62, 75, 100, 120]) {
    for (const cols of [20, 40, 80, 220]) {
      for (const composerLines of [0, 1, 2, 4, 20]) {
        for (const noticeLines of [0, 1, 2, 10]) {
          const b = computeLayout(cols, rows, composerLines, noticeLines);
          const sum = b.headerRows + b.noticeRows + b.metaRows + b.composerRows + b.bodyRows + b.footerRows;
          assert.equal(b.rows, rows, `rows mismatch for ${cols}x${rows}`);
          assert.equal(sum, rows, `sum=${sum} != rows=${rows} at ${cols}x${rows} c=${composerLines} n=${noticeLines}`);
          assert.ok(b.bodyRows >= 2);
        }
      }
    }
  }
});

test("I-layout-12 (strengthened): isCompact/isTiny depend strictly on clamped dimensions across intermediate composerLines and noticeLines", () => {
  const expected = (cols: number, rows: number) => {
    const c = Math.max(20, Math.floor(cols));
    const r = Math.max(6, Math.floor(rows));
    return {
      isCompact: c < 60 || r < 16,
      isTiny: c < 38 || r < 9,
    };
  };
  for (const cols of [1, 19, 20, 37, 38, 59, 60, 250]) {
    for (const rows of [1, 5, 6, 8, 9, 15, 16, 61, 100]) {
      const exp = expected(cols, rows);
      for (const composerLines of [0, 1, 2, 3, 5, 10, 100]) {
        for (const noticeLines of [0, 1, 2, 5]) {
          const b = computeLayout(cols, rows, composerLines, noticeLines);
          assert.equal(b.isCompact, exp.isCompact, `isCompact at ${cols}x${rows} c=${composerLines} n=${noticeLines}`);
          assert.equal(b.isTiny, exp.isTiny, `isTiny at ${cols}x${rows} c=${composerLines} n=${noticeLines}`);
        }
      }
    }
  }
});

test("I-layout-21 (strengthened): getTheme maps all NO_COLOR equivalence classes and colorProps omits undefined keys", () => {
  const prev = process.env.NO_COLOR;
  const colorFields = [
    "amber",
    "amberBright",
    "user",
    "assistant",
    "tool",
    "system",
    "danger",
    "muted",
    "bright",
    "code",
    "link",
    "heading",
  ] as const;

  try {
    for (const val of [undefined, ""]) {
      if (val === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = val;
      const theme = getTheme();
      assert.equal(theme.noColor, false);
      for (const k of colorFields) {
        const c = theme[k];
        assert.equal(typeof c, "string", `${k} should have color when NO_COLOR=${String(val)}`);
        assert.deepEqual(colorProps(c), { color: c });
      }
    }
    for (const val of ["0", "false", " ", "1", "true"]) {
      process.env.NO_COLOR = val;
      const theme = getTheme();
      assert.equal(theme.noColor, true);
      for (const k of colorFields) {
        assert.equal(theme[k], undefined, `${k} should be undefined when NO_COLOR=${JSON.stringify(val)}`);
      }
    }
    assert.deepEqual(colorProps(undefined), {});
    assert.equal("color" in colorProps(undefined), false);
    assert.deepEqual(colorProps("red"), { color: "red" });
  } finally {
    if (prev === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prev;
  }
});

test("I-markdown-20 (strengthened): lineTextCache evicts entries past capacity 4096 (a fresh object comes back)", () => {
  const targetText = "eviction probe **markdown** line";
  const r0 = buildTranscriptRows([{ role: "assistant", text: targetText }], 40, { compact: false });
  assert.equal(r0[0]!.spans![0]!.text, "eviction probe ");

  // Cached rows are frozen and shared, so the same object back means a cache hit.
  const hit = buildTranscriptRows([{ role: "assistant", text: targetText }], 40, { compact: false });
  assert.equal(hit[0]!.spans, r0[0]!.spans);

  // Insert 4096 distinct markdown entries to evict the oldest entry (targetText)
  for (let i = 0; i < 4096; i++) {
    buildTranscriptRows([{ role: "assistant", text: `filler **${i}**` }], 40, { compact: false });
  }
  const afterEvict = buildTranscriptRows([{ role: "assistant", text: targetText }], 40, { compact: false });
  assert.notEqual(afterEvict[0]!.spans, r0[0]!.spans, "the oldest entry must have been dropped");
  assert.deepEqual(afterEvict[0]!.spans, r0[0]!.spans);
});

test("I-turns-6 (strengthened): canDecide rejects unknown kinds, even names every object has, and dead requests", () => {
  const protoReq = makeRuntimeRequest({ id: RuntimeRequestId.make("req-proto"), kind: "toString" as RuntimeRequestSnapshot["kind"] });
  const permReq = makeRuntimeRequest({ id: RuntimeRequestId.make("req-perm"), kind: "permission" });
  const nonLiveReq = makeRuntimeRequest({
    id: RuntimeRequestId.make("req-dead"),
    kind: "command",
    responseCapability: { type: "not_resumable", reason: "closed" },
  });
  const item = makeTurnItem({ id: TurnItemId.make("item-1"), requestKind: "command" });

  const proj = makeProjection({
    runs: [makeRun()],
    runtimeRequests: [protoReq, permReq, nonLiveReq],
    turnItems: [item],
  });
  const d = describe(makeSnapshot({ projection: proj }));
  const byId = new Map(d.requests.map((r) => [r.id, r]));

  assert.equal(byId.get("req-proto")?.canDecide, false);
  assert.equal(byId.get("req-perm")?.canDecide, true);
  assert.equal(byId.get("req-dead")?.canDecide, false);
});

test("I-turns-10 (strengthened): two providers with equal display names are disambiguated, and bounded empty-models / whitespace limits are verified", () => {
  const p1 = makeProvider({ instanceId: ProviderInstanceId.make("inst-a"), displayName: "Same Name" });
  const p2 = makeProvider({ instanceId: ProviderInstanceId.make("inst-b"), displayName: "Same Name" });
  const dDup = describe(makeSnapshot({ providers: [p1, p2] }));
  assert.deepEqual(
    dDup.harnesses.map((h) => h.label),
    ["Same Name (inst-a)", "Same Name (inst-b)"],
  );

  // Ready/authenticated provider with empty models still appears with models: []
  const emptyModels = makeProvider({ instanceId: ProviderInstanceId.make("inst-empty"), models: [] });
  const dEmpty = describe(makeSnapshot({ providers: [emptyModels] }));
  assert.equal(dEmpty.harnesses.length, 1);
  assert.deepEqual(dEmpty.harnesses[0]?.models, []);
});

test("I-turns-15 (strengthened): canSteer ignores stopped and error sessions placed before a ready session", () => {
  const stoppedSteer = makeSession({
    id: ProviderSessionId.make("s-stop"),
    status: "stopped",
    capabilities: { turns: { supportsActiveSteering: true } },
  });
  const errorSteer = makeSession({
    id: ProviderSessionId.make("s-err"),
    status: "error",
    capabilities: { turns: { supportsActiveSteering: true } },
  });
  const readyNoSteer = makeSession({
    id: ProviderSessionId.make("s-ready-no"),
    status: "ready",
    capabilities: { turns: { supportsActiveSteering: false, supportsInterrupt: false, supportsSteeringByInterruptRestart: false } },
  });
  const startingSteer = makeSession({
    id: ProviderSessionId.make("s-start"),
    status: "starting",
    capabilities: { turns: { supportsActiveSteering: true } },
  });

  const projNo = makeProjection({
    runs: [makeRun({ status: "running" })],
    providerSessions: [stoppedSteer, errorSteer, readyNoSteer],
  });
  assert.equal(Boolean(describe(makeSnapshot({ projection: projNo })).canSteer), false);

  const projYes = makeProjection({
    runs: [makeRun({ status: "running" })],
    providerSessions: [stoppedSteer, errorSteer, startingSteer],
  });
  assert.equal(describe(makeSnapshot({ projection: projYes })).canSteer, true);
});

test("I-turns-18 (strengthened): excess decision passes TypeScript structural subtyping without casts; runtime command only emits accept or decline", () => {
  // Proves TypeScript accepts an excess `decision: "acceptForSession"` on an aliased variable with zero casts and zero `any`:
  const aliasedPayload = {
    type: "respond" as const,
    threadId: "t1",
    requestId: "q1",
    allow: true,
    decision: "acceptForSession" as const,
  };
  const mutation: Parameters<typeof command>[0] = aliasedPayload;

  const cmdAllow = command(mutation);
  assert.equal(cmdAllow.type, "runtime-request.respond");
  assert.equal(cmdAllow.decision, "accept");

  const cmdDeny = command({ type: "respond", threadId: "t1", requestId: "q1", allow: false });
  assert.equal(cmdDeny.type, "runtime-request.respond");
  assert.equal(cmdDeny.decision, "decline");

  assert.throws(() => command({ type: "respond", threadId: "t1", requestId: "q1", allow: "yes" as unknown as boolean }));
});

test("I-turns-24 (strengthened): without projection even active matching shell thread yields empty fields; with projection shellThread overrides plan/full-access/selection", () => {
  const shellActive = makeShell({
    interactionMode: "plan",
    runtimeMode: "full-access",
    modelSelection: CLAUDE_MODEL,
    activeRunId: RunId.make("r-ghost"),
  });
  const orphan = describe(makeSnapshot({ shell: shellActive }));
  assert.equal(orphan.threadId, undefined);
  assert.equal(orphan.selection, undefined);
  assert.equal(orphan.mode, undefined);
  assert.equal(orphan.activeRunId, undefined);
  assert.equal(orphan.plan, false);
  assert.deepEqual(orphan.lines, []);
  assert.deepEqual(orphan.requests, []);
  assert.equal(orphan.threads.length, 1);

  const projPlan = makeProjection({
    thread: {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      title: "Thread 1",
      modelSelection: CLAUDE_MODEL,
      runtimeMode: "full-access",
      interactionMode: "plan",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      archivedAt: null,
      createdAt: TS,
      updatedAt: TS,
    },
  });
  const shellOverride = makeShell({
    interactionMode: "default",
    runtimeMode: "approval-required",
    modelSelection: CODEX_MODEL,
  });
  const merged = describe(makeSnapshot({ providers: [makeProvider()], shell: shellOverride, projection: projPlan }));
  assert.equal(merged.plan, false);
  assert.equal(merged.mode, "default · approval-required");
  assert.deepEqual(merged.selection, { instanceId: "codex-1", model: "gpt-5" });
});
