# turns — implicit invariants ledger

Area: `src/turns.ts` (pure mapping between T3 contracts and Relay display/command shapes) and the
shapes in `src/api.ts`. Evidence is in `test/props/turns.invariants.test.ts`. B36–B42 in
`turns.prop.test.ts` are not repeated; rows below are new. Mutants were run with
`node scripts/mutant.mjs <mutation> test/props/turns.invariants.test.ts` (mutation files kept outside
the repo); every passing test below has a named mutant that it caught, none survived.

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| B54 | A file-change approval card always shows every affected file's full path and a preview of the change. | `turns.ts` `editSection`, `requests` | FIXED | Exact node/native links, then run+prompt pools with an ambiguity notice; mutants for wrong-card and dropped `changes[]` paths caught. |
| B55 | An approval title says which harness wants what, for every request kind and harness. | `turns.ts` `requests`, `labelFor` | FIXED | Title harness comes from the request's own run (fallbacks: instance id, then "The agent"); `user_input` reads "asks a question"; mutant caught. |
| I-turns-8 | `activeRunId` is present exactly when the projection has an active run, and names that run. | `turns.ts` `describe`; `controller.ts` busy/running/stop/lock | FIXED | Projection-derived like T3's `deriveThreadStructureRuntime` (client-runtime `threadExecution.ts`); 6 shell/projection cases pass. |
| I-turns-9 | The thread is limited only for the exact selection whose run failed (instance and model). | `turns.ts` `describe`; `controller.ts` `same(sel, d.selection)` gate | FIXED | `Data.limited` compares the merged selection to the failed run's selection; the failed instance stays harness-marked. |
| I-turns-17 | Every command `command()` sends carries only option values T3's decoder accepts. | `turns.ts` `selectionOf` | FIXED | Invalid option elements are dropped (valid selections untouched) and the result decodes with T3's schema. |
| I-turns-22 | A pending `secret_request`/`link_request`/`feedback_request`/`handoff_request` item is visible to the user. | `turns.ts` `line`, `requests` (`actionableParts`) | FIXED | Each gets a transcript line and a view-only card (`canDecide:false`); mutant disabling `actionableParts` caught. |
| I-turns-7 | Card title, card detail/canDecide and transcript approval line describe the same intent. | `turns.ts` `line` approval case, `requests` | FIXED | Runtime kind is the single intent source (T3's `derivePendingThreadRequests`); kind/item mismatches are view-only; mutant caught. |
| I-turns-20 | `needsHandoff` uses the same baseline run as T3's `resolvePendingHandoff` while a handoff run is starting. | `turns.ts` `currentSelection`, `needsHandoff` | FIXED | Baseline predicate mirrors `resolvePendingHandoff` (starting + `contextHandoffId`); mutant caught. |
| B56 | A file preview shows at most 12 lines and states exactly how many lines are hidden. | `turns.ts` `editSection`, `PREVIEW_LINES` | FIXED | Blank lines count toward the 12 and the hidden total; shown lines cut at 2000 chars with an ellipsis; mutant caught. |
| I-turns-4 | A line shown from the messages fallback never disappears when visible items arrive. | `turns.ts` `lines` | FIXED | Only for the running turn: its messages that have no item yet are appended after the visible lines. Undone and never-started messages: I-turns-26. |
| I-turns-26 | Messages of undone (`rolled_back`) turns, and of queued or cancelled ones that never started, are never shown; every other message is shown at most once. | `turns.ts` `lines`, after T3's shared `orchestrationV2Timeline.ts` | FIXED | Every run status × started × item arrived × other lines present (80 cases). Found in review of the first I-turns-4 fix, which brought undone messages back. Mutant caught. |
| I-turns-5 | A streaming assistant line only grows while its item text grows. | `turns.ts` `line` `message` | FIXED | While streaming, the longer of item/message text is shown. |
| I-turns-23 | A reset time in the past is never presented as upcoming (error line or auto-resume). | `turns.ts` error case, recovery in `describe` | FIXED | Both the error line and the auto-resume announcement require `resetAt > now`. |
| I-turns-25 | The open thread is listed even when the shell snapshot is absent. | `turns.ts` `describe` threads | FIXED | A projection thread missing from the shell list is synthesized first from the projection. |
| I-turns-12 | Harness labels are unique whenever instance ids are. | `turns.ts` `harnesses` | FIXED | Suffixing repeats against the set of already-assigned labels. |
| I-turns-11 | Unknown future provider auth/availability/status values fail closed (no models offered). | `turns.ts` `usable` | FIXED | Availability and auth are allowlisted (`available`/absent, `authenticated`/`unknown`). |
| I-turns-14 | Rendered usage percent stays an integer in [0,100] even for out-of-contract window values. | `turns.ts` `usageText` | FIXED | Finite values clamp to [0,100]; non-finite values omit the window as unknown. |
| I-turns-18 | A `respond` mutation can only send `accept`/`decline` — never `acceptForSession`/`acceptAlways`/`cancel`, whatever extra input fields carry. | `api.ts` `Mutation` (51–57); `turns.ts` respond case (125–131) | PROVED | Exhaustive `allow`×extra-field injection test; mutant m08 (`accept`→`acceptForSession`) caught. Argument below. |
| I-turns-6 | `canDecide` is exactly live-capability AND decidable kind AND no kind/item mismatch, for every kind, capability and item shape. | `turns.ts` `requests`, `DECIDABLE` | PROVED | 81 combinations against the real `describe`; mutant dropping the mismatch term caught by I-turns-6 and I-turns-7. Argument below. |
| I-turns-10 | A locked harness is never offered models and a ready one that lists any always is, over every provider flag combination; ordinary duplicate display names are disambiguated. | `turns.ts` `usable` (251), `harnesses` (256–272); `controller.ts` `ready()` models>0 gate (94) | BOUNDED | All 144 enabled×installed×availability×status×auth combinations; mutants m04 (offer `error`) and m12 (drop suffix) caught. Argument below. |
| I-turns-15 | `canSteer` is T3's own answer: the live session decides, before one attaches the message may wait for its turn, and a blocking compaction or a stop request forbids it. | `turns.ts` `steerable` (T3 `threadCanSteer`) | FIXED | 48 session-status × capability combinations, sessions in both orders, compaction and stop requests; mutants `I-turns-15-steers-after-stop`, `I-turns-15-steers-into-compaction` caught. Until I-parity-7 and 8 Relay was stricter than T3. |
| I-turns-24 | Without a projection, thread fields are absent and benign; with one, shell-thread fields win for mode/plan/selection. | `turns.ts` `describe` (430–473), merge (457) | PROVED | Presence matrix × interaction(2)×runtime(4) mode combinations; mutant m11 (drop shell override) caught. Argument below. |
| I-turns-1 | `describe`/`needsHandoff`/`defaultSelection`/`command` never mutate their inputs. | all of `turns.ts` (sort/filter sites) | BOUNDED | Deep-frozen demo snapshot + all 5 frozen mutation shapes; frozen input JSON unchanged. Bound and sort-site audit below. Mutant m01 (in-place visible sort) caught. |
| I-turns-2 | Appending items or growing the last assistant text never moves or rewrites earlier lines. | `turns.ts` `lines` (331) | BOUNDED | `explore` closed over ≤3 items, assistant text ≤3 chars from one alphabet, append-order positions, messages mirroring item texts. Mutant m02 (descending position sort) caught. |
| I-turns-3 | Line order is projection position order, stable for ties, whatever the input order. | `turns.ts` `lines` sort (337) | BOUNDED | 24 input permutations × 16 position assignments over {0,1} (384 cases). Mutant m02 caught. |
| I-turns-19 | `needsHandoff` is false without visible history and false for the baseline instance (excluding starting-handoff runs, see I-turns-20). | `turns.ts` `needsHandoff` (157) | BOUNDED | 5 run scenarios × 2 visibility × 3 targets (30 cases). Mutant m09 (drop visible guard) caught. |
| I-turns-13 | Rendered usage percent is the rounded integer in [0,100] for contract `usedPercent` values. | `turns.ts` `usageText` (192) | BOUNDED | 9 boundary/threshold values (0, 0.4, 0.5, 49.5, 50, 99.4, 99.5, 99.9, 100). Mutant m05 (floor) caught. |
| I-turns-16 | Every `command()` built from a contract-valid mutation decodes with T3's real `OrchestrationV2Command` schema. | `turns.ts` `command` (83–138) | BOUNDED | 44 mutations over representative classes (5 option classes, 3 deliveries, 4 text classes, both booleans), each `Schema.decodeSync(OrchestrationV2Command)`-checked. Mutant m07 (bogus `interactionMode` on create) caught. |
| I-turns-21 | `describe` never throws for any contract turn-item type/status, and handled types map to their line. | `turns.ts` `line` (282–329) | BOUNDED | One representative per contract item type (29 incl. one unknown type) + all 8 statuses on `command_execution`; optional-field combinations beyond those shown are not enumerated. Mutant m10 (todo checkbox) caught. |

Counts: PROVED 3 (I-turns-6, 10, 24), PROVED BY TYPE 1 (I-turns-18), BOUNDED 7
(I-turns-1, 2, 3, 13, 16, 19, 21), TESTED 0, FIXED 16 (B54, B55, B56 and
I-turns-4, 5, 7, 8, 9, 11, 12, 14, 17, 20, 22, 23, 25). Test totals in the file: 28 tests —
28 passing, 0 todo. Fix mutants (`node scripts/mutant.mjs … test/props/turns.invariants.test.ts`)
caught for B54 (wrong-card and dropped-paths), B55, B56, I-turns-7, I-turns-20 and I-turns-22.

## Written arguments for PROVED

- **I-turns-6 (canDecide).** The `canDecide` expression in `requests` branches only on
  `responseCapability.type` (the 3-member union in the contract, `orchestrationV2.ts:1509-1517`),
  membership of `kind` in `DECIDABLE`, and the decided mismatch rule (I-turns-7): a linked
  `user_input_request` item behind a decidable kind, or an `approval_request` item whose
  `requestKind` differs from the runtime kind, is view-only. Turn items carrying a
  `requestId` in the contract union are exactly `approval_request` and `user_input_request`.
  So the kind space collapses to equivalence classes: each of the 5 decidable kinds, the 3 other
  named kinds, and one representative unknown string (every other string takes the same branch).
  9 kinds × 3 capabilities × 3 item shapes (none/approval/user-input), with the approval item's
  `requestKind` fixed at "command" in the construction, = 81 cases run against the
  real `describe`. Nothing else in the input reaches the expression.
- **I-turns-10 (offering gate).** The gate reads only `enabled`, `installed`, `availability`
  (absent/`available`/`unavailable`), `status` (4 contract literals, `server.ts:64`), and
  `auth.status` (3 contract literals, `server.ts:67-71`) — 2×2×3×4×3 = 144 combinations, all
  enumerated against the real `describe` with a demo provider template. For each, harness presence
  is exactly `enabled`, and offered models are non-empty exactly when the usable predicate from the
  contract semantics (installed, available, ready-or-warning, not unauthenticated) holds.
- **I-turns-15 (steerable).** Replaced: Relay now calls T3's `threadCanSteer`; see the table.
- **I-turns-24 (presence/mode).** `describe` reads `projection` and `shell` presence, whether the
  shell contains the projection's thread, and the literal unions `interactionMode` (2,
  `providerPolicy.ts:45`) and `runtimeMode` (4, `providerPolicy.ts:25-30`). The test enumerates
  absent/present × matching/non-matching shell × all 8 mode pairs, and asserts the no-projection
  defaults field by field.
- **I-turns-18 (PROVED BY TYPE).** `api.ts:55` gives `respond` no decision/scope field — only
  `allow: boolean` — and the branch at `turns.ts:130` constructs `decision` solely from `allow`.
  The compiler therefore rejects every session-wide grant at every typed call site; the test
  additionally injects extra runtime fields (`decision:"acceptForSession"`, `answers`, `feedback`)
  and shows they cannot reach the built command.

## Bounds for BOUNDED rows

- **I-turns-1:** one deep-frozen demo snapshot (seed line types, 3 providers with usage windows,
  shell and projection — i.e. every `describe` path that snapshot reaches) plus all 5 mutation
  shapes frozen. Complementing the frozen run, every sort site in `turns.ts` operates on a copy
  (`[...visible].sort` 337, `[...p.models].sort` 264, `filter(...).sort(...)` in `listed` 425,
  `sortUsageWindows` copies for antigravity at `usageLimits.ts:636`), and `blocking` (200) builds
  fresh objects/arrays. A shape the demo snapshot never reaches (e.g. an exhausted window for a
  non-codex driver) is argued from those sites, not frozen-tested.
- **I-turns-2:** `explore` reported `closed: true` over states with ≤3 items, assistant text over
  `{"" ,"a","aa","aaa"}`, append-order positions, messages mirroring item text, `runId: null`.
  No claim is made for split escape sequences or message/item divergence (see I-turns-5).
- **I-turns-3:** 4 items, positions from {0,1}, all input orders. The single comparator site is
  `turns.ts:337`; stability for larger inputs follows from the language's stable sort, untested here.
- **I-turns-13:** the 9 listed values, including both rounding thresholds and both endpoints.
- **I-turns-16:** 44 mutations covering all 5 mutation types, 5 valid option classes
  (absent/empty/string/boolean/mixed), 3 deliveries, slash/plain/leading-space text classes, both
  booleans. Id strings are plain representatives; schema acceptance of exotic id strings was
  probed separately (spaces/colons in thread ids decode fine) but is not in the test.
- **I-turns-19:** 5 run-sequence scenarios (none, started, last-started, rolled-back last,
  null-started last) × visible empty/non-empty × 3 target instances. Starting-handoff runs are
  excluded here and are the subject of I-turns-20.
- **I-turns-21:** one representative item per contract turn-item type (29 types incl. one unknown)
  plus all 8 statuses for `command_execution`. Per-type optional-field combinations (e.g.
  `file_change` with/without counts — two are included) are not exhausted.

## Counterexamples (shortest inputs we found)

These reproduce the pre-fix bugs; every row above is now FIXED and the same tests pass.
Inputs are minimal constructions on top of the demo snapshot, exactly as built in the tests.
"No shell" means the `shell` key is absent. All were run against the real `describe`/`command`.

### 1. B54 — file-edit cards lose paths and previews (`pendingEdit`, turns.ts:355-366)

The picker shows the card title plus the first detail line as the hint (`controller.ts:213`), and
the decision dialog shows the detail (222), so what is missing here is what the user approves blind.

- Delete as `oldStr` only: prompt `"a.ts"`, edit `{fileName:"C:\repo\src\a.ts", oldStr:"GONEONLYLINE"}`.
  Card detail is just the path — no content, no indication anything is removed. (`pendingEdit` reads
  `diffStr ?? newStr` at 360 and never `oldStr`.)
- Edit as `oldStr`+`newStr`: `oldStr:"OLDONLYLINE", newStr:"NEWONLYLINE"` → preview is only
  `+ NEWONLYLINE`; the removed line is invisible.
- Rename via `changes: [{operation:"update", path:"…\renamed.ts", oldPath:"…\original.ts"}]` →
  the old path never appears (299 and 362 only ever read `fileName`).
- Multi-file `changes` (`a.ts` add, `b.ts` add, `c.ts` delete, `fileName:"a.ts"`) → only `a.ts`
  is shown; approving also approves `b.ts`/`c.ts` unseen. Same gap in the transcript line (298).
- Several pending edits, no prompt: only the *last* edit is shown (`findLast`, 356); earlier edits
  vanish from the card.
- Prompt shapes that are not a clean suffix of the path — a sentence
  (`"Allow editing C:\repo\src\a.ts?"`), an upper-case path, a trailing space, or the multi-line
  resource list `"C:\repo\src\a.ts\nC:\repo\src\b.ts"` — match nothing (358), so the card shows the
  prompt text and no preview at all, although a pending edit for the run exists.
- Edit status `"idle"` (contract-legal, `orchestrationV2.ts:1818-1827`) is not in the accepted
  status set (357): prompt only.
- `diffStr:""` with `newStr:"NEWCONTENTLINE"`: `??` does not fall through on `""` (360) → path only.
- No body fields, only `additions:42, deletions:3` → path only; the counts are never shown.
- Two pending file approvals (prompts `"a.ts"`/`"a.ts"`, edits `one\a.ts:"+ONE"` then
  `two\a.ts:"+TWO"`, same run): **both** cards show `two\a.ts` / `+TWO`. The first card previews
  a different file than the decision it sends. With empty prompts both cards likewise show the
  last edit. Approval `runId:null` with edit `runId:"run-xyz"` also misses (prompt only).

User sees: an approval to change/delete/rename files with a bare path (or a sentence) and no preview
of the change — or, worst case, a preview of a *different* file than the one being approved.

Suggested minimal fix: in `pendingEdit`, gather *all* pending edits for the run (statuses
pending/running/waiting/idle); emit every affected path (`fileName` plus each `changes[].path` and
`changes[].oldPath`); build the preview from `diffStr` when non-blank, else `newStr` lines prefixed
`+` and `oldStr` lines prefixed `-` when present, else the `+additions -deletions` counts; when the
prompt does not uniquely identify one edit, show all candidates rather than substituting the last.

### 2. B55 — approval titles lose the harness (`requests`, turns.ts:368-392)

- `kind:"user_input"` with no item → title `"Question"`; `kind:"auth_refresh"` → `"Sign-in needed"`;
  `kind:"dynamic_tool_call"` and any future kind → `"Tool callback"` (386). The harness name exists
  only in the detail footer (388), not the title the picker lists.
- `kind:"user_input"` with an `approval_request` item → `"Codex wants to use a tool"` (the approval
  branch at 376 keeps the generic intent for the runtime kind).
- Thread provider Claude, but the approval item's run (`runId`, in `runs`) is on Codex → title
  `"Claude wants to run a command"` (369 reads `p.thread.providerInstanceId`, never the run).
- Provider `displayName:"\u0007"` (cleans to empty): harness label is `""` (274-278 cleans without
  falling back), title is `" wants to run a command"` and the harness list shows an empty label.

Suggested minimal fix: always build the title as `` `${label} wants to ${intent}` `` with the label
taken from the request run's provider (approval item `runId` → `runs`), falling back to the thread
provider, and make `labelFor` fall back to the instance id when cleaning empties the display name;
extend the intent map for `user_input`/`auth_refresh`/unknown kinds instead of overwriting the title.

### 3. I-turns-8 — `activeRunId` trusts the shell blindly (turns.ts:441)

Shell and projection arrive on independent streams (`src/t3/connect.ts`), so they can disagree
transiently; the merge takes the shell side uncritically.

- Shell thread `activeRunId:null`, projection runs `[running "run-live"]` → `activeRunId` absent:
  the UI shows idle, the harness is unlocked (`controller.ts:413`) mid-turn, and Enter sends a fresh
  start instead of the running-turn dialog.
- Shell `activeRunId:"ghost-run"`, projection runs `[running "run-live"]` → `activeRunId:"ghost-run"`.
- Shell `activeRunId:"run-live"`, projection runs `[completed "run-live"]` → still `"run-live"`:
  permanently "running/stopping", and Stop interviews a finished run.

Suggested minimal fix: prefer the projection's active run; use the shell id only if it exists in
`runs` (and is active), else fall back to `findLast(ACTIVE)`.

### 4. I-turns-9 — limited thread, unlimited selected harness (turns.ts:443-450, 147-150)

No shell. One run: Codex, `failed`, with a `usage_limit` error item on it. Thread selection is
Claude (the user switched the thread's selection after the failure — a single-projection state).
Result: `Data.limited === true`, Codex harness `limited:true`, Claude harness not limited,
`Data.selection` is Claude. The controller then blocks the first send on Claude as "Limit reached"
(`controller.ts:368`, keyed on `d.limited && same(sel, d.selection)`) and the status line names
Claude as limited (`controller.ts:115`).

Suggested minimal fix: derive the failure instance from the merged thread selection's instance
(the same source as `Data.selection`), not from `currentSelection(p)`.

### 5. I-turns-17 — `command()` returns schema-invalid commands for bad options (turns.ts:66-75)

Shortest input: a `send` mutation with `selection.options = ["x"]` (cast to `ModelSelection`).
`selectionOf` checks only `Array.isArray(options)` (71) and returns the caller's object untouched
(74, intentional for valid options). The built command then fails T3's own decoder:
`Schema.decodeSync(OrchestrationV2Command)` → `Expected object at ["modelSelection"]["options"][0]`.
Also reproduced for `[null]`, `{id:123,…}`, missing `value`, numeric/object/null `value`, empty
`id`/`value` — every element shape outside `ProviderOptionSelection`
(`contracts/src/model.ts:55-58`: trimmed-non-empty `id`, value trimmed-non-empty string | boolean).
Note the existing B41 generator even uses integer option values, which decode rejects the same way.
Typed TS callers cannot construct these (the `ModelSelection` type excludes them), so this is the
runtime-validation contract of `command` ("Throws on bad input", turns.ts:82) failing, not a typed
path. The user-visible failure would be a late, opaque dispatch rejection instead of
`Invalid command: selection.options[…]` at build time.

Suggested minimal fix: validate each element in `selectionOf` (plain object, `id` trimmed-non-empty
string, `value` trimmed-non-empty string or boolean) and `fail(...)` otherwise.

### 6. I-turns-22 — actionable pending items are invisible (`line`, turns.ts:282-329)

A visible `secret_request` (`secretStatus:"pending"`, label/reason set), `link_request`,
`feedback_request`, or `handoff_request` item produces **no line and no request card** (the last
loop only surfaces `runtimeRequests`). T3's web feed treats all four as prominent
(`client-runtime/src/work-log/threadFeed.ts:514-525`). A user whose agent asks for a secret or a
link in Relay is told nothing and the turn waits forever.

Suggested minimal fix: map the four types (at least while pending) to a system line carrying the
label/reason/preview text, even though Relay cannot answer them yet.

### 7. I-turns-7 — card and transcript disagree when kinds mismatch (`line` 306 vs `requests` 374–378)

The transcript line's intent comes from the approval item's `requestKind` (307); the card title,
preview gating and `canDecide` come from the runtime request's `kind` (374, 378, 373). With
item `requestKind:"file-change"` behind runtime `kind:"command"`, the transcript says
`change a file · a.ts`, the card says `Codex wants to run a command` and shows the prompt only (no
edit preview). With a `user_input_request` item behind `kind:"command"`, the card is titled
`"Question"` yet `canDecide:true` — answering it sends accept/decline with no answers. Real
providers set both kinds from one source, so this needs provider/projection disagreement to occur;
the contract types allow the combination and nothing reconciles it.

Suggested minimal fix: pick one source (the runtime request kind) for title, preview gating and
the transcript line of the linked approval, or surface the mismatch explicitly instead of a
question-titled decidable card.

### 8. I-turns-20 — `needsHandoff` baseline disagrees with T3 while a handoff run starts (turns.ts:147-162)

Runs: `[codex completed started, claude starting startedAt:null contextHandoffId:"handoff-1"]`,
visible items non-empty. T3's `resolvePendingHandoff` uses the starting handoff run as its
baseline (`client-runtime/src/handoff.ts:36-40`) and returns `null` for target Claude (already
handed off) — but Relay's `currentSelection` (148) requires `startedAt !== null`, falls back to
the Codex run (or thread selection), and `needsHandoff(to=claude)` returns `true` in both thread
selection variants. The user gets a spurious "Switch harness?" confirmation
(`controller.ts:397-404`) for a switch that already committed.

Suggested minimal fix: mirror the upstream baseline in `currentSelection` — also accept a
`starting` run with non-null `contextHandoffId`.

### 9. B56 — preview bound counts blank lines as nothing (turns.ts:360-365)

Non-blank bodies behave (0–25 lines: ≤12 shown, exact hidden count — this part passes in the test).
Failures: a 20-line diff alternating content/blank shows the 10 content lines and states **no**
hidden count, although 10 lines are hidden (`.filter((l) => l.trim())` at 361 drops blanks before
counting at 364). A diff whose first line is 5000 characters is shown in full: the bound is on
line count only.

Suggested minimal fix: count total lines of the body before filtering (or keep blank lines within
the 12-line budget) and state `total − shown`; truncate each shown line (the test proposes
2000 chars/line).

### 10. I-turns-4 — messages-fallback lines vanish when visible items arrive (turns.ts:331-342)

`messages:[user "USER-TEXT", assistant "ASSISTANT-TEXT"]`, `visibleTurnItems:[]` → lines
`[USER-TEXT, ASSISTANT-TEXT]`. Add the single user visible item (assistant item not yet projected)
→ lines `[USER-TEXT]`; the assistant line disappears although its message is still in the
projection. Reachable at the contract level; whether the real reducer ever emits this intermediate
state is not claimed.

Suggested minimal fix: when visible items exist, still append fallback lines for messages that no
visible item references (by `messageId`), or don't switch source until visible covers them.

### 11. I-turns-5 — item/message precedence breaks monotonic growth (turns.ts:285-286)

Assistant item `text:""`, `streaming:true`, message `msg-a` text `"FULL-MESSAGE-TEXT"` → line
`"FULL-MESSAGE-TEXT"`. The item then streams its first chunk `text:"F"` (growth) → line `"F"`.
The line shrinks by 16 characters. Same construction applies to `user_message`. Idealised
contract-level input (the live reducer restores deduped bodies, which may mask this upstream);
at the `turns.ts` layer the precedence `item.text || message.text` is the cause.

Suggested minimal fix: while the item is streaming or carries a deduped-body marker, prefer the
message text (or the longer of the two).

### 12. I-turns-23 — past resets presented as upcoming (turns.ts:312-316, 448, 472)

An `error` item with `failure.resetAt:"2020-01-01T00:00:00.000Z"` renders
`LIMITED Resets Jan 1, 5:30 AM.` — a reset in the past phrased as future (the harness path filters
`Date.parse(t) > now` at 216–217; the error line does not). Separately, a failed usage-limit run
with `limitRecovery {resetAt: <past>, autoResume:true}` yields `limited:false` (the 448 check
passes) but `recovery:"auto-resume at Jan 1, 5:30 AM"`, which blocks sends in the controller
(`controller.ts:362`) until the server clears the recovery.

Suggested minimal fix: apply the same `resetAt > now` filter in both places; only announce
auto-resume while its reset is in the future.

### 13. I-turns-25 — open thread unlisted without a shell (turns.ts:435-438)

Snapshot with projection present and `shell` absent: `threadId` is set and lines render, but
`threads` is `[]` — the open thread is not in its own list (the `listed()` open-thread override at
425 only ever filters the shell list). The controller falls back to showing the raw thread id
(`controller.ts:136`). Reachable in the real engine when a projection lands before the first shell
snapshot (`src/t3/connect.ts` emits on either stream).

Suggested minimal fix: synthesize a `Thread` row from `p.thread` when the shell is absent or does
not contain the open thread.

### 14. I-turns-12 — harness label collision (turns.ts:262)

Providers `x1:"Codex"`, `x2:"Codex"`, `x3:"Codex (x1)"` → labels
`["Codex (x1)", "Codex (x2)", "Codex (x1)"]`. The suffix disambiguation compares raw display names
*before* suffixing, so a raw name that already looks suffixed collides with the suffixed form.
Two harnesses are then indistinguishable in the picker by label.

Suggested minimal fix: suffix against the set of already-assigned labels (append the instance id
repeatedly, or always suffix when a collision with an assigned label would result).

### 15. I-turns-11 — unknown provider enums fail open (turns.ts:251-254)

`auth.status:"future_auth"` or `availability:"future_availability"` on an otherwise-ready provider
→ models offered. `status:"future_state"` correctly offers none (allowlist). Caveat: the T3
schema declares closed literal unions for these fields (`contracts/src/server.ts:64-71,207`), so
the real decoder rejects unknown values before `describe` sees them; this is defence in depth at
the mapping layer, whose own comment (168) treats server text as untrusted.

Suggested minimal fix: allowlist `auth.status ∈ {authenticated, unknown}` and
`availability ∈ {undefined, available}` in `usable`.

### 16. I-turns-14 — out-of-contract usage percents render verbatim (turns.ts:192)

Single weekly window with `usedPercent` `NaN`/`Infinity`/`-5`/`150` renders `"weekly NaN% used"`,
`"weekly Infinity% used"` (and marks limited), `"weekly -5% used"`, `"weekly 150% used"`.
Caveat like I-turns-11: the contract bounds `usedPercent` to [0,100]
(`contracts/src/providerUsageLimits.ts:20`) on decode, so this is defence in depth; a hand-built
or older snapshot (the demo engine included) can carry these values straight into `describe`.

Suggested minimal fix: clamp to a finite [0,100] integer (or omit the window) in `usageText`.

## Not covered, and why

- **`localAction` totality beyond B39.** B39 already oracle-tests routing over generated strings.
  Non-string inputs (`null`, `42`, …) throw a raw `TypeError` from `text.trim()` — the
  `string` type excludes them and no typed caller can pass them, so no invariant is claimed.
- **`describe(null)` / `describe(undefined)`.** Throws reading `config`; `Snapshot` requires an
  object and the engine/controller guard this (`controller.ts:448`). Partial snapshots with the
  object present but optional fields absent are covered by I-turns-24's matrix.
- **`defaultSelection` with an empty/blank `projectId`** throws a raw schema error from
  `ProjectId.make` (`turns.ts:236`) instead of returning `undefined`. The only caller guards empty
  project ids (`controller.ts:103`); B38 covers the selection chain itself. Not numbered.
- **`blocking()` termination/winner choice for non-codex drivers** (cursor/antigravity/opencode
  rules inside the shared `exhaustedUsageWindow`, `shared/src/usageLimits.ts:27-79`). Termination
  follows by inspection — each iteration removes the exact object reference the helper returned
  from `rest.windows` (200-208) — but reset-choice behaviour per driver is not oracle-tested here;
  B37 covers the codex-shaped cases.
- **Two simultaneously live sessions for one instance** in `steerable`/`capabilities`
  (`turns.ts:395` takes the first non-stopped/non-error session). I-turns-15 covers stopped-then-live
  only; whether the projection can hold two live sessions per instance is a server-side question.
- **Duplicate pending request ids** produce duplicate cards (`requests` maps without dedupe,
  `turns.ts:370`). Upstream builds `runtimeRequests` from an id-keyed map, so this needs a
  hand-built projection; B40's "exactly once" already rests on that server-side uniqueness.
- **`modelsRetained:true`** on a provider (`contracts/src/server.ts:322`, "pickers keep offering
  models"): Relay ignores the flag and offers by `usable()` alone. Whether that diverges from the
  web picker in a way users can hit was not established here, so no claim is made.
- **Streaming through a split escape sequence**: `clean()` on a chunk boundary inside an ANSI
  sequence can change a line's prefix (I-turns-2 uses plain ASCII). Assistant text with split
  controls was not explored; B42 covers the final, complete text.
- **Selection aliasing in `command()`**: the built command references the caller's `selection`
  object (`turns.ts:72`, deliberate — B41 asserts reference equality). Mutating the selection after
  building a command would mutate the command; callers treat selections as immutable, so this is
  recorded as intended behaviour, not a bug.
- **`ProviderInstanceId.make` failures** inside `selectionOf` surface as raw schema errors rather
  than `Invalid command: …` (`turns.ts:73`). B41's invalid-shape test accepts any `Error`.
- **Performance on huge inputs** (megabyte diffs, 10k-line projections) beyond B56's proposed
  per-line bound; no timing invariant is claimed.
