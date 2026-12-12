// Invariants for src/turns.ts (and the shapes in src/api.ts): B54-B56 and I-turns-1..25.
// B36-B42 in turns.prop.test.ts are not repeated here; see ledger/turns.md for statuses and evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type {
  ModelSelection, OrchestrationV2Command, OrchestrationV2RuntimeRequest, OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem, ServerConfig, ServerProvider,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { OrchestrationV2Command as CommandSchema } from "@t3tools/contracts";
import type { Line, Mutation, RequestCard, Snapshot } from "../../src/api.ts";
import { command, defaultSelection, describe, needsHandoff } from "../../src/turns.ts";
import { createDemo } from "../../src/demo.ts";
import { explore } from "./model.ts";

// --- helpers (derived from the demo snapshot, as in turns.prop.test.ts) ----------------

function freshSnapshot(): Snapshot {
  let snap: Snapshot | undefined;
  const off = createDemo("C:\\work\\relay").subscribe((s) => { snap = s; });
  off();
  return snap!;
}
const BASE = freshSnapshot();
const NOW = Date.parse("2026-12-11T02:00:00.000Z");
type ProjectionRuns = OrchestrationV2ThreadProjection["runs"];
type ProjectionMessages = OrchestrationV2ThreadProjection["messages"];
type ProjectionVisible = OrchestrationV2ThreadProjection["visibleTurnItems"];
type ProjectionSessions = OrchestrationV2ThreadProjection["providerSessions"];
const tplItem = BASE.projection!.turnItems[0]!;
const tplMessage = BASE.projection!.messages[0]!;
const tplRun = BASE.projection!.runs[0]!;

function mkItem(id: string, fields: Record<string, unknown>): OrchestrationV2TurnItem {
  return { ...tplItem, ...fields, id } as unknown as OrchestrationV2TurnItem;
}
function visibleOf(items: readonly OrchestrationV2TurnItem[]) {
  return items.map((item, i) => ({
    position: i, visibility: "local" as const, sourceThreadId: BASE.projection!.thread.id, sourceItemId: item.id, item,
  }));
}
function withProjection(s: Snapshot, edit: (p: OrchestrationV2ThreadProjection) => OrchestrationV2ThreadProjection): Snapshot {
  return { ...s, projection: edit(s.projection!) };
}
function withProviders(s: Snapshot, edit: (p: ServerProvider[]) => ServerProvider[]): Snapshot {
  return { ...s, config: { ...s.config!, providers: edit([...s.config!.providers]) } as ServerConfig };
}
/** The snapshot with its shell key absent (exactOptionalPropertyTypes forbids shell: undefined). */
function withoutShell(s: Snapshot): Snapshot {
  const { shell: _shell, ...rest } = s;
  return rest;
}
function deepFreeze<T>(value: T, seen = new Set<object>()): T {
  if (value && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v, seen);
    Object.freeze(value);
  }
  return value;
}

interface EditSpec {
  id: string;
  fileName: string;
  status?: string;
  runId?: string | null;
  nodeId?: string;
  diffStr?: string;
  newStr?: string;
  oldStr?: string;
  additions?: number;
  deletions?: number;
  changes?: Array<{ operation: string; path: string; oldPath?: string }>;
}
interface PendingSpec {
  id: string;
  kind: string;
  nodeId?: string;
  itemType?: "approval" | "user_input" | "none";
  itemKind?: string;
  prompt?: string | undefined;
  reason?: string;
  runId?: string | null | undefined;
  questions?: Array<{ id: string; header: string; question: string; options: never[] }>;
  edits?: EditSpec[];
}
/** A snapshot (from BASE) carrying the given pending requests, their turn items and pending edits, in order. */
function buildCards(
  specs: PendingSpec[],
  opts: { threadInstance?: string; runs?: unknown[]; providers?: (p: ServerProvider[]) => ServerProvider[] } = {},
): RequestCard[] {
  const items: OrchestrationV2TurnItem[] = [];
  const requests: unknown[] = [];
  for (const sp of specs) {
    const runId = sp.runId === undefined ? "run-1" : sp.runId;
    const itemType = sp.itemType ?? "approval";
    if (itemType === "approval") {
      items.push(mkItem(`item-${sp.id}`, {
        type: "approval_request", requestId: sp.id, runId, requestKind: sp.itemKind ?? "command",
        ...(sp.nodeId !== undefined ? { nodeId: sp.nodeId } : {}),
        ...(sp.prompt !== undefined ? { prompt: sp.prompt } : {}),
        ...(sp.reason !== undefined ? { reason: sp.reason } : {}),
        status: "waiting",
      }));
    } else if (itemType === "user_input") {
      items.push(mkItem(`item-${sp.id}`, {
        type: "user_input_request", requestId: sp.id, runId,
        ...(sp.nodeId !== undefined ? { nodeId: sp.nodeId } : {}),
        questions: sp.questions ?? [{ id: "q1", header: "H", question: "WHAT?", options: [] }],
        status: "waiting",
      }));
    }
    for (const e of sp.edits ?? []) {
      items.push(mkItem(e.id, {
        type: "file_change", runId: e.runId === undefined ? runId : e.runId, status: e.status ?? "running",
        ...(e.nodeId !== undefined ? { nodeId: e.nodeId } : {}),
        fileName: e.fileName,
        ...(e.diffStr !== undefined ? { diffStr: e.diffStr } : {}),
        ...(e.newStr !== undefined ? { newStr: e.newStr } : {}),
        ...(e.oldStr !== undefined ? { oldStr: e.oldStr } : {}),
        ...(e.additions !== undefined ? { additions: e.additions } : {}),
        ...(e.deletions !== undefined ? { deletions: e.deletions } : {}),
        ...(e.changes !== undefined ? { changes: e.changes } : {}),
      }));
    }
    requests.push({
      id: sp.id, nodeId: sp.nodeId ?? "node-1", providerTurnId: null, nativeRequestRef: null, kind: sp.kind,
      status: "pending", responseCapability: { type: "live", providerSessionId: "ps-1" },
      createdAt: tplItem.startedAt, resolvedAt: null,
    });
  }
  let snap: Snapshot = withProjection(BASE, (p) => ({
    ...p,
    thread: {
      ...p.thread,
      ...(opts.threadInstance !== undefined ? { providerInstanceId: ProviderInstanceId.make(opts.threadInstance) } : {}),
    },
    ...(opts.runs !== undefined ? { runs: opts.runs as unknown as ProjectionRuns } : {}),
    turnItems: [...p.turnItems, ...items],
    runtimeRequests: requests as OrchestrationV2RuntimeRequest[],
  }));
  if (opts.providers) snap = withProviders(snap, opts.providers);
  return describe(snap, NOW).requests;
}
const oneCard = (spec: PendingSpec, opts?: Parameters<typeof buildCards>[1]): RequestCard => buildCards([spec], opts)[0]!;
function assertDetailHas(card: RequestCard, needle: string, ctx: string): void {
  assert.ok(card.detail.includes(needle), `${ctx}: detail ${JSON.stringify(card.detail)} should contain ${JSON.stringify(needle)}`);
}

// --- B54: file-edit approval cards (BUG: several shapes lose the path or the preview) --

test("B54: file-change approval always shows every affected full path and a preview of the change", () => {
  const P = "C:\\repo\\src\\a.ts";
  const fileSpec = (edit: EditSpec, prompt?: string, runId?: string | null): PendingSpec => ({
    id: "req-1", kind: "file-change", prompt, runId, edits: [edit],
  });
  const failures: string[] = [];
  const expectPathsAndPreview = (spec: PendingSpec, paths: string[], sentinels: string[], ctx: string) => {
    const card = oneCard(spec);
    for (const path of paths) if (!card.detail.includes(path)) failures.push(`${ctx}: missing path ${JSON.stringify(path)} in ${JSON.stringify(card.detail)}`);
    for (const s of sentinels) if (!card.detail.includes(s)) failures.push(`${ctx}: missing preview ${JSON.stringify(s)} in ${JSON.stringify(card.detail)}`);
  };

  // create (newStr only) and plain edit (diffStr) — the shapes that already work.
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, newStr: "CREATEDLINE" }, "a.ts"), [P], ["CREATEDLINE"], "create newStr");
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, diffStr: "-OLDLINE\n+NEWLINE" }, "a.ts"), [P], ["-OLDLINE", "+NEWLINE"], "edit diffStr");
  // edit given as oldStr+newStr with no diff: both sides of the change are the preview.
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, oldStr: "OLDONLYLINE", newStr: "NEWONLYLINE" }, "a.ts"), [P], ["OLDONLYLINE", "NEWONLYLINE"], "edit old+new");
  // delete given as oldStr only: the removed content is the preview.
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, oldStr: "GONEONLYLINE\nsecond gone" }, "a.ts"), [P], ["GONEONLYLINE"], "delete oldStr");
  // rename via changes[]: both the old and the new full path matter.
  expectPathsAndPreview(
    runtimeRenameSpec(), ["C:\\repo\\src\\original.ts", "C:\\repo\\src\\renamed.ts"], [], "rename changes[]");
  // several files in one changes[] list: every affected path.
  expectPathsAndPreview(
    fileSpec({
      id: "e1", fileName: P, diffStr: "+x",
      changes: [
        { operation: "add", path: P },
        { operation: "add", path: "C:\\repo\\src\\b.ts" },
        { operation: "delete", path: "C:\\repo\\src\\c.ts" },
      ],
    }, "a.ts"),
    [P, "C:\\repo\\src\\b.ts", "C:\\repo\\src\\c.ts"], ["+x"], "multi-file changes[]");
  // several pending edits behind one approval: none may be silently dropped.
  expectPathsAndPreview({
    id: "req-1", kind: "file-change",
    edits: [
      { id: "e1", fileName: "C:\\repo\\one\\a.ts", diffStr: "+ONE" },
      { id: "e2", fileName: "C:\\repo\\two\\b.ts", diffStr: "+TWO" },
    ],
  }, ["C:\\repo\\one\\a.ts", "C:\\repo\\two\\b.ts"], ["+ONE", "+TWO"], "several edits, no prompt");
  // prompt shapes that name the file without being a clean path suffix.
  for (const [ctx, prompt] of [
    ["sentence prompt", "Allow editing C:\\repo\\src\\a.ts?"],
    ["uppercase prompt", "C:\\REPO\\SRC\\A.TS"],
    ["trailing-space prompt", "a.ts "],
    ["multi-resource prompt", "C:\\repo\\src\\a.ts\nC:\\repo\\src\\b.ts"],
  ] as const) {
    expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, diffStr: "+SENTINEL" }, prompt), [P], ["+SENTINEL"], ctx);
  }
  // an edit that has not started yet (idle) is still the pending edit.
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, diffStr: "+SENTINEL", status: "idle" }, "a.ts"), [P], ["+SENTINEL"], "idle edit");
  // approval and edit both without a run id.
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, diffStr: "+SENTINEL", runId: null }, "a.ts", null), [P], ["+SENTINEL"], "null run ids");
  // empty diffStr must fall through to newStr.
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, diffStr: "", newStr: "NEWCONTENTLINE" }, "a.ts"), [P], ["NEWCONTENTLINE"], "empty diffStr + newStr");
  // no body at all: the change counts are the only preview there is.
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: P, additions: 42, deletions: 3 }, "a.ts"), [P], ["42", "3"], "counts only");
  // a very long path is shown in full.
  const longPath = `C:\\repo\\${"deep\\".repeat(60)}a.ts`;
  expectPathsAndPreview(fileSpec({ id: "e1", fileName: longPath, diffStr: "+x" }, "a.ts"), [longPath], ["+x"], "very long path");
  // two pending approvals sharing a run and a basename prompt, with no id linking either edit
  // to its request: neither card may show the other's content. Each says how many changes are
  // waiting and that it could not be matched (decided B54 behaviour for an ambiguous link).
  const two = buildCards([
    { id: "req-1", kind: "file-change", prompt: "a.ts", edits: [{ id: "e1", fileName: "C:\\repo\\one\\a.ts", diffStr: "+ONE" }] },
    { id: "req-2", kind: "file-change", prompt: "a.ts", edits: [{ id: "e2", fileName: "C:\\repo\\two\\a.ts", diffStr: "+TWO" }] },
  ]);
  for (const [idx, card] of two.entries()) {
    if (!card.detail.includes("2 changes are waiting")) failures.push(`ambiguous card ${idx}: waiting count missing in ${JSON.stringify(card.detail)}`);
    if (!card.detail.includes("could not be matched")) failures.push(`ambiguous card ${idx}: unmatched notice missing in ${JSON.stringify(card.detail)}`);
    for (const foreign of ["C:\\repo\\one\\a.ts", "+ONE", "C:\\repo\\two\\a.ts", "+TWO"]) {
      if (card.detail.includes(foreign)) failures.push(`ambiguous card ${idx}: shows foreign edit content ${JSON.stringify(foreign)} in ${JSON.stringify(card.detail)}`);
    }
  }
  // the same two approvals, but each edit shares its request's node id: the exact contract link
  // matches each card to its own edit, and only its own.
  const linked = buildCards([
    { id: "req-1", kind: "file-change", prompt: "a.ts", nodeId: "node-1", edits: [{ id: "e1", fileName: "C:\\repo\\one\\a.ts", diffStr: "+ONE", nodeId: "node-1" }] },
    { id: "req-2", kind: "file-change", prompt: "a.ts", nodeId: "node-2", edits: [{ id: "e2", fileName: "C:\\repo\\two\\a.ts", diffStr: "+TWO", nodeId: "node-2" }] },
  ]);
  for (const [card, ownPath, ownPreview, foreignPath, foreignPreview] of [
    [linked[0]!, "C:\\repo\\one\\a.ts", "+ONE", "C:\\repo\\two\\a.ts", "+TWO"],
    [linked[1]!, "C:\\repo\\two\\a.ts", "+TWO", "C:\\repo\\one\\a.ts", "+ONE"],
  ] as const) {
    if (!card.detail.includes(ownPath)) failures.push(`linked card: missing own path ${JSON.stringify(ownPath)} in ${JSON.stringify(card.detail)}`);
    if (!card.detail.includes(ownPreview)) failures.push(`linked card: missing own preview ${JSON.stringify(ownPreview)} in ${JSON.stringify(card.detail)}`);
    if (card.detail.includes(foreignPath) || card.detail.includes(foreignPreview)) failures.push(`linked card: shows foreign edit in ${JSON.stringify(card.detail)}`);
  }
  // many files in one change: paths are bounded and the hidden count is stated.
  const manyPaths = Array.from({ length: 15 }, (_, i) => `C:\\repo\\src\\f${i}.ts`);
  const many = oneCard(fileSpec({
    id: "e1", fileName: manyPaths[0]!, diffStr: "+x",
    changes: manyPaths.map((path) => ({ operation: "add", path })),
  }, "f0.ts"));
  if (!many.detail.includes(manyPaths[0]!) || !many.detail.includes(manyPaths[11]!)) failures.push(`many-files: first paths missing in ${JSON.stringify(many.detail)}`);
  if (!many.detail.includes("… 3 more files")) failures.push(`many-files: hidden count missing in ${JSON.stringify(many.detail)}`);
  if (many.detail.includes(manyPaths[12]!)) failures.push(`many-files: path beyond bound shown in ${JSON.stringify(many.detail)}`);
  assert.deepEqual(failures, [], "every B54 subcase");
  function runtimeRenameSpec(): PendingSpec {
    return fileSpec({
      id: "e1", fileName: "C:\\repo\\src\\renamed.ts",
      changes: [{ operation: "update", path: "C:\\repo\\src\\renamed.ts", oldPath: "C:\\repo\\src\\original.ts" }],
    }, "renamed.ts");
  }
});

// --- B55: approval titles (BUG: non-decidable kinds and some harnesses lose the name) --

test("B55: approval title names the harness and the intent for every request kind and harness", () => {
  const intents: Record<string, string> = {
    "command": "run a command",
    "file-read": "read a file",
    "file-change": "change a file",
    "mcp-elicitation": "use an MCP tool",
    "permission": "get extra permission",
    "future_kind": "use a tool",
  };
  const failures: string[] = [];
  const checkTitle = (ctx: string, actual: string, expected: string) => {
    if (actual !== expected) failures.push(`${ctx}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
  };
  for (const [kind, intent] of Object.entries(intents)) {
    for (const itemType of ["none", "approval", "user_input"] as const) {
      const expected = `Codex wants to ${intent}`;
      const card = oneCard({ id: "req-1", kind, itemType, itemKind: "command", prompt: "PROMPTLINE" });
      checkTitle(`${kind}/${itemType}`, card.title, expected);
    }
  }
  // user_input reads as a question from the harness, not as a want (decided B55 wording).
  for (const itemType of ["user_input"] as const) {
    const card = oneCard({ id: "req-1", kind: "user_input", itemType, itemKind: "command", prompt: "PROMPTLINE" });
    checkTitle(`user_input/${itemType}`, card.title, "Codex asks a question");
  }
  // harness not in the provider list: the instance id is the name.
  checkTitle("ghost harness",
    oneCard({ id: "req-1", kind: "command", prompt: "x" }, { threadInstance: "ghostinst" }).title,
    "ghostinst wants to run a command");
  // display name that cleans away to nothing: fall back to the instance id, never blank.
  const blankName = oneCard({ id: "req-1", kind: "command", prompt: "x" }, {
    providers: (ps) => ps.map((p) => (p.instanceId === "codex" ? { ...p, displayName: "\u0007" } : p)),
  });
  checkTitle("blank-cleaned display name", blankName.title, "codex wants to run a command");
  // the request's run is on Codex although the thread now names Claude: the run's harness wants this.
  const run = { ...tplRun, id: "run-1", providerInstanceId: ProviderInstanceId.make("codex") };
  const mismatched = oneCard(
    { id: "req-1", kind: "command", prompt: "x", runId: "run-1" },
    { threadInstance: "claude", runs: [run] });
  checkTitle("run harness vs thread harness", mismatched.title, "Codex wants to run a command");
  assert.deepEqual(failures, [], "every B55 subcase");
});

// --- B56: preview bound and hidden count (BUG: blank lines vanish uncounted; huge lines unbounded) --

test("B56: file preview shows at most 12 lines and says exactly how many lines are hidden", () => {
  const previewOf = (body: string): { shown: string[]; hidden: number | undefined } => {
    const card = oneCard({
      id: "req-1", kind: "file-change", prompt: "a.ts",
      edits: [{ id: "e1", fileName: "C:\\repo\\src\\a.ts", diffStr: body }],
    });
    const lines = card.detail.split("\n");
    const rest = lines.slice(1, -1); // drop the path (first) and the "provider · mode" footer (last)
    const hiddenLine = rest.find((l) => /^… \d+ more lines$/.test(l));
    return {
      shown: rest.filter((l) => l !== hiddenLine),
      hidden: hiddenLine === undefined ? undefined : Number(/^… (\d+) more lines$/.exec(hiddenLine)![1]),
    };
  };
  const failures: string[] = [];
  for (const total of [0, 1, 2, 11, 12, 13, 20, 25]) {
    const body = Array.from({ length: total }, (_, i) => `LINE-${i}`).join("\n");
    const { shown, hidden } = previewOf(body);
    if (shown.length !== Math.min(12, total)) failures.push(`total=${total}: shown ${shown.length}`);
    if (hidden !== (total > 12 ? total - 12 : undefined)) failures.push(`total=${total}: hidden ${hidden}`);
  }
  // blank lines are lines too: a 20-line diff alternating content/blank hides 10 lines by any counting.
  const blankBody = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? `CONTENT-${i}` : "")).join("\n");
  const blank = previewOf(blankBody);
  if (blank.shown.length > 12) failures.push(`blank-body shown ${blank.shown.length} > 12`);
  if (blank.hidden !== 20 - blank.shown.length) failures.push(`blank-body hidden ${blank.hidden}, want ${20 - blank.shown.length}`);
  // a single huge diff line is still bounded per line (proposed bound: 2000 chars per shown line).
  const huge = previewOf("X".repeat(5000));
  if (!huge.shown.every((l) => l.length <= 2000)) failures.push(`huge-line lengths ${huge.shown.map((l) => l.length)}`);
  assert.deepEqual(failures, [], "every B56 subcase");
});

// --- I-turns-1: no input mutation -------------------------------------------------------

test("I-turns-1: describe, needsHandoff, defaultSelection and command never mutate their inputs", () => {
  const snap = freshSnapshot();
  const before = describe(snap, NOW);
  deepFreeze(snap);
  const frozenJson = JSON.stringify(snap);
  assert.deepEqual(describe(snap, NOW), before, "describe on a frozen snapshot");
  assert.equal(typeof needsHandoff(snap, { instanceId: ProviderInstanceId.make("claude"), model: "m" }), "boolean");
  defaultSelection(snap, String(snap.shell!.projects[0]!.id), NOW);
  assert.equal(JSON.stringify(snap), frozenJson, "snapshot unchanged");

  const mutations: Mutation[] = [
    { type: "create", threadId: "t1", projectId: "p1", selection: { instanceId: ProviderInstanceId.make("codex"), model: "m", options: [{ id: "e", value: "high" }] }, title: " T " },
    { type: "send", threadId: "t1", text: "hi", selection: { instanceId: ProviderInstanceId.make("codex"), model: "m" }, delivery: "steer", runId: "r1" },
    { type: "interrupt", threadId: "t1", runId: "r1" },
    { type: "respond", threadId: "t1", requestId: "q1", allow: true },
    { type: "mode", threadId: "t1", plan: true },
  ];
  for (const m of mutations) {
    const frozen = deepFreeze(JSON.parse(JSON.stringify(m)) as Mutation);
    const out = command(frozen);
    assert.equal((out as unknown as { threadId: string }).threadId, frozen.threadId);
    assert.deepEqual(frozen, JSON.parse(JSON.stringify(m)) as Mutation, `${m.type} input unchanged`);
  }
});

// --- I-turns-2: streaming append stability (bounded exploration) ------------------------

test("I-turns-2: appending items or growing the last assistant text never moves or rewrites earlier lines (bounded explore)", () => {
  type StreamItem = { kind: "user" | "assistant" | "tool"; text: string };
  interface StreamState { items: readonly StreamItem[] }
  const linesFor = (state: StreamState): Line[] => {
    const items = state.items.map((it, i) => {
      if (it.kind === "user") return mkItem(`s-${i}`, { type: "user_message", messageId: `m-${i}`, text: it.text, runId: null });
      if (it.kind === "assistant") return mkItem(`s-${i}`, { type: "assistant_message", messageId: `m-${i}`, text: it.text, streaming: true, runId: null });
      return mkItem(`s-${i}`, { type: "command_execution", input: "cmd", status: "running", runId: null });
    });
    const messages = state.items.flatMap((it, i) => (it.kind === "tool"
      ? [] : [{ ...tplMessage, id: `m-${i}`, role: it.kind, text: it.text }]));
    const snap = withProjection(BASE, (p) => ({ ...p, turnItems: items, visibleTurnItems: visibleOf(items), messages: messages as unknown as ProjectionMessages, runs: [] }));
    return describe(snap, NOW).lines;
  };
  const oracle = (items: readonly StreamItem[]): Line[] => items.flatMap((it) => {
    if (it.kind === "tool") return [{ role: "tool", label: "running", text: "$ cmd" } as Line];
    if (it.text === "") return [];
    return [{ role: it.kind, text: it.text } as Line];
  });
  const result = explore<StreamState, string>({
    initial: [{ items: [] }],
    actions: (s) => {
      const out: string[] = [];
      if (s.items.length < 3) out.push("append-user", "append-assistant", "append-tool");
      const last = s.items[s.items.length - 1];
      if (last?.kind === "assistant" && last.text.length < 3) out.push("grow");
      return out;
    },
    step: (s, a) => {
      if (a === "append-user") return { items: [...s.items, { kind: "user", text: "U" }] };
      if (a === "append-assistant") return { items: [...s.items, { kind: "assistant", text: "" }] };
      if (a === "append-tool") return { items: [...s.items, { kind: "tool", text: "" }] };
      const items = [...s.items];
      const last = items[items.length - 1]!;
      items[items.length - 1] = { ...last, text: `${last.text}a` };
      return { items };
    },
    key: (s) => JSON.stringify(s.items),
    check: (s, via) => {
      const got = linesFor(s);
      assert.deepEqual(got, oracle(s.items), `state ${JSON.stringify(s.items)}`);
      if (via?.action === "grow") {
        const before = linesFor(via.from);
        if (before.length === got.length) {
          assert.deepEqual(got.slice(0, -1), before.slice(0, -1), "earlier lines unchanged while growing");
          assert.ok(got[got.length - 1]!.text.startsWith(before[before.length - 1]!.text), "growing line keeps its prefix");
        } else {
          assert.equal(got.length, before.length + 1, "first chunk appends exactly one line");
          assert.deepEqual(got.slice(0, before.length), before, "earlier lines unchanged when first chunk lands");
        }
      }
    },
  });
  assert.equal(result.closed, true, "the bounded stream space was fully explored");
  assert.ok(result.states > 10, `explored ${result.states} states`);
});

// --- I-turns-3: position order ----------------------------------------------------------

test("I-turns-3: line order is projection position order, stable for ties, whatever the input order", () => {
  const ids = ["A", "B", "C", "D"];
  const permutations = (xs: string[]): string[][] =>
    xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
  let cases = 0;
  for (const inputOrder of permutations(ids)) {
    for (let mask = 0; mask < 16; mask += 1) {
      const positionOf = new Map(ids.map((id, i) => [id, (mask >> i) & 1]));
      const items = inputOrder.map((id) => mkItem(`i-${id}`, {
        type: "assistant_message", messageId: `m-${id}`, text: `TEXT-${id}`, streaming: false, runId: null,
      }));
      const visible = inputOrder.map((id, i) => ({
        position: positionOf.get(id)!, visibility: "local" as const,
        sourceThreadId: BASE.projection!.thread.id, sourceItemId: `i-${id}`, item: items[i]!,
      }));
      const snap = withProjection(BASE, (p) => ({ ...p, turnItems: items, visibleTurnItems: visible as unknown as ProjectionVisible, messages: [] }));
      const expected = inputOrder
        .map((id, i) => ({ id, pos: positionOf.get(id)!, i }))
        .sort((a, b) => a.pos - b.pos || a.i - b.i)
        .map((e) => `TEXT-${e.id}`);
      assert.deepEqual(describe(snap, NOW).lines.map((l) => l.text), expected, `order=${inputOrder} mask=${mask}`);
      cases += 1;
    }
  }
  assert.equal(cases, 24 * 16);
});

// --- I-turns-4: lines must not vanish when visible items start ---------------------

test("I-turns-4: a messages-fallback line never disappears when visible items arrive", () => {
  const messages = [
    { ...tplMessage, runId: "run-live", id: "msg-u", role: "user" as const, text: "USER-TEXT" },
    { ...tplMessage, runId: "run-live", id: "msg-a", role: "assistant" as const, text: "ASSISTANT-TEXT" },
  ];
  const runs = [{ ...tplRun, id: "run-live", status: "running" }] as unknown as ProjectionRuns;
  const empty = withProjection(BASE, (p) => ({ ...p, runs, visibleTurnItems: [], messages: messages as unknown as ProjectionMessages }));
  assert.deepEqual(describe(empty, NOW).lines.map((l) => l.text), ["USER-TEXT", "ASSISTANT-TEXT"]);
  const userItem = mkItem("i-u", { type: "user_message", messageId: "msg-u", text: "USER-TEXT", runId: null });
  const arrived = withProjection(BASE, (p) => ({
    ...p, runs, turnItems: [userItem], visibleTurnItems: visibleOf([userItem]), messages: messages as unknown as ProjectionMessages,
  }));
  assert.ok(describe(arrived, NOW).lines.some((l) => l.text === "ASSISTANT-TEXT"), "assistant line survives the first visible item");
});

test("I-turns-26: undone and never-started messages stay hidden, whatever else has arrived", () => {
  // Every status × started × which messages already have an item × whether anything is visible.
  const statuses = ["queued", "preparing", "starting", "running", "waiting", "completed", "failed", "interrupted", "cancelled", "rolled_back"];
  let hiddenCases = 0;
  let waitingCases = 0;
  for (const status of statuses) for (const started of [false, true]) for (const hasItem of [false, true]) for (const others of [false, true]) {
    const run = { ...tplRun, id: "run-x", status, startedAt: started ? tplRun.startedAt ?? new Date(NOW) : null };
    const mine = mkItem("i-x", { type: "user_message", messageId: "msg-x", text: "SUBJECT", runId: "run-x" });
    const other = mkItem("i-o", { type: "user_message", messageId: "msg-o", text: "OTHER", runId: null });
    const hidden = status === "rolled_back" || status === "queued" || (status === "cancelled" && !started);
    const snap = withProjection(BASE, (p) => ({
      ...p, runs: [run] as unknown as ProjectionRuns,
      turnItems: [...(others ? [other] : []), ...(hasItem ? [mine] : [])],
      visibleTurnItems: visibleOf([...(others ? [other] : []), ...(hasItem && !hidden ? [mine] : [])]), // T3 leaves hidden ones out
      messages: [
        { ...tplMessage, id: "msg-x", role: "user", text: "SUBJECT", runId: "run-x" },
        ...(others ? [{ ...tplMessage, id: "msg-o", role: "user", text: "OTHER", runId: null }] : []),
      ] as unknown as ProjectionMessages,
    }));
    const count = describe(snap, NOW).lines.filter((l) => l.text === "SUBJECT").length;
    const at = `${status} started=${started} item=${hasItem} others=${others}`;
    if (hidden) { hiddenCases++; assert.equal(count, 0, `${at}: must stay hidden`); continue; }
    assert.ok(count <= 1, `${at}: shown ${count} times`);
    if (hasItem || !others || ["preparing", "starting", "running", "waiting"].includes(status)) {
      waitingCases++;
      assert.equal(count, 1, `${at}: must be shown`);
    }
  }
  assert.ok(hiddenCases >= 20 && waitingCases >= 40, `${hiddenCases} hidden, ${waitingCases} shown`);
});

// --- I-turns-5: item/message precedence breaks monotonic growth --------------------

test("I-turns-5: a streaming assistant line only grows while its text grows", () => {
  const messages = [{ ...tplMessage, id: "msg-a", role: "assistant" as const, text: "FULL-MESSAGE-TEXT" }];
  const at = (text: string) => {
    const item = mkItem("i-a", { type: "assistant_message", messageId: "msg-a", text, streaming: true, runId: null });
    const snap = withProjection(BASE, (p) => ({
      ...p, turnItems: [item], visibleTurnItems: visibleOf([item]), messages: messages as unknown as ProjectionMessages,
    }));
    return describe(snap, NOW).lines[0]?.text;
  };
  const first = at("");
  const second = at("F");
  assert.ok(first !== undefined && second !== undefined && second.startsWith(first), `line shrank ${JSON.stringify(first)} -> ${JSON.stringify(second)}`);
});

// --- I-turns-6: canDecide formula --------------------------------------------------------

test("I-turns-6: canDecide is exactly live-capability AND a decidable kind AND no kind/item mismatch, for every kind, capability and item shape", () => {
  const kinds = ["command", "file-read", "file-change", "mcp-elicitation", "permission", "user_input", "auth_refresh", "dynamic_tool_call", "future_kind"];
  const decidable = new Set(["command", "file-read", "file-change", "mcp-elicitation", "permission"]);
  const caps: Record<string, unknown> = {
    live: { type: "live", providerSessionId: "ps-1" },
    message: { type: "message" },
    not_resumable: { type: "not_resumable", reason: "gone" },
  };
  let cases = 0;
  for (const kind of kinds) {
    for (const [capName, cap] of Object.entries(caps)) {
      for (const itemType of ["none", "approval", "user_input"] as const) {
        const items: OrchestrationV2TurnItem[] = [];
        if (itemType === "approval") {
          items.push(mkItem("i-1", { type: "approval_request", requestId: "req-1", runId: "run-1", requestKind: "command", prompt: "P", status: "waiting" }));
        } else if (itemType === "user_input") {
          items.push(mkItem("i-1", { type: "user_input_request", requestId: "req-1", runId: "run-1", questions: [{ id: "q", header: "H", question: "Q?", options: [] }], status: "waiting" }));
        }
        const snap = withProjection(BASE, (p) => ({
          ...p, turnItems: [...p.turnItems, ...items],
          runtimeRequests: [{
            id: "req-1", nodeId: "n", providerTurnId: null, nativeRequestRef: null, kind, status: "pending",
            responseCapability: cap, createdAt: tplItem.startedAt, resolvedAt: null,
          }] as unknown as OrchestrationV2RuntimeRequest[],
        }));
        const cards = describe(snap, NOW).requests;
        // T3 presents neither of these, nor a question without its text (I-parity-11).
        const presented = kind !== "auth_refresh" && kind !== "dynamic_tool_call" && (kind !== "user_input" || itemType === "user_input");
        assert.equal(cards.length, presented ? 1 : 0, `${kind}/${capName}/${itemType} shown once`);
        cases += 1;
        if (!presented) continue;
        // Decided I-turns-7 rule: a user-input item behind a decidable kind, or an approval item
        // whose requestKind (fixed "command" here) disagrees with the runtime kind, is view-only.
        const mismatch = itemType === "user_input" ? decidable.has(kind)
          : itemType === "approval" ? kind !== "command" : false;
        assert.equal(cards[0]!.canDecide, capName === "live" && decidable.has(kind) && !mismatch, `${kind}/${capName}/${itemType}`);
      }
    }
  }
  assert.equal(cases, 9 * 3 * 3);
});

// --- I-turns-7: card vs transcript intent consistency -----------------------------------

test("I-turns-7: the card title, its detail and the transcript approval line all describe the same intent", () => {
  // Item says file-change, runtime request says command. Decided rule (T3's own
  // derivePendingThreadRequests): the runtime kind is the single intent source for the card
  // title, the preview gating and the transcript approval line; a kind/item mismatch is
  // view-only, never an offered Allow/Decline.
  const items = [
    mkItem("i-1", { type: "approval_request", requestId: "req-1", runId: "run-1", requestKind: "file-change", prompt: "a.ts", status: "waiting" }),
    mkItem("e-1", { type: "file_change", runId: "run-1", status: "running", fileName: "C:\\repo\\src\\a.ts", diffStr: "+SENTINEL" }),
  ];
  const snap = withProjection(BASE, (p) => ({
    ...p, turnItems: [...p.turnItems, ...items], visibleTurnItems: visibleOf(items),
    runtimeRequests: [{
      id: "req-1", nodeId: "n", providerTurnId: null, nativeRequestRef: null, kind: "command", status: "pending",
      responseCapability: { type: "live", providerSessionId: "ps-1" }, createdAt: tplItem.startedAt, resolvedAt: null,
    }] as unknown as OrchestrationV2RuntimeRequest[],
  }));
  const data = describe(snap, NOW);
  const card = data.requests[0]!;
  const line = data.lines.find((l) => l.label === "approval")!;
  assert.ok(line.text.startsWith("run a command"), `transcript line follows the runtime kind: ${line.text}`);
  assert.ok(card.title.includes("run a command"), `card title must match the transcript intent: ${card.title}`);
  assert.equal(card.canDecide, false, "a kind/item mismatch is never decidable here");
  assert.ok(!card.detail.includes("+SENTINEL"), `preview gating follows the runtime kind: ${card.detail}`);

  // User-input item behind a command request: the title follows the runtime kind, and the
  // card is view-only (accept/decline would not answer the questions).
  const qItems = [mkItem("i-2", {
    type: "user_input_request", requestId: "req-2", runId: "run-1",
    questions: [{ id: "q", header: "H", question: "WHICH?", options: [] }], status: "waiting",
  })];
  const snap2 = withProjection(BASE, (p) => ({
    ...p, turnItems: [...p.turnItems, ...qItems],
    runtimeRequests: [{
      id: "req-2", nodeId: "n", providerTurnId: null, nativeRequestRef: null, kind: "command", status: "pending",
      responseCapability: { type: "live", providerSessionId: "ps-1" }, createdAt: tplItem.startedAt, resolvedAt: null,
    }] as unknown as OrchestrationV2RuntimeRequest[],
  }));
  const card2 = describe(snap2, NOW).requests[0]!;
  assert.ok(card2.title.includes("run a command"), `card must follow its runtime kind: ${card2.title}`);
  assert.equal(card2.canDecide, false, "a user-input item is never decidable with accept/decline");
});

// --- I-turns-8: activeRunId accuracy ------------------------------------------------

test("I-turns-8: activeRunId is present exactly when the projection has an active run, and names it", () => {
  const mkRun = (status: string) => ({ ...tplRun, id: "run-live", status });
  const shellWith = (activeRunId: string | null) => ({
    ...BASE.shell!,
    threads: BASE.shell!.threads.map((t) => ({ ...t, activeRunId: activeRunId as typeof t.activeRunId })),
  });
  const cases: Array<{ name: string; shell: boolean; active: string | null; runs: unknown[]; expected: string | undefined }> = [
    { name: "no shell, running", shell: false, active: null, runs: [mkRun("running")], expected: "run-live" },
    { name: "shell null, running", shell: true, active: null, runs: [mkRun("running")], expected: "run-live" },
    { name: "shell ghost, running", shell: true, active: "ghost-run", runs: [mkRun("running")], expected: "run-live" },
    { name: "shell id, completed only", shell: true, active: "run-live", runs: [mkRun("completed")], expected: undefined },
    { name: "shell ghost, no runs", shell: true, active: "ghost-run", runs: [], expected: undefined },
    { name: "no shell, completed only", shell: false, active: null, runs: [mkRun("completed")], expected: undefined },
  ];
  const failures: string[] = [];
  for (const c of cases) {
    const snap: Snapshot = {
      ...(c.shell ? BASE : withoutShell(BASE)),
      ...(c.shell ? { shell: shellWith(c.active) } : {}),
      projection: { ...BASE.projection!, runs: c.runs as unknown as ProjectionRuns },
    };
    const got = describe(snap, NOW).activeRunId;
    if (got !== c.expected) failures.push(`${c.name}: got ${JSON.stringify(got)}, want ${JSON.stringify(c.expected)}`);
  }
  assert.deepEqual(failures, [], "every shell/projection combination");
});

// --- I-turns-9: limited thread vs selection harness ---------------------------------------

test("I-turns-9: the thread is limited only for the exact selection whose run failed", () => {
  const failedRun = {
    ...tplRun, id: "run-fail", status: "failed", providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" },
  };
  const errItem = mkItem("err-1", {
    type: "error", runId: "run-fail", status: "failed",
    failure: { class: "usage_limit", message: "LIMITED", code: "x", retryable: false },
  });
  const snapWithSelection = (instanceId: string, model: string): Snapshot => ({
    ...withoutShell(BASE),
    projection: {
      ...BASE.projection!, runs: [failedRun] as unknown as ProjectionRuns,
      turnItems: [errItem],
      thread: {
        ...BASE.projection!.thread, providerInstanceId: ProviderInstanceId.make(instanceId),
        modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model },
      },
    },
  });
  // The thread selection was switched to Claude after the Codex failure: the thread is not
  // limited for Claude (the controller already gates with the same instance+model comparison
  // against Data.selection), Claude is not marked limited, and the failed Codex instance is.
  const switched = describe(snapWithSelection("claude", "claude-opus-5-5"), NOW);
  assert.equal(switched.limited, false, "not limited for a different harness selection");
  assert.equal(switched.harnesses.find((h) => h.id === "claude")!.limited, undefined, "Claude is not limited");
  assert.equal(switched.harnesses.find((h) => h.id === "codex")!.limited, true, "the failed instance is marked");
  // The exact selection whose run failed is limited; another model of the same harness is not
  // (a T3 limit may cover one model only).
  assert.equal(describe(snapWithSelection("codex", "gpt-6.3-astra"), NOW).limited, true, "the failed selection itself");
  assert.equal(describe(snapWithSelection("codex", "another-model"), NOW).limited, false, "another model of the same harness");
});

// --- I-turns-10: harness offering gate -----------------------------------------------------

test("I-turns-10: a locked harness is never offered models, a ready one always is (all provider flag combinations); duplicate display names are disambiguated", () => {
  const codexBase = BASE.config!.providers.find((p) => p.instanceId === "codex")!;
  const slugs = codexBase.models.map((m) => m.slug);
  let cases = 0;
  for (const enabled of [true, false]) {
    for (const installed of [true, false]) {
      for (const availability of [undefined, "available", "unavailable"] as const) {
        for (const status of ["ready", "warning", "error", "disabled"] as const) {
          for (const auth of ["authenticated", "unauthenticated", "unknown"] as const) {
            const variant: ServerProvider = {
              ...codexBase, enabled, installed, status,
              ...(availability === undefined ? {} : { availability }),
              auth: { status: auth, label: "x" } as ServerProvider["auth"],
            } as ServerProvider;
            const snap = withProviders(BASE, () => [variant]);
            const harnesses = describe(snap, NOW).harnesses;
            assert.equal(harnesses.length, enabled ? 1 : 0, `enabled=${enabled} shown`);
            if (enabled) {
              const usable = installed && availability !== "unavailable" &&
                (status === "ready" || status === "warning") && auth !== "unauthenticated";
              assert.equal(harnesses[0]!.models.length > 0, usable, `usable=${usable} inst=${installed} av=${availability} st=${status} auth=${auth}`);
              for (const m of harnesses[0]!.models) {
                assert.equal(m.instanceId, harnesses[0]!.id);
                assert.ok(slugs.includes(m.model), `offered model ${m.model} is one the provider has`);
              }
            }
            cases += 1;
          }
        }
      }
    }
  }
  assert.equal(cases, 2 * 2 * 3 * 4 * 3);
  // ordinary duplicate display names get the instance suffix (the adversarial case is I-turns-12).
  const dup = withProviders(BASE, (ps) => ps.map((p) => ({ ...p, displayName: "Same Name" })));
  const labels = describe(dup, NOW).harnesses.map((h) => h.label);
  assert.equal(new Set(labels).size, labels.length, `labels unique: ${labels}`);
  assert.ok(labels.every((l) => / \(.+\)$/.test(l)), `suffixed: ${labels}`);
});

// --- I-turns-11: unknown provider enums fail open ------------------------------------

test("I-turns-11: unknown future provider states are never offered models (fail closed)", () => {
  const failures: string[] = [];
  for (const patch of [
    { auth: { status: "future_auth" } },
    { availability: "future_availability" },
    { status: "future_state" },
  ] as Array<Record<string, unknown>>) {
    const snap = withProviders(BASE, (ps) => ps.map((p) =>
      (p.instanceId === "codex" ? { ...p, ...patch } : p) as ServerProvider));
    const h = describe(snap, NOW).harnesses.find((x) => x.id === "codex")!;
    if (h.models.length !== 0) failures.push(`${JSON.stringify(patch)} offered ${h.models.length} models`);
  }
  assert.deepEqual(failures, [], "every unknown enum value");
});

// --- I-turns-12: harness label uniqueness --------------------------------------------

test("I-turns-12: harness labels are unique whenever instance ids are", () => {
  const ps: ServerProvider[] = [
    { ...BASE.config!.providers[0]!, instanceId: ProviderInstanceId.make("x1"), displayName: "Codex" },
    { ...BASE.config!.providers[0]!, instanceId: ProviderInstanceId.make("x2"), displayName: "Codex" },
    { ...BASE.config!.providers[1]!, instanceId: ProviderInstanceId.make("x3"), displayName: "Codex (x1)" },
  ];
  const labels = describe(withProviders(BASE, () => ps), NOW).harnesses.map((h) => h.label);
  assert.equal(new Set(labels).size, labels.length, `labels collide: ${labels}`);
});

// --- I-turns-13: usage percent stays in range on contract values ----------------------------

test("I-turns-13: rendered usage percent is an integer in [0,100] for every contract usedPercent", () => {
  const cases: Array<[number, number]> = [
    [0, 0], [0.4, 0], [0.5, 1], [49.5, 50], [50, 50], [99.4, 99], [99.5, 100], [99.9, 100], [100, 100],
  ];
  for (const [used, expected] of cases) {
    const snap = withProviders(BASE, (ps) => ps.map((p) => (p.instanceId === "codex"
      ? { ...p, usageLimits: { checkedAt: p.usageLimits!.checkedAt, windows: [{ id: "weekly", kind: "weekly" as const, label: "Weekly", usedPercent: used }] } }
      : p)));
    const usage = describe(snap, NOW).harnesses.find((h) => h.id === "codex")!.usage!;
    const m = /(\d+)% used$/.exec(usage);
    assert.ok(m, `integer percent in ${JSON.stringify(usage)}`);
    assert.equal(Number(m[1]), expected, `used=${used}`);
    assert.ok(Number(m[1]) >= 0 && Number(m[1]) <= 100);
  }
});

// --- I-turns-14: out-of-contract usage values -----------------------------------------

test("I-turns-14: rendered usage percent stays in [0,100] even for out-of-contract window values", () => {
  // Finite out-of-range values clamp to [0,100]; non-finite values are unknown, so the window
  // is omitted rather than rendered (decided defence-in-depth rule).
  const cases: Array<[number, string | undefined]> = [
    [Number.NaN, undefined],
    [Number.POSITIVE_INFINITY, undefined],
    [Number.NEGATIVE_INFINITY, undefined],
    [-5, "weekly 0% used"],
    [150, "weekly 100% used"],
  ];
  for (const [used, expected] of cases) {
    const snap = withProviders(BASE, (ps) => ps.map((p) => (p.instanceId === "codex"
      ? { ...p, usageLimits: { checkedAt: p.usageLimits!.checkedAt, windows: [{ id: "weekly", kind: "weekly" as const, label: "Weekly", usedPercent: used }] } }
      : p)));
    const usage = describe(snap, NOW).harnesses.find((h) => h.id === "codex")!.usage;
    assert.equal(usage, expected, `used=${used} rendered ${JSON.stringify(usage)}`);
  }
});

// --- I-turns-15: steering gate ---------------------------------------------------------------

test("I-turns-15: canSteer follows the live session's declared steering, stays open before one attaches, and is off during a compaction or after Stop", () => {
  // Not attached to a provider thread yet, so the provider's latest live session counts; the attached case is in check-ui.test.ts.
  const run = { ...tplRun, id: "run-live", status: "running", providerThreadId: null, providerInstanceId: ProviderInstanceId.make("codex") };
  const sessBase = BASE.projection!.providerSessions[0]!;
  const turnsFor = (active: boolean, interrupt: boolean, restart: boolean) => ({
    ...sessBase.capabilities.turns,
    supportsActiveSteering: active, supportsInterrupt: interrupt, supportsSteeringByInterruptRestart: restart,
  });
  const snapWith = (
    sessions: unknown[], compaction: "none" | "running-self" | "running-other" | "completed-self",
  ) => {
    const turnItems: OrchestrationV2TurnItem[] = compaction === "none" ? [] : [mkItem("c-1", {
      type: "compaction", driver: null, status: compaction.startsWith("completed") ? "completed" : "running",
      runId: compaction.endsWith("other") ? "run-other" : "run-live",
    })];
    const snap: Snapshot = {
      ...withoutShell(BASE),
      projection: {
        ...BASE.projection!, runs: [run] as unknown as ProjectionRuns,
        thread: { ...BASE.projection!.thread, activeProviderThreadId: null }, providerThreads: [],
        providerSessions: sessions as unknown as ProjectionSessions, turnItems,
      },
    };
    return describe(snap, NOW).canSteer;
  };
  const sess = (status: string, instanceId: string, turns: ReturnType<typeof turnsFor>) => ({
    ...sessBase, id: `sess-${status}-${instanceId}`, status, providerInstanceId: ProviderInstanceId.make(instanceId),
    capabilities: { ...sessBase.capabilities, turns },
  });
  for (const status of ["starting", "ready", "running", "waiting", "stopped", "error"]) {
    for (const active of [false, true]) {
      for (const interrupt of [false, true]) {
        for (const restart of [false, true]) {
          const live = status !== "stopped" && status !== "error";
          const expected = !live || active || (interrupt && restart); // a dead session says nothing
          assert.equal(snapWith([sess(status, "codex", turnsFor(active, interrupt, restart))], "none"), expected,
            `status=${status} a=${active} i=${interrupt} r=${restart}`);
        }
      }
    }
  }
  assert.equal(snapWith([], "none"), true, "no session yet: T3 keeps the message for this turn");
  for (const [a, b] of [[true, false], [false, true]] as const) {
    const pair = [sess("stopped", "codex", turnsFor(a, a, a)), sess("ready", "codex", turnsFor(b, b, b))];
    assert.equal(snapWith(pair, "none"), b, "stopped session skipped");
    assert.equal(snapWith([...pair].reverse(), "none"), b, "stopped session skipped in any order");
  }
  assert.equal(snapWith([sess("ready", "codex", turnsFor(true, false, false))], "running-self"), false, "running compaction blocks");
  assert.equal(snapWith([sess("ready", "codex", turnsFor(true, false, false))], "running-other"), true, "another run's compaction does not block");
  assert.equal(snapWith([sess("ready", "codex", turnsFor(true, false, false))], "completed-self"), true, "completed compaction does not block");
  for (const [status, runId, expected] of [["running", "run-live", false], ["completed", "run-live", false], ["cancelled", "run-live", true], ["running", "run-other", true]] as const) {
    const stop = mkItem("s-1", { type: "run_interrupt_request", status, runId, message: "Stop" });
    const snap = withProjection(withoutShell(BASE) as typeof BASE, (p) => ({
      ...p, runs: [run] as unknown as ProjectionRuns, turnItems: [stop],
      providerSessions: [sess("ready", "codex", turnsFor(true, false, false))] as unknown as ProjectionSessions,
    }));
    assert.equal(describe(snap, NOW).canSteer, expected, `stop request ${status} on ${runId}`);
  }
});

// --- I-turns-16: commands pass T3's real schema decoder --------------------------------------

test("I-turns-16: every command() shape for contract-valid mutations decodes with T3's OrchestrationV2Command schema", () => {
  const sel = (options?: Array<{ id: string; value: string | boolean }>): ModelSelection => ({
    instanceId: ProviderInstanceId.make("codex"), model: "gpt-x",
    ...(options === undefined ? {} : { options }),
  });
  const optionClasses: Array<Array<{ id: string; value: string | boolean }> | undefined> = [
    undefined, [], [{ id: "effort", value: "high" }], [{ id: "flag", value: true }],
    [{ id: "effort", value: "high" }, { id: "flag", value: false }],
  ];
  const mutations: Mutation[] = [];
  for (const options of optionClasses) {
    mutations.push({ type: "create", threadId: "t1", projectId: "p1", selection: sel(options), title: "  Padded Title  " });
  }
  for (const delivery of ["start", "queue", "steer"] as const) {
    for (const text of ["plain text", "/compact", "/src/a.ts broken", " leading space"]) {
      mutations.push({ type: "send", threadId: "t1", text, selection: sel([{ id: "effort", value: "high" }]), delivery, runId: "r1" });
      mutations.push({ type: "send", threadId: "t1", text, selection: sel(), delivery, runId: "r1" });
    }
  }
  mutations.push({ type: "interrupt", threadId: "t1", runId: "r1" });
  mutations.push({ type: "respond", threadId: "t1", requestId: "q1", allow: true });
  mutations.push({ type: "respond", threadId: "t1", requestId: "q1", allow: false });
  mutations.push({ type: "mode", threadId: "t1", plan: true });
  mutations.push({ type: "mode", threadId: "t1", plan: false });

  for (const m of mutations) {
    const built = command(m);
    let decoded!: OrchestrationV2Command;
    assert.doesNotThrow(() => { decoded = Schema.decodeSync(CommandSchema)(built); }, `${m.type} must decode`);
    assert.equal(decoded!.type, built.type);
    if (m.type === "create") {
      const d = decoded as Extract<OrchestrationV2Command, { type: "thread.create" }>;
      assert.equal(d.title, m.title.trim());
      assert.equal(d.runtimeMode, "approval-required");
      assert.equal(d.interactionMode, "default");
    }
    if (m.type === "respond") {
      const d = decoded as Extract<OrchestrationV2Command, { type: "runtime-request.respond" }>;
      assert.equal(d.decision, m.allow ? "accept" : "decline");
    }
    if (m.type === "mode") {
      const d = decoded as Extract<OrchestrationV2Command, { type: "thread.interaction-mode.set" }>;
      assert.equal(d.interactionMode, m.plan ? "plan" : "default");
    }
  }
});

// --- I-turns-17: malformed selection options are dropped, never sent ------------------------

test("I-turns-17: command() sends only option values T3's decoder accepts, dropping invalid ones", () => {
  const badOptions: unknown[] = [
    ["x"], [null], [42], [{ id: 123, value: "x" }], [{ id: "effort" }],
    [{ id: "effort", value: 3 }], [{ id: "effort", value: null }], [{ id: "effort", value: { a: 1 } }],
    [{ id: "", value: "x" }], [{ id: "effort", value: "" }], [{ id: "  ", value: "x" }],
  ];
  const sendWith = (options: unknown) => command({
    type: "send", threadId: "t1", text: "hi", delivery: "start",
    selection: { instanceId: "codex", model: "m", options } as unknown as ModelSelection,
  });
  for (const options of badOptions) {
    const built = sendWith(options);
    assert.equal(built.type, "message.dispatch");
    const decoded = Schema.decodeSync(CommandSchema)(built);
    assert.equal(decoded.type, "message.dispatch");
    if (built.type === "message.dispatch") {
      assert.deepEqual(built.modelSelection?.options ?? [], [], `options=${JSON.stringify(options)} all dropped`);
    }
  }
  // Valid options survive alongside dropped invalid ones, and a fully valid selection is
  // passed through untouched.
  const mixed = sendWith([{ id: "effort", value: "high" }, { id: "bad", value: 3 }, { id: "flag", value: true }]);
  assert.equal(mixed.type, "message.dispatch");
  if (mixed.type === "message.dispatch") {
    assert.deepEqual(mixed.modelSelection?.options, [{ id: "effort", value: "high" }, { id: "flag", value: true }]);
  }
  assert.doesNotThrow(() => Schema.decodeSync(CommandSchema)(mixed));
  const goodSel: ModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "m", options: [{ id: "effort", value: "high" }] };
  const good = command({ type: "send", threadId: "t1", text: "hi", delivery: "start", selection: goodSel });
  assert.equal(good.type, "message.dispatch");
  if (good.type === "message.dispatch") assert.equal(good.modelSelection, goodSel, "valid selection untouched");
});

// --- I-turns-18: respond can never grant session-wide approval --------------------------------

test("I-turns-18: a respond mutation can only ever send accept or decline — never a session-wide or always grant, whatever extra fields the input carries", () => {
  const extras: Array<Record<string, unknown>> = [
    {}, { decision: "acceptForSession" }, { decision: "acceptAlways", answers: { q: "a" } },
    { decision: "cancel", feedback: "no" },
  ];
  for (const allow of [true, false]) {
    for (const extra of extras) {
      const c = command({ type: "respond", threadId: "t1", requestId: "q1", allow, ...extra } as unknown as Mutation);
      assert.equal(c.type, "runtime-request.respond");
      if (c.type === "runtime-request.respond") {
        assert.equal(c.decision, allow ? "accept" : "decline");
        assert.ok(!("answers" in c) && !("feedback" in c), "no answers/feedback smuggled in");
      }
      assert.ok(!JSON.stringify(c).includes("acceptForSession") && !JSON.stringify(c).includes("acceptAlways"));
    }
  }
});

// --- I-turns-19: needsHandoff basics ------------------------------------------------------------

test("I-turns-19: needsHandoff is false without visible history and false for the baseline instance (no starting-handoff run)", () => {
  const codex: ModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "m1" };
  const claude: ModelSelection = { instanceId: ProviderInstanceId.make("claude"), model: "m2" };
  const run = (id: string, sel: ModelSelection, patch: Record<string, unknown> = {}) => ({
    ...tplRun, id, status: "completed", providerInstanceId: sel.instanceId, modelSelection: sel,
    startedAt: tplRun.startedAt, ...patch,
  });
  const scenarios: Array<{ name: string; runs: unknown[]; threadSel: ModelSelection; baseline: string }> = [
    { name: "no runs", runs: [], threadSel: codex, baseline: "codex" },
    { name: "one started run", runs: [run("r1", codex)], threadSel: claude, baseline: "codex" },
    { name: "last started wins", runs: [run("r1", codex), run("r2", claude)], threadSel: codex, baseline: "claude" },
    { name: "rolled-back run ignored", runs: [run("r1", codex), run("r2", claude, { status: "rolled_back" })], threadSel: claude, baseline: "codex" },
    { name: "null-started run ignored", runs: [run("r1", codex, { startedAt: null })], threadSel: claude, baseline: "claude" },
  ];
  for (const sc of scenarios) {
    for (const visible of [[], BASE.projection!.visibleTurnItems]) {
      const snap = withProjection(BASE, (p) => ({
        ...p, runs: sc.runs as unknown as ProjectionRuns, visibleTurnItems: visible as unknown as ProjectionVisible,
        thread: { ...p.thread, modelSelection: sc.threadSel },
      }));
      for (const target of ["codex", "claude", "ghostinst"]) {
        const expected = visible.length > 0 && target !== sc.baseline;
        assert.equal(needsHandoff(snap, { instanceId: ProviderInstanceId.make(target), model: "mx" }), expected,
          `${sc.name} visible=${visible.length > 0} target=${target}`);
      }
    }
  }
});

// --- I-turns-20: needsHandoff baseline vs committed handoff --------------------------------

test("I-turns-20: needsHandoff agrees with T3's committed-handoff baseline while a handoff run is starting", () => {
  const runs = [
    { ...tplRun, id: "r1", status: "completed", providerInstanceId: ProviderInstanceId.make("codex"), modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "m1" }, startedAt: tplRun.startedAt, contextHandoffId: null },
    { ...tplRun, id: "r2", status: "starting", providerInstanceId: ProviderInstanceId.make("claude"), modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "m2" }, startedAt: null, contextHandoffId: "handoff-1" },
  ];
  for (const threadInstance of ["codex", "claude"]) {
    const snap = withProjection(BASE, (p) => ({
      ...p, runs: runs as unknown as ProjectionRuns,
      thread: { ...p.thread, modelSelection: { instanceId: ProviderInstanceId.make(threadInstance), model: "m" } },
    }));
    assert.equal(needsHandoff(snap, { instanceId: ProviderInstanceId.make("claude"), model: "m2" }), false,
      `already handed off to claude (thread=${threadInstance})`);
    assert.equal(needsHandoff(snap, { instanceId: ProviderInstanceId.make("codex"), model: "m1" }), true,
      `going back to codex is a handoff (thread=${threadInstance})`);
  }
});

// --- I-turns-21: every turn item type maps without throwing ---------------------------------------

test("I-turns-21: describe never throws for any contract turn item type or status, and handled types map to their line", () => {
  const at = (item: OrchestrationV2TurnItem): Line[] => {
    const snap = withProjection(BASE, (p) => ({ ...p, turnItems: [item], visibleTurnItems: visibleOf([item]), messages: [] }));
    return describe(snap, NOW).lines;
  };
  const cases: Array<{ name: string; item: OrchestrationV2TurnItem; expected: Line[] | null }> = [
    { name: "user_message", item: mkItem("i", { type: "user_message", messageId: "m1", text: "U", runId: null }), expected: [{ role: "user", text: "U" }] },
    { name: "assistant_message", item: mkItem("i", { type: "assistant_message", messageId: "m1", text: "A", streaming: false, runId: null }), expected: [{ role: "assistant", text: "A" }] },
    { name: "proposed_plan", item: mkItem("i", { type: "proposed_plan", planId: "p1", markdown: "# PLAN", streaming: false }), expected: [{ role: "assistant", text: "# PLAN", label: "plan" }] },
    { name: "todo_list", item: mkItem("i", { type: "todo_list", steps: [{ id: "1", text: "one", status: "pending" }, { id: "2", text: "two", status: "running" }, { id: "3", text: "three", status: "completed" }] }), expected: [{ role: "tool", label: "todo", text: "[ ] one\n[ ] two\n[x] three" }] },
    { name: "todo_list empty", item: mkItem("i", { type: "todo_list", steps: [] }), expected: [{ role: "tool", label: "todo", text: "" }] },
    { name: "command_execution", item: mkItem("i", { type: "command_execution", input: "ls -la", status: "completed" }), expected: [{ role: "tool", label: "completed", text: "$ ls -la" }] },
    { name: "command_execution empty input", item: mkItem("i", { type: "command_execution", input: "", status: "running" }), expected: [{ role: "tool", label: "running", text: "$ " }] },
    { name: "file_change", item: mkItem("i", { type: "file_change", fileName: "f.ts", additions: 2, deletions: 1, status: "failed" }), expected: [{ role: "tool", label: "failed", text: "edit f.ts +2 -1" }] },
    { name: "file_change no counts", item: mkItem("i", { type: "file_change", fileName: "f.ts", status: "pending" }), expected: [{ role: "tool", label: "pending", text: "edit f.ts" }] },
    { name: "file_search", item: mkItem("i", { type: "file_search", status: "running" }), expected: [{ role: "tool", label: "running", text: "file search" }] },
    { name: "web_search", item: mkItem("i", { type: "web_search", status: "idle" }), expected: [{ role: "tool", label: "idle", text: "web search" }] },
    { name: "dynamic_tool", item: mkItem("i", { type: "dynamic_tool", toolName: "search", input: {}, status: "completed" }), expected: [{ role: "tool", label: "completed", text: "search" }] },
    { name: "dynamic_tool null name", item: mkItem("i", { type: "dynamic_tool", toolName: null, input: {}, status: "idle" }), expected: [{ role: "tool", label: "idle", text: "tool" }] },
    { name: "subagent", item: mkItem("i", { type: "subagent", prompt: "first line\nsecond line", status: "pending" }), expected: [{ role: "tool", label: "pending", text: "subagent: first line" }] },
    { name: "approval_request command", item: mkItem("i", { type: "approval_request", requestId: "r", requestKind: "command", prompt: "Run it?", status: "waiting" }), expected: [{ role: "system", label: "approval", text: "run a command · Run it?" }] },
    { name: "approval_request unknown kind", item: mkItem("i", { type: "approval_request", requestId: "r", requestKind: "future_kind", status: "waiting" }), expected: [{ role: "system", label: "approval", text: "use a tool" }] },
    { name: "user_input_request", item: mkItem("i", { type: "user_input_request", requestId: "r", questions: [{ id: "q", header: "H", question: "Which?", options: [] }] }), expected: [{ role: "system", label: "question", text: "Which?" }] },
    { name: "user_input_request no questions", item: mkItem("i", { type: "user_input_request", requestId: "r", questions: [] }), expected: [] },
    { name: "run_interrupt_request", item: mkItem("i", { type: "run_interrupt_request", message: "STOPPING" }), expected: [{ role: "system", text: "STOPPING" }] },
    { name: "run_interrupt_result", item: mkItem("i", { type: "run_interrupt_result", message: "STOPPED" }), expected: [{ role: "system", text: "STOPPED" }] },
    { name: "system_notice", item: mkItem("i", { type: "system_notice", message: "NOTICE" }), expected: [{ role: "system", text: "NOTICE" }] },
    { name: "error usage_limit", item: mkItem("i", { type: "error", failure: { class: "usage_limit", message: "LIMITED", code: "x", retryable: false } }), expected: [{ role: "system", label: "limit", text: "LIMITED" }] },
    { name: "error other", item: mkItem("i", { type: "error", failure: { class: "provider_error", message: "BROKE", code: "x", retryable: false } }), expected: [{ role: "system", label: "error", text: "BROKE" }] },
    { name: "compaction", item: mkItem("i", { type: "compaction", driver: null, status: "running" }), expected: [{ role: "system", text: "Context compacted" }] },
    { name: "handoff", item: mkItem("i", { type: "handoff", fromProviderInstanceIds: ["codex"], toProviderInstanceId: "claude", toModel: "m2" }), expected: [{ role: "system", label: "handoff", text: "Context handed off Codex → Claude (m2)" }] },
    { name: "notification", item: mkItem("i", { type: "notification", summary: "SUMMARY" }), expected: [{ role: "system", text: "SUMMARY" }] },
    { name: "assistant empty", item: mkItem("i", { type: "assistant_message", messageId: "m1", text: "", streaming: true, runId: null }), expected: [] },
    { name: "reasoning", item: mkItem("i", { type: "reasoning", text: "THINKING", streaming: true }), expected: [] },
    { name: "checkpoint", item: mkItem("i", { type: "checkpoint", checkpointId: "c1", scopeId: "s1", files: [] }), expected: [] },
    { name: "fork", item: mkItem("i", { type: "fork", source: { type: "run", threadId: ThreadId.make("t"), runId: "r" }, targetThreadId: ThreadId.make("t2") }), expected: [] },
    { name: "thread_created", item: mkItem("i", { type: "thread_created", targetThreadId: ThreadId.make("t2"), targetRunId: null, targetProviderInstanceId: ProviderInstanceId.make("codex"), targetModel: "m" }), expected: [] },
    // actionable types: no-throw only here; visibility is I-turns-22.
    { name: "secret_request", item: mkItem("i", { type: "secret_request", label: "API key", reason: "R", secretStatus: "pending" }), expected: null },
    { name: "link_request", item: mkItem("i", { type: "link_request", reason: "R", linkStatus: "pending" }), expected: null },
    { name: "feedback_request", item: mkItem("i", { type: "feedback_request", preview: {}, feedbackStatus: "pending" }), expected: null },
    { name: "handoff_request", item: mkItem("i", { type: "handoff_request", handoffStatus: "pending" }), expected: null },
    { name: "future_item", item: mkItem("i", { type: "future_item", text: "FUTURE" }), expected: null },
  ];
  for (const c of cases) {
    const got = at(c.item); // throws if describe is not total over this type
    if (c.expected !== null) assert.deepEqual(got, c.expected, c.name);
  }
  // every contract status reaches a tool label verbatim.
  for (const status of ["idle", "pending", "running", "waiting", "completed", "failed", "cancelled", "interrupted"]) {
    const lines = at(mkItem("i", { type: "command_execution", input: "x", status }));
    assert.deepEqual(lines, [{ role: "tool", label: status, text: "$ x" }], `status=${status}`);
  }
});

// --- I-turns-22: actionable item types are visible ------------------------------------------

test("I-turns-22: a pending secret/link/feedback/handoff request item is visible in the transcript and as a view-only card", () => {
  const cases: Array<{ name: string; item: OrchestrationV2TurnItem; token: string }> = [
    { name: "secret_request", token: "SECRETTOK", item: mkItem("i", { type: "secret_request", label: "SECRETTOK", reason: "SECRETTOK", secretStatus: "pending", status: "pending" }) },
    { name: "link_request", token: "LINKTOK", item: mkItem("i", { type: "link_request", label: "LINKTOK", reason: "LINKTOK", linkStatus: "pending", status: "pending" }) },
    { name: "feedback_request", token: "FEEDBACKTOK", item: mkItem("i", { type: "feedback_request", preview: { text: "FEEDBACKTOK" }, feedbackStatus: "pending", status: "pending" }) },
    { name: "handoff_request", token: "HANDOFFTOK", item: mkItem("i", { type: "handoff_request", label: "HANDOFFTOK", continuationPrompt: "HANDOFFTOK", handoffStatus: "pending", status: "pending" }) },
  ];
  const failures: string[] = [];
  for (const c of cases) {
    const snap = withProjection(BASE, (p) => ({ ...p, turnItems: [c.item], visibleTurnItems: visibleOf([c.item]), messages: [] }));
    const data = describe(snap, NOW);
    if (!data.lines.some((l) => l.text.includes(c.token))) failures.push(`${c.name} has no transcript line (lines=${JSON.stringify(data.lines)})`);
    const card = data.requests.find((r) => !r.canDecide && `${r.title}\n${r.detail}`.includes(c.token));
    if (!card) failures.push(`${c.name} has no view-only request card (requests=${JSON.stringify(data.requests)})`);
  }
  assert.deepEqual(failures, [], "every actionable pending item type");
});

// --- I-turns-23: past resets presented as upcoming ----------------------------------------

test("I-turns-23: a reset time in the past is never presented as upcoming", () => {
  const errItem = mkItem("i-e", {
    type: "error", status: "failed",
    failure: { class: "usage_limit", message: "LIMITED", code: "x", retryable: false, resetAt: "2020-01-01T00:00:00.000Z" },
  });
  const snap1 = withProjection(BASE, (p) => ({ ...p, turnItems: [errItem], visibleTurnItems: visibleOf([errItem]), messages: [] }));
  const text = describe(snap1, NOW).lines[0]!.text;
  const failures: string[] = [];
  if (text.includes("Resets ")) failures.push(`past reset presented as upcoming: ${JSON.stringify(text)}`);

  const failedRun = { ...tplRun, id: "run-f", status: "failed" };
  const err2 = mkItem("err-1", {
    type: "error", runId: "run-f", status: "failed",
    failure: { class: "usage_limit", message: "LIMITED", code: "x", retryable: false },
  });
  const snap2: Snapshot = {
    ...withoutShell(BASE),
    projection: {
      ...BASE.projection!, runs: [failedRun] as unknown as ProjectionRuns, turnItems: [err2],
      thread: { ...BASE.projection!.thread, limitRecovery: { runId: tplRun.id, resetAt: "2020-01-01T00:00:00.000Z", autoResume: true } },
    },
  };
  const data = describe(snap2, NOW);
  assert.equal(data.limited, false, "the reset is long past");
  if (data.recovery !== undefined) failures.push(`auto-resume announced for a past reset: ${JSON.stringify(data.recovery)}`);
  assert.deepEqual(failures, []);
});

// --- I-turns-24: presence and mode/selection relationships ---------------------------------------

test("I-turns-24: without a projection thread fields are absent and benign; with one, shell thread fields win for mode, plan and selection", () => {
  const { projection: _drop, ...noProj } = BASE;
  const shell = BASE.shell!;
  const d0 = describe(noProj as Snapshot, NOW);
  assert.equal(d0.threadId, undefined);
  assert.equal(d0.selection, undefined);
  assert.equal(d0.mode, undefined);
  assert.equal(d0.activeRunId, undefined);
  assert.equal(d0.recovery, undefined);
  assert.deepEqual([d0.plan, d0.canSteer, d0.limited], [false, false, false]);
  assert.deepEqual([d0.lines, d0.requests], [[], []]);
  assert.ok(d0.threads.length >= 1 && d0.harnesses.length === 3 && d0.projects.length === 1, "shell/config still describe the world");

  const dNoShell = describe(withoutShell(BASE), NOW);
  assert.equal(dNoShell.threadId, String(BASE.projection!.thread.id));
  assert.deepEqual(dNoShell.selection, BASE.projection!.thread.modelSelection);
  assert.equal(dNoShell.plan, BASE.projection!.thread.interactionMode === "plan");

  const claudeSel: ModelSelection = { instanceId: ProviderInstanceId.make("claude"), model: "claude-opus-5-5" };
  for (const interactionMode of ["default", "plan"] as const) {
    for (const runtimeMode of ["approval-required", "auto-accept-edits", "auto", "full-access"] as const) {
      const snap: Snapshot = {
        ...BASE,
        shell: {
          ...shell,
          threads: shell.threads.map((t) => (t.id === BASE.projection!.thread.id
            ? { ...t, interactionMode, runtimeMode, modelSelection: claudeSel } : t)),
        },
      };
      const d = describe(snap, NOW);
      assert.equal(d.mode, `${interactionMode} · ${runtimeMode}`, "shell mode wins over projection");
      assert.equal(d.plan, interactionMode === "plan");
      assert.deepEqual(d.selection, claudeSel, "shell selection wins over projection");
    }
  }
  // shell present but without this thread: projection fields stand.
  const orphan = describe({
    ...BASE, shell: { ...shell, threads: [] },
  } as Snapshot, NOW);
  assert.deepEqual(orphan.selection, BASE.projection!.thread.modelSelection);
});

// --- I-turns-25: open thread listed without shell -------------------------------------------

test("I-turns-25: the open thread is listed even when the shell snapshot is absent", () => {
  const snap: Snapshot = withoutShell(BASE);
  const data = describe(snap, NOW);
  assert.equal(data.threadId, String(BASE.projection!.thread.id));
  assert.ok(data.threads.some((t) => t.id === data.threadId), `open thread missing from list: ${JSON.stringify(data.threads)}`);
});
