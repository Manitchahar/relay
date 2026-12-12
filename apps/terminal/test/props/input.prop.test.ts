import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createElement } from "react";
import { render, type Instance, type Key } from "ink";
import type { Controller, Dialog, Intent, View } from "../../src/api.ts";
import { Terminal } from "../../src/ui/index.tsx";
import { classifyKey, classifyRawSequence, type KeyContext } from "../../src/ui/keymap.ts";
import {
  deleteWordBackward,
  findLineBoundary,
  moveCursorVertical,
  sanitizeControlText,
  toGraphemes,
} from "../../src/ui/text.ts";
import { fc, options } from "./support.ts";

// --- Copied FakeStdin / FakeStdout / FakeController from test/F-ui.test.ts ---

const ANSI_STRIP_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const FORBIDDEN_VISIBLE_RE = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;

function stripAnsi(text: string): string {
  return text.replace(ANSI_STRIP_RE, "");
}

function makeView(overrides?: Partial<View>): View {
  return {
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
      { role: "assistant", label: "Codex", text: "Updated grapheme segmentation and control sanitization cleanly." },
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
    if (intent.type === "draft") {
      this.setView({ draft: intent.text });
    } else if (intent.type === "submit") {
      if (this.#view.draft.trim().length > 0) {
        this.submitted.push(this.#view.draft);
        this.setView({ draft: "" });
      }
    } else if (intent.type === "cycle" && this.#view.harnesses.length > 0) {
      const idx = Math.max(0, this.#view.harnesses.findIndex((h) => h.id === this.#view.selected));
      const next = this.#view.harnesses[(idx + intent.step + this.#view.harnesses.length) % this.#view.harnesses.length]!;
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
    // These streams emulate a TTY, even when Ink detects a CI runner.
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
    // Ink's input parser waits 20ms before flushing a trailing standalone ESC.
    await wait(28);
  } else {
    await new Promise<void>((r) => setImmediate(r));
  }
  if (flushRender) {
    await instance.waitUntilRenderFlush();
  }
}

// ============================================================================
// Pure keymap rules (B15, B17)
// ============================================================================

test("B15/B17: classifyKey respects focus isolation, release no-op, '?' gate, y/n gate, and sanitization", async () => {
  const keyArb: fc.Arbitrary<Key> = fc.record({
    upArrow: fc.boolean(),
    downArrow: fc.boolean(),
    leftArrow: fc.boolean(),
    rightArrow: fc.boolean(),
    pageDown: fc.boolean(),
    pageUp: fc.boolean(),
    home: fc.boolean(),
    end: fc.boolean(),
    return: fc.boolean(),
    escape: fc.boolean(),
    ctrl: fc.boolean(),
    shift: fc.boolean(),
    tab: fc.boolean(),
    backspace: fc.boolean(),
    delete: fc.boolean(),
    meta: fc.boolean(),
    super: fc.boolean(),
    hyper: fc.boolean(),
    capsLock: fc.boolean(),
    numLock: fc.boolean(),
    eventType: fc.constantFrom<"press" | "repeat" | "release">("press", "repeat", "release"),
  }, { requiredKeys: [
    "upArrow", "downArrow", "leftArrow", "rightArrow", "pageDown", "pageUp", "home", "end", "return", "escape",
    "ctrl", "shift", "tab", "backspace", "delete", "meta", "super", "hyper", "capsLock", "numLock",
  ] });

  const ctxArb: fc.Arbitrary<KeyContext> = fc.record({
    hasDialog: fc.boolean(),
    dialogKind: fc.constantFrom<Dialog["kind"] | undefined>("picker", "decision", "confirm", "help", undefined),
    dialogItemCount: fc.integer({ min: 0, max: 10 }),
    hasFilter: fc.boolean(),
    hasDetail: fc.boolean(),
    hasDraft: fc.boolean(),
  });

  const inputArb = fc.oneof(
    fc.constantFrom("a", "Z", "y", "Y", "n", "N", "j", "k", "?", "q", "c", "w", "u", "e", "\n", "\r", "\x1b[31mhi", "\x07", "中", "👍🏽"),
    fc.string({ maxLength: 6 }),
  );

  await fc.assert(
    fc.property(inputArb, keyArb, ctxArb, (input, key, ctx) => {
      const action = classifyKey(input, key, ctx);

      if (key.eventType === "release") {
        assert.equal(action.kind, "noop");
        return;
      }

      if ((key.super || key.hyper) && !(key.ctrl && input.toLowerCase() === "q")) {
        assert.equal(action.kind, "noop");
        return;
      }

      if (ctx.hasDialog) {
        assert.equal(action.kind.startsWith("composer_"), false);
        assert.equal(action.kind.startsWith("scroll_"), false);
        assert.ok(
          action.kind === "noop" || action.kind === "quit" || action.kind.startsWith("dialog_"),
          `dialog focus leaked action ${action.kind}`,
        );
        if (action.kind === "dialog_answer") {
          assert.equal(ctx.dialogKind, "decision");
          assert.equal(key.ctrl || key.meta || key.super || key.hyper, false);
          assert.ok(input.toLowerCase() === "y" || input.toLowerCase() === "n");
          // dialogKind is "decision" here, so only the empty-items form of help is left to rule out.
          const isHelp = (ctx.dialogItemCount === 0 && ctx.hasDetail);
          assert.equal(isHelp, false);
        }
      } else {
        assert.equal(action.kind.startsWith("dialog_"), false);
        if (input === "?" && !key.ctrl && !key.meta && !key.super && !key.hyper && !(key.ctrl && input.toLowerCase() === "q")) {
          // Only when no higher-priority key flags fire
          if (!key.escape && !key.tab && !key.return && !key.pageUp && !key.pageDown && !key.home && !key.end && !key.backspace && !key.delete && !key.leftArrow && !key.rightArrow && !key.upArrow && !key.downArrow) {
            assert.equal(action.kind, ctx.hasDraft ? "composer_insert" : "open_help");
          }
        }
      }

      if (action.kind === "composer_insert" || action.kind === "dialog_filter_append") {
        assert.equal(FORBIDDEN_VISIBLE_RE.test(action.text), false);
      }
    }),
    options(500),
  );

  assert.equal(classifyRawSequence("\x1bOP"), "f1");
  assert.equal(classifyRawSequence("\x1bOQ"), "f2");
  assert.equal(classifyRawSequence("\x1b[11~"), "f1");
  assert.equal(classifyRawSequence("\x1b[12~"), "f2");
  assert.equal(classifyRawSequence("hello"), null);
});

// ============================================================================
// B15: Chunking invariance + independent text-editor model + Lead 1
// ============================================================================

type EditorKey =
  | { kind: "char"; text: string; bytes: string }
  | { kind: "paste"; text: string; bytes: string }
  | { kind: "backspace"; bytes: string }
  | { kind: "delete"; bytes: string }
  | { kind: "left"; bytes: string }
  | { kind: "right"; bytes: string }
  | { kind: "wordLeft"; bytes: string }
  | { kind: "wordRight"; bytes: string }
  | { kind: "up"; bytes: string }
  | { kind: "down"; bytes: string }
  | { kind: "home"; bytes: string }
  | { kind: "end"; bytes: string }
  | { kind: "ctrlA"; bytes: string }
  | { kind: "ctrlE"; bytes: string }
  | { kind: "ctrlW"; bytes: string }
  | { kind: "ctrlU"; bytes: string }
  | { kind: "ctrlK"; bytes: string }
  | { kind: "ctrlJ"; bytes: string }
  | { kind: "enter"; bytes: string };

interface EditorModel {
  graphemes: string[];
  cursor: number;
  history: string[];
  historyIndex: number | null;
  draftStash: string;
  submitted: string[];
}

function createEditorModel(): EditorModel {
  return { graphemes: [], cursor: 0, history: [], historyIndex: null, draftStash: "", submitted: [] };
}

function stepEditorModel(m: EditorModel, k: EditorKey): void {
  const setDraft = (next: string[], nextCursor: number) => {
    m.graphemes = next;
    m.cursor = Math.max(0, Math.min(nextCursor, next.length));
    m.historyIndex = null;
  };

  switch (k.kind) {
    case "char": {
      if (k.text === "?" && m.graphemes.length === 0) return;
      const ins = toGraphemes(sanitizeControlText(k.text, { multiline: false }));
      if (ins.length === 0) return;
      setDraft([...m.graphemes.slice(0, m.cursor), ...ins, ...m.graphemes.slice(m.cursor)], m.cursor + ins.length);
      return;
    }
    case "paste": {
      const clean = sanitizeControlText(k.text, { multiline: true }).slice(0, 32_768);
      if (!clean) return;
      const ins = toGraphemes(clean);
      setDraft([...m.graphemes.slice(0, m.cursor), ...ins, ...m.graphemes.slice(m.cursor)], m.cursor + ins.length);
      return;
    }
    case "backspace":
      if (m.cursor === 0) return;
      setDraft([...m.graphemes.slice(0, m.cursor - 1), ...m.graphemes.slice(m.cursor)], m.cursor - 1);
      return;
    case "delete":
      if (m.cursor >= m.graphemes.length) return;
      setDraft([...m.graphemes.slice(0, m.cursor), ...m.graphemes.slice(m.cursor + 1)], m.cursor);
      return;
    case "left":
      m.cursor = Math.max(0, m.cursor - 1);
      return;
    case "right":
      m.cursor = Math.min(m.graphemes.length, m.cursor + 1);
      return;
    case "wordLeft": {
      let pos = m.cursor;
      while (pos > 0 && /\s/.test(m.graphemes[pos - 1]!)) pos--;
      while (pos > 0 && !/\s/.test(m.graphemes[pos - 1]!)) pos--;
      m.cursor = pos;
      return;
    }
    case "wordRight": {
      let pos = m.cursor;
      while (pos < m.graphemes.length && !/\s/.test(m.graphemes[pos]!)) pos++;
      while (pos < m.graphemes.length && /\s/.test(m.graphemes[pos]!)) pos++;
      m.cursor = pos;
      return;
    }
    case "home":
    case "ctrlA":
      m.cursor = findLineBoundary(m.graphemes, m.cursor, "start");
      return;
    case "end":
    case "ctrlE":
      m.cursor = findLineBoundary(m.graphemes, m.cursor, "end");
      return;
    case "ctrlW": {
      const res = deleteWordBackward(m.graphemes, m.cursor);
      setDraft(res.graphemes, res.cursor);
      return;
    }
    case "ctrlU": {
      const start = findLineBoundary(m.graphemes, m.cursor, "start");
      if (start === m.cursor) return;
      setDraft([...m.graphemes.slice(0, start), ...m.graphemes.slice(m.cursor)], start);
      return;
    }
    case "ctrlK": {
      const end = findLineBoundary(m.graphemes, m.cursor, "end");
      if (end === m.cursor) return;
      setDraft([...m.graphemes.slice(0, m.cursor), ...m.graphemes.slice(end)], m.cursor);
      return;
    }
    case "ctrlJ":
      setDraft([...m.graphemes.slice(0, m.cursor), "\n", ...m.graphemes.slice(m.cursor)], m.cursor + 1);
      return;
    case "up": {
      const moved = moveCursorVertical(m.graphemes, m.cursor, -1);
      if (moved !== null) { m.cursor = moved; return; }
      if (m.history.length === 0) return;
      if (m.historyIndex === null) {
        m.draftStash = m.graphemes.join("");
        m.historyIndex = m.history.length - 1;
      } else if (m.historyIndex > 0) {
        m.historyIndex--;
      } else {
        return;
      }
      const g = toGraphemes(m.history[m.historyIndex]!);
      m.graphemes = g;
      m.cursor = g.length;
      return;
    }
    case "down": {
      const moved = moveCursorVertical(m.graphemes, m.cursor, 1);
      if (moved !== null) { m.cursor = moved; return; }
      if (m.historyIndex === null) return;
      if (m.historyIndex < m.history.length - 1) {
        m.historyIndex++;
        const g = toGraphemes(m.history[m.historyIndex]!);
        m.graphemes = g;
        m.cursor = g.length;
      } else {
        m.historyIndex = null;
        const g = toGraphemes(m.draftStash);
        m.graphemes = g;
        m.cursor = g.length;
      }
      return;
    }
    case "enter": {
      const text = m.graphemes.join("");
      if (text.trim().length === 0) return;
      if (m.history[m.history.length - 1] !== text) {
        m.history.push(text);
        if (m.history.length > 50) m.history.shift();
      }
      m.historyIndex = null;
      m.draftStash = "";
      m.submitted.push(text);
      m.graphemes = [];
      m.cursor = 0;
      return;
    }
  }
}

const CHAR_KEYS: EditorKey[] = [
  "a", "b", "c", " ", "?", "中", "文", "👍🏽", "👨‍👩‍👧‍👦", "👩🏽‍🔬", "e\u0301",
].map((t) => ({ kind: "char", text: t, bytes: t }));

const PASTE_TEXTS = [
  "hello world",
  "line1\nline2",
  "中👍🏽👨‍👩‍👧‍👦",
  "a\x1b[31mred\x1b[0mb",
];

const EDITOR_KEY_ARB: fc.Arbitrary<EditorKey> = fc.oneof(
  { weight: 5, arbitrary: fc.constantFrom(...CHAR_KEYS) },
  { weight: 2, arbitrary: fc.constantFrom(...PASTE_TEXTS).map((t): EditorKey => ({ kind: "paste", text: t, bytes: `\x1b[200~${t}\x1b[201~` })) },
  { weight: 2, arbitrary: fc.constantFrom<EditorKey>({ kind: "backspace", bytes: "\x7f" }, { kind: "backspace", bytes: "\x08" }, { kind: "delete", bytes: "\x1b[3~" }) },
  { weight: 2, arbitrary: fc.constantFrom<EditorKey>(
    { kind: "left", bytes: "\x1b[D" }, { kind: "right", bytes: "\x1b[C" },
    { kind: "wordLeft", bytes: "\x1b[1;5D" }, { kind: "wordRight", bytes: "\x1b[1;5C" },
    { kind: "up", bytes: "\x1b[A" }, { kind: "down", bytes: "\x1b[B" },
    { kind: "home", bytes: "\x1b[H" }, { kind: "end", bytes: "\x1b[F" },
  ) },
  { weight: 3, arbitrary: fc.constantFrom<EditorKey>(
    { kind: "ctrlA", bytes: "\x01" }, { kind: "ctrlE", bytes: "\x05" },
    { kind: "ctrlW", bytes: "\x17" }, { kind: "ctrlU", bytes: "\x15" },
    { kind: "ctrlK", bytes: "\x0b" }, { kind: "ctrlJ", bytes: "\n" },
    { kind: "enter", bytes: "\r" },
  ) },
);

function groupByCuts(keys: readonly EditorKey[], cuts: readonly boolean[]): string[] {
  const chunks: string[] = [];
  let current = "";
  for (let i = 0; i < keys.length; i++) {
    current += keys[i]!.bytes;
    if (i === keys.length - 1 || cuts[i]) {
      chunks.push(current);
      current = "";
    }
  }
  return chunks;
}

test("B15: chunking invariance — merged chunks match one-key-at-a-time and editor model", async () => {
  const stats = { trailingEnter: 0, ctrlInChunk: 0, backspaceBeforeEnter: 0, unicode: 0, paste: 0 };

  await fc.assert(
    fc.asyncProperty(
      fc.array(EDITOR_KEY_ARB, { minLength: 1, maxLength: 16 }),
      fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }),
      async (keys, rawCuts) => {
        // Only cut around mid-sequence Enter if there are no following keys in that chunk
        // (unbracketed multiline "a\rb" is tested separately below).
        const cuts = rawCuts.map((c, i) => (keys[i]?.kind === "enter" ? true : c));
        const chunks = groupByCuts(keys, cuts);

        for (const ch of chunks) {
          if (ch.length > 1 && ch.endsWith("\r")) stats.trailingEnter++;
          if (/[^\x01-\x1f][\x01\x05\x0b\x15\x17\n]/.test(ch) || /[\x01\x05\x0b\x15\x17\n][^\x01-\x1f]/.test(ch)) {
            stats.ctrlInChunk++;
          }
          if (ch.includes("\x7f\r") || ch.includes("\x08\r")) stats.backspaceBeforeEnter++;
        }
        for (const k of keys) {
          if (k.kind === "char" && /[^\x00-\x7f]/.test(k.text)) stats.unicode++;
          if (k.kind === "paste") stats.paste++;
        }

        const model = createEditorModel();
        for (const k of keys) stepEditorModel(model, k);
        // Probe cursor position by inserting a sentinel at the end if draft isn't empty or even if it is
        const probe = "§";

        // 1. One key at a time
        const singleCtrl = new FakeController();
        const single = mountTerminal(singleCtrl);
        try {
          await single.instance.waitUntilRenderFlush();
          for (const k of keys) {
            await sendChunk(single.stdin, single.instance, k.bytes, false, false);
          }
          await sendChunk(single.stdin, single.instance, probe, false, true);
        } finally {
          single.instance.unmount();
        }

        // 2. Arbitrary chunking at key boundaries
        const chunkedCtrl = new FakeController();
        const chunked = mountTerminal(chunkedCtrl);
        try {
          await chunked.instance.waitUntilRenderFlush();
          for (const ch of chunks) {
            await sendChunk(chunked.stdin, chunked.instance, ch, false, false);
          }
          await sendChunk(chunked.stdin, chunked.instance, probe, false, true);
        } finally {
          chunked.instance.unmount();
        }

        const expectedWithProbe = [
          ...model.graphemes.slice(0, model.cursor),
          probe,
          ...model.graphemes.slice(model.cursor),
        ].join("");

        assert.deepEqual(singleCtrl.submitted, model.submitted, "single-key submitted differs from model");
        assert.equal(singleCtrl.getView().draft, expectedWithProbe, "single-key draft/cursor differs from model");
        assert.deepEqual(chunkedCtrl.submitted, singleCtrl.submitted, `chunked submitted differs for chunks=${JSON.stringify(chunks)}`);
        assert.equal(chunkedCtrl.getView().draft, singleCtrl.getView().draft, `chunked draft/cursor differs for chunks=${JSON.stringify(chunks)}`);
      },
    ),
    options<[EditorKey[], boolean[]]>(25, { examples: [[
      // Always covered: text, control keys, a paste, backspace and Enter merged into one chunk.
      [
        { kind: "char", text: "中", bytes: "中" }, { kind: "ctrlA", bytes: "\x01" },
        { kind: "paste", text: "line1\nline2", bytes: "\x1b[200~line1\nline2\x1b[201~" },
        { kind: "char", text: "a", bytes: "a" }, { kind: "backspace", bytes: "\x7f" }, { kind: "enter", bytes: "\r" },
      ],
      Array<boolean>(16).fill(false),
    ]] }),
  );

  assert.ok(stats.trailingEnter > 0 && stats.ctrlInChunk > 0 && stats.unicode > 0 && stats.paste > 0);
});

test("B15 (Lead 1): unbracketed multi-line chunk never auto-sends and preserves lines", async () => {
  const partArb = fc.constantFrom("a", "hello", "中", "👍🏽");
  await fc.assert(
    fc.asyncProperty(
      partArb,
      fc.constantFrom("\r", "\r\n"),
      partArb,
      fc.boolean(),
      async (left, sep, right, trailingCr) => {
        const chunk = `${left}${sep}${right}${trailingCr ? "\r" : ""}`;
        const ctrl = new FakeController();
        const { stdin, instance } = mountTerminal(ctrl);
        try {
          await instance.waitUntilRenderFlush();
          await sendChunk(stdin, instance, chunk);
        } finally {
          instance.unmount();
        }
        assert.deepEqual(ctrl.submitted, [], `unbracketed multiline chunk ${JSON.stringify(chunk)} auto-sent!`);
        assert.equal(ctrl.getView().draft, `${left}\n${right}`);
      },
    ),
    options(20),
  );
});

test("B15 (Lead 1): an unbracketed paste split over several reads never auto-sends either", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("a", "hello", "中", "?", ""), { minLength: 1, maxLength: 5 }),
      fc.constantFrom("\r", "\r\n"),
      fc.array(fc.nat({ max: 40 }), { maxLength: 4 }),
      async (rest, sep, rawCuts) => {
        // Once the first read shows two lines, every later read belongs to the same paste.
        const head = `one${sep}two`;
        const tail = rest.map((line) => sep + line).join("") + `${sep}end${sep}`;
        const cuts = [...new Set(rawCuts.map((c) => c % tail.length))].sort((x, y) => x - y);
        const ctrl = new FakeController();
        const { stdin, instance } = mountTerminal(ctrl);
        try {
          await instance.waitUntilRenderFlush();
          let from = 0;
          await sendChunk(stdin, instance, head, false, false);
          for (const cut of [...cuts, tail.length]) {
            if (cut > from) await sendChunk(stdin, instance, tail.slice(from, cut), false, false);
            from = Math.max(from, cut);
          }
          await instance.waitUntilRenderFlush();
        } finally {
          instance.unmount();
        }
        assert.deepEqual(ctrl.submitted, []);
        assert.equal(ctrl.getView().draft, ["one", "two", ...rest, "end"].join("\n"));
      },
    ),
    options(20),
  );
});

test("B15: the rest of a merged chunk follows a focus or thread change safely", async () => {
  const confirm: Dialog = { kind: "confirm", title: "Switch harness?", focus: 1, items: [{ id: "cancel", label: "Cancel" }, { id: "send", label: "Send" }] };
  const run = async (ctrl: FakeController, chunk: string): Promise<void> => {
    const { stdin, instance } = mountTerminal(ctrl);
    try {
      await instance.waitUntilRenderFlush();
      await sendChunk(stdin, instance, chunk);
    } finally {
      instance.unmount();
    }
  };
  const on = (type: Intent["type"], patch: Partial<View>): FakeController => {
    const ctrl = new FakeController({ draft: "old" });
    const act = ctrl.act;
    ctrl.act = (intent) => {
      act(intent);
      if (intent.type === type) ctrl.setView(patch);
    };
    return ctrl;
  };

  // A second Enter must not answer a confirmation that the first one just opened.
  const twice = on("submit", { dialog: confirm });
  await run(twice, "x\r\r");
  assert.deepEqual(twice.submitted, ["oldx"]);
  assert.equal(twice.intents.some((i) => i.type === "choose"), false);

  // Text after ^N goes into the new thread's draft, without the old thread's text.
  const fresh = on("new", { draft: "", thread: "new thread", lines: [] });
  await run(fresh, "\x0eabc");
  assert.equal(fresh.getView().draft, "abc");

  // Merged text never answers a question, even when it ends in Enter.
  for (const chunk of ["yes\r", "y\r", "no\rmaybe\r", "yy"]) {
    for (const kind of ["confirm", "decision"] as const) {
      const ctrl = new FakeController({ dialog: { ...confirm, kind, items: [{ id: "decline", label: "Decline" }, { id: "allow", label: "Allow" }] } });
      await run(ctrl, chunk);
      assert.deepEqual(ctrl.intents, [], `${JSON.stringify(chunk)} acted on a ${kind} dialog`);
    }
  }

  // Tab and Enter merged: switch harness, then send.
  const tab = new FakeController({ draft: "go" });
  await run(tab, "\t\r");
  assert.deepEqual(tab.intents, [{ type: "cycle", step: 1 }, { type: "submit" }]);
});

// ============================================================================
// B16: Prompt history + thread switching (including equal drafts)
// ============================================================================

class MultiThreadController implements Controller {
  #threads: Map<string, { title: string; draft: string; lines: View["lines"] }> = new Map();
  #activeId = "t1";
  #listeners = new Set<() => void>();
  #quitListeners = new Set<() => void>();
  #base: View;

  constructor(initialDrafts: Record<string, string>, sameTitles: boolean) {
    for (const [id, draft] of Object.entries(initialDrafts)) {
      this.#threads.set(id, { title: sameTitles ? "new thread" : `thread-${id}`, draft, lines: [{ role: "user", text: `first prompt of ${id}` }] });
    }
    const { title, draft, lines } = this.#threads.get(this.#activeId)!;
    this.#base = makeView({ draftKey: this.#activeId, thread: title, draft, lines });
  }

  getView = (): View => this.#base;

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };

  #emit(): void {
    const cur = this.#threads.get(this.#activeId)!;
    this.#base = { ...this.#base, draftKey: this.#activeId, thread: cur.title, draft: cur.draft, lines: cur.lines };
    for (const l of [...this.#listeners]) l();
  }

  act = (intent: Intent): void => {
    if (intent.type === "draft") {
      this.#threads.get(this.#activeId)!.draft = intent.text;
      this.#emit();
    } else if (intent.type === "submit") {
      const cur = this.#threads.get(this.#activeId)!;
      if (cur.draft.trim().length > 0) {
        cur.draft = "";
        this.#emit();
      }
    } else if (intent.type === "threads") {
      const items = [...this.#threads].map(([id, t]) => ({ id, label: t.title }));
      this.#base = { ...this.#base, dialog: { kind: "picker", title: "Threads", items } };
      this.#emit();
    } else if (intent.type === "choose" && this.#base.dialog) {
      const { dialog: _closed, ...rest } = this.#base;
      this.#base = rest;
      this.switchThread(intent.id);
    } else if (intent.type === "quit") {
      for (const l of [...this.#quitListeners]) l();
    }
  };

  switchThread(id: string): void {
    this.#activeId = id;
    this.#emit();
  }

  draftOf(id: string): string {
    return this.#threads.get(id)!.draft;
  }

  activeId(): string {
    return this.#activeId;
  }

  onQuit = (l: () => void): (() => void) => {
    this.#quitListeners.add(l);
    return () => this.#quitListeners.delete(l);
  };

  dispose = (): void => {
    this.#listeners.clear();
    this.#quitListeners.clear();
  };
}

type HistoryOp =
  | { kind: "replace"; text: string }
  | { kind: "type"; text: string }
  | { kind: "submit" }
  | { kind: "up" }
  | { kind: "down" }
  | { kind: "switch"; target: "t1" | "t2" | "t3"; preferEqual: boolean; external: boolean };

interface Browse { index: number; stash: string }

test("B16: history browsing and thread switches never overwrite another thread's draft; Down restores own unsent draft", async () => {
  let equalDraftSwitches = 0;
  let browsedEqualDraftSwitches = 0;

  const opArb: fc.Arbitrary<HistoryOp> = fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom("shared", "alpha", "beta").map((text): HistoryOp => ({ kind: "replace", text })) },
    { weight: 2, arbitrary: fc.constantFrom("shared", "x", "y").map((text): HistoryOp => ({ kind: "type", text })) },
    { weight: 3, arbitrary: fc.constant<HistoryOp>({ kind: "submit" }) },
    { weight: 4, arbitrary: fc.constant<HistoryOp>({ kind: "up" }) },
    { weight: 4, arbitrary: fc.constant<HistoryOp>({ kind: "down" }) },
    { weight: 4, arbitrary: fc.record({
      kind: fc.constant<"switch">("switch"),
      target: fc.constantFrom<"t1" | "t2" | "t3">("t1", "t2", "t3"),
      preferEqual: fc.boolean(),
      external: fc.boolean(),
    }) },
  );

  await fc.assert(
    fc.asyncProperty(
      fc.record({
        t1: fc.constantFrom("shared", "shared", "draft-1", ""),
        t2: fc.constantFrom("shared", "shared", "draft-2", ""),
        t3: fc.constantFrom("shared", "draft-3", ""),
      }),
      fc.boolean(),
      fc.array(opArb, { minLength: 5, maxLength: 18 }),
      async (initDrafts, sameTitles, ops) => {
        const ctrl = new MultiThreadController(initDrafts, sameTitles);
        const { stdin, instance } = mountTerminal(ctrl);
        // Independent model: every draft plus the history browse state of the open thread.
        const drafts: Record<string, string> = { ...initDrafts };
        const history: string[] = [];
        let browse = null as Browse | null;
        let openThread = "t1";

        try {
          await instance.waitUntilRenderFlush();

          for (const op of ops) {
            if (op.kind === "switch") {
              const curDraft = drafts[openThread]!;
              let target: string = op.target;
              if (op.preferEqual) {
                target = ["t1", "t2", "t3"].find((id) => id !== openThread && drafts[id] === curDraft) ?? target;
              }
              const equal = target !== openThread && drafts[target] === curDraft;
              if (equal) {
                equalDraftSwitches++;
                if (browse) browsedEqualDraftSwitches++;
              }
              if (op.external) {
                ctrl.switchThread(target);
                await instance.waitUntilRenderFlush();
              } else {
                // The way a user switches: ^B, move to the thread, Enter.
                await sendChunk(stdin, instance, "\x02");
                for (let i = 0; i < Number(target.slice(1)) - 1; i++) await sendChunk(stdin, instance, "\x1b[B");
                await sendChunk(stdin, instance, "\r");
                assert.equal(ctrl.activeId(), target);
              }
              if (target !== openThread) browse = null;
              openThread = target;
            } else if (op.kind === "replace") {
              await sendChunk(stdin, instance, "\x15", false, false);
              await sendChunk(stdin, instance, op.text);
              drafts[openThread] = op.text;
              browse = null;
            } else if (op.kind === "type") {
              await sendChunk(stdin, instance, op.text);
              drafts[openThread] += op.text;
              browse = null;
            } else if (op.kind === "submit") {
              await sendChunk(stdin, instance, "\r");
              const text = drafts[openThread]!;
              if (text) {
                if (history.at(-1) !== text) history.push(text);
                drafts[openThread] = "";
                browse = null;
              }
            } else if (op.kind === "up") {
              await sendChunk(stdin, instance, "\x1b[A");
              if (history.length > 0) {
                browse = browse
                  ? { ...browse, index: Math.max(0, browse.index - 1) }
                  : { index: history.length - 1, stash: drafts[openThread]! };
                drafts[openThread] = history[browse.index]!;
              }
            } else if (op.kind === "down") {
              await sendChunk(stdin, instance, "\x1b[B");
              if (browse && browse.index < history.length - 1) {
                browse = { ...browse, index: browse.index + 1 };
                drafts[openThread] = history[browse.index]!;
              } else if (browse) {
                drafts[openThread] = browse.stash;
                browse = null;
              }
            }

            // Every thread, the open one included, holds exactly its own text.
            for (const tid of ["t1", "t2", "t3"]) {
              assert.equal(ctrl.draftOf(tid), drafts[tid], `thread ${tid} draft wrong after ${JSON.stringify(op)} with ${openThread} open`);
            }
          }

          // Fresh unsent draft in current thread: Up then Down restores that exact unsent draft.
          await sendChunk(stdin, instance, "\x15", false, false); // Ctrl+U clear line
          await sendChunk(stdin, instance, "unsent-own");
          const beforeBrowse = ctrl.draftOf(openThread);
          assert.equal(beforeBrowse, "unsent-own");
          await sendChunk(stdin, instance, "\x1b[A"); // Up
          await sendChunk(stdin, instance, "\x1b[B"); // Down past newest
          assert.equal(ctrl.draftOf(openThread), beforeBrowse);
        } finally {
          instance.unmount();
        }
      },
    ),
    options<[Record<"t1" | "t2" | "t3", string>, boolean, HistoryOp[]]>(25, { examples: [[
      // Always covered: browse from an unsent draft, then open a thread whose draft equals the history entry.
      { t1: "shared", t2: "shared", t3: "" },
      true,
      [
        { kind: "submit" }, { kind: "type", text: "x" }, { kind: "up" },
        { kind: "switch", target: "t2", preferEqual: true, external: false }, { kind: "down" },
        { kind: "type", text: "z" }, { kind: "up" },
        { kind: "switch", target: "t1", preferEqual: true, external: true }, { kind: "down" },
      ],
    ]] }),
  );

  assert.ok(equalDraftSwitches > 0, "expected equal-draft thread switches to be exercised");
  assert.ok(browsedEqualDraftSwitches > 0, "expected equal-draft switches while browsing history");
});

// ============================================================================
// B17: Dialog focus isolation & Enter chooses visibly highlighted item
// ============================================================================

const DIALOG_LEAK_INPUTS = [
  "a", "y", "n", "Y", "N", "?", " ",
  "\x7f", "\x1b[3~",
  "\x01", "\x05", "\x17", "\x15", "\x0b", "\n",
  "\x02", "\x10", "\x0e", "\x12",
  "\x1bOP", "\x1bOQ",
  "\t", "\x1b[Z",
  "\x1b[A", "\x1b[B", "\x1b[C", "\x1b[D",
  "\x1b[5~", "\x1b[6~", "\x1b[H", "\x1b[F",
  "\x1b[200~y\x1b[201~",
  "\x1b[200~n\x1b[201~",
  "\x1b[200~allow\x1b[201~",
  "\x1b[200~hello\r\x1b[201~",
  "y\r",
] as const;

test("B17: open dialog blocks draft/submit/stop/globals, ignores paste approvals, gates y/n on decision", async () => {
  const dialogs: Dialog[] = [
    {
      kind: "decision",
      title: "Allow tool?",
      detail: "Run command",
      items: [
        { id: "dismiss", label: "Dismiss" },
        { id: "decline", label: "Decline" },
        { id: "allow", label: "Allow" },
      ],
    },
    {
      kind: "decision",
      title: "Approve only?",
      detail: "No decline option",
      items: [
        { id: "dismiss", label: "Dismiss" },
        { id: "allow", label: "Allow" },
      ],
    },
    {
      kind: "confirm",
      title: "Confirm switch?",
      detail: "Codex -> Claude",
      items: [
        { id: "cancel", label: "Cancel" },
        { id: "send", label: "Send anyway" },
      ],
    },
    {
      kind: "picker",
      title: "Choose action",
      items: [
        { id: "a1", label: "Action One" },
        { id: "a2", label: "Yes Option" },
        { id: "a3", label: "No Option" },
        { id: "a4", label: "Action Four" },
      ],
    },
    {
      kind: "help",
      title: "Help",
      detail: "Line 1\nLine 2\nLine 3",
      items: [],
    },
  ];

  const leakedForbiddenIntents = new Set(["draft", "submit", "stop", "cycle", "threads", "actions", "new", "requests", "help"]);

  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...dialogs),
      fc.boolean(),
      fc.array(fc.constantFrom(...DIALOG_LEAK_INPUTS, "\x1b", "\x03"), { minLength: 3, maxLength: 14 }),
      async (dialog, busy, seq) => {
        const ctrl = new FakeController({ draft: "keep-draft", busy, dialog });
        const { stdin, instance } = mountTerminal(ctrl);
        try {
          await instance.waitUntilRenderFlush();
          for (const bytes of seq) {
            if (!ctrl.getView().dialog) {
              // Reopen to keep testing dialog isolation across the whole sequence
              ctrl.setView({ dialog });
              await instance.waitUntilRenderFlush();
            }
            const beforeLen = ctrl.intents.length;
            await sendChunk(stdin, instance, bytes, bytes === "\x1b");
            const emitted = ctrl.intents.slice(beforeLen);

            for (const intent of emitted) {
              assert.equal(
                leakedForbiddenIntents.has(intent.type),
                false,
                `dialog leaked intent ${JSON.stringify(intent)} on ${JSON.stringify(bytes)} (kind=${dialog.kind}, busy=${busy})`,
              );
              if (intent.type === "choose") {
                // Pasted text must never choose/answer
                assert.equal(bytes.startsWith("\x1b[200~"), false, `paste ${JSON.stringify(bytes)} triggered choose`);
                // The same without paste markers; in a picker it is quick typing in the filter, then Enter.
                if (bytes === "y\r") assert.equal(dialog.kind, "picker", "pasted y and Enter answered a question");
                if (bytes === "y" || bytes === "Y") {
                  assert.equal(dialog.kind, "decision");
                  assert.ok(dialog.items.some((i) => i.id === "allow"));
                  assert.equal(intent.id, "allow");
                }
                if (bytes === "n" || bytes === "N") {
                  assert.equal(dialog.kind, "decision");
                  assert.ok(dialog.items.some((i) => i.id === "decline"));
                  assert.equal(intent.id, "decline");
                }
              }
            }
            assert.equal(ctrl.getView().draft, "keep-draft");
          }
        } finally {
          instance.unmount();
        }
      },
    ),
    // Every input on every dialog, every time; the random sequences add orders nobody thought of.
    options<[Dialog, boolean, string[]]>(25, {
      examples: dialogs.map((dialog, i): [Dialog, boolean, string[]] => [dialog, i % 2 === 0, [...DIALOG_LEAK_INPUTS, "\x1b", "\x03"]]),
    }),
  );
});

test("B17: Enter chooses the item visibly highlighted after filtering and movement", async () => {
  const items = [
    { id: "id-0", label: "Alpha alpha", hint: "h0" },
    { id: "id-1", label: "Beta alpha", hint: "h1" },
    { id: "id-2", label: "Gamma beta", hint: "h2" },
    { id: "id-3", label: "Delta gamma", hint: "h3" },
    { id: "id-4", label: "Epsilon zzz", hint: "h4" },
  ];

  const moveArb = fc.constantFrom("a", "b", "g", "z", "q", "\x7f", "\x1b[B", "\x1b[A", "\t", "\x1b[Z", "\x1b[5~", "\x1b[6~", "\x1b[H", "\x1b[F");

  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 6 }),
      fc.array(moveArb, { minLength: 1, maxLength: 12 }),
      async (focus, ops) => {
        const dialog: Dialog = { kind: "picker", title: "PickItem", focus, items };
        const ctrl = new FakeController({ draft: "keep", dialog });
        const { stdin, stdout, instance } = mountTerminal(ctrl, { columns: 80, rows: 20 });
        try {
          await instance.waitUntilRenderFlush();
          let lastFrame = stdout.latest();
          stdout.chunks.length = 0;

          for (const op of ops) {
            await sendChunk(stdin, instance, op);
            if (stdout.chunks.length > 0) {
              const next = stdout.latest();
              if (next.trim().length > 0) lastFrame = next;
              stdout.chunks.length = 0;
            }
          }
          // Extract the final frame starting from the last title header
          const titleIdx = lastFrame.lastIndexOf("▸ PickItem");
          const rendered = titleIdx >= 0 ? lastFrame.slice(titleIdx) : lastFrame;
          // Find item line marked with "▸ " (excluding the title "▸ PickItem")
          const itemMatches = rendered
            .split("\n")
            .map((l) => l.trim())
            .filter((l) => l.startsWith("▸ ") && !l.startsWith("▸ PickItem"));

          const beforeLen = ctrl.intents.length;
          await sendChunk(stdin, instance, "\r");
          const chooseIntents = ctrl.intents.slice(beforeLen).filter((i) => i.type === "choose");

          if (rendered.includes("No matching items")) {
            assert.equal(itemMatches.length, 0);
            assert.equal(chooseIntents.length, 0);
          } else {
            assert.ok(itemMatches.length >= 1, `expected highlighted item in frame:\n${rendered}`);
            const highlightedLine = itemMatches[itemMatches.length - 1]!;
            const matchedItem = items.find((it) => highlightedLine.includes(it.label));
            assert.ok(matchedItem, `could not match highlighted line ${JSON.stringify(highlightedLine)}`);
            assert.deepEqual(chooseIntents, [{ type: "choose", id: matchedItem.id }]);
          }
          assert.equal(ctrl.getView().draft, "keep");
        } finally {
          instance.unmount();
        }
      },
    ),
    options<[number, string[]]>(25, { examples: [[0, ["g"]], [0, ["b", "\x1b[B"]], [6, ["z", "z", "z", "\x7f"]]] }),
  );
});

// ============================================================================
// B18: Terminal cleanup on quit/unmount
// ============================================================================

test("B18: raw mode, cursor visibility, bracketed paste, and alt screen are restored after any key sequence + quit/unmount", async () => {
  const keyArb = fc.constantFrom(
    "hello", "\x1b[D", "\x1b[200~pasted\x1b[201~", "\x1b", "\x1b[200~unclosed", "\x03", "\t", "\r",
  );

  await fc.assert(
    fc.asyncProperty(
      fc.array(keyArb, { minLength: 0, maxLength: 8 }),
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom<"ctrlQ" | "doubleCtrlC" | "unmount">("ctrlQ", "doubleCtrlC", "unmount"),
      async (keys, busy, alternateScreen, exitMethod) => {
        const ctrl = new FakeController({ busy });
        const { stdin, stdout, instance } = mountTerminal(ctrl, {
          interactive: true,
          alternateScreen,
        });
        const offQuit = ctrl.onQuit(() => instance.unmount());

        try {
          await instance.waitUntilRenderFlush();
          assert.equal(stdin.rawMode, true, "rawMode should be enabled while mounted");

          for (const k of keys) {
            await sendChunk(stdin, instance, k, k === "\x1b");
          }

          // Until its end marker arrives, a paste owns every byte (Ink holds them back), so a quit key
          // only counts after it. Unmounting with the paste still open stays covered.
          const typed = keys.join("");
          if (exitMethod !== "unmount" && typed.lastIndexOf("\x1b[200~") > typed.lastIndexOf("\x1b[201~")) {
            await sendChunk(stdin, instance, "\x1b[201~");
          }
          if (exitMethod === "ctrlQ") {
            await sendChunk(stdin, instance, "\x11");
            await waitFor(() => !stdin.rawMode);
          } else if (exitMethod === "doubleCtrlC") {
            if (ctrl.getView().busy) {
              ctrl.setView({ busy: false });
              await instance.waitUntilRenderFlush();
            }
            // If a prior standalone ESC left quitArmed or not, ensure fresh idle Ctrl+C pair
            await sendChunk(stdin, instance, "\x03");
            if (stdin.rawMode) {
              await sendChunk(stdin, instance, "\x03");
            }
            await waitFor(() => !stdin.rawMode);
          } else {
            instance.unmount();
            await waitFor(() => !stdin.rawMode);
          }
          // Checked first: waiting for an exit that never comes would hang instead of failing.
          assert.equal(stdin.rawMode, false, `${exitMethod} did not quit`);
          await instance.waitUntilExit();
        } finally {
          offQuit();
          instance.unmount();
        }

        assert.equal(stdin.rawMode, false, "rawMode left enabled after exit");
        const rawOut = stdout.raw();

        const bpEnable = rawOut.lastIndexOf("\x1b[?2004h");
        const bpDisable = rawOut.lastIndexOf("\x1b[?2004l");
        assert.ok(bpEnable >= 0, "bracketed paste should have been enabled");
        assert.ok(bpDisable > bpEnable, "bracketed paste was not disabled after last enable");

        const cursorHide = rawOut.lastIndexOf("\x1b[?25l");
        const cursorShow = rawOut.lastIndexOf("\x1b[?25h");
        assert.ok(cursorShow >= 0, "cursor visibility show sequence was not written on exit");
        if (alternateScreen || cursorHide >= 0) {
          assert.ok(cursorHide >= 0, "cursor should have been hidden on alternate screen");
          assert.ok(cursorShow > cursorHide, "cursor visibility was not restored after last hide");
        }

        if (alternateScreen) {
          const altEnter = rawOut.lastIndexOf("\x1b[?1049h");
          const altExit = rawOut.lastIndexOf("\x1b[?1049l");
          assert.ok(altEnter >= 0, "alternate screen should have been entered");
          assert.ok(altExit > altEnter, "alternate screen was not exited");
        }
      },
    ),
    options<[string[], boolean, boolean, "ctrlQ" | "doubleCtrlC" | "unmount"]>(20, {
      examples: [
        [["hello"], false, true, "ctrlQ"],
        [["\x1b[200~unclosed"], true, true, "ctrlQ"],
        [["\x1b"], false, true, "doubleCtrlC"],
        [["\x1b[200~unclosed"], true, true, "unmount"],
        [[], false, false, "ctrlQ"],
      ],
    }),
  );
});
