import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import React, { createElement, useEffect } from "react";
import { render, renderToString, useInput, useStdin, type Instance, type Key } from "ink";
import type { ModelSelection, OrchestrationV2Command } from "@t3tools/contracts";
import type { Controller, Data, Dialog, Engine, Intent, Snapshot, View } from "../../src/api.ts";
import { createController, type Turns } from "../../src/controller.ts";
import { command, localAction } from "../../src/turns.ts";
import { Composer } from "../../src/ui/components/Composer.tsx";
import { filterDialogItems, PickerDialog } from "../../src/ui/components/PickerDialog.tsx";
import { Terminal } from "../../src/ui/index.tsx";
import {
  classifyKey,
  classifyRawSequence,
  isPlainInput,
  isUnbracketedPaste,
  splitKeyPresses,
  type KeyAction,
  type KeyContext,
} from "../../src/ui/keymap.ts";
import {
  deleteWordBackward,
  findLineBoundary,
  moveCursorVertical,
  sanitizeControlText,
  toGraphemes,
  wrapComposerLines,
} from "../../src/ui/text.ts";
import { getTheme } from "../../src/ui/theme.ts";
import { explore, words } from "./model.ts";
import { fc, options } from "./support.ts";

// ============================================================================
// Shared test harness (aligned with test/props/input.prop.test.ts)
// ============================================================================

const ANSI_STRIP_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const FORBIDDEN_VISIBLE_RE = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

function stripAnsi(text: string): string {
  return text.replace(ANSI_STRIP_RE, "");
}

function makeView(overrides?: Partial<View>): View {
  return {
    draftKey: "t1",
    project: "relay-app",
    thread: "fix parser",
    status: "ready",
    mode: "default",
    harnesses: [
      { id: "codex", label: "Codex" },
      { id: "claude", label: "Claude" },
      { id: "copilot", label: "Copilot" },
    ],
    selected: "codex",
    model: "gpt-5.4",
    lines: [
      { role: "user", text: "Fix the parser edge cases in src/ui/text.ts" },
      { role: "tool", label: "edit", text: "src/ui/text.ts +12 -3" },
      { role: "assistant", label: "Codex", text: "Updated grapheme segmentation cleanly." },
    ],
    draft: "",
    busy: false,
    ...overrides,
  };
}

class FakeController implements Controller {
  #view: View;
  #listeners = new Set<() => void>();
  #quitListeners = new Set<() => void>();
  intents: Intent[] = [];
  submitted: string[] = [];
  onAct?: ((intent: Intent, current: View) => { [K in keyof View]?: View[K] | undefined } | undefined) | undefined;

  constructor(initial?: Partial<View>) {
    this.#view = makeView(initial);
  }

  getView = (): View => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  act = (intent: Intent): void => {
    this.intents.push(intent);
    const custom = this.onAct?.(intent, this.#view);
    if (custom) {
      this.setView(custom);
      return;
    }
    if (intent.type === "draft") {
      this.setView({ draft: intent.text });
    } else if (intent.type === "submit") {
      if (this.#view.draft.trim().length > 0) {
        this.submitted.push(this.#view.draft);
        this.setView({ draft: "" });
      }
    } else if (intent.type === "cycle" && this.#view.harnesses.length > 0) {
      if (this.#view.busy) {
        this.setView({ notice: "Harness locked while a turn runs" });
        return;
      }
      const idx = Math.max(0, this.#view.harnesses.findIndex((h) => h.id === this.#view.selected));
      const next =
        this.#view.harnesses[(idx + intent.step + this.#view.harnesses.length) % this.#view.harnesses.length]!;
      this.setView({ selected: next.id });
    } else if (intent.type === "back" && this.#view.dialog) {
      this.setView({ dialog: undefined });
    } else if (intent.type === "choose" && this.#view.dialog) {
      this.setView({ dialog: undefined });
    } else if (intent.type === "quit") {
      for (const l of [...this.#quitListeners]) l();
    }
  };

  onQuit = (listener: () => void): (() => void) => {
    this.#quitListeners.add(listener);
    return () => this.#quitListeners.delete(listener);
  };

  dispose = (): void => {
    this.#listeners.clear();
    this.#quitListeners.clear();
  };

  setView(patch: { [K in keyof View]?: View[K] | undefined }): void {
    const next = { ...this.#view, ...patch };
    if (patch.dialog === undefined && "dialog" in patch) delete next.dialog;
    if (patch.selected === undefined && "selected" in patch) delete next.selected;
    if (patch.model === undefined && "model" in patch) delete next.model;
    if (patch.notice === undefined && "notice" in patch) delete next.notice;
    if (patch.draftKey === undefined && "draftKey" in patch) delete next.draftKey;
    if (patch.pending === undefined && "pending" in patch) delete next.pending;
    this.#view = next as View;
    for (const l of [...this.#listeners]) l();
  }
}

class FakeStdin extends PassThrough {
  isTTY = true;
  rawMode = false;
  setRawMode(flag: boolean) {
    this.rawMode = flag;
    return this;
  }
}

class FakeStdout extends EventEmitter {
  columns: number;
  rows: number;
  isTTY = true;
  chunks: string[] = [];

  constructor(columns = 80, rows = 24) {
    super();
    this.columns = columns;
    this.rows = rows;
  }

  write(chunk: string | Uint8Array, cb?: () => void): boolean {
    this.chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    if (typeof cb === "function") cb();
    return true;
  }

  resize(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
    this.emit("resize");
  }

  raw(): string {
    return this.chunks.join("");
  }

  latest(): string {
    return stripAnsi(this.chunks.join(""));
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor(pred: () => boolean, timeoutMs = 500): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) return;
    await wait(5);
  }
}

function mountTerminal(
  controller: Controller,
  opts: { columns?: number; rows?: number; interactive?: boolean; alternateScreen?: boolean } = {},
): { stdin: FakeStdin; stdout: FakeStdout; instance: Instance } {
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(opts.columns ?? 80, opts.rows ?? 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: opts.interactive ?? true,
    ...(opts.alternateScreen !== undefined ? { alternateScreen: opts.alternateScreen } : {}),
  });
  return { stdin, stdout, instance };
}

async function sendChunk(
  stdin: FakeStdin,
  instance: Instance,
  bytes: string,
  hasStandaloneEsc = false,
  flushRender = true,
): Promise<void> {
  stdin.write(bytes);
  if (hasStandaloneEsc || bytes.endsWith("\x1b")) {
    await wait(28);
  } else {
    await new Promise<void>((r) => setImmediate(r));
  }
  if (flushRender) {
    await instance.waitUntilRenderFlush();
  }
}

function makeBaseKey(overrides?: Partial<Key>): Key {
  return {
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageDown: false,
    pageUp: false,
    home: false,
    end: false,
    return: false,
    escape: false,
    ctrl: false,
    shift: false,
    tab: false,
    backspace: false,
    delete: false,
    meta: false,
    super: false,
    hyper: false,
    capsLock: false,
    numLock: false,
    ...overrides,
  };
}

function buildRealController(dataOverrides?: Partial<Data>) {
  const codex = { instanceId: "codex", model: "gpt-5.4" } as unknown as ModelSelection;
  const claude = { instanceId: "claude", model: "opus" } as unknown as ModelSelection;
  let data: Data = {
    projects: [{ id: "p1", title: "relay", path: "c:/work/relay" }],
    threads: [{ id: "t1", projectId: "p1", title: "fix", status: "idle" }],
    harnesses: [
      { id: "codex", label: "Codex", models: [codex] },
      { id: "claude", label: "Claude", models: [claude] },
    ],
    selection: codex,
    lines: [],
    requests: [],
    plan: false,
    canSteer: false,
    limited: false,
    ...dataOverrides,
  };
  let listener: (s: Snapshot) => void = () => {};
  const commands: OrchestrationV2Command[] = [];
  const snap = () => ({ connection: "ready", shell: {}, data } as unknown as Snapshot);
  const engine: Engine = {
    subscribe(l) {
      listener = l;
      l(snap());
      return () => { listener = () => {}; };
    },
    select() {},
    async dispatch(c) { commands.push(c); },
    async close() {},
  };
  const turns: Turns = {
    describe: (s) => (s as unknown as { data: Data }).data,
    command: (m) => command(m),
    localAction,
    needsHandoff: () => false,
    defaultSelection: () => codex,
  };
  const ctrl = createController(engine, "c:/work/relay", turns);
  return {
    ctrl,
    commands,
    push(patch: { [K in keyof Data]?: Data[K] | undefined }) {
      const next: Record<string, unknown> = { ...data };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete next[k];
        else next[k] = v;
      }
      data = next as unknown as Data;
      listener(snap());
    },
  };
}

// All 7,168 Key objects Ink's useInput can construct:
// at most 1 of the 13 primary action flags x 128 modifier bits x 4 eventTypes.
function allInkKeys(): Key[] {
  const primaryFlags = [
    "upArrow", "downArrow", "leftArrow", "rightArrow", "pageDown", "pageUp",
    "home", "end", "return", "escape", "tab", "backspace", "delete",
  ] as const;
  const eventTypes: readonly (Key["eventType"])[] = [undefined, "press", "repeat", "release"];
  const keys: Key[] = [];
  for (let p = -1; p < primaryFlags.length; p++) {
    for (let mods = 0; mods < 128; mods++) {
      for (const et of eventTypes) {
        const key = makeBaseKey({
          ctrl: Boolean(mods & 1),
          shift: Boolean(mods & 2),
          meta: Boolean(mods & 4),
          super: Boolean(mods & 8),
          hyper: Boolean(mods & 16),
          capsLock: Boolean(mods & 32),
          numLock: Boolean(mods & 64),
          ...(et === undefined ? {} : { eventType: et }),
        });
        if (p >= 0) key[primaryFlags[p]!] = true;
        keys.push(key);
      }
    }
  }
  return keys;
}

const VALID_ACTION_KINDS = new Set<KeyAction["kind"]>([
  "noop",
  "dialog_move", "dialog_scroll", "dialog_scroll_page", "dialog_edge",
  "dialog_choose", "dialog_answer", "dialog_filter_append", "dialog_filter_backspace", "dialog_back",
  "composer_insert", "composer_newline", "composer_backspace", "composer_delete",
  "composer_delete_word", "composer_kill_to_start", "composer_kill_to_end",
  "composer_move_x", "composer_move_y", "composer_line_edge", "composer_submit",
  "scroll_lines", "scroll_page", "scroll_edge",
  "cycle_harness", "open_threads", "open_actions", "new_thread", "open_requests",
  "open_help", "escape_or_stop", "ctrl_c", "quit",
]);

// ============================================================================
// I-input-1 (PROVED): classifyKey totality, determinism, focus partition,
// release/ctrl+q gating, and sanitization over the complete Ink Key space
// ============================================================================

test("I-input-1: classifyKey is total, deterministic, focus-isolated, and sanitizing across all 7,168 Ink Keys", () => {
  const keys = allInkKeys();
  assert.equal(keys.length, 14 * 128 * 4);

  const inputs = [
    "", "a", "A", "q", "Q", "c", "C", "y", "Y", "n", "N",
    "j", "k", "r", "b", "p", "w", "u", "e", "?", "\n", "\r",
    "\x1b[31mhi\x07", "👍🏽",
  ] as const;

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

  const nonLockKeys = keys.filter((k) => !k.capsLock && !k.numLock);
  assert.equal(nonLockKeys.length, 14 * 32 * 4);

  let checked = 0;
  for (const ctx of contexts) {
    for (const key of nonLockKeys) {
      for (const input of inputs) {
        const action = classifyKey(input, key, ctx);
        checked++;
        assert.ok(VALID_ACTION_KINDS.has(action.kind), `invalid kind: ${JSON.stringify(action)}`);
        const again = classifyKey(input, key, ctx);
        assert.equal(again.kind, action.kind, "non-deterministic classifyKey");

        if (key.eventType === "release") {
          assert.equal(action.kind, "noop");
          continue;
        }
        if (key.ctrl && input.toLowerCase() === "q") {
          assert.equal(action.kind, "quit");
          continue;
        }

        if (ctx.hasDialog) {
          assert.ok(
            action.kind === "noop" || action.kind.startsWith("dialog_"),
            `dialog focus leaked ${action.kind}`,
          );
          if (action.kind === "dialog_answer") {
            const isHelp = ctx.dialogKind === "help" || (ctx.dialogItemCount === 0 && ctx.hasDetail);
            assert.equal(isHelp, false);
            assert.equal(ctx.dialogKind, "decision");
            assert.equal(key.ctrl || key.meta, false);
            assert.ok(input.toLowerCase() === "y" || input.toLowerCase() === "n");
          }
        } else {
          assert.equal(action.kind.startsWith("dialog_"), false, `composer emitted ${action.kind}`);
          if (action.kind === "open_help") {
            assert.equal(input, "?");
            assert.equal(key.ctrl || key.meta, false);
            assert.equal(Boolean(ctx.hasDraft), false);
          }
        }

        if (action.kind === "composer_insert" || action.kind === "dialog_filter_append") {
          assert.ok(action.text.length > 0);
          assert.equal(FORBIDDEN_VISIBLE_RE.test(action.text), false);
        }
      }
    }
  }
  assert.equal(checked, nonLockKeys.length * contexts.length * inputs.length);

  // Verify ALL 7,168 Ink keys (including all capsLock/numLock combinations) leave actions invariant
  // across every distinct branch context.
  const branchContexts: KeyContext[] = [
    contexts[0]!, // composer empty
    contexts[1]!, // composer non-empty
    { hasDialog: true, dialogKind: "picker", dialogItemCount: 4, hasFilter: false, hasDetail: false },
    { hasDialog: true, dialogKind: "picker", dialogItemCount: 1, hasFilter: false, hasDetail: true },
    { hasDialog: true, dialogKind: "decision", dialogItemCount: 3, hasFilter: false, hasDetail: true },
    { hasDialog: true, dialogKind: "confirm", dialogItemCount: 2, hasFilter: false, hasDetail: true },
    { hasDialog: true, dialogKind: "help", dialogItemCount: 0, hasFilter: false, hasDetail: true },
  ];
  for (const key of keys) {
    const baseKey = { ...key, capsLock: false, numLock: false };
    for (const ctx of branchContexts) {
      for (const input of ["", "a", "q", "y", "n", "?", "k", "\n", "\x1b[31mhi"]) {
        assert.deepEqual(classifyKey(input, key, ctx), classifyKey(input, baseKey, ctx));
      }
    }
  }
});

// ============================================================================
// I-input-2 (FIXED): Kitty super/hyper/unbound-meta modifiers never leak
// ============================================================================

test(
  "I-input-2: super/hyper Kitty modifiers never insert text, filter, scroll, or answer approvals",
  async () => {
    const composerCtx: KeyContext = {
      hasDialog: false,
      dialogItemCount: 0,
      hasFilter: false,
      hasDetail: false,
      hasDraft: false,
    };
    assert.equal(classifyKey("c", makeBaseKey({ super: true }), composerCtx).kind, "noop");
    assert.equal(classifyKey("?", makeBaseKey({ hyper: true }), composerCtx).kind, "noop");
    assert.equal(classifyKey("", makeBaseKey({ super: true, return: true }), composerCtx).kind, "noop");
    assert.equal(classifyKey("", makeBaseKey({ meta: true, tab: true }), composerCtx).kind, "noop");
    assert.equal(classifyKey("", makeBaseKey({ meta: true, return: true }), composerCtx).kind, "composer_newline");

    // Alt edits the draft by word; every other Alt key is ignored.
    assert.deepEqual(classifyKey("", makeBaseKey({ meta: true, backspace: true }), composerCtx), { kind: "composer_delete_word" });
    assert.deepEqual(classifyKey("b", makeBaseKey({ meta: true }), composerCtx), { kind: "composer_move_x", delta: -1, byWord: true });
    assert.deepEqual(classifyKey("f", makeBaseKey({ meta: true }), composerCtx), { kind: "composer_move_x", delta: 1, byWord: true });
    for (const letter of "acdeghijklmnopqrstuvwxyz?/:") {
      assert.equal(classifyKey(letter, makeBaseKey({ meta: true }), composerCtx).kind, "noop", `Alt+${letter}`);
    }

    const decisionCtx: KeyContext = {
      hasDialog: true,
      dialogKind: "decision",
      dialogItemCount: 3,
      hasFilter: false,
      hasDetail: true,
    };
    for (const edit of [{ backspace: true }, { leftArrow: true }, { rightArrow: true }]) {
      assert.equal(classifyKey("", makeBaseKey({ meta: true, ...edit }), decisionCtx).kind, "noop");
    }
    assert.equal(classifyKey("y", makeBaseKey({ super: true }), decisionCtx).kind, "noop");
    assert.equal(classifyKey("", makeBaseKey({ meta: true, return: true }), decisionCtx).kind, "noop");

    const ctrl = new FakeController({
      dialog: {
        kind: "decision",
        title: "Allow tool?",
        detail: "rm -rf /tmp/x",
        items: [
          { id: "dismiss", label: "Dismiss" },
          { id: "decline", label: "Decline" },
          { id: "allow", label: "Allow" },
        ],
      },
    });
    const { stdin, instance } = mountTerminal(ctrl);
    try {
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b[121;9u"); // Kitty Cmd+y (super = bit 8 -> param 9)
      assert.deepEqual(ctrl.intents, []);
      ctrl.setView({ dialog: undefined });
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b[99;9u"); // Kitty Cmd+c
      assert.equal(ctrl.getView().draft, "");
    } finally {
      instance.unmount();
    }
  },
);

// ============================================================================
// I-input-3 (FIXED): Footer/Welcome/Placeholder hide Tab hint while locked
// ============================================================================

test(
  "I-input-3: footer, welcome, and placeholder only advertise Tab harness when switching is allowed",
  async () => {
    const real = buildRealController({ threadId: "t1", activeRunId: "run-1" });
    real.ctrl.act({ type: "threads" });
    real.ctrl.act({ type: "choose", id: "t1" });
    assert.equal(real.ctrl.getView().busy, true);

    const { stdin, stdout, instance } = mountTerminal(real.ctrl, { columns: 80, rows: 24 });
    try {
      await instance.waitUntilRenderFlush();
      const frame = stdout.latest();
      const advertisesTab = /Tab(?:\/S-Tab)? harness|⇥ agent|Tab agent/.test(frame);
      assert.equal(advertisesTab, false, `busy frame advertised Tab: ${JSON.stringify(frame)}`);
      const beforeSelected = real.ctrl.getView().selected;
      await sendChunk(stdin, instance, "\t");
      const switched = real.ctrl.getView().selected !== beforeSelected;
      assert.equal(switched, advertisesTab, `frame advertised Tab (${advertisesTab}) but switched=${switched}`);

      // Single-harness idle state must also omit Tab hint.
      real.push({
        activeRunId: undefined,
        harnesses: [{ id: "codex", label: "Codex", models: [{ instanceId: "codex", model: "gpt-5.4" } as unknown as ModelSelection] }],
      });
      stdout.chunks.length = 0;
      await instance.waitUntilRenderFlush();
      assert.equal(/Tab(?:\/S-Tab)? harness|⇥ agent|Tab agent/.test(stdout.latest()), false);
    } finally {
      instance.unmount();
      real.ctrl.dispose();
    }
  },
);

// ============================================================================
// I-input-4 (FIXED): Footer/Welcome omit '? help' while draft is non-empty
// ============================================================================

test(
  "I-input-4: footer and welcome only advertise '? help' when pressing '?' opens help",
  async () => {
    const ctrl = new FakeController({ draft: "hello", lines: [] });
    const { stdin, stdout, instance } = mountTerminal(ctrl, { columns: 80, rows: 24 });
    try {
      await instance.waitUntilRenderFlush();
      const frame = stdout.latest();
      const advertisesQuestionHelp = frame.includes("? help");
      assert.equal(advertisesQuestionHelp, false, `non-empty draft advertised '? help': ${JSON.stringify(frame)}`);
      await sendChunk(stdin, instance, "?");
      const openedHelp = ctrl.intents.some((i) => i.type === "help");
      assert.equal(openedHelp, advertisesQuestionHelp, `frame showed '? help' (${advertisesQuestionHelp}) but draft became ${JSON.stringify(ctrl.getView().draft)}`);

      // Empty draft shows '? help' and opens help.
      ctrl.setView({ draft: "" });
      stdout.chunks.length = 0;
      await instance.waitUntilRenderFlush();
      assert.equal(stdout.latest().includes("? help"), true);
      await sendChunk(stdin, instance, "?");
      assert.equal(ctrl.intents.some((i) => i.type === "help"), true);
    } finally {
      instance.unmount();
    }
  },
);

// ============================================================================
// I-input-5 (FIXED): Picker footer says 'Esc clear filter' when filtered, else 'Esc back'
// ============================================================================

test(
  "I-input-5: picker footer only says 'Esc back' when one Esc press closes the picker",
  async () => {
    const ctrl = new FakeController({
      dialog: {
        kind: "picker",
        title: "Threads",
        items: [
          { id: "t1", label: "Alpha" },
          { id: "t2", label: "Beta" },
        ],
      },
    });
    const { stdin, stdout, instance } = mountTerminal(ctrl, { columns: 80, rows: 24 });
    try {
      await instance.waitUntilRenderFlush();
      assert.ok(stdout.latest().includes("Esc back"));
      stdout.chunks.length = 0;
      await sendChunk(stdin, instance, "a");
      const frame = stdout.latest();
      assert.ok(frame.includes("filter: a"));
      assert.ok(frame.includes("Esc clear filter"), `expected 'Esc clear filter' in: ${JSON.stringify(frame)}`);
      const saysEscBack = frame.includes("Esc back");
      stdout.chunks.length = 0;
      await sendChunk(stdin, instance, "\x1b", true);
      const wentBack = ctrl.getView().dialog === undefined;
      assert.equal(wentBack, saysEscBack, "footer showed 'Esc back' while first Esc only cleared filter");
      assert.ok(stdout.latest().includes("Esc back"));
      await sendChunk(stdin, instance, "\x1b", true);
      assert.equal(ctrl.getView().dialog, undefined);
    } finally {
      instance.unmount();
    }
  },
);

// ============================================================================
// I-input-6 (BOUNDED): Every other advertised shortcut in Footer/PickerDialog
// works across all layout breakpoints when preconditions hold
// ============================================================================

test("I-input-6: all non-contradicted advertised shortcuts work across all footer breakpoints", async () => {
  const sizes: readonly [number, number][] = [
    [20, 8], [36, 12], [46, 12], [58, 20], [80, 24], [100, 30],
  ];
  const lines = Array.from({ length: 24 }, (_, i) => ({
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    text: `Transcript message line ${i}`,
  }));

  for (const [cols, rows] of sizes) {
    // 1. Idle composer with empty draft + pending requests + scrollable transcript
    const ctrl = new FakeController({ lines, pending: 2, draft: "" });
    const { stdin, stdout, instance } = mountTerminal(ctrl, { columns: cols, rows });
    try {
      await instance.waitUntilRenderFlush();
      const frame = stdout.latest();
      if (rows >= 7) {
        if (frame.includes("Tab")) {
          const prev = ctrl.getView().selected;
          await sendChunk(stdin, instance, "\t");
          assert.notEqual(ctrl.getView().selected, prev);
        }
        if (frame.includes("S-Tab")) {
          const prev = ctrl.getView().selected;
          await sendChunk(stdin, instance, "\x1b[Z");
          assert.notEqual(ctrl.getView().selected, prev);
        }
        if (frame.includes("^P")) {
          const n = ctrl.intents.length;
          await sendChunk(stdin, instance, "\x10");
          assert.deepEqual(ctrl.intents[n], { type: "actions" });
        }
        if (frame.includes("^B")) {
          const n = ctrl.intents.length;
          await sendChunk(stdin, instance, "\x02");
          assert.deepEqual(ctrl.intents[n], { type: "threads" });
        }
        if (frame.includes("^N")) {
          const n = ctrl.intents.length;
          await sendChunk(stdin, instance, "\x0e");
          assert.deepEqual(ctrl.intents[n], { type: "new" });
        }
        if (frame.includes("^R")) {
          const n = ctrl.intents.length;
          await sendChunk(stdin, instance, "\x12");
          assert.deepEqual(ctrl.intents[n], { type: "requests" });
        }
        if (frame.includes("? help")) {
          const n = ctrl.intents.length;
          await sendChunk(stdin, instance, "?");
          assert.deepEqual(ctrl.intents[n], { type: "help" });
        }
        if (frame.includes("^J")) {
          await sendChunk(stdin, instance, "\n");
          assert.equal(ctrl.getView().draft, "\n");
        }
        if (frame.includes("^Q")) {
          let quitCount = 0;
          const off = ctrl.onQuit(() => { quitCount++; });
          await sendChunk(stdin, instance, "\x11");
          off();
          assert.equal(quitCount, 1);
        }
      }

      // 2. PgUp/PgDn scroll when pending === 0 at >= 58 cols
      ctrl.setView({ pending: 0, draft: "" });
      await instance.waitUntilRenderFlush();
      if (cols >= 58 && rows >= 9) {
        await sendChunk(stdin, instance, "\x1b[5~"); // PgUp
        assert.match(stdout.latest(), /↑ \d+L/);
        await sendChunk(stdin, instance, "\x1b[6~"); // PgDn
      }

      // 3. Decision dialog [✓ y] / [✕ n] cues & Esc back
      ctrl.setView({
        dialog: {
          kind: "decision",
          title: "Approve?",
          detail: "Run command",
          items: [
            { id: "dismiss", label: "Dismiss" },
            { id: "decline", label: "Decline" },
            { id: "allow", label: "Allow" },
          ],
        },
      });
      await instance.waitUntilRenderFlush();
      const decFrame = stdout.latest();
      if (cols >= 42) {
        assert.match(decFrame, /\[✓ y\]/);
        assert.match(decFrame, /\[✕ n\]/);
      }
      await sendChunk(stdin, instance, "y");
      assert.deepEqual(ctrl.intents.at(-1), { type: "choose", id: "allow" });
      assert.equal(ctrl.getView().dialog, undefined);

      // Reopen decision and test Esc back
      ctrl.setView({
        dialog: {
          kind: "decision",
          title: "Approve?",
          detail: "Run command",
          items: [
            { id: "dismiss", label: "Dismiss" },
            { id: "decline", label: "Decline" },
            { id: "allow", label: "Allow" },
          ],
        },
      });
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b", true);
      assert.deepEqual(ctrl.intents.at(-1), { type: "back" });
      assert.equal(ctrl.getView().dialog, undefined);

      // 4. Help overlay ↑↓/PgUp/PgDn/Home/End/Esc close
      const longHelp = Array.from({ length: 40 }, (_, i) => `Help row ${i + 1}`).join("\n");
      ctrl.setView({ dialog: { kind: "help", title: "Help", detail: longHelp, items: [] } });
      await instance.waitUntilRenderFlush();
      stdout.chunks.length = 0;
      await sendChunk(stdin, instance, "\x1b[F"); // End
      assert.match(stdout.latest(), /Help row 40/);
      stdout.chunks.length = 0;
      await sendChunk(stdin, instance, "\x1b[H"); // Home
      assert.match(stdout.latest(), /Help row 1/);
      await sendChunk(stdin, instance, "\x1b", true);
      assert.equal(ctrl.getView().dialog, undefined);
    } finally {
      instance.unmount();
    }
  }
});

// ============================================================================
// I-input-7 (FIXED): Replaced decision dialog drops trailing keys in chunk
// ============================================================================

test(
  "I-input-7: a decision dialog replaced between two keys in one stdin chunk never receives the second key",
  async () => {
    const d1: Dialog = {
      kind: "decision",
      title: "Allow safe ls?",
      detail: "ls",
      items: [
        { id: "dismiss", label: "Dismiss" },
        { id: "decline", label: "Decline" },
        { id: "allow", label: "Allow" },
      ],
    };
    const d2: Dialog = {
      kind: "decision",
      title: "Allow destructive rm?",
      detail: "rm -rf /",
      items: [
        { id: "dismiss", label: "Dismiss" },
        { id: "decline", label: "Decline" },
        { id: "allow", label: "Allow" },
      ],
    };

    for (const chunk of ["n\x7fy", "\x03y", "\r\x1b[C\x1b[C\r", "n\x7f\x1b[200~y\x1b[201~y"]) {
      const ctrl = new FakeController({ dialog: d1 });
      ctrl.onAct = (intent, cur) => {
        if ((intent.type === "choose" || intent.type === "back") && cur.dialog?.title === d1.title) {
          return { dialog: d2 };
        }
        if (intent.type === "choose" || intent.type === "back") {
          return { dialog: undefined };
        }
        return undefined;
      };
      const { stdin, instance } = mountTerminal(ctrl);
      try {
        await instance.waitUntilRenderFlush();
        await sendChunk(stdin, instance, chunk);
        assert.equal(
          ctrl.intents.length,
          1,
          `chunk ${JSON.stringify(chunk)} leaked into replacement dialog: ${JSON.stringify(ctrl.intents)}`,
        );
        assert.equal(ctrl.getView().dialog?.title, d2.title);
      } finally {
        instance.unmount();
      }
    }

    // Also verify an unrendered dialog replacement drops a key read before React renders the new dialog.
    const ctrlUnshown = new FakeController({ dialog: d1 });
    const appUnshown = mountTerminal(ctrlUnshown);
    try {
      await appUnshown.instance.waitUntilRenderFlush();
      appUnshown.stdin.prependOnceListener("readable", () => {
        ctrlUnshown.setView({ dialog: d2 });
      });
      appUnshown.stdin.write("y");
      await new Promise<void>((r) => setImmediate(r));
      await appUnshown.instance.waitUntilRenderFlush();
      assert.deepEqual(ctrlUnshown.intents, []);
    } finally {
      appUnshown.instance.unmount();
    }
  },
);

// ============================================================================
// I-input-8 (FIXED): Opening a dialog drops trailing keys in chunk
// ============================================================================

test(
  "I-input-8: opening a dialog in a merged chunk never leaks trailing keys into the composer draft",
  async () => {
    // Case A: F2 followed by 'y' or paste in one chunk.
    for (const chunk of ["\x1bOQy", "\x1bOPhello", "\x1bOQ\x1b[200~abc\x1b[201~"]) {
      const ctrlA = new FakeController({ draft: "" });
      ctrlA.onAct = (intent) => {
        if (intent.type === "threads" || intent.type === "help") {
          return {
            dialog: { kind: "picker", title: "Threads", items: [{ id: "t1", label: "Thread 1" }] },
          };
        }
        if (intent.type === "draft") return { draft: intent.text };
        return undefined;
      };
      const appA = mountTerminal(ctrlA);
      try {
        await appA.instance.waitUntilRenderFlush();
        await sendChunk(appA.stdin, appA.instance, chunk);
        assert.equal(ctrlA.getView().draft, "", `chunk ${JSON.stringify(chunk)} leaked into draft`);
      } finally {
        appA.instance.unmount();
      }
    }

    // Case B: 'x' + Enter (opens confirm dialog) + editing/movement keys in one chunk.
    for (const chunk of ["x\r\x7f\r", "x\r\x1b[Dz", "x\r\x7fz\r"]) {
      const ctrlB = new FakeController({ draft: "" });
      ctrlB.onAct = (intent) => {
        if (intent.type === "draft") return { draft: intent.text };
        if (intent.type === "submit") {
          return {
            dialog: {
              kind: "confirm",
              title: "Switch harness?",
              items: [{ id: "cancel", label: "Cancel" }, { id: "send", label: "Send" }],
            },
          };
        }
        return undefined;
      };
      const appB = mountTerminal(ctrlB);
      try {
        await appB.instance.waitUntilRenderFlush();
        await sendChunk(appB.stdin, appB.instance, chunk);
        assert.equal(ctrlB.getView().draft, "x", `chunk ${JSON.stringify(chunk)} mutated draft`);
        assert.equal(ctrlB.intents.some((i) => i.type === "choose"), false);
      } finally {
        appB.instance.unmount();
      }
    }
  },
);

// ============================================================================
// I-input-9 (PROVED): Single-event ownership (F1/F2, useInput, isPlainInput)
// ============================================================================

test("I-input-9: single-event ownership — F1/F2 never double-fire in useInput and isPlainInput is exact across all 7,168 Ink Keys", async () => {
  // 1. Exhaustive check of isPlainInput across all 7,168 Ink Keys.
  for (const key of allInkKeys()) {
    const expected = !(
      key.eventType === "release" || key.ctrl || key.meta || key.super || key.hyper ||
      key.return || key.escape || key.tab || key.backspace || key.delete ||
      key.upArrow || key.downArrow || key.leftArrow || key.rightArrow ||
      key.pageUp || key.pageDown || key.home || key.end
    );
    assert.equal(isPlainInput(key), expected);
  }

  // 2. Every F1/F2 sequence form (legacy, Cygwin, xterm, Kitty modifiers + press/repeat/release).
  const f1PressSeqs = [
    "\x1bOP", "\x1b[P", "\x1b[11~", "\x1b[[A",
    "\x1b[1;1P", "\x1b[1;5P", "\x1b[1;1:1P", "\x1b[1;1:2P",
    "\x1b[11;1~", "\x1b[11;5~", "\x1b[11;1:1~", "\x1b[11;1:2~",
  ];
  const f2PressSeqs = [
    "\x1bOQ", "\x1b[Q", "\x1b[12~", "\x1b[[B",
    "\x1b[1;1Q", "\x1b[1;5Q", "\x1b[1;1:1Q", "\x1b[1;1:2Q",
    "\x1b[12;1~", "\x1b[12;5~", "\x1b[12;1:1~", "\x1b[12;1:2~",
  ];
  const fnReleaseSeqs = [
    "\x1b[1;1:3P", "\x1b[11;1:3~", "\x1b[1;1:3Q", "\x1b[12;1:3~",
  ];

  for (const s of f1PressSeqs) assert.equal(classifyRawSequence(s), "f1", s);
  for (const s of f2PressSeqs) assert.equal(classifyRawSequence(s), "f2", s);
  for (const s of fnReleaseSeqs) assert.equal(classifyRawSequence(s), null, s);

  // Capture Ink's real parsed (input, key) for every F1/F2 sequence and verify classifyKey -> noop.
  const captured: { input: string; key: Key }[] = [];
  function Probe() {
    useInput((input, key) => { captured.push({ input, key }); });
    return null;
  }
  const probeStdin = new FakeStdin();
  const probeStdout = new FakeStdout();
  const probeInst = render(createElement(Probe), {
    stdin: probeStdin as unknown as NodeJS.ReadStream,
    stdout: probeStdout as unknown as NodeJS.WriteStream,
    stderr: probeStdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
  });
  try {
    await probeInst.waitUntilRenderFlush();
    const allFnSeqs = [...f1PressSeqs, ...f2PressSeqs, ...fnReleaseSeqs];
    for (const seq of allFnSeqs) {
      await sendChunk(probeStdin, probeInst, seq);
    }
    assert.equal(captured.length, allFnSeqs.length);
    const ctxs: KeyContext[] = [
      { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: false },
      { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: true },
      { hasDialog: true, dialogKind: "picker", dialogItemCount: 4, hasFilter: false, hasDetail: false },
      { hasDialog: true, dialogKind: "decision", dialogItemCount: 3, hasFilter: false, hasDetail: true },
    ];
    for (const { input, key } of captured) {
      for (const ctx of ctxs) {
        assert.equal(classifyKey(input, key, ctx).kind, "noop");
      }
    }
  } finally {
    probeInst.unmount();
  }

  // 3. End-to-end Terminal: each F1/F2 emits exactly 1 intent when no dialog, 0 when dialog open.
  const ctrl = new FakeController();
  const { stdin, instance } = mountTerminal(ctrl);
  try {
    await instance.waitUntilRenderFlush();
    for (const seq of f1PressSeqs) {
      const n = ctrl.intents.length;
      await sendChunk(stdin, instance, seq);
      assert.deepEqual(ctrl.intents.slice(n), [{ type: "help" }], seq);
    }
    for (const seq of f2PressSeqs) {
      const n = ctrl.intents.length;
      await sendChunk(stdin, instance, seq);
      assert.deepEqual(ctrl.intents.slice(n), [{ type: "threads" }], seq);
    }
    for (const seq of fnReleaseSeqs) {
      const n = ctrl.intents.length;
      await sendChunk(stdin, instance, seq);
      assert.deepEqual(ctrl.intents.slice(n), [], seq);
    }
    ctrl.setView({ dialog: { kind: "picker", title: "Open", items: [{ id: "1", label: "One" }] } });
    await instance.waitUntilRenderFlush();
    for (const seq of [...f1PressSeqs, ...f2PressSeqs]) {
      const n = ctrl.intents.length;
      await sendChunk(stdin, instance, seq);
      assert.deepEqual(ctrl.intents.slice(n), [], `leaked while dialog open: ${seq}`);
    }
  } finally {
    instance.unmount();
  }
});

// ============================================================================
// Shared pure real-code editor reducer for explore() (I-input-10, 12, 13)
// ============================================================================

interface EditorState {
  graphemes: string[];
  cursor: number;
}

type EditorStep =
  | { label: string; input: string; key: Key };

const EDITOR_STEPS: readonly EditorStep[] = [
  { label: "a", input: "a", key: makeBaseKey() },
  { label: "👍🏽", input: "👍🏽", key: makeBaseKey() },
  { label: "e\u0301", input: "e\u0301", key: makeBaseKey() },
  { label: " ", input: " ", key: makeBaseKey() },
  { label: "ctrlJ", input: "\n", key: makeBaseKey() },
  { label: "bs", input: "", key: makeBaseKey({ backspace: true }) },
  { label: "del", input: "", key: makeBaseKey({ delete: true }) },
  { label: "left", input: "", key: makeBaseKey({ leftArrow: true }) },
  { label: "right", input: "", key: makeBaseKey({ rightArrow: true }) },
  { label: "wleft", input: "", key: makeBaseKey({ leftArrow: true, ctrl: true }) },
  { label: "wright", input: "", key: makeBaseKey({ rightArrow: true, ctrl: true }) },
  { label: "up", input: "", key: makeBaseKey({ upArrow: true }) },
  { label: "down", input: "", key: makeBaseKey({ downArrow: true }) },
  { label: "home", input: "", key: makeBaseKey({ home: true }) },
  { label: "end", input: "", key: makeBaseKey({ end: true }) },
  { label: "ctrlW", input: "w", key: makeBaseKey({ ctrl: true }) },
  { label: "ctrlU", input: "u", key: makeBaseKey({ ctrl: true }) },
  { label: "ctrlK", input: "k", key: makeBaseKey({ ctrl: true }) },
];

function stepEditorWithRealCode(state: EditorState, step: EditorStep): EditorState {
  const action = classifyKey(step.input, step.key, {
    hasDialog: false,
    dialogItemCount: 0,
    hasFilter: false,
    hasDetail: false,
    hasDraft: state.graphemes.length > 0,
  });
  const clamp = (n: number, len: number) => Math.max(0, Math.min(n, len));
  switch (action.kind) {
    case "composer_insert": {
      const ins = toGraphemes(action.text);
      const next = [...state.graphemes.slice(0, state.cursor), ...ins, ...state.graphemes.slice(state.cursor)];
      return { graphemes: toGraphemes(next.join("")), cursor: clamp(state.cursor + ins.length, next.length) };
    }
    case "composer_newline": {
      const next = [...state.graphemes.slice(0, state.cursor), "\n", ...state.graphemes.slice(state.cursor)];
      return { graphemes: next, cursor: state.cursor + 1 };
    }
    case "composer_backspace":
      if (state.cursor === 0) return state;
      return {
        graphemes: [...state.graphemes.slice(0, state.cursor - 1), ...state.graphemes.slice(state.cursor)],
        cursor: state.cursor - 1,
      };
    case "composer_delete":
      if (state.cursor >= state.graphemes.length) return state;
      return {
        graphemes: [...state.graphemes.slice(0, state.cursor), ...state.graphemes.slice(state.cursor + 1)],
        cursor: state.cursor,
      };
    case "composer_delete_word": {
      const res = deleteWordBackward(state.graphemes, state.cursor);
      return { graphemes: res.graphemes, cursor: clamp(res.cursor, res.graphemes.length) };
    }
    case "composer_kill_to_start": {
      const start = findLineBoundary(state.graphemes, state.cursor, "start");
      return start === state.cursor
        ? state
        : { graphemes: [...state.graphemes.slice(0, start), ...state.graphemes.slice(state.cursor)], cursor: start };
    }
    case "composer_kill_to_end": {
      const end = findLineBoundary(state.graphemes, state.cursor, "end");
      return end === state.cursor
        ? state
        : { graphemes: [...state.graphemes.slice(0, state.cursor), ...state.graphemes.slice(end)], cursor: state.cursor };
    }
    case "composer_line_edge":
      return {
        graphemes: state.graphemes,
        cursor: findLineBoundary(state.graphemes, state.cursor, action.edge),
      };
    case "composer_move_x": {
      if (!action.byWord) {
        return { graphemes: state.graphemes, cursor: clamp(state.cursor + action.delta, state.graphemes.length) };
      }
      let pos = state.cursor;
      if (action.delta < 0) {
        while (pos > 0 && /\s/.test(state.graphemes[pos - 1]!)) pos--;
        while (pos > 0 && !/\s/.test(state.graphemes[pos - 1]!)) pos--;
      } else {
        while (pos < state.graphemes.length && !/\s/.test(state.graphemes[pos]!)) pos++;
        while (pos < state.graphemes.length && /\s/.test(state.graphemes[pos]!)) pos++;
      }
      return { graphemes: state.graphemes, cursor: pos };
    }
    case "composer_move_y": {
      const moved = moveCursorVertical(state.graphemes, state.cursor, action.delta);
      return moved === null ? state : { graphemes: state.graphemes, cursor: moved };
    }
    default:
      return state;
  }
}

function editorKeyBytes(label: string): string {
  switch (label) {
    case "ctrlJ": return "\n";
    case "bs": return "\x7f";
    case "del": return "\x1b[3~";
    case "left": return "\x1b[D";
    case "right": return "\x1b[C";
    case "wleft": return "\x1b[1;5D";
    case "wright": return "\x1b[1;5C";
    case "up": return "\x1b[A";
    case "down": return "\x1b[B";
    case "home": return "\x1b[H";
    case "end": return "\x1b[F";
    case "ctrlW": return "\x17";
    case "ctrlU": return "\x15";
    case "ctrlK": return "\x0b";
    default: return label;
  }
}

// ============================================================================
// I-input-10 (BOUNDED): Exhaustive bounded editor state-space (max len 4):
// cursor bounds, grapheme integrity, Composer window visibility + Terminal sync
// ============================================================================

test("I-input-10: cursor stays in bounds, never splits a grapheme/surrogate, and stays visible in Composer", async () => {
  const MAX_LEN = 4;
  const seenStates = new Set<string>();
  const explored = explore<EditorState, EditorStep>({
    initial: [{ graphemes: [], cursor: 0 }],
    actions: (s) =>
      EDITOR_STEPS.filter((st) => (st.label !== "a" && st.label !== "👍🏽" && st.label !== "e\u0301" && st.label !== " " && st.label !== "ctrlJ") || s.graphemes.length < MAX_LEN),
    step: stepEditorWithRealCode,
    key: (s) => `${s.cursor}:${s.graphemes.join("\0")}`,
    show: (a) => a.label,
    check: (s) => {
      const k = `${s.cursor}:${s.graphemes.join("\0")}`;
      if (seenStates.has(k)) return;
      seenStates.add(k);
      const text = s.graphemes.join("");
      assert.equal(text.isWellFormed(), true, "unpaired surrogate created");
      assert.deepEqual(s.graphemes, toGraphemes(text), "grapheme segmentation diverged");
      assert.ok(s.cursor >= 0 && s.cursor <= s.graphemes.length, `cursor ${s.cursor} out of bounds`);

      for (const width of [4, 8, 17]) {
        const w = wrapComposerLines(s.graphemes, s.cursor, width);
        assert.ok(w.cursorRow >= 0 && w.cursorRow < w.rows.length);
        const row = w.rows[w.cursorRow]!;
        assert.ok(w.cursorCol >= 0 && w.cursorCol <= row.graphemes.length);
        assert.equal(w.rows.flatMap((r) => r.graphemes).join(""), text.replace(/\n/g, ""));

        // Verify Composer windowStart keeps cursorRow visible for every composerRows in 1..4.
        for (const composerRows of [1, 2, 4]) {
          let windowStart = 0;
          if (w.rows.length > composerRows) {
            windowStart = Math.max(
              0,
              Math.min(w.cursorRow - composerRows + 1, w.rows.length - composerRows),
            );
          }
          assert.ok(
            w.cursorRow >= windowStart && w.cursorRow < windowStart + composerRows,
            `cursorRow ${w.cursorRow} outside [${windowStart}, ${windowStart + composerRows})`,
          );
        }
      }
    },
  });
  assert.equal(explored.closed, true);
  assert.ok(explored.states > 2000);

  // Cross-check real mounted Terminal + Composer cursor rendering on multi-grapheme scripts.
  const scripts: string[][] = [
    ["👍🏽", "e\u0301", "a", "ctrlJ", "👍🏽", "left", "bs", "home", "ctrlK"],
    ["a", " ", "👍🏽", "ctrlJ", "e\u0301", "up", "wleft", "del", "wright", "ctrlU"],
    ["👍🏽", "👍🏽", "ctrlJ", "a", "ctrlJ", "e\u0301", "up", "up", "right", "ctrlW"],
  ];
  for (const script of scripts) {
    let model: EditorState = { graphemes: [], cursor: 0 };
    const ctrl = new FakeController();
    const { stdin, instance } = mountTerminal(ctrl, { columns: 24, rows: 10 });
    try {
      await instance.waitUntilRenderFlush();
      for (const label of script) {
        const step = EDITOR_STEPS.find((s) => s.label === label)!;
        model = stepEditorWithRealCode(model, step);
        await sendChunk(stdin, instance, editorKeyBytes(label), false, false);
      }
      await instance.waitUntilRenderFlush();
      // Probe exact cursor index by inserting sentinel '§' and verifying wrapped Composer viewport shows cursor row.
      const beforeDraft = ctrl.getView().draft;
      await sendChunk(stdin, instance, "§");
      const expectedProbe = [...model.graphemes.slice(0, model.cursor), "§", ...model.graphemes.slice(model.cursor)].join("");
      assert.equal(ctrl.getView().draft, expectedProbe);
      // Verify Composer directly renders the cursor row even when overflowing composerRows=2.
      const overflowGraphemes = toGraphemes("row0\nrow1\n" + beforeDraft + "TARGET");
      for (const cPos of [0, overflowGraphemes.length]) {
        const wrapped = wrapComposerLines(overflowGraphemes, cPos, 20);
        const compOut = stripAnsi(
          renderToString(
            createElement(Composer, {
              wrapped,
              hasDraft: true,
              composerRows: 2,
              noticeRows: 0,
              noticeLines: [],
              showMeta: false,
              width: 24,
              compact: true,
              mode: "default",
              status: "ready",
              busy: false,
              spinnerChar: "⠋",
              scrollOffset: 0,
              hasDialog: false,
              theme: getTheme(),
            }),
            { columns: 24 },
          ),
        );
        assert.ok(
          compOut.includes(cPos === 0 ? "row0" : "TARGET"),
          `Composer failed to keep cursorRow visible at cursor=${cPos}: ${JSON.stringify(compOut)}`,
        );
        assert.equal(compOut.includes("▂"), cPos === overflowGraphemes.length);
      }
    } finally {
      instance.unmount();
    }
  }
});

// ============================================================================
// I-input-11 (FIXED): Combining/skin-tone paste re-segments immediately
// ============================================================================

test(
  "I-input-11: pasting a combining mark or skin-tone modifier immediately re-segments graphemes before Left",
  async () => {
    const ctrl = new FakeController({ draft: "e" });
    const { stdin, instance } = mountTerminal(ctrl);
    try {
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b[200~\u0301\x1b[201~\x1b[Dx");
      // If re-segmented immediately, "e\u0301" is 1 grapheme, Left moves to 0, 'x' inserts before "e\u0301".
      assert.equal(ctrl.getView().draft, "xe\u0301");

      ctrl.setView({ draft: "👍" });
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b[200~\u{1F3FD}\x1b[201~\x1b[Dx");
      assert.equal(ctrl.getView().draft, "x👍🏽");
    } finally {
      instance.unmount();
    }
  },
);

// ============================================================================
// I-input-12 (BOUNDED): Edit then inverse-edit restoration & movement idempotency
// ============================================================================

test("I-input-12: insert+backspace, insert+left+del, ctrlJ+bs, left/right inverses, and home/end idempotency", async () => {
  const byLabel = new Map(EDITOR_STEPS.map((s) => [s.label, s]));
  const stepSeq = (s: EditorState, labels: readonly string[]): EditorState =>
    labels.reduce((cur, l) => stepEditorWithRealCode(cur, byLabel.get(l)!), s);

  const MAX_LEN = 3;
  const seenInv = new Set<string>();
  const explored = explore<EditorState, EditorStep>({
    initial: [{ graphemes: [], cursor: 0 }],
    actions: (s) =>
      EDITOR_STEPS.filter((st) => (st.label !== "a" && st.label !== "👍🏽" && st.label !== "e\u0301" && st.label !== " " && st.label !== "ctrlJ") || s.graphemes.length < MAX_LEN),
    step: stepEditorWithRealCode,
    key: (s) => `${s.cursor}:${s.graphemes.join("\0")}`,
    show: (a) => a.label,
    check: (s) => {
      const k = `${s.cursor}:${s.graphemes.join("\0")}`;
      if (seenInv.has(k)) return;
      seenInv.add(k);
      // Every non-merging grapheme insert + Backspace (or Left + Delete) restores (graphemes, cursor).
      for (const g of ["a", "👍🏽", "e\u0301", " ", "ctrlJ"] as const) {
        const afterInsBs = stepSeq(s, [g, "bs"]);
        assert.deepEqual(afterInsBs, s, `${g} + bs failed on ${JSON.stringify(s)}`);
        const afterInsLeftDel = stepSeq(s, [g, "left", "del"]);
        assert.deepEqual(afterInsLeftDel, s, `${g} + left + del failed on ${JSON.stringify(s)}`);
      }
      // Horizontal cursor round-trips when not at boundary.
      if (s.cursor > 0) {
        assert.deepEqual(stepSeq(s, ["left", "right"]), s);
      }
      if (s.cursor < s.graphemes.length) {
        assert.deepEqual(stepSeq(s, ["right", "left"]), s);
      }
      // Home and End are idempotent.
      assert.deepEqual(stepSeq(s, ["home", "home"]), stepSeq(s, ["home"]));
      assert.deepEqual(stepSeq(s, ["end", "end"]), stepSeq(s, ["end"]));
    },
  });
  assert.equal(explored.closed, true);

  // Cross-check inverse sequences on real mounted Terminal (both at end and in the middle of text).
  const ctrl = new FakeController({ draft: "👍🏽z" });
  const { stdin, instance } = mountTerminal(ctrl);
  try {
    await instance.waitUntilRenderFlush();
    await sendChunk(stdin, instance, "\x1b[D"); // cursor at 1: "👍🏽|z"
    for (const seq of ["a\x7f", "👨‍👩‍👧‍👦\x7f", "e\u0301\x1b[D\x1b[3~", "\n\x7f", "\x1b[D\x1b[C", "\x1b[C\x1b[D"]) {
      await sendChunk(stdin, instance, seq);
      assert.equal(ctrl.getView().draft, "👍🏽z", `inverse failed for ${JSON.stringify(seq)}`);
      await sendChunk(stdin, instance, "!");
      assert.equal(ctrl.getView().draft, "👍🏽!z", `cursor not restored at index 1 after ${JSON.stringify(seq)}`);
      await sendChunk(stdin, instance, "\x7f");
      assert.equal(ctrl.getView().draft, "👍🏽z");
    }
  } finally {
    instance.unmount();
  }
});

// ============================================================================
// I-input-13 (BOUNDED): Ctrl+U / Ctrl+K / Ctrl+W line and word boundary isolation
// ============================================================================

test("I-input-13: Ctrl+U, Ctrl+K, and Ctrl+W edit strictly their target span and leave other lines intact", async () => {
  const byLabel = new Map(EDITOR_STEPS.map((s) => [s.label, s]));
  const seenBounds = new Set<string>();
  const explored = explore<EditorState, EditorStep>({
    initial: [{ graphemes: [], cursor: 0 }],
    actions: (s) =>
      EDITOR_STEPS.filter((st) => (st.label !== "a" && st.label !== "👍🏽" && st.label !== "e\u0301" && st.label !== " " && st.label !== "ctrlJ") || s.graphemes.length < 3),
    step: stepEditorWithRealCode,
    key: (s) => `${s.cursor}:${s.graphemes.join("\0")}`,
    show: (a) => a.label,
    check: (s) => {
      const k = `${s.cursor}:${s.graphemes.join("\0")}`;
      if (seenBounds.has(k)) return;
      seenBounds.add(k);
      const lineStart = findLineBoundary(s.graphemes, s.cursor, "start");
      const lineEnd = findLineBoundary(s.graphemes, s.cursor, "end");

      const afterU = stepEditorWithRealCode(s, byLabel.get("ctrlU")!);
      assert.equal(afterU.cursor, lineStart);
      assert.deepEqual(afterU.graphemes, [...s.graphemes.slice(0, lineStart), ...s.graphemes.slice(s.cursor)]);

      const afterK = stepEditorWithRealCode(s, byLabel.get("ctrlK")!);
      assert.equal(afterK.cursor, s.cursor);
      assert.deepEqual(afterK.graphemes, [...s.graphemes.slice(0, s.cursor), ...s.graphemes.slice(lineEnd)]);

      const afterW = stepEditorWithRealCode(s, byLabel.get("ctrlW")!);
      const expectedW = deleteWordBackward(s.graphemes, s.cursor);
      assert.equal(afterW.cursor, expectedW.cursor);
      assert.deepEqual(afterW.graphemes, expectedW.graphemes);
      // Suffix after cursor is untouched by Ctrl+W and Ctrl+U.
      assert.deepEqual(afterW.graphemes.slice(afterW.cursor), s.graphemes.slice(s.cursor));
      assert.deepEqual(afterU.graphemes.slice(afterU.cursor), s.graphemes.slice(s.cursor));
    },
  });
  assert.equal(explored.closed, true);

  // Cross-check on real mounted Terminal with multiline emoji/CJK draft.
  const ctrl = new FakeController({ draft: "第一 👍🏽\nhello e\u0301 world\nend" });
  const { stdin, instance } = mountTerminal(ctrl);
  try {
    await instance.waitUntilRenderFlush();
    await sendChunk(stdin, instance, "\x1b[A"); // move to line 1 ("hello é world")
    await sendChunk(stdin, instance, "\x1b[H"); // start of line 1
    await sendChunk(stdin, instance, "\x1b[1;5C"); // after "hello "
    await sendChunk(stdin, instance, "\x0b"); // Ctrl+K kills "é world", keeps "\nend"
    assert.equal(ctrl.getView().draft, "第一 👍🏽\nhello \nend");
    await sendChunk(stdin, instance, "\x15"); // Ctrl+U kills "hello ", keeps line 0 and "\nend"
    assert.equal(ctrl.getView().draft, "第一 👍🏽\n\nend");
  } finally {
    instance.unmount();
  }
});

// ============================================================================
// I-input-14 (TESTED): Paste within MAX_PASTE_CHARS inserts sanitizeControlText verbatim
// ============================================================================

test("I-input-14: bracketed paste <= 32768 inserts sanitizeControlText verbatim at cursor without shortcut trigger", async () => {
  const ctrl = new FakeController({ draft: "ab" });
  const { stdin, instance } = mountTerminal(ctrl);
  try {
    await instance.waitUntilRenderFlush();
    // Move cursor between 'a' and 'b'.
    await sendChunk(stdin, instance, "\x1b[D");

    const arb = fc.record({
      body: fc.array(
        fc.constantFrom(
          "hello", " ", "?", ":quit", "/plan", "$25", "\r\n", "\r", "\n", "\t",
          "中", "👍🏽", "e\u0301", "\x1b[31mred\x1b[0m", "\x1b]0;title\x07", "\x07", "\u202e",
        ),
        { minLength: 1, maxLength: 12 },
      ).map((xs) => xs.join("")),
      withPicker: fc.boolean(),
    });

    await fc.assert(
      fc.asyncProperty(arb, async ({ body, withPicker }) => {
        if (withPicker) {
          ctrl.setView({
            draft: "ab",
            dialog: {
              kind: "picker",
              title: "Pick",
              items: [
                { id: "1", label: "hello world" },
                { id: "2", label: "中 👍🏽" },
                { id: "3", label: "other" },
                { id: "4", label: "fourth" },
              ],
            },
          });
          await instance.waitUntilRenderFlush();
          const beforeIntents = ctrl.intents.length;
          await sendChunk(stdin, instance, `\x1b[200~${body}\x1b[201~`);
          // Picker paste never edits composer draft or triggers submit/choose/quit.
          assert.equal(ctrl.getView().draft, "ab");
          assert.deepEqual(ctrl.intents.slice(beforeIntents), []);
          ctrl.setView({ dialog: undefined });
          await instance.waitUntilRenderFlush();
          return;
        }

        ctrl.setView({ draft: "" });
        await instance.waitUntilRenderFlush();
        ctrl.setView({ draft: "ab" });
        await instance.waitUntilRenderFlush();
        await sendChunk(stdin, instance, "\x1b[D"); // between 'a' and 'b'
        const beforeSubmitted = ctrl.submitted.length;
        const clean = sanitizeControlText(body, { multiline: true });
        await sendChunk(stdin, instance, `\x1b[200~${body}\x1b[201~`);
        assert.equal(ctrl.submitted.length, beforeSubmitted, "paste triggered submit");
        assert.equal(ctrl.getView().dialog, undefined, "paste opened dialog");
        assert.equal(ctrl.getView().draft, `a${clean}b`);
      }),
      options(15),
    );
  } finally {
    instance.unmount();
  }
});

// ============================================================================
// I-input-15 (FIXED): MAX_PASTE_CHARS truncation respects grapheme boundaries
// ============================================================================

test(
  "I-input-15: MAX_PASTE_CHARS truncation never cuts inside a surrogate pair, emoji cluster, or combining sequence",
  async () => {
    const ctrl = new FakeController({ draft: "" });
    const { stdin, instance } = mountTerminal(ctrl);
    try {
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, `\x1b[200~${"a".repeat(32_767)}👍🏽\x1b[201~`);
      const draft = ctrl.getView().draft;
      assert.equal(draft.isWellFormed(), true, "paste truncation split a surrogate pair");
      assert.equal(draft.length, 32_767);

      // Combining sequence straddling 32,768 must not be cut inside the base+mark cluster.
      ctrl.setView({ draft: "" });
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, `\x1b[200~${"a".repeat(32_767)}e\u0301\x1b[201~`);
      assert.equal(ctrl.getView().draft.length, 32_767);
    } finally {
      instance.unmount();
    }
  },
);

// ============================================================================
// I-input-16 (BOUNDED): Picker highlightIndex & PickerDialog windowing across
// filter-to-nothing, shrinking, growing, and out-of-range focus
// ============================================================================

interface PickerModelState {
  items: readonly { id: string; label: string; hint?: string }[];
  focus: number;
  filter: string;
  highlightState: number;
}

type PickerAction =
  | { label: string; kind: "key"; input: string; key: Key }
  | { label: string; kind: "shrink" }
  | { label: string; kind: "grow" }
  | { label: string; kind: "relabel" }
  | { label: string; kind: "empty" };

const PICKER_BASE_ITEMS = [
  { id: "i0", label: "aa item", hint: "h0" },
  { id: "i1", label: "ab item", hint: "h1" },
  { id: "i2", label: "ba item", hint: "h2" },
  { id: "i3", label: "bb item", hint: "h3" },
] as const;

const PICKER_GROWN_ITEMS = [
  ...PICKER_BASE_ITEMS,
  { id: "i4", label: "ab extra", hint: "h4" },
] as const;

function computeHighlight(s: PickerModelState): { filtered: Dialog["items"]; highlightIndex: number } {
  const filtered = filterDialogItems(s.items, s.filter);
  const highlightIndex =
    filtered.length > 0 ? Math.max(0, Math.min(s.highlightState, filtered.length - 1)) : 0;
  return { filtered, highlightIndex };
}

test("I-input-16: picker highlightIndex and PickerDialog window stay valid while list shrinks, grows, or filters to nothing", async () => {
  const pickerActions: readonly PickerAction[] = [
    { label: "a", kind: "key", input: "a", key: makeBaseKey() },
    { label: "b", kind: "key", input: "b", key: makeBaseKey() },
    { label: "z", kind: "key", input: "z", key: makeBaseKey() },
    { label: "bs", kind: "key", input: "", key: makeBaseKey({ backspace: true }) },
    { label: "down", kind: "key", input: "", key: makeBaseKey({ downArrow: true }) },
    { label: "up", kind: "key", input: "", key: makeBaseKey({ upArrow: true }) },
    { label: "pgdn", kind: "key", input: "", key: makeBaseKey({ pageDown: true }) },
    { label: "pgup", kind: "key", input: "", key: makeBaseKey({ pageUp: true }) },
    { label: "home", kind: "key", input: "", key: makeBaseKey({ home: true }) },
    { label: "end", kind: "key", input: "", key: makeBaseKey({ end: true }) },
    { label: "esc", kind: "key", input: "", key: makeBaseKey({ escape: true }) },
    { label: "shrink", kind: "shrink" },
    { label: "empty", kind: "empty" },
    { label: "grow", kind: "grow" },
    { label: "relabel", kind: "relabel" },
  ];

  const initFocuses = [-2, 0, 2, 9].map((focus): PickerModelState => {
    const initialFocus = Math.max(0, Math.min(focus, PICKER_BASE_ITEMS.length - 1));
    return { items: PICKER_BASE_ITEMS, focus, filter: "", highlightState: initialFocus };
  });

  const renderChecks = new Map<string, { items: Dialog["items"]; filtered: Dialog["items"]; highlightIndex: number; filter: string; focus: number }>();

  const explored = explore<PickerModelState, PickerAction>({
    initial: initFocuses,
    actions: (s) =>
      pickerActions.filter((a) => {
        if (a.kind === "key" && (a.label === "a" || a.label === "b" || a.label === "z")) {
          return s.filter.length < 2;
        }
        return true;
      }),
    step: (s, a) => {
      if (a.kind === "shrink") {
        // Simulates item list shrinking with same dialogKey prefix or reset when key changes.
        const nextItems = s.items.slice(0, 1);
        const init = nextItems.length > 0 ? Math.max(0, Math.min(s.focus, nextItems.length - 1)) : 0;
        return { ...s, items: nextItems, filter: "", highlightState: init };
      }
      if (a.kind === "empty") {
        return { ...s, items: [], filter: "", highlightState: 0 };
      }
      if (a.kind === "grow") {
        const init = Math.max(0, Math.min(s.focus, PICKER_GROWN_ITEMS.length - 1));
        return { ...s, items: PICKER_GROWN_ITEMS, filter: "", highlightState: init };
      }
      if (a.kind === "relabel") {
        // Same item IDs (dialogKey unchanged!), labels changed to shrink/grow filtered matches.
        const nextItems = s.items.map((it, i) => ({
          id: it.id,
          label: i === 0 ? "aa relabeled" : "zz relabeled",
          ...(it.hint !== undefined ? { hint: it.hint } : {}),
        }));
        return { ...s, items: nextItems };
      }
      const action = classifyKey(a.input, a.key, {
        hasDialog: true,
        dialogKind: "picker",
        dialogItemCount: s.items.length,
        hasFilter: s.filter.length > 0,
        hasDetail: false,
      });
      const { filtered, highlightIndex } = computeHighlight(s);
      switch (action.kind) {
        case "dialog_move":
          if (filtered.length === 0) return s;
          return {
            ...s,
            highlightState: Math.max(0, Math.min(filtered.length - 1, highlightIndex + action.delta)),
          };
        case "dialog_edge":
          if (filtered.length === 0) return s;
          return { ...s, highlightState: action.edge === "start" ? 0 : filtered.length - 1 };
        case "dialog_filter_append":
          return { ...s, filter: s.filter + action.text, highlightState: 0 };
        case "dialog_filter_backspace": {
          if (s.filter.length === 0) return s;
          const nextFilter = toGraphemes(s.filter).slice(0, -1).join("");
          return { ...s, filter: nextFilter, highlightState: 0 };
        }
        case "dialog_back":
          return s.filter.length > 0 ? { ...s, filter: "", highlightState: 0 } : s;
        default:
          return s;
      }
    },
    key: (s) => `${s.items.map((i) => `${i.id}:${i.label}`).join(",")}|${s.focus}|${s.filter}|${s.highlightState}`,
    show: (a) => a.label,
    check: (s) => {
      const { filtered, highlightIndex } = computeHighlight(s);
      if (filtered.length === 0) {
        assert.equal(highlightIndex, 0);
      } else {
        assert.ok(highlightIndex >= 0 && highlightIndex < filtered.length);
      }
      // Verify PickerDialog windowing invariants for every listRows in 1..4.
      for (const listRows of [1, 2, 3, 4]) {
        let windowStart = 0;
        if (filtered.length > listRows) {
          const half = Math.floor(listRows / 2);
          windowStart = Math.max(0, Math.min(highlightIndex - half, filtered.length - listRows));
        }
        const visible = filtered.slice(windowStart, windowStart + listRows);
        if (filtered.length > 0) {
          assert.ok(highlightIndex >= windowStart && highlightIndex < windowStart + visible.length);
        }
      }
      const shapeKey = `${s.items.length}|${filtered.length}|${highlightIndex}|${s.filter.length > 0 ? 1 : 0}`;
      if (!renderChecks.has(shapeKey)) {
        renderChecks.set(shapeKey, {
          items: [...s.items],
          filtered,
          highlightIndex,
          filter: s.filter,
          focus: s.focus,
        });
      }
    },
  });
  assert.equal(explored.closed, true);

  // Verify real PickerDialog rendering on every distinct (itemsLen, filteredLen, highlightIndex, hasFilter) shape.
  for (const cfg of renderChecks.values()) {
    const dialog: Dialog = { kind: "picker", title: "Pick", focus: cfg.focus, items: cfg.items };
    const rendered = stripAnsi(
      renderToString(
        createElement(PickerDialog, {
          dialog,
          filteredItems: cfg.filtered,
          highlightIndex: cfg.highlightIndex,
          filterQuery: cfg.filter,
          bodyRows: 4,
          width: 50,
          theme: getTheme(),
        }),
        { columns: 50 },
      ),
    );
    if (cfg.filtered.length === 0) {
      assert.ok(rendered.includes("No matching items"));
      assert.ok(rendered.includes(`0/${cfg.items.length}`));
    } else {
      const expectedTarget = cfg.filtered[cfg.highlightIndex]!;
      const markers = rendered
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("▸ ") && !l.startsWith("▸ Pick"));
      assert.equal(markers.length, 1, `expected single ▸ marker in:\n${rendered}`);
      assert.ok(markers[0]!.includes(expectedTarget.label));
    }
  }

  // Verify filterDialogItems order preservation, whitespace identity, and ANSI stripping.
  const dirtyItems = [
    { id: "1", label: "\x1b[31mAlpha\x1b[0m", hint: "first" },
    { id: "2", label: "Beta", hint: "Alpha hint" },
    { id: "3", label: "Gamma" },
  ];
  assert.deepEqual(filterDialogItems(dirtyItems, "   \t "), dirtyItems);
  assert.deepEqual(filterDialogItems(dirtyItems, "31m"), []);
  assert.deepEqual(filterDialogItems(dirtyItems, "ALPHA").map((i) => i.id), ["1", "2"]);

  // Cross-check real mounted Terminal across filter-to-nothing, Esc, Enter, and external shrink/grow.
  const ctrl = new FakeController({
    dialog: { kind: "picker", title: "Pick", focus: 99, items: [...PICKER_GROWN_ITEMS] },
  });
  const { stdin, stdout, instance } = mountTerminal(ctrl, { columns: 60, rows: 12 });
  try {
    await instance.waitUntilRenderFlush();
    assert.match(stdout.latest(), /▸ ab extra/); // clamped from focus=99 to last item
    await sendChunk(stdin, instance, "zzz"); // filter to nothing
    assert.match(stdout.latest(), /No matching items/);
    await sendChunk(stdin, instance, "\r"); // Enter on empty does nothing
    assert.equal(ctrl.intents.some((i) => i.type === "choose"), false);
    await sendChunk(stdin, instance, "\x7f\x7f\x7f"); // clear filter back -> list grows
    assert.match(stdout.latest(), /▸ aa item/);
    // External shrink to 2 items.
    ctrl.setView({ dialog: { kind: "picker", title: "Pick", focus: 5, items: PICKER_BASE_ITEMS.slice(0, 2) } });
    await instance.waitUntilRenderFlush();
    await sendChunk(stdin, instance, "\r");
    assert.deepEqual(ctrl.intents.at(-1), { type: "choose", id: "i1" });
  } finally {
    instance.unmount();
  }
});

// ============================================================================
// I-input-17 (FIXED): Replacing dialog resets state; decision detail refresh keeps focus
// ============================================================================

test(
  "I-input-17: replacing a dialog with a distinct Dialog resets detailScroll, filterQuery, and highlight",
  async () => {
    const docA = Array.from({ length: 30 }, (_, i) => `PageA line ${i}`).join("\n");
    const docB = Array.from({ length: 30 }, (_, i) => `PageB line ${i}`).join("\n");
    const ctrl = new FakeController({
      dialog: { kind: "help", title: "Help", detail: docA, items: [] },
    });
    const { stdin, stdout, instance } = mountTerminal(ctrl, { columns: 80, rows: 14 });
    try {
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b[6~"); // PageDown on docA
      stdout.chunks.length = 0;
      ctrl.setView({ dialog: { kind: "help", title: "Help", detail: docB, items: [] } });
      await instance.waitUntilRenderFlush();
      assert.match(stdout.latest(), /PageB line 0/);

      // NUL in item IDs must not collide with two separate items.
      ctrl.setView({
        dialog: { kind: "picker", title: "Pick", items: [{ id: "a\0b", label: "One" }] },
      });
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "one");
      assert.match(stdout.latest(), /filter: one/);
      stdout.chunks.length = 0;
      ctrl.setView({
        dialog: {
          kind: "picker",
          title: "Pick",
          items: [{ id: "a", label: "Two" }, { id: "b", label: "Three" }],
        },
      });
      await instance.waitUntilRenderFlush();
      assert.equal(stdout.latest().includes("filter:"), false);
      assert.match(stdout.latest(), /▸ Two/);

      // Refreshing detail on a decision dialog preserves the user's focus.
      const decisionItems = [
        { id: "dismiss", label: "Dismiss" },
        { id: "decline", label: "Decline" },
        { id: "allow", label: "Allow" },
      ];
      ctrl.setView({
        dialog: { kind: "decision", title: "Allow tool?", detail: "step 1", items: decisionItems },
      });
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b[C\x1b[C"); // focus "Allow"
      assert.match(stdout.latest(), /▸ Allow/);
      stdout.chunks.length = 0;
      ctrl.setView({
        dialog: { kind: "decision", title: "Allow tool?", detail: "step 2", items: decisionItems },
      });
      await instance.waitUntilRenderFlush();
      assert.match(stdout.latest(), /step 2/);
      assert.match(stdout.latest(), /▸ Allow/);
    } finally {
      instance.unmount();
    }
  },
);

// ============================================================================
// I-input-18 (BOUNDED): Focus isolation while dialog open & return to composer
// ============================================================================

test("I-input-18: focus isolates from composer while any dialog is open and returns to composer on close", async () => {
  const dialogs: { closeSeq: string; closeName: string; dialog: Dialog }[] = [
    {
      closeName: "picker-esc",
      closeSeq: "\x1b",
      dialog: { kind: "picker", title: "Threads", items: [{ id: "t1", label: "One" }, { id: "t2", label: "Two" }] },
    },
    {
      closeName: "picker-enter",
      closeSeq: "\r",
      dialog: { kind: "picker", title: "Threads", items: [{ id: "t1", label: "One" }, { id: "t2", label: "Two" }] },
    },
    {
      closeName: "decision-y",
      closeSeq: "y",
      dialog: {
        kind: "decision",
        title: "Allow?",
        detail: "cmd",
        items: [{ id: "dismiss", label: "Dismiss" }, { id: "decline", label: "Decline" }, { id: "allow", label: "Allow" }],
      },
    },
    {
      closeName: "confirm-ctrlc",
      closeSeq: "\x03",
      dialog: {
        kind: "confirm",
        title: "Confirm?",
        items: [{ id: "cancel", label: "Cancel" }, { id: "send", label: "Send" }],
      },
    },
    {
      closeName: "help-esc",
      closeSeq: "\x1b",
      dialog: { kind: "help", title: "Help", detail: "line 1\nline 2", items: [] },
    },
  ];

  const ctrl = new FakeController({ draft: "a👍🏽b" });
  const { stdin, stdout, instance } = mountTerminal(ctrl, { columns: 80, rows: 24 });
  try {
    await instance.waitUntilRenderFlush();
    // Place cursor between 'a' and '👍🏽' (index 1).
    await sendChunk(stdin, instance, "\x1b[D\x1b[D");

    for (const entry of dialogs) {
      // With cursor at end of non-empty draft, verify Composer line shows '▂' when no dialog is open and hides it while open.
      const composerLineHasCursor = () =>
        stdout.latest().split("\n").some((l) => l.startsWith("❯ ") && l.includes("▂"));

      await sendChunk(stdin, instance, "\x1b[F"); // cursor at end ("a👍🏽b|")
      assert.equal(composerLineHasCursor(), true);
      stdout.chunks.length = 0;
      ctrl.setView({ dialog: entry.dialog });
      await instance.waitUntilRenderFlush();

      // While dialog is open, Composer hides the cursor glyph '▂'.
      assert.equal(composerLineHasCursor(), false, `${entry.closeName}: composer cursor visible during dialog`);

      // Composer/scroll/global shortcuts must not alter draft or emit composer/scroll intents.
      const before = ctrl.intents.length;
      for (const probe of ["\t", "\x02", "\x10", "\x0e", "\x12", "\x1b[5~", "\x1b[D", "\x17", "\x15", "\x0b", "\x1bOP"]) {
        await sendChunk(stdin, instance, probe);
      }
      for (const intent of ctrl.intents.slice(before)) {
        assert.ok(
          intent.type === "back" || intent.type === "choose" || intent.type === "quit",
          `${entry.closeName}: leaked ${JSON.stringify(intent)}`,
        );
      }
      assert.equal(ctrl.getView().draft, "a👍🏽b");

      // Close dialog and verify focus & cursor return to composer.
      stdout.chunks.length = 0;
      await sendChunk(stdin, instance, entry.closeSeq, entry.closeSeq === "\x1b");
      assert.equal(ctrl.getView().dialog, undefined, `${entry.closeName}: dialog did not close`);
      assert.equal(composerLineHasCursor(), true, `${entry.closeName}: cursor did not return to composer`);

      // Also verify mid-draft cursor index 1 ("a|👍🏽b") stays preserved across open/close.
      await sendChunk(stdin, instance, "\x1b[D\x1b[D");
      ctrl.setView({ dialog: entry.dialog });
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, entry.closeSeq, entry.closeSeq === "\x1b");
      await sendChunk(stdin, instance, "X");
      assert.equal(ctrl.getView().draft, "aX👍🏽b");
      await sendChunk(stdin, instance, "\x7f");
      assert.equal(ctrl.getView().draft, "a👍🏽b");
    }

    // External dialog close (controller clears dialog without keypress) also restores focus.
    await sendChunk(stdin, instance, "\x1b[F");
    ctrl.setView({ dialog: dialogs[0]!.dialog });
    await instance.waitUntilRenderFlush();
    stdout.chunks.length = 0;
    ctrl.setView({ dialog: undefined });
    await instance.waitUntilRenderFlush();
    assert.equal(stdout.latest().split("\n").some((l) => l.startsWith("❯ ") && l.includes("▂")), true);
    await sendChunk(stdin, instance, "Y\x7f");
    assert.equal(ctrl.getView().draft, "a👍🏽b");
  } finally {
    instance.unmount();
  }
});

// ============================================================================
// I-input-19 (FIXED): Kitty key-release never disarms idle Ctrl+C quit
// ============================================================================

test(
  "I-input-19: Kitty key-release events never disarm idle Ctrl+C quit confirmation",
  async () => {
    const ctrl = new FakeController({ busy: false });
    let quits = 0;
    const off = ctrl.onQuit(() => { quits++; });
    const { stdin, instance } = mountTerminal(ctrl);
    try {
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, "\x1b[99;5:1u"); // Ctrl+C press
      await sendChunk(stdin, instance, "\x1b[99;5:3u"); // Ctrl+C release
      await sendChunk(stdin, instance, "\x1b[99;5:1u"); // second Ctrl+C press
      assert.equal(quits, 1, "key release after first Ctrl+C prevented double-Ctrl+C quit");
    } finally {
      off();
      instance.unmount();
    }
  },
);

// ============================================================================
// I-input-23: Esc presses read at once count like separate ones
// ============================================================================

test("I-input-23: two Esc presses in one read count as two Esc presses", async () => {
  const typesOf = async (view: ConstructorParameters<typeof FakeController>[0], chunks: string[]) => {
    const ctrl = new FakeController(view);
    const { stdin, instance } = mountTerminal(ctrl);
    try {
      await instance.waitUntilRenderFlush();
      for (const chunk of chunks) await sendChunk(stdin, instance, chunk);
      return ctrl.intents.map((i) => i.type);
    } finally {
      instance.unmount();
    }
  };
  assert.deepEqual(await typesOf({ busy: true }, ["\x1b\x1b"]), ["stop", "stop"], "a joined Esc Esc must stop a running turn");
  assert.deepEqual(await typesOf({ busy: true }, ["\x1b", "\x1b"]), ["stop", "stop"]);
  assert.deepEqual(await typesOf({ busy: false }, ["\x1b\x1b"]), ["back", "back"]);
});

// ============================================================================
// I-input-20 (BOUNDED + REAL): Prompt history capacity (50), blank rejection,
// consecutive dedup, and edit-clears-browse
// ============================================================================

interface HistState {
  draft: string;
  history: string[];
  historyIndex: number | null;
  stash: string;
}
type HistAction = "typeX" | "typeSpace" | "bs" | "enter" | "up" | "down";

test("I-input-20: history rejects blanks, dedups consecutive submits, clears browse on edit, and caps at 50 FIFO", async () => {
  const CAP = 3;
  const explored = explore<HistState, HistAction>({
    initial: [{ draft: "", history: [], historyIndex: null, stash: "" }],
    actions: (s) =>
      (["typeX", "typeSpace", "bs", "enter", "up", "down"] as const).filter(
        (a) => (a !== "typeX" && a !== "typeSpace") || s.draft.length < 2,
      ),
    step: (s, a) => {
      switch (a) {
        case "typeX":
          return { ...s, draft: s.draft + "x", historyIndex: null };
        case "typeSpace":
          return { ...s, draft: s.draft + " ", historyIndex: null };
        case "bs":
          return s.draft.length === 0 ? s : { ...s, draft: s.draft.slice(0, -1), historyIndex: null };
        case "enter": {
          if (s.draft.trim().length === 0) return s;
          const nextHist =
            s.history[s.history.length - 1] === s.draft
              ? s.history
              : [...s.history, s.draft].slice(-CAP);
          return { draft: "", history: nextHist, historyIndex: null, stash: "" };
        }
        case "up": {
          if (s.history.length === 0) return s;
          if (s.historyIndex === null) {
            const idx = s.history.length - 1;
            return { ...s, stash: s.draft, historyIndex: idx, draft: s.history[idx]! };
          }
          if (s.historyIndex > 0) {
            const idx = s.historyIndex - 1;
            return { ...s, historyIndex: idx, draft: s.history[idx]! };
          }
          return s;
        }
        case "down": {
          if (s.historyIndex === null) return s;
          if (s.historyIndex < s.history.length - 1) {
            const idx = s.historyIndex + 1;
            return { ...s, historyIndex: idx, draft: s.history[idx]! };
          }
          return { ...s, historyIndex: null, draft: s.stash };
        }
      }
    },
    key: (s) => `${s.draft}|${s.history.join(",")}|${s.historyIndex}|${s.stash}`,
    check: (s, via) => {
      assert.ok(s.history.length <= CAP);
      for (let i = 1; i < s.history.length; i++) {
        assert.notEqual(s.history[i], s.history[i - 1], "consecutive duplicate in history");
      }
      for (const h of s.history) assert.ok(h.trim().length > 0, "blank entry in history");
      if (via?.action === "down" && via.from.historyIndex === null) {
        assert.equal(s.draft, via.from.stash === "" ? via.from.draft : via.from.draft);
      }
      if (via && (via.action === "typeX" || via.action === "bs") && via.from.historyIndex !== null) {
        assert.equal(s.historyIndex, null, "edit did not clear historyIndex");
      }
    },
  });
  assert.equal(explored.closed, true);

  // Real mounted Terminal: whitespace rejection, consecutive dedup vs non-consecutive retention,
  // edit clearing browse, and MAX_HISTORY = 50 FIFO eviction.
  const ctrl = new FakeController();
  const { stdin, instance } = mountTerminal(ctrl);
  try {
    await instance.waitUntilRenderFlush();
    await sendChunk(stdin, instance, "   \r"); // whitespace ignored
    assert.deepEqual(ctrl.submitted, []);
    await sendChunk(stdin, instance, "\x15"); // clear ignored whitespace draft before typing prompts

    for (const msg of ["alpha", "alpha", "beta", "alpha"]) {
      await sendChunk(stdin, instance, `${msg}\r`);
    }
    assert.deepEqual(ctrl.submitted, ["alpha", "alpha", "beta", "alpha"]);

    // Consecutive "alpha" was deduped, so Up x3 walks: alpha -> beta -> alpha.
    await sendChunk(stdin, instance, "\x1b[A");
    assert.equal(ctrl.getView().draft, "alpha");
    await sendChunk(stdin, instance, "\x1b[A");
    assert.equal(ctrl.getView().draft, "beta");
    await sendChunk(stdin, instance, "\x1b[A");
    assert.equal(ctrl.getView().draft, "alpha");

    // Editing clears historyIndex so Down does not revert to stashed "".
    await sendChunk(stdin, instance, "!");
    assert.equal(ctrl.getView().draft, "alpha!");
    await sendChunk(stdin, instance, "\x1b[B");
    assert.equal(ctrl.getView().draft, "alpha!");
    await sendChunk(stdin, instance, "\x15"); // clear

    // Fill 51 distinct prompts to test MAX_HISTORY = 50 FIFO eviction.
    for (let i = 1; i <= 51; i++) {
      await sendChunk(stdin, instance, `p${i}\r`, false, false);
    }
    await instance.waitUntilRenderFlush();
    for (let i = 0; i < 60; i++) {
      await sendChunk(stdin, instance, "\x1b[A", false, false);
    }
    await instance.waitUntilRenderFlush();
    assert.equal(ctrl.getView().draft, "p2", "oldest entry p1 should have been evicted at 50");
  } finally {
    instance.unmount();
  }
});

// ============================================================================
// I-input-21 (BOUNDED): Terminal restore & teardown across all 10 UI states
// ============================================================================

test("I-input-21: unmount in every UI/input state restores raw mode, cursor, bracketed paste, alt screen, and detaches listeners", async () => {
  type SetupState =
    | "empty"
    | "busySpinner"
    | "quitArmed"
    | "filteredPicker"
    | "decision"
    | "scrolledHelp"
    | "pendingEsc"
    | "unclosedBracketedPaste"
    | "activeRawPaste"
    | "scrolledTranscript";

  const states: readonly SetupState[] = [
    "empty", "busySpinner", "quitArmed", "filteredPicker", "decision",
    "scrolledHelp", "pendingEsc", "unclosedBracketedPaste", "activeRawPaste", "scrolledTranscript",
  ];

  for (const alternateScreen of [false, true]) {
    for (const state of states) {
      const lines =
        state === "scrolledTranscript"
          ? Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, text: `L${i}` }))
          : [];
      const dialog: Dialog | undefined =
        state === "filteredPicker"
          ? { kind: "picker", title: "Pick", items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] }
          : state === "decision"
            ? {
                kind: "decision",
                title: "Allow?",
                detail: "cmd",
                items: [{ id: "dismiss", label: "Dismiss" }, { id: "allow", label: "Allow" }],
              }
            : state === "scrolledHelp"
              ? { kind: "help", title: "Help", detail: Array.from({ length: 30 }, (_, i) => `H${i}`).join("\n"), items: [] }
              : undefined;

      const ctrl = new FakeController({
        busy: state === "busySpinner",
        lines,
        ...(dialog ? { dialog } : {}),
      });
      const { stdin, stdout, instance } = mountTerminal(ctrl, { interactive: true, alternateScreen });
      try {
        await instance.waitUntilRenderFlush();
        assert.equal(stdin.rawMode, true);
        if (state === "busySpinner") await wait(110);
        if (state === "quitArmed") await sendChunk(stdin, instance, "\x03");
        if (state === "filteredPicker") await sendChunk(stdin, instance, "al");
        if (state === "scrolledHelp") await sendChunk(stdin, instance, "\x1b[6~");
        if (state === "scrolledTranscript") await sendChunk(stdin, instance, "\x1b[5~");
        if (state === "activeRawPaste") await sendChunk(stdin, instance, "one\rtwo\r");
        if (state === "unclosedBracketedPaste") await sendChunk(stdin, instance, "\x1b[200~open");
        if (state === "pendingEsc") {
          // Intentionally write standalone ESC and unmount immediately before Ink's 20ms timer.
          stdin.write("\x1b");
        }
      } finally {
        instance.unmount();
        instance.unmount(); // idempotent second unmount
      }
      await instance.waitUntilExit();
      await wait(35); // past Ink's 20ms escape flush timer

      assert.equal(stdin.rawMode, false, `${state} (alt=${alternateScreen}) left rawMode=true`);
      assert.equal(stdin.listenerCount("readable"), 0, `${state} leaked stdin readable listener`);
      if (state === "pendingEsc") {
        assert.deepEqual(ctrl.intents, [], "pending ESC timer fired after unmount");
      }

      const rawOut = stdout.raw();
      const bpEnable = rawOut.lastIndexOf("\x1b[?2004h");
      const bpDisable = rawOut.lastIndexOf("\x1b[?2004l");
      assert.ok(bpEnable >= 0 && bpDisable > bpEnable, `${state}: bracketed paste not disabled`);

      const cursorHide = rawOut.lastIndexOf("\x1b[?25l");
      const cursorShow = rawOut.lastIndexOf("\x1b[?25h");
      assert.ok(cursorShow > cursorHide, `${state}: cursor not shown`);

      if (alternateScreen) {
        const altEnter = rawOut.lastIndexOf("\x1b[?1049h");
        const altExit = rawOut.lastIndexOf("\x1b[?1049l");
        assert.ok(altEnter >= 0 && altExit > altEnter, `${state}: alt screen not exited`);
      }
    }
  }

  // Also verify Terminal unmounting inside a live parent Ink tree detaches its inputEmitter listener.
  let capturedEmitter: EventEmitter | undefined;
  function Wrapper({ show }: { show: boolean }) {
    const info = useStdin() as ReturnType<typeof useStdin> & { internal_eventEmitter?: EventEmitter };
    useEffect(() => { capturedEmitter = info.internal_eventEmitter; }, [info.internal_eventEmitter]);
    return show ? createElement(Terminal, { controller: new FakeController() }) : null;
  }
  const wStdin = new FakeStdin();
  const wStdout = new FakeStdout();
  const wInst = render(createElement(Wrapper, { show: false }), {
    stdin: wStdin as unknown as NodeJS.ReadStream,
    stdout: wStdout as unknown as NodeJS.WriteStream,
    stderr: wStdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
  });
  try {
    await wInst.waitUntilRenderFlush();
    const baseline = capturedEmitter?.listenerCount("input") ?? 0; // App's own Tab-navigation listener
    wInst.rerender(createElement(Wrapper, { show: true }));
    await wInst.waitUntilRenderFlush();
    assert.ok((capturedEmitter?.listenerCount("input") ?? 0) > baseline);
    wInst.rerender(createElement(Wrapper, { show: false }));
    await wInst.waitUntilRenderFlush();
    assert.equal(capturedEmitter?.listenerCount("input"), baseline, "Terminal leaked inputEmitter listener on unmount");
    assert.equal(wStdin.rawMode, false);
  } finally {
    wInst.unmount();
  }
});

// ============================================================================
// I-input-22 (BOUNDED): splitKeyPresses & isUnbracketedPaste over all words <= 5
// ============================================================================

test("I-input-22: splitKeyPresses preserves text/tab semantics and isUnbracketedPaste matches /\\r[^\\r]/ over all words <= 5", () => {
  const alphabet = ["a", "\r", "\n", "\t", "\x7f", "\x01"] as const;
  const plain = makeBaseKey();
  let count = 0;

  for (const w of words(alphabet, 5)) {
    const input = w.join("");
    count++;
    assert.equal(isUnbracketedPaste(input), /\r[^\r]/.test(input));

    const presses = splitKeyPresses(input, plain);
    if (input.length === 0) {
      assert.deepEqual(presses, [{ input: "", key: plain }]);
      continue;
    }
    // Every press must classify cleanly, and trailing \t (with no text after) yields Tab key.
    for (const p of presses) {
      assert.ok(p.input.length > 0 || p.key.return || p.key.tab || p.key.backspace);
      const act = classifyKey(p.input, p.key, {
        hasDialog: false,
        dialogItemCount: 0,
        hasFilter: false,
        hasDetail: false,
        hasDraft: true,
      });
      assert.ok(VALID_ACTION_KINDS.has(act.kind));
    }

    if (input.length > 1) {
      const lastA = w.lastIndexOf("a");
      const hasTrailingTab = w.some((ch, idx) => ch === "\t" && idx > lastA);
      const emittedTabs = presses.filter((p) => p.key.tab).length;
      if (hasTrailingTab) {
        assert.ok(emittedTabs >= 1, `trailing tab dropped in ${JSON.stringify(input)}`);
      } else {
        assert.equal(emittedTabs, 0, `leading tab turned into Tab key in ${JSON.stringify(input)}`);
      }
      // Every 'a' character survives into composer_insert.
      const insertedAs = presses
        .map((p) => classifyKey(p.input, p.key, { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: true }))
        .filter((a): a is Extract<KeyAction, { kind: "composer_insert" }> => a.kind === "composer_insert")
        .map((a) => a.text.replace(/[^a]/g, ""))
        .join("");
      assert.equal(insertedAs.length, w.filter((c) => c === "a").length);
    }
  }
  assert.equal(count, 1 + 6 + 36 + 216 + 1296 + 7776);
});
