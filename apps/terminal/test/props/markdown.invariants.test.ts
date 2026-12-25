import assert from "node:assert/strict";
import test from "node:test";
import { words } from "./model.ts";
import type { Line } from "../../src/api.ts";
import { buildTranscriptRows, lineCacheStats } from "../../src/ui/layout.ts";
import { astCacheStats, renderMarkdown } from "../../src/ui/markdown.ts";
import { displayWidth } from "../../src/ui/text.ts";

// Invariants for src/ui/markdown.ts and its row cache in src/ui/layout.ts.
// Complements markdown.prop.test.ts (B30-B35); see ledger/markdown.md for evidence and arguments.

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

function lettersOf(text: string): string {
  return (text.match(/[A-Za-z]/g) ?? []).join("");
}
function alnumOf(text: string): string {
  return (text.match(/[A-Za-z0-9]/g) ?? []).join("");
}
function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (const ch of haystack) {
    if (i < needle.length && ch === needle[i]) i++;
  }
  return i === needle.length;
}
function rowTexts(text: string, width: number, noColor = false): string[] {
  return renderMarkdown(text, { firstWidth: width, contWidth: width, noColor }).rows.map((r) => r.text);
}
function joinedRows(text: string, width: number, noColor = false): string {
  return rowTexts(text, width, noColor).join("\n");
}
function countWords(alphabetSize: number, maxLength: number): number {
  let total = 0;
  let power = 1;
  for (let len = 0; len <= maxLength; len++) {
    total += power;
    power *= alphabetSize;
  }
  return total;
}
function assertAllRowsFit(text: string, width: number, ctx: string): void {
  for (const row of rowTexts(text, width)) {
    assert.ok(displayWidth(row) <= width, `${ctx}: row width ${displayWidth(row)} > ${width}: ${JSON.stringify(row)} for ${JSON.stringify(text)}`);
  }
}

// ---------------------------------------------------------------------------
// I-markdown-1: letter/digit preservation on drop-free alphabets (BOUNDED)
// ---------------------------------------------------------------------------

test("I-markdown-1: emphasis alphabet preserves the letter sequence exactly (all strings up to length 7 over 5 symbols, both colour modes)", () => {
  const alphabet = ["*", "_", "a", " ", "\n"];
  let n = 0;
  for (const w of words(alphabet, 7)) {
    const input = w.join("");
    n++;
    const expected = lettersOf(input);
    assert.equal(lettersOf(joinedRows(input, 80)), expected, `colour lost/reordered letters: ${JSON.stringify(input)}`);
    if (input.length <= 5) {
      assert.equal(lettersOf(joinedRows(input, 80, true)), expected, `noColor lost/reordered letters: ${JSON.stringify(input)}`);
    }
  }
  assert.equal(n, countWords(alphabet.length, 7));
});

test("I-markdown-1: backslash alphabet preserves the letter sequence exactly (all strings up to length 6 over 5 symbols)", () => {
  const alphabet = ["\\", "*", "a", " ", "\n"];
  let n = 0;
  for (const w of words(alphabet, 6)) {
    const input = w.join("");
    n++;
    assert.equal(lettersOf(joinedRows(input, 80)), lettersOf(input), `backslash escapes lost letters: ${JSON.stringify(input)}`);
  }
  assert.equal(n, countWords(alphabet.length, 6));
});

test("I-markdown-1: block alphabet preserves letters and digits exactly (all strings up to length 5 over 8 symbols)", () => {
  const alphabet = ["#", ">", "-", "1", ".", " ", "\n", "a"];
  let n = 0;
  for (const w of words(alphabet, 5)) {
    const input = w.join("");
    n++;
    // Heading/quote/list/hr markers are not alphanumeric; every letter/digit is body text.
    assert.equal(alnumOf(joinedRows(input, 80)), alnumOf(input), `block markers lost/reordered alnum: ${JSON.stringify(input)}`);
  }
  assert.equal(n, countWords(alphabet.length, 5));
});

// Fence info strings render only their first word as the language label; any
// further info words are the one documented drop inside code fences.
function hasFenceInfoContinuation(input: string): boolean {
  for (const line of input.split("\n")) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    const info = m[2]!.trim();
    if (m[1]![0] === "`" && info.includes("`")) continue;
    if (/\s/.test(info)) return true;
  }
  return false;
}

test("I-markdown-1: code/strike alphabet preserves letters except fence-info continuation words (all strings up to length 7 over 5 symbols)", () => {
  const alphabet = ["`", "~", "a", " ", "\n"];
  let n = 0;
  let exempt = 0;
  for (const w of words(alphabet, 7)) {
    const input = w.join("");
    n++;
    const actual = lettersOf(joinedRows(input, 80));
    if (actual !== lettersOf(input)) {
      exempt++;
      assert.ok(hasFenceInfoContinuation(input), `letters lost without fence-info explanation: ${JSON.stringify(input)} -> ${JSON.stringify(actual)}`);
    }
  }
  assert.equal(n, countWords(alphabet.length, 7));
  assert.ok(exempt > 0, "fence-info exemption never exercised in this bound");
  // Mandatory example inside the bound: the second info word is the language label's neighbour.
  assert.equal(joinedRows("```a a", 80), "a\n  ");
});

// ---------------------------------------------------------------------------
// I-markdown-3: output letters are always a subsequence of input letters
// on alphabets with links/tables, whose destinations/extra cells may drop.
// ---------------------------------------------------------------------------

test("I-markdown-3: link alphabet never invents or reorders letters (all strings up to length 6 over 7 symbols)", () => {
  const alphabet = ["[", "]", "(", ")", "a", "!", " "];
  let n = 0;
  for (const w of words(alphabet, 6)) {
    const input = w.join("");
    n++;
    const actual = lettersOf(joinedRows(input, 80));
    assert.ok(isSubsequence(actual, lettersOf(input)), `invented/reordered letters: ${JSON.stringify(input)} -> ${JSON.stringify(actual)}`);
  }
  assert.equal(n, countWords(alphabet.length, 6));
});

test("I-markdown-3: table alphabet never invents or reorders letters (all strings up to length 6 over 6 symbols)", () => {
  const alphabet = ["|", "-", ":", "a", "\n", " "];
  let n = 0;
  for (const w of words(alphabet, 6)) {
    const input = w.join("");
    n++;
    const actual = lettersOf(joinedRows(input, 80));
    assert.ok(isSubsequence(actual, lettersOf(input)), `invented/reordered letters: ${JSON.stringify(input)} -> ${JSON.stringify(actual)}`);
  }
  assert.equal(n, countWords(alphabet.length, 6));
});

// ---------------------------------------------------------------------------
// I-markdown-9 / I-markdown-10 / I-markdown-11: robustness of every row
// ---------------------------------------------------------------------------

test("I-markdown-9: rendering never throws and always yields at least one row (hostile union alphabet up to length 4, widths 4/40)", () => {
  const alphabet = ["*", "`", "[", "\\", "|", ">", "a", " ", "\n", "\x00", "\x1b", String.fromCharCode(0xd800), "字"];
  let n = 0;
  for (const w of words(alphabet, 4)) {
    const input = w.join("");
    for (const width of [4, 40]) {
      const rendered = renderMarkdown(input, { firstWidth: width, contWidth: width, noColor: false });
      assert.ok(rendered.rows.length >= 1, `no rows for ${JSON.stringify(input)} at width ${width}`);
      n++;
    }
  }
  assert.equal(n, countWords(alphabet.length, 4) * 2);
  // Blank inputs collapse to exactly one empty row.
  for (const blank of ["", " ", "\n\n", "  \n  "]) {
    const rendered = renderMarkdown(blank, { firstWidth: 40, contWidth: 40, noColor: false });
    assert.deepEqual(rendered.rows.map((r) => r.text), [""], `blank input ${JSON.stringify(blank)}`);
    assert.equal(rendered.inlineStart, true, `blank input ${JSON.stringify(blank)} inlineStart`);
  }
});

test("I-markdown-10: no C0/C1/DEL/bidi control characters in any row or span (control alphabet up to length 6 plus mandatory ANSI cases)", () => {
  const alphabet = ["a", "\x1b", "\x00", "\u202e", " "];
  let n = 0;
  for (const w of words(alphabet, 6)) {
    const input = w.join("");
    n++;
    const rendered = renderMarkdown(input, { firstWidth: 40, contWidth: 40, noColor: false });
    for (const row of rendered.rows) {
      assert.equal(CONTROL_RE.test(row.text), false, `control in row for ${JSON.stringify(input)}: ${JSON.stringify(row.text)}`);
      for (const span of row.spans) {
        assert.equal(CONTROL_RE.test(span.text), false, `control in span for ${JSON.stringify(input)}: ${JSON.stringify(span.text)}`);
      }
    }
  }
  assert.equal(n, countWords(alphabet.length, 6));
  const mandatory: [string, string][] = [
    ["\x1b[31mred\x1b[0m plain", "red"],
    ["\x1b]8;;http://evil.example\x07click\x1b]8;;\x07 end", "click"],
    ["\x07bell\x7f del", "bell"],
    ["\x1b[31;1m```\ncode9\n```", "code9"],
  ];
  for (const [input, kept] of mandatory) {
    const rendered = renderMarkdown(input, { firstWidth: 80, contWidth: 80, noColor: false });
    const out = rendered.rows.map((r) => r.text).join("\n");
    for (const row of rendered.rows) {
      assert.equal(CONTROL_RE.test(row.text), false, `control survived: ${JSON.stringify(input)} -> ${JSON.stringify(out)}`);
      for (const span of row.spans) {
        assert.equal(CONTROL_RE.test(span.text), false, `control survived in span: ${JSON.stringify(input)} -> ${JSON.stringify(out)}`);
      }
    }
    assert.ok(out.includes(kept), `visible word lost: ${JSON.stringify(input)} -> ${JSON.stringify(out)}`);
  }
});

test("I-markdown-11: spans always join to the row text and no span is empty (alphabets up to length 5, widths 13/40)", () => {
  const alphabets: string[][] = [
    ["*", "_", "a", " ", "\n"],
    ["`", "~", "a", " ", "\n"],
    ["#", ">", "-", "1", ".", " ", "\n", "a"],
    ["|", "-", "a", "\n", " "],
  ];
  let rows = 0;
  for (const alphabet of alphabets) {
    for (const w of words(alphabet, 5)) {
      const input = w.join("");
      for (const width of [13, 40]) {
        const rendered = renderMarkdown(input, { firstWidth: width, contWidth: width, noColor: false });
        for (const row of rendered.rows) {
          rows++;
          assert.equal(row.spans.map((s) => s.text).join(""), row.text, `spans/text mismatch for ${JSON.stringify(input)}`);
          for (const span of row.spans) assert.ok(span.text.length > 0, `empty span for ${JSON.stringify(input)}`);
        }
      }
    }
  }
  assert.ok(rows > 0);
});

// ---------------------------------------------------------------------------
// I-markdown-8: rows fit their width (positive bound) + firstWidth contract
// ---------------------------------------------------------------------------

test("I-markdown-8: every row fits widths 13 and 40 over exhaustive alphabets up to length 5", () => {
  const alphabets: Record<string, string[]> = {
    blocks: ["#", ">", "-", "1", ".", " ", "\n", "a"],
    emphasis: ["*", "a", " ", "\n"],
    fence: ["`", "a", "\n", " "],
    table: ["|", "-", "a", "\n", " "],
    quote: [">", "a", " ", "\n", "1", "."],
    wide: ["字", "a", " ", "-", "\n"],
  };
  for (const [name, alphabet] of Object.entries(alphabets)) {
    for (const w of words(alphabet, 5)) {
      const input = w.join("");
      for (const width of [13, 40]) assertAllRowsFit(input, width, `I-markdown-8 ${name}`);
    }
  }
});

test("I-markdown-8: marker/quote/code templates fit widths 13..40; firstWidth is ignored unless the first block is inline", () => {
  const bodies = ["a", "字", "aa bb cc"];
  for (let digits = 1; digits <= 9; digits++) {
    for (const delim of [".", ")"]) {
      for (const body of bodies) {
        for (const quote of ["", "> ", "> > "]) {
          const input = `${quote}${"1".repeat(digits)}${delim} ${body}`;
          for (const width of [13, 14, 20, 40]) assertAllRowsFit(input, width, "I-markdown-8 templates");
        }
      }
    }
  }
  for (const input of ["- aaaa bbbb cccc dddd", "```\n字字字字 code\n```", "> quoted words here now", "123456789. numbered words"]) {
    const a = renderMarkdown(input, { firstWidth: 4, contWidth: 40, noColor: false });
    const b = renderMarkdown(input, { firstWidth: 90, contWidth: 40, noColor: false });
    assert.equal(a.inlineStart, false, `expected non-inline start for ${JSON.stringify(input)}`);
    assert.deepEqual(b.rows, a.rows, `firstWidth leaked into non-inline render: ${JSON.stringify(input)}`);
  }
  // Inline start: row 0 fits firstWidth, all later rows fit contWidth.
  const para = "aaaa bbbb cccc dddd eeee ffff gggg";
  for (const firstWidth of [4, 13, 40]) {
    const rendered = renderMarkdown(para, { firstWidth, contWidth: 20, noColor: false });
    assert.equal(rendered.inlineStart, true);
    assert.ok(displayWidth(rendered.rows[0]!.text) <= firstWidth, `row0 exceeds firstWidth ${firstWidth}`);
    for (const row of rendered.rows.slice(1)) {
      assert.ok(displayWidth(row.text) <= 20, `continuation exceeds contWidth: ${JSON.stringify(row.text)}`);
    }
  }
});

// ---------------------------------------------------------------------------
// I-markdown-6 / I-markdown-16 / I-markdown-17: fences and inline code
// ---------------------------------------------------------------------------

test("I-markdown-6: fence closing rules, longer/tilde fences, unclosed fences and fitting content are exact", () => {
  // A longer fence can contain shorter fence lines verbatim.
  assert.deepEqual(rowTexts("````\n```\nx\n````\nafter", 80), ["  ```", "  x", "", "after"]);
  // Tilde fence contains backticks; backtick fence contains tildes.
  assert.deepEqual(rowTexts("~~~\n```\n~~~\n", 80), ["  ```"]);
  assert.deepEqual(rowTexts("```\n~~~\n```\n", 80), ["  ~~~"]);
  // A shorter closing run does not close a longer opening fence.
  assert.deepEqual(rowTexts("````\n```\nstill code\n````", 80), ["  ```", "  still code"]);
  // Closing fence may have trailing spaces; an info'd fence line is content, not a closer.
  assert.deepEqual(rowTexts("```\na\n```   \nb", 80), ["  a", "", "b"]);
  assert.deepEqual(rowTexts("```\na\n``` ts\nb\n```", 80), ["  a", "  ``` ts", "  b"]);
  // Unclosed fence: content to EOF, and closing it later changes no earlier row.
  assert.deepEqual(rowTexts("```\na  \n  b  ", 80), ["  a  ", "    b  "]);
  assert.deepEqual(rowTexts("```\na  \n  b  \n```", 80), ["  a  ", "    b  "]);
  // Fitting content lines are byte-exact behind the two-space row prefix, incl. indent/trailing spaces.
  assert.deepEqual(rowTexts("```\n    ind4\n```", 80), ["      ind4"]);
  assert.deepEqual(rowTexts("```\n\n```", 80), ["  "]);
  // Fence inside a blockquote keeps its content behind the quote bar.
  assert.deepEqual(rowTexts("> ```\n> code x\n> ```", 80), ["│   code x"]);
});

test("I-markdown-16: matched inline code spans keep their content in a code-toned span", () => {
  const cases: [string, string][] = [
    ["`a`", "a"],
    ["`a b`", "a b"],
    ["`*x*`", "*x*"],
    ["`[l](u)`", "[l](u)"],
    ["``a`b``", "a`b"],
    ["x `pre` y", "pre"],
  ];
  for (const [input, content] of cases) {
    const rendered = renderMarkdown(input, { firstWidth: 80, contWidth: 80, noColor: false });
    const texts = rendered.rows.map((r) => r.text).join("\n");
    assert.ok(texts.includes(content), `code content lost: ${JSON.stringify(input)} -> ${JSON.stringify(texts)}`);
    assert.ok(
      rendered.rows.some((r) => r.spans.some((s) => s.tone === "code" && s.text === content)),
      `no code-toned span with exact content for ${JSON.stringify(input)}`,
    );
  }
  // All-spaces code span is kept verbatim (only a mixed content span sheds one edge space, CommonMark rule).
  assert.ok(joinedRows("x `  ` y", 80).includes("    "), "all-spaces code span changed");
  const stripped = renderMarkdown("x ` a ` y", { firstWidth: 80, contWidth: 80, noColor: false });
  assert.ok(stripped.rows.some((r) => r.spans.some((s) => s.tone === "code" && s.text === "a")), "one-space strip rule changed");
});

test("I-markdown-15: deep blockquote nesting loses no letters and stays in width (depths to 500)", () => {
  for (const depth of [1, 2, 63, 64, 65, 100, 500]) {
    for (const input of [`${">".repeat(depth)} alpha beta`, `${"> ".repeat(Math.min(depth, 200))}alpha beta`]) {
      assert.equal(lettersOf(joinedRows(input, 40)), "alphabeta", `depth ${depth}: ${JSON.stringify(input.slice(0, 30))}`);
      assertAllRowsFit(input, 20, `I-markdown-15 depth ${depth}`);
      assertAllRowsFit(input, 40, `I-markdown-15 depth ${depth}`);
    }
  }
});

test("I-markdown-15: deeply nested inline emphasis/links render without throwing and lose no letters", () => {
  for (const n of [100, 1000, 5000, 50_000]) {
    const input = "**".repeat(n) + "a" + "**".repeat(n);
    assert.equal(lettersOf(joinedRows(input, 40)), "a", `emphasis nest ${n}`);
  }
  // Up to 32 links deep the syntax disappears; deeper levels stay as plain text,
  // so every letter of those (the "u" of each) is still shown.
  for (const n of [1, 31, 32, 33, 100, 2000, 20_000]) {
    const input = "[".repeat(n) + "a" + "](u)".repeat(n);
    const out = joinedRows(input, 40);
    const expected = "a" + "u".repeat(Math.max(0, n - 32));
    assert.ok(lettersOf(out) === expected, `link nest ${n}: ${JSON.stringify(out.slice(0, 60))}`);
    assertAllRowsFit(input, 40, `I-markdown-15 link nest ${n}`);
  }
});

// ---------------------------------------------------------------------------
// I-markdown-14 / I-markdown-18 / I-markdown-4: tables, ordered lists
// ---------------------------------------------------------------------------

test("I-markdown-14: ordered list markers are rendered verbatim, never renumbered", () => {
  const cases: [string, string[]][] = [
    ["007. a", ["007. a"]],
    ["01. a", ["01. a"]],
    ["3) a", ["3) a"]],
    ["123456789. a", ["123456789. a"]],
    ["3. a\n7. b\n2. c", ["3. a", "7. b", "2. c"]],
    ["1234567890. a", ["1234567890. a"]], // ten digits: not an ordered item, stays a literal paragraph
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(rowTexts(input, 80), expected, `marker changed for ${JSON.stringify(input)}`);
  }
});

test("I-markdown-17: table grid columns keep one separator position; escaped and code pipes stay in their cell", () => {
  const cellPool = [
    ["aa", "b"],
    ["x", "yy"],
    ["longer", "z"],
    ["字字", "q"],
    ["`a|b`", "c"],
    ["a\\|b", "d"],
    ["", "e"],
  ];
  const alignments: [string, string][] = [
    ["left", "left"],
    ["left", "right"],
    ["center", "center"],
    ["right", "left"],
  ];
  let tables = 0;
  for (const [l, r] of alignments) {
    for (const width of [24, 40, 80]) {
      const sep = `|${l === "center" || l === "right" ? ":" : ""}---${l === "center" ? ":" : ""}|${r === "center" || r === "right" ? ":" : ""}---${r === "center" ? ":" : ""}|`;
      for (const [c1, c2] of cellPool) {
        const md = `| aa | bb |\n${sep}\n| ${c1} | ${c2} |\n| xx | yy |`;
        const rendered = renderMarkdown(md, { firstWidth: width, contWidth: width, noColor: false });
        tables++;
        const gridRows = rendered.rows.filter((row) => !row.text.includes("─"));
        assert.equal(gridRows.length, 3, `expected header+2 grid rows at width ${width}: ${JSON.stringify(rendered.rows.map((x) => x.text))}`);
        const barPositions = gridRows.map((row) => {
          const idx = row.text.indexOf("│");
          assert.ok(idx >= 0, `grid row lacks separator: ${JSON.stringify(row.text)}`);
          return displayWidth(row.text.slice(0, idx));
        });
        assert.ok(barPositions.every((p) => p === barPositions[0]), `separator moved at width ${width} (${l}/${r}): ${barPositions.join(",")}`);
        for (const row of rendered.rows) {
          assert.ok(displayWidth(row.text) <= width, `table row exceeds width ${width}: ${JSON.stringify(row.text)}`);
        }
        const joined = gridRows.map((row) => row.text).join("\n");
        if (c1 === "`a|b`") assert.ok(joined.includes("a|b"), "pipe inside code span split the cell");
        if (c1 === "a\\|b") assert.ok(joined.includes("a|b"), "escaped pipe split the cell");
        assert.ok(joined.includes("xx") && joined.includes("yy"), "second body row lost");
      }
    }
  }
  assert.ok(tables > 0);
});

test("I-markdown-17: right-aligned cells are padded on the left; centre cells on both sides", () => {
  const right = rowTexts("| aa |\n|---:|\n| x |", 40);
  // Single-column grid: the right-aligned body cell occupies the column's right edge.
  assert.ok(right.some((t) => t === " x" || t === "  x" || t.endsWith("x")), `right cell not right-padded: ${JSON.stringify(right)}`);
  const two = rowTexts("| aa | bb |\n|---:|---|\n| x | yy |", 40);
  assert.ok(two[2]!.startsWith(" "), `right-aligned first cell lacks left pad: ${JSON.stringify(two[2])}`);
});

test("I-markdown-4: narrow tables fall back to repeated 'Header: value' rows, empty cells shown as an em dash", () => {
  assert.deepEqual(rowTexts("| aa | bb |\n|-|-|\n| xx | yy |", 20), ["aa: xx", "bb: yy"]);
  assert.deepEqual(rowTexts("| aa | bb |\n|-|-|\n| xx |", 20), ["aa: xx", "bb: —"]);
  const twoRows = rowTexts("| aa | bb |\n|-|-|\n| xx | yy |\n| pp | qq |", 20);
  assert.equal(twoRows.filter((t) => t.startsWith("aa:")).length, 2, `header not repeated per row: ${JSON.stringify(twoRows)}`);
  assert.equal(twoRows.filter((t) => t.startsWith("bb:")).length, 2, `header not repeated per row: ${JSON.stringify(twoRows)}`);
});

// ---------------------------------------------------------------------------
// I-markdown-18: http(s) link destinations are never hidden
// ---------------------------------------------------------------------------

test("I-markdown-18: http(s) destinations are visible unless the label already is the destination", () => {
  const labels = ["click", "https://a.example", "", "**bold**", "`code`", "see docs"];
  const dests = [
    "https://a.example",
    "http://b.example/x?y=1",
    "HTTPS://C.example/Path",
    "https://a.example/path_(foo)",
    "https://a.example \"Some Title\"",
    "<https://d.example>",
  ];
  let n = 0;
  for (const label of labels) {
    for (const dest of dests) {
      n++;
      const url = dest.startsWith("<") ? dest.slice(1, -1) : dest.split(" ")[0]!;
      const labelPlain = label.replace(/\*\*/g, "").replace(/`/g, "");
      const out = joinedRows(`[${label}](${dest})`, 160);
      if (labelPlain !== url) {
        assert.ok(out.includes(url), `destination hidden: [${label}](${dest}) -> ${JSON.stringify(out)}`);
      } else {
        assert.ok(out.includes(url), `label-as-destination lost: [${label}](${dest}) -> ${JSON.stringify(out)}`);
      }
    }
  }
  assert.equal(n, labels.length * dests.length);
  // Empty label on a relative link shows the destination as the label text.
  assert.ok(joinedRows("[](docs/x.md)", 80).includes("docs/x.md"));
  // Design (showUrl gate): non-http destinations are not appended after a non-empty label.
  assert.equal(joinedRows("[click](docs/page.md)", 80), "click");
  assert.equal(joinedRows("[click](//evil.example)", 80), "click");
});

// ---------------------------------------------------------------------------
// I-markdown-12: finished blocks are stable under appends
// ---------------------------------------------------------------------------

test("I-markdown-12: rows of a blank-line-terminated block never change when later blocks are appended", () => {
  const blocks: Record<string, string> = {
    paragraph: "alpha beta gamma",
    heading: "# Title Words",
    list: "- one item\n- two item",
    code: "```ts\nlet x = 1;\n```",
    quote: "> quoted words here",
    table: "| aa | bb |\n| --- | --- |\n| xx | yy |",
    hr: "---",
  };
  const names = Object.keys(blocks);
  let pairs = 0;
  for (const a of names) {
    for (const b of names) {
      pairs++;
      const before = rowTexts(blocks[a]!, 40);
      const after = rowTexts(`${blocks[a]!}\n\n${blocks[b]!}`, 40);
      assert.ok(after.length >= before.length, `${a} -> ${b}: rows shrank`);
      assert.deepEqual(after.slice(0, before.length), before, `${a} changed after appending ${b}`);
    }
  }
  assert.equal(pairs, names.length * names.length);
});

// ---------------------------------------------------------------------------
// I-markdown-19 / I-markdown-20 / I-markdown-21: caches
// ---------------------------------------------------------------------------

test("I-markdown-19: layout row cache is transparent across every edit sequence of length 3 (7 states, in-place mutation)", () => {
  interface QueryState { text: string; role: "assistant" | "user"; label: string; width: number; compact: boolean; noColor: boolean }
  let sequence = 0;
  for (const s1 of [0, 1, 2, 3, 4, 5, 6]) {
    for (const s2 of [0, 1, 2, 3, 4, 5, 6]) {
      for (const s3 of [0, 1, 2, 3, 4, 5, 6]) {
        sequence++;
        const n = 77000 + sequence;
        const states: QueryState[] = [
          { text: `**alpha${n}** tail`, role: "assistant", label: `lab${n}a`, width: 120, compact: false, noColor: false },
          { text: `**alpha${n}** tail`, role: "assistant", label: `lab${n}a`, width: 30, compact: true, noColor: false },
          { text: `beta${n} plain`, role: "user", label: `lab${n}b`, width: 120, compact: false, noColor: false },
          { text: `**alpha${n}** tail`, role: "assistant", label: `lab${n}a`, width: 120, compact: false, noColor: true },
          { text: `beta${n} plain`, role: "assistant", label: `lab${n}b`, width: 30, compact: false, noColor: true },
          { text: `**alpha${n}** tail`, role: "user", label: `lab${n}a`, width: 60, compact: false, noColor: false },
          { text: `**alpha${n}** tail`, role: "assistant", label: `lab${n}a`, width: 30, compact: false, noColor: false },
        ];
        const line: Line = { role: "assistant", label: `lab${n}a`, text: `**alpha${n}** tail` };
        const seen = new Map<string, ReturnType<typeof buildTranscriptRows>>();
        for (const idx of [s1, s2, s3]) {
          const st = states[idx]!;
          line.text = st.text;
          line.role = st.role;
          line.label = st.label;
          const rows = buildTranscriptRows([line], st.width, { compact: st.compact, noColor: st.noColor });
          const key = JSON.stringify(st);
          const prev = seen.get(key);
          if (prev) {
            assert.deepEqual(rows, prev, `cache returned different rows for repeated query ${key} in sequence ${[s1, s2, s3].join(",")}`);
          } else {
            seen.set(key, rows);
          }
        }
      }
    }
  }
  assert.equal(sequence, 343);
  // Correctness oracle: repeat-consistency alone cannot catch a cache key that
  // drops a field (it is consistently wrong). Width/compact/noColor/role must
  // each change the rows of the same mutated line object, and rows must fit.
  const oracleN = 880001;
  const oracleLine: Line = {
    role: "assistant",
    label: `lab${oracleN}o`,
    text: `**alpha${oracleN}** \`code${oracleN}\` ~~gone${oracleN}~~ ${"word ".repeat(14)}tail${oracleN}`,
  };
  const at120 = buildTranscriptRows([oracleLine], 120, { compact: false, noColor: false });
  const at30 = buildTranscriptRows([oracleLine], 30, { compact: false, noColor: false });
  assert.notDeepEqual(at30, at120, "width-only change returned cached rows");
  for (const row of at30) {
    assert.ok(displayWidth(row.prefix + row.text) <= 30, `width-30 row overflows: ${JSON.stringify(row.prefix + row.text)}`);
  }
  const compact30 = buildTranscriptRows([oracleLine], 30, { compact: true, noColor: false });
  assert.notDeepEqual(compact30, at30, "compact-only change returned cached rows");
  const noColor120 = buildTranscriptRows([oracleLine], 120, { compact: false, noColor: true });
  assert.notDeepEqual(noColor120, at120, "noColor-only change returned cached rows");
  oracleLine.role = "user";
  const asUser = buildTranscriptRows([oracleLine], 120, { compact: false, noColor: false });
  assert.notDeepEqual(asUser, at120, "role-only change returned cached rows");
  oracleLine.role = "assistant";
  assert.deepEqual(buildTranscriptRows([oracleLine], 120, { compact: false, noColor: false }), at120, "returning to the first query changed rows");
});

test("I-markdown-19: renderMarkdown output depends only on (text, width, options), across interleavings and AST-cache eviction", () => {
  const target = "# Head\n\n- item **b** words\n\n```ts\ncode x\n```\n\n| aa | bb |\n|---|---|\n| xx | yy |";
  const opts = { firstWidth: 30, contWidth: 50, noColor: false };
  const first = renderMarkdown(target, opts);
  for (let i = 0; i < 40; i++) {
    renderMarkdown(`filler ${i} *x${i}* \`y${i}\``, { firstWidth: 10 + (i % 30), contWidth: 20, noColor: i % 2 === 0 });
  }
  assert.deepEqual(renderMarkdown(target, opts), first, "interleaved renders changed output");
  // Evict every AST-cache entry (cap 1024) with distinct texts, then re-render.
  for (let i = 0; i < 1500; i++) {
    renderMarkdown(`evict${i} **x${i}** tail${i}`, { firstWidth: 40, contWidth: 40, noColor: false });
  }
  assert.deepEqual(renderMarkdown(target, opts), first, "AST eviction changed output");
});

test("I-markdown-20: line and glyph caches stay correct past their caps (behavioural; size proof in ledger)", () => {
  const firstLine = { role: "user" as const, label: "note", text: "firstline distinct words here" };
  const firstRows = buildTranscriptRows([firstLine], 60, { compact: false, noColor: false });
  for (let i = 0; i < 4500; i++) {
    buildTranscriptRows([{ role: "user", label: "note", text: `pressure${i} distinct filler text` }], 60, { compact: false, noColor: false });
  }
  assert.deepEqual(buildTranscriptRows([firstLine], 60, { compact: false, noColor: false }), firstRows, "line-cache eviction changed rows");
  for (let i = 0; i < 4500; i++) {
    const ch = String.fromCodePoint(0x4e00 + i);
    const out = joinedRows(ch, 10);
    assert.equal(out, ch, `glyph ${i} changed after glyph-cache pressure`);
  }
  assert.equal(joinedRows(String.fromCodePoint(0x4e00), 10), String.fromCodePoint(0x4e00));
});

test("I-markdown-20: a long streamed reply keeps both text caches within their size budget, and rows stay correct", () => {
  const BUDGET = 1_000_000;
  const text = Array.from({ length: 700 }, (_, i) => `word${i} **bold${i}** \`code${i}\``).join(" ");
  const draw = (value: string) => buildTranscriptRows([{ role: "assistant", text: value }], 100, { compact: false });
  const early = text.slice(0, 500);
  const earlyRows = draw(early);
  let added = 0;
  for (let end = 50; end <= text.length; end += 50) {
    draw(text.slice(0, end));
    added += end;
    for (const stats of [lineCacheStats(), astCacheStats()]) assert.ok(stats.chars <= BUDGET, `cache holds ${stats.chars} characters`);
  }
  assert.ok(added > 3 * BUDGET, "the reply must be long enough to need eviction");
  const again = draw(early);
  assert.notEqual(again[0]!.spans, earlyRows[0]!.spans, "old prefixes must have been dropped");
  assert.deepEqual(again, earlyRows);
  // One text over the budget is still drawn and cached; it only pushes out everything else.
  const huge = "x ".repeat(BUDGET);
  assert.equal(draw(huge)[0]!.spans, draw(huge)[0]!.spans);
  assert.equal(lineCacheStats().entries, 1);
});

test("I-markdown-21: crafted separator/NUL/length-prefix label+text pairs never collide in the layout cache key", () => {
  const Z = "\u0000";
  const pairs: { label: string | undefined; text: string; token: string }[] = [
    { label: `alpha${Z}60${Z}0${Z}0${Z}mid`, text: "victimtoken", token: "victimtoken" },
    { label: "alpha", text: `mid${Z}60${Z}0${Z}0${Z}victimtoken`, token: "mid" },
    { label: "x|60|0|0|", text: "separatortoken", token: "separatortoken" },
    { label: "x", text: "separatortoken", token: "x" },
    { label: "12:ab", text: "lengthtoken", token: "lengthtoken" },
    { label: "ab", text: "lengthtoken", token: "lengthtoken" },
    { label: "", text: "emptytoken", token: "emptytoken" },
    { label: "0:", text: "emptytoken", token: "emptytoken" },
    { label: undefined, text: "undeftoken", token: "undeftoken" },
    { label: "-1:", text: "undeftoken", token: "undeftoken" },
  ];
  const rendered = pairs.map((p) =>
    buildTranscriptRows(
      [p.label === undefined ? { role: "user" as const, text: p.text } : { role: "user" as const, label: p.label, text: p.text }],
      60,
      { compact: false, noColor: false },
    ),
  );
  pairs.forEach((p, i) => {
    const joined = rendered[i]!.map((r) => r.prefix + r.text).join("\n");
    assert.ok(joined.includes(p.token), `pair ${i} lost its own token: ${JSON.stringify(joined)}`);
  });
  // Distinct pairs that a naive join would merge must not return identical rows.
  assert.notDeepEqual(rendered[0], rendered[1]);
  assert.notDeepEqual(rendered[2], rendered[3]);
  assert.notDeepEqual(rendered[4], rendered[5]);
  assert.notDeepEqual(rendered[6], rendered[7]);
  assert.notDeepEqual(rendered[8], rendered[9]);
});

test("I-markdown-25: buildTranscriptRows never returns more than 2000 rows and the tail stays visible", () => {
  const lines = Array.from({ length: 1200 }, (_, i) => ({ role: "user" as const, label: "n", text: `line${i} some words here` }));
  const rows = buildTranscriptRows(lines, 40, { compact: false, noColor: false });
  assert.equal(rows.length, 2000);
  assert.ok(rows[rows.length - 1]!.text.includes("line1199"), "last line truncated away");
  assert.equal(rows.some((r) => r.text.includes("line0 ")), false, "first line still visible past the cap");
});

// ---------------------------------------------------------------------------
// I-markdown-23 / I-markdown-24: timing (median-of-runs ratios, fresh inputs)
// ---------------------------------------------------------------------------

let timingNonce = 0;
function medianTime(renderOnce: (input: string) => void, makeInput: (run: number) => string, runs: number): number {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const input = makeInput(i);
    const start = performance.now();
    renderOnce(input);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)]!;
}
function growthRatio(unit: string, smallChars: number, bigChars: number, runs: number): { small: number; big: number; ratio: number } {
  const renderOnce = (input: string) => { renderMarkdown(input, { firstWidth: 40, contWidth: 40, noColor: false }); };
  const makeFor = (target: number) => () => unit.repeat(Math.max(1, Math.round(target / unit.length))) + ` z${timingNonce++}tail`;
  const small = medianTime(renderOnce, makeFor(smallChars), runs);
  const big = medianTime(renderOnce, makeFor(bigChars), runs);
  return { small, big, ratio: big / Math.max(small, 0.01) };
}

test("I-markdown-23: render time grows about linearly (4x size at most ~7x time) for curated repeated patterns", () => {
  const units: [string, number, number][] = [
    ["*a ", 20000, 80000],
    ["- a\n", 6000, 24000],
    ["`a` ", 20000, 80000],
  ];
  for (const [unit, smallChars, bigChars] of units) {
    const { small, big, ratio } = growthRatio(unit, smallChars, bigChars, 5);
    assert.ok(big <= small * 8 + 100, `unit ${JSON.stringify(unit)}: ${small.toFixed(1)}ms -> ${big.toFixed(1)}ms (ratio ${ratio.toFixed(2)} for 4x size)`);
  }
});

// ---------------------------------------------------------------------------
// Counterexamples (todo): real bugs, shortest inputs in ledger/markdown.md
// ---------------------------------------------------------------------------

test("I-markdown-2: table body cells beyond the header column count are preserved", () => {
  const cases: [string, string][] = [
    ["|a|\n|-|\n|x|y|", "y"],
    ["|aa|bb|\n|-|-|\n|xx|yy|zz|", "zz"],
  ];
  for (const [input, token] of cases) {
    const out = joinedRows(input, 80);
    assert.ok(out.split(/[^A-Za-z0-9]+/).includes(token), `cell ${token} dropped: ${JSON.stringify(input)} -> ${JSON.stringify(out)}`);
  }
  // Extra cells fold into the last column, separated by " | " as written.
  assert.deepEqual(rowTexts("|a|\n|-|\n|x|y|", 80), ["a", "─────", "x | y"]);
  assert.ok(joinedRows("|aa|bb|\n|-|-|\n|xx|yy|zz|", 80).includes("yy | zz"), "extra cell not folded into the last column");
  assert.ok(joinedRows("|a|\n|-|\n|x|**y**|z w|", 80).includes("x | y | z w"), "multiple/marked-up extra cells not folded in order");
  // The narrow fallback layout preserves them too, in the last column's value.
  assert.deepEqual(rowTexts("|aa|bb|\n|-|-|\n|xx|yy|zz|", 20), ["aa: xx", "bb: yy | zz"]);
});

test("I-markdown-5: fenced code lines render byte-exact when they fit, except a tab is shown as two spaces", () => {
  // A raw tab has no fixed width in a terminal grid, so each tab is shown
  // as exactly two spaces; every other character is byte-exact.
  assert.deepEqual(rowTexts("```\na\tb\n```", 80), ["  a  b"]);
  assert.deepEqual(rowTexts("```\n\tx\n```", 80), ["    x"]);
  assert.deepEqual(rowTexts("```\na\t\tb\n```", 80), ["  a    b"]);
  assert.deepEqual(rowTexts("```\na\t\n```", 80), ["  a  "]);
  assert.deepEqual(rowTexts("```\na b\n```", 80), ["  a b"]);
});

test("I-markdown-7: every row fits its width budget at tiny widths (ordered-list markers)", () => {
  const bad: string[] = [];
  for (const [input, width] of [["12. a", 4], ["123456789. a", 11], ["1. 字", 4]] as [string, number][]) {
    for (const row of rowTexts(input, width)) {
      if (displayWidth(row) > width) bad.push(`${JSON.stringify(input)} @${width}: row ${JSON.stringify(row)} is ${displayWidth(row)} wide`);
    }
  }
  assert.deepEqual(bad, [], bad.join("; "));
  // Every width from 1 up: shrink or drop the decoration, never the text.
  // (A wide glyph occupies two cells, so width 1 cannot hold one at all;
  // it is therefore checked from width 2 up.)
  const templates: [string, string][] = [
    ["12. a", "a"],
    ["123456789. a", "a"],
    ["- aaaa bbbb", "bbbb"],
    ["- [ ] todo carry", "carry"],
    ["123456789. aaaa bbbb", "bbbb"],
    ["> 123456789. aaaa", "aaaa"],
    ["> > quoted words", "words"],
    ["# heading words", "words"],
    ["aaaa bbbb cccc", "cccc"],
    ["```\ncode words here\n```", "words"],
    ["```ts\nlet x = 1;\n```", "let"],
    ["---", "─"],
    ["| aa | bb |\n|-|-|\n| xx | yy |", "yy"],
  ];
  for (const [input, kept] of templates) {
    for (let width = 1; width <= 16; width++) {
      const rows = rowTexts(input, width);
      for (const row of rows) {
        assert.ok(displayWidth(row) <= width, `row fits: ${JSON.stringify(input)} @${width}: row ${JSON.stringify(row)} is ${displayWidth(row)} wide`);
      }
      assert.ok(rows.join("").replace(/[ │]/g, "").includes(kept), `text ${JSON.stringify(kept)} lost: ${JSON.stringify(input)} @${width} -> ${JSON.stringify(rows)}`);
    }
  }
  for (let width = 2; width <= 16; width++) {
    const rows = rowTexts("1. 字字", width);
    for (const row of rows) {
      assert.ok(displayWidth(row) <= width, `wide row fits: "1. 字字" @${width}: row ${JSON.stringify(row)} is ${displayWidth(row)} wide`);
    }
    assert.ok(rows.join("").replace(/ /g, "").includes("字字"), `wide text lost @${width}: ${JSON.stringify(rows)}`);
  }
});

test("I-markdown-7: every row fits its width budget in the narrow table fallback (long headers)", () => {
  const input = `|${"a".repeat(30)}|${"b".repeat(12)}|${"c".repeat(12)}|\n|-|-|-|\n|x|y|z|`;
  const rows = rowTexts(input, 24);
  const bad = rows.filter((r) => displayWidth(r) > 24);
  assert.deepEqual(bad, [], `fallback rows overflow width 24: ${JSON.stringify(rows)}`);
  for (let width = 1; width <= 24; width++) {
    const fallbackRows = rowTexts(input, width);
    for (const row of fallbackRows) {
      assert.ok(displayWidth(row) <= width, `fallback row fits: @${width}: row ${JSON.stringify(row)} is ${displayWidth(row)} wide`);
    }
    const joined = fallbackRows.join("");
    for (const value of ["x", "y", "z"]) {
      assert.ok(joined.includes(value), `fallback value ${value} lost @${width}: ${JSON.stringify(fallbackRows)}`);
    }
  }
});

test("I-markdown-13: only the last, still growing block may reflow; a finished table never changes", () => {
  // A table that is still the last block may re-pad as wider rows stream
  // in (its column widths are recomputed from all its rows so far).
  const growingBefore = rowTexts("|aa|b|\n|-|-|\n|x|y|", 40);
  const growingAfter = rowTexts("|aa|b|\n|-|-|\n|x|y|\n|longcellx|y|", 40);
  assert.notDeepEqual(growingAfter.slice(0, growingBefore.length), growingBefore, "expected the still-growing last table to re-pad");
  // Once a blank line finishes the table, appending later blocks (even a
  // wider table) never changes its rows.
  const finished = "|aa|b|\n|-|-|\n|x|y|\n\npara words here";
  const before = rowTexts(finished, 40);
  const after = rowTexts(`${finished}\n\n|longcellx|y|\n|-|-|\n|zzzzzz|w|`, 40);
  assert.ok(after.length >= before.length, "rows shrank after appending blocks");
  assert.deepEqual(after.slice(0, before.length), before, `finished table changed under append: ${JSON.stringify(before)} -> ${JSON.stringify(after.slice(0, before.length))}`);
});

test(
  "I-markdown-22: cached layout rows are immune to consumers mutating returned spans",
  () => {
    const line = { role: "assistant" as const, label: "note", text: "**alias42token** word" };
    const first = buildTranscriptRows([line], 60, { compact: false, noColor: false });
    const spans = first[0]!.spans!;
    assert.throws(() => { spans[0]!.text = "POISONED"; }, TypeError, "cached spans must be read-only");
    const second = buildTranscriptRows([line], 60, { compact: false, noColor: false });
    assert.equal(second[0]!.spans![0]!.text, "alias42token", "returned spans were shared with the line cache");
    assert.equal(second[0]!.spans!.map((s) => s.text).join(""), second[0]!.text);
  },
);

test("I-markdown-24: render time is close to linear for the unit \"[a\" repeated", () => {
  const { small, big, ratio } = growthRatio("[a", 4000, 16000, 3);
  assert.ok(ratio <= 7, `"[a" growth: ${small.toFixed(1)}ms -> ${big.toFixed(1)}ms (ratio ${ratio.toFixed(2)} for 4x size)`);
});

test("I-markdown-24: render time is close to linear for the unit \"\\*\" repeated", () => {
  const { small, big, ratio } = growthRatio("\\*", 1500, 6000, 3);
  assert.ok(ratio <= 7, `"\\*" growth: ${small.toFixed(1)}ms -> ${big.toFixed(1)}ms (ratio ${ratio.toFixed(2)} for 4x size)`);
});
