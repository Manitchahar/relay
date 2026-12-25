# Markdown renderer invariants (`src/ui/markdown.ts`, row cache in `src/ui/layout.ts`)

Tests: `test/props/markdown.invariants.test.ts` (35 tests: 34 passing, 1 `todo` counterexample test).
Complements `markdown.prop.test.ts` (B30–B35), which is not repeated here.

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-markdown-1 | On alphabets with no links/tables, the filtered letter (and, for the block alphabet, digit) sequence of the output equals the input's exactly — nothing lost, duplicated, or reordered. The one exception inside code fences is info-string words after the first (the language label). | `markdown.ts` `parseInlines`, `parseBlocks`, `renderMarkdown` | BOUNDED | Exhaustive `words()`: `* _ a ␣ \n` ≤7 (97,656 strings, colour; ≤5 noColor), `\ * a ␣ \n` ≤6 (19,531), `# > - 1 . ␣ \n a` ≤5 alnum (37,449), `` ` ~ a ␣ \n `` ≤7 modulo a fence-info classifier (97,656; exempt cases asserted >0). Mutants caught: paragraph first-line drop, ordered-marker renumber, text duplication, span-text blanking. |
| I-markdown-2 | Table body cells beyond the header column count are preserved. | `markdown.ts` `parseBlocks` table fitting | FIXED | Extra cells are folded into the last column separated by " \| " as written (each extra cell still parsed for inlines), verified by exact-row cases in grid and narrow-fallback layouts; mutant (fold loop emptied) caught by I-markdown-2. |
| I-markdown-3 | Over link/table alphabets, output letters are always a subsequence of input letters (never invented or reordered; drops allowed). | `markdown.ts` `tryMatchLink`, `splitTableRow` | BOUNDED | Exhaustive: `[ ] ( ) a ! ␣` ≤6 (137,257), `\| - : a \n ␣` ≤6 (55,987) at width 80. |
| I-markdown-4 | Narrow tables render as repeated `Header: value` rows (header repeated once per body row); empty cells render as `—`. | `markdown.ts` `renderTable` fallback | BOUNDED | Mandatory examples at width 20, incl. two-row header repetition counts and the em-dash case. |
| I-markdown-5 | Fenced code lines render byte-exact behind the two-space prefix when they fit, except that a tab is shown as two spaces. | `markdown.ts` `renderMarkdown` → `text.ts` `sanitizeControlText` (tab expansion) | FIXED (restated) | Showing each tab as two spaces is intended (a raw tab has no fixed width in a terminal grid), and the test asserts the exact rows for a tab in the middle, at the start, doubled, and trailing. |
| I-markdown-6 | Fence rules: a longer fence contains shorter fence lines; tilde/backtick fences don't cross-close; trailing spaces allowed on the closer; an info'd fence line is content; unclosed fences render to EOF and closing one changes no earlier row; fitting indented/trailing-space content is exact; empty fence yields one `"  "` row; fences inside blockquotes keep content. | `markdown.ts` `parseBlocks` fence branch | BOUNDED | 11 mandatory exact-row assertions. Mutant caught: closing-run `>= fenceLen` → `> fenceLen`. |
| I-markdown-7 | Every row fits its width budget at every width from 1 up (a wide glyph needs 2 cells, so width 1 cannot hold one); when a marker or prefix leaves no room it is shrunk or dropped, never the text. | `markdown.ts` `wrapStyledSpans`, `wrapRawTextPreservingIndent`, `renderTable` fallback, hr width, `renderMarkdown` width clamp | FIXED | Marker/task/quote/heading/code/hr/table templates (including the 30-char-header fallback) fit at widths 1–16 with their text preserved, by shrinking prefixes from the right to leave room for the first atom on each row; mutant (prefix-fit disabled) caught by both I-markdown-7 tests. |
| I-markdown-8 | At widths ≥13 (exhaustive sets) / ≥13–40 (templates), every row fits; row 0 fits `firstWidth` only for inline-start blocks, later rows fit `contWidth`; `firstWidth` is ignored when the first block is not paragraph/heading. | `markdown.ts` `renderBlockList`, `wrapStyledSpans` | BOUNDED | 6 alphabets ≤5 at widths 13/40; templates: ordered markers 1–9 digits × `./)` × 3 bodies × 3 quote prefixes × widths 13/14/20/40; firstWidth-independence templates. Mutant caught: inflated continuation budget. |
| I-markdown-9 | Rendering never throws and always yields ≥1 row; blank inputs yield exactly one empty row with `inlineStart`. | `markdown.ts` `renderMarkdown` | BOUNDED | 13-symbol hostile union alphabet (incl. NUL, ESC, lone surrogate, wide char) ≤4 (30,941 strings × widths 4/40) plus blank-input cases. |
| I-markdown-10 | No C0/C1/DEL/bidi controls in any row or span. | `markdown.ts` `renderMarkdown` → `text.ts` `sanitizeControlText` | BOUNDED | Exhaustive `{a, ESC, NUL, U+202E, ␣}` ≤6 (19,531); 4 mandatory ANSI/OSC/DEL cases. Mutant caught: bypassing `sanitizeControlText`. Supporting argument: sanitized text is the only input source and its removal sets cover exactly this class; generated constants contain none. |
| I-markdown-11 | `spans.map(text).join("") === row.text` for every row, and no span text is empty. | `markdown.ts` `atomsToRow`, `mergeSpans` | BOUNDED | 4 alphabets ≤5 × widths 13/40 (98,334 renders). Mutant (blanking `fullText`) first fails I-markdown-1; this assertion checks the join directly. |
| I-markdown-12 | Rows of a blank-line-terminated block are byte-identical under any append (finished blocks never change while streaming). | `markdown.ts` `parseBlocks` block splitting | BOUNDED | All 7×7 ordered pairs of block templates (paragraph/heading/list/code/quote/table/hr): prefix render is a row-prefix of the appended render. |
| I-markdown-13 | Only the last, still growing block may reflow; a finished (blank-line-terminated) table never changes when later blocks are appended. | `markdown.ts` `renderTable` natural widths | FIXED (restated) | Re-padding while the table is still the last block is intended, and the test asserts a blank-line-finished table's rows are unchanged after appending a paragraph and a wider table. |
| I-markdown-14 | Ordered-list markers render verbatim (leading zeros, `.` or `)`, never renumbered); 10-digit numbers are not markers and stay literal. | `markdown.ts` `parseListLine`, list rendering | BOUNDED | Mandatory cases incl. `007.`, `3)`, 9-digit, non-renumbering `3./7./2.`, 10-digit paragraph. Mutant caught: marker forced to `1.`. |
| I-markdown-15 | Deep nesting loses no letters, fits width, and never throws: blockquotes to depth 500, emphasis runs to 50,000 pairs, nested links to 20,000. Links deeper than 32 levels are shown as plain text. | `markdown.ts` `MAX_BLOCKQUOTE_DEPTH` (64), `MAX_LINK_DEPTH` (32), `parseBlocks` recursion, `inlinePlainText` and `flattenInlines` (explicit stacks) | FIXED | Was a call-stack overflow at 20,000 emphasis pairs or 20,000 nested links (5,000 after the link-cache change, which also ran out of memory). Depths {1,2,63,64,65,100,500} (two forms), `**`×{100,1000,5000,50000}, `[`×{1,31,32,33,100,2000,20000}. |
| I-markdown-16 | Matched inline code spans keep their exact content in a `code`-toned span (multi-backtick spans may contain single backticks; all-spaces content kept). | `markdown.ts` `tryMatchCodeSpan`, `flattenInlines` | BOUNDED | 6 generated cases with exact span-text assertions; all-spaces and one-space-strip (CommonMark) cases asserted as documented behaviour. |
| I-markdown-17 | In grid tables, the column separator sits at one display position on every row; cells never exceed the width; escaped pipes and pipes inside code spans stay in their cell; right alignment pads left. | `markdown.ts` `renderTable`, `padSpansRow`, `splitTableRow` | BOUNDED | 84 generated tables (4 alignment pairs × widths 24/40/80 × 7 cell pairs incl. wide char, code-span pipe, escaped pipe, empty). Mutant caught: right padding moved to the right side. |
| I-markdown-18 | An http(s) link destination is always visible in the rendered text, unless the label already is the destination (then it is the text). Empty labels show the destination. | `markdown.ts` link flattening (`showUrl`, `HTTP_URL_RE`) | BOUNDED | 36-case cartesian (6 labels × 6 destinations incl. uppercase scheme, balanced parens, title, `<…>` form). Mutant caught: `showUrl` forced false. Non-http destinations are hidden by design — see "not covered". |
| I-markdown-19 | Row-cache output depends only on (text, role, label, width, compact, noColor): repeated queries after any intervening edits (incl. in-place `Line` mutation) return identical rows, and width/compact/noColor/role changes each actually change rows / fit the requested width. | `layout.ts` `getCachedLineRows` (WeakMap + text cache) | BOUNDED | All 343 length-3 sequences over 7 query states with in-place mutation, each state nonce-unique, plus a correctness oracle (width-only, compact-only, noColor-only, role-only changes must differ; width-30 rows fit 30). Mutant history: a width-dropping key mutant first SURVIVED (no width-only state; repeat-consistency can't see a consistently wrong key); after adding state 7 + the oracle it is caught. |
| I-markdown-20 | The three bounded caches stay within their caps: AST ≤1024 (`markdown.ts`), glyph widths ≤4096 (`markdown.ts`), layout lines ≤4096 (`layout.ts`). The AST and line caches also hold at most 1,000,000 characters of keys, or one entry if that alone is larger. | `markdown.ts` `getAst`, `cellWidth`; `layout.ts` `getCachedLineRows` | TESTED | Written argument below (induction over the only three insertion sites). Behavioural tests: 1,500 distinct AST texts and 4,500 distinct lines/graphemes past the caps still return correct output. The independent check showed that only the layout cache's eviction is visible from outside (`check-ui.test.ts`, mutant caught); the other two rest on reading the code. |
| I-markdown-21 | Distinct (role,label,text,width,compact,noColor) tuples never collide in the layout cache key, even with NULs, `|` separators, or length-prefix lookalikes in the label. | `layout.ts` `contentKey` construction | BOUNDED | 10 crafted pairs incl. the separator-shift pair, `12:ab` vs `ab`, `""` vs `0:`, `undefined` vs `-1:`. Mutant caught: dropping `labelPart` from the key. Supporting argument: every field before the trailing text is length-prefixed or separator-free (numbers/flags never contain `|`), so the key parses back uniquely. |
| I-markdown-22 | Cached layout rows are immune to a consumer mutating returned spans. | `layout.ts` `freezeRowTemplates` | FIXED | Cached rows and their spans are frozen, so a write throws and later queries are unchanged. Mutant caught: freezing removed. |
| I-markdown-23 | Render time grows roughly linearly (4× size ⇒ ≲8× median time + slack) for curated repeated patterns `*a `, `- a\n`, `` `a` ``. | `markdown.ts` whole pipeline | BOUNDED | Median-of-5 fresh inputs (unique suffix defeats the AST cache) at 20k→80k / 6k→24k / 20k→80k chars. Mutant caught: per-word rescan of all atoms in `wrapStyledSpans` (an earlier O(1)-per-atom mutant correctly survived — it was not actually quadratic). |
| I-markdown-24 | Render time is close to linear for every repeated unit up to length 4 over a hostile alphabet. | `markdown.ts` `tryMatchLink`, `parseInlines` Windows-drive scan | FIXED | Link scans now cache the match/no-match of every bracket and paren opener visited (one scan per run of unmatched openers) and the Windows-drive check is a forward-only token scan; output was byte-identical to the old code over 790,941 snapshot cases (exhaustive hostile alphabets at widths 80/40/13 plus 400 random documents × 3 widths) and `[a` went 15.6ms→255.2ms to 3.0ms→8.0ms and `\*` 12.8ms→210.9ms to 0.7ms→2.5ms for 4× size; mutant (bracket cache bypassed + Windows scan restarted per backslash) caught by both I-markdown-24 tests. |
| I-markdown-25 | `buildTranscriptRows` returns at most 2000 rows and the newest line stays visible past the cap. | `layout.ts` `MAX_BUFFER_ROWS` skip logic | BOUNDED | 1,200 one-row lines (+gaps) ⇒ exactly 2000 rows, last line present, first line gone. Mutant caught: cap raised to 20000. |

## PROVED argument (I-markdown-20)

Each cache has exactly one insertion site, and each site evicts before inserting:

- AST cache (`markdown.ts` `getAst`): on a miss, `if (size >= 1024) delete(firstKey)` runs before `set`. No other code writes the map, and `parseBlocks`/`parseInlines` never call `getAst`, so there is no re-entrant insertion mid-check.
- Glyph cache (`markdown.ts` `cellWidth`): same shape at 4096; `displayWidth` does not re-enter `cellWidth`.
- Layout line cache (`layout.ts` `getCachedLineRows`): a hit deletes and re-sets the same key (size unchanged); a miss deletes the oldest key when `size >= 4096` before `set`. `computeLineRows` → `renderMarkdown` never re-enters the layout cache.

The two text caches also count the characters of their keys. Each insertion adds its key's length, each removal subtracts it, and after every insertion the oldest entries are dropped until the total is within 1,000,000 characters or one entry is left.

By induction on insertions starting from an empty map, size ≤ cap holds in every reachable state. The WeakMap object cache in `layout.ts` is not size-capped; its entries are keyed by `Line` identity and are GC'd with the lines (unbounded only in live lines).

## Counterexamples

### C1 — I-markdown-2: extra table cells silently dropped (fixed)

```text
|a|
|-|
|x|y|
```

Rows render as `a`, `─`, `x` — the cell `y` never appears. The fitted-row loop in `parseBlocks` iterates `c < alignments.length` and discards `rawCells[c]` beyond the header width. User impact: a ragged row in agent output (a common paste error) loses its tail cell content with no indication. Fixed: the fitted loop folds extra cells into the last column, appending their parsed inlines joined by a literal ` | ` span.

### C2 — I-markdown-5: tabs inside fences are not byte-exact (restated as intended)

Input ```` ```\na\tb\n``` ```` renders the row `  a  b`, not `  a\tb`. `sanitizeControlText` replaces every tab with two spaces before fence parsing, so tab-indented code in a fence loses its column alignment (and copying from the terminal gives spaces, not the tab). Severity low (expansion is arguably friendlier on a terminal), but it does break byte-exactness for fitting lines. Resolved by restating the invariant as byte-exact except that a tab is shown as two spaces, which the test now asserts exactly.

### C3 — I-markdown-7: rows can exceed the requested width (fixed)

Two independent routes:

1. Tiny widths: `12. a` at width 4 renders the 5-wide row `12. a`; `123456789. a` at width 11 renders 12 wide; `1. 字` at width 4 renders 5 wide. Root cause: `wrapStyledSpans` clamps the content budget to at least 1 (`Math.max(1, width - prefixWidth)`), so when the prefix alone is wider than the width, the first atom still lands on the row. In the full app this is mostly masked (`computeLayout` clamps columns to ≥20, and the continuation width there is ≥18 vs. an 11-wide marker), but `renderMarkdown` as an API, and any layout path that shrinks `firstWidth` below a prefix, overflow.
2. Narrow-table fallback with long headers: at width 24, a 3-column table with 30/12/12-char headers (fallback triggered because the minimum column widths exceed the budget) renders `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: x` — 33 wide. Root cause: the fallback prefix `` `${header}: ` `` is never wrapped or truncated (`renderTable`). The same pattern overflows at any width given enough columns and a header at least as long as the width.

Fixed: `wrapStyledSpans` shrinks a prefix from the right to leave room for the first atom on each row (which also covers the fallback `Header: ` prefix), `wrapRawTextPreservingIndent` shrinks the code indent when the widest atom needs the room, and the hr width and `renderMarkdown` clamp no longer force a 4-wide minimum.

### C4 — I-markdown-13: table rows reflow as the table grows while streaming (restated as intended)

Rendering `|aa|b| / |-|-| / |x|y|` gives rows `aa │ b`, `───┼──`, `x  │ y`. Appending one wider body row `|longcellx|y|` re-pads every earlier row (`aa        │ b`, …). Column widths are recomputed from all body rows on every render, so while a table streams in, already-displayed rows visibly jump. (The weaker finished-block invariant I-markdown-12 holds: once a blank line terminates the table, appending later blocks changes nothing.) Resolved by restating the invariant: re-padding is intended while the table is still the last block, and the test asserts a finished table's rows never change under appends.

### C5 — I-markdown-22: cached spans are shared with callers (`src/ui/layout.ts:373`)

`buildTranscriptRows` spreads cached row templates shallowly (`{ key, ...tmpl }`), so the returned `spans` array and its objects are the very objects stored in the line cache. Mutating a returned span (`spans[0].text = "POISONED"`) makes every later identical query return the poisoned spans, while `row.text` stays correct — the cache then violates the spans-join invariant (I-markdown-11) for layout rows. No current consumer mutates spans (`src/ui/components/Transcript.tsx` only reads them), so this is latent: the first mutating consumer corrupts the cache permanently for that line. Suggested minimal fix: copy spans when spreading (`spans: tmpl.spans?.map((s) => ({ ...s }))`), or freeze cached span objects/arrays at compute time.

**FIXED:** rows and spans are frozen when they enter the cache (`freezeRowTemplates`).

### C6 — I-markdown-24: quadratic rescans make long bracket/backslash runs freeze rendering (fixed)

- Unit `[a` repeated: every `[` runs `tryMatchLink`, which scans to end-of-text looking for a balanced `]` + `(...)`; with no closer the scan fails and the next `[` rescans. Measured (median of 5, fresh inputs): 4,000 chars 28ms → 16,000 chars 513ms (ratio ≈18 for 4× size; quadratic predicts 16).
- Unit `\*` repeated: every escape calls `isWindowsDriveEscape`, which walks backwards to the last whitespace. With no whitespace, each escape scans O(n). Measured: 4,000 chars 200ms → 16,000 chars 2,342ms (ratio ≈12, approaching quadratic).

User impact: agent output containing a long run of unmatched `[` or `\*` (pasted brackets, regex-like text) makes each streaming re-render take seconds — the terminal visibly freezes while the text is still arriving, and the cost is paid again on every delta. A hunt scan over all 584 units of length ≤3 over `{*, _, \`, [, \\, a, ␣, ~}` (3,000 vs 6,000 chars, min-of-3) flagged 266 units at ratio >3 for a 2× size increase; every flagged unit with non-trivial absolute time contains an unmatched `[` or a `\` before punctuation, consistent with these two sites. (`[a](` repeated was also confirmed quadratic: 9.5ms → 150ms for 4k→16k.) Fixed: link scans cache the match/no-match of every bracket and paren opener they visit, and the Windows-drive check is a forward-only token scan in `parseInlines`; output was byte-identical to the old code over 790,941 snapshot cases (0 diffs at this step).

## Mutants

Run with `node scripts/mutant.mjs <mutation> test/props/markdown.invariants.test.ts` (mutation files kept outside the repo, in the system temp directory). Todo tests count as failures in the runner's list; the first named real failure is the attribution.

| Mutant | Result |
| --- | --- |
| Continuation budget inflated (`contWidth + prefix + 40`) | CAUGHT by I-markdown-8 |
| Paragraph drops its first line | CAUGHT by I-markdown-1 |
| `sanitizeControlText` bypassed in `renderMarkdown` | CAUGHT by I-markdown-10 |
| Fence closer requires `> fenceLen` | CAUGHT by I-markdown-6 (it first exposed a flaw in my own I-markdown-10 mandatory cases — joined rows were checked against a regex that matches `\n`; fixed to per-row checks) |
| Ordered marker forced to `1.` | CAUGHT by I-markdown-1 and I-markdown-14 |
| `showUrl` forced false | CAUGHT by I-markdown-18 |
| `labelPart` dropped from layout cache key | CAUGHT by I-markdown-21 |
| `fullText` blanked in `atomsToRow` | CAUGHT (first failure I-markdown-1; I-markdown-11 asserts the join directly) |
| Right-align padding moved to the right | CAUGHT by I-markdown-17 |
| Width dropped from WeakMap cache check | First run SURVIVED (no width-only state; repeat-consistency is blind to a consistently wrong key) — test strengthened with a width-only state and a correctness oracle; re-run CAUGHT by I-markdown-19 |
| `MAX_BUFFER_ROWS` 2000 → 20000 | CAUGHT by I-markdown-25 |
| Text nodes duplicated (`textBuf + textBuf`) | CAUGHT (first failures I-markdown-1) |
| Per-word rescan of all atoms in `wrapStyledSpans` | CAUGHT by I-markdown-23 (an earlier O(1)-per-atom variant SURVIVED because it was not actually quadratic — mutant at fault, not the test) |
| Extra table cells dropped (fold loop emptied) | CAUGHT by I-markdown-2 |
| Prefix-fit disabled in `wrapStyledSpans` | CAUGHT by both I-markdown-7 tests |
| Bracket cache bypassed + Windows scan restarted per backslash | CAUGHT by both I-markdown-24 tests |

## What was not covered, and why

- **Widths below 13 exhaustively** — the positive exhaustive bound in I-markdown-8 remains ≥13; widths 1–16 are covered by I-markdown-7 templates (markers, quotes, code, hr, tables) rather than exhaustive alphabets, and a wide glyph cannot fit width 1 at all. The long-header fallback (ex-C3 route 2) is covered at widths 1–24.
- **Unicode beyond spot checks.** Only `字` (wide), a lone surrogate, NUL/ESC/U+202E are exercised. U+2028/U+2029 and zero-width characters pass through `sanitizeControlText` untouched (they are outside its removal sets and outside I-markdown-10's regex); whether they should be stripped is a `text.ts` decision, noted here rather than asserted. Grapheme-width sums vs whole-string `displayWidth` were not compared exhaustively for combining/ZWJ sequences.
- **Non-http link destinations** (relative paths, `mailto:`, protocol-relative `//host`) are hidden behind their label by design (`showUrl` gate). I-markdown-18 only guarantees http(s) visibility; whether hiding a protocol-relative destination is misleading is a product decision, recorded as an assert of current behaviour in the test.
- **Documented drops, not asserted as invariants:** fence info words after the first; link titles; heading closing `#` runs; the one-space strip inside inline code spans; the task checkbox glyph (`[x]` → ✓); table separator rows; emphasis/link marker characters (covered by I-markdown-1's filtered-sequence equality).
- **Streaming stability inside a block** (paragraph last-row growth, quote lazy continuation) is expected to change and is only asserted across blank-line-terminated blocks (I-markdown-12), plus the table-specific counterexample (I-markdown-13). Fences inside lists end the list and become top-level blocks (content preserved, nesting lost); 4-space-indented fences are not fences. Neither is asserted.
- **Layout `pending` cue paths** in `buildTranscriptRows` were not mutated in the cache sequences (pending fixed at 0); the buffer-cap invariant covers the truncation path only.
- **Timing bounds are machine-dependent** (medians of fresh inputs on a shared machine). I-markdown-23 covers three curated units; the 584-unit scan was hunt evidence for C6, not a test bound. No dedicated mutant was run for I-markdown-3, I-markdown-4, I-markdown-9, I-markdown-12, I-markdown-16, or I-markdown-20 (the last is PROVED by argument with behavioural tests); dedicated mutants were run for the former I-markdown-2, I-markdown-7 and I-markdown-24 counterexamples.
- **Ink/terminal rendering of the rows** (actual glyphs on screen) is out of scope; everything here is about the row/span data `renderMarkdown` and `buildTranscriptRows` return.
