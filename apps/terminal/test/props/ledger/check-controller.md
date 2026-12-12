# Hostile re-check: controller / input / connection PROVED claims

Checked on `check/proofs-controller` from `origin/relay-terminal` (`8030322`), against the
current `src/controller.ts`, `src/turns.ts`, `src/ui/keymap.ts` and `src/t3/reducers.ts`.
New tests and mutants live in `../check-controller.test.ts` and `../mutants/I-*.mjs`.
Nothing under `src/` or any existing test/ledger was edited. Counts: **5 CONFIRMED,
7 WEAKER THAN CLAIMED, 2 REFUTED** of 14 claims.

| Claim | Verdict | Strongest attack tried | Mutant tried and result |
| --- | --- | --- | --- |
| I-controller-1 | CONFIRMED | Send in flight, `dispose()`, then settle the send (reject), late `subscribe`/`onQuit`, then every intent kind: view identity stayed frozen, no listener/select/dispatch after dispose. Also enumerated every async callback (mutate/send/stop/timer/`onSnapshot`) for a missing disposed check — none found. | `I-controller-1-notify-after-dispose.mjs` (guard removed from `notify()`): **survived the named original test**, caught by the strengthened test in `check-controller.test.ts`. |
| I-controller-2 | REFUTED | Explicit codex selection on t1, harness `codex.limited` in data, then push t2's projection: lines/pending/mode/busy isolated, but `view.status` was `"Codex limit reached · Tab to switch"` — the harness-limit component of status is read from the mismatched data. Todo test fails today with exactly that message. | `I-controller-2-current-unscoped.mjs`: caught by the strengthened isolation test (`current()` gate is what isolates the projection fields). |
| I-controller-3 | WEAKER THAN CLAIMED | Searched for a direct send with wrong text/selection/thread/project, sends while disconnected/loading/recovering, and a changed selection via the `data.limited` re-`describe()` in `submit()`. Behaviour held in all probes, but the original exploration never sets `limited`, never pushes an active run, stops at the `created` state, and its settle check asserts only type+delivery for the follow-up send. Honest status: **BOUNDED**. | `I-controller-3-followup-send-text.mjs` (`text: title` in the follow-up send): **survived the named original test** (one-word draft, text unchecked), caught by the strengthened exact-text/selection test. |
| I-controller-8 | WEAKER THAN CLAIMED | Returned to `new:<project>` mid-create, typed a second message, settled create and read the created thread's draft before its send settled: drafts stayed apart in the probe. But the original key omits `epoch`/`creating` (added after the proof), `inflightLoc` records the current location rather than the create origin, and the chats part never reads the created draft. Honest status: **BOUNDED**. | `I-controller-8-created-draft-to-new-key.mjs`: **survived the named I-controller-8 test** (caught instead by I-controller-9b in the same file, under a different rule name), caught by the strengthened migration test. |
| I-controller-11 | CONFIRMED | While a queued send was in flight: `/plan` and a request answer were blocked with no dispatch, `:stop` dispatched `interrupt` immediately, and settling added nothing. Also checked re-entrant starts during `notify()` (inflight is cleared before notify, the re-entrant submit then owns it) and the `creating = undefined` reset (no second send can start before the finally that clears it). | `I-controller-11-mutate-inflight-guard.mjs`: caught by the strengthened test (mode dispatch while inflight). |
| I-controller-13 | CONFIRMED | Armed, then each non-stop intent kind (`choose` with no modal, empty `submit`, `cycle`, `back`, `help`, `threads`, `new`, `actions`): all disarmed (uniform top-of-`act` disarm), next stop re-armed, second stop interrupted. Boundary with mock timers: interrupt at 1499 ms, re-arm at exactly 1500 ms. `:stop` interrupted immediately in probes. | `I-controller-13-nonstop-no-disarm.mjs`: caught by the strengthened test. |
| I-controller-15 | WEAKER THAN CLAIMED | Ran the literal statement past the single-mutation domain: harness-level `limited` flip while a dialog was open still dispatched `queue`; `canSteer` loss still dispatched `queue` (only `steer` is gated); run ending while open downgraded a `steer` choice to a `start` send; a two-step undo (`codex → claude → codex`) dispatched. The ledger's own argument admits the single-mutation bound while claiming PROVED. Honest status: **BOUNDED** (single-step listed mutations; choice-specific canSteer/run-end semantics; harness limit excluded). | `I-controller-15-offered-clause-removed.mjs` **survived the named original test** (its drop-harness mutation is already blocked by the instance-ready clause), caught by strengthened tests. `I-controller-15-needshandoff-clause-removed.mjs` also caught by the strengthened test. |
| I-controller-16 | CONFIRMED | Answered while a send was in flight (no dispatch, guard not poisoned, answerable after settling) and while disconnected with the retained projection (no dispatch reaching `turns.command`, guard restored, answerable on reconnect). View-only/absent/wrong-thread/already-answered were already covered originally. Assumption noted: request ids are globally unique. | `I-controller-16-respond-inflight-poison.mjs`: caught by the strengthened test **and** by the named original test (verified). |
| I-controller-17 | WEAKER THAN CLAIMED | Answer q1, then push a disconnected snapshot carrying t1's projection *omitting* q1 (no throw): the guard cleared while the respond RPC was still pending. That matches the ledger's "clearing only when the owning thread omits" clause but contradicts the unqualified "survives disconnects"; the original only ever pushes disconnected with `describe()` throwing or no projection, and its async check is empty (asserts live inside the replay helper, keyed on the *expected* guard). Real `connect()` retains the last projection on disconnect, so this shape is unreachable there. A second answer in that window is still blocked by `inflight`. Honest status: **BOUNDED**. | `I-controller-17-responded-any-thread.mjs`: caught by the strengthened test and by the named original test (verified). |
| I-controller-18 | WEAKER THAN CLAIMED | Armed the Esc stop, then pushed a disconnect: the `"Press Esc again to stop"` notice was cleared by the I-controller-12 `disarm()` in `onSnapshot`, despite "preserves existing notices" (the original domain has no armed state). A `describe()` throw also replaces the notice (expected by its test), and `act` after `dispose()` returns before clearing (frozen view). Everything else held, including `snapshot.error` under a throwing `describe()`. Honest status: **BOUNDED** with those exceptions. | `I-controller-18-hide-ready-error.mjs`: caught by the strengthened test and by the named original test (verified). |
| I-controller-19 | WEAKER THAN CLAIMED | Opened Help, pushed projects (picker correctly deferred), closed Help with `back`: no picker appeared until the *next* snapshot — "deferring behind an open modal" does not mean it opens on close. `cwd` forms with internal `//`, `/./` segments or a trailing space do not match (outside the stated slash-type/trailing scope). At-most-once and unknown-`choose` behaviour held. Honest status: **BOUNDED** (deferral is to the next snapshot; cwd part already BOUNDED in the original). | `I-controller-19-picker-replaces-modal.mjs`: **survived the named original test**, caught by the strengthened deferral test. |
| I-input-1 | CONFIRMED | Brute-forced 339,264 wider cases (multi-flag keys Ink cannot produce, item counts −1/99, uppercase and multi-char inputs): no focus leak, release, Ctrl+Q, determinism or sanitization violations. `classifyKey` never reads `capsLock`/`numLock`, so lock invariance holds for every context/input by inspection; the strengthened sweep compares >3M lock variants over all 63 contexts. | `I-input-1-capslock-help-overlay.mjs`: **survived the named original test** (its lock phase samples 7 of 63 contexts, missing the count-0+detail help context), caught by the strengthened sweep. |
| I-input-9 | WEAKER THAN CLAIMED | Never-double-fire survived everything: all modifier values (0,2,3,4,6,9,17,25,99) parse in Ink to a single noop event, releases classify raw-null. But exactly-once/complete-grammar fails outside the listed forms: Kitty CSI-u F1/F2 (`ESC[57364u` / `ESC[57365u` through a mounted Terminal) produced **zero** intents, bare `ESC[1P` produced zero, and a split chunk (`ESC O` then `P`) never fired F1 and typed `P` into the draft. Honest status: **BOUNDED** to the listed legacy/xterm forms in single chunks. | `I-input-9-f1-f2-modifier-narrowed.mjs` (modifiers narrowed to `1|5`): **survived the named original test**, caught by the strengthened test. |
| I-connection-17 | REFUTED | `applyConfigStreamEvent(undefined, {type:"compactSnapshot", config:{providers:[],environment:{capabilities:{}}}})` **throws** `CompactServerConfig must include settings or sparseSettings.` instead of returning a defined config. The 12-variant union itself is still exact in the bundled contracts, and the 10 non-snapshot branches return before touching payload. Caveat: unreachable from `connect()`, whose Schema decode enforces settings-or-sparseSettings first; but `CompactServerConfig`'s TS type has both fields optional, so the value is expressible at the function boundary the claim quantifies over. Todo test fails today with that stack (`reducers.ts:85`). | `I-connection-17-presnapshot-config.mjs`: caught by the strengthened gate test and by the named original test (verified). |

## REFUTED details

### I-controller-2 — harness-derived status is not isolated on mismatch

- Reproduction (todo test in `check-controller.test.ts`): t1 with an explicit
  codex pick (`cycle` twice), `data.harnesses = [{codex, limited: true}, …]`,
  then push t2's projection. Expected (`current()` isolation): no
  limit component in `view.status`. Actual: `view.status ===
  "Codex limit reached · Tab to switch"` while `view.lines` is `[]`.
  `limitStatus()` reads `data.harnesses` (not gated by `current()`), and in
  the real `turns.describe` a harness can be marked limited *because of the
  mismatched thread's failed run* (the `failure` argument to `limitState`).
- The original exploration's `limited` dimension is the per-thread
  `data.limited` field only; it never sets `harnesses[i].limited`, so its
  `!status.includes("limit reached")` check never exercised this path.
- Suggested fix (not applied): decide whether harness limit is global
  provider state (then scope the invariant and the test check to the
  per-thread components) or gate `limitStatus`'s harness component on a
  matched projection. Either way, add harness-limited pushes to the domain.

### I-connection-17 — defined-iff fails for a compact config with neither settings form

- Reproduction (todo test): `applyConfigStreamEvent(undefined, event)` with
  `event.type === "compactSnapshot"` and a config carrying neither
  `settings` nor `sparseSettings` throws from `expandCompactServerConfig`
  (`src/t3/reducers.ts:85`) instead of returning a defined `ServerConfig`.
  The snapshot branch, by contrast, returns a defined (possibly empty)
  object even for `config: {}`, because the `hostPressure` check
  short-circuits when `current === undefined` (probed).
- Suggested fix (not applied): narrow the ledger claim to Schema-valid
  events (the reachable domain from `connect()`), or make the reducer total
  over the TS type. Narrowing the claim is the honest minimum.

## WEAKER details (what is actually true, and the honest status)

- **I-controller-3 (BOUNDED):** direct-send fidelity holds in probes, but the
  follow-up send's text/selection were unasserted (mutant survived), the
  explored pushes never exercise `data.limited` (so `submit()`'s refresh
  re-describe and the limit block at entry are unproven territory), and
  exploration stops when the created thread becomes current.
- **I-controller-8 (BOUNDED):** isolation by `draftKey` id holds in probes
  including the mid-create return (strengthened test), but the original
  proof's key omits `epoch`/`creating.left` — the exact fields the
  post-proof create-migration code branches on — and never reads the
  created thread's draft.
- **I-controller-15 (BOUNDED):** single-step stale mutations of the listed
  kinds block (including the offered-model and needsHandoff clauses, now
  strengthened). The unqualified sentence is false for harness-level limit
  flips, queue-after-canSteer-loss, steer-after-run-end (downgraded to
  `start`), and net-zero multi-step undos. Restate per-choice.
- **I-controller-17 (BOUNDED):** guard survives no-projection snapshots,
  `describe()` throws, other-thread projections and retained-projection
  disconnects; it clears whenever the owning thread's snapshot omits the
  request — including on a disconnected snapshot of that shape — or when the
  RPC rejects, per the ledger's second clause. Restate the disconnect part.
- **I-controller-18 (BOUNDED):** `snapshot.error` always surfaces and
  ordinary notices survive snapshots and clear on `act`, except: the armed
  warning is cleared when `onSnapshot` disarms (disconnect/run change), a
  `describe()` throw replaces the notice with `Display error: …`, and a
  disposed controller's frozen view never clears.
- **I-controller-19 (BOUNDED):** the deferred startup picker opens on the
  first snapshot *after* the blocking modal closes, not on close itself;
  at-most-once holds. `cwd` matching is bounded to separator kind and
  trailing separators (no internal `//`, `/./`, or trailing-space handling).
- **I-input-9 (BOUNDED):** F1/F2 never double-fire for any probed encoding,
  and `isPlainInput` matches its formula over the parsed events. Missing
  coverage: Kitty CSI-u F1/F2 (57364/57365, probed end-to-end: zero
  intents), the bare `ESC[1P` form (zero), and sequences split across stdin
  chunks (Ink parses `ESC O` as meta-O, so the F1 never forms and the `P`
  lands in the draft). Suggested fix: add CSI-u forms to `F1_RAW_RE` /
  `F2_RAW_RE`; split chunks are an Ink parsing limit to document.

## Evidence note

`ledger/controller.md` cites mutant files `m01-…`, `m02-…`, …, `m19-…` that do
not exist in `test/props/mutants/` (only the `B*` mutants and a few `I-*`
files are present). The kept mutants in this check replace several of those
citations with runnable files.

## Verification (real output, this branch)

- `npx tsx --test test/props/check-controller.test.ts`:
  `tests 17, pass 15, fail 0, todo 2` (the 2 todos are the REFUTED claims
  above, failing for the stated reasons).
- `npm run typecheck`: `typecheck passed (0 frontend errors)` (2 upstream
  exceptions in `.t3src`, not failing).
- `node scripts/mutants.mjs I-controller --jobs=4`: `15 of 15 bugs are caught
  by their own test` (includes the 3 pre-existing I-controller mutants).
- `node scripts/mutants.mjs I-input`: `2 of 2 bugs are caught by their own test`.
- `node scripts/mutants.mjs I-connection-17`: `1 of 1 bugs are caught by their own test`.
- Survival against the *named original* tests (run with
  `node scripts/mutant.mjs <mutant> <original file> --test-name-pattern <rule>:`,
  before-run unmodified passing): SURVIVED for I-controller-1 notify guard,
  I-controller-3 follow-up text, I-controller-8 created-draft migration,
  I-controller-15 offered clause, I-controller-19 modal replacement,
  I-input-1 capsLock help-overlay, I-input-9 modifier narrowing.
  CAUGHT by the named originals for I-controller-16 poison,
  I-controller-17 any-thread, I-controller-18 hide-ready-error and
  I-connection-17 pre-snapshot config.

## What was not checked

- Throwing `subscribe` listeners and throwing `turns` hooks other than
  `describe()`/`command()` (the originals assume non-throwing callbacks;
  `notify()` propagates a listener exception like an `EventEmitter`).
- Real PTY/OS chunk segmentation beyond the probed split-write, live T3
  server traffic, and the real `turns.describe` usage-window arithmetic
  (controller claims were checked at the `Data`/`Turns` interface the
  originals use; `I-connection-17` was checked against the bundled
  contracts union).
- The full original invariant suites end-to-end (pattern-scoped runs of the
  named tests were used for survival checks; `mutants.mjs` before-runs cover
  the check file and the pre-existing mutants' files).
