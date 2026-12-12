import assert from "node:assert/strict";
import test from "node:test";
import { fc, options } from "./support.ts";
import { buildTranscriptRows } from "../../src/ui/layout.ts";
import { renderMarkdown } from "../../src/ui/markdown.ts";
import { displayWidth } from "../../src/ui/text.ts";
import type { Line } from "../../src/api.ts";

// Visible words/tokens must survive as a subsequence, in order.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const counters: Record<string, number> = {};
function hit(key: string): void {
  counters[key] = (counters[key] ?? 0) + 1;
}
function tokensOf(text: string): string[] {
  return text.match(/[A-Za-z0-9]+/g) ?? [];
}
function assertSubsequence(expected: readonly string[], actual: readonly string[], ctx: string): void {
  let i = 0;
  for (const tok of actual) {
    if (i < expected.length && tok === expected[i]) i++;
  }
  assert.equal(i, expected.length, `${ctx}: lost words ${JSON.stringify(expected.slice(i))} in ${JSON.stringify(actual)}`);
}
function assertNoControls(text: string, ctx: string): void {
  assert.equal(CONTROL_RE.test(text), false, `${ctx}: control character in ${JSON.stringify(text)}`);
}
function assertRowsFit(width: number, texts: readonly string[], ctx: string): void {
  for (const t of texts) {
    assert.ok(displayWidth(t) <= width, `${ctx}: row width ${displayWidth(t)} > ${width}: ${JSON.stringify(t)}`);
  }
}

// --- Generated Markdown trees (B30/B33) -------------------------------------
interface Frag { style: number; nest: number }
type BlockDesc =
  | { kind: "heading"; level: number; frags: Frag[] }
  | { kind: "paragraph"; frags: Frag[] }
  | { kind: "quote"; frags: Frag[] }
  | { kind: "hr" }
  | { kind: "list"; items: { delta: number; ordered: boolean; frags: Frag[] }[] }
  | { kind: "fence"; lang: boolean; lineCounts: number[] }
  | { kind: "table"; cols: number; rows: number };

const fragArb = fc.record({ style: fc.integer({ min: 0, max: 6 }), nest: fc.integer({ min: 0, max: 1 }) });
const fragSeq = (min: number, max: number) => fc.array(fragArb, { minLength: min, maxLength: max });
const blockArb: fc.Arbitrary<BlockDesc> = fc.oneof(
  fc.record({ kind: fc.constant("heading" as const), level: fc.integer({ min: 1, max: 6 }), frags: fragSeq(1, 4) }),
  fc.record({ kind: fc.constant("paragraph" as const), frags: fragSeq(2, 6) }),
  fc.record({ kind: fc.constant("quote" as const), frags: fragSeq(1, 4) }),
  fc.record({ kind: fc.constant("hr" as const) }),
  fc.record({
    kind: fc.constant("list" as const),
    items: fc.array(
      fc.record({ delta: fc.integer({ min: -1, max: 2 }), ordered: fc.boolean(), frags: fragSeq(1, 3) }),
      { minLength: 1, maxLength: 4 },
    ),
  }),
  fc.record({
    kind: fc.constant("fence" as const),
    lang: fc.boolean(),
    lineCounts: fc.array(fc.integer({ min: 0, max: 4 }), { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    kind: fc.constant("table" as const),
    cols: fc.integer({ min: 2, max: 3 }),
    rows: fc.integer({ min: 1, max: 3 }),
  }),
);

// Print a generated tree to Markdown; collect visible tokens and used styles.
function printDoc(descs: readonly BlockDesc[]) {
  const used = new Set<string>();
  const blocksMd: string[] = [];
  const blockTokens: string[][] = [];
  const blockMeta: { headerTokens: string[]; bodyTokens: string[] }[] = [];
  let counter = 0;
  for (const desc of descs) {
    const toks: string[] = [];
    const tok = (): string => {
      const t = `tok${counter++}x`;
      toks.push(t);
      return t;
    };
    function frag(f: Frag): string {
      switch (f.style) {
        case 1: {
          used.add("bold");
          if (f.nest) { const a = tok(), b = tok(), c = tok(); used.add("italic"); return `**${a} *${b}* ${c}**`; }
          return `**${tok()}**`;
        }
        case 2: used.add("italic"); return `*${tok()}*`;
        case 3: {
          used.add("strike");
          if (f.nest) { const a = tok(), b = tok(); used.add("bold"); return `~~${a} **${b}**~~`; }
          return `~~${tok()}~~`;
        }
        case 4: used.add("code"); return `\`${tok()}\``;
        case 5: { used.add("link"); const t = tok(); return `[${t}](docs/${t}.md)`; }
        case 6: {
          used.add("link");
          const t = tok();
          toks.push("https", "example", "com");
          const slug = tok();
          return `[${t}](https://example.com/${slug})`;
        }
        default: {
          if (f.nest) { const a = tok(), b = tok(), c = tok(); used.add("italic"); used.add("bold"); return `*${a} **${b}** ${c}*`; }
          return tok();
        }
      }
    }
    const seq = (fs: readonly Frag[]): string => fs.map((f) => frag(f)).join(" ");
    const meta = { headerTokens: [] as string[], bodyTokens: [] as string[] };
    let md: string;
    switch (desc.kind) {
      case "heading": used.add("heading"); md = `${"#".repeat(desc.level)} ${seq(desc.frags)}`; break;
      case "paragraph": md = seq(desc.frags); break;
      case "quote": used.add("quote"); md = `> ${seq(desc.frags)}`; break;
      case "hr": used.add("hr"); md = "---"; break;
      case "list": {
        used.add("list");
        let depth = 0;
        md = desc.items.map((item, idx) => {
          depth = idx === 0 ? 0 : Math.max(0, Math.min(2, depth + item.delta));
          return `${"  ".repeat(depth)}${item.ordered ? `${idx + 1}. ` : "- "}${seq(item.frags)}`;
        }).join("\n");
        break;
      }
      case "fence": {
        used.add("fence");
        const lines = desc.lineCounts.map((n) => Array.from({ length: n }, () => tok()).join(" "));
        md = `\`\`\`${desc.lang ? "ts" : ""}\n${lines.join("\n")}\n\`\`\``;
        break;
      }
      case "table": {
        // Plain short cells: narrow renderers may use a "Header: value" layout,
        // so callers check header presence plus body order (see blockMeta).
        used.add("table");
        const cell = () => tok();
        const row = () => `| ${Array.from({ length: desc.cols }, cell).join(" | ")} |`;
        const sep = `|${" --- |".repeat(desc.cols)}`;
        const headerRow = row();
        meta.headerTokens = [...toks];
        const bodyRows = Array.from({ length: desc.rows }, row);
        meta.bodyTokens = toks.slice(meta.headerTokens.length);
        md = [headerRow, sep, ...bodyRows].join("\n");
        break;
      }
    }
    blocksMd.push(md);
    blockTokens.push(toks);
    blockMeta.push(meta);
  }
  return { blocksMd, blockTokens, blockMeta, used };
}

// Tables may render grid-style (headers, then rows) or as repeated
// "Header: value" lines at narrow widths, so order is checked on body
// tokens and headers are checked for presence (both layouts show them).
function orderedExpected(
  blockTokens: readonly string[][],
  blockMeta: readonly { headerTokens: string[]; bodyTokens: string[] }[],
  count = blockTokens.length,
): { seq: string[]; headers: string[] } {
  const seq: string[] = [];
  const headers: string[] = [];
  for (let i = 0; i < count; i++) {
    const meta = blockMeta[i]!;
    if (meta.headerTokens.length > 0) {
      seq.push(...meta.bodyTokens);
      headers.push(...meta.headerTokens);
    } else {
      seq.push(...blockTokens[i]!);
    }
  }
  return { seq, headers };
}

const wordArb = fc.integer({ min: 1, max: 999 }).map((n) => `w${n}`);

test("B30: generated Markdown trees render visible words in order without styling markers", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(blockArb, { minLength: 1, maxLength: 5 }),
      fc.integer({ min: 48, max: 120 }),
      async (descs, width) => {
        const { blocksMd, blockTokens, blockMeta, used } = printDoc(descs);
        const md = blocksMd.join("\n\n");
        const { seq: expected, headers } = orderedExpected(blockTokens, blockMeta);
        const rendered = renderMarkdown(md, { firstWidth: width, contWidth: width, noColor: false });
        const texts = rendered.rows.map((r) => r.text);
        assertRowsFit(width, texts, "B30");
        for (const t of texts) assertNoControls(t, "B30");
        for (const r of rendered.rows) for (const s of r.spans) assertNoControls(s.text, "B30 span");
        const joined = texts.join("\n");
        const actualToks = tokensOf(joined);
        assertSubsequence(expected, actualToks, "B30");
        for (const h of headers) assert.ok(actualToks.includes(h), `B30: table header ${h} lost`);
        if (used.has("bold")) assert.equal(joined.includes("**"), false, `B30 raw ** leaked: ${joined}`);
        if (used.has("italic")) assert.equal(joined.includes("*"), false, `B30 raw * leaked: ${joined}`);
        if (used.has("strike")) assert.equal(joined.includes("~~"), false, `B30 raw ~~ leaked: ${joined}`);
        if (used.has("code")) assert.equal(joined.includes("`"), false, `B30 raw backtick leaked: ${joined}`);
        if (used.has("link")) assert.equal(joined.includes("]("), false, `B30 raw link leaked: ${joined}`);
        if (used.has("heading")) assert.equal(/^\s*#{1,6}\s/m.test(joined), false, `B30 raw heading leaked: ${joined}`);
        if (used.has("quote")) assert.equal(/^\s*>/m.test(joined.replace(/^\s*│.*$/gm, "")), false, `B30 raw quote leaked: ${joined}`);
        if (used.has("list")) assert.equal(/^\s*[-+]\s/m.test(joined), false, `B30 raw list leaked: ${joined}`);
        if (used.size > 1) hit("B30-styled");
      },
    ),
    options<[BlockDesc[], number]>(100, {
      examples: [[
        [{ kind: "heading", level: 1, frags: [{ style: 1, nest: 0 }, { style: 4, nest: 0 }] }],
        80,
      ]],
    }),
  );
  assert.ok((counters["B30-styled"] ?? 0) > 0, "B30: styled inline case never generated");
});

// --- B31: ordinary text must not be mangled ---------------------------------
const notMangledArb: fc.Arbitrary<{ text: string; expected: string; kind: string }> = fc.oneof(
  fc.tuple(wordArb, wordArb, wordArb, wordArb, fc.integer({ min: 2, max: 4 })).map(([a, b, c, d, k]) => {
    const id = [a, b, c, d].slice(0, k).join("_");
    return { text: `Note ${id} and ${a}_${b} end`, expected: `Note ${id} and ${a}_${b} end`, kind: "snake" };
  }),
  fc.tuple(fc.constantFrom("C", "D", "E"), wordArb, wordArb, wordArb, fc.boolean()).map(([drive, a, b, c, under]) => {
    const seg = under ? `_${b}` : b;
    const text = `Note path ${drive}:\\Users\\${a}\\${seg}\\file.ts end`;
    return { text, expected: text, kind: "windows" };
  }),
  fc.tuple(wordArb, wordArb, fc.constantFrom("ts", "tsx", "js"), fc.boolean()).map(([a, b, ext, star]) => {
    const text = star ? `Note glob ${a}/*.${ext} and ${b}/**/*.${ext} end` : `Note glob src/*.${ext} and ${a}/*/${b}.${ext} end`;
    return { text, expected: text, kind: "glob" };
  }),
  fc.tuple(fc.integer({ min: 1, max: 999 }), fc.integer({ min: 1, max: 999 })).map(([a, b]) => {
    const text = `Note budget $${a} or $${b} to $${a + b} total`;
    return { text, expected: text, kind: "money" };
  }),
  fc.tuple(fc.integer({ min: 2, max: 99 }), fc.integer({ min: 2, max: 99 }), fc.integer({ min: 2, max: 99 }), fc.boolean()).map(([a, b, c, spaced]) => {
    const text = spaced ? `Note math ${a} * ${b} * ${c} done` : `Note math ${a}*${b}*${c} done`;
    return { text, expected: text, kind: "multiply" };
  }),
  fc.record({
    tpl: fc.integer({ min: 0, max: 5 }),
    a: wordArb, b: wordArb, c: wordArb, d: wordArb, e: wordArb,
  }).map(({ tpl, a, b, c, d, e }) => {
    const body = [
      `**${a} *${b} ~~${c} \`${d} [${e}](https://example.com`,
      `**${a} end`,
      `${a}** end`,
      `*${a} and ~~${b} end`,
      `\`${a} and [${b}](https://example.com/${c} end`,
      `[${a}](${c} and ${b}__ end`,
    ][tpl]!;
    const text = `Note ${body}`;
    return { text, expected: text, kind: "unbalanced" };
  }),
  fc.tuple(wordArb, wordArb, wordArb, wordArb).map(([a, b, c, d]) => {
    const content = `**${a}** *${b}* ~~${c}~~ [${d}](https://x/${a}) $${a} #tag`;
    return { text: `Note \`${content}\` end${d}`, expected: `Note ${content} end${d}`, kind: "codespan" };
  }),
);

test("B31: snake_case, paths, globs, money, multiplication, unbalanced markers and code spans stay exact", async () => {
  await fc.assert(
    fc.asyncProperty(notMangledArb, async ({ text, expected, kind }) => {
      hit(`B31-${kind}`);
      const rendered = renderMarkdown(text, { firstWidth: 500, contWidth: 500, noColor: false });
      const joined = rendered.rows.map((r) => r.text).join("\n");
      for (const t of rendered.rows.map((r) => r.text)) assertNoControls(t, "B31");
      assert.ok(joined.includes(expected), `B31 ${kind}: ${JSON.stringify(expected)} mangled to ${JSON.stringify(joined)}`);
    }),
    options(100, {
      examples: [
        [{ text: "Note w1_w2 and w1_w2 end", expected: "Note w1_w2 and w1_w2 end", kind: "snake" }],
        [{ text: "Note path C:\\Users\\w1\\w2\\file.ts end", expected: "Note path C:\\Users\\w1\\w2\\file.ts end", kind: "windows" }],
        [{ text: "Note glob src/*.ts and w1/*/w2.ts end", expected: "Note glob src/*.ts and w1/*/w2.ts end", kind: "glob" }],
        [{ text: "Note budget $1 or $2 to $3 total", expected: "Note budget $1 or $2 to $3 total", kind: "money" }],
        [{ text: "Note math 2*3*4 done", expected: "Note math 2*3*4 done", kind: "multiply" }],
        [{ text: "Note **w1 end", expected: "Note **w1 end", kind: "unbalanced" }],
        [{
          text: "Note `**w1** *w2* ~~w3~~ [w4](https://x/w1) $w1 #tag` endw4",
          expected: "Note **w1** *w2* ~~w3~~ [w4](https://x/w1) $w1 #tag endw4",
          kind: "codespan",
        }],
      ],
    }),
  );
  for (const k of ["snake", "windows", "glob", "money", "multiply", "unbalanced", "codespan"]) {
    assert.ok((counters[`B31-${k}`] ?? 0) > 0, `B31: category ${k} never generated`);
  }
});

const mdHeavyArb = fc.record({
  a: wordArb, b: wordArb, c: wordArb, d: wordArb, e: wordArb,
  tpl: fc.integer({ min: 0, max: 2 }),
}).map(({ a, b, c, d, e, tpl }) => [
  `**${a}** *${b}* \`${c}\` [${d}](https://example.com/${e}) #${a} ~~${b}~~`,
  `## Head${a} **${b}** and \`${c}\``,
  `- item ${a} **${b}** \`${c}\` [${d}](docs/${e}.md)`,
][tpl]!);

test("B31: only assistant lines are parsed; user, tool and system text stays literal", async () => {
  await fc.assert(
    fc.asyncProperty(mdHeavyArb, async (text) => {
      hit("B31-literal");
      const nonAssistant: Line[] = [
        { role: "user", label: "note", text },
        { role: "tool", label: "completed", text },
        { role: "system", label: "note", text },
      ];
      for (const line of nonAssistant) {
        const rows = buildTranscriptRows([line], 300, { compact: false, noColor: false });
        const joined = rows.map((r) => r.prefix + r.text).join("\n");
        assert.ok(joined.includes(text), `B31 ${line.role}: literal lost: ${JSON.stringify(joined)}`);
        for (const r of rows) assertNoControls(r.prefix + r.text, "B31 literal");
      }
      // Assistant contrast queried after the literal roles primed any role-blind cache.
      const rows = buildTranscriptRows([{ role: "assistant", label: "note", text }], 300, { compact: false, noColor: false });
      const joinedA = rows.map((r) => r.prefix + r.text).join("\n");
      assert.equal(joinedA.includes("**"), false, `B31 assistant kept **: ${joinedA}`);
      assert.equal(joinedA.includes("]("), false, `B31 assistant kept link syntax: ${joinedA}`);
    }),
    options(100, { examples: [["**w1** *w2* `w3` [w4](https://example.com/w5) #w1 ~~w2~~"]] }),
  );
  assert.ok((counters["B31-literal"] ?? 0) > 0);
});

test("B31: multiline user/system text stays literal line-for-line", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(mdHeavyArb, { minLength: 2, maxLength: 4 }), async (parts) => {
      hit("B31-multiline");
      const text = parts.join("\n");
      for (const role of ["user", "system"] as const) {
        const rows = buildTranscriptRows([{ role, label: "note", text }], 300, { compact: false, noColor: false });
        assert.equal(rows.map((r) => r.text).join("\n"), text, `B31 multiline ${role} mangled`);
      }
    }),
    options(60, { examples: [[["**w1** *w2*", "## Headw3 **w4**"]]] }),
  );
  assert.ok((counters["B31-multiline"] ?? 0) > 0);
});

// --- B32: fence rows carry only code plus plain indentation ------------------
const codeTokenArb = fc.record({
  w: wordArb,
  punct: fc.constantFrom("", "=", ";", "==", "+-", "->", "**", "#", "[]", "()", "*/"),
}).map(({ w, punct }) => `${punct}${w}${punct === ";" ? ";" : ""}`);
const codeLineArb = fc.record({
  indent: fc.integer({ min: 0, max: 6 }),
  tokens: fc.array(codeTokenArb, { minLength: 0, maxLength: 5 }),
}).map(({ indent, tokens }) => (tokens.length === 0 ? "" : " ".repeat(indent) + tokens.join(" ")));

test("B32: fence rows contain only code plus plain indentation; fitting lines appear exactly", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(codeLineArb, { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      fc.integer({ min: 24, max: 120 }),
      async (lines, lang, width) => {
        hit("B32-fence");
        const md = `\`\`\`${lang ? "ts" : ""}\n${lines.join("\n")}\n\`\`\``;
        const rendered = renderMarkdown(md, { firstWidth: width, contWidth: width, noColor: false });
        assertRowsFit(width, rendered.rows.map((r) => r.text), "B32");
        for (const r of rendered.rows) assertNoControls(r.text, "B32");
        const codeRows = lang ? rendered.rows.slice(1) : rendered.rows;
        assert.ok(codeRows.length >= 1, "B32: no code rows");
        for (const r of codeRows) {
          assert.ok(r.text.startsWith("  "), `B32: code row lacks plain two-space indent: ${JSON.stringify(r.text)}`);
          assert.equal(/[│┌┐└┘]/.test(r.text), false, `B32: box char in copied code row: ${JSON.stringify(r.text)}`);
        }
        const expectedTokens = tokensOf(lines.join("\n"));
        const actualTokens = tokensOf(codeRows.map((r) => r.text.replace(/^ {2}/, "")).join("\n"));
        assert.deepEqual(actualTokens, expectedTokens, "B32: code tokens changed by wrapping");
        for (const line of lines) {
          if (displayWidth(`  ${line}`) <= width) {
            assert.ok(codeRows.some((r) => r.text === `  ${line}`), `B32: fitting line not exact: ${JSON.stringify(line)} rows=${JSON.stringify(codeRows.map((r) => r.text))}`);
          }
        }
      },
    ),
    options(100, { examples: [[["alpha beta", "gamma"], true, 80]] }),
  );
  assert.ok((counters["B32-fence"] ?? 0) > 0);
});

// --- B33: streaming prefixes -------------------------------------------------
// http links expand to a long URL word that legitimately hard-wraps at narrow
// widths, splitting its slug token; finished-word checks use relative links.
function withoutHttpLinks(descs: readonly BlockDesc[]): BlockDesc[] {
  const frag = (f: Frag): Frag => (f.style === 6 ? { ...f, style: 5 } : f);
  return descs.map((d) => {
    switch (d.kind) {
      case "heading": case "paragraph": case "quote":
        return { ...d, frags: d.frags.map(frag) };
      case "list":
        return { ...d, items: d.items.map((it) => ({ ...it, frags: it.frags.map(frag) })) };
      default:
        return d;
    }
  });
}
test("B33: every prefix renders without throwing, within width, and finished blocks keep their words", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(blockArb, { minLength: 1, maxLength: 3 }),
      fc.integer({ min: 20, max: 100 }),
      async (descs, width) => {
        hit("B33-prefix");
        const { blocksMd, blockTokens, blockMeta } = printDoc(withoutHttpLinks(descs));
        const full = blocksMd.join("\n\n");
        // Every character prefix: no throw, bounded, control-free.
        for (let len = 1; len <= full.length; len++) {
          const rendered = renderMarkdown(full.slice(0, len), { firstWidth: width, contWidth: width, noColor: false });
          assert.ok(rendered.rows.length >= 1, `B33 len=${len}: no rows`);
          assertRowsFit(width, rendered.rows.map((r) => r.text), `B33 len=${len}`);
          for (const r of rendered.rows) assertNoControls(r.text, `B33 len=${len}`);
        }
        // Finished part = whole blocks up to each block boundary.
        for (let k = 1; k <= blocksMd.length; k++) {
          const prefix = blocksMd.slice(0, k).join("\n\n");
          const rendered = renderMarkdown(prefix, { firstWidth: width, contWidth: width, noColor: false });
          const { seq, headers } = orderedExpected(blockTokens, blockMeta, k);
          const actualToks = tokensOf(rendered.rows.map((r) => r.text).join("\n"));
          assertSubsequence(seq, actualToks, `B33 finished k=${k}`);
          for (const h of headers) assert.ok(actualToks.includes(h), `B33 finished k=${k}: table header ${h} lost`);
        }
      },
    ),
    options<[BlockDesc[], number]>(25, {
      examples: [[
        [{ kind: "paragraph", frags: [{ style: 0, nest: 0 }, { style: 1, nest: 0 }] }],
        80,
      ]],
    }),
  );
  assert.ok((counters["B33-prefix"] ?? 0) > 0);
});

function adversarial(kind: number, c: number): string {
  switch (kind) {
    case 0: return "*".repeat(c);
    case 1: return "_".repeat(c);
    case 2: return "[".repeat(c);
    case 3: return "`".repeat(c);
    case 4: return "|".repeat(c);
    case 5: return "*a ".repeat(Math.floor(c / 3));
    case 6: return "[word](https://example.com) ".repeat(Math.floor(c / 10));
    case 7: return "`code` ".repeat(Math.floor(c / 5));
    case 8: return "~~a ".repeat(Math.floor(c / 4));
    default: return "| a | b |\n|---|---|\n" + "| x | y |\n".repeat(Math.max(1, Math.floor(c / 20)));
  }
}

test("B33: thousands of *, _, [, `, | and marker patterns render bounded, control-free, without blow-up", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 9 }),
      fc.integer({ min: 500, max: 2500 }),
      fc.integer({ min: 20, max: 80 }),
      async (kind, count, width) => {
        hit("B33-adversarial");
        const input = adversarial(kind, count);
        const t0 = Date.now();
        const rendered = renderMarkdown(input, { firstWidth: width, contWidth: width, noColor: false });
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 5000, `B33 kind=${kind} n=${count}: took ${elapsed}ms (generous limit)`);
        assertRowsFit(width, rendered.rows.map((r) => r.text), `B33 adversarial kind=${kind}`);
        for (const r of rendered.rows) assertNoControls(r.text, "B33 adversarial");
      },
    ),
    options(40, { examples: [[0, 1000, 40]] }),
  );
  assert.ok((counters["B33-adversarial"] ?? 0) > 0);
});

test("B33: nested blockquote run never throws and never exceeds width", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 20, max: 2500 }),
      fc.integer({ min: 20, max: 80 }),
      async (depth, width) => {
        hit("B33-nested-quote");
        const rendered = renderMarkdown(">".repeat(depth) + " hi there", { firstWidth: width, contWidth: width, noColor: false });
        assertRowsFit(width, rendered.rows.map((r) => r.text), `B33 nested quote depth=${depth}`);
        for (const r of rendered.rows) assertNoControls(r.text, "B33 nested quote");
      },
    ),
    options(30, { examples: [[100, 40]] }),
  );
  assert.ok((counters["B33-nested-quote"] ?? 0) > 0);
});

test("B33: a deeply quoted numbered list keeps its text when resized", () => {
  const input = "> ".repeat(50_000) + "123456789. 素 hello";
  for (const width of [20, 79, 120, 20]) {
    const { rows } = renderMarkdown(input, { firstWidth: width, contWidth: width, noColor: false });
    assertRowsFit(width, rows.map(r => r.text), "nested ordered list");
    const content = rows.map(r => r.text).join("").replace(/[│\s]/g, "");
    assert.equal(content, "123456789.素hello");
  }
});

// Warm JIT before the (very generous) growth comparison.
renderMarkdown("*a ".repeat(200), { firstWidth: 40, contWidth: 40, noColor: false });
test("B33: render time grows polynomially, not exponentially, between sizes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 9 }),
      async (kind) => {
        hit("B33-growth");
        const small = adversarial(kind, 300);
        const large = adversarial(kind, 600);
        const t0 = Date.now();
        renderMarkdown(small, { firstWidth: 40, contWidth: 40, noColor: false });
        const tSmall = Math.max(1, Date.now() - t0);
        const t1 = Date.now();
        renderMarkdown(large, { firstWidth: 40, contWidth: 40, noColor: false });
        const tLarge = Date.now() - t1;
        assert.ok(tLarge < 8000, `B33 growth kind=${kind}: large render ${tLarge}ms exceeds generous limit`);
        assert.ok(tLarge <= tSmall * 25 + 3000, `B33 growth kind=${kind}: ${tSmall}ms -> ${tLarge}ms looks super-polynomial`);
      },
    ),
    options(12, { examples: [[0]] }),
  );
  assert.ok((counters["B33-growth"] ?? 0) > 0);
});

// --- Control characters from source text -------------------------------------
const controlSeqArb = fc.constantFrom(
  "\x1b[31m", "\x1b[0m", "\x1b[31;1m", "\x07", "\x9b2J", "\x1b]0;evil\x07",
  "\u202e", "\u2066", "\x00", "\x1f", "\x7f", "\x85", "\r", "\x1b]8;;http://evil\x07",
);
test("controls: rendered output never contains terminal control characters from source text", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(wordArb, { minLength: 3, maxLength: 7 }),
      fc.array(controlSeqArb, { minLength: 2, maxLength: 6 }),
      fc.boolean(),
      async (words, seqs, fence) => {
        hit("controls");
        let text = words[0]!;
        for (let i = 1; i < words.length; i++) {
          text += ` ${seqs[(i - 1) % seqs.length]!} ${words[i]!}`;
        }
        const body = fence ? `\`\`\`\n${text}\n\`\`\`` : text;
        const rendered = renderMarkdown(body, { firstWidth: 400, contWidth: 400, noColor: false });
        for (const r of rendered.rows) {
          assertNoControls(r.text, "controls assistant");
          for (const s of r.spans) assertNoControls(s.text, "controls span");
        }
        assertSubsequence(words, tokensOf(rendered.rows.map((r) => r.text).join(" ")), "controls words");
        const roles: Line["role"][] = ["assistant", "user", "system", "tool"];
        for (const role of roles) {
          const rows = buildTranscriptRows(
            [{ role, label: role === "tool" ? "completed" : "note", text: body }],
            400,
            { compact: false, noColor: false },
          );
          for (const r of rows) {
            assertNoControls(r.prefix, "controls prefix");
            assertNoControls(r.text, "controls row");
            for (const s of r.spans ?? []) assertNoControls(s.text, "controls row span");
          }
        }
      },
    ),
    options(100, { examples: [[["w1", "w2", "w3"], ["\x1b[31m"], false]] }),
  );
  assert.ok((counters["controls"] ?? 0) > 0);
});

// --- B34: transcript cache must equal a fresh computation --------------------
let cacheNonce = 0;
test("B34: cached buildTranscriptRows equals fresh results across width, compact, colour, role, label and text edits", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        a: fc.integer({ min: 10, max: 99 }), b: fc.integer({ min: 10, max: 99 }),
        c: fc.integer({ min: 10, max: 99 }), d: fc.integer({ min: 10, max: 99 }),
      }),
      async ({ a, b, c, d }) => {
        hit("B34-sequence");
        const n = ++cacheNonce;
        const labelA = `l${n}a`, labelB = `l${n}b`, labelC = `l${n}c`;
        const wA = `oa${a}`, wB = `ob${b}`, wC = `oc${c}`, wD = `od${d}`;
        const mdA = `Start **${wA}** and \`${wB}\` plus ~~${wC}~~ plain`;
        const mdB = `Next **${wD}** literal tail`;
        const line: Line = { role: "assistant", label: labelA, text: mdA };
        const joined = (rows: ReturnType<typeof buildTranscriptRows>) => rows.map((r) => r.prefix + r.text).join("\n");
        const fit = (rows: ReturnType<typeof buildTranscriptRows>, w: number) =>
          assertRowsFit(w, rows.map((r) => r.prefix + r.text), "B34");

        // Q1 large / non-compact / colour.
        const q1 = buildTranscriptRows([line], 120, { compact: false, noColor: false });
        fit(q1, 120);
        assert.equal(q1[0]!.prefix, `◆ ${labelA}  `, "B34 Q1 prefix");
        assert.ok(joined(q1).includes(wA) && joined(q1).includes(wB) && joined(q1).includes(wC), "B34 Q1 tokens");
        assert.equal(joined(q1).includes("**"), false, "B34 Q1 bold markers");

        // Q2 small / compact (width + compact changed after priming).
        const q2 = buildTranscriptRows([line], 30, { compact: true, noColor: false });
        fit(q2, 30);
        assert.equal(q2[0]!.prefix, `${labelA}: `, "B34 Q2 compact prefix");

        // Q3 noColor changed after colour priming.
        const q3 = buildTranscriptRows([line], 120, { compact: false, noColor: true });
        assert.ok(joined(q3).includes(`\`${wB}\``), `B34 Q3 noColor code ticks: ${joined(q3)}`);
        assert.ok(joined(q3).includes(`~~${wC}~~`), "B34 Q3 noColor strike markers");

        // Q4 role changed, same text/label/params.
        const q4 = buildTranscriptRows([{ role: "user", label: labelA, text: mdA }], 120, { compact: false, noColor: false });
        assert.ok(joined(q4).includes(mdA), `B34 Q4 user literal: ${joined(q4)}`);
        assert.equal(q4[0]!.prefix, `┃ ${labelA}  `, "B34 Q4 user prefix");

        // Q5 label changed.
        const q5 = buildTranscriptRows([{ role: "assistant", label: labelB, text: mdA }], 120, { compact: false, noColor: false });
        assert.equal(q5[0]!.prefix, `◆ ${labelB}  `, "B34 Q5 label prefix");

        // Q6-Q8 mutate the same object in place: text, then role, then label.
        line.text = mdB;
        const q6 = buildTranscriptRows([line], 120, { compact: false, noColor: false });
        assert.ok(joined(q6).includes(wD), "B34 Q6 mutated text token");
        assert.equal(joined(q6).includes(wA), false, "B34 Q6 stale text token");
        line.role = "user";
        const q7 = buildTranscriptRows([line], 120, { compact: false, noColor: false });
        assert.ok(joined(q7).includes(mdB), `B34 Q7 mutated role literal: ${joined(q7)}`);
        line.label = labelC;
        const q8 = buildTranscriptRows([line], 120, { compact: false, noColor: false });
        assert.equal(q8[0]!.prefix, `┃ ${labelC}  `, "B34 Q8 mutated label prefix");

        // Q9 back to Q2 parameters/values: must reproduce Q2 exactly.
        line.role = "assistant"; line.label = labelA; line.text = mdA;
        const q9 = buildTranscriptRows([line], 30, { compact: true, noColor: false });
        assert.deepEqual(q9, q2, "B34 Q9 does not reproduce Q2");

        // Appends: first line's rows are a prefix of the appended build.
        const second: Line = { role: "user", label: "note", text: `second ${wD} tail` };
        const single = buildTranscriptRows([line], 120, { compact: false, noColor: false });
        const appended = buildTranscriptRows([line, second], 120, { compact: false, noColor: false });
        assert.deepEqual(appended.slice(0, single.length), single, "B34 append changed earlier rows");
        assert.ok(joined(appended).includes(`second ${wD} tail`), "B34 appended line missing");
        const reordered = buildTranscriptRows([second, line], 120, { compact: false, noColor: false });
        fit(reordered, 120);
        assert.ok(joined(reordered).includes(wA), "B34 reordered line lost its tokens");
      },
    ),
    options(50, { examples: [[{ a: 10, b: 20, c: 30, d: 40 }]] }),
  );
  assert.ok((counters["B34-sequence"] ?? 0) > 0);
});

test("B34: cache key collisions (NUL bytes in label) never return another line's rows", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 9 }), async (_ignored) => {
      void _ignored;
      hit("B34-collision");
      const n = `${++cacheNonce}`;
      const Z = "\u0000";
      const labelA = `alpha${n}`;
      const mid = `mid${n}`, vic = `vic${n}`;
      // Victim (queried first, so its rows are fresh): label carries the separator
      // bytes that make its cache key identical to the attacker's below.
      const victim: Line = { role: "user", label: `${labelA}${Z}60${Z}0${Z}0${Z}${mid}`, text: vic };
      const attacker: Line = { role: "user", label: labelA, text: `${mid}${Z}60${Z}0${Z}0${Z}${vic}` };
      const opts = { compact: false, noColor: false } as const;
      const victimRows = buildTranscriptRows([victim], 60, opts);
      assert.equal(victimRows[0]!.text, vic, "B34 collision victim sanity");
      const attackerRows = buildTranscriptRows([attacker], 60, opts);
      assert.equal(attackerRows[0]!.prefix, `┃ ${labelA}  `, `B34 collision: attacker got victim prefix ${JSON.stringify(attackerRows[0]!.prefix)}`);
      assert.equal(attackerRows[0]!.text, `${mid}6000${vic}`, `B34 collision: attacker got victim text ${JSON.stringify(attackerRows[0]!.text)}`);
    }),
    options<[number]>(20, { examples: [[1]] }),
  );
  assert.ok((counters["B34-collision"] ?? 0) > 0);
});

// --- B35: tool rows ----------------------------------------------------------
const toolTextArb = fc.record({
  a: wordArb, b: wordArb, many: fc.integer({ min: 0, max: 30 }), multiline: fc.boolean(),
}).map(({ a, b, many, multiline }) => {
  const tail = Array.from({ length: many }, (_, i) => `t${i}`).join(" ");
  const body = `$ run ${a} ${b} ${tail}`.trimEnd();
  return multiline ? `${body}\n  more ${b} output\nstack ${a}` : body;
});
const failedToolArb = fc.oneof(
  fc.tuple(fc.constantFrom("failed", "error", "cancelled", "interrupted", "FAILED", "Error"), toolTextArb)
    .map(([label, text]) => ({ label, text, failed: true, by: "label" as const })),
  fc.tuple(fc.constantFrom("run", "exec", "shell"), fc.constantFrom("failed: ", "Error: ", "[error] ", "failed - "), toolTextArb)
    .map(([label, head, text]) => ({ label, text: `${head}${text}`, failed: true, by: "text" as const })),
  fc.tuple(fc.constantFrom("failed", "error"), toolTextArb)
    .map(([label, text]) => ({ label, text, failed: true, by: "label" as const })),
);
const completedToolArb = fc.tuple(
  fc.constantFrom("completed", "edit", "read", "run"),
  toolTextArb,
).map(([label, text]) => ({ label, text, failed: false, by: "completed" as const }));

test("B35: a tool line is exactly one row for any text and width; failed differs from completed without colour", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(failedToolArb, completedToolArb),
      fc.integer({ min: 20, max: 120 }),
      fc.boolean(),
      async (tool, width, compact) => {
        hit(tool.failed ? `B35-failed-${tool.by}` : "B35-completed");
        const rows = buildTranscriptRows([{ role: "tool", label: tool.label, text: tool.text }], width, { compact, noColor: false });
        assert.equal(rows.length, 1, `B35: tool produced ${rows.length} rows at width ${width}`);
        const row = rows[0]!;
        assert.equal(row.role, "tool");
        assert.equal(row.isFailed, tool.failed, `B35 failed=${tool.failed} label=${tool.label} text=${JSON.stringify(tool.text.slice(0, 40))}`);
        assertNoControls(row.prefix + row.text, "B35");
        assert.equal(row.text.includes("\n"), false, "B35 tool text has newline");
        assertRowsFit(width, [row.prefix + row.text], "B35");
        if (tool.failed) {
          assert.match(row.prefix, /✕/, `B35 failed prefix lacks ✕: ${row.prefix}`);
        } else {
          assert.match(row.prefix, /⚙/, `B35 completed prefix lacks ⚙: ${row.prefix}`);
          assert.equal(row.prefix.includes("✕"), false, "B35 completed prefix has ✕");
        }
      },
    ),
    options<[(typeof failedToolArb extends fc.Arbitrary<infer T> ? T : never) | (typeof completedToolArb extends fc.Arbitrary<infer U> ? U : never), number, boolean]>(100, {
      examples: [
        [{ label: "failed", text: "$ run w1 w2", failed: true, by: "label" }, 80, false],
        [{ label: "run", text: "failed: $ run w1 w2", failed: true, by: "text" }, 80, false],
        [{ label: "completed", text: "$ run w1 w2", failed: false, by: "completed" }, 80, false],
      ],
    }),
  );
  assert.ok((counters["B35-failed-label"] ?? 0) > 0, "B35 failed-by-label never generated");
  assert.ok((counters["B35-failed-text"] ?? 0) > 0, "B35 failed-by-text never generated");
  assert.ok((counters["B35-completed"] ?? 0) > 0, "B35 completed never generated");
});

test("B35: failed and completed tool rows for the same text are distinguishable in plain prefix text", async () => {
  await fc.assert(
    fc.asyncProperty(toolTextArb, fc.integer({ min: 24, max: 120 }), fc.boolean(), async (text, width, compact) => {
      hit("B35-pair");
      const rows = buildTranscriptRows(
        [
          { role: "tool", label: "completed", text },
          { role: "tool", label: "failed", text },
        ],
        width,
        { compact, noColor: false },
      );
      const tools = rows.filter((r) => r.role === "tool" && r.text !== "");
      assert.equal(tools.length, 2, "B35 pair: expected two tool rows");
      assert.notEqual(tools[0]!.prefix, tools[1]!.prefix, "B35 pair prefixes identical");
      assert.notEqual(`${tools[0]!.prefix}${tools[0]!.text}`, `${tools[1]!.prefix}${tools[1]!.text}`, "B35 pair plain text identical");
      assert.equal(tools[0]!.isFailed, false);
      assert.equal(tools[1]!.isFailed, true);
      assert.match(tools[1]!.prefix, /✕/);
      assert.equal(tools[0]!.prefix.includes("✕"), false);
    }),
    options(60, { examples: [["$ run w1 w2", 80, false]] }),
  );
  assert.ok((counters["B35-pair"] ?? 0) > 0);
});

test("B35: consecutive tool rows have no blank row between them", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.oneof(failedToolArb, completedToolArb), { minLength: 2, maxLength: 5 }),
      fc.integer({ min: 40, max: 120 }),
      async (tools, width) => {
        hit("B35-consecutive");
        const lines: Line[] = [
          { role: "assistant", label: "note", text: "Checking now please" },
          ...tools.map((t) => ({ role: "tool" as const, label: t.label, text: t.text })),
          { role: "assistant", label: "note", text: "All done now" },
        ];
        const rows = buildTranscriptRows(lines, width, { compact: false, noColor: false });
        const toolIdx = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.role === "tool" && r.text !== "");
        assert.equal(toolIdx.length, tools.length, "B35 consecutive: tool row count");
        for (let k = 1; k < toolIdx.length; k++) {
          assert.equal(toolIdx[k]!.i, toolIdx[k - 1]!.i + 1, `B35 consecutive: blank between tool rows ${k - 1} and ${k}: ${JSON.stringify(rows.map((r) => r.text))}`);
        }
      },
    ),
    options<[((typeof failedToolArb extends fc.Arbitrary<infer T> ? T : never) | (typeof completedToolArb extends fc.Arbitrary<infer U> ? U : never))[], number]>(60, {
      examples: [[
        [
          { label: "completed", text: "$ run w1", failed: false, by: "completed" },
          { label: "failed", text: "$ run w2", failed: true, by: "label" },
        ],
        80,
      ]],
    }),
  );
  assert.ok((counters["B35-consecutive"] ?? 0) > 0);
});
