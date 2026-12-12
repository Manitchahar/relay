# Layout invariants ledger (text / layout / theme / Header / Footer / Transcript)

Evidence statuses follow `test/props/README.md`. Tests are in
`test/props/layout.invariants.test.ts`. Counts: 25 `I-layout` invariants —
8 FIXED, 6 PROVED, 9 BOUNDED, 2 TESTED — plus B60 (BOUNDED), B61 (FIXED),
and I-markdown-22 (FIXED). All 29 tests pass (`0` `{ todo }`).

Mutants run with `node scripts/mutant.mjs <mutation> test/props/layout.invariants.test.ts`
(mutation files kept outside the repo). All ten were caught by the intended test:

| Mutant | Caught by |
| --- | --- |
| `displayWidth` returns `stringWidth(text) + 1` | I-layout-1 (also B60, I-layout-4, I-layout-9, I-layout-11) |
| `truncateEnd` budget ignores the ellipsis width | I-layout-4 |
| `sanitizeControlText` C0 pass injects `\x1b[31m` after the ESC pass | I-layout-7 (also I-layout-5) |
| `computeLayout` bodyRows forgets `footerRows` | I-layout-10 |
| `Transcript` scroll clamp removed | I-layout-14 |
| `Header` renders `[...pills, ...pills]` | B60 |
| `wrapWithLead` slices paragraph by UTF-16 `line0.length` instead of grapheme count (`m-layout-8`) | I-layout-8 |
| `getCapabilities` always enables `canCycle`/`canHelp`/`canConfirm` (`m-footer-caps`) | I-layout-23a, I-layout-23b, I-layout-24 |
| `fitHintSegments` falls back to `truncateEnd` (`m-footer-cut`) | I-layout-25 |
| `truncateTitle` delegates to grapheme `truncateEnd` (`m-b61`) | B61 |

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-layout-8 | User/system transcript rows join back to the line text (modulo wrap whitespace). | `layout.ts` `wrapWithLead` | FIXED | Tracks consumed grapheme count in `wrapWithLead` while preserving original characters; verified by `I-layout-8` and caught `m-layout-8`. |
| B61 | Long titles are cut at a word boundary with an ellipsis, never mid-word (grapheme fallback if first word overflows). | `text.ts` `truncateTitle`; `Header.tsx`, `PickerDialog.tsx`, `Transcript.tsx` | FIXED | Added `truncateTitle` for titles and picker labels while keeping `truncateEnd` for tool output and paths; verified by `B61` and caught `m-b61`. |
| I-layout-23 | Footer hints never advertise a shortcut that does nothing in that state. | `src/ui/hints.ts`, `Footer.tsx`, `index.tsx` | FIXED | Shared capability rules omit `Tab` when busy/locked and omit `Enter` when `dialogHasMatches` is false; verified by `I-layout-23a/23b` and caught `m-footer-caps`. |
| I-layout-24 | Footer never advertises `? help` while the composer has a draft. | `src/ui/hints.ts`, `Footer.tsx`, `keymap.ts` | FIXED | `getCapabilities` sets `canHelp = !ctx.hasDraft` across Footer and Welcome and `I-layout-24` aligns keymap `?` behavior with empty-draft gating; caught `m-footer-caps`. |
| I-layout-20 | Every pending-cue row fits the width without cutting the pending count. | `layout.ts` `formatPendingCue` | FIXED | Cascades prefix shortening so `(${pending} pending)` stays intact while fitting `width`; every width from 20 (the narrowest Relay draws) to 100 checked; mutant caught. |
| I-layout-25 | Footer never displays a severed shortcut token. | `src/ui/hints.ts` `fitHintSegments`, `Footer.tsx` | FIXED | Drops whole `·`-separated segments instead of calling `truncateEnd` on footer hints; verified across widths `20..120` in `I-layout-25` and caught `m-footer-cut`. |
| I-layout-13 | `bodyRows` never decreases when the terminal grows by one row. | `layout.ts` `computeLayout` | FIXED | Steps `maxComposerRows` and `maxNoticeRows` by at most `+1` per terminal row so `bodyRows` is non-decreasing for all `rows >= 6`; verified in `I-layout-13`. |
| I-layout-2 | `sanitizeControlText` replaces unpaired surrogates with `U+FFFD` (width 1) while agreeing with `stringWidth`. | `text.ts` `sanitizeControlText` | FIXED | Replaces lone surrogates with `\uFFFD` before Bidi/control stripping while preserving valid surrogate pairs; verified by `I-layout-2` and `B60`. |
| I-layout-6 | `sanitizeControlText` removes every Unicode `Bidi_Control` character (keeping ZWJ/ZWNJ). | `text.ts` `BIDI_CONTROL_RE` | FIXED | Added `U+061C`, `U+200E`, and `U+200F` to `BIDI_CONTROL_RE` while keeping `U+200C`/`U+200D`; verified across all 12 `Bidi_Control` scalars in `I-layout-6`. |
| I-layout-3 | Relay `displayWidth` agrees with Ink's `string-width` on regional-indicator sequences. | `text.ts` `displayWidth` (`string-width`) | PROVED | Restated as Ink `string-width` agreement (non-RGI RI clustering is upstream in Ink/`string-width`), delegated directly by `displayWidth` and checked in `I-layout-3`. |
| B60 | Emoji-heavy titles never duplicate pills, wrap the header, or change its exact width. | `Header.tsx` | BOUNDED | Every width 20–160 × 7 title classes (emoji, ZWJ family, flags incl. invalid, keycaps+VS16, CJK, combining, lone surrogates) matches exact row width and pill uniqueness. Mutant (duplicated pills) caught. |
| I-markdown-22 | Cached layout rows and spans in `layout.ts` are deep-frozen and immune to caller mutation. | `src/ui/layout.ts` `freezeRowTemplates` | FIXED | Deep-freezes cached `CachedRowTemplate` objects and `spans` arrays/entries in `layout.ts`; verified by `I-markdown-22` in `layout.invariants.test.ts`. |
| I-layout-1 | Relay width equals string-width (Ink's width) for every single code point that sanitized text can contain. (Ink itself expands tabs, which sanitizing removes, and draws over a combining mark that starts a text; whole texts are I-layout-26.) | `text.ts` `displayWidth` | PROVED | All 1,114,112 code points: `"\n"`-separated batches plus excluded ranges individually (argument below). Mutant caught. |
| I-layout-10 | Header+notice+meta+body+composer+footer rows sum to the terminal height, for heights of 6 and more (smaller windows: I-layout-27). | `layout.ts` `computeLayout` | PROVED | Every size 1..200 × 1..60 × composer/notice regimes (argument below). Mutant caught. |
| I-layout-26 | Formatting that starts inside one visible character (bold "1" plus a keycap mark, half an emoji or flag) never changes widths: rows fit, table columns line up and the character is not split. | `markdown.ts` `keepCharactersWhole` | FIXED | Found by the independent check; three tests in `check-ui.test.ts`. Mutant caught. |
| I-layout-27 | In a window shorter than 6 rows the frame is exactly as tall as the window and the composer stays visible. | `index.tsx` `Terminal` | FIXED | Every height 1..6, rendered (`check-ui.test.ts`). Mutant caught. |
| I-layout-28 | A filtered picker fits its space in the smallest window: the filter takes the title's row when there are only two. | `PickerDialog.tsx` | FIXED | 20×6 with notice and long draft, rendered (`check-ui.test.ts`). Mutant caught. |
| I-layout-12 | `isCompact`/`isTiny` are pure size thresholds, independent of composer/notice counts. | `layout.ts` `computeLayout` | PROVED | Every size 1..200 × 1..60; counts swept over both caps. |
| I-layout-5 | Sanitizing any single code point leaves no C0/C1/DEL control, ESC, or Relay-listed bidi char. | `text.ts` `sanitizeControlText` | PROVED | Complete enumeration 0..0x10FFFF, both multiline modes (claim scoped to single-code-point inputs; sequences are I-layout-7). |
| I-layout-21 | `NO_COLOR` unset/empty means colour; any other value means none; undefined colours have no `color` prop. | `theme.ts` `getTheme`, `colorProps` | PROVED | Branch classes are complete (`Boolean(env && env !== "")`): unset, `""`, and sampled non-empty `"0"`, `"false"`, `" "`, `"1"`. |
| I-layout-4 | `truncateEnd` never exceeds `maxCols`, never splits a grapheme, and its kept core is monotone in `maxCols`. | `text.ts` `truncateEnd` | BOUNDED | Every sequence ≤ length 3 over 12 graphemes (incl. ZWJ family, flags, keycap, combining, lone surrogate, Hangul jamo), widths 0..12 (~23k outputs). Mutant caught. |
| I-layout-7 | `sanitizeControlText` is idempotent and leaves no forbidden char. | `text.ts` `sanitizeControlText` | BOUNDED | Every sequence ≤ length 4 over a 16-char hostile alphabet (69,905 inputs × 2 modes) + 9 targeted join constructions. Mutant caught. |
| I-layout-9 | `wrapTextLines` lines fit (one-wide-grapheme exception) and join back to the text up to NFC. | `text.ts` `wrapTextLines` (wrap-ansi) | BOUNDED | Every sequence ≤ length 4 over 7 tokens incl. standalone combining mark, widths 1..8. |
| I-layout-14 | The Transcript visible window is a contiguous slice of clamped length. | `Transcript.tsx` window arithmetic | BOUNDED | Rendered: rows 1..7 × bodyRows 1..4 × offsets −2..n+2. Mutant caught. |
| I-layout-15 | Picker highlight and composer cursor row are always visible; windows contiguous. | `PickerDialog.tsx`, `Composer.tsx` window arithmetic | BOUNDED | Rendered grids: picker n≤7 × bodyRows 3..6 × every highlight; composer 3 widths × composerRows 1..3 × cursors every 5 graphemes. |
| I-layout-17 | `moveCursorVertical` / `findLineBoundary` / `deleteWordBackward` match their specification. | `text.ts` cursor helpers | BOUNDED | Every grapheme sequence ≤ length 5 over `{a, \n, 中, é}` at every cursor, against an independently written line model. |
| I-layout-18 | `buildTranscriptRows` results depend only on current inputs (cache transparency). | `layout.ts` `getCachedLineRows` | BOUNDED | Mutated Line objects (text/role/label), interleaved builds, and 4,200-line cache churn all equal fresh-object builds. |
| I-layout-19 | Transcript rows have unique keys, the gap-blank rule, exactly one pending cue, and the 2000-row suffix cap. | `layout.ts` `buildTranscriptRows` | BOUNDED | Every line-kind sequence ≤ length 3 × widths {20,46,60,80} × compact modes × pending {0,1,3}; cap checked with 3,000 lines (→ last 2000, starts `line-1000-0`). |
| I-layout-22 | Colour is never the only carrier of meaning. | `theme.ts`, all components | BOUNDED | Stripped text identical colour vs NO_COLOR across Header/Footer/Transcript/PickerDialog (decision+help)/Composer scenarios; markers `[Codex]`, `(limit)`, `✕ failed`, `▸`, `[✓ y]`, `↑ 3L` asserted in NO_COLOR output. |
| I-layout-11 | The rendered Terminal frame is exactly `rows` lines tall and never over-wide. | `index.tsx` layout sum + Ink | TESTED | Grid: widths {20,59,60,100,200} × heights {6,9,16,60} × all 5 dialog kinds, row sweep {1,5,7,8,10,15,28,29}, welcome (0/9 harnesses), notice+draft. 128 renders (probes also ran 1,584 + 168 combos, all exact). |
| I-layout-16 | Scroll stays anchored while lines stream in, clamps on resize, Esc returns to bottom. | `index.tsx` scroll effect; `Transcript.tsx` clamp; `Composer.tsx` badge | TESTED | Interactive render: PgUp badge 18 → stream 5 lines → badge grows by exactly the added rows (10) with first visible row unchanged; resize 80×24→46×12 clamps badge to the new max with contiguous turns; Esc shows the last line with no badge. |

## Written arguments for PROVED rows

**I-layout-1 (width, all code points).** `displayWidth` is a one-line
delegation (`text.ts` `displayWidth` → `stringWidth(text)`), and Ink 8
depends on the same `string-width` (its `package.json` asks for `^8.3.0`;
Relay pins `8.3.0` directly). The test enumerates every code point
0..0x10FFFF. Most are batched into chunks joined by `"\n"`: grapheme
rules GB4/GB5 force breaks around the separator, so each code point is
its own segment inside the chunk and the chunk width is the sum of the
per-code-point widths — the same isolation as calling `displayWidth` on
the single code point, which segments it alone. Code points that could
interact with the separator or with ANSI stripping (C0, DEL/C1,
surrogates D800–DFFF) are excluded from batches and checked one by one.
Checked count is asserted to be exactly 0x110000. This proves equality
with Ink/string-width; equality with every real terminal's table does
not follow (see `I-layout-3` for Ink `string-width` agreement and “not covered”).

**I-layout-10 (height sum).** Sizes are finite and fully enumerated
(200×60). Composer and notice inputs enter only through
`composerRows = min(maxComposerRows, max(1, composerLines))` and
`noticeRows = min(noticeLines, maxNoticeRows, availForNotice)`, so every
input collapses to one of finitely many regimes. The test sweeps
composer lines {0,1,2,3,4,5,6,7,100} and notice lines {0,1,2,3,100},
which hit below/at/above every cap that occurs (`maxComposerRows` ∈
{2,3,4,5,6} by row band, `maxNoticeRows` ∈ {1,2,3}). Given
`noticeRows ≤ availForNotice` by construction, the `bodyRows` argument
is ≥ 2 in every regime reached (the enumeration at composer=100,
notice=100 is the worst case for availability), so the `max(2, …)`
never binds and the six budgets telescope to `totalRows`. The test
asserts the sum, the clamps (cols ≥ 20, rows ≥ 6), `bodyRows ≥ 2`, and
composer bounds for all 480,000 combinations.

**I-layout-12 (pure thresholds).** Same size space, fully enumerated.
`isCompact`/`isTiny` are computed from the clamped size only
(`layout.ts` `computeLayout`, the two threshold lines); composer/notice
sweeps (0, 1, 100) confirm no dependence. Typing (which changes
composer line count) therefore cannot flip the classification at a fixed
size — there is no hysteresis or flicker mechanism in the function.

**I-layout-5 (per-code-point sanitize).** Complete enumeration: every
code point 0..0x10FFFF through `sanitizeControlText` in both modes,
asserting no output character is C0/C1/DEL, ESC, or one of
U+202A–U+202E/U+2066–U+2069, and that `"\n"` appears only in multiline
mode for CR/LF inputs. The claim is scoped to single-code-point inputs;
multi-character sequences are I-layout-7 (bounded).

**I-layout-21 (theme).** `getTheme` branches on exactly
`Boolean(process.env.NO_COLOR && process.env.NO_COLOR !== "")`, whose
input classes are {unset, empty, non-empty} — all exercised. In the
non-empty class every colour field is `undefined`; in the other two
every field is a non-empty string (`amber` spot-checked). `colorProps`
is a total two-case function, checked for both. Env is restored in a
`finally`.

  `ESC ESC P … ST ]evil BEL`) — see the Resolved Counterexamples below (restored original text before slicing via grapheme count in `wrapWithLead`).

## Resolved Counterexamples (FIXED / Restated)

All ten previously open `COUNTEREXAMPLE` items have been fixed (or restated in the case of `I-layout-3`), and `I-markdown-22` has been resolved for the layout cache:

1. **`I-layout-8` (`wrapWithLead` NFD duplication) — FIXED**: `src/ui/layout.ts` tracks consumed graphemes against `toGraphemes(para)` in `wrapWithLead`, preventing post-wrap duplication while preserving original characters.
2. **`B61` (Title word-boundary truncation) — FIXED**: `src/ui/text.ts` adds `truncateTitle` (word-boundary cut with `…`, grapheme fallback inside overflowing first words), used in `Header.tsx`, `PickerDialog.tsx`, and `Transcript.tsx` `Welcome` while keeping `truncateEnd` for paths and tool output.
3. **`I-layout-23a/23b` (Dead footer hints) — FIXED**: `src/ui/hints.ts` omits `Tab` hints when busy/locked and omits `Enter` confirm/ok when `dialogHasMatches === false`.
4. **`I-layout-24` (`? help` while composing) — FIXED**: `src/ui/hints.ts` omits `? help` when `hasDraft` is true; `I-layout-24` checks that `?` inserts `"?"` rather than opening help.
5. **`I-layout-25` (Severed footer tokens) — FIXED**: `src/ui/hints.ts` `fitHintSegments` drops whole `·`-separated segments instead of calling `truncateEnd`.
6. **`I-layout-20` (Pending cue overflow / count clipping) — FIXED**: `src/ui/layout.ts` `formatPendingCue` shortens the prefix/label cascade while keeping `(${pending} pending)` intact within `width`.
7. **`I-layout-13` (`bodyRows` non-decreasing with height) — FIXED**: `src/ui/layout.ts` steps `maxComposerRows` (`3→4` at 16, `4→5` at 17, `5→6` at 29) and `maxNoticeRows` (`2→3` at 18) by at most `+1` per row so `bodyRows` never decreases on taller terminals.
8. **`I-layout-2` (Lone surrogates) — FIXED**: `src/ui/text.ts` `sanitizeControlText` replaces unpaired UTF-16 surrogates with `U+FFFD` while keeping `displayWidth === stringWidth`.
9. **`I-layout-6` (`Bidi_Control` filtering) — FIXED**: `src/ui/text.ts` strips `U+061C`, `U+200E`, and `U+200F` in `BIDI_CONTROL_RE` while retaining `ZWJ`/`ZWNJ`.
10. **`I-layout-3` (Regional-indicator pairs) — RESTATED (`PROVED`)**: Non-RGI regional-indicator clustering is upstream in Ink/`string-width`; Relay's `displayWidth` intentionally matches Ink.
11. **`I-markdown-22` (Layout cache immutability) — FIXED**: `src/ui/layout.ts` deep-freezes cached `CachedRowTemplate`s and their `spans` via `freezeRowTemplates`.

## Notes on method

- B60’s historical corruption (pills drawn twice at 80/120 cols) does
  **not** reproduce on current code at any width 20–160 for any tested
  title class: one header line, selected pill exactly once, others at
  most once, row width exact across every tested class (including lone
  surrogates after `I-layout-2`). Omitted pills at narrow widths (shown as
  `…`) are by design (selected harness stays visible, see existing B27).
- I-layout-7 carries a stage argument the bounded test does not rely on:
  after the ESC and CSI passes no `ESC`/`U+009B` remains (both regexes
  match even a lone introducer), and later passes only delete bidi/C0
  characters or rewrite CR/tab, none of which can manufacture an
  introducer — so no later deletion can join bytes into a new escape
  sequence. The targeted join constructions in the test (e.g.
  `ESC ESC P … ST ]evil BEL`) confirm the mechanism; one observed
  behaviour is that a shielded OSC’s payload can reappear as plain inert
  text (`"evil"`), which is harmless text, not an escape leak, so it is
  not claimed as a bug.
- `explore` from `model.ts` is used via `words(...)` for the bounded
  enumerations (shortest-first sequences); no hand-written state model
  was needed because every bounded claim runs the real functions.

## Not covered, and why

- **Real-terminal wcwidth tables.** Terminals disagree among themselves
  (e.g. 3,769 unassigned Default_Ignorable code points measure 0 in
  string-width; ambiguous-width and newer emoji code points vary). Only
  equality with Ink/string-width is proved (`I-layout-1`, `I-layout-3`) and lone
  surrogates are normalized to `U+FFFD` on sanitize (`I-layout-2`). A per-terminal claim
  would need a chosen reference terminal’s table as the oracle.
- **U+2028/U+2029** survive single-line sanitizing (measured width 1).
  Rendering probes showed the header stays one line under Ink, and
  terminal behaviour varies, so no counterexample is claimed.
- **Sanitize sequences longer than 4** over the hostile alphabet, beyond
  the targeted joins (see the stage argument above). Claimed BOUNDED,
  not PROVED.
- **Rendered heights at every size.** The budget identity is proved for
  all sizes (I-layout-10); Ink-rendered equality is tested on the grid
  in I-layout-11, not all 12,000 sizes (rendering is ~28 ms/frame).
- **Scroll state space.** I-layout-16 exercises the real effect through
  interactive renders, but does not enumerate every sequence of
  stream/resize/scroll operations through React state.
- **Assistant (markdown) rows joining back.** Probes showed the markdown
  path preserves decomposed text and formats correctly, but a dedicated
  join invariant belongs to the markdown area; B26’s existing row-fit
  coverage stands.
- **Colour beyond the scenario grid** (I-layout-22): other component
  states (welcome screen rows, notice lines, spinners) were not all
  rendered in both themes.
