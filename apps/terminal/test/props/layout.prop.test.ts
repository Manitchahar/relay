import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToString } from "ink";
import type { Controller, Intent, Line, View } from "../../src/api.ts";
import { Terminal } from "../../src/ui/index.tsx";
import { buildTranscriptRows } from "../../src/ui/layout.ts";
import {
  displayWidth,
  sanitizeControlText,
  toGraphemes,
  truncateEnd,
  wrapComposerLines,
} from "../../src/ui/text.ts";
import { fc, options } from "./support.ts";

// --- copied makeView / FakeController from test/F-ui.test.ts (not edited there) ---
const ANSI_STRIP_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const stripAnsi = (text: string): string => text.replace(ANSI_STRIP_RE, "");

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
    if (intent.type === "draft") this.setView({ draft: intent.text });
    else if (intent.type === "back" && this.#view.dialog) this.setView({ dialog: undefined });
    else if (intent.type === "quit") for (const l of this.#quitListeners) l();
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

function renderView(view: Partial<View>, cols: number, rows: number): string {
  const controller = new FakeController(view);
  return renderToString(createElement(Terminal, { controller, columns: cols, rows }), { columns: cols });
}

// Forbidden in sanitized/rendered visible text: C0 (incl. tab) except newline, DEL/C1, bidi controls.
const FORBIDDEN_RE = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const GLYPH_TOKENS = [
  "a", "Z", "7", " ", "word", "checking", "中", "文", "测", "试", "é", "e\u0301",
  "👍🏽", "👨‍👩‍👧‍👦", "🇺🇸", "…", "·", "𐍈", "ñ", ".", "-", "_",
] as const;
const EVIL_TOKENS = [
  "\x1b[31m", "\x1b[2J", "\x1b[1;2H", "\x1b[?25l",
  "\x1b]0;OSCSECRET\x07", "\x1b]8;;https://evil.example\x07", "\x1b]8;;\x07",
  "\x1bPzSECRET\x1b\\", "\x1b_Gi=1SECRET\x1b\\", "\x1b^SECRET\x1b\\",
  "\x9b31m", "\x1bM", "\x1b(B",
  "\x07", "\x00", "\x08", "\x0b", "\x1f", "\x7f", "\x80", "\x85", "\x9f",
  "\u202e", "\u202a", "\u2066", "\u2069",
] as const;

const tokenArb = fc.constantFrom(...GLYPH_TOKENS, ...EVIL_TOKENS, "**", "# ", "| ", "`code`", "https://example.com");
const cleanTokenArb = fc.constantFrom(...GLYPH_TOKENS);
const sentenceArb = (max: number) => fc.array(tokenArb, { maxLength: max }).map((ts) => ts.join(""));
const cleanSentenceArb = (max: number) => fc.array(cleanTokenArb, { maxLength: max }).map((ts) => ts.join(""));

// --- B25: wrapComposerLines never splits a fitting word, rows fit, cursor always valid ---
test("B25: wrapComposerLines joins back, never splits a fitting word, cursor in range at every position", async () => {
  let splitRisk = 0;
  const pieceArb = fc.constantFrom(
    "alpha", "beta", "checking", "token", "refresh", "x", "longlonglonglongword",
    "supercalifragilistic", "中文字", "测试中文", "👍🏽ok", "e\u0301tude", "a👨‍👩‍👧‍👦b",
    " ", "  ", "\n", "中", "👨‍👩‍👧‍👦",
  );
  const arb = fc.record({
    pieces: fc.array(pieceArb, { minLength: 0, maxLength: 12 }),
    width: fc.oneof(fc.integer({ min: 3, max: 10 }), fc.integer({ min: 3, max: 40 })),
  });
  await fc.assert(
    fc.property(arb, ({ pieces, width }) => {
      const graphemes = pieces.flatMap((p) => toGraphemes(p));
      const wrapped = wrapComposerLines(graphemes, 0, width);
      const rows = wrapped.rows;

      // Joining rows gives back the exact text (newline graphemes are the row breaks).
      assert.deepEqual(rows.flatMap((r) => r.graphemes), graphemes.filter((g) => g !== "\n"));
      let prevEnd = -1;
      rows.forEach((row, idx) => {
        assert.deepEqual(row.graphemes, graphemes.slice(row.start, row.end), `row ${idx} slice`);
        assert.equal(row.graphemes.includes("\n"), false);
        assert.equal(row.cells, row.graphemes.reduce((a, g) => a + Math.max(0, displayWidth(g)), 0));
        assert.ok(
          row.cells <= width || (row.graphemes.length === 1 && displayWidth(row.graphemes[0]!) > width),
          `row ${idx} cells ${row.cells} > width ${width}: ${JSON.stringify(row.graphemes.join(""))}`,
        );
        if (idx > 0) {
          assert.ok(
            row.start === prevEnd || (row.start === prevEnd + 1 && graphemes[prevEnd] === "\n"),
            `rows not contiguous at ${idx}: start ${row.start} prevEnd ${prevEnd}`,
          );
        }
        prevEnd = row.end;
      });

      // Words (maximal non-whitespace runs) that fit on a row are never split across rows.
      let i = 0;
      let sawRisk = false;
      while (i < graphemes.length) {
        if (/\s/.test(graphemes[i]!)) { i++; continue; }
        const start = i;
        let wordWidth = 0;
        while (i < graphemes.length && !/\s/.test(graphemes[i]!)) { wordWidth += Math.max(0, displayWidth(graphemes[i]!)); i++; }
        if (wordWidth <= width) {
          if (i - start > 1 && rows.length > 1) sawRisk = true;
          assert.ok(
            rows.some((r) => r.start <= start && i <= r.end),
            `fitting word [${start},${i}) width ${wordWidth} split at width ${width} in ${JSON.stringify(graphemes.join(""))}: rows=${JSON.stringify(rows.map((r) => r.graphemes.join("")))}`,
          );
        }
      }
      if (sawRisk) splitRisk++;

      // Cursor: valid row/col for every grapheme position, never inside a grapheme.
      for (let cursor = 0; cursor <= graphemes.length; cursor++) {
        const w = wrapComposerLines(graphemes, cursor, width);
        assert.ok(w.cursorRow >= 0 && w.cursorRow < w.rows.length, `cursor ${cursor} row ${w.cursorRow}`);
        const row = w.rows[w.cursorRow]!;
        assert.ok(w.cursorCol >= 0 && w.cursorCol <= row.graphemes.length, `cursor ${cursor} col ${w.cursorCol}`);
        const beforeCount = w.rows.slice(0, w.cursorRow).reduce((a, r) => a + r.graphemes.length, 0) + w.cursorCol;
        const expectedBefore = graphemes.slice(0, cursor).filter((g) => g !== "\n");
        assert.equal(beforeCount, expectedBefore.length, `cursor ${cursor} maps to ${beforeCount}, want ${expectedBefore.length}`);
        const beforeText =
          w.rows.slice(0, w.cursorRow).map((r) => r.graphemes.join("")).join("") +
          row.graphemes.slice(0, w.cursorCol).join("");
        assert.equal(beforeText, expectedBefore.join(""), `cursor ${cursor} before-text`);
      }
    }),
    options<[typeof arb extends fc.Arbitrary<infer T> ? T : never]>(120, {
      examples: [
        [{ pieces: ["alpha", " ", "beta"], width: 5 }],
        [{ pieces: ["x", " ", "alpha", " ", "中文字"], width: 6 }], // each word fits a row, but not the rest of one
      ],
    }),
  );
  assert.ok(splitRisk > 0, "generator never produced a multi-row fitting-word case");
});

// --- truncateEnd / displayWidth / toGraphemes ---
test("truncateEnd: width never exceeds max, graphemes never cut, text that fits unchanged", async () => {
  let truncated = 0;
  let unicodeTruncated = 0;
  const arb = fc.record({
    text: cleanSentenceArb(16),
    maxCols: fc.oneof(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 30 })),
  });
  await fc.assert(
    fc.property(arb, ({ text, maxCols }) => {
      const out = truncateEnd(text, maxCols);
      assert.ok(displayWidth(out) <= maxCols, `width ${displayWidth(out)} > max ${maxCols} for ${JSON.stringify(text)} -> ${JSON.stringify(out)}`);
      assert.equal(FORBIDDEN_RE.test(out), false);
      if (maxCols === 0) { assert.equal(out, ""); return; }
      const inWidth = displayWidth(text);
      if (inWidth <= maxCols) {
        assert.equal(out, text, "fitting text must be unchanged");
        return;
      }
      truncated++;
      if (/[\u3400-\u9fff]|👍|👨|é/.test(text)) unicodeTruncated++;
      let core = out;
      if (maxCols > 1) {
        assert.ok(out.endsWith("…"), `truncated ${JSON.stringify(out)} must end with ellipsis`);
        core = out.slice(0, -"…".length);
      }
      assert.ok(text.startsWith(core), `core ${JSON.stringify(core)} must be a prefix of ${JSON.stringify(text)}`);
      const textG = toGraphemes(text);
      const coreG = toGraphemes(core);
      assert.deepEqual(coreG, textG.slice(0, coreG.length), "truncation cut a grapheme or skipped text");
      assert.equal(coreG.join(""), core);
    }),
    options<[typeof arb extends fc.Arbitrary<infer T> ? T : never]>(150, {
      examples: [[{ text: "中文中文中文", maxCols: 3 }]],
    }),
  );
  assert.ok(truncated > 0 && unicodeTruncated > 0, "generator never truncated (incl. unicode)");
});

test("toGraphemes/displayWidth: segmentation matches Intl oracle, widths add up per grapheme", async () => {
  let multi = 0;
  const KNOWN: readonly (readonly [string, number])[] = [
    ["a", 1], ["Z", 1], [" ", 1], ["中", 2], ["e\u0301", 1], ["👍🏽", 2],
    ["👨‍👩‍👧‍👦", 2], ["🇺🇸", 2], ["…", 1],
  ];
  const arb = fc.array(fc.constantFrom(...KNOWN.map((k) => k[0])), { minLength: 0, maxLength: 12 });
  await fc.assert(
    fc.property(arb, (tokens) => {
      const text = tokens.join("");
      const expectedWidth = tokens.reduce((a, t) => a + KNOWN.find((k) => k[0] === t)![1], 0);
      assert.equal(displayWidth(text), expectedWidth, `width of ${JSON.stringify(text)}`);
      assert.equal(displayWidth(""), 0);
      const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      const oracle = Array.from(seg.segment(text), (p) => p.segment);
      assert.deepEqual(toGraphemes(text), oracle);
      assert.equal(toGraphemes(text).join(""), text);
      assert.equal(displayWidth(text), toGraphemes(text).reduce((a, g) => a + displayWidth(g), 0));
      if (tokens.some((t) => t.length > 2)) multi++;
    }),
    options<[string[]]>(120, { examples: [[["👍🏽"]]] }),
  );
  assert.ok(multi > 0, "generator never produced a multi-codepoint grapheme");
});

// --- B28 (direct): sanitizeControlText strips all controls/bidi, idempotent, keeps ordinary text ---
test("B28: sanitizeControlText removes ESC/OSC/DCS/APC/C1/bidi, is idempotent, keeps ordinary text", async () => {
  let sawEvil = 0;
  let sawUnterminated = 0;
  // "\r\n" stays one atomic token: a removed control between a lone "\r" and "\n" legitimately blocks CRLF pairing.
  const keepArb = fc.constantFrom("hello", "world", " ", "café", "e\u0301", "测试", "👍🏽", "👨‍👩‍👧‍👦", ".", ",", "\r\n", "\t", "123", "src/ui/text.ts");
  const segArb = fc.oneof(
    fc.record({ kind: fc.constant("keep" as const), text: keepArb }),
    fc.record({ kind: fc.constant("evil" as const), text: fc.constantFrom(...EVIL_TOKENS) }),
  );
  const arb = fc.record({
    segs: fc.array(segArb, { minLength: 1, maxLength: 14 }),
    unterminated: fc.option(fc.constantFrom("\x1b[31", "\x1b]0;OSCSECRET", "\x1bPSECRET", "\x1b_Gx", "\x1b"), { nil: "" }),
  });
  const keepTransform = (s: string, multiline: boolean): string =>
    s.replace(/\r\n?/g, multiline ? "\n" : " ").replace(/\t/g, "  ").replace(/\n/g, multiline ? "\n" : " ");
  await fc.assert(
    fc.property(arb, ({ segs, unterminated }) => {
      const input = segs.map((s) => s.text).join("") + unterminated;
      const keepText = segs.filter((s) => s.kind === "keep").map((s) => s.text).join("");
      if (segs.some((s) => s.kind === "evil")) sawEvil++;
      if (unterminated) sawUnterminated++;
      for (const multiline of [false, true]) {
        const out = sanitizeControlText(input, { multiline });
        assert.equal(FORBIDDEN_RE.test(out), false, `forbidden char in ${JSON.stringify(out)} from ${JSON.stringify(input)}`);
        assert.equal(out.includes("\x1b"), false);
        assert.equal(out.includes("SECRET"), false, `secret payload leaked in ${JSON.stringify(out)}`);
        assert.equal(out.includes("evil.example"), false);
        assert.equal(sanitizeControlText(out, { multiline }), out, "not idempotent");
        assert.equal(out, keepTransform(keepText, multiline), `ordinary text not preserved (multiline=${multiline})`);
      }
    }),
    options<[typeof arb extends fc.Arbitrary<infer T> ? T : never]>(150, {
      examples: [[{
        segs: [
          { kind: "evil", text: "\x1b[31m" },
          { kind: "keep", text: "hello" },
        ],
        unterminated: "\x1b[31",
      }]],
    }),
  );
  assert.ok(sawEvil > 0 && sawUnterminated > 0, "generator missed evil/unterminated cases");
});

// --- B26 (direct layout rows): every transcript row fits the width ---
test("B26: buildTranscriptRows rows never exceed the width", async () => {
  let risky = 0;
  const lineArb = fc.record({
    role: fc.constantFrom("user", "assistant", "tool", "system"),
    label: fc.option(sentenceArb(3), { nil: undefined }),
    text: sentenceArb(22),
  });
  const arb = fc.record({
    width: fc.oneof(fc.integer({ min: 20, max: 50 }), fc.integer({ min: 20, max: 160 })),
    lines: fc.array(lineArb, { minLength: 1, maxLength: 6 }),
  });
  await fc.assert(
    fc.property(arb, ({ width, lines }) => {
      const typed: Line[] = lines.map((l) => ({
        role: l.role as Line["role"],
        ...(l.label !== undefined ? { label: l.label } : {}),
        text: l.text,
      }));
      const rows = buildTranscriptRows(typed, width, { noColor: true });
      if (typed.some((l) => displayWidth(l.text) > width)) risky++;
      for (const r of rows) {
        assert.ok(displayWidth(r.prefix + r.text) <= width, `row width ${displayWidth(r.prefix + r.text)} > ${width}: ${JSON.stringify(r.prefix + r.text)}`);
        assert.equal(FORBIDDEN_RE.test(r.prefix + r.text), false, `control in row ${JSON.stringify(r.prefix + r.text)}`);
      }
    }),
    options<[typeof arb extends fc.Arbitrary<infer T> ? T : never]>(150, {
      examples: [[{
        width: 20,
        lines: (["user", "assistant", "tool", "system"] as const).map((role) => ({ role, label: undefined, text: "word word word word word word word word" })),
      }]],
    }),
  );
  assert.ok(risky > 0, "generator never made an over-wide line");
});

// --- B26 (rendered frame): any view, any size 20x6..160x50 ---
test("B26: rendered frame never exceeds terminal width/height and never throws", async () => {
  const seen = { small: 0, tinyRows: 0, dialog: 0, pending: 0, manyHarnesses: 0, unicode: 0, longDraft: 0 };
  const lineArb = fc.record({
    role: fc.constantFrom("user", "assistant", "tool", "system"),
    label: fc.option(sentenceArb(3), { nil: undefined }),
    text: sentenceArb(24),
  });
  const harnessArb = fc.record({
    label: sentenceArb(4),
    limited: fc.boolean(),
    usage: fc.option(sentenceArb(5), { nil: undefined }),
    resets: fc.option(sentenceArb(4), { nil: undefined }),
  });
  const dialogArb = fc.record({
    title: sentenceArb(6),
    detail: fc.option(sentenceArb(18), { nil: undefined }),
    kind: fc.option(fc.constantFrom("picker", "decision", "confirm", "help"), { nil: undefined }),
    items: fc.array(
      fc.record({ label: sentenceArb(5), hint: fc.option(sentenceArb(4), { nil: undefined }) }),
      { maxLength: 7 },
    ),
  });
  const arb = fc.record({
    cols: fc.oneof(fc.integer({ min: 20, max: 55 }), fc.integer({ min: 20, max: 160 })),
    rows: fc.oneof(fc.integer({ min: 6, max: 14 }), fc.integer({ min: 6, max: 50 })),
    project: sentenceArb(8),
    thread: sentenceArb(8),
    status: sentenceArb(6),
    mode: sentenceArb(4),
    model: fc.option(sentenceArb(5), { nil: undefined }),
    harnessSpecs: fc.oneof(fc.array(harnessArb, { maxLength: 3 }), fc.array(harnessArb, { minLength: 5, maxLength: 9 })),
    selectedPick: fc.integer({ min: 0, max: 20 }),
    lines: fc.array(lineArb, { maxLength: 8 }),
    // Long on purpose: fc.array otherwise biases short and the long-draft case would be rare.
    draft: fc.array(tokenArb, { minLength: 25, maxLength: 45 }).map((ts) => ts.join("")),
    notice: fc.option(sentenceArb(12), { nil: undefined }),
    busy: fc.boolean(),
    pending: fc.integer({ min: 0, max: 4 }),
    dialog: fc.option(dialogArb, { nil: undefined }),
  });
  await fc.assert(
    fc.property(arb, (a) => {
      const harnesses: View["harnesses"] = a.harnessSpecs.map((h, idx) => ({
        id: `h${idx}`, label: h.label, limited: h.limited,
        ...(h.usage !== undefined ? { usage: h.usage } : {}),
        ...(h.resets !== undefined ? { resets: h.resets } : {}),
      }));
      const view: Partial<View> = {
        project: a.project, thread: a.thread, status: a.status, mode: a.mode,
        ...(a.model !== undefined ? { model: a.model } : {}),
        harnesses,
        ...(harnesses.length ? { selected: harnesses[a.selectedPick % harnesses.length]!.id } : {}),
        lines: a.lines.map((l) => ({
          role: l.role as Line["role"],
          ...(l.label !== undefined ? { label: l.label } : {}),
          text: l.text,
        })),
        draft: a.draft, busy: a.busy, pending: a.pending,
        ...(a.notice !== undefined ? { notice: a.notice } : {}),
        ...(a.dialog
          ? {
              dialog: {
                title: a.dialog.title,
                ...(a.dialog.detail !== undefined ? { detail: a.dialog.detail } : {}),
                ...(a.dialog.kind !== undefined ? { kind: a.dialog.kind } : {}),
                items: a.dialog.items.map((it, idx) => ({
                  id: `item-${idx}`, label: it.label,
                  ...(it.hint !== undefined ? { hint: it.hint } : {}),
                })),
              },
            }
          : {}),
      };
      if (a.cols < 38) seen.small++;
      if (a.rows < 9) seen.tinyRows++;
      if (a.dialog) seen.dialog++;
      if (a.pending > 0) seen.pending++;
      if (harnesses.length >= 5) seen.manyHarnesses++;
      if (/[\u3400-\u9fff👍👨]/.test(JSON.stringify(view))) seen.unicode++;
      if (displayWidth(a.draft) > a.cols) seen.longDraft++;

      const plain = stripAnsi(renderView(view, a.cols, a.rows));
      const outLines = plain.split("\n");
      assert.ok(outLines.length <= a.rows, `${a.cols}x${a.rows} rendered ${outLines.length} rows > height. view=${JSON.stringify(view).slice(0, 600)}`);
      for (const line of outLines) {
        assert.ok(displayWidth(line) <= a.cols, `${a.cols}x${a.rows} line width ${displayWidth(line)} > cols: ${JSON.stringify(line)}`);
      }
    }),
    options<[typeof arb extends fc.Arbitrary<infer T> ? T : never]>(65, {
      // Small and tiny, with a dialog, pending approvals, many harnesses, unicode and a long draft.
      examples: [[{
        cols: 20, rows: 6,
        project: "中文项目", thread: "thread", status: "ready", mode: "default", model: "m1",
        harnessSpecs: [
          { label: "H0", limited: false, usage: undefined, resets: undefined },
          { label: "H1", limited: false, usage: undefined, resets: undefined },
          { label: "H2", limited: false, usage: undefined, resets: undefined },
          { label: "H3", limited: false, usage: undefined, resets: undefined },
          { label: "H4", limited: false, usage: undefined, resets: undefined },
        ],
        selectedPick: 0,
        lines: [],
        draft: "word word word word word word",
        notice: undefined,
        busy: false,
        pending: 2,
        dialog: {
          title: "Pick", detail: "Detail", kind: "picker",
          items: [{ label: "Item", hint: undefined }],
        },
      }]],
    }),
  );
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `B26 generator never produced ${k}`);
});

// --- B27: header keeps selected harness (and its limit marker) at >=46 cols ---
test("B27: selected harness and its limit marker stay visible at 46+ columns", async () => {
  const seen = { lateSelected: 0, limitedSelected: 0, smallWidth: 0, many: 0 };
  const arb = fc.record({
    count: fc.integer({ min: 4, max: 10 }),
    selectedRaw: fc.integer({ min: 0, max: 9 }),
    flags: fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }),
    limitedSelected: fc.oneof(fc.constant(true), fc.constant(true), fc.constant(false)),
    resetsLong: fc.boolean(),
    cols: fc.oneof(fc.integer({ min: 46, max: 64 }), fc.integer({ min: 46, max: 160 })),
    rows: fc.integer({ min: 12, max: 30 }),
  });
  await fc.assert(
    fc.property(arb, (a) => {
      const selectedIdx = a.selectedRaw % a.count;
      const labels = Array.from({ length: a.count }, (_, idx) => `H${idx}Alpha`);
      const harnesses = labels.map((label, idx) => ({
        id: `h${idx}`, label,
        limited: idx === selectedIdx ? a.limitedSelected : a.flags[idx]!,
        usage: "session 10% used",
        resets: a.resetsLong ? "resets Saturday 7:30 AM" : "resets 6:56 AM",
      }));
      if (selectedIdx > 0) seen.lateSelected++;
      if (a.limitedSelected) seen.limitedSelected++;
      if (a.cols < 60) seen.smallWidth++;
      if (a.count >= 7) seen.many++;

      const plain = stripAnsi(renderView({
        project: "proj", thread: "thread", status: "ready", mode: "default", model: "m1",
        harnesses, selected: `h${selectedIdx}`,
        lines: [{ role: "user", text: "hello there" }],
        draft: "", busy: false, pending: 0,
      }, a.cols, a.rows));

      const marker = `[${labels[selectedIdx]}`;
      assert.ok(plain.includes(marker), `selected ${labels[selectedIdx]} not visible at ${a.cols}x${a.rows} among ${a.count}. frame=${JSON.stringify(plain.slice(0, 400))}`);
      if (a.limitedSelected) {
        const at = plain.indexOf(marker);
        const segment = plain.slice(at, plain.indexOf("]", at));
        assert.ok(segment.includes("limit"), `limit marker missing for selected ${labels[selectedIdx]} at ${a.cols}: ${JSON.stringify(segment)}`);
      }
    }),
    options<[typeof arb extends fc.Arbitrary<infer T> ? T : never]>(60, {
      examples: [[{
        count: 7, selectedRaw: 3,
        flags: [false, false, false, false, false, false, false, false, false, false],
        limitedSelected: true, resetsLong: false, cols: 50, rows: 20,
      }]],
    }),
  );
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `B27 generator never produced ${k}`);
});

// --- B28 (rendered): every drawn field is sanitized, ordinary markers survive ---
test("B28: rendered frame leaks no control/bidi from any View field and keeps ordinary text", async () => {
  let applications = 0;
  const evilsArb = fc.array(fc.constantFrom(...EVIL_TOKENS), { minLength: 1, maxLength: 6 });
  const wrap = (marker: string, evils: string[], slot: number): string =>
    `${marker.slice(0, 3)}${evils[slot % evils.length]}${evils[(slot + 2) % evils.length]}${marker.slice(3)}`;
  const assertNoLeak = (raw: string, label: string) => {
    const plain = stripAnsi(raw);
    assert.equal(FORBIDDEN_RE.test(plain), false, `${label}: control/bidi in stripped frame ${JSON.stringify(plain.slice(0, 300))}`);
    const residual = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
    assert.equal(/[\x1b\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(residual), false, `${label}: non-CSI escape/control leaked`);
    assert.equal(raw.includes("OSCSECRET") || raw.includes("DCSSECRET") || raw.includes("SECRET") || raw.includes("evil.example"), false, `${label}: evil payload reached screen`);
    return plain;
  };
  await fc.assert(
    fc.property(evilsArb, (evils) => {
      applications++;
      const w = (m: string, slot: number) => wrap(m, evils, slot);

      // Scenario A: transcript + header + composer fields.
      const rawA = renderView({
        project: w("PROJKEEPAA", 0), thread: w("THREADKEEPBB", 1), status: w("STATUSKEEPCC", 2),
        mode: w("MODEKEEPDDDD", 3), model: w("MODELKEEPEEEE", 4),
        harnesses: [
          { id: "ha", label: w("HARNAKEEPK", 5) },
          { id: "hb", label: w("HARNBKEEPK", 6), limited: true, resets: w("RESETKEEPK", 7), usage: w("USAGEKEEPK", 8) },
          { id: "hc", label: w("HARNCKEEPK", 9), usage: w("USAGECKEEP", 10) },
        ],
        selected: "hb",
        lines: [
          { role: "user", text: w("LINEUSERKEEP", 11) },
          { role: "assistant", label: w("AGENTKEEPK", 12), text: w("ASSISTKEEPK", 13) },
        ],
        draft: w("DRAFTKEEPK", 14), notice: w("NOTICEKEEPK", 15), busy: false, pending: 0,
      }, 120, 30);
      const plainA = assertNoLeak(rawA, "A");
      for (const m of ["PROJKEEPAA", "THREADKEEPBB", "STATUSKEEPCC", "MODEKEEPDDDD", "MODELKEEPEEEE", "HARNAKEEPK", "HARNBKEEPK", "RESETKEEPK", "LINEUSERKEEP", "ASSISTKEEPK", "DRAFTKEEPK", "NOTICEKEEPK"]) {
        assert.ok(plainA.includes(m), `A: ordinary marker ${m} lost`);
      }

      // Scenario B: welcome screen draws usage + resets.
      const rawB = renderView({
        project: w("PROJKEEPAA", 0), thread: "t", status: "ready", mode: "default", model: "m",
        harnesses: [
          { id: "ha", label: w("HARNAKEEPK", 5), usage: w("USAGEKEEPK", 8) },
          { id: "hb", label: w("HARNBKEEPK", 6), limited: true, resets: w("RESETKEEPK", 7) },
        ],
        selected: "ha", lines: [], draft: "", busy: false, pending: 0,
      }, 120, 30);
      const plainB = assertNoLeak(rawB, "B");
      for (const m of ["USAGEKEEPK", "RESETKEEPK", "HARNAKEEPK", "HARNBKEEPK"]) {
        assert.ok(plainB.includes(m), `B: ordinary marker ${m} lost`);
      }

      // Scenario C: dialog title/detail/item label/hint.
      const rawC = renderView({
        project: "proj", thread: "t", status: "ready", mode: "default", model: "m",
        harnesses: [{ id: "ha", label: "HA" }], selected: "ha",
        lines: [{ role: "user", text: "hi" }], draft: "", busy: false, pending: 0,
        dialog: {
          title: w("DIALOGKEEPK", 16), detail: w("DETAILKEEPK", 17), kind: "picker",
          items: [
            { id: "one", label: w("ITEMLABELK", 18), hint: w("HINTKEEPKKK", 19) },
            { id: "two", label: "Second", hint: "plain" },
          ],
        },
      }, 120, 30);
      const plainC = assertNoLeak(rawC, "C");
      for (const m of ["DIALOGKEEPK", "DETAILKEEPK", "ITEMLABELK", "HINTKEEPKKK"]) {
        assert.ok(plainC.includes(m), `C: ordinary marker ${m} lost`);
      }
    }),
    options<[string[]]>(30, { examples: [[["\x1b[31m"]]] }),
  );
  assert.ok(applications > 0);
});

// --- B29: pending approvals name the answering key at >=46x12 with no dialog ---
test("B29: pending > 0 with no dialog names ^R at 46x12 and up", async () => {
  const seen = { emptyLines: 0, someLines: 0, small: 0, manyPending: 0 };
  const arb = fc.record({
    cols: fc.oneof(fc.integer({ min: 46, max: 64 }), fc.integer({ min: 46, max: 160 })),
    rows: fc.oneof(fc.integer({ min: 12, max: 18 }), fc.integer({ min: 12, max: 50 })),
    pending: fc.oneof(fc.integer({ min: 1, max: 2 }), fc.integer({ min: 1, max: 9 })),
    variant: fc.oneof(fc.constant("empty" as const), fc.constant("some" as const)),
    lines: fc.array(
      fc.record({ role: fc.constantFrom("user", "assistant", "system"), text: sentenceArb(10) }),
      { maxLength: 6 },
    ),
    busy: fc.boolean(),
    draft: sentenceArb(10),
    notice: fc.option(sentenceArb(8), { nil: undefined }),
  });
  await fc.assert(
    fc.property(arb, (a) => {
      const lines: Line[] = a.variant === "empty" ? [] : a.lines.map((l) => ({ role: l.role as Line["role"], text: l.text }));
      if (a.variant === "empty") seen.emptyLines++; else seen.someLines++;
      if (a.cols < 60 || a.rows < 16) seen.small++;
      if (a.pending > 1) seen.manyPending++;
      const plain = stripAnsi(renderView({
        project: "proj", thread: "thread", status: "ready", mode: "default", model: "m1",
        harnesses: [{ id: "codex", label: "Codex" }, { id: "claude", label: "Claude" }],
        selected: "codex", lines, draft: a.draft, busy: a.busy, pending: a.pending,
        ...(a.notice !== undefined ? { notice: a.notice } : {}),
      }, a.cols, a.rows));
      assert.ok(plain.includes("^R"), `pending=${a.pending} at ${a.cols}x${a.rows} (${a.variant} lines) never names ^R. frame=${JSON.stringify(plain.slice(-400))}`);
    }),
    options<[typeof arb extends fc.Arbitrary<infer T> ? T : never]>(55, {
      examples: [
        [{ cols: 50, rows: 12, pending: 3, variant: "empty", lines: [], busy: false, draft: "", notice: undefined }],
        [{ cols: 50, rows: 12, pending: 3, variant: "some", lines: [{ role: "user", text: "hello" }], busy: false, draft: "", notice: undefined }],
      ],
    }),
  );
  for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `B29 generator never produced ${k}`);
});
