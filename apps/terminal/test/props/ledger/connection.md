# Connection & Reducer Invariants Ledger

**After this report:** all five counterexamples are fixed and their tests pass; the descriptions below are of the code as
it was. The I-connection-2 test was repaired first: it never let the connection become ready, so it failed for the wrong
reason. T3's own client already behaves like the fixed code for I-connection-4 and I-connection-5.

Covers [`src/t3/connect.ts`](../../../src/t3/connect.ts) and [`src/t3/reducers.ts`](../../../src/t3/reducers.ts).
Companion test suite: [`test/props/connection.invariants.test.ts`](../connection.invariants.test.ts).

| ID | Invariant | Relied on at | Status | Evidence |
| --- | --- | --- | --- | --- |
| I-connection-1 | Reconnect backoff resets `attempt` to `0` after a healthy session lasting `>= BACKOFF_RESET_AFTER_MS` (30,000 ms). | `src/t3/connect.ts` `loopEffect` (`514-570`) | FIXED | `I-connection-1` (`{ todo }`): `Exit.isSuccess` branch at `541-546` is dead code; delay is `200` instead of `100`. |
| I-connection-2 | Calling `select(null)` while `"connecting"` leaves no active `subscribeThread` subscription once `"ready"`. | `src/t3/connect.ts` `runSingleSession`, `select` (`482-507, 603-605`) | FIXED | `I-connection-2` (`{ todo }`): `505` skips `startThreadSubscription` when `selectedThreadId === null`; `openRequests` still has `1` `subscribeThread`. |
| I-connection-3 | Re-entrant `emit()` skips sibling listeners unsubscribed mid-emit and delivers consistent non-duplicate snapshots across subscribers. | `src/t3/connect.ts` `emit` (`215-221`) | FIXED | `I-connection-3` (`{ todo }`): `[...listeners]` snapshot invokes unsubscribed sibling (`1 !== 0`) and re-reads mutable `snapshot` after nested `select()`. |
| I-connection-4 | `applyConfigStreamEvent` preserves carried `environmentThemes`, `usageLimitSources`, and supported `hostPressure` identically for `compactSnapshot` and `snapshot`. | `src/t3/reducers.ts` `applyConfigStreamEvent` (`84-104`) | FIXED | `I-connection-4` (`{ todo }`): `compactSnapshot` (`84-89`) drops `environmentThemes` that `snapshot` (`90-104`) retains. |
| I-connection-5 | `applyShellStreamItem` never clears `needsSnapshot: true` on `synchronized` without receiving an authoritative `snapshot`. | `src/t3/reducers.ts` `applyShellStreamItem` (`239-248`) | FIXED | `I-connection-5` (`{ todo }`): `synchronized` sets `needsSnapshot: false` after unknown-thread `thread.patched` flagged `needsSnapshot: true`. |
| I-connection-6 | `snapshot.connection` only moves along `{ connecting -> ready, connecting -> disconnected, ready -> disconnected, disconnected -> connecting }` (plus same-phase emissions) and `close()` is absorbing at `"disconnected"`. | `src/t3/connect.ts` `connect`, `emit`, `close` (`190, 501, 556, 565, 574, 649`) | BOUNDED | `I-connection-6..12 (FSM exploration)` (53 states, 371 edges `closed: true`, 321 non-close walk + 50 `close` runs) & `I-connection-6..12 (bounded words)` (259 words len 0..3 over 6 actions); caught `m01-phase-edge`. |
| I-connection-7 | At most one live socket exists at any instant; prior sockets close before the next opens; zero sockets remain open after `close()`. | `src/t3/connect.ts` `teardownSession`, `close` (`413-442, 631-655`) | BOUNDED | `I-connection-6..12 (FSM exploration)` + `I-connection-13` + `I-connection-15`; caught `m02-double-socket`. |
| I-connection-8 | At most one connection retry timer and one active thread retry timer exist while sleeping; zero timers remain pending after `close()` or failed `connect()`. | `src/t3/connect.ts` `runThreadStream`, `loopEffect`, `close` (`287, 309, 571, 640-647`) | BOUNDED | `I-connection-6..12` + `I-connection-9` + `I-connection-13` + `I-connection-15` (virtual clock timer map); caught `m03-timer-leak`. |
| I-connection-9 | Reconnect and thread-stream retry delays equal `min(retryBaseDelayMs * 2^min(k, 16), retryMaxDelayMs)` and never exceed `retryMaxDelayMs`. | `src/t3/connect.ts` `runThreadStream`, `loopEffect` (`287, 309, 569-570`) | BOUNDED | `I-connection-9` (20 consecutive failures each for thread stream and connection reconnect, `k = 0..19` past exponent clamp `16`); caught `m04-backoff-uncapped`. |
| I-connection-10 | At most one active RPC subscription per stream (`subscribeServerConfig`, `subscribeShell`, and `subscribeThread` when selected) is open on the live socket, including across resyncs. | `src/t3/connect.ts` `startThreadSubscription`, `runConfigStream`, `runShellStream` (`314-393`) | BOUNDED | `I-connection-6..12 (FSM exploration)` & `I-connection-6..12 (bounded words)`; caught `m05-double-thread-sub`. |
| I-connection-11 | Events from a retired socket, retired stream request ID, or earlier selection epoch of the same thread (`A -> B -> A` while connecting) never mutate state or trigger emissions. | `src/t3/connect.ts` `isCurrentSession`, `runThreadStream`, `runConfigStream`, `runShellStream` (`224-256, 339, 364`) | BOUNDED | `I-connection-11` + `I-connection-6..12` stale-frame probes; caught `m06-stale-epoch`. |
| I-connection-12 | Every emitted `Snapshot` omits `undefined` keys, skips identical consecutive snapshots, redacts `wsTicket`/`ticket`/`token` secrets, caps error length (`<= 300` or `<= 333` with thread wrapper), and keeps `error`/`projection` consistent with phase. | `src/t3/connect.ts` `redactSecrets`, `formatError`, `buildSnapshot`, `sameSnapshot`, `emit` (`78-80, 112-176, 205-222`) | BOUNDED | `I-connection-6..12 (FSM exploration)` & `I-connection-6..12 (bounded words)` + `I-connection-14`; caught `m07a-dup-emit`, `m07b-stale-proj-ready`. |
| I-connection-13 | Blocked failures (`orchestrationProtocolVersion !== 2`, `ConnectionBlockedError`, `EnvironmentAuthorizationError`) fail immediately on initial connect or reconnect without scheduling retries. | `src/t3/connect.ts` `isBlockedFailure`, `runSingleSession`, `loopEffect` (`92-100, 403-406, 524-526, 559-561`) | BOUNDED | `I-connection-13` (all 10 valid combinations of 3 kinds × 2 timings × 2 sources `prepare`/`rpc`); caught `m08-blocked-retries`, `m01-phase-edge`, `m02-double-socket`. |
| I-connection-14 | Synchronous throws inside `subscribe()` or `emit()` listeners and duplicate `unsubscribe()` calls never disrupt other listeners or engine state; listeners added mid-`emit()` receive only the immediate snapshot. | `src/t3/connect.ts` `emit`, `subscribe` (`215-221, 583-593`) | BOUNDED | `I-connection-14`; caught `m09-listener-crash`, `m07a-dup-emit`. |
| I-connection-15 | Every `dispatch()`, `close()`, and failed `connect()` promise settles exactly once across offline, closed, pending-close, RPC/domain fail, drop-in-flight, close-in-flight, concurrent `close()`, and startup-failure races without replaying commands or closing `host`. | `src/t3/connect.ts` `dispatch`, `close`, `connect` (`608-664`) | BOUNDED | `I-connection-15` (all 8 `dispatch` race modes + 4 startup failure modes); caught `m10a-dispatch-after-close`, `m10b-close-not-idempotent`, `m03-timer-leak`. |
| I-connection-16 | Thread stream `text-delta` gap resync drops `acceptTextDeltas` after 2 resyncs (`deltaResyncs >= 2`) and resets `retries` to `0` on receiving a projection snapshot. | `src/t3/connect.ts` `runThreadStream` (`237-267`) | BOUNDED | `I-connection-16`; caught `m11-text-deltas-no-degrade`. |
| I-connection-17 | For every event the schema accepts, `applyConfigStreamEvent(undefined, event)` returns a defined `ServerConfig` if and only if `event.type` is `"snapshot"` or `"compactSnapshot"`. | `src/t3/reducers.ts` `applyConfigStreamEvent` (`79-226`) | PROVED | `I-connection-17 (PROVED)`: exhaustive over all 12 `ServerConfigStreamEvent` discriminant tags; caught `m12-presnapshot-config`. |
| I-connection-18 | `applyConfigStreamEvent` never mutates frozen inputs, preserves input reference on empty `discoveryUpdated`/`checkStampsUpdated` and absent calm `hostPressureUpdated`, carries `themes`/`sources`/`hostPressure` per capability on `snapshot`, and is idempotent. | `src/t3/reducers.ts` `applyConfigStreamEvent` (`79-226`) | BOUNDED | `I-connection-18` (all `2,380` words of length `0..3` over 13 deep-frozen events covering all non-compact variants); caught `m13-config-noop-alloc`. |
| I-connection-19 | `applyShellStreamItem` never mutates frozen inputs, never decreases `snapshotSequence` on non-`snapshot` items, and returns the exact input state reference on pre-snapshot deltas/enrichments and `sequence <= snapshotSequence` items. | `src/t3/reducers.ts` `applyShellStreamItem` (`232-362`) | BOUNDED | `I-connection-19 & I-connection-20` (`explore` `closed: true` over 14 deep-frozen items + 1,555 length-0..4 core words); caught `m14-shell-stale-seq`. |
| I-connection-20 | `applyShellStreamItem` keeps active and archived thread IDs unique and disjoint, retains `repositoryIdentity` iff `workspaceRoot` matches, leaves `snapshot` untouched on missing active `thread.patched`, retains thread ref on empty patch, and is idempotent. | `src/t3/reducers.ts` `retainRepositoryIdentity`, `patchThreadShell`, `applyShellStreamItem` (`37-73, 286-360`) | BOUNDED | `I-connection-19 & I-connection-20` (`explore` `closed: true` + words len 4); caught `m15-shell-repo-root`, `m17-shell-upsert-dup`. |
| I-connection-21 | `reduceThreadStreamItem` never mutates frozen inputs (even when `mirrorItemId` fails after message matches), keeps `sequence` monotonic on non-snapshots, sets `needsResync` iff `text-delta && seq > state.sequence && next === state`, ignores foreign-thread events, and is idempotent. | `src/t3/reducers.ts` `reduceThreadStreamItem` (`371-379`) | BOUNDED | `I-connection-21` (`explore` `closed: true` over 10 deep-frozen items + 1,555 length-0..4 core words); caught `m16-thread-needs-resync`. |
| I-connection-22 | Applying valid contiguous delta sequences after a snapshot produces the same thread text/completion state and shell `snapshot` as receiving the later authoritative snapshot directly. | `src/t3/reducers.ts` `applyShellStreamItem`, `reduceThreadStreamItem` (`232-379`) | BOUNDED | `I-connection-22` (121 length-0..4 thread delta words over `message`/`turn-item`/`plan` + 1,555 length-0..4 shell delta words); caught `m17-shell-upsert-dup`, `m18-thread-reducer-noop`. |

---

## Proof Arguments (`PROVED`)

### `I-connection-17`: Complete 12-variant pre-snapshot gate in `applyConfigStreamEvent`
- `ServerConfigStreamEvent` in `@t3tools/contracts` is a closed tagged union of 12 `type` literals: `"snapshot"`, `"compactSnapshot"`, `"keybindingsUpdated"`, `"providerStatuses"`, `"providerStatusDeltas"`, `"settingsUpdated"`, `"settingsPatched"`, `"environmentThemesUpdated"`, `"usageLimitSourcesUpdated"`, `"hostPressureUpdated"`, `"discoveryUpdated"`, and `"checkStampsUpdated"`.
- In `applyConfigStreamEvent(current, event)` (`src/t3/reducers.ts:83-225`), the `switch (event.type)` branches exclusively on `event.type`. For all 10 non-snapshot tags, the very first statement when `current === undefined` is `if (current === undefined) return current;` without inspecting any payload field. For `"snapshot"` and `"compactSnapshot"`, both construct and return a `ServerConfig` value.
- Therefore testing one representative of each of the 12 `type` variants with `current === undefined` (and deep-frozen events) exhaustively covers every reachable branch for `current === undefined`.

---

## Counterexamples (`COUNTEREXAMPLE`)

### `I-connection-1`: Backoff `attempt` never resets after a long healthy session
- **Location**: [`src/t3/connect.ts`](../../../src/t3/connect.ts#L514-L570)
- **Why it breaks**: `runSingleSession` ends by awaiting `Effect.raceFirst(session.closed, Deferred.await(sessionFailed))` (`514`). Because `session.closed` (`Effect<never, ConnectionAttemptError>`) and `Deferred.await(sessionFailed)` (`Deferred<never, unknown>`) only ever fail, `outcome` (`516`) is never `Exit.isSuccess`. Consequently, `return { connectedAtMs }` (`515`) and the `if (Exit.isSuccess(exit))` reset branch (`541-546`, checking `Date.now() - connectedAtMs >= BACKOFF_RESET_AFTER_MS`) are unreachable dead code.
- **Shortest trace** (`retryBaseDelayMs = 100`):
  `connect (ready)` → `drop socket #0` → `tick(100)` → `socket #1 ready` → `tick(35_000)` → `drop socket #1`
  Expected retry timer delay: `100` ms. Actual delay: `200` ms (`attempt` incremented from `1` to `2` instead of resetting to `0`).
- **User impact**: After any earlier flaky reconnects, even if a session remains healthy for hours before a drop, the next reconnect waits the escalated backoff (up to 30 s) instead of resetting to 250 ms.
- **Minimal fix**: Track `connectedAtMs` in `runSingleSession` and return `{ connectedAtMs, blocked: false }` cleanly when `connectedAtMs > 0` (or track `lastConnectedAtMs` across `runSingleSession` and reset `attempt = 0` in `loopEffect` when `lastConnectedAtMs > 0 && Date.now() - lastConnectedAtMs >= BACKOFF_RESET_AFTER_MS`).

### `I-connection-2`: `select(null)` while `"connecting"` leaks eager `subscribeThread` open after `"ready"`
- **Location**: [`src/t3/connect.ts`](../../../src/t3/connect.ts#L482-L507) and [`src/t3/connect.ts`](../../../src/t3/connect.ts#L603-L605)
- **Why it breaks**: During reconnect while `selectedThreadId = THREAD_A`, line `483` eagerly starts `subscribeThread(THREAD_A)`. If `engine.select(null)` is called before `shellReady` resolves, `select()` (`603`) skips `startThreadSubscription` because `connection !== "ready"`. Once `shellReady` completes, line `505` checks `if (selectedThreadId !== null && ctx.subscribedEpoch !== selectionEpoch)` — which is `false` for `null`, so `ctx.threadFiber` for `THREAD_A` is never interrupted.
- **Shortest trace**:
  `ready` → `select(THREAD_A)` → `drop` → `tick` → `open + configSnap` (eager `subscribeThread(THREAD_A)` opens) → `select(null)` → `shellSnap` (`connection === "ready"`).
  Expected open `subscribeThread` count on socket #1: `0`. Actual: `1` (no `Interrupt` sent).
- **User impact**: Switching back to a new/unselected thread while reconnecting leaves the previous thread's RPC subscription open on the server for the life of the session (though stale-epoch guards prevent it from corrupting `projection`).
- **Minimal fix**: Change line `505` from `if (selectedThreadId !== null && ctx.subscribedEpoch !== selectionEpoch)` to `if (ctx.subscribedEpoch !== selectionEpoch)` so `startThreadSubscription(ctx, null, selectionEpoch)` interrupts `ctx.threadFiber`.

### `I-connection-3`: Re-entrant `emit()` invokes unsubscribed siblings and delivers inconsistent duplicate snapshots
- **Location**: [`src/t3/connect.ts`](../../../src/t3/connect.ts#L215-L221)
- **Why it breaks**: `emit()` iterates over a pre-copied array `[...listeners]` and reads the mutable closure variable `snapshot` on each call without checking `listeners.has(listener)` or serializing nested `emit()` calls.
- **Shortest trace**:
  - Sibling unsubscribe: `subscribe(L1)`, `subscribe(L2)`, `select(THREAD_A)` → `L1` calls `unsubL2()` during `select(null)` emission → `L2` is still invoked with the `select(null)` snapshot (`1 !== 0`).
  - Re-entrant `select()`: `L1` calls `select(THREAD_B)` when an error snapshot `S1` emits (clearing error in `S2`): inner `emit()` sends `S2` to `L1, L2`, then outer `emit()` resumes and sends `snapshot` (`S2` again!) to `L2`, so `L1` sees `S1, S2` while `L2` sees `S2, S2`.
- **User impact**: Subscribers unsubscribed by an earlier callback still fire on stale state, and downstream subscribers can miss a state transition and receive duplicated snapshots out of order.
- **Minimal fix**: Check `if (!listeners.has(listener)) continue;` before calling each listener, and queue/drain re-entrant `emit()` updates iteratively after the active dispatch loop finishes (or capture the emitted `next` value per loop and avoid overlapping loops).

### `I-connection-4`: `applyConfigStreamEvent` `compactSnapshot` drops carried machine state
- **Location**: [`src/t3/reducers.ts`](../../../src/t3/reducers.ts#L84-L104)
- **Why it breaks**: `case "snapshot"` carries forward `current?.environmentThemes`, `current?.usageLimitSources`, and `current?.hostPressure` (when `capabilities.hostPressure === true`), whereas `case "compactSnapshot"` returns `expandCompactServerConfig(event.config)` directly without preserving any of those carried fields.
- **Shortest trace**:
  `snapshot(base)` → `environmentThemesUpdated([THEME_DARK])` → `compactSnapshot(base)`.
  Expected `environmentThemes`: `[THEME_DARK]`. Actual: `undefined`.
- **User impact**: Any direct caller of `applyConfigStreamEvent` receiving a `compactSnapshot` loses previously published themes, usage-limit sources, and host pressure (currently masked in `connect()` because `RpcSession` expands `compactSnapshot` to `snapshot` upstream).
- **Minimal fix**: Expand `compactSnapshot` into a `snapshot` config and run the same retention logic as `case "snapshot"`.

### `I-connection-5`: `applyShellStreamItem` `synchronized` clears `needsSnapshot` without an authoritative snapshot
- **Location**: [`src/t3/reducers.ts`](../../../src/t3/reducers.ts#L239-L248)
- **Why it breaks**: When `state.snapshot !== undefined` and `state.needsSnapshot === true` (after `snapshot-required` or an unknown-thread `thread.patched`), receiving `{ kind: "synchronized", throughSequence }` returns `{ snapshot, synchronized: true, needsSnapshot: false }` and even bumps `snapshotSequence` to `throughSequence` without ever receiving the missing snapshot.
- **Shortest trace**:
  `snapshot(seq=10, threads=[])` → `thread.patched(seq=11, threadId=THREAD_A, active)` (`needsSnapshot: true`) → `synchronized(throughSequence: 11)`.
  Expected `needsSnapshot`: `true`. Actual: `false` (with `THREAD_A` still absent at `snapshotSequence: 11`).
- **User impact**: Currently prevented in `runShellStream` because `needsSnapshot` immediately aborts and re-subscribes (`ResyncStreamSignal`), but any standalone consumer of `applyShellStreamItem` silently treats an incomplete shell state as synchronized.
- **Minimal fix**: When `state.needsSnapshot` is `true`, do not set `synchronized: true`, clear `needsSnapshot`, or advance `snapshotSequence` in `case "synchronized"`.

---

## Not Covered & Why

1. **Real network WebSockets, OS process/TLS errors, and real wall-clock sleep drift**: `connect()` is tested with `ControlledSocket` (`wsLayer`) and `node:test` `mock.timers` per the property/invariant rules forbidding network I/O and fixed wall-clock sleeps.
2. **Upstream idle ping timeouts (`withIdleOnlyClientPings`) and `RpcSession` internal PubSub replay**: Those behaviors live in `.t3src/packages/client-runtime/src/rpc/session.ts`, outside `src/t3/connect.ts` and `src/t3/reducers.ts`; the harness answers `Ping` with `Pong` and sets `pingIntervalMs: 120_000`.
3. **`applyThreadHistoryPage` / `prependThreadHistory` and full ~30-variant `OrchestrationV2DomainEvent` combinatorial projection fuzzing**: History pagination is not imported by `src/t3/reducers.ts`, and full domain-event projection rules live in upstream `.t3src/packages/client-runtime/src/state/orchestrationV2Projection.ts`.
4. **Unbounded proof of async `connect()` interleavings**: `I-connection-6..12` exhaustively covers a 53-state / 371-edge finite abstraction (`closed: true`) replayed on real `connect()` plus all 259 length-0..3 action words; arbitrary-depth async scheduling remains `BOUNDED`.
