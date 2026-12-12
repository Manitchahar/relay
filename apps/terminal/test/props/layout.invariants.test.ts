import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { render as inkRender, renderToString as inkRenderToString } from "ink";
import type { Key } from "ink";

// Ink's renderToString options type has no `interactive` flag (it always
// renders), but passing it keeps CI behaviour identical to render(); route
// through a variable so the extra property is not a type error.
function renderToString(node: ReactNode, options?: { columns?: number; interactive?: boolean }): string {
  const allOptions = { columns: options?.columns ?? 80, interactive: true };
  return inkRenderToString(node, allOptions);
}

function makeKey(partial: Partial<Key>): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, super: false, hyper: false,
    capsLock: false, numLock: false, eventType: "press",
    ...partial,
  };
}
import stringWidth from "string-width";
import type { Controller, Intent, Line, View } from "../../src/api.ts";
import { Terminal } from "../../src/ui/index.tsx";
import { Header } from "../../src/ui/components/Header.tsx";
import { Footer } from "../../src/ui/components/Footer.tsx";
import { Transcript } from "../../src/ui/components/Transcript.tsx";
import { PickerDialog } from "../../src/ui/components/PickerDialog.tsx";
import { Composer } from "../../src/ui/components/Composer.tsx";
import { buildTranscriptRows, computeLayout, type TranscriptVisualRow } from "../../src/ui/layout.ts";
import {
  deleteWordBackward,
  displayWidth,
  findLineBoundary,
  moveCursorVertical,
  sanitizeControlText,
  toGraphemes,
  truncateEnd,
  truncateTitle,
  wrapComposerLines,
  wrapTextLines,
} from "../../src/ui/text.ts";
import { classifyKey } from "../../src/ui/keymap.ts";
import { colorProps, getTheme } from "../../src/ui/theme.ts";
import { words } from "./model.ts";

// B60/B61 are historical-bug property tests (see README in this directory).
// I-layout-N are implicit invariants for text/layout/theme/Header/Footer/Transcript.
// Counterexamples stay in the file as { todo } tests per the README rules; the
// ledger in ledger/layout.md records status, evidence and suggested fixes.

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
    lines: [{ role: "user", text: "hello there" }],
    draft: "",
    busy: false,
    ...overrides,
  };
}

class FakeController implements Controller {
  #view: View;
  #listeners = new Set<() => void>();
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
  };
  onQuit = (): (() => void) => () => {};
  dispose = (): void => {};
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

function renderTerminal(view: Partial<View>, cols: number, rows: number): string {
  const controller = new FakeController(view);
  return renderToString(createElement(Terminal, { controller, columns: cols, rows }), {
    columns: cols,
    interactive: true,
  });
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let at = 0;
  for (;;) {
    const found = haystack.indexOf(needle, at);
    if (found < 0) return count;
    count++;
    at = found + needle.length;
  }
}

// ---------------------------------------------------------------------------
// B60: emoji-heavy titles corrupted the header (harness pills drawn twice)
// at 120 and 80 columns. Regression test over every width 20..160.
// ---------------------------------------------------------------------------
test("B60: emoji/unicode titles never duplicate pills or wrap the header row, widths 20-160", () => {
  const theme = getTheme();
  const harnesses = [
    { id: "codex", label: "Codex" },
    { id: "claude", label: "Claude" },
    { id: "copilot", label: "Copilot" },
  ];
  // One entry per title class from the bug report. The keycap title also
  // carries variation selectors (U+2764 U+FE0F etc.) in its first graphemes.
  const classes: readonly (readonly [string, string, boolean])[] = [
    ["emoji", "🚀🔥✨💡🎉🚀🔥✨💡🎉", true],
    ["zwj-family", "👨‍👩‍👧‍👦".repeat(6), true],
    ["flags", "🇺🇸🇨🇦🇬🇧".repeat(2) + "🇦🇧🇨".repeat(4), true],
    ["keycaps+vs16", "1️⃣❤️✈️☀️".repeat(6), true],
    ["cjk", "中文测试标题中文".repeat(4), true],
    ["combining", "e\u0301".repeat(20) + "cafe\u0301 ".repeat(4), true],
    // Lone surrogates are sanitized to U+FFFD, so width is exact as well.
    ["lone-surrogates", "\uD800x\uDC00".repeat(8), true],
  ];
  for (const [name, title, widthIsExact] of classes) {
    for (let width = 20; width <= 160; width++) {
      const raw = renderToString(
        createElement(Header, {
          project: title,
          thread: `${title} fix`,
          harnesses,
          selected: "codex",
          width,
          compact: width < 60,
          theme,
        }),
        { columns: width, interactive: true },
      );
      const plain = stripAnsi(raw);
      const lines = plain.split("\n");
      assert.equal(lines.length, 1, `${name} at ${width} cols: header wrapped to ${lines.length} lines: ${JSON.stringify(plain)}`);
      assert.equal(countOccurrences(plain, "[Codex]"), 1, `${name} at ${width}: selected pill not exactly once: ${JSON.stringify(plain)}`);
      assert.ok(countOccurrences(plain, "Claude") <= 1, `${name} at ${width}: Claude pill drawn twice: ${JSON.stringify(plain)}`);
      assert.ok(countOccurrences(plain, "Copilot") <= 1, `${name} at ${width}: Copilot pill drawn twice: ${JSON.stringify(plain)}`);
      const rowWidth = displayWidth(lines[0]!);
      assert.ok(rowWidth <= width, `${name} at ${width}: row width ${rowWidth} overflows: ${JSON.stringify(plain)}`);
      if (widthIsExact) {
        assert.equal(rowWidth, width, `${name} at ${width}: row width ${rowWidth} != ${width}: ${JSON.stringify(plain)}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// B61: long titles are cut at a word boundary with an ellipsis (grapheme-safe
// fallback inside the first word when it alone does not fit); tool output and
// paths stay on grapheme truncation.
// ---------------------------------------------------------------------------
test("B61: long titles are cut at a word boundary, never mid-word", () => {
  const theme = getTheme();
  const cases: readonly (readonly [string, number])[] = [
    ["hello world this is a long title", 10],
    ["alpha beta gamma delta epsilon", 12],
    ["fix the parser edge cases now", 14],
    ["one two three four five six seven", 9],
  ];
  for (const [text, maxCols] of cases) {
    const out = truncateTitle(text, maxCols);
    assert.ok(displayWidth(out) <= maxCols, `width exceeded for ${JSON.stringify(text)} at ${maxCols}`);
    if (displayWidth(text) <= maxCols) continue;
    assert.ok(out.endsWith("…"), `truncated ${JSON.stringify(out)} must end with ellipsis`);
    const core = out.slice(0, -1);
    const next = text[core.length];
    assert.ok(
      core === "" || core.endsWith(" ") || next === undefined || /\s/.test(next),
      `cut mid-word: ${JSON.stringify(text)} at ${maxCols} -> ${JSON.stringify(out)}`,
    );
  }
  // When the first word alone does not fit, cut inside it at a grapheme boundary.
  assert.equal(truncateTitle("supercalifragilistic title", 10), "supercali…");
  assert.equal(truncateTitle("👍🏽👍🏽👍🏽👍🏽👍🏽 title", 7), "👍🏽👍🏽👍🏽…");

  // Header and thread picker labels inherit word-boundary title truncation.
  const longTitle = "hello world this is a long title";
  const headerPlain = stripAnsi(
    renderToString(
      createElement(Header, {
        project: longTitle,
        thread: longTitle,
        harnesses: [{ id: "codex", label: "Codex" }],
        selected: "codex",
        width: 22,
        compact: true,
        theme,
      }),
      { columns: 22, interactive: true },
    ),
  );
  const assertCutAtWordBoundary = (rendered: string, full: string, label: string) => {
    const match = rendered.match(/(hello[^…\n]*)…/);
    assert.ok(match, `${label} missing truncated title from ${JSON.stringify(rendered)}`);
    const core = match[1]!;
    assert.ok(full.startsWith(core), `${label} mutated title prefix: ${JSON.stringify(core)}`);
    assert.ok(/\s/.test(full[core.length] ?? " "), `${label} cut title mid-word: ${JSON.stringify(rendered)}`);
  };
  assertCutAtWordBoundary(headerPlain, longTitle, "Header");

  const pickerPlain = stripAnsi(
    renderToString(
      createElement(PickerDialog, {
        dialog: {
          kind: "picker",
          title: "Threads",
          items: [{ id: "t1", label: longTitle }],
        },
        filteredItems: [{ id: "t1", label: longTitle }],
        highlightIndex: 0,
        filterQuery: "",
        bodyRows: 4,
        width: 20,
        theme,
      }),
      { columns: 20, interactive: true },
    ),
  );
  assertCutAtWordBoundary(pickerPlain, longTitle, "PickerDialog");
  assert.ok(pickerPlain.includes("hello world this…"), `PickerDialog missing word-cut thread title: ${JSON.stringify(pickerPlain)}`);

  // Tool output keeps grapheme-end truncation rather than dropping the long second token.
  const toolRows = buildTranscriptRows(
    [{ role: "tool", label: "edit", text: "edit src/very/long/path/component" }],
    26,
    { compact: true, noColor: true },
  );
  assert.ok(toolRows[0]!.text.startsWith("edit src/"), `tool output over-trimmed at word boundary: ${JSON.stringify(toolRows[0]!.text)}`);
});

// ---------------------------------------------------------------------------
// I-layout-1: Relay's width equals string-width (the width Ink uses) for
// every Unicode code point. Complete enumeration 0..0x10FFFF.
// ---------------------------------------------------------------------------
test("I-layout-1: displayWidth(cp) === stringWidth(cp) for every code point 0..0x10FFFF", () => {
  // Batch with "\n" separators: grapheme rules GB4/GB5 break around the
  // separator, so every code point forms its own segment inside the chunk
  // and the chunk width is the sum of the per-code-point widths. Controls
  // and surrogates (which would interact with ANSI stripping or pairing)
  // are checked one by one. See the ledger for the completeness argument.
  const excluded = (cp: number): boolean =>
    cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0xd800 && cp <= 0xdfff);
  let checked = 0;
  let chunk = "";
  let chunkStart = 0;
  let chunkCount = 0;
  const flush = () => {
    if (chunkCount === 0) return;
    assert.equal(
      displayWidth(chunk),
      stringWidth(chunk),
      `width mismatch in batch starting at U+${chunkStart.toString(16)} (${chunkCount} code points)`,
    );
    chunk = "";
    chunkCount = 0;
  };
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    checked++;
    if (excluded(cp)) {
      flush();
      const ch = String.fromCodePoint(cp);
      assert.equal(displayWidth(ch), stringWidth(ch), `U+${cp.toString(16)}: Relay ${displayWidth(ch)} != string-width ${stringWidth(ch)}`);
      continue;
    }
    if (chunkCount === 0) chunkStart = cp;
    chunk += String.fromCodePoint(cp) + "\n";
    chunkCount++;
    if (chunkCount >= 1000) flush();
  }
  flush();
  assert.equal(checked, 0x110000);
});

// I-layout-2 (FIXED): sanitizeControlText replaces unpaired surrogates with
// U+FFFD (width 1) while preserving valid surrogate pairs and keeping
// displayWidth === stringWidth (I-layout-1).
test("I-layout-2: sanitizeControlText replaces lone surrogates with U+FFFD (width 1)", () => {
  assert.equal(sanitizeControlText("\uD800"), "\uFFFD");
  assert.equal(sanitizeControlText("\uDC00"), "\uFFFD");
  assert.equal(displayWidth(sanitizeControlText("\uD800")), 1);
  assert.equal(displayWidth(sanitizeControlText("\uDC00")), 1);
  assert.equal(sanitizeControlText("\uD800\x07\uDC00"), "\uFFFD\uFFFD");
  assert.equal(sanitizeControlText("👍"), "👍");
  assert.equal(displayWidth(sanitizeControlText("👍")), 2);
  const headerPlain = stripAnsi(
    renderToString(
      createElement(Header, {
        project: "\uD800title",
        thread: "t",
        harnesses: [{ id: "codex", label: "Codex" }],
        selected: "codex",
        width: 80,
        compact: false,
        theme: getTheme(),
      }),
      { columns: 80, interactive: true },
    ),
  );
  assert.equal(displayWidth(headerPlain), 80);
});

// I-layout-3 (RESTATED): Relay's width function agrees with Ink's own
// string-width for valid and invalid regional-indicator sequences.
test("I-layout-3: displayWidth agrees with string-width on regional-indicator sequences", () => {
  for (const seq of ["\u{1F1E6}", "\u{1F1E7}", "\u{1F1E6}\u{1F1E7}", "\u{1F1FA}\u{1F1F8}", "\u{1F1E6}\u{1F1E7}\u{1F1E8}"]) {
    assert.equal(displayWidth(seq), stringWidth(seq));
  }
});

// ---------------------------------------------------------------------------
// I-layout-4: truncation never exceeds maxCols, never splits a grapheme,
// and its kept core grows monotonically with maxCols. Bounded: every
// sequence up to length 3 over a 12-grapheme hostile-width alphabet,
// widths 0..12.
// ---------------------------------------------------------------------------
test("I-layout-4: truncateEnd fits, is grapheme-safe and monotone (bounded exhaustive)", () => {
  const alphabet = ["a", " ", "中", "👍🏽", "👨‍👩‍👧‍👦", "🇦🇧", "1️⃣", "e\u0301", "❤️", "\uD800", "가", "…"];
  for (const parts of words(alphabet, 3)) {
    const text = parts.join("");
    const clean = sanitizeControlText(text, { multiline: false });
    const cleanGraphemes = toGraphemes(clean);
    let prevCore: string | null = null;
    for (let maxCols = 0; maxCols <= 12; maxCols++) {
      const out = truncateEnd(text, maxCols);
      assert.ok(
        displayWidth(out) <= maxCols,
        `truncateEnd(${JSON.stringify(text)}, ${maxCols}) = ${JSON.stringify(out)} has width ${displayWidth(out)}`,
      );
      let core = out;
      if (maxCols === 0) {
        assert.equal(out, "", `zero budget must yield empty output for ${JSON.stringify(text)}`);
      } else if (displayWidth(clean) <= maxCols) {
        assert.equal(out, clean, `fitting text changed: ${JSON.stringify(text)} at ${maxCols}`);
      } else if (maxCols > 1) {
        assert.ok(out.endsWith("…"), `truncated output lacks ellipsis: ${JSON.stringify(out)}`);
        core = out.slice(0, -1);
        const coreGraphemes = toGraphemes(core);
        assert.deepEqual(
          coreGraphemes,
          cleanGraphemes.slice(0, coreGraphemes.length),
          `grapheme split or skip: ${JSON.stringify(text)} at ${maxCols} -> ${JSON.stringify(out)}`,
        );
      }
      if (prevCore !== null) {
        assert.ok(core.startsWith(prevCore), `core not monotone at ${maxCols} for ${JSON.stringify(text)}: ${JSON.stringify(prevCore)} then ${JSON.stringify(core)}`);
      }
      prevCore = core;
    }
  }
});

// ---------------------------------------------------------------------------
// I-layout-5: sanitizeControlText on every single code point leaves no
// C0/C1/DEL control, no ESC, and none of the bidi controls Relay lists.
// Complete enumeration, both modes.
// ---------------------------------------------------------------------------
test("I-layout-5: sanitizeControlText(single code point) leaves no control or listed bidi char, all code points", () => {
  const forbidden = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    const ch = String.fromCodePoint(cp);
    for (const multiline of [false, true]) {
      const out = sanitizeControlText(ch, { multiline });
      const probe = multiline ? out.replace(/\n/g, "") : out;
      assert.equal(forbidden.test(probe), false, `U+${cp.toString(16)} multiline=${multiline} -> ${JSON.stringify(out)}`);
      assert.equal(out.includes("\n"), multiline && (cp === 0x0a || cp === 0x0d), `U+${cp.toString(16)} multiline=${multiline} newline misuse: ${JSON.stringify(out)}`);
    }
  }
});

// I-layout-6 (FIXED): removes every Bidi_Control including U+061C/U+200E/U+200F, while keeping ZWJ/ZWNJ.
test("I-layout-6: sanitizeControlText removes every Unicode Bidi_Control character", () => {
  for (const cp of [0x061c, 0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069]) {
    assert.equal(sanitizeControlText(String.fromCodePoint(cp)), "", `U+${cp.toString(16)} survived`);
  }
  assert.equal(sanitizeControlText("a\u200cb\u200dc"), "a\u200cb\u200dc");
  assert.equal(sanitizeControlText("👨‍👩‍👧‍👦"), "👨‍👩‍👧‍👦");
});

// ---------------------------------------------------------------------------
// I-layout-7: sanitizeControlText is idempotent and leaves no forbidden
// char on every sequence up to length 4 over a hostile alphabet, both
// modes, plus targeted sequence-joining constructions (removing one
// escape can join surrounding bytes into a new escape).
// ---------------------------------------------------------------------------
test("I-layout-7: sanitizeControlText is idempotent on hostile short sequences (bounded exhaustive + joins)", () => {
  const forbidden = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
  const alphabet = ["\x1b", "[", "]", "P", "\\", ";", "a", "3", "m", "\x07", "\u202e", "\u2066", "\r", "\n", "\t", "\x9b"];
  for (const parts of words(alphabet, 4)) {
    const input = parts.join("");
    for (const multiline of [false, true]) {
      const once = sanitizeControlText(input, { multiline });
      assert.equal(forbidden.test(once), false, `forbidden char survives: ${JSON.stringify(input)} -> ${JSON.stringify(once)}`);
      assert.equal(sanitizeControlText(once, { multiline }), once, `not idempotent: ${JSON.stringify(input)} -> ${JSON.stringify(once)}`);
    }
  }
  const esc = "\x1b";
  const joins = [
    `${esc}${esc}Pabc${esc}\\]evil\x07`,
    `${esc}${esc}[31m]evil\x07`,
    `${esc}${esc}Pabc${esc}\\[31mEVIL`,
    `${esc}]0;title${esc}[31mREST`,
    `\r\x00\n`,
    `${esc}\u202e[31m`,
    `\x9b\u202e31m`,
    `${esc}${esc}]0;evil\x07X`,
    `${esc}[${esc}]0;e\x07m`,
  ];
  for (const input of joins) {
    for (const multiline of [false, true]) {
      const once = sanitizeControlText(input, { multiline });
      assert.equal(forbidden.test(once), false, `join construction leaked control: ${JSON.stringify(input)} -> ${JSON.stringify(once)}`);
      assert.equal(sanitizeControlText(once, { multiline }), once, `join construction not idempotent: ${JSON.stringify(input)} -> ${JSON.stringify(once)}`);
    }
  }
});

// I-layout-8 (FIXED): wrapWithLead slices para by consumed grapheme count, preserving original characters.
test("I-layout-8: user/system transcript rows join back to the line text (modulo wrap whitespace)", () => {
  const rows = buildTranscriptRows([{ role: "user", text: "e\u0301" }], 20, { compact: false, noColor: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.text, "e\u0301");
  const joined = rows.map((r) => r.text).join("").normalize("NFC").replace(/\s+/g, "");
  assert.equal(joined, "é", `rows=${JSON.stringify(rows.map((r) => r.prefix + r.text))}`);

  const compactRows = buildTranscriptRows([{ role: "user", text: "e\u0301a" }], 8, { compact: true, noColor: true });
  assert.deepEqual(compactRows.map((r) => r.prefix + r.text), ["you: e\u0301a"]);

  const wrappedRows = buildTranscriptRows([{ role: "user", text: "e\u0301 hello world" }], 14, { compact: true, noColor: true });
  assert.equal(wrappedRows[0]!.text.startsWith("e\u0301"), true);
  assert.equal(wrappedRows.map((r) => r.text).join("").normalize("NFC").replace(/\s+/g, ""), "éhelloworld");

  // Every message of up to 5 pieces, in windows narrow enough to wrap it: an
  // emoji or accent is several code units long, so a miscount repeats text or pushes it past the edge.
  const squash = (t: string) => t.normalize("NFC").replace(/\s+/g, "");
  let wrappedCases = 0;
  for (const word of words(["e\u0301", "👩‍👩‍👧", "字", "ab", " "], 5)) {
    const text = word.join("");
    for (const compact of [true, false]) {
      const got = buildTranscriptRows([{ role: "user", text }], 12, { compact, noColor: true });
      if (got.length > 1) wrappedCases++;
      const all = squash(got.map((r) => r.text).join(""));
      const wide = got.find((r) => displayWidth(r.prefix + r.text) > 12);
      if (wide) assert.fail(`${JSON.stringify(text)} compact=${compact} has a row wider than the window: ${JSON.stringify(wide.prefix + wide.text)}`);
      if (all !== squash(text)) assert.fail(`${JSON.stringify(text)} compact=${compact} was shown as ${JSON.stringify(got.map((r) => r.text))}`);
    }
  }
  assert.ok(wrappedCases > 1000, `only ${wrappedCases} messages wrapped`);
});

// ---------------------------------------------------------------------------
// I-layout-9: wrapTextLines lines fit maxCols (allowing one wide grapheme
// plus zero-width marks to exceed only when nothing narrower exists) and
// joining the lines gives the text back up to NFC normalisation.
// Bounded: sequences up to length 4 over a 7-token alphabet, widths 1..8.
// ---------------------------------------------------------------------------
test("I-layout-9: wrapTextLines fits and joins back (NFC) (bounded exhaustive)", () => {
  const alphabet = ["a", "bb", " ", "中", "👍", "e\u0301", "\u0301"];
  for (const parts of words(alphabet, 4)) {
    const text = parts.join("");
    const clean = sanitizeControlText(text, { multiline: true });
    for (let maxCols = 1; maxCols <= 8; maxCols++) {
      const lines = wrapTextLines(text, maxCols);
      assert.equal(
        lines.join("").normalize("NFC"),
        clean.normalize("NFC"),
        `wrap(join) mismatch for ${JSON.stringify(text)} at ${maxCols}: ${JSON.stringify(lines)}`,
      );
      for (const line of lines) {
        const w = displayWidth(line);
        if (w <= maxCols) continue;
        const visible = toGraphemes(line).filter((g) => displayWidth(g) > 0);
        assert.equal(visible.length, 1, `line ${JSON.stringify(line)} width ${w} > ${maxCols} for ${JSON.stringify(text)}`);
        assert.equal(w, displayWidth(visible[0]!), `excused line is not a single wide grapheme: ${JSON.stringify(line)}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// I-layout-10: header+notice+meta+body+composer+footer rows sum to the
// (clamped) terminal height for every size 1..200 x 1..60.
// ---------------------------------------------------------------------------
test("I-layout-10: computeLayout row budgets sum to the terminal height, every size 1..200x1..60", () => {
  for (let cols = 1; cols <= 200; cols++) {
    for (let rows = 1; rows <= 60; rows++) {
      for (const composerLines of [0, 1, 2, 3, 5, 6, 7, 100]) {
        for (const noticeLines of [0, 1, 2, 3, 100]) {
          const layout = computeLayout(cols, rows, composerLines, noticeLines);
          assert.equal(layout.columns, Math.max(20, cols));
          assert.equal(layout.rows, Math.max(6, rows));
          const sum = layout.headerRows + layout.noticeRows + layout.metaRows + layout.bodyRows + layout.composerRows + layout.footerRows;
          assert.equal(sum, layout.rows, `${cols}x${rows} comp=${composerLines} notice=${noticeLines}: sum ${sum} != ${layout.rows} (${JSON.stringify(layout)})`);
          assert.ok(layout.bodyRows >= 2, `bodyRows ${layout.bodyRows} < 2 at ${cols}x${rows}`);
          assert.ok(layout.composerRows >= 1 && layout.composerRows <= layout.maxComposerRows);
          assert.ok(layout.noticeRows >= 0);
          assert.ok(layout.composerTextWidth >= 4);
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// I-layout-11: the rendered Terminal frame is exactly `rows` lines tall
// (and never wider than the terminal) across the threshold grid and every
// dialog kind. TESTED on the stated grid (rendering every size is too slow).
// ---------------------------------------------------------------------------
test("I-layout-11: rendered frame height equals terminal height across thresholds and dialog kinds (grid)", () => {
  const dialogs: readonly (readonly [string, View["dialog"] | undefined])[] = [
    ["none", undefined],
    ["picker", { title: "Pick", kind: "picker", items: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] }],
    ["decision", { title: "Allow?", kind: "decision", detail: "run it?", items: [{ id: "allow", label: "Allow" }, { id: "decline", label: "Decline" }] }],
    ["confirm", { title: "Sure?", kind: "confirm", items: [{ id: "cancel", label: "Cancel" }, { id: "send", label: "Send" }] }],
    ["help", { title: "Help", kind: "help", detail: "one\ntwo\nthree", items: [] }],
  ];
  const check = (view: Partial<View>, cols: number, rows: number, label: string) => {
    const plain = stripAnsi(renderTerminal(view, cols, rows));
    const lines = plain.split("\n");
    assert.equal(lines.length, rows, `${label} at ${cols}x${rows}: rendered ${lines.length} lines`);
    for (const line of lines) {
      assert.ok(displayWidth(line) <= Math.max(20, cols), `${label} at ${cols}x${rows}: line width ${displayWidth(line)}: ${JSON.stringify(line)}`);
    }
  };
  for (const cols of [20, 59, 60, 100, 200]) {
    for (const rows of [6, 9, 16, 60]) {
      for (const [name, dialog] of dialogs) {
        check({ ...(dialog ? { dialog } : {}) }, cols, rows, `dialog=${name}`);
      }
    }
  }
  const helpDialog = dialogs[4]![1]!;
  for (const rows of [1, 5, 7, 8, 10, 15, 28, 29]) {
    check({}, 60, rows, "row-sweep");
    check({ dialog: helpDialog }, 60, rows, "row-sweep-help");
  }
  // Welcome screen (no lines) with 0 and many harnesses.
  for (const nh of [0, 9]) {
    const harnesses = Array.from({ length: nh }, (_, i) => ({ id: `h${i}`, label: `Harness${i}` }));
    for (const [cols, rows] of [[20, 6], [60, 16], [20, 16]] as const) {
      check({ lines: [], harnesses, ...(nh ? { selected: "h0" } : {}) }, cols, rows, `welcome nh=${nh}`);
    }
  }
  // Notice + long draft variants.
  const pickerDialog = dialogs[1]![1]!;
  for (const [cols, rows] of [[20, 6], [60, 16]] as const) {
    check(
      {
        notice: "a notice that is quite long and wraps around the small terminal width yes",
        draft: "a draft that also goes on and on and on and on",
        dialog: pickerDialog,
      },
      cols,
      rows,
      "notice+draft",
    );
  }
});

// ---------------------------------------------------------------------------
// I-layout-12: compact/tiny classification is a pure threshold function of
// the clamped size (no dependence on composer/notice counts), so resizing
// across a threshold flips it exactly once. Every size 1..200 x 1..60.
// ---------------------------------------------------------------------------
test("I-layout-12: isCompact/isTiny are pure size thresholds (every size 1..200x1..60)", () => {
  for (let cols = 1; cols <= 200; cols++) {
    for (let rows = 1; rows <= 60; rows++) {
      const clampedCols = Math.max(20, cols);
      const clampedRows = Math.max(6, rows);
      for (const composerLines of [0, 1, 100]) {
        for (const noticeLines of [0, 100]) {
          const layout = computeLayout(cols, rows, composerLines, noticeLines);
          assert.equal(layout.isCompact, clampedCols < 60 || clampedRows < 16, `isCompact at ${cols}x${rows}`);
          assert.equal(layout.isTiny, clampedCols < 38 || clampedRows < 9, `isTiny at ${cols}x${rows}`);
        }
      }
    }
  }
});

// I-layout-13 (FIXED): maxComposerRows and maxNoticeRows step at most +1 per terminal row.
test("I-layout-13: bodyRows never decreases when the terminal grows by one row", () => {
  for (const cols of [20, 40, 80]) {
    for (const composerLines of [0, 1, 2, 3, 4, 5, 6, 7, 100]) {
      for (const noticeLines of [0, 1, 2, 3, 100]) {
        for (let r = 1; r < 60; r++) {
          const prev = computeLayout(cols, r, composerLines, noticeLines);
          const next = computeLayout(cols, r + 1, composerLines, noticeLines);
          assert.ok(
            next.bodyRows >= prev.bodyRows,
            `bodyRows shrank at ${cols}x${r}->${r + 1} comp=${composerLines} notice=${noticeLines}: ${prev.bodyRows}->${next.bodyRows}`,
          );
        }
      }
    }
  }
});

// ---------------------------------------------------------------------------
// I-layout-14: the Transcript visible window is always a contiguous slice
// of the clamped length: nothing skipped, nothing repeated.
// Bounded: rows 1..7, bodyRows 1..4, offsets -2..n+2, rendered.
// ---------------------------------------------------------------------------
test("I-layout-14: Transcript visible window is contiguous and clamped (bounded rendered exhaustive)", () => {
  const theme = getTheme();
  for (let n = 1; n <= 7; n++) {
    for (let bodyRows = 1; bodyRows <= 4; bodyRows++) {
      for (let offset = -2; offset <= n + 2; offset++) {
        const rows: TranscriptVisualRow[] = Array.from({ length: n }, (_, i) => ({
          key: `k${i}`,
          role: "user",
          prefix: "",
          text: `ROW${i}X`,
          isHeaderLine: false,
        }));
        const plain = stripAnsi(
          renderToString(
            createElement(Transcript, { rows, bodyRows, scrollOffset: offset, width: 40, compact: true, project: "p", theme }),
            { columns: 40, interactive: true },
          ),
        );
        const got = plain.split("\n").map((l) => l.trim()).filter((l) => l !== "");
        const maxScroll = Math.max(0, n - bodyRows);
        const clamped = Math.min(Math.max(0, offset), maxScroll);
        const end = n - clamped;
        const start = Math.max(0, end - bodyRows);
        const expected = Array.from({ length: end - start }, (_, i) => `ROW${start + i}X`);
        assert.deepEqual(got, expected, `n=${n} body=${bodyRows} offset=${offset}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// I-layout-15: picker and composer visible windows always contain the
// anchored row (highlighted item / cursor row) and are contiguous.
// Bounded rendered grids.
// ---------------------------------------------------------------------------
test("I-layout-15: PickerDialog highlight and Composer cursor row stay visible (bounded rendered exhaustive)", () => {
  const theme = getTheme();
  // PickerDialog: no detail, no filter.
  for (let n = 0; n <= 7; n++) {
    for (let bodyRows = 3; bodyRows <= 6; bodyRows++) {
      for (let highlight = 0; highlight < Math.max(1, n); highlight++) {
        const items = Array.from({ length: n }, (_, i) => ({ id: `i${i}`, label: `ITEM${i}Z` }));
        const plain = stripAnsi(
          renderToString(
            createElement(PickerDialog, {
              dialog: { title: "Pick", kind: "picker", items },
              filteredItems: items,
              highlightIndex: highlight,
              filterQuery: "",
              bodyRows,
              width: 60,
              theme,
            }),
            { columns: 60, interactive: true },
          ),
        );
        const present = items.map((_, i) => i).filter((i) => plain.includes(`ITEM${i}Z`));
        for (let i = 1; i < present.length; i++) {
          assert.equal(present[i], present[i - 1]! + 1, `picker window not contiguous n=${n} body=${bodyRows} h=${highlight}: ${present}`);
        }
        if (n > 0) {
          assert.ok(present.includes(highlight), `highlight ${highlight} not visible n=${n} body=${bodyRows}: ${JSON.stringify(plain)}`);
          assert.equal(present.length, Math.min(n, bodyRows - 1), `picker window size n=${n} body=${bodyRows}`);
        }
      }
    }
  }
  // Composer: numbered words so every visual row's text is unique.
  const text = Array.from({ length: 30 }, (_, i) => `w${String(i).padStart(2, "0")}`).join(" ");
  const graphemes = toGraphemes(text);
  for (const width of [16, 24, 32]) {
    for (let composerRows = 1; composerRows <= 3; composerRows++) {
      for (let cursor = 0; cursor <= graphemes.length; cursor += 5) {
        const wrapped = wrapComposerLines(graphemes, cursor, width - 2);
        const plain = stripAnsi(
          renderToString(
            createElement(Composer, {
              wrapped,
              hasDraft: true,
              composerRows,
              noticeRows: 0,
              noticeLines: [],
              showMeta: false,
              width,
              compact: true,
              mode: "default",
              status: "ready",
              busy: false,
              spinnerChar: "⠋",
              scrollOffset: 0,
              hasDialog: false,
              theme,
            }),
            { columns: width, interactive: true },
          ),
        );
        const rowTexts = wrapped.rows.map((r) => r.graphemes.join(""));
        // Ink trims trailing spaces of a rendered line, so compare trimmed.
        const presentIdx = rowTexts.map((t, i) => (t.trim() !== "" && plain.includes(t.trim()) ? i : -1)).filter((i) => i >= 0);
        assert.ok(presentIdx.includes(wrapped.cursorRow), `cursor row ${wrapped.cursorRow} not visible width=${width} rows=${composerRows} cursor=${cursor}: rows=${JSON.stringify(rowTexts)} out=${JSON.stringify(plain)}`);
        for (let i = 1; i < presentIdx.length; i++) {
          assert.equal(presentIdx[i], presentIdx[i - 1]! + 1, `composer window not contiguous: ${presentIdx}`);
        }
        assert.equal(presentIdx.length, Math.min(composerRows, wrapped.rows.length), `composer window size width=${width} rows=${composerRows} cursor=${cursor}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// I-layout-16: scroll anchoring through the real interactive Terminal:
// streaming lines while scrolled keeps the same first visible row (badge
// grows by the added row count); at the bottom it follows the tail;
// resizing clamps the offset into range; Esc returns to the bottom.
// ---------------------------------------------------------------------------
class FakeStdin extends PassThrough {
  isTTY = true;
  rawMode = false;
  setRawMode(flag: boolean): this {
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
  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.emit("resize");
  }
  latestFrame(): string {
    const all = stripAnsi(this.chunks.join(""));
    const at = all.lastIndexOf("❯❯▂");
    return at >= 0 ? all.slice(at) : all;
  }
}

async function waitFor(label: string, condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("I-layout-16: scroll offset stays anchored while streaming, and clamps on resize (interactive)", async () => {
  const lines: Line[] = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 ? "assistant" : "user") as Line["role"],
    text: `Turn message number ${i}`,
  }));
  const controller = new FakeController({ lines });
  const stdin = new FakeStdin();
  const stdout = new FakeStdout(80, 24);
  const instance = inkRender(createElement(Terminal, { controller }), {
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    stderr: stdout as unknown as NodeJS.WriteStream,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
  });
  const visibleTurns = (): number[] =>
    [...stdout.latestFrame().matchAll(/Turn message number (\d+)/g)].map((m) => Number(m[1]));
  const badge = (): number | null => {
    const m = stdout.latestFrame().match(/↑ (\d+)L/);
    return m ? Number(m[1]) : null;
  };
  try {
    await waitFor("initial tail visible", () => visibleTurns().includes(29));

    // Scroll up one page; remember the anchored first visible row.
    stdin.write("\x1b[5~");
    await waitFor("scroll badge appears", () => badge() !== null);
    const badgeBefore = badge()!;
    const firstBefore = visibleTurns()[0]!;
    assert.ok(badgeBefore > 0);

    // Stream five more lines: the offset must absorb exactly the added rows.
    const more: Line[] = Array.from({ length: 5 }, (_, i) => ({ role: "user", text: `Turn message number ${30 + i}` }));
    const rowsBefore = buildTranscriptRows(lines, 80, { compact: false, noColor: true }).length;
    const rowsAfter = buildTranscriptRows([...lines, ...more], 80, { compact: false, noColor: true }).length;
    controller.setView({ lines: [...lines, ...more] });
    await waitFor("badge absorbs streamed rows", () => badge() === badgeBefore + (rowsAfter - rowsBefore));
    assert.equal(visibleTurns()[0], firstBefore, "first visible row moved while streaming");

    // Resize smaller: the offset clamps to the new maximum.
    const small = computeLayout(46, 12, 1, 0);
    const smallRows = buildTranscriptRows([...lines, ...more], 46, { compact: small.isCompact, noColor: true }).length;
    const expectedClamped = Math.min(badgeBefore + (rowsAfter - rowsBefore), Math.max(0, smallRows - small.bodyRows));
    stdout.resize(46, 12);
    await waitFor("badge clamped after resize", () => badge() === expectedClamped);
    const turns = visibleTurns();
    for (let i = 1; i < turns.length; i++) {
      assert.equal(turns[i], turns[i - 1]! + 1, `visible turns not contiguous after resize: ${turns}`);
    }

    // Esc while idle/scrolled returns to the bottom (no badge, tail visible).
    stdin.write("\x1b");
    await waitFor("back at bottom", () => badge() === null && visibleTurns().includes(34));
  } finally {
    instance.unmount();
  }
});

// ---------------------------------------------------------------------------
// I-layout-17: cursor line helpers match their specification on every
// short grapheme sequence. Bounded: length <= 5 over {a, \n, 中, é}.
// ---------------------------------------------------------------------------
test("I-layout-17: moveCursorVertical/findLineBoundary/deleteWordBackward match spec (bounded exhaustive)", () => {
  const alphabet = ["a", "\n", "中", "é"];
  for (const graphemes of words(alphabet, 5)) {
    const g = [...graphemes];
    const lines: (readonly [number, number])[] = [];
    let start = 0;
    for (let i = 0; i < g.length; i++) {
      if (g[i] === "\n") {
        lines.push([start, i]);
        start = i + 1;
      }
    }
    lines.push([start, g.length]);
    for (let cursor = 0; cursor <= g.length; cursor++) {
      const lineIdx = lines.findIndex(([a, b]) => cursor >= a && cursor <= b);
      for (const dir of [-1, 1] as const) {
        const moved = moveCursorVertical(g, cursor, dir);
        const target = lineIdx + dir;
        if (target < 0 || target >= lines.length) {
          assert.equal(moved, null, `vertical ${dir} from ${cursor} in ${JSON.stringify(g)} should be null`);
        } else {
          const [curStart] = lines[lineIdx]!;
          const [tStart, tEnd] = lines[target]!;
          assert.equal(moved, Math.min(tEnd, tStart + (cursor - curStart)), `vertical ${dir} from ${cursor} in ${JSON.stringify(g)}`);
        }
      }
      const [lStart, lEnd] = lines[lineIdx]!;
      assert.equal(findLineBoundary(g, cursor, "start"), lStart);
      assert.equal(findLineBoundary(g, cursor, "end"), lEnd);

      const deleted = deleteWordBackward(g, cursor);
      let pos = cursor;
      while (pos > 0 && /\s/.test(g[pos - 1]!)) pos--;
      while (pos > 0 && !/\s/.test(g[pos - 1]!)) pos--;
      assert.equal(deleted.cursor, pos, `deleteWordBackward cursor in ${JSON.stringify(g)} at ${cursor}`);
      assert.deepEqual(deleted.graphemes, [...g.slice(0, pos), ...g.slice(cursor)]);
    }
  }
});

// ---------------------------------------------------------------------------
// I-layout-18: buildTranscriptRows is cache-transparent: mutating a Line
// object or interleaving other builds never changes the result.
// ---------------------------------------------------------------------------
test("I-layout-18: buildTranscriptRows cache is transparent under mutation and interleaving", () => {
  const fresh = (lines: Line[], width: number, compact: boolean): TranscriptVisualRow[] =>
    buildTranscriptRows(lines.map((l) => ({ ...l })), width, { compact, noColor: true });
  const line: Line = { role: "user", text: "short" };
  const sequence: (() => void)[] = [
    () => { line.text = "a much longer piece of text that wraps around the width"; },
    () => { line.role = "system"; },
    () => { line.label = "note"; },
    () => { line.text = "e\u0301 decomposed café text with several words to wrap"; },
  ];
  for (const mutate of sequence) {
    const before = buildTranscriptRows([line], 30, { compact: true, noColor: true });
    assert.deepEqual(before, fresh([line], 30, true), "stale cache entry before mutation");
    mutate();
    assert.deepEqual(buildTranscriptRows([line], 30, { compact: true, noColor: true }), fresh([line], 30, true), "stale cache entry after mutation");
  }
  // Cache pressure: churn far past the 4096-entry cache, then re-check.
  const churn: Line[] = Array.from({ length: 4200 }, (_, i) => ({ role: "user" as Line["role"], text: `churn line ${i}` }));
  buildTranscriptRows(churn, 40, { compact: true, noColor: true });
  assert.deepEqual(buildTranscriptRows([line], 30, { compact: true, noColor: true }), fresh([line], 30, true));
});

// ---------------------------------------------------------------------------
// I-layout-19: transcript structure: unique keys, gap-blank rule, exactly
// one pending cue, and the 2000-row suffix cap. Bounded exhaustive small
// sequences wide widths plus the cap scenario.
// ---------------------------------------------------------------------------
test("I-layout-19: buildTranscriptRows keys/gaps/pending-cue/cap structure (bounded exhaustive + cap)", () => {
  const kinds: Line[] = [
    { role: "user", text: "hello world this is a user line" },
    { role: "assistant", text: "assistant reply with **bold** and `code` here" },
    { role: "tool", label: "edit", text: "some/file.ts changed a lot" },
    { role: "tool", label: "failed", text: "boom went wrong badly" },
    { role: "system", label: "approval", text: "please approve this request now" },
    { role: "system", text: "system note that is fairly long too" },
  ];
  for (const seq of words(kinds.map((_, i) => i), 3)) {
    if (seq.length === 0) continue;
    const lines = seq.map((i) => kinds[i]!);
    for (const width of [20, 46, 60, 80]) {
      for (const compact of [undefined, true, false] as const) {
        for (const pending of [0, 1, 3]) {
          const rows = buildTranscriptRows(lines, width, {
            noColor: true,
            pending,
            ...(compact === undefined ? {} : { compact }),
          });
          const keys = rows.map((r) => r.key);
          assert.equal(new Set(keys).size, keys.length, `duplicate keys seq=${seq} w=${width} compact=${compact} pending=${pending}: ${keys}`);
          const effectiveCompact = compact ?? width < 58;
          let expectedGaps = 0;
          if (!effectiveCompact) {
            for (let i = 1; i < lines.length; i++) {
              if (!(lines[i]!.role === "tool" && lines[i - 1]!.role === "tool")) expectedGaps++;
            }
          }
          const gaps = rows.filter((r) => r.prefix === "" && r.text === "").length;
          assert.equal(gaps, expectedGaps, `gap count seq=${seq} w=${width} compact=${compact}`);
          const cues = rows.filter((r) => r.isActionCue);
          assert.equal(cues.length, pending > 0 ? 1 : 0, `pending cue count seq=${seq} pending=${pending}`);
          if (pending > 1 && cues[0]) {
            assert.ok(cues[0].text.includes(`(${pending} pending)`), `cue text lacks count: ${JSON.stringify(cues[0].text)}`);
          }
        }
      }
    }
  }
  // 2000-row cap: a suffix of exactly 2000 rows, last line retained.
  const many: Line[] = Array.from({ length: 3000 }, (_, i) => ({ role: "user" as Line["role"], text: `line ${i}` }));
  const capped = buildTranscriptRows(many, 40, { compact: true, noColor: true });
  assert.equal(capped.length, 2000);
  assert.equal(new Set(capped.map((r) => r.key)).size, 2000);
  assert.equal(capped[0]!.key, "line-1000-0");
  assert.equal(capped.at(-1)!.text, "line 2999");
});

// I-layout-20 (FIXED): pending-cue rows fit the width without ever cutting the pending count.
test("I-layout-20: every pending-cue row fits the width without cutting the pending count", () => {
  for (const lines of [
    [{ role: "user" as const, text: "hi" }],
    [{ role: "system" as const, label: "approval", text: "Allow?" }],
  ]) {
    for (const compact of [true, false]) {
      for (let width = 20; width <= 100; width++) {
        for (const pending of [1, 2, 12]) {
          const rows = buildTranscriptRows(lines, width, { compact, pending, noColor: true });
          for (const row of rows) {
            assert.ok(
              displayWidth(row.prefix + row.text) <= width,
              `row too wide at width=${width} compact=${compact} pending=${pending}: ${JSON.stringify(row.prefix + row.text)}`,
            );
          }
          if (pending > 1) {
            const cue = rows.find((r) => r.isActionCue);
            assert.ok(cue?.text.includes(`(${pending} pending)`), `pending count cut at width=${width}: ${JSON.stringify(cue)}`);
          }
        }
      }
    }
  }
});

// I-markdown-22 (layout cache): cached transcript rows and spans are deep-frozen
// and cannot be poisoned by callers mutating returned rows or spans.
test("I-markdown-22: cached layout rows and spans are deep-frozen and immune to caller mutation", () => {
  const line: Line = { role: "assistant", label: "note", text: "**alias42token** word" };
  const first = buildTranscriptRows([line], 60, { compact: false, noColor: false });
  const spans = first[0]!.spans!;
  assert.equal(Object.isFrozen(spans), true);
  assert.equal(Object.isFrozen(spans[0]!), true);
  assert.throws(() => {
    (spans[0]! as { text: string }).text = "POISONED";
  }, TypeError);
  assert.throws(() => {
    (spans as unknown as { text: string }[]).push({ text: "EXTRA" });
  }, TypeError);
  first[0]!.text = "MUTATED_OUTER";
  first.length = 0;

  const second = buildTranscriptRows([line], 60, { compact: false, noColor: false });
  assert.equal(second[0]!.text, "alias42token word");
  assert.equal(second[0]!.spans![0]!.text, "alias42token");
  assert.equal(second[0]!.spans!.map((s) => s.text).join(""), second[0]!.text);
});

// ---------------------------------------------------------------------------
// I-layout-21: NO_COLOR semantics and colorProps shape. The branch classes
// (unset / empty / non-empty) are complete by inspection of getTheme.
// ---------------------------------------------------------------------------
test("I-layout-21: getTheme honours NO_COLOR (unset/empty = colour, anything else = none)", () => {
  const saved = process.env.NO_COLOR;
  const fields = ["amber", "amberBright", "user", "assistant", "tool", "system", "danger", "muted", "bright", "code", "link", "heading"] as const;
  try {
    for (const value of [undefined, "", "0", "false", " ", "1"] as const) {
      if (value === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = value;
      const theme = getTheme();
      const expectNoColor = value !== undefined && value !== "";
      assert.equal(theme.noColor, expectNoColor, `NO_COLOR=${JSON.stringify(value)}`);
      for (const field of fields) {
        assert.equal(theme[field], expectNoColor ? undefined : theme[field], `${field} must be undefined under NO_COLOR`);
        if (!expectNoColor) assert.ok(typeof theme[field] === "string" && theme[field]!.length > 0, `${field} missing with colour`);
      }
      if (!expectNoColor) assert.equal(theme.amber, "#f08c00");
    }
  } finally {
    if (saved === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = saved;
  }
  assert.deepEqual(colorProps(undefined), {});
  assert.equal("color" in colorProps(undefined), false);
  assert.deepEqual(colorProps("red"), { color: "red" });
});

// ---------------------------------------------------------------------------
// I-layout-22: colour is never the only carrier of meaning: stripping ANSI
// from the colour render and from the NO_COLOR render gives identical
// text, and the textual markers survive in NO_COLOR.
// ---------------------------------------------------------------------------
test("I-layout-22: stripped text is identical with and without colour (colour is never the only carrier)", () => {
  const saved = process.env.NO_COLOR;
  let colourTheme;
  let noColorTheme;
  try {
    delete process.env.NO_COLOR;
    colourTheme = getTheme();
    process.env.NO_COLOR = "1";
    noColorTheme = getTheme();
  } finally {
    if (saved === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = saved;
  }
  const scenarios: readonly (readonly [string, (theme: ReturnType<typeof getTheme>) => ReturnType<typeof createElement>, number, string[]])[] = [
    [
      "header",
      (theme) =>
        createElement(Header, {
          project: "proj",
          thread: "t",
          harnesses: [
            { id: "a", label: "Codex" },
            { id: "b", label: "Claude", limited: true },
          ],
          selected: "a",
          width: 80,
          compact: false,
          theme,
        }),
      80,
      ["[Codex]", "(limit)"],
    ],
    [
      "footer-busy",
      (theme) => createElement(Footer, { width: 80, hasDialog: false, dialogFilterable: false, busy: true, theme }),
      80,
      ["Esc stop"],
    ],
    [
      "transcript",
      (theme) =>
        createElement(Transcript, {
          rows: [
            { key: "1", role: "user", prefix: "┃ you  ", text: "hi", isHeaderLine: true },
            { key: "2", role: "tool", prefix: "⚙ edit · ", text: "f.ts", isHeaderLine: true },
            { key: "3", role: "tool", prefix: "✕ failed · ", text: "bad", isHeaderLine: true, isFailed: true },
            { key: "4", role: "assistant", prefix: "◆ agent  ", text: "see docs now", spans: [{ text: "see " }, { text: "docs", tone: "link" }, { text: " now", tone: "code" }], isHeaderLine: true },
            { key: "5", role: "system", prefix: "• ", text: "note", isHeaderLine: false },
          ],
          bodyRows: 5,
          scrollOffset: 0,
          width: 80,
          compact: false,
          project: "p",
          theme,
        }),
      80,
      ["✕ failed", "docs"],
    ],
    [
      "picker-decision",
      (theme) =>
        createElement(PickerDialog, {
          dialog: {
            title: "Allow?",
            kind: "decision",
            detail: "run it?",
            items: [
              { id: "allow", label: "Allow" },
              { id: "decline", label: "Decline" },
            ],
          },
          filteredItems: [
            { id: "allow", label: "Allow" },
            { id: "decline", label: "Decline" },
          ],
          highlightIndex: 0,
          filterQuery: "",
          bodyRows: 6,
          width: 80,
          theme,
        }),
      80,
      ["▸", "[✓ y]", "[✕ n]"],
    ],
    [
      "picker-help",
      (theme) =>
        createElement(PickerDialog, {
          dialog: { title: "Help", kind: "help", detail: "line one\nline two", items: [] },
          filteredItems: [],
          highlightIndex: 0,
          filterQuery: "",
          bodyRows: 5,
          width: 80,
          theme,
        }),
      80,
      ["line one"],
    ],
    [
      "composer",
      (theme) =>
        createElement(Composer, {
          wrapped: wrapComposerLines(toGraphemes("hello"), 5, 20),
          hasDraft: true,
          composerRows: 1,
          noticeRows: 0,
          noticeLines: [],
          showMeta: true,
          width: 80,
          compact: false,
          harnessLabel: "Codex",
          model: "m1",
          mode: "plan",
          status: "running",
          busy: true,
          pending: 2,
          spinnerChar: "⠋",
          scrollOffset: 3,
          hasDialog: false,
          theme,
        }),
      80,
      ["↑ 3L", "plan", "hello"],
    ],
  ];
  for (const [name, make, cols, markers] of scenarios) {
    const withColour = stripAnsi(renderToString(make(colourTheme), { columns: cols, interactive: true }));
    const withoutColour = stripAnsi(renderToString(make(noColorTheme), { columns: cols, interactive: true }));
    assert.equal(withoutColour, withColour, `${name}: NO_COLOR text differs from colour text`);
    for (const marker of markers) {
      assert.ok(withoutColour.includes(marker), `${name}: textual marker ${JSON.stringify(marker)} missing without colour`);
    }
  }
});

// I-layout-23 (FIXED): footer hints never advertise shortcuts that do nothing in that state.
test("I-layout-23a: footer never advertises Tab harness cycling while busy (harness locked)", () => {
  const theme = getTheme();
  for (const width of [36, 58, 80, 100, 160]) {
    const plain = stripAnsi(
      renderToString(createElement(Footer, { width, hasDialog: false, dialogFilterable: false, busy: true, theme }), {
        columns: width,
        interactive: true,
      }),
    );
    assert.equal(/Tab|⇥/.test(plain), false, `busy footer at ${width} advertises Tab: ${JSON.stringify(plain)}`);
  }
  // Executable half of the chain: Tab in the composer classifies to cycle.
  const action = classifyKey("", makeKey({ tab: true }), { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false });
  assert.equal(action.kind, "cycle_harness");
});

test("I-layout-23b: footer never advertises Enter confirm when no dialog item matches", () => {
  const theme = getTheme();
  const plain = stripAnsi(
    renderToString(
      createElement(Footer, {
        width: 80,
        hasDialog: true,
        dialogKind: "picker",
        dialogFilterable: true,
        dialogHasMatches: false,
        busy: false,
        theme,
      }),
      { columns: 80, interactive: true },
    ),
  );
  assert.equal(plain.includes("Enter"), false, `footer advertises Enter: ${JSON.stringify(plain)}`);

  const termPlain = stripAnsi(
    renderTerminal({ dialog: { kind: "picker", title: "Pick", items: [] }, busy: false }, 80, 12),
  );
  const footerLine = termPlain.split("\n").at(-1) ?? "";
  assert.equal(footerLine.includes("Enter"), false, `terminal footer advertises Enter on empty picker: ${JSON.stringify(footerLine)}`);
});

// I-layout-24 (FIXED): "? help" is omitted while a draft exists, matching classifyKey.
test("I-layout-24: footer never advertises '? help' while the composer has a draft", () => {
  const plain = stripAnsi(renderTerminal({ draft: "typed text", busy: false }, 80, 12));
  const footerLine = plain.split("\n").at(-1) ?? "";
  assert.equal(footerLine.includes("? help"), false, `footer advertises ? help with draft: ${JSON.stringify(footerLine)}`);
  const actionWithDraft = classifyKey("?", makeKey({}), { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: true });
  assert.equal(actionWithDraft.kind, "composer_insert");

  const emptyPlain = stripAnsi(renderTerminal({ draft: "", busy: false }, 80, 12));
  const emptyFooterLine = emptyPlain.split("\n").at(-1) ?? "";
  assert.equal(emptyFooterLine.includes("? help"), true);
  const actionEmpty = classifyKey("?", makeKey({}), { hasDialog: false, dialogItemCount: 0, hasFilter: false, hasDetail: false, hasDraft: false });
  assert.equal(actionEmpty.kind, "open_help");
});

// I-layout-25 (FIXED): narrow footer drops whole hint segments instead of severing tokens.
test("I-layout-25: footer never displays a severed shortcut token", () => {
  const theme = getTheme();
  for (let width = 20; width <= 160; width++) {
    for (const props of [
      { hasDialog: false, dialogFilterable: false, busy: false },
      { hasDialog: false, dialogFilterable: false, busy: true },
      { hasDialog: false, dialogFilterable: false, busy: false, pending: 2 },
      { hasDialog: true, dialogKind: "picker" as const, dialogFilterable: true, busy: false },
      { hasDialog: true, dialogKind: "picker" as const, dialogFilterable: true, dialogHasFilter: true, dialogHasMatches: false, busy: false },
      { hasDialog: true, dialogKind: "help" as const, dialogFilterable: false, busy: false },
    ]) {
      const plain = stripAnsi(renderToString(createElement(Footer, { width, ...props, theme }), { columns: width, interactive: true }));
      assert.equal(plain.trimEnd().endsWith("…"), false, `severed hint at ${width} ${JSON.stringify(props)}: ${JSON.stringify(plain)}`);
      assert.ok(displayWidth(plain.trimEnd()) <= width, `footer overflow at ${width}: ${JSON.stringify(plain)}`);
    }
  }
});
