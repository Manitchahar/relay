import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createElement } from "react";
import { render, renderToString } from "ink";
import type { Controller, Intent, View } from "../src/api.ts";
import { Terminal } from "../src/ui/index.tsx";
import { buildTranscriptRows } from "../src/ui/layout.ts";
import { renderMarkdown } from "../src/ui/markdown.ts";
import { displayWidth, sanitizeControlText, toGraphemes, wrapComposerLines } from "../src/ui/text.ts";
import { classifyKey } from "../src/ui/keymap.ts";

const ANSI_STRIP_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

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
      {
        role: "assistant",
        label: "Codex",
        text: "Updated grapheme segmentation and control sanitization cleanly.",
      },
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
    } else if (intent.type === "cycle" && this.#view.harnesses.length > 0) {
      const idx = Math.max(
        0,
        this.#view.harnesses.findIndex((h) => h.id === this.#view.selected),
      );
      const next =
        this.#view.harnesses[
          (idx + intent.step + this.#view.harnesses.length) % this.#view.harnesses.length
        ]!;
      this.setView({ selected: next.id });
    } else if (intent.type === "back" && this.#view.dialog) {
      this.setView({ dialog: undefined });
    } else if (intent.type === "quit") {
      for (const l of this.#quitListeners) l();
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
    for (const l of this.#listeners) l();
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

  write(chunk: string | Uint8Array): boolean {
    this.chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }

  resize(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
    this.emit("resize");
  }

  latest(): string {
    return stripAnsi(this.chunks.join(""));
  }
}

const flush = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test("renderToString fits 46x12, 80x24, 120x36 and tiny 34x8 without overflow", () => {
  const sizes: [number, number][] = [
    [46, 12],
    [80, 24],
    [120, 36],
    [34, 8],
  ];
  const controller = new FakeController({ draft: "inspect diffs" });

  for (const [cols, rows] of sizes) {
    const out = renderToString(
      createElement(Terminal, { controller, columns: cols, rows }),
      { columns: cols },
    );
    const plain = stripAnsi(out);
    const lines = plain.split("\n");
    assert.ok(lines.length <= rows, `${cols}x${rows} rendered ${lines.length} > ${rows} rows`);
    for (const line of lines) {
      assert.ok(
        displayWidth(line) <= cols,
        `${cols}x${rows} line exceeded ${cols} cols (${displayWidth(line)}): ${JSON.stringify(line)}`,
      );
    }
    assert.match(plain, /❯❯▂/);
    assert.match(plain, /\[Codex\]/);
    assert.match(plain, /inspect diffs/);
  }
});

test("honors NO_COLOR while keeping bracketed active harness and speaker labels", () => {
  const prev = process.env.NO_COLOR;
  process.env.NO_COLOR = "1";
  try {
    const controller = new FakeController();
    const out = renderToString(
      createElement(Terminal, { controller, columns: 80, rows: 24 }),
      { columns: 80 },
    );
    assert.equal(/\x1b\[[0-9;]*m/.test(out), false, "expected no SGR color codes with NO_COLOR=1");
    assert.match(out, /\[Codex\]/);
    assert.match(out, /you/);
    assert.match(out, /Codex/);
  } finally {
    if (prev === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prev;
  }
});

test("long prompts and multiline drafts remain bounded inside composer viewport", () => {
  const longPrompt = Array.from({ length: 12 }, (_, i) => `line-${i}-word-segment`).join(" ");
  const controller = new FakeController({ draft: longPrompt });

  for (const [cols, rows] of [
    [46, 12],
    [80, 24],
  ] as const) {
    const out = stripAnsi(
      renderToString(createElement(Terminal, { controller, columns: cols, rows }), {
        columns: cols,
      }),
    );
    const lines = out.split("\n");
    assert.ok(lines.length <= rows, `${cols}x${rows} overflowed rows: ${lines.length}`);
    for (const line of lines) {
      assert.ok(displayWidth(line) <= cols);
    }
    assert.match(out, /line-11-word-segment/);
  }
});

test("sanitizes ANSI, OSC, C0/C1, and BiDi control text from untrusted server content", () => {
  const evil = "\x1b[31mred\x1b[0m \x1b]0;evil\x07\x07\x9b2J\u202espoof\rhello";
  assert.equal(sanitizeControlText(evil, { multiline: false }), "red spoof hello");

  const controller = new FakeController({
    project: "proj\x1b[31m-x",
    thread: "thr\x07ead",
    notice: "warn\x1b]2;pwn\x07ing",
    lines: [{ role: "assistant", label: "Codex\x07", text: evil }],
  });
  const out = renderToString(
    createElement(Terminal, { controller, columns: 80, rows: 24 }),
    { columns: 80 },
  );
  assert.equal(out.includes("\x1b[31m"), false);
  assert.equal(out.includes("\x1b]0;"), false);
  assert.equal(out.includes("\x07"), false);
  assert.equal(out.includes("\x9b"), false);
  assert.equal(out.includes("\u202e"), false);
  assert.match(stripAnsi(out), /red spoof/);
});

test("handles Unicode (CJK, combining marks, multi-codepoint emoji) within column width", () => {
  const text = "测试 👨‍👩‍👧‍👦 café e\u0301 👍🏽 wide alignment check";
  const controller = new FakeController({
    lines: [{ role: "user", text }],
    draft: "你好 👨‍👩‍👧‍👦",
  });

  for (const cols of [46, 80] as const) {
    const rows = cols === 46 ? 12 : 24;
    const out = stripAnsi(
      renderToString(createElement(Terminal, { controller, columns: cols, rows }), {
        columns: cols,
      }),
    );
    for (const line of out.split("\n")) {
      assert.ok(displayWidth(line) <= cols, `Unicode line exceeded ${cols}: ${line}`);
    }
    assert.match(out, /👨‍👩‍👧‍👦/);
    assert.match(out, /你好/);
  }
  assert.equal(toGraphemes("a👨‍👩‍👧‍👦b").length, 3);
});

test("dialog renders compactly at 46x12 and caps long details", () => {
  const controller = new FakeController({
    dialog: {
      title: "Approve edit",
      detail: Array.from({ length: 10 }, (_, i) => `diff hunk line ${i} +added -removed`).join("\n"),
      items: [
        { id: "allow", label: "Allow once", hint: "workspace write" },
        { id: "deny", label: "Deny", hint: "keep pending" },
      ],
    },
  });

  const out = stripAnsi(
    renderToString(createElement(Terminal, { controller, columns: 46, rows: 12 }), {
      columns: 46,
    }),
  );
  const lines = out.split("\n");
  assert.ok(lines.length <= 12);
  assert.match(out, /Approve edit/);
  assert.match(out, /▸ Allow once/);
  assert.match(out, /Deny/);
});

test("interactive: Tab harness switch keeps draft, Enter submits, Ctrl+J adds newline", async () => {
  const controller = new FakeController();
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });

  try {
    await flush();
    stdin.write("hello");
    await flush();
    assert.equal(controller.getView().draft, "hello");

    // Tab cycles harness without sending or wiping draft.
    stdin.write("\t");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "cycle", step: 1 });
    assert.equal(controller.getView().selected, "claude");
    assert.equal(controller.getView().draft, "hello");

    // Shift+Tab cycles backward.
    stdin.write("\x1b[Z");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "cycle", step: -1 });
    assert.equal(controller.getView().selected, "codex");

    // Ctrl+J inserts newline without submitting.
    stdin.write("\n");
    await flush();
    stdin.write("world");
    await flush();
    assert.equal(controller.getView().draft, "hello\nworld");
    assert.equal(controller.intents.some((i) => i.type === "submit"), false);

    // Enter submits.
    stdin.write("\r");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "submit" });
  } finally {
    instance.unmount();
  }
});

test("interactive: grapheme cursor editing, F2/Ctrl+B/Ctrl+P/Ctrl+Q, and bracketed paste", async () => {
  const controller = new FakeController();
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });

  try {
    await flush();
    // Bracketed paste with ANSI & embedded newline stays literal and sanitized.
    stdin.write("\x1b[200~a\x1b[31m👨‍👩‍👧‍👦\nb\x1b[201~");
    await flush();
    assert.equal(controller.getView().draft, "a👨‍👩‍👧‍👦\nb");
    assert.equal(controller.intents.some((i) => i.type === "submit"), false);

    // Move left past 'b' and '\n', then Backspace deletes whole emoji grapheme.
    stdin.write("\x1b[D"); // Left
    stdin.write("\x1b[D"); // Left
    stdin.write("\x7f"); // Backspace
    await flush();
    assert.equal(controller.getView().draft, "a\nb");

    // Ctrl+B opens threads; Ctrl+P opens actions; Ctrl+Q quits.
    stdin.write("\x02");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "threads" });

    stdin.write("\x10");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "actions" });

    stdin.write("\x11");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "quit" });
  } finally {
    instance.unmount();
  }
});

test("interactive: dialog captures focus, filters, highlights, chooses, and cancels safely", async () => {
  const controller = new FakeController({
    draft: "untouched",
    dialog: {
      title: "Switch thread",
      items: [
        { id: "t1", label: "Alpha thread", hint: "Codex" },
        { id: "t2", label: "Beta parser", hint: "Claude" },
        { id: "t3", label: "Gamma tests", hint: "Copilot" },
        { id: "t4", label: "Delta build", hint: "Codex" },
      ],
    },
  });
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });

  try {
    await flush();
    // Tab inside dialog moves highlight instead of cycling harness.
    stdin.write("\t");
    await flush();
    assert.equal(controller.intents.some((i) => i.type === "cycle"), false);
    assert.match(stdout.latest(), /▸ Beta parser/);

    // Typing filters dialog instead of editing composer draft.
    stdin.write("gam");
    await flush();
    assert.equal(controller.getView().draft, "untouched");
    assert.match(stdout.latest(), /▸ Gamma tests/);

    // First Esc clears filter without dismissing dialog.
    stdin.write("\x1b");
    await flush();
    assert.notEqual(controller.getView().dialog, undefined);

    // Second Esc sends back intent and closes dialog.
    stdin.write("\x1b");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "back" });
    assert.equal(controller.getView().dialog, undefined);

    // Reopen and choose highlighted item with Down + Enter.
    controller.setView({
      dialog: {
        title: "Switch thread",
        items: [
          { id: "t1", label: "Alpha" },
          { id: "t2", label: "Beta" },
        ],
      },
    });
    await flush();
    stdin.write("\x1b[B"); // Down
    await flush();
    stdin.write("\r"); // Enter
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "choose", id: "t2" });
  } finally {
    instance.unmount();
  }
});

test("interactive: scroll PgUp/PgDn/Esc and live stdout resize 80x24 -> 46x12", async () => {
  const manyLines = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    text: `Turn message number ${i}`,
  }));
  const controller = new FakeController({ lines: manyLines });
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });

  try {
    await flush();
    assert.match(stdout.latest(), /Turn message number 29/);

    // PgUp scrolls up and surfaces offset indicator.
    stdin.write("\x1b[5~");
    await flush();
    assert.match(stdout.latest(), /↑ \d+L/);

    // Esc when idle and scrolled returns to bottom without sending back.
    const backCountBefore = controller.intents.filter((i) => i.type === "back").length;
    stdin.write("\x1b");
    await flush();
    assert.equal(controller.intents.filter((i) => i.type === "back").length, backCountBefore);

    // Resize to 46x12.
    stdout.chunks.length = 0;
    stdout.resize(46, 12);
    await flush();
    const resized = stdout.latest();
    assert.match(resized, /\[Codex\]/);
    const rows = buildTranscriptRows(manyLines, 46, { compact: true });
    assert.ok(rows.length >= 30);
  } finally {
    instance.unmount();
  }
});

test("interactive: busy stop, idle two-step Ctrl+C quit, and compact approval Left/Right", async () => {
  const controller = new FakeController({ busy: true });
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });

  try {
    await flush();
    // Esc and Ctrl+C both send stop while busy.
    stdin.write("\x1b");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "stop" });

    stdin.write("\x03");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "stop" });

    // When idle, 1st Ctrl+C arms quit hint, 2nd Ctrl+C sends quit.
    controller.setView({ busy: false });
    await flush();
    stdin.write("\x03");
    await flush();
    assert.notEqual(controller.intents.at(-1)?.type, "quit");
    assert.match(stdout.latest(), /Press \^C again or \^Q to quit/);

    stdin.write("\x03");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "quit" });

    // Compact approval dialog navigates with Right/Left and chooses without filtering.
    controller.setView({
      dialog: {
        title: "Approve tool",
        detail: "Run npm test in workspace?",
        items: [
          { id: "allow", label: "Allow" },
          { id: "deny", label: "Deny" },
        ],
      },
    });
    await flush();
    stdin.write("x"); // ignored in compact decision card
    stdin.write("\x1b[C"); // Right -> Deny
    await flush();
    assert.match(stdout.latest(), /▸ Deny/);
    stdin.write("\r");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "choose", id: "deny" });
  } finally {
    instance.unmount();
  }
});

test("interactive: prompt history Up/Down and line editing Ctrl+A/E/W/U/K", async () => {
  const controller = new FakeController();
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });

  try {
    await flush();
    stdin.write("first prompt");
    await flush();
    stdin.write("\r");
    await flush();
    controller.setView({ draft: "" });
    await flush();

    stdin.write("second prompt");
    await flush();
    stdin.write("\r");
    await flush();
    controller.setView({ draft: "" });
    await flush();

    // Up recalls previous submitted prompts, Down returns to stashed draft.
    stdin.write("\x1b[A");
    await flush();
    assert.equal(controller.getView().draft, "second prompt");
    stdin.write("\x1b[A");
    await flush();
    assert.equal(controller.getView().draft, "first prompt");
    stdin.write("\x1b[B");
    await flush();
    assert.equal(controller.getView().draft, "second prompt");
    stdin.write("\x1b[B");
    await flush();
    assert.equal(controller.getView().draft, "");

    // Ctrl+W deletes word backward, Ctrl+A / Ctrl+K kills to end.
    stdin.write("alpha beta gamma");
    await flush();
    stdin.write("\x17"); // Ctrl+W
    await flush();
    assert.equal(controller.getView().draft, "alpha beta ");
    stdin.write("\x01"); // Ctrl+A (line start)
    stdin.write("\x1b[C\x1b[C\x1b[C\x1b[C\x1b[C"); // after "alpha"
    stdin.write("\x0b"); // Ctrl+K
    await flush();
    assert.equal(controller.getView().draft, "alpha");
  } finally {
    instance.unmount();
  }
});

test("pending > 0 surfaces ^R answer on request card and footer, hidden when 0", () => {
  const withPending = new FakeController({
    pending: 1,
    status: "waiting · 1 request",
    lines: [
      { role: "user", text: "Run tests" },
      { role: "system", label: "approval", text: "Allow command `npm test`?" },
    ],
  });
  for (const [cols, rows] of [
    [100, 30],
    [46, 12],
    [30, 8],
  ] as const) {
    const out = stripAnsi(
      renderToString(createElement(Terminal, { controller: withPending, columns: cols, rows }), {
        columns: cols,
      }),
    );
    const matches = out.match(/\^R answer/g) ?? [];
    assert.ok(matches.length >= 2, `${cols}x${rows} expected ^R answer in both transcript and footer, got ${matches.length}`);
  }

  const resolved = new FakeController({
    pending: 0,
    lines: [{ role: "system", label: "approval", text: "Allow command `npm test`?" }],
  });
  const plainResolved = stripAnsi(
    renderToString(createElement(Terminal, { controller: resolved, columns: 80, rows: 24 }), {
      columns: 80,
    }),
  );
  assert.equal(plainResolved.includes("^R answer"), false);
});

test("composer word-wraps cleanly and preserves grapheme/CJK/emoji cursor positions", () => {
  const graphemes = toGraphemes("checking token refresh");
  const wrapped = wrapComposerLines(graphemes, graphemes.length, 18);
  assert.deepEqual(
    wrapped.rows.map((r) => r.graphemes.join("")),
    ["checking token ", "refresh"],
  );
  assert.equal(wrapped.cursorRow, 1);
  assert.equal(wrapped.cursorCol, 7);

  // Cursor at start of wrapped word ("r" in "refresh").
  const atWordStart = wrapComposerLines(graphemes, "checking token ".length, 18);
  assert.equal(atWordStart.cursorRow, 1);
  assert.equal(atWordStart.cursorCol, 0);

  // Emoji with skin tone + CJK keeps graphemes intact across wrap.
  const unicode = toGraphemes("你好 👍🏽 token");
  const unicodeWrapped = wrapComposerLines(unicode, 4, 8);
  assert.equal(unicodeWrapped.rows[0]!.graphemes.join(""), "你好 👍🏽 ");
  assert.equal(unicodeWrapped.rows[1]!.graphemes.join(""), "token");
  assert.equal(unicodeWrapped.cursorRow, 0);
  assert.equal(unicodeWrapped.cursorCol, 4);
});

test("notices render on dedicated line without truncating status", () => {
  const controller = new FakeController({
    model: "gpt-6.3-astra",
    mode: "default · approval-required",
    status: "idle",
    notice: "Not available in Relay yet; nothing was sent",
  });

  const out100 = stripAnsi(
    renderToString(createElement(Terminal, { controller, columns: 100, rows: 30 }), {
      columns: 100,
    }),
  );
  assert.match(out100, /Not available in Relay yet; nothing was sent/);
  assert.match(out100, /Codex · gpt-6\.3-astra · default · approval-required · idle/);

  const out46 = stripAnsi(
    renderToString(createElement(Terminal, { controller, columns: 46, rows: 12 }), {
      columns: 46,
    }),
  );
  assert.match(out46, /Not available in Relay yet; nothing was sent/);
  assert.match(out46, /idle/);
});

test("empty thread renders minimal welcome without duplicate logo across sizes", () => {
  const controller = new FakeController({
    project: "relay-proj",
    thread: "new thread",
    lines: [],
    harnesses: [
      { id: "codex", label: "Codex", usage: "session 12% used · weekly 38% used" },
      { id: "claude", label: "Claude", limited: true, resets: "resets 6:56 AM", usage: "session 100% used" },
    ],
  });

  for (const [cols, rows] of [
    [100, 30],
    [46, 12],
    [30, 8],
  ] as const) {
    const out = stripAnsi(
      renderToString(createElement(Terminal, { controller, columns: cols, rows }), {
        columns: cols,
      }),
    );
    const lines = out.split("\n");
    assert.ok(lines.length <= rows, `${cols}x${rows} overflowed rows: ${lines.length}`);
    for (const line of lines) {
      assert.ok(displayWidth(line) <= cols, `${cols}x${rows} overflowed cols: ${line}`);
    }
    assert.equal((out.match(/❯❯▂/g) ?? []).length, 1, `${cols}x${rows} duplicated logo`);
    assert.match(out, /relay-proj/);
    assert.match(out, /Codex/);
    assert.match(out, /Claude/);
    assert.match(out, /limit/);
  }
});

test("header shows limited harness marker and resets text, and honors NO_COLOR", () => {
  const controller = new FakeController({
    harnesses: [
      { id: "codex", label: "Codex", limited: true, resets: "resets 6:56 AM" },
      { id: "claude", label: "Claude" },
    ],
    selected: "codex",
  });

  const out100 = stripAnsi(
    renderToString(createElement(Terminal, { controller, columns: 100, rows: 30 }), {
      columns: 100,
    }),
  );
  assert.match(out100, /\[Codex \(limit · resets 6:56 AM\)\]/);

  const prev = process.env.NO_COLOR;
  process.env.NO_COLOR = "1";
  try {
    const noColorOut = renderToString(
      createElement(Terminal, { controller, columns: 46, rows: 12 }),
      { columns: 46 },
    );
    assert.equal(/\x1b\[[0-9;]*m/.test(noColorOut), false);
    assert.match(noColorOut, /\[Codex \(limit\)\]/);
  } finally {
    if (prev === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prev;
  }
});

test("decision dialog distinguishes Allow and Decline under NO_COLOR", () => {
  const prev = process.env.NO_COLOR;
  process.env.NO_COLOR = "1";
  try {
    const controller = new FakeController({
      dialog: {
        kind: "decision",
        title: "Allow tool?",
        detail: "Run npm test",
        items: [
          { id: "dismiss", label: "Dismiss (leave pending)" },
          { id: "decline", label: "Decline" },
          { id: "allow", label: "Allow" },
        ],
      },
    });
    const out = renderToString(createElement(Terminal, { controller, columns: 80, rows: 24 }), {
      columns: 80,
    });
    assert.equal(/\x1b\[[0-9;]*m/.test(out), false);
    assert.match(out, /Decline\s+\[✕ n\]/);
    assert.match(out, /Allow\s+\[✓ y\]/);
  } finally {
    if (prev === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prev;
  }
});

test("interactive: help dialog scrolls and closes on Esc, Dialog.focus sets initial item, F1 and empty ? open help", async () => {
  const longHelp = Array.from({ length: 30 }, (_, i) => `Help line ${i + 1}: shortcut details`).join("\n");
  const controller = new FakeController({ draft: "" });
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 14);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });

  try {
    await flush();

    // '?' when composer is empty sends help intent.
    stdin.write("?");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "help" });

    // Typing '?' into a non-empty composer inserts literal '?'.
    stdin.write("why");
    await flush();
    stdin.write("?");
    await flush();
    assert.equal(controller.getView().draft, "why?");
    assert.equal(controller.intents.at(-1)?.type, "draft");

    // F1 sends help intent even with a non-empty draft.
    stdin.write("\x1bOP");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "help" });

    // Render scrollable help overlay (Dialog.kind === "help").
    controller.setView({
      dialog: { kind: "help", title: "Help", detail: longHelp, items: [] },
    });
    await flush();
    const initialHelp = stdout.latest();
    assert.match(initialHelp, /Help line 1:/);
    assert.equal(initialHelp.includes("No matching items"), false);

    stdout.chunks.length = 0;
    stdin.write("\x1b[6~"); // PageDown
    await flush();
    assert.match(stdout.latest(), /Help line 1[0-9]:|Help line 2[0-9]:/);

    stdin.write("\x1b"); // Esc closes help
    await flush();
    assert.equal(controller.getView().dialog, undefined);

    // Dialog.focus selects the requested initial item.
    controller.setView({
      dialog: {
        kind: "confirm",
        title: "Switch harness?",
        detail: "Codex -> Claude",
        focus: 1,
        items: [
          { id: "cancel", label: "Cancel" },
          { id: "send", label: "Switch and send" },
        ],
      },
    });
    await flush();
    assert.match(stdout.latest(), /▸ Switch and send/);
    stdin.write("\r");
    await flush();
    assert.deepEqual(controller.intents.at(-1), { type: "choose", id: "send" });
  } finally {
    instance.unmount();
  }
});

test("interactive: several keys in one input chunk submit exactly what is left in the composer", async () => {
  const controller = new FakeController();
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });
  try {
    await flush();
    stdin.write("a");
    await flush();
    stdin.write("b\x7f\r");
    await flush();
    assert.equal(controller.getView().draft, "a");
    assert.deepEqual(controller.intents.at(-1), { type: "submit" });
  } finally {
    instance.unmount();
  }
});

test("interactive: browsing prompt history never restores another thread's draft", async () => {
  const controller = new FakeController();
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = render(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true, // as main.tsx does; Ink otherwise stays quiet when CI is set
  });
  try {
    await flush();
    stdin.write("old prompt");
    await flush();
    stdin.write("\r");
    await flush();
    controller.act({ type: "draft", text: "" }); // sent
    await flush();
    stdin.write("draft T1");
    await flush();
    stdin.write("\x1b[H"); // Home, then Up: browse history
    await flush();
    stdin.write("\x1b[A");
    await flush();
    assert.equal(controller.getView().draft, "old prompt", "history is being browsed");
    controller.act({ type: "draft", text: "draft T2" }); // what switching threads does
    await flush();
    stdin.write("\x1b[B");
    await flush();
    assert.equal(controller.getView().draft, "draft T2");
  } finally {
    instance.unmount();
  }
});

test("markdown: only assistant lines are parsed; user, tool, and system stay literal", () => {
  const raw = "**not bold** `not code` # not heading";
  const rows = buildTranscriptRows(
    [
      { role: "user", text: raw },
      { role: "tool", label: "completed", text: raw },
      { role: "system", label: "note", text: raw },
      { role: "assistant", label: "Codex", text: "# Heading\n\nUse **bold** and `code`" },
    ],
    100,
    { noColor: false },
  );

  const byRole = (role: "user" | "tool" | "system" | "assistant") =>
    rows.filter((r) => r.role === role).map((r) => r.prefix + r.text).join("\n");

  assert.match(byRole("user"), /\*\*not bold\*\* `not code` # not heading/);
  assert.match(byRole("tool"), /\*\*not bold\*\* `not code` # not heading/);
  assert.match(byRole("system"), /\*\*not bold\*\* `not code` # not heading/);

  const assistantOut = byRole("assistant");
  assert.equal(assistantOut.includes("# Heading"), false);
  assert.equal(assistantOut.includes("**bold**"), false);
  assert.equal(assistantOut.includes("`code`"), false);
  assert.match(assistantOut, /Heading/);
  assert.match(assistantOut, /Use bold and code/);
});

test("markdown: supports bold, italic, strikethrough, inline code, headings, lists, blockquotes, hr, code fences, links, and tables", () => {
  const md = [
    "# Main Title",
    "",
    "Text with **bold**, *italic*, ~~old~~, and ``inline `tick` code``.",
    "",
    "- Parent bullet that wraps when narrow enough to wrap cleanly",
    "  - Nested bullet",
    "    1. Ordered nested step",
    "- [ ] Pending task",
    "- [x] Done task",
    "",
    "> Quoted **wisdom** spanning across",
    "> multiple source lines",
    "",
    "---",
    "",
    "```ts",
    "  const x = **literal**;",
    "  const y = `[not link](https://x)`;",
    "```",
    "",
    "Visit [Docs](https://example.com/docs) or [local file](src/ui/text.ts).",
    "",
    "| Name | Align | Value |",
    "| :--- | :---: | ---: |",
    "| alpha | mid | 42 |",
    "| beta | ok | 100 |",
  ].join("\n");

  const rows = buildTranscriptRows(
    [{ role: "assistant", label: "Codex", text: md }],
    72,
    { noColor: false },
  );

  for (const r of rows) {
    assert.ok(displayWidth(r.prefix + r.text) <= 72, `row exceeded width 72: ${r.prefix + r.text}`);
  }

  const allText = rows.map((r) => r.prefix + r.text).join("\n");
  assert.equal(allText.includes("# Main Title"), false);
  assert.match(allText, /Main Title/);
  assert.match(allText, /Text with bold, italic, old, and inline `tick` code\./);
  assert.match(allText, /• Parent bullet/);
  assert.match(allText, /◦ Nested bullet/);
  assert.match(allText, /1\. Ordered nested step/);
  assert.match(allText, /\[ \] Pending task/);
  assert.match(allText, /\[✓\] Done task/);
  assert.match(allText, /│ Quoted wisdom/);
  assert.match(allText, /────────/);
  assert.match(allText, /^\s*ts$/m);
  assert.match(allText, /^\s+const x = \*\*literal\*\*;/m);
  assert.match(allText, /^\s+const y = `\[not link\]\(https:\/\/x\)`;/m);
  assert.equal(/[┌└]/.test(allText), false, "code must copy without box characters");
  assert.match(allText, /Docs \(https:\/\/example\.com\/docs\)/);
  assert.match(allText, /or local file\./);
  assert.equal(allText.includes("src/ui/text.ts"), false);
  assert.equal(allText.includes("\x1b]8;"), false);
  assert.match(allText, /Name\s+│\s+Align\s+│\s+Value/);
  assert.match(allText, /─┼─/);
  assert.match(allText, /alpha\s+│\s+mid\s+│\s+42/);

  // Verify heading bold span, strikethrough span, italic span, and dimmed link URL span.
  const headingRow = rows.find((r) => r.text.includes("Main Title"));
  assert.ok(headingRow?.spans?.some((s) => s.text.includes("Main Title") && s.bold && s.tone === "heading"));

  const inlineRow = rows.find((r) => r.text.includes("Text with bold"));
  assert.ok(inlineRow?.spans?.some((s) => s.text === "bold" && s.bold));
  assert.ok(inlineRow?.spans?.some((s) => s.text === "italic" && s.italic));
  assert.ok(inlineRow?.spans?.some((s) => s.text === "old" && s.strike));
  assert.ok(inlineRow?.spans?.some((s) => s.text === "inline `tick` code" && s.tone === "code"));

  const linkRow = rows.find((r) => r.text.includes("Docs (https://example.com/docs)"));
  assert.ok(linkRow?.spans?.some((s) => s.text === "Docs" && s.tone === "link" && s.underline));
  assert.ok(linkRow?.spans?.some((s) => s.text.includes("https://example.com/docs") && s.dim));
});

test("markdown: wrapped list items keep hanging indent and narrow tables wrap or fall back to Header: value", () => {
  const listRows = buildTranscriptRows(
    [
      {
        role: "assistant",
        label: "Codex",
        text: "- First bullet item with several words that definitely wraps onto a second visual line\n  1. Nested ordered item that also wraps across multiple rows",
      },
    ],
    40,
    { compact: true, noColor: false },
  );
  for (const r of listRows) {
    assert.ok(displayWidth(r.prefix + r.text) <= 40);
  }
  const bulletIdx = listRows.findIndex((r) => r.text.startsWith("• First"));
  assert.ok(bulletIdx >= 0);
  assert.ok(listRows[bulletIdx + 1]!.text.startsWith("  "), "bullet continuation should have hanging indent");
  const nestedIdx = listRows.findIndex((r) => r.text.startsWith("  1. Nested"));
  assert.ok(nestedIdx >= 0);
  assert.ok(listRows[nestedIdx + 1]!.text.startsWith("     "), "nested ordered continuation should align under text");

  // 4-column table at width 40 triggers "Header: value" fallback.
  const narrowTableMd = [
    "| File | Action | Owner | Status |",
    "| :--- | :--- | :--- | :--- |",
    "| src/ui/markdown.ts | created | relay | ready |",
    "| src/ui/layout.ts | updated | relay | tested |",
  ].join("\n");
  const fallbackRows = buildTranscriptRows(
    [{ role: "assistant", label: "Codex", text: narrowTableMd }],
    40,
    { compact: true, noColor: false },
  );
  for (const r of fallbackRows) {
    assert.ok(displayWidth(r.prefix + r.text) <= 40);
  }
  const fallbackText = fallbackRows.map((r) => r.prefix + r.text).join("\n");
  assert.match(fallbackText, /File: src\/ui\/markdown\.ts/);
  assert.match(fallbackText, /Action: created/);
  assert.match(fallbackText, /Status: tested/);

  // 2-column table at width 34 wraps cell contents cleanly within columns.
  const wrapTableMd = [
    "| Key | Description |",
    "| :--- | :--- |",
    "| cache | Reuses parsed rows across keystrokes |",
  ].join("\n");
  const wrappedTableRows = buildTranscriptRows(
    [{ role: "assistant", label: "Codex", text: wrapTableMd }],
    34,
    { compact: true, noColor: false },
  );
  for (const r of wrappedTableRows) {
    assert.ok(displayWidth(r.prefix + r.text) <= 34);
  }
  const wrappedTableText = wrappedTableRows.map((r) => r.prefix + r.text).join("\n");
  assert.match(wrappedTableText, /Key\s+│ Description/);
  assert.match(wrappedTableText, /cache │ Reuses parsed/);
});

test("markdown: must-not-mangle cases (snake_case, Windows/glob paths, $25, 2*3*4, unbalanced, inline code)", () => {
  const cases = [
    "snake_case and foo_bar_baz stay intact",
    "Paths C:\\Users\\x and C:\\Users\\_temp\\file.ts and src/*.ts and test/*.ts",
    "Budget is $25 or $10 to $20 total",
    "Math 2 * 3 * 4 and 2*3*4 must not italicize",
    "Unbalanced **bold *italic ~~strike `code [link](https://example.com",
    "Inline `**not bold** *not italic* ~~not strike~~ [not link](https://x)` literal",
    "Issue #123 is not a heading",
  ];

  const rows = buildTranscriptRows(
    cases.map((text) => ({ role: "assistant" as const, label: "Codex", text })),
    120,
    { noColor: false },
  );
  const out = rows.map((r) => r.prefix + r.text).join("\n");

  assert.match(out, /snake_case and foo_bar_baz/);
  assert.match(out, /C:\\Users\\x/);
  assert.match(out, /C:\\Users\\_temp\\file\.ts/);
  assert.match(out, /src\/\*\.ts and test\/\*\.ts/);
  assert.match(out, /\$25 or \$10 to \$20/);
  assert.match(out, /2 \* 3 \* 4 and 2\*3\*4/);
  assert.match(out, /\*\*bold \*italic ~~strike `code \[link\]\(https:\/\/example\.com/);
  assert.match(out, /\*\*not bold\*\* \*not italic\* ~~not strike~~ \[not link\]\(https:\/\/x\)/);
  assert.match(out, /Issue #123 is not a heading/);
});

test("markdown: streaming partial prefixes never throw and render unclosed fences sensibly", () => {
  const full = [
    "# Streaming Reply",
    "",
    "Check **bold text** and [docs](https://example.com):",
    "",
    "```ts",
    "const total = 2 * 3 * 4;",
    "```",
  ].join("\n");

  for (let len = 1; len <= full.length; len++) {
    const partial = full.slice(0, len);
    const res = renderMarkdown(partial, { firstWidth: 50, contWidth: 58, noColor: false });
    assert.ok(res.rows.length >= 1);
    for (const r of res.rows) {
      const limit = r === res.rows[0] && res.inlineStart ? 50 : 58;
      assert.ok(displayWidth(r.text) <= limit, `streaming len=${len} overflowed: ${r.text}`);
    }
  }

  // Unclosed fence renders as a code block as it streams in.
  const openFence = renderMarkdown("```bash\necho hello\n", { firstWidth: 50, contWidth: 58, noColor: false });
  const openText = openFence.rows.map((r) => r.text).join("\n");
  assert.match(openText, /^bash$/m);
  assert.match(openText, /^  echo hello$/m);
  assert.equal(/[│┌└]/.test(openText), false);
});

test("markdown: CJK, combining marks, skin-tone emoji, and untrusted escapes respect width", () => {
  const evilMd = "\x1b[31m**测试**\x1b[0m \x1b]8;;http://evil\x07click\x1b]8;;\x07 👍🏽 👨‍👩‍👧‍👦 café e\u0301";
  const rows = buildTranscriptRows(
    [{ role: "assistant", label: "Codex", text: evilMd }],
    30,
    { compact: true, noColor: false },
  );
  for (const r of rows) {
    assert.equal(r.text.includes("\x1b"), false);
    assert.equal(r.text.includes("\x07"), false);
    assert.ok(displayWidth(r.prefix + r.text) <= 30, `row exceeded 30: ${r.prefix + r.text}`);
  }
  const combined = rows.map((r) => r.text).join(" ");
  assert.match(combined, /测试/);
  assert.match(combined, /👍🏽/);
  assert.match(combined, /👨‍👩‍👧‍👦/);
});

test("markdown: honors NO_COLOR and keeps backticks around inline code", () => {
  const prev = process.env.NO_COLOR;
  process.env.NO_COLOR = "1";
  try {
    const controller = new FakeController({
      lines: [
        {
          role: "assistant",
          label: "Codex",
          text: "## Plan\n\nRun `npm test` and check [guide](https://example.com).\n\n```sh\necho ok\n```",
        },
        { role: "tool", label: "failed", text: "npm test\nexit 1" },
      ],
    });
    const out = renderToString(
      createElement(Terminal, { controller, columns: 80, rows: 24 }),
      { columns: 80 },
    );
    assert.equal(/\x1b\[[0-9;]*m/.test(out), false, "expected no SGR codes under NO_COLOR=1");
    assert.match(out, /`npm test`/);
    assert.match(out, /guide \(https:\/\/example\.com\)/);
    assert.match(out, /^\s*sh\s*$/m);
    assert.match(out, /^\s+echo ok\s*$/m);
    assert.match(out, /✕ failed · npm test exit 1/);
  } finally {
    if (prev === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = prev;
  }
});

test("tool lines collapse to a single row and distinguish failed from completed", () => {
  const rows = buildTranscriptRows(
    [
      { role: "tool", label: "completed", text: "$ git status\n  --short\n  --branch\n  src/ui/markdown.ts" },
      { role: "tool", label: "failed", text: "$ npm run test\nError: assertion failed on line 42\nstack trace" },
    ],
    60,
    { noColor: false },
  );

  const toolRows = rows.filter((r) => r.role === "tool" && r.text !== "");
  assert.equal(toolRows.length, 2);
  assert.equal(toolRows[0]!.isFailed, false);
  assert.equal(toolRows[1]!.isFailed, true);
  assert.match(toolRows[0]!.prefix, /^⚙ completed · /);
  assert.match(toolRows[1]!.prefix, /^✕ failed · /);
  assert.ok(toolRows[0]!.text.endsWith("…"));
  assert.ok(toolRows[1]!.text.endsWith("…"));
  assert.ok(displayWidth(toolRows[0]!.prefix + toolRows[0]!.text) <= 60);
  assert.ok(displayWidth(toolRows[1]!.prefix + toolRows[1]!.text) <= 60);

  // Compact mode also distinguishes failed tool lines.
  const compactRows = buildTranscriptRows(
    [
      { role: "tool", label: "completed", text: "$ ls -la\nsrc" },
      { role: "tool", label: "failed", text: "$ npm test\nfail" },
    ],
    46,
    { compact: true, noColor: false },
  );
  const compactTools = compactRows.filter((r) => r.role === "tool");
  assert.equal(compactTools.length, 2);
  assert.notEqual(compactTools[0]!.prefix, compactTools[1]!.prefix);
  assert.match(compactTools[1]!.prefix, /✕/);
});

test("markdown + compact 46x12, 30x8, scroll, and pending ^R cue keep working", () => {
  const controller = new FakeController({
    pending: 1,
    lines: [
      { role: "user", text: "Show status" },
      { role: "tool", label: "completed", text: "$ git diff\n+10 -2" },
      {
        role: "assistant",
        label: "Codex",
        text: "# Done\n\n- Updated **UI**\n- Checked `layout.ts`",
      },
      { role: "system", label: "approval", text: "Allow `npm test`?" },
    ],
  });

  for (const [cols, rows] of [
    [46, 12],
    [30, 8],
  ] as const) {
    const out = stripAnsi(
      renderToString(createElement(Terminal, { controller, columns: cols, rows }), {
        columns: cols,
      }),
    );
    const lines = out.split("\n");
    assert.ok(lines.length <= rows, `${cols}x${rows} overflowed rows: ${lines.length}`);
    for (const line of lines) {
      assert.ok(displayWidth(line) <= cols, `${cols}x${rows} overflowed cols: ${line}`);
    }
    assert.match(out, /\^R answer/);
  }
});

test("performance: buildTranscriptRows caches 1000 long assistant messages on repeated calls", () => {
  const longText = [
    "## Summary",
    "",
    "Verified **markdown** in `src/ui/markdown.ts` and [docs](https://example.com).",
    "",
    "- Bullet A with `snake_case` and C:\\Users\\x",
    "  - Nested bullet B",
    "",
    "| Col1 | Col2 |",
    "| :--- | ---: |",
    "| row1 | 100 |",
    "| row2 | 200 |",
    "",
    "```ts",
    "export const ok = true;",
    "```",
  ].join("\n");

  const lines = Array.from({ length: 1000 }, (_, i) => ({
    role: "assistant" as const,
    label: "Codex",
    text: `${longText}\n\nItem ${i}`,
  }));

  const t0 = performance.now();
  const first = buildTranscriptRows(lines, 100, { noColor: false });
  const firstMs = performance.now() - t0;

  const t1 = performance.now();
  const second = buildTranscriptRows(lines, 100, { noColor: false });
  const secondMs = performance.now() - t1;

  assert.equal(first.length, 2000);
  assert.equal(second.length, 2000);
  assert.ok(secondMs < firstMs, `expected repeated call (${secondMs.toFixed(2)}ms) < first (${firstMs.toFixed(2)}ms)`);
  assert.ok(secondMs < 50, `expected cached repeated call < 50ms, got ${secondMs.toFixed(2)}ms`);
});

test("transcript: consecutive tool calls are grouped without blank rows", () => {
  const rows = buildTranscriptRows(
    [
      { role: "assistant", label: "Claude", text: "Checking." },
      { role: "tool", label: "completed", text: "npm test" },
      { role: "tool", label: "completed", text: "npm run build" },
      { role: "assistant", label: "Claude", text: "Done." },
    ],
    80,
  );
  assert.deepEqual(rows.map((r) => r.text !== ""), [true, false, true, true, false, true]);
});

test("decision keys: y allows and n declines, only in a decision dialog and only when offered", () => {
  const key = {} as Parameters<typeof classifyKey>[1];
  const ctx = { hasDialog: true, dialogItemCount: 3, hasFilter: false, hasDetail: true };
  assert.deepEqual(classifyKey("y", key, { ...ctx, dialogKind: "decision" }), { kind: "dialog_answer", id: "allow" });
  assert.deepEqual(classifyKey("N", key, { ...ctx, dialogKind: "decision" }), { kind: "dialog_answer", id: "decline" });
  assert.equal(classifyKey("y", key, { ...ctx, dialogKind: "confirm" }).kind, "noop");
  assert.equal(classifyKey("yes please", key, { ...ctx, dialogKind: "decision" }).kind, "noop", "a paste never answers");
  assert.equal(classifyKey("y", key, { ...ctx, hasDialog: false, dialogItemCount: 0 }).kind, "composer_insert");
});
