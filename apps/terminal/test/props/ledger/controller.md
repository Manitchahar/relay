# Controller invariants (`src/controller.ts`)

**After this report:** all nine counterexamples are fixed and their tests pass; the descriptions below are of the code as
it was. Two corrections. *I-controller-6*: blocking every model of a limited harness would have been wrong, because T3's
limits can cover one model only (`modelIds`); the status line was the part that lied, and the test now checks that status
and send agree for every combination. *I-controller-10* also happened without a dialog: text typed before the project
list arrived was lost when it did (rare at startup, where the UI only appears once connected), which I-controller-10b checks over every order of connection events (up to two before and two after).
*I-controller-9*: text typed for the new chat before leaving still follows it, and a failed message is always put back, above
a newer one if there is one; I-controller-9b checks every order of up to five events. The older models of B8 and B12 had the
bugs of I-controller-14 and I-controller-9 written into them as expected behaviour and were corrected.

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-controller-4 | Confirming `"Turn running"` blocks if `needsHandoff` flips from `false` to `true` while the dialog is open. | `src/controller.ts` `submit` / `still` (`L369-380`, `L387`) | FIXED | `I-controller-4` (`{ todo }`); 7-step trace with `realTurns.needsHandoff` |
| I-controller-5 | Any unchanged confirm dialog opened by `submit()` is accepted by `still()`. | `src/controller.ts` `submit` / `still` (`L365`, `L379`) | FIXED | `I-controller-5` (`{ todo }`); 5-step trace on custom/legacy model |
| I-controller-6 | A usage-limited thread blocks all models on that limited harness, not only the last model used. | `src/controller.ts` `limitStatus` / `submit` (`L115`, `L368`) | FIXED | `I-controller-6` (`{ todo }`); 7-step trace switching model via `/model` |
| I-controller-7 | `/model` obeys the same `inflight` / `activeRunId` harness lock as `Tab` (`cycle`). | `src/controller.ts` `openModels` / `send` / `cycle` (`L196-206`, `L333`, `L413`) | FIXED | `I-controller-7` (`{ todo }`); 5-step trace switching model during `create` |
| I-controller-9 | Returning to `new:<project>` while `create` is in flight keeps the new draft and never loses a failed send. | `src/controller.ts` `send` (`L331-345`) | FIXED | `I-controller-9` (`{ todo }`); 8-step trace `new -> submit -> t1 -> new -> draft -> settle` |
| I-controller-10 | Typing a draft before selecting the initial project preserves it once a project is chosen. | `src/controller.ts` `key` / `setProject` / `submit` (`L91`, `L168-176`, `L358`) | FIXED | `I-controller-10` (`{ todo }`); 6-step trace on unmatched `cwd` |
| I-controller-12 | Armed Esc stop clears its warning and disarms when the run ends, disconnects, or idle `stop()` sees no run. | `src/controller.ts` `pressStop` / `stop` / `onSnapshot` (`L292-311`, `L450`) | FIXED | `I-controller-12` (`{ todo }`); 6-step trace across disconnect and reconnect |
| I-controller-14 | A late `interrupt` failure from an earlier thread never wipes a newer `stopping` state or leaks its error notice. | `src/controller.ts` `stop` (`L312-316`) | FIXED | `I-controller-14` (`{ todo }`); 10-step trace across `t1` -> `t2` |
| I-controller-20 | Re-entrant `dispose()` inside a `subscribe` listener stops remaining listeners in the same `notify()`. | `src/controller.ts` `notify` / `dispose` (`L154-158`, `L471`) | FIXED | `I-controller-20` (`{ todo }`); 2-listener re-entrant `dispose()` trace |
| I-controller-1 | All public methods are safe before `ready` and after `dispose()`, never dispatch off-ready or after `dispose()`, and freeze `getView()` identity after `dispose()`. | `src/controller.ts` `createController`, `act`, `dispatch`, `notify`, `dispose` (`L154-158`, `L259-262`, `L420-472`) | PROVED | `I-controller-1`; `explore` (`360` states, `3,096` steps, depth `8`, `closed: true`); catches `m01-act-after-dispose.mjs` |
| I-controller-2 | `View` isolates every per-thread field (`lines`, `pending`, `mode`, `busy`, `status`, unguessed `selected`/`model`) whenever `data.threadId !== threadId` or `describe()` throws. | `src/controller.ts` `current`, `selection`, `build`, `onSnapshot` (`L97-152`, `L448-449`) | PROVED | `I-controller-2`; `explore` (`117` states, `753` steps, depth `10`, `closed: true`); catches `m02-current-unscoped.mjs` The harness list, including an account's usage limit in `status`, is shared by all chats on purpose. |
| I-controller-3 | Direct `submit()` sends the exact `view.draft`, `view.selected`, `view.model`, `delivery: "start"`, and `threadId`/`projectId`, never sending while disconnected/loading/recovering/unready. | `src/controller.ts` `submit`, `send`, `build` (`L319-408`) | BOUNDED | `I-controller-3`; `asyncExplore` (`558` states, `4,720` steps, depth `15`, `closed: true`); catches `m03-send-wrong-delivery.mjs` |
| I-controller-8 | Chats and projects with identical titles and identical drafts keep separate `draftKey`, drafts, and selections across edits, cycles, `:usage`, and sends. | `src/controller.ts` `key`, `drafts`, `selections`, `send` (`L91`, `L332-341`, `L435`) | BOUNDED | `I-controller-8`; `asyncExplore` chats (`144` states, `1,008` steps, depth `8`, `closed: true`) + `explore` projects (`32` states, `160` steps, depth `6`, `closed: true`); catches `m08-draft-key-title.mjs` |
| I-controller-11 | At most one non-`interrupt` mutation is in flight, failed mutations never auto-retry, and `interrupt` remains usable while `inflight`. | `src/controller.ts` `mutate`, `send`, `respond`, `stop` (`L264-287`, `L307-346`) | PROVED | `I-controller-11`; `asyncExplore` (`672` states, `6,880` steps, depth `9`, `closed: true`) + 3 whitespace checks; catches `m11-mutate-inflight.mjs` |
| I-controller-13 | While connected on the same run, armed Esc interrupts only on a second `stop` within `1499 ms`, disarms at `1500 ms` or on any non-`stop` intent, and `:stop` interrupts immediately. | `src/controller.ts` `pressStop`, `stop`, `disarm`, `act` (`L289-317`, `L423`) | PROVED | `I-controller-13`; `explore` with `mock.timers` (`16` states, `104` steps, depth `4`, `closed: true`); catches `m13-no-disarm-act.mjs` |
| I-controller-15 | Armed `"Switch harness?"` and `"Turn running"` dialogs block dispatch on draft edits, disconnects, thread mismatches, recovery, limit changes, server selection changes, lost readiness, new/changed runs, or lost `canSteer`. | `src/controller.ts` `submit`, `still` (`L373-406`) | BOUNDED | `I-controller-15`; `explore` (`32` states, `69` steps, depth `3`, `closed: true`); catches `m15-skip-still.mjs` |
| I-controller-16 | `respond()` never dispatches for absent, view-only, wrong-thread, or already-answered requests, and `openRequests()` routes picker vs direct decision by decidable count. | `src/controller.ts` `openRequests`, `openRequest`, `respond` (`L208-224`, `L278-287`) | PROVED | `I-controller-16`; `explore` (`128` states, `791` steps, depth `9`, `closed: true`); catches `m16-drop-candecide.mjs` |
| I-controller-17 | The `responded` guard survives disconnects, `describe()` errors, thread switches, and other-thread updates, clearing only when the owning thread omits the request or RPC rejects. | `src/controller.ts` `responded`, `respond`, `onSnapshot` (`L283-286`, `L451-454`) | BOUNDED | `I-controller-17`; `asyncExplore` (`54` states, `540` steps, depth `4`, `closed: true`); catches `m17-responded-any-thread.mjs` |
| I-controller-18 | `snapshot.error` always surfaces in `view.status`, `describe()` throws fall back to `EMPTY` with `Display error`, `onSnapshot` preserves existing notices, and every non-error `act` clears prior notices. | `src/controller.ts` `build`, `act`, `onSnapshot` (`L124-137`, `L422`, `L448-449`) | BOUNDED | `I-controller-18`; `explore` (`44` states, `440` steps, depth `4`, `closed: true`); catches `m18-hide-ready-error.mjs` |
| I-controller-19 | Startup project picker opens at most once (deferring behind an open modal), modals confine non-modal intents, unknown `choose` IDs close safely, and slash/trailing-slash `cwd` variants match projects. | `src/controller.ts` `norm`, `act`, `offerProject`, `openProjects` | PROVED / BOUNDED | `I-controller-19`; `explore` (`8` states, `62` steps, depth `3`, `closed: true`) + `words(["/", "\\"], 2)` (7 `cwd` forms); catches `m19-reopen-project-picker.mjs` |
| I-controller-18b | Sync `turns.command()` throws and async `dispatch()` rejections never leak unhandled rejections and sanitize error notices to one line (`<= 200` error chars). | `src/controller.ts` `message`, `dispatch`, `send` (`L67`, `L259-262`, `L343-345`) | BOUNDED | `I-controller-18b`; 3 error shapes (`short`, `multiline+secret`, `>200+secret`) x sync throw & async reject; catches `m18b-no-msg-sanitize.mjs` |
| I-controller-20b | Synchronous `onSnapshot` inside `engine.select()` sees the new `threadId`/`draftKey`, and non-disposing re-entrant `act()` preserves consistency. | `src/controller.ts` `setThread`, `notify`, `act` (`L154-167`, `L420-443`) | TESTED | `I-controller-20b`; scenario test with synchronous `selectHook` + re-entrant `draft` listener; catches `m20b-select-before-threadid.mjs` |

---

## Written arguments for `PROVED` invariants

All `PROVED` invariants instantiate and drive the real `createController(engine, cwd, turns)` implementation with `explore` (`model.ts`) or `asyncExplore` (same BFS algorithm awaiting microtask flushes for native Promises) until `closed === true`. Every `PROVED` argument below explains why the finite domain covers the reachable behavior of the invariant and why the BFS state key omits nothing that can alter a subsequent step or assertion.

- **I-controller-1**: Exhausts `{ connecting, ready, disconnected }` x `{ hasPayload }` x `{ active modal }` x `{ disposed }` across all 12 `Intent` kinds, `subscribe`/`unsubscribe`, `onQuit`/`unquit`, `switch("t1")`, `dispose`, and `tick(1500)`. Note `actions(s)` checks `connecting` exhaustively (where all intents and lifecycle methods are enabled), `ready` transitions to `drop`/`submit`/`quit`/`switch`/`dispose`, and `disposed` checks all post-dispose mutations including `switch("t1")` (`engine.select`). State key `[conn, hasPayload, disposed, modal, draft, notice, sub, quitSub, armed, project]` records every controller field modified by those actions (`projectId` is uniquely determined by `hasPayload` since `cwd` matches `p1`).
- **I-controller-2**: Enumerates `uiThread in { undefined, t1, t2 }`, `projThread in { undefined, t1, t2 }`, `conn in { ready, disconnected }`, `describeThrows in { false, true }`, plus rich projections (`activeRunId`, `requests`, `plan`, `recovery`, `limited`, `error`), `cycle`, `respond`, and `:stop`. State key `[uiThread, projThread, conn, projActive, projReqs, projPlan, projRec, projLim, projErr, describeThrows, explicitKeys, responded, stopping, inflight]` includes all projection and controller fields affecting `build()` and subsequent actions.
- **I-controller-3**: Enumerates `asyncExplore` over `{ uiThread: new:p1 | t1 | created, projThread: undefined | t1, conn: ready | disconnected, rec, codexReady, claudeReady, draft: "" | "hi", explicit selections, inflight, createEpochSame }` and settles `create`/`send` Promises (`ok | fail`). Notice `created` is a terminal state after confirming `send` carries `delivery: "start"` and exact `selection`/`text`, and the state key snapshots all drafts (`new:p1`, `t1`), all selections (`new:p1`, `t1`), `inflight` details, and `createEpochSame` so switching threads never collapses distinct internal maps.
- **I-controller-8**: Proves isolation across two identically titled chats (`t1`, `t2`, both `"same"`) using `asyncExplore` over `go`, `draft("same" | ":usage")`, `cycle`, `submit`, and `settle(ok | fail)` (`144` states, `closed: true`), and separately across two identically titled projects (`p1`, `p2`, both `"same"`) using `explore` (`32` states, `closed: true`). State keys record the full `drafts` and `selections` maps across every location plus `draftKey` and `inflightLoc`.
- **I-controller-11**: Enumerates `asyncExplore` over `{ new:p1, t1 }`, `draft in { "go", "/plan", ":unsupported" }`, `submit`, `respond`, `stop`, and settling any pending dispatch by index (`ok | fail`). State key `[uiThread, both drafts, inflightKind, createEpochSame, interruptPending, responded, stopping]` captures all controller mutation guards (`inflight`, `responded`, `stopping`, `epoch`, both drafts). Note: whitespace-only drafts are additionally checked directly (`""`, `"   "`, `"\n\t"`).
- **I-controller-13**: Enumerates `explore` with `mock.timers` over `run in { r1, r2 }`, `modal in { false, true }`, timer ticks `1499ms` and `+1ms`, non-stop intents (`draft`, `cycle`, `back`, `actions`), modal close, and `:stop`. Critically, `replay()` directly probes the controller's real armed status (`realArmed`) after capturing step observables so a broken disarm cannot hide behind an equal key. State key `[run, modal, armedAge, realArmed, stopping, noticeIsWarning]` covers all fields governing `pressStop()`, `stop()`, and timer expiry.
- **I-controller-15**: Enumerates both `"Switch harness?"` (`handoff`) and `"Turn running"` (`busy`) modals followed by every single-step stale mutation (`draftEdit`, `disconnect`, `projMismatch`, `recovery`, `limit`, `serverSel`, `dropHarness`, `startRun`, `changeRun`, `dropSteer`) and every confirm choice (`send`, `queue`, `steer`, `cancel`, `back`). State key `[modal, mutKind, canSteer, sentDelta > 0]` distinguishes every individual mutation kind so `confirm` is verified after each one. (Scope excludes the two `still()` gaps documented as counterexamples `I-controller-4` and `I-controller-5`, and assumes at most one mutation before confirm.)
- **I-controller-16**: Enumerates `ui in { t1, t2 }`, `proj in { t1, t2, undefined }`, `q1, q2 in { absent, decidable, viewonly }`, `requests`, picker selection, decision choice (`allow`, `decline`, `dismiss`), and `back`. State key `[ui, proj, q1, q2, modalTitle, modalKind, modalItems, responded, inflight, notice]` includes `responded`, `inflight`, and open dialog choices.
- **I-controller-17**: Enumerates `asyncExplore` over `ui in { undefined, t1, t2 }`, `proj in { undefined, t1, t2 }`, `conn in { ready, disconnected }`, `t1HasQ1`, `describeThrows`, `answer`, and `settle(ok | fail)`. State key `[ui, proj, conn, t1HasQ1, throws, inflight, responded]` tracks every factor influencing `responded` retention and cleanup.
- **I-controller-18**: Enumerates `{ ready, disconnected }` x `snapshot.error` x `recovery` x `activeRunId` x `limited` x `describeThrows` x `{ draft, :bad, back, switch }`. State key `[conn, snapErr, rec, active, limited, throws, ui, notice, status]` captures every error/notice/status determinant.
- **I-controller-19**: Startup/modal confinement part is `PROVED` via `explore` (`8` states, `62` steps, `closed: true`) over `{ noProjects, hasProjects }`, `{ Help, Choose project, none }`, unknown `choose` IDs, and all 8 ignored non-modal intents; state key `[hasProjects, project, modalTitle, pickedOnce, selectedHarness]` leaves nothing out. The `cwd` separator/trailing-slash normalization check is `BOUNDED` over `words(["/", "\\"], 2)`.

---

## Counterexamples

### `I-controller-4`: `still()` omits `turns.needsHandoff(snapshot, sel)`
- **Location**: `src/controller.ts:369, 373-380, 387`
- **Shortest trace**: On `t1` (`activeRunId: "r1"`, `modelSelection: codex`, `visibleTurnItems: []`), `/model` -> choose `claude` -> draft `"go"` -> `submit()` (`"Turn running"` opens with `detail: undefined`) -> push snapshot adding `visibleTurnItems[0]` (`needsHandoff` becomes `true`) -> `choose("queue")`.
- **User impact**: The `"Turn running"` confirmation dialog promised no harness switch warning (`detail` absent), yet pressing Enter dispatches a cross-harness handoff to `claude`.
- **Minimal fix**: Include `turns.needsHandoff(snapshot, sel) === handoff` inside `still()` (`src/controller.ts:373-380`).

### `I-controller-5`: `still()` rejects unchanged custom/legacy thread models
- **Location**: `src/controller.ts:365` vs `379`
- **Shortest trace**: Open `t1` with `selection: { instanceId: "codex", model: "legacy-gpt" }`, `activeRunId: "r1"`, and `codex.models: [{ instanceId: "codex", model: "gpt" }]` -> draft `"hi"` -> `submit()` (opens `"Turn running"`) -> immediately `choose("queue")`.
- **User impact**: Idle sends succeed on the legacy model, but any busy/handoff confirmation rejects with `"Draft or harness changed; press Enter again"` in an infinite loop even though nothing changed.
- **Minimal fix**: Check `ready().some((h) => h.id === sel.instanceId)` in `still()` (`src/controller.ts:379`) consistently with `submit()` (`L365`), or reject unlisted models before opening the confirm dialog.

### `I-controller-6`: Usage-limited thread bypassed by choosing a second model on the same harness
- **Location**: `src/controller.ts:115` vs `368`
- **Shortest trace**: Open `t1` with `limited: true`, `selection: codex` (`gpt`), `codex.models: [gpt, gpt-mini]` -> `/model` -> choose `codex\0gpt-mini` (`view.status` still says `"Codex limit reached · Tab to switch"`) -> draft `"bypass"` -> `submit()`.
- **User impact**: Even while the status bar warns that Codex's limit is reached, pressing Enter sends a turn onto the limited Codex harness instead of blocking.
- **Minimal fix**: Check `sel.instanceId === d.selection?.instanceId` instead of `same(sel, d.selection)` at `src/controller.ts:368`.

### `I-controller-7`: `/model` bypasses `inflight` / `activeRunId` harness lock and races with `create`
- **Location**: `src/controller.ts:196-206`, `333`, `413`
- **Shortest trace**: On `new:p1` (`selected: "codex"`), draft `"hi"` -> `submit()` (`status: "sending"`, `create` in flight) -> draft `"/model"` -> `submit()` -> `choose("claude\0opus")`.
- **User impact**: `Tab` blocks with `"Harness locked while a turn runs"`, whereas `/model` flips `view.selected` to `"claude"` mid-flight before `create` resolves and snaps `selections` back to `"codex"`.
- **Minimal fix**: Guard `openModels()` (`src/controller.ts:196`) with `if (inflight || current().activeRunId) { notice = "Harness locked while a turn runs"; return; }`.

### `I-controller-9`: Returning to `new:<project>` during `create` steals new draft and loses failed send
- **Location**: `src/controller.ts:331-345`
- **Shortest trace**: On `new:p1`, draft `"first"` -> `submit()` (`create` pending, `at = 0`) -> switch `t1` (`epoch = 1`) -> `new` (`epoch = 2`) -> draft `"second"` -> `create` resolves (`at !== epoch`) -> `send("first")` rejects.
- **User impact**: `create` resolution deletes `"second"` from `new:p1` and moves it onto the hidden thread ID (blanking the active composer), and when `send("first")` fails, `"Draft kept"` appears on a blank composer while `"first"` is completely lost.
- **Minimal fix**: Only migrate `drafts.get(o.key)` / `selections.get(o.key)` when `at === epoch` (or when `o.key` has not been re-entered/edited in a later epoch), and restore `o.text` to the created thread if `send` fails after `o.key` changed.

### `I-controller-10`: Pre-project draft stranded in `"new:"` after picking initial project
- **Location**: `src/controller.ts:91`, `168-176`, `358`
- **Shortest trace**: Start with unmatched `cwd` (`projectId === undefined`) -> `back` -> draft `"hello"` -> `submit()` (opens `"Choose project"`) -> `choose("p1")`.
- **User impact**: Typing a prompt before picking a project and then pressing Enter to select the project wipes the composer (`view.draft` becomes `""`) and strands `"hello"` forever in `drafts.get("new:")`.
- **Minimal fix**: In `setProject(id)` (`src/controller.ts:168-171`), when transitioning from `projectId === undefined`, move `drafts.get("new:")` (and `selections.get("new:")`) to `new:${id}` if empty.

### `I-controller-12`: Armed Esc stop survives disconnect/run-end, leaves stale warning, and single-Esc interrupts on reconnect
- **Location**: `src/controller.ts:292-311`, `450`
- **Shortest trace**: On `t1` (`activeRunId: "r1"`), `act({ type: "stop" })` -> `push(null, "disconnected")` -> `act({ type: "stop" })` (shows `"Nothing running"`) -> within `1500 ms`, `push({ threadId: "t1", activeRunId: "r1" }, "ready")` -> single `act({ type: "stop" })`.
- **User impact**: After a run ends or connection drops, `"Press Esc again to stop"` remains visible on an idle/disconnected screen; if the run reappears within `1.5 s` (even after an idle `"Nothing running"` Esc), a single Esc immediately interrupts without warning.
- **Minimal fix**: In `onSnapshot` (`L450` area), disarm and clear `"Press Esc again to stop"` whenever `snapshot.connection !== "ready"` or `current().activeRunId !== armed.run`; also call `disarm()` in `stop()` (`L309`) before returning on `!threadId || !run`.

### `I-controller-14`: Late `interrupt` rejection from an earlier thread clobbers newer `stopping` state and notice
- **Location**: `src/controller.ts:312-316`
- **Shortest trace**: On `t1` (`activeRunId: "r1"`), `:stop` -> switch `t2` (`activeRunId: "r2"`) -> `:stop` (`view.status === "stopping"`) -> reject `t1`'s `interrupt` Promise.
- **User impact**: `t2`'s status silently reverts from `"stopping"` back to `"running"` (allowing duplicate interrupts) and `t1`'s `"Stop failed: ..."` notice pops up inside `t2`.
- **Minimal fix**: Capture `const at = epoch` in `stop()`; in `.catch`, clear `stopping` only if `stopping === run` and set `notice` only if `!disposed && at === epoch`.

### `I-controller-20`: Re-entrant `dispose()` inside a `subscribe` listener still notifies later listeners
- **Location**: `src/controller.ts:154-158`, `471`
- **Shortest trace**: `c.subscribe(() => c.dispose())` -> `c.subscribe(() => { called = true; })` -> `c.act({ type: "draft", text: "x" })`.
- **User impact**: Remaining subscribers registered before the notification still receive a callback after `c.dispose()` has completed and `listeners` was cleared.
- **Minimal fix**: Check `if (disposed) return;` inside the `for (const l of [...listeners])` loop in `notify()` (`src/controller.ts:157`).

---

## What was not covered and why

- **Unbounded string/array domains**: `draft` text, `snapshot.error` payloads, `cwd` strings, and `ModelSelection.options` are tested over finite representative alphabets (`I-controller-18b`, `I-controller-19`) rather than all UTF-16 strings; title truncation/surrogate pairs are already covered by `B10` in `controller.prop.test.ts`.
- **Real Ink UI (`src/ui/index.tsx`) and live WebSocket (`src/t3/connect.ts`)**: Out of scope for `src/controller.ts` unit/model checking; covered by `F-ui.test.ts` and `connection.prop.test.ts`.
- **Unbounded multi-mutation confirm chains**: `I-controller-15` proves single-mutation staleness for every mutation kind; arbitrary sequences of 2+ mutations that undo each other (e.g., changing server selection `codex -> claude -> codex` before confirming) remain allowed by `still()`'s state-equality check by design.
- **Real `turns.describe` (`src/turns.ts`)**: Driven directly in `I-controller-4` (`needsHandoff`) and via `command`/`localAction` in all tests; `describe()` internals are covered in `turns.prop.test.ts`.

## Independent check

A different model attacked every PROVED row above ([check-controller.md](check-controller.md)). Rows 3, 8, 15, 17 and 18 were lowered to BOUNDED: nothing broke them, but their written arguments did not cover every state. Row 2 was reworded. Its one real find, a startup project picker that stayed hidden after Help closed, is fixed (I-controller-19).
