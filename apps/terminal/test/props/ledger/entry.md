# Entry point and demo engine — invariants ledger

Area: `src/main.tsx` (arguments, startup, exit, teardown, signals) and `src/demo.ts` (offline demo engine).
Tests: [`../entry.invariants.test.ts`](../entry.invariants.test.ts).

15 of these were counterexamples. All 15 are fixed, and their tests now pass; "Counterexamples" below describes the
code as it was before. Nothing here is `PROVED`: each enumeration is bounded by an alphabet or a length.

Changed while fixing: the original I-entry-14 check was inverted and passed on the broken code; I-entry-12 now tries
every subset of hanging steps; a message sent during a demo turn is queued like in T3, so B71 answers one approval at
a time.

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-entry-12 | Teardown is bounded even when a step hangs, and repeated signals still exit. | `main.tsx` `teardownStack`, `runMain` | FIXED | Test hangs `engine.close` behind a gate, quits, emits SIGINT+SIGTERM+SIGHUP, pumps 200 turns: never settles, `host.close` never reached. See counterexample 12. |
| I-entry-10 | No stderr line contains a control character, even when the echoed error/path/notice is hostile. | `main.tsx` `firstLine`, project line, notify | FIXED | Three shortest repros in counterexample 10 (launch error ESC+BEL, ESC in project path, U+FEFF in a notice). |
| B66 | Demo startup opens the seed thread, so Tab+send hands off in the same thread. | `main.tsx` `defaultLaunch`, `controller.ts` `createController` | FIXED | Composing `createDemo`+`createController` exactly as `defaultLaunch` does (minus Ink) starts on a "new thread" draft; first send creates a UUID thread, no handoff. See 1. |
| B68 | `queue_after_active` runs only after the active turn finishes; completions stay in dispatch order. | `demo.ts` `dispatch` (message.dispatch), `turns.ts` queue mapping | FIXED | Approval waits, queued message is answered at once; after answering, its reply precedes the approval's. See 3. |
| B71 | Every pending approval remains answerable; the shell never hides an orphaned request. | `demo.ts` `st.pending`, `resolvePending` | FIXED | Two `approval demo` sends: first request stays `pending` in the projection but answering it throws "is not pending". See 4. |
| B67 | Scenes trigger only on the exact documented phrases (`approval demo`, `quota demo`). | `demo.ts` `dispatchMessage` | FIXED | Sentences merely mentioning quota/approval (incl. substrings) fail the turn or open a request and pin the harness. Exact phrases still verified in the same test. See 2. |
| I-entry-9 | Nothing is printed while the alternate screen is mounted. | `main.tsx` `runMain` catch/finally | FIXED | `waitUntilExit` rejection: `err:` event precedes `unmount`. Stdout side holds separately (I-entry-8). See 11. |
| I-entry-1 | `parseArgs` accepts exactly the documented flag rules (duplicates, conflicts, missing/empty values, extra positionals, `--`). | `main.tsx` `parseArgs` | BOUNDED | Exhaustive `words(16 tokens, 4)` = 69,905 argvs vs an oracle written from README:66-71 + HELP_TEXT; errors must be clean bounded `UsageError`. Mutant m1 (drop `--demo`+`--start` conflict) caught. |
| I-entry-6 | SIGINT/SIGTERM/SIGHUP while running exit 0 after exactly one ordered teardown; summary last; listeners restored. | `main.tsx` `runMain` | BOUNDED | 3 signals × 3 entry modes (signal/quit/waitExit), host present/absent. Mutants m2 (swap engine/host close) and m5 (leak listeners) caught. |
| I-entry-14 | A concurrent duplicate `teardownStack` call resolves only when the steps finish. | `main.tsx` `teardownStack` guard | FIXED | Second call resolves while `engine.close` is still gated; steps themselves run once (see 13). |
| B73 | `provider.switch` + send hands off exactly once, attributed to the new run with correct endpoints. | `demo.ts` provider.switch, `applyHandoff` | FIXED | Switch stamps the handoff on the previous completed Codex run; the next Claude send adds a second Claude→Claude handoff. See 5. |
| B72 | `run.interrupt` with an unknown runId interrupts nothing. | `demo.ts` `interruptRun` | FIXED | Bogus id falls back to the last run and cancels the pending approval. See 6. |
| B76 | Interrupting a terminal run (failed/interrupted) is a no-op. | `demo.ts` `interruptRun` | FIXED | Quota-failed run becomes `interrupted` (+ interrupt item); second interrupt of an interrupted run appends another item. `thread.stop` same. See 7. |
| B75 | Turn-item ordinals are exactly 0..n-1. | `demo.ts` `baseItem`, approval branch | FIXED | Approval branch builds both items before pushing either: command and approval items share ordinal 6, 7 is missing. See 8. |
| I-entry-23 | `thread.user-input.dismiss` on an unknown thread/request is refused like every other command. | `demo.ts` dispatch switch | FIXED | Dismiss case emits without `getThread`; bogus thread silently succeeds. See 9. |
| I-entry-22 | A throwing subscriber cannot break dispatch or starve later subscribers. | `demo.ts` `emit`, `subscribe` | FIXED | Dispatch rejects after state changed; later listener never notified; `subscribe` itself throws on the first snapshot. See 10. |
| B74 | `thread.create` with an existing id does not destroy that thread. | `demo.ts` thread.create | FIXED | Re-create with same id resolves and wipes history. Controller uses UUIDs, so unreachable from the UI today. See 14. |
| I-entry-3 | Any argv containing `--help`/`-h` never launches and never touches the project path. | `main.tsx` `runMain` order | BOUNDED | `words(8 tokens, 3)`, 326 sequences containing a help token: launch/check spies stay 0; exit 0 with HELP_TEXT iff parse succeeds else 2. Mutant m4 (ignore help) caught. |
| I-entry-4 | Documented long flags (HELP_TEXT options + README table) are exactly the parsed long flags. | `main.tsx` `parseArgs`, HELP_TEXT; README table | BOUNDED | Extraction over both documents equals `{--demo,--start,--attach,--ephemeral,--t3-home,--t3-bin,--help}`; each parses (both value forms), `--version/-v/--force/...` rejected. `--` is a separator, not a flag. README half only runs where README.md exists (mutant copies omit it). |
| I-entry-2 | `hostMode` maps each parseable flag set to the documented server choice. | `main.tsx` `hostMode` | BOUNDED | `words(7 tokens, 4)` parseable non-demo subset; all four modes observed. |
| I-entry-5 | Every pre-launch exit path restores SIGINT/SIGTERM/SIGHUP listener counts. | `main.tsx` `runMain` | BOUNDED | Six paths (usage/help/noTTY/projectFail/launchFail/interrupted-launch) with signals on. |
| I-entry-7 | A start interrupted by any of the three signals exits 130 silently, listeners restored. | `main.tsx` launch catch | BOUNDED | Launch rejects on abort for SIGINT/SIGTERM/SIGHUP; no stdout/stderr at all. |
| I-entry-8 | Stdout is written only after the UI unmounts (post-launch paths). | `main.tsx` summary write | BOUNDED | Quit/waitExit/signal modes: every `out:` event follows `unmount`. (Stderr twin is I-entry-9, false.) |
| I-entry-13 | Signals during teardown never skip or reorder steps; owned host stops exactly once. | `main.tsx` `teardownStack` | TESTED | Gate `engine.close`, emit SIGINT×2+SIGTERM mid-teardown, release: order intact, code 0. Single deterministic scenario — the insistence half of I-entry-12 that does hold. |
| I-entry-11 | Runtime errors print one first line only, truncated at 600 code units, no stack frames. | `main.tsx` `firstLine` | TESTED | Two deterministic cases (multi-line message, 2000-char line). Control characters inside that line are I-entry-10, false. |
| I-entry-15 | `--demo` opens no network socket, home, fs path, or process. | `demo.ts` imports | BOUNDED | Source scan: specifiers are exactly `./api.ts`, `@t3tools/contracts`, `effect/DateTime`; no `node:` specifier, no `import(`, no `createRequire`; plus behavioural half (nonexistent cwd works). Mutant m7 (add `node:net` import) caught. |
| I-entry-16 | The demo is deterministic: same sequence ⇒ same semantic snapshot and outcomes. | `demo.ts` `createDemo` | BOUNDED | `words(8 ops, 3)` = 585 sequences replayed twice, semantic compare (timestamps/snapshotSeq excluded; see not-covered). |
| I-entry-17 | Shell and projection agree after every step (mirror fields, latestRunId, pending⇒waiting run, unique ids, terminal `completed` immutable, handoff targets exist). | `demo.ts` `syncShell`, `buildSnapshot` | BOUNDED | `words(10 ops, 4)` = 11,111 sequences incl. switch/newThread/queue. Ordinal uniqueness split out as B75, failed-run immutability as B76. Mutant m8 (`latestRunId = null`) caught. |
| I-entry-18 | Exit summary ≤200 code points, well-formed, trimmed, no dangling separator *after truncation*, grapheme-boundary cuts. | `main.tsx` `formatExitSummary`, `takeCodePoints` | TESTED | fast-check 200 runs over emoji/combining/flags + mandatory boundary sweep n=175…215 and a 60×family-emoji case. Short summaries ending in a literal `·` label are reproduced exactly (rule scoped to the truncation branch). Mutant m3 (bound 200→2000) caught. |
| I-entry-19 | After `close`, every command type is refused, `select` emits nothing, close is idempotent, late subscribe gets `disconnected`. | `demo.ts` `close`, dispatch guard | BOUNDED | All 13 switch case types from `demo.ts` plus a bogus type, with a pending approval live. (The guard at `demo.ts:844` precedes the switch, suggesting unlisted types too — not claimed PROVED.) |
| I-entry-20 | Commands naming an unknown thread/request/type are refused and change nothing. | `demo.ts` `getThread`, default case | BOUNDED | 12 bogus-thread types + bogus type + bogus request; semantic snapshot identical before/after. Dismiss excluded → I-entry-23. |
| I-entry-21 | Every scene can be entered and left: approval accept/decline/interrupt; quota pin+recovery then other-harness send with handoff. | `demo.ts` scenes | TESTED | Four deterministic enter/leave scenarios. |
| B69 | The bundled `relay` reached through directory links runs and returns documented codes. | `main.tsx` `isEntryPoint`, `scripts/build.mjs` bundle | BOUNDED | Passes today: junction chain → `dist/relay.mjs` with dot-segments, foreign cwd — `--help` 0/Usage, `--bogus` 2, bare 2/TTY message. Skipped where `dist/` is unbuilt. File-symlink final component not covered (EPERM on this host); source-entry links are B43. |
| B70 | Demo Engine contract holds: one answer per approval, stop cancels pending, handoff-by-send attributed once, close refuses work. | `demo.ts` whole dispatch | BOUNDED | `words(8 ops, 3)` = 585 sequences with double-answer probes on every answer, interrupt-cancels checks, completed-run immutability, plus a targeted handoff-by-send scenario. Mutant m6 (answer twice) caught. Known defects B71/B72/B73/B76 are excluded here and filed separately — this row is only the rules that hold. |

## Written arguments (why each BOUNDED scope is the meaningful one)

- **I-entry-1** — 16 tokens cover every branch class of the parser (each
  boolean flag, `-h` alias, both value flags in space/`=`/empty forms,
  boolean-with-value, unknown flag, `--`, `-`, positional, empty). Bound is
  length 4: longer argvs can set more simultaneous flags, but conflicts are
  pairwise-checked after the loop and the exhaustive pass already covers
  every flag pair (two flags fit in 4 tokens with values). Not PROVED:
  token *contents* beyond these classes (e.g. control-laden values) are
  sampled by B44, not enumerated here.
- **I-entry-3** — a help token is only ever consumed as the help flag itself
  (a preceding value flag rejects flag-like next tokens), so "contains token"
  in a 3-token window over the 8-token alphabet exercises help-first,
  help-last, help-as-missing-value, duplicate-help and help+conflict shapes.
- **I-entry-17** — state key concern does not arise: sequences run against
  fresh real engines (`words` over the real `createDemo`), not a hand model;
  nothing is merged. Depth 4 over 10 ops is the stated bound.
- **I-entry-15** — the specifier scan is over the whole `demo.ts` source, so
  the import claim is complete for that file; BOUNDED (not PROVED) because
  transitive imports of `effect/DateTime` are outside the scan.
- **I-entry-19** — 13 types are every `case` in the dispatch switch plus one
  bogus type; after-close rejection is additionally suggested by the
  closed-guard preceding the switch (`demo.ts:844`).

## Counterexamples (all fixed)

Each entry: bug, shortest reproduction, what a user sees, suggested minimal fix.
Directed at the owning file/line; no source was changed by this task.

### Demo startup and scenes

1. **B66 — demo opens on an empty draft; first-message handoff never happens.**
   Repro: start `--demo`, Tab to Claude, type a message, Enter. Expected
   (README "Handoff", `--help`): the seed thread continues on Claude.
   Actual: `createController` starts with no thread selected
   (`controller.ts:77-97`, `current()` is EMPTY until a thread is picked), so
   the send creates a brand-new UUID thread; the seed thread and its history
   are bypassed and no handoff occurs. The seed is reachable only via the
   Threads dialog. User sees: an empty conversation under a new title instead
   of the fixture thread continuing. Fix: give the demo startup an initial
   thread — e.g. `createController` accepts an optional initial thread id
   passed by the demo branch of `defaultLaunch` (`main.tsx:258-259`), or the
   controller selects the sole listed thread when none is loaded.
2. **B67 — scenes trigger on mere mentions.** Repro: send
   `Please summarize the quota policy for this repo` (or `Explain the approval
   process…`). Actual (`demo.ts:639-640`, `includes`): quota → run `failed`
   with `usage_limit`, Codex pinned at 100% weekly; approval → a pending
   request blocks the turn. User sees a normal question fail/stall. Fix:
   trigger only when the trimmed, case-folded text equals `quota demo` /
   `approval demo` (the phrases HELP_TEXT documents).
3. **B68 — queue runs at once, out of order.** Repro: `approval demo`, then a
   second message with `queue_after_active` (the controller's "Queue after
   this turn", `controller.ts:385`). Actual (`demo.ts` ignores
   `dispatchMode`): the queued message completes immediately while run 2
   still waits; when the approval is answered its reply lands *after* the
   queued reply. User sees answers in the wrong order. Fix: when a run is
   active/waiting and mode is `queue_after_active`, store the message FIFO
   without a run and drain it when the active run finishes
   (`resolvePending`/`interruptRun`); the demo already advertises
   `supportsQueuedMessages: true` (`demo.ts:83`).
4. **B71 — second approval orphans the first.** Repro: `approval demo` twice.
   Actual: single `st.pending` pointer overwritten (`demo.ts:723`); the first
   request stays `pending` in the projection forever, the shell shows only the
   second, answering the first throws `demo: request … is not pending`
   (`demo.ts:745`) even though it is. User sees a phantom `:requests` entry
   that can never be answered. Fix: keep a pending queue (shell shows the
   oldest; any pending id answerable), or refuse/queue the second approval
   dispatch while one is pending.
5. **B73 — provider.switch double-hands-off.** Repro: `provider.switch` to
   Claude on the seed thread, then send to Claude. Actual: the switch stamps
   a handoff on the previous completed Codex run (`demo.ts:951-954`,
   `run.contextHandoffId` set on run 1, `contextHandoffs.targetRunId` = old
   run); the send adds a second handoff whose summary reads
   `Claude (…) -> Claude (…)`. User sees two handoff lines, one nonsensical.
   Fix: switch only changes selection; derive the eventual handoff endpoints
   from the *last run's* selection in both `needsDemoHandoff` and
   `applyHandoff` (currently `applyHandoff` reads `st.thread.modelSelection`,
   already switched).
6. **B72 — unknown runId interrupts the latest run.** Repro: `approval demo`,
   then `run.interrupt` with `run:bogus`. Actual (`demo.ts:774` fallback):
   the pending approval is cancelled. User sees a turn stopped by a command
   that named a different (nonexistent) run. Fix: fallback to the last run
   only when `runId === undefined` (the internal `thread.stop` path); an
   explicit unknown id should throw or no-op.
7. **B76 — interrupting a terminal run rewrites it.** Repro: `quota demo`
   (run `failed`), then interrupt that run (or `thread.stop`). Actual
   (`demo.ts:775` only guards `completed`): status becomes `interrupted` and
   an interrupt item is appended; interrupting an already-interrupted run
   appends another item. User sees a limit failure reclassified as a manual
   stop. Fix: no-op for every terminal status (`completed|failed|interrupted`).
8. **B75 — duplicate turn-item ordinals.** Repro: `approval demo`; items 6
   and 7 (command_execution, approval_request) both carry `ordinal: 6`
   (`demo.ts:692-707` builds both via `baseItem` before pushing). User sees
   nothing directly (positions are by index), but any consumer ordering by
   `ordinal` sees a tie and a gap. Fix: push the command item before creating
   the approval item, or assign ordinals at push time.
9. **I-entry-23 — dismiss skips validation.** Repro:
   `thread.user-input.dismiss` with `threadId: "thread:nope"`. Actual
   (`demo.ts:913-915`): resolves and emits; every sibling command throws via
   `getThread`. User sees nothing (silent success), but the contract that
   bogus commands are refused is broken exactly where the UI uses dismiss to
   leave a request pending. Fix: `getThread(command.threadId)` in that case
   (and validate the request belongs to the thread).
10. **I-entry-22 — a throwing listener breaks dispatch.** Repro: subscribe a
    listener that throws, then dispatch any message. Actual (`demo.ts:840`):
    dispatch rejects with the listener's error *after* the state change was
    applied; listeners registered later are never notified; `subscribe`
    itself throws on the immediate snapshot and the thrower stays registered,
    poisoning every later emit. User (via controller) sees
    "Send failed… nothing was resent" while the message actually landed —
    and a retry would duplicate it. Fix: wrap each listener call in
    try/catch (continue to the rest) in `emit` and in `subscribe`'s immediate
    delivery.
11. **I-entry-9 — stderr printed inside the alternate screen.** Repro:
    `waitUntilExit` rejects. Actual (`main.tsx:393` before `:403`): the error
    line is written while Ink's alternate screen is still mounted, then
    teardown unmounts and the summary prints. User sees the error smeared
    into the last frame instead of after exit. Fix: collect the message/code
    in the catch and print it in the `finally` after `teardownStack`, next
    to the summary.
12. **I-entry-12 — teardown unbounded; signals during it do nothing.**
    Repro: quit with `engine.close()` never resolving; emit SIGINT, SIGTERM,
    SIGHUP. Actual (`main.tsx:306-314` awaits each step; handlers remain but
    `settle` already fired): `runMain` never returns, `host.close()` is never
    reached, repeated Ctrl+C does nothing — the owned T3 server is orphaned
    and the user must kill the window. Fix: bound each teardown step with a
    timeout race and continue to the next step regardless; optionally let a
    second signal during teardown force the remaining steps (always
    attempting `host.close()`).
13. **I-entry-14 — concurrent teardown resolves early.** Repro: two
    overlapping `teardownStack(stack, guard)` calls with a gated step.
    Actual (`main.tsx:303-305` flips `guard.done` first): the second call
    resolves immediately. Any caller awaiting it proceeds believing the
    server stopped. Fix: store the in-flight promise on the guard and return
    it to duplicate callers.
14. **B74 — duplicate `thread.create` destroys history.** Repro: create
    `thread:dup`, send a message, create `thread:dup` again. Actual
    (`demo.ts:880` `threads.set` unconditionally): resolves, history gone,
    thread reset empty on the new harness. No UI path reaches this
    (controller mints UUIDs), but the engine contract silently loses data.
    Fix: throw if the id already exists.

### Controls in error output (I-entry-10)

15. Repros, all verified: (a) launch throws
    `Error("boom \u001b[31mred\u0007bell\u202espun")` → stderr line keeps ESC,
    BEL, U+202E (`firstLine`, `main.tsx:221`). (b) Project path containing
    ESC → printed raw (`main.tsx:343`). (c) A launch notice containing
    U+FEFF → kept (`main.tsx:363` uses `sanitizeControlText` only, which does
    not strip U+FEFF; `cleanSingleLine` would). User sees terminal escape
    injection from untrusted paths/messages. Fix: pass all three through
    `cleanSingleLine` (sanitize + control strip + bound), as `UsageError`
    already does. The single-line/no-stack half of the output contract holds
    (I-entry-11); only the character set leaks. No token redaction was
    asserted: error text echoing a user-typed flag/path is the documented
    behaviour of the summary lines, control characters are the defect.

## Not covered

- **Live `defaultLaunch` wiring failures** (e.g. `ink.render` throwing after
  host+engine creation would leak both, `main.tsx:286-295` has no try):
  `defaultLaunch` is not exported and needs a TTY to reach; noted from
  reading, not tested. Same for the abort-during-imports demo flash.
- **TTY/Ink rendering**: no PTY harness; alt-screen behaviour is tested via
  event ordering with fake stacks, not real frames. B66 composes
  demo+controller (the exact `defaultLaunch` steps minus Ink); a fix placed
  only inside `defaultLaunch` would leave B66 todo-red until the test is
  pointed at the real launch.
- **File-symlink entry** (final component): `EPERM` on this host even for
  the probe; junction/directory links and the bundle through them are
  covered (B69, B43). A hardlinked copy of the bundle outside its package
  fails loudly on external-dependency resolution — different symptom, not
  the silent-exit bug, and not a supported invocation.
- **Signals before handler registration** (during the project check,
  `main.tsx:340-358`): default termination; nothing to restore yet.
- **`--help` precedence**: observed that usage errors win over help
  (`--help --bogus` → exit 2). The docs don't specify precedence, so only
  the no-launch/no-touch half is asserted (I-entry-3).
- **Argv beyond length 4 / exotic token contents** in the exhaustive parse
  test; B44 samples those.
- **Demo timestamps across a minute boundary**: `createDemo` floors to the
  minute (`demo.ts:178`), so byte-identical snapshots across runs are only
  claimed semantically (I-entry-16 excludes timestamps).
- **Engine-level validation the Relay layers already guard** — empty-text
  dispatch, duplicate `messageId` redispatch, and sending on an archived
  thread are all accepted by `createDemo` when probed directly. Left
  unasserted: `turns.command` rejects empty text and the controller never
  offers archived threads, and the upstream server contract for these was
  not established here. Candidates for a future demo-contract round.
- **Real T3 engine differential**: expectations come from README/HELP_TEXT,
  `api.ts`, and the controller/turns mappings; no live server was started.

## Mutants

All caught, none survived (each run: unmodified copy passes first, then the
mutant fails the named test). Mutation files were kept outside the checkout
in a temp folder (`entry-mutants/m1…m8`).

- m1 drop `--demo`+`--start` conflict → caught by I-entry-1.
- m2 swap engine/host close order → caught by I-entry-6.
- m3 summary bound 200→2000 → caught by I-entry-18.
- m4 ignore `--help` → caught by I-entry-3.
- m5 leak signal listeners after normal exit → caught by I-entry-6.
- m6 allow a second answer per approval → caught by B70.
- m7 demo imports `node:net` → caught by I-entry-15.
- m8 `shell.latestRunId = null` → caught by I-entry-17.

Not every passing test has a dedicated mutant; rows without one above rest
on their stated enumeration only.

After the fixes: no time limit on a step → caught by I-entry-12; a second teardown call returning early → caught by
I-entry-14; demo not opening its seed thread → caught by B66.
