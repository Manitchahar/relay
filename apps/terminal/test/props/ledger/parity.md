# Parity — implicit invariants Relay inherits from T3

Area: Relay's mapping of T3 contracts/client-runtime rules in `src/turns.ts`, `src/controller.ts`,
`src/t3/connect.ts`, `src/t3/reducers.ts`, against the pinned T3 sources in `.t3src/packages`
(`client-runtime`, `contracts`, `shared`). Evidence is in `test/props/parity.invariants.test.ts`:
every oracle below is T3's real exported function called in the test (differential), not a
hand-copied model. Rules already owned by the turns/controller/connection ledgers are not
repeated (noted where the boundary lies). Every rule has a caught mutant: `node scripts/mutants.mjs I-parity`.

**After this report:** rules 7 to 14 are fixed, mostly by calling T3's own function instead of a copy of its rule
(`threadCanSteer`, `sortThreads`, `deriveThreadQueueWorkflowState`). The descriptions and line numbers below are of the
code as it was. I-parity-15 is a deliberate difference. I-parity-16 was found while fixing I-parity-9.

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-parity-12 | An approval card previews the latest turn item for its request, as T3's `derivePendingThreadRequests` selects it. | `turns.ts` `requests` `itemOf` (539–540) | FIXED | `I-parity-12` (vs real `derivePendingThreadRequests`); mutant n/a (todo). |
| I-parity-10 | A thread T3 will not send on (archived or deleted) cannot be sent on in Relay. | `controller.ts` `submit` (401–464); `turns.ts` `describe` exposes no archived/deleted field | FIXED | `I-parity-10` (vs real `deriveThreadQueueWorkflowState.canSendNow`); real controller + demo projection. |
| I-parity-9 | Stopping a turn holds the queue, as T3's `interruptThreadTurn` sends it. | `turns.ts` `command` interrupt (133–134) | FIXED | `I-parity-9` (expected shape from `operations/commands.ts:1075-1081` and its test (878–883). |
| I-parity-7 | Steering is offered before the provider session attaches, resolved through the thread's attached provider thread. | `turns.ts` `capabilities` (657–662), `steerable` (668–676); `controller.ts` steer item (440) | FIXED | `I-parity-7` (vs real `threadCanSteer`); two shapes: no session, attached-via-thread. |
| I-parity-8 | Steering during compaction is offered when the provider declares `activeSteeringDuringCompaction` and the run is not an explicit `/compact`. | `turns.ts` `steerable` compaction guard (672–674) | FIXED | `I-parity-8` (vs real `threadCanSteer`/`compactionBlocksSteering`). |
| I-parity-14 | A provider with `modelsRetained: true` keeps offering its models (contract: "pickers keep offering `models`"). | `turns.ts` `usable` (275–279), `harnesses` (294–299) | FIXED | `I-parity-14` (contract `server.ts:321-322`. |
| I-parity-11 | The pending-request set is exactly the set T3 presents: no `auth_refresh`/`dynamic_tool_call` approvals, no item-less `user_input`. | `turns.ts` `requests` (537–654); `controller.ts` `openRequest` (255–262) | FIXED | `I-parity-11` (vs real `derivePendingThreadRequests`); command-kind control passes. |
| I-parity-15 | A new thread asks before acting, even where T3 would start it with full access. | `turns.ts` `command` create | TESTED | Deliberate difference. The decoded settings do not say whether the user chose full access or it is only T3's default, so Relay keeps the safer start. |
| I-parity-16 | A queued message is always in sight, once, below the transcript, in running order, and says when it is on hold after Stop. | `turns.ts` `queuedLines`, `lines` | FIXED | 18 combinations of hold, order and transcript, plus the demo from queue to Stop to the next message. The shipped T3 0.1.15 server releases held messages when the user sends the next one, so holding needs no extra command. |
| I-parity-13 | The thread list follows T3's default `updated_at` order: latest user-authored message time, ties by descending id. | `turns.ts` `recency` (692), `listed` (695–698) | FIXED | `I-parity-13` (vs real `sortThreads`); agent-posted and tie cases both fail. |
| I-parity-1 | `activeRunId` names the last run in T3's activity status set — and no run for any other or unknown status. | `turns.ts` `ACTIVE` (154), `describe` (725) | PROVED | All 10 contract statuses alone/behind/ahead of a running run + 1 unknown (31 cases) vs real `resolveActiveThreadRun`; mutant `I-parity-1-active-drops-waiting` caught. Argument below. |
| I-parity-2 | Relay's shell snapshot after a stream item equals T3's `applyShellStreamEvent` snapshot. | `src/t3/reducers.ts` `applyShellStreamItem` (237–368) | BOUNDED | Enumerated items (kinds × locations × present/missing × fresh/stale sequence, 24 items) vs real `applyShellStreamEvent`; mutant `I-parity-2-shell-stale-sequence` caught. |
| I-parity-3 | With the turn's own live session attached, Relay `canSteer` is T3's steering-capability formula. | `turns.ts` `steerable` (675) | BOUNDED | All 8 steering-flag combinations vs real `threadCanSteer`; mutant `I-parity-3-steer-restart-clause` caught. |
| I-parity-4 | `start`/`queue` map to `start_immediately`/`queue_after_active`, and a steer delivery never steers a native slash command. | `turns.ts` `command` send (110–132) | BOUNDED | 13 texts classified by T3's real `isSlashCommand` + start/queue mapping vs `commands.test.ts:307-313`; mutant `I-parity-4-slash-steered` caught. |
| I-parity-5 | A kind-matching approval is decidable exactly when T3 presents it with a live capability. | `turns.ts` `DECIDABLE` (445–446), `requests` (604) | BOUNDED | 5 kinds × 3 capabilities × item present/absent (30 cases) vs real `derivePendingThreadRequests`; mutant `I-parity-5-permission-undecidable` caught. Mismatch shapes owned by I-turns-6/7. |
| I-parity-6 | A harness is `limited` exactly when T3's `exhaustedUsageWindow` blocks every model it offers; limits never shrink the catalog. | `turns.ts` `blocking` (221–229), `limitState` (232–247) | BOUNDED | 8 window scenarios (none/99%/100% all/one/other/reset-passed/no-reset/split) vs real `exhaustedUsageWindow` per model; mutant `I-parity-6-any-model-limited` caught. |

## Written argument for PROVED (I-parity-1)

Relay's `activeRunId` is `runs.findLast(r => ACTIVE.has(r.status))` (`turns.ts:725`); T3's
`resolveActiveThreadRun` is the same expression over its own set (`threadWorkflows.ts:20, 50-52`).
The result depends only on each run's status membership and array order. The test enumerates all
10 contract statuses (`orchestrationV2.ts:794-805`) in the only positions that can change a
`findLast` outcome — alone, before a running run, after a running run — plus one unknown string
representing every other string (both sides take the `Set.has` false branch; the contract decoder
rejects unknown literals before either sees them, so this is defence in depth). For arrays longer
than two, the last matching run is still determined by the suffix, which the behind/ahead cases
cover. 31 cases, all against the real `resolveActiveThreadRun`.

## Bounds for BOUNDED rows

- **I-parity-2:** one representative payload per branch (title change, patch, removal); field-level
  patch contents, enrichment snapshots and the Relay-only `synchronized`/`needsSnapshot` wrapper
  fields are outside the comparison (the wrapper is I-connection-4/5's subject). Payloads are
  demo-shell spreads; equality is on sequence/thread/archived/project data.
- **I-parity-3:** the attached-session subspace only: session found through the run's own provider
  thread, status `running`, no compaction or interrupt-request items. Session-resolution and
  compaction divergences are I-parity-7/8.
- **I-parity-4:** 13 texts; classifications come from T3's real `isSlashCommand`, so the text
  space is partitioned by the same predicate T3 uses. Attachment-bearing steers are not covered
  (Relay sends no attachments).
- **I-parity-5:** items (when present) are kind-matching `approval_request`s; the
  kind/item-mismatch shapes are excluded by construction and owned by I-turns-6/7.
- **I-parity-6:** the demo Codex provider (2 models, codex driver rules in
  `exhaustedUsageWindow`); other drivers' window rules are T3 code both sides call, but only the
  codex-shaped scenarios are enumerated here (B37 covers more driver shapes).

## Counterexamples (shortest inputs we found)

### 1. I-parity-12 — approval card previews the stale duplicate item

- T3 proof: `derivePendingThreadRequests` finds the approval item with `findLast`
  (`packages/client-runtime/src/state/threadRequests.ts:526-528`).
- Reproduction: one pending `command` request `req-1` (live), two `approval_request` items with
  `requestId:"req-1"`, prompts `"FIRST-PROMPT"` then `"SECOND-PROMPT"`. T3 detail is
  `SECOND-PROMPT`; Relay's card detail is `FIRST-PROMPT` — Relay takes the first item carrying
  the id, of any type (`turns.ts:539-540`).
- User sees: an Allow/Decline card previewing an earlier prompt than the request T3 describes —
  approving against stale text.
- Smallest fix: in `itemOf`, search the typed item T3 searches (`approval_request` for approval
  kinds, `user_input_request` for `user_input`) with `findLast`.

### 2. I-parity-10 — sends dispatch on archived/deleted threads

- T3 proof: `deriveThreadQueueWorkflowState.canSendNow` requires `archivedAt == null &&
  deletedAt == null` (`packages/client-runtime/src/state/threadWorkflows.ts:230-233`).
- Reproduction: demo projection with `thread.archivedAt` set (likewise `deletedAt`), no runs;
  open it in Relay (real `turns.describe` + controller, fake engine), type `hello`, Enter. Relay
  dispatches `message.dispatch`; T3 `canSendNow` is `false` (the unarchived control agrees:
  `true`/dispatched).
- User sees: Relay offers and attempts a send T3's composer refuses; the failure only surfaces
  as a generic late `Send failed: …` notice after typing.
- Smallest fix: carry archived/deleted on `Data` in `describe` and refuse in `submit` with a
  "thread archived/deleted" notice (stop also needs no change: no run can be active).

### 3. I-parity-9 — Stop does not hold the queue

- T3 proof: `interruptThreadTurn` dispatching `run.interrupt` with `holdQueue: true`
  (`packages/client-runtime/src/operations/commands.ts:1075-1081`); its test expects exactly
  that shape (`commands.test.ts:878-883`).
- Reproduction: Relay `command({type:"interrupt", threadId:"t1", runId:"run-1"})` has no
  `holdQueue` field (`turns.ts:133-134`).
- User sees: queue a follow-up, press Stop — in T3 the follow-up stays held (`queueHeld`) until
  resumed; from Relay it can be promoted and run immediately after the interrupt, i.e. work
  starts right after the user said stop.
- Smallest fix: add `holdQueue: true` to Relay's interrupt command (and, to make held queues
  usable, surface held runs + `queue.resume` later; holding is still strictly closer to Stop's
  meaning than auto-promoting).

### 4. I-parity-7 — no steer offered before the session attaches

- T3 proof: `threadCanSteer` treats unknown capabilities as steerable — "A steer submitted
  before the session attaches can wait for its provider turn" (`threadWorkflows.ts:136-138`),
  resolving the session via `resolveThreadProviderSession` (77–99); its test case "session
  still attaching" expects `true` (`threadWorkflows.test.ts:38`).
- Reproduction (a): running run, `providerThreadId:null`, no provider threads/sessions. T3
  `true`, Relay `false`. (b): run has no provider thread, but the thread's
  `activeProviderThreadId` names a steering-capable session while the instance's latest session
  cannot steer. T3 `true`, Relay `false` (Relay only looks through the run's own provider thread,
  then the instance's latest session, `turns.ts:657-662`).
- User sees: during turn startup there is no "Steer current turn" item — only Queue — so a
  correction waits for the whole turn instead of landing in it.
- Smallest fix: mirror `resolveThreadProviderSession` (attached provider thread of the active
  run, else the thread's active provider thread, else latest live session) and treat absent
  capabilities as steerable when nothing blocks it.

### 5. I-parity-8 — no steer during provider-supported compaction

- T3 proof: `compactionBlocksSteering` returns false when compaction is running but the provider
  declares `activeSteeringDuringCompaction` and the run's message is not an explicit `/compact`
  (`packages/client-runtime/src/state/composerDispatch.ts:24-46`); `threadCanSteer` uses it
  (threadWorkflows.ts:140–146).
- Reproduction: live session with `supportsActiveSteering:true,
  activeSteeringDuringCompaction:true`, a `running` compaction item on the run, plain user
  message. T3 `true`, Relay `false` (any running compaction blocks, `turns.ts:672-674`). The
  `/compact` control agrees (`false` both).
- User sees: through a long automatic compaction Relay offers only Queue although the provider
  accepts steers during compaction.
- Smallest fix: apply T3's rule — block only on explicit `/compact` activity, or on running
  compaction when `activeSteeringDuringCompaction` is not true.

### 6. I-parity-14 — retained models vanish after one failed provider check

- T3 proof: contract field comment — `modelsRetained` is "Set for the one failed check that
  follows a ready one: pickers keep offering `models`" (`packages/contracts/src/server.ts:321-322`).
- Reproduction: demo Codex provider with `status:"error"`, `modelsRetained:true`, catalog of 2.
  Relay harness offers 0 models (its `usable()` requires ready|warning, `turns.ts:275-279`).
- User sees: after a single failed provider check the harness disappears from Tab/`/model`
  (and sends on it block as "not ready") although T3 keeps offering its models for that check.
- Smallest fix: in `usable`, also accept `status:"error"` when `modelsRetained === true`.

### 7. I-parity-11 — phantom pending requests T3 never presents

- T3 proof: `derivePendingThreadRequests` skips `auth_refresh` and `dynamic_tool_call` requests
  (`threadRequests.ts:525`) and a `user_input` request with no matching item (503–508).
- Reproduction: one pending live request of each kind. Relay cards: `auth_refresh` ("wants to
  sign in", view-only), `dynamic_tool_call` ("wants to use a tool", view-only), item-less
  `user_input` ("asks a question", empty detail). T3 presents none of them; the `command`
  control agrees on both sides.
- User sees: a stuck "1 request" status and a view-only card whose instruction is "Answer this
  in the owning T3 client" — where T3 presents nothing to answer either; the count clears only
  when the server resolves it.
- Smallest fix: in `requests()`, drop `auth_refresh`/`dynamic_tool_call` kinds and item-less
  `user_input` requests from the card list (their turn items still render as transcript lines
  where they have them), matching `derivePendingThreadRequests`.

### 8. I-parity-15 — new threads ignore the configured default runtime mode

- T3 proof: `ServerSettings.defaultRuntimeMode` decodes to `DEFAULT_RUNTIME_MODE`
  (`"full-access"`, `packages/contracts/src/settings.ts:1521-1522`;
  `packages/contracts/src/providerPolicy.ts:32`), projects may override it
  (`settings.ts:1284`), and `createThread` sends the resolved `runtimeMode`
  (`operations/commands.ts:552-568`).
- Reproduction: Relay `command({type:"create", …})` always sends
  `runtimeMode:"approval-required"` (`turns.ts:106`); the create mutation has no runtime-mode
  input (`api.ts:52`), so neither the server default nor a project override can take effect.
- User sees: threads created in Relay prompt for approval on every action even when the user
  configured `full-access` (or `auto`) as their default in T3. Relay's in-code comment calls the
  safer default deliberate; it is still a settings-parity break, ranked here by that tension.
- Smallest fix: resolve the mode like `defaultSelection` resolves the model (project override →
  settings → `DEFAULT_RUNTIME_MODE`) and pass it through the create mutation.

### 9. I-parity-13 — thread list order differs from T3's `updated_at` order

- T3 proof: `sortThreads` with the default `updated_at` order keys threads by
  `getLatestUserMessageTimestamp` — latest *user-authored* message time, falling back through
  `createdAt`/`updatedAt` — with ties broken by descending id
  (`packages/client-runtime/src/state/threadSort.ts:90-164`; default at
  `packages/contracts/src/settings.ts:96-98`).
- Reproduction: (a) thread A with an agent-posted user-role message at Dec 10 but
  `latestUserAuthoredMessageAt` Dec 1, thread B authored Dec 5: T3 `[B, A]`, Relay `[A, B]`
  (Relay keys on `latestUserMessageAt`, `turns.ts:692`). (b) identical timestamps, ids
  `thread-a`/`thread-b` in that shell order: T3 `[thread-b, thread-a]`, Relay keeps input order.
- User sees: the picker order differs from T3's sidebar — a thread bumps to the top in Relay
  when the agent posts in the user role, and equal-time threads swap places between clients.
- Smallest fix: key `recency` by `latestUserAuthoredMessageAt ?? createdAt ?? updatedAt` when
  the authored field is present (else T3's fallback chain), and break ties by descending id.

## Not covered, and why

- **Server-side command policy.** The server application is not in the pinned `.t3src` (packages
  only), so "the server rejects X" claims rest on client-runtime's canonical builders and gates
  (`interruptThreadTurn`, `commands.test.ts` shapes, `canSendNow`), not on server code. Relay's
  schema-valid `steer_active` dispatch mode has no client-runtime builder to diff against; only
  the slash-never-steers rule (I-parity-4) is claimed.
- **Web/desktop picker code** is likewise not shipped. I-parity-14 rests on the contract's own
  picker sentence. Sub-provider grouping was investigated and **not** claimed:
  `groupModelsBySubProvider` (`client-runtime/src/providerSubProviders.ts`) returns a signed-out
  sub-provider's models regardless of `unavailableReason`, and no caller in the pinned packages
  filters them, so whether T3's picker hides them cannot be established here. Relay ignores
  `subProviders`, `supportedRuntimeModes`, `supportsTextGeneration` and per-model `isLegacy`
  entirely; no pinned client-runtime usage was found to claim against.
- **Config-stream differential.** T3's `applyServerConfigProjection` is not exported from the
  client-runtime package (only used inside `state/server.ts`), so a real-code differential is
  not importable. Its one data-level extra over Relay — holding previous
  `slashCommands`/`skills` across catalog digests (`withHeldProviderCatalogs`) — touches fields
  Relay never reads outside the demo fixture (grep: only `src/demo.ts` literals), so no
  Relay-visible divergence was claimable. Relay-internal config behaviour is I-connection-17/18.
- **`waiting`-run interrupt semantics.** `deriveThreadStructureRuntime.activeRunId` excludes
  `waiting` (interruptible-only, `threadExecution.ts:533-534`) while `interruptThreadTurn`'s
  fallback search includes it (`commands.ts:1036-1042`) — T3's own signals conflict, so Relay's
  treating `waiting` as active (I-parity-1, matching `resolveActiveThreadRun`) is not claimed
  either way.
- **Pinned/settled thread sections and order keys** (`threadOrder.ts`, `sortActiveThreadsByOrderKey`):
  Relay's picker is a flat list by design; only the default `updated_at` key and tiebreak are
  claimed (I-parity-13).
- **Rollback, queue promotion/resume, manual continuation:** Relay has no surface for
  `checkpoint.rollback`, `queued-message.promote-to-steer`, `queue.resume` or resume-after-interrupt;
  absence of a feature is not claimed as a parity break. Display of rolled-back turns is owned by
  I-turns-26. Only the interrupt shape that interacts with the queue is claimed (I-parity-9).
- **Answering user input / approval options beyond accept/decline:** settled design in
  I-turns-18 (respond is accept/decline only, by type) and I-turns-22 (unanswerable items are
  view-only). Not re-claimed; only the *presentation set* divergence (I-parity-11) is new.
- **Same-group instance-switch confirmation:** Relay deliberately confirms instance changes even
  when T3 needs no context handoff (`turns.ts:167-177` comment); baseline parity is I-turns-20.
- **Connect-level behaviour** (sockets, backoff, resync): owned by the connection ledger; the
  only connect-adjacent parity rule here is the shell reducer data (I-parity-2), whose thread
  reducer Relay already delegates to T3 (`reduceThreadStreamItem`).
