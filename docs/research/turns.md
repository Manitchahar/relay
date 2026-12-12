# Turns core flow — terminal parity research (T3 v0.1.15 @ `4a68c841`)

Scope: deeper trace than `T3-PARITY.md` on (1) switching provider in one T3 thread,
(2) usage limits, (3) context + peer handoff, (4) composer local-vs-slash-vs-skills,
(5) plan mode + runtime approvals / user input. Evidence is upstream source at
commit `4a68c84103da3859d8b363a009216590b1b795ed` (read via
`git -C $src show 4a68c841:<path>` / `git grep`), cross-checked against Relay's
current T3 mode in [`relay/t3.py:282-319`](../../relay/t3.py) and
[`relay/t3_ui.py:795-1059`](../../relay/t3_ui.py). No live/paid T3 calls were made.

## 0. Headline risks (read this first)

1. **Relay never issues a switch command.** `T3Client.send()`
   (`relay/t3.py:293-311`) embeds `modelSelection` in every `message.dispatch`;
   `:use`/Tab/`switch_provider` (`relay/t3_ui.py:795-807`) only changes local
   state, and `_send_message` shows a generic confirm when providers differ
   (`relay/t3_ui.py:1011-1028`). Upstream has three distinct commands —
   `provider.switch`, `thread.model-selection.set`, `message.dispatch.modelSelection`
   (§1) — and the server plans a session transition per request. Relay gets
   server-side handoff "for free" on the next send, but cannot preview it, cannot
   switch while idle (no turn = no effect, web UI diverges), and cannot tell the
   user *which* transition (reuse / in-session model switch / restart+resume /
   create-with-handoff / reject) will happen.
2. **Slash text is forwarded blindly in T3 mode** (`relay/t3_ui.py:851`:
   "Use `/...` to send slash commands to the T3 provider"; `README.md:59`).
   Upstream intercepts `/usage-limits`, `/clear`, `/side|/btw`, `/feedback`,
   `/model`, `/plan`, `/default` **client-side** before dispatch
   (`composerRunsDraftLocally`, §4). Forwarding `/usage-limits` or `/clear`
   burns a provider turn and breaks session coherence; `/model`/`/plan` sent as
   text do nothing useful.
3. **Approvals are accept/decline only.** Relay maps pending requests to
   `{"decision": "accept"|"decline"}` (`relay/t3.py:316-319`) and filters to
   five kinds (`APPROVAL_KINDS`, `relay/t3.py:25`). Upstream has five decisions
   incl. `acceptForSession`/`acceptAlways` + feedback, a `user_input` kind with
   structured answers/attachments, `responseCapability` (`live`|`message`|
   `not_resumable`) gating, and out-of-band secret/link/feedback cards (§5).
   Any approval Relay can't render becomes an unanswerable, turn-blocking card.
4. **Usage limits are invisible in T3 mode and naive in standalone mode.**
   No `/usage-limits` view, no reset-at display, no `limitRecovery` surfacing;
   standalone mode only regex-detects limit text (`relay/providers.py:14`)
   and offers a 24k-char excerpt handoff (`relay/__main__.py:441-452`).
   Upstream distinguishes *quota display* from *failed-run auto-resume* with
   strict guards (§2) — Relay conflates neither and implements neither in T3 mode.
5. **Plan mode has no terminal surface.** `interactionMode: "default"|"plan"`
   and `proposed_plan` turn items exist server-side; Relay hardcodes
   `"default"` on create (`relay/t3.py:288`) and never sends
   `thread.interaction-mode.set`, so plan threads resumable from desktop will
   render as plain text with no draft/active status or accept flow (§5).

---

## 1. Switching providers inside one T3 thread

### 1.1 Three commands, three jobs (contracts)

`OrchestrationV2Command` in `packages/contracts/src/orchestrationV2.ts`:

```ts
{ type: "thread.model-selection.set", commandId, threadId, modelSelection }   // :3929
{ type: "provider.switch",            commandId, threadId, modelSelection }   // :4171
{ type: "message.dispatch", …, modelSelection?: ModelSelection, … }          // :3942 (optional field)
```

- `thread.model-selection.set` — persist the thread's selection only.
  Client-runtime helper: `setThreadRuntimeMode`/`setThreadInteractionMode` sit
  beside it in `packages/client-runtime/src/operations/commands.ts:797-821`
  (`thread.model-selection.set` is emitted inside the metadata-update helper at
  :797; the named exports are `setThreadRuntimeMode` :810-ish and
  `setThreadInteractionMode` :821-ish, all `Effect.fn("EnvironmentCommands.…")`
  over `dispatch({type: …, commandId: yield* allocateCommandId(input), threadId, …})`).
  Package entry: `@t3tools/client-runtime/operations` → `src/operations/index.ts`
  (`export * from "./commands.ts"` etc.).
- `provider.switch` — ask the server to plan+execute the session transition
  now. **No client emitter was found in `apps/web` or `packages/client-runtime`
  at this commit** (grep for `"provider.switch"` hits only the contract and
  `CommandPolicy.providerSwitchWaitsForTurn`); the web UI switches by changing
  selection and letting the next `message.dispatch` carry it. Terminal should
  match the web behavior (selection + next dispatch), not invent `provider.switch`
  calls — but must handle the transition *consequences* below.
- `message.dispatch.modelSelection` — selection applied for that run; server
  runs the switch plan before starting the turn. This is the path Relay uses.

### 1.2 Server transition plan (the part Relay can't see)

`apps/server/src/orchestration-v2/ProviderSwitchService.ts` —
`ProviderSwitchServiceV2Shape.plan({projection, targetModelSelection})`
→ `ProviderSwitchPlanV2 { instanceChanged, releaseProviderSessionIds, transition }`
(imports `ModelSelection, OrchestrationV2ThreadProjection, ProviderSessionId, ThreadId`
from `@t3tools/contracts`; `modelSelectionsEqual` from `@t3tools/shared/model`;
`decideProviderSessionTransition` from `./ProviderSessionTransitionPolicy.ts`).

Decision core: `decideProviderSessionTransition` in
`apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts:32`
(imports types from `@t3tools/contracts`, `modelSelectionsEqual` from
`@t3tools/shared/model`, `ProviderContinuationIdentity` from
`@t3tools/provider-core/server/driver`, `ProviderSelectionTransitionPlan` from
`@t3tools/provider-core/server/selectionTransition`). Returns
`ProviderSessionTransition = reuse | switch_model_in_session | restart_and_resume | create_with_handoff | reject`:

| Condition | Result |
|---|---|
| target `available === false` | `reject` ("target provider instance is unavailable") |
| no current session/provider-thread (`current === null`) | `create_with_handoff` |
| driver differs **or** `continuationKey` differs | `create_with_handoff` |
| same instance, model changed, adapter plan = `create_with_handoff`/`reject` | that result (adapter must classify; `undefined` ⇒ `reject`) |
| instance / runtimeMode / workspace changed | `restart_and_resume` |
| model changed + adapter `apply_on_next_turn` | `switch_model_in_session`; `restart_session` ⇒ `restart_and_resume` |
| only `interactionMode` changed | `reuse` (applied next turn) |

Session release rules in `ProviderSwitchService.plan`: `restart_and_resume`
releases only the replaced session; `create_with_handoff` releases every live
session not on the target instance; other transitions release none.
`isLiveProviderSession = status !== "stopped" && status !== "error"`.

**Policy gotcha — busy threads:** `providerSwitchWaitsForTurn(turns)` in
`apps/server/src/orchestration-v2/CommandPolicy.ts:181`
(`supportsQueuedMessages && !(supportsInterrupt && supportsSteeringByInterruptRestart)`)
forces a switch-carrying follow-up to `queue_after_active` instead of steering.
A terminal that blindly sends `steer_active` with a new `modelSelection` will
see the server queue it — UI must say "switch applies after this turn", not fail.

### 1.3 Client-side handoff prediction (reusable, pure TS)

`packages/client-runtime/src/handoff.ts` — package export `@t3tools/client-runtime/handoff`:

```ts
import type { ModelSelection, OrchestrationV2ModelSwitch, OrchestrationV2Run,
  OrchestrationV2TurnItem, ProviderInstanceId, ServerProvider, ServerProviderModel }
  from "@t3tools/contracts";
import { getModelSelectionStringOptionValue, getProviderOptionCurrentValue }
  from "@t3tools/shared/model";

export function resolvePendingHandoff(
  projection: Pick<ThreadStructure, "runs" | "visibleTurnItems"> | null | undefined,
  selection: ModelSelection | null | undefined,
  providers: ReadonlyArray<ServerProvider>,
): HandoffEndpoints | null
```

Logic (:26-49): returns `null` if no visible turn items (nothing to hand off —
important: paging windows of only tool rows still count); finds the last
non-`rolled_back` run that started (or is `starting` with `contextHandoffId`);
needs handoff iff `instanceId` differs **and** (source `continuation.groupKey`
undefined **or** driver differs **or** groupKey differs). Also
`resolveHandoffEndpoints(item, runs)` (:52+) reconstructs from/to endpoints
from committed `handoff` turn items (`fromModelSelections` preferred, else
`fromProviderInstanceIds` + `latestRunModelBefore`).

Used by `packages/client-runtime/src/state/contextWindow.ts:18,318` to show a
pending-handoff indicator before sending. **Terminal mapping:** call the port
of this predicate whenever the picker selection differs from the thread's last
run selection; show "switching will hand off context Claude→Codex" using
`resolveThreadProviderInstance` names (below), and warn when drivers are equal
but groupKeys differ (same driver, different account/profile ⇒ still handoff).

Display helper: `resolveThreadProviderInstance(providers, thread)` and
`createThreadRowProviderInstanceResolver(...)` in
`packages/client-runtime/src/state/threadProviderInstance.ts`
(export `@t3tools/client-runtime/state/thread-provider-instance`; imports
`resolveOfficialAcpRegistryIconUrl`, `EnvironmentId`, `ProviderDriverKind` from
`@t3tools/contracts`; `normalizeProviderAccentColor`,
`resolveProviderInstanceDisplayName`, `shouldShowInstanceBadge` from
`./providerInstanceDisplay.ts`). Key rule in its doc comment: *"Scope by
environment; default instance ids name different accounts on different servers"* —
a terminal must key provider identity by `(environmentId, instanceId)`, never
bare `instanceId`. Relay's `catalog()` (`relay/t3.py:222-227`) keys by bare instanceId.

### 1.4 Relay gap summary (switching)

- No `thread.model-selection.set` on `:use`/`:model` — selection exists only in
  Relay memory (`self.models[provider]`, `relay/t3_ui.py:872-878`) and is lost
  on resume from another client; desktop reopens with the old selection.
- Confirm modal (`relay/t3_ui.py:1011-1028`) compares `self.provider` to
  `thread_provider` string-equality only — same-instance model switches and
  same-driver/different-instance switches get no handoff warning; incompatible
  switches get a warning with no cost/context consequence (§3).
- `catalog()` drops everything except model slugs: no `continuation.groupKey`,
  driver, options (effort/speed), auth status, or `enabled` nuance beyond a
  loose filter — so Relay *cannot* run the §1.3 predicate even if ported,
  until `server.getConfig` payload fields are retained.
- Busy-thread switch: `:steer`/`:queue` with a changed provider is not
  special-cased (see `providerSwitchWaitsForTurn` gotcha above).

---

## 2. Usage limits — two different features

### 2.1 Quota display: `/usage-limits` is a local command, injected per-driver

- Contract types in `packages/contracts/src/providerUsageLimits.ts`:
  `ServerProviderUsageLimits` (:47), `ProviderUsageLimitsUpdate` (:72),
  `UsageLimitSourceSnapshot {id, accounts[]}` (:109), `UsageLimitsReport` (:169),
  `UsageLimitSourceConsumeResetCreditInput {sourceId, …}` (:129) +
  `UsageLimitSourceError` (:146). Consume-reset-credit is a server RPC
  (`provider.consumeResetCredit`), not a dispatch.
- The slash command is synthesized client-side:
  `USAGE_LIMITS_COMMAND = {name: "usage-limits", description: "Show this provider's usage limits"}`
  and `isUsageLimitsCommand(prompt) => prompt.trim().toLowerCase() === "/usage-limits"`
  in `packages/shared/src/usageLimits.ts:921-928`.
  `withUsageLimitsCommands(providers, sources)` (:965) injects it into
  `provider.slashCommands` **and every `workspaceSnapshots[].slashCommands`**
  (workspace catalogs replace the global list — missing either copy hides it),
  but only for drivers with limits, hub accounts, or an *unreadable* hub
  (`unreadableHub`: cliproxy source with error + zero accounts ⇒ advertise on
  all providers, since it "may route any driver"). Helpers:
  `hasProviderUsageLimits(driver, providers, sources)` (:935),
  `sameUsageLimitCommandCoverage(prev, next)` (:949),
  `collectProviderUsageLimits(providers, sources, selection?)` (:1030),
  `exhaustedUsageWindow(provider, now, model?)` (:~30s — returns
  `{kind:"now"|"momentarily"|"in", ms?}` for "resets in …" copy).
- Client-runtime refresh discipline: `refreshUsageLimits(environmentId, refresh, automatic)`
  in `packages/client-runtime/src/state/usage.ts:49`
  (export `@t3tools/client-runtime/state/usage`; imports `EnvironmentId,
  UsageModelFilter, UsageSummaryInput` from `@t3tools/contracts`, `AtomRegistry`
  from `effect/reactivity`). Per-environment coalescing: an automatic refresh
  joins/drops behind a pending manual one; after any refresh, automatic
  refreshes are suppressed for **5 minutes** (`limitsRefreshAfter`, `5 * 60_000`).
  `resetCreditFailureText(cause)` turns `Cause` into server reason or
  "Could not use the reset credit." `usageSummaryInput(input, modelFilter)`
  merges the per-environment model filter. Related: `usageProgress` atoms
  (`@t3tools/client-runtime/state/usage-progress`), `usageAccess`
  (`state/usageAccess.ts`).

**Terminal mapping:** intercept exact `/usage-limits` locally (see §4 gate),
render `collectProviderUsageLimits` for the thread's current selection
(accounts, windows, reset-at, exhausted state), offer consume-reset-credit
only when the report carries a consumable credit, and throttle re-reads 5 min
per environment. Never send it as a turn.

### 2.2 Failed-run recovery: server auto-resume after reset

`limitRecoveryCommand(thread, autoResume, nowMs, snooze)` in
`apps/server/src/orchestration-v2/UsageLimitRecoveryWorker.ts:18`
(imports `CommandId, MessageId, OrchestrationV2Command` from `@t3tools/contracts`,
`* as ProjectionStore`, `* as Orchestrator`, `* as ThreadManagement`).
Guards — returns `null` unless **all** hold: `status === "failed"`,
`lastErrorClass === "usage_limit"`, `latestRunId`, `usageLimitResetAt` parse to
`resetMs > latestRunCompletedAt` (an already-expired window "cannot start a
retry loop"), not archived/settled, and **no pending runtime request**.
Two-step protocol:

1. Arm: `thread.metadata.update { limitRecovery: {runId, resetAt, autoResume, snooze} }`
   with `commandId = limit-arm:<threadId>:<runId>:<resetMs>`; refused if reset
   is > `MAX_OVERDUE_ARM_MS` (24h) overdue, or neither autoResume nor future snooze.
2. Fire at/after reset: `message.dispatch { usageLimitContinuationOfRunId,
   usageLimitRecoveryRequestId?, text: "Continue where you left off.",
   dispatchMode: {type:"start_immediately"}, createdBy: "agent", creationSource: "server" }`.

`UsageLimitRecoveryWorker.sweep` (:103) re-evaluates candidates from
`ProjectionStore.getLimitRecoveryCandidates` on domain events
(`thread.*`, `run.created/updated`, `runtime-request.updated`,
`provider-session.*`, error turn-items) and on server-settings changes
(`autoResumeLimitedThreads`, `snoozeLimitedThreads` preferences). Dispatch
failures are logged (`orchestration-v2.limit-recovery.dispatch-failed`), not thrown.

**Relay gaps:** T3 mode ignores `lastErrorClass === "usage_limit"` failures
entirely (status shows `failed`; no reset-at, no armed indicator, no manual
"resume now"). Standalone mode regex-detects limits (`relay/providers.py:14,22`)
and proposes switching harness with a hand-built excerpt — a different feature
that must not be conflated with server auto-resume in UI copy.

---

## 3. Handoff — context (same thread) vs thread (cross-environment)

### 3.1 Context handoff on provider switch (server-owned)

`apps/server/src/orchestration-v2/ContextHandoffService.ts`:
`prepareProviderHandoff` (:73 shape, :511 impl) builds budgeted history
(`full_thread_summary` / `delta_since_target_last_seen` / fork deltas) from
`ProviderSwitchHistoryItem`s, respecting `/clear` boundaries
(`turnItemsSinceContextBoundary`, `./contextBoundary.ts`).
Delivery: `deliverContextHandoffs` in
`apps/server/src/orchestration-v2/ContextHandoffDelivery.ts:32`
(imports `OrchestrationV2ContextHandoff, OrchestrationV2ProviderThread, RunId`
from `@t3tools/contracts`; `historyCost, renderHistory, selectHistory` from
`@t3tools/provider-core/server/handoffBudget`; `ContextHandoffBudgetError`):

- `isSlashCommandMessage(message)` (`^\s*\/[^\s/]+(?:\s|$)` on user messages):
  providers only run a native command that *opens* the prompt, so inline
  context defers to the next turn (`deferInline`) instead of breaking the command.
- History text is slash-quoted (`quoteSlashCommands`: inserts U+2060 after `/`)
  so a handed-off "/compact" in old history can't execute on the new provider;
  coverage header caps at `min(4_000, budget/2)` then falls back to a
  `t3_thread_read` recovery instruction (with `view:"activity"`,
  `itemId`/`textOffset` paging).
- Delivery is persisted per handoff (`pending` → `injected`|`inline`, keyed by
  `nativeThreadId`); ambiguous delivery ⇒ fresh native thread. Budget overflow
  with `deferInline` silently defers; without it, `ContextHandoffBudgetError`.

Turn-item surface: committed `handoff` items carry
`runId, fromModelSelections?, fromProviderInstanceIds, toModel?, toProviderInstanceId`
(see `resolveHandoffEndpoints`, §1.3). Terminal must render these as their own
row ("Context handed off Codex→Claude · model X→Y") rather than folding them
into the user message, and must extrapolate the *pending* state from
`resolvePendingHandoff` before the switch commits.

### 3.2 Cross-environment thread handoff (peer links) — distinct feature

`apps/server/src/peer/handoff/ThreadHandoff.ts` + `peerLinks.handoffOptions /
handoffStart / handoffCancel / handoffAdopt` RPCs (`packages/contracts/src/peerLink.ts`):
moves conversation **and uncommitted git work** (`HandoffGit`) to a linked peer;
one copy stays active; mid-turn waits for turn end; restricted-link arrivals are
fenced until adopted on the destination. Client-runtime: `handoffRequest.ts`
(`@t3tools/client-runtime/handoff-request`) models the `handoff_request` card.
This is **not** provider switching — conflating the two in terminal UI ("handoff"
for both) will mislead. Relay T3 mode has neither; standalone mode's 24k excerpt
(`relay/__main__.py:452` `handoff(turns, prompt)`) is a third, unrelated mechanism.

---

## 4. Composer: local commands vs native slash vs skills

### 4.1 The local gate for side chat, usage, feedback and clear

`composerRunsDraftLocally` in `packages/client-runtime/src/state/composerDispatch.ts:59`
(export `@t3tools/client-runtime/state/composer-dispatch`; imports
`isClearComposerCommand, parseSideChatCommand` from `@t3tools/shared/composerTrigger`,
`isUsageLimitsCommand` from `@t3tools/shared/usageLimits`,
`parseCodexFeedbackCommand` from `./threadFeedback.ts`):

```ts
export function composerRunsDraftLocally(input: {
  text: string; commandText?: string; holdsOnlyText: boolean;
  sideChat: boolean; usageLimits: boolean; codexFeedback: boolean; freshSession: boolean;
}): boolean {
  if (input.sideChat && parseSideChatCommand(input.text) !== null) return true;
  if (!input.holdsOnlyText) return false;               // attachments/structured refs ⇒ always send
  const commandText = input.commandText ?? input.text;
  return (input.usageLimits && isUsageLimitsCommand(input.text)) ||
         (input.codexFeedback && parseCodexFeedbackCommand(commandText) !== null) ||
         (input.freshSession && isClearComposerCommand(commandText));
}
```

Doc comment: *"The composer runs these drafts itself, so they never queue for or
steer a running turn."* Same file: `resolveComposerDispatchMode({running,
alternateModifier, activeTurnDefault?, canSteer?})` (`auto` when idle; `queue`
when `canSteer === false`; alternate modifier flips `steer`↔`queue`) and
`compactionBlocksSteering({...})` (explicit `/compact` active, or automatic
compaction running on a provider that can't steer during it ⇒ queue).
Exports: `@t3tools/client-runtime/state/composer-dispatch`.

### 4.2 Triggers and parsers (`@t3tools/shared/composerTrigger`, `packages/shared/src/composerTrigger.ts`)

- `detectComposerTrigger(text, cursor)` (:110) → kinds `path` (`@`),
  `pull-request` (`#`, `detectComposerPullRequestTrigger` :~95),
  `slash-command` (`/`), `skill` (`\p{Sc}` e.g. `$`). Guards:
  `isPathWord` (second `/` or `\` in the word ⇒ path, suppress slash menu);
  `isCurrencyAmountQuery` (`$5`, `$10k.`, `€9.99` ⇒ no skill menu).
- `isSlashCommand(message)` (:~170): attachments empty **and**
  `/^\/[\w:-]+(?:\s|$)/u` — the server-side definition of "this turn is a native
  command" (cf. `SLASH_COMMAND` in ContextHandoffDelivery, §3.1).
- `isClearComposerCommand(text)` (:178): `/^\/clear\s*$/i` whole-message only.
- `parseSideChatCommand(text)` (:183): `/side|/btw` at start → `{prompt}` (fork).
- `ComposerSlashCommand = "model" | "plan" | "default"` (:5) — client-builtin
  slash vocabulary. Web send path (`apps/web/src/components/chat/useComposerSend.ts`)
  additionally intercepts: `/usage-limits` (:469), side chat (:489,851),
  Codex feedback (:907), `/clear` when `freshSessionAvailable && composerHoldsOnlyText`
  (:971), skill-reload (:1703). Imports there:
  `isClearComposerCommand, parseSideChatCommand` from `@t3tools/shared/composerTrigger`;
  `isUsageLimitsCommand` from `@t3tools/shared/usageLimits`;
  `isSkillReloadCommand` from `@t3tools/client-runtime/providerSkills`;
  `parseCodexFeedbackCommand` from `@t3tools/client-runtime/state/threads`
  (re-exported from `state/threadFeedback.ts:25`).

Local-command inventory for terminal parity:

| Input | Upstream behavior | Gate/evidence |
|---|---|---|
| `/model` | open picker, send nothing | `ComposerSlashCommand="model"`; web `useComposerSend` |
| `/plan`, `/default` | set `interactionMode` plan/default locally | `ComposerSlashCommand`; `thread.interaction-mode.set` (§5) |
| `/clear` | arm fresh provider session, keep scrollback; never steers | `isClearComposerCommand`; `message.dispatch.freshContext` (§5.2) |
| `/side [p]`, `/btw [p]` | fork ephemeral side-chat at current point | `parseSideChatCommand`; `sideThread.ts` (`@t3tools/client-runtime/side-thread`) |
| `/usage-limits` | open quota view, no turn | `isUsageLimitsCommand`; `withUsageLimitsCommands` (§2.1) |
| `/feedback [reason]` | upload logs via `provider.uploadFeedback` (stripped on managed Codex) | `parseCodexFeedbackCommand` (`state/threadFeedback.ts:25`) |
| `/reload-skills`, `/reload-plugins` | refresh snapshots **and still send** | `isSkillReloadCommand` (`providerSkills.ts:128`); not in `composerRunsDraftLocally` |

### 4.3 Native provider slash commands vs skills

Contracts (`packages/contracts/src/server.ts`): `ServerProviderSlashCommand`
(:122-132, `{name, description}`), `ServerProviderSkill` (:134-147,
`{name, path, scope?, enabled, userInvocable?}`), advertised per provider
instance and per-cwd `ServerProviderWorkspaceSnapshot` (5-min TTL,
`slashCommandsPending` holdover). Client-runtime menu shaping in
`packages/client-runtime/src/providerSkills.ts`
(export `@t3tools/client-runtime/providerSkills`; imports `EnvironmentId,
isProviderWorkspaceSnapshotCurrent/Pending, PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS,
ProviderInstanceId, ServerProvider, ServerProviderSkill, ServerProviderSlashCommand`
from `@t3tools/contracts`, `Atom` from `effect/reactivity`):

- `isProviderSkillUserInvocable(skill)`: `enabled && userInvocable !== false` (:~39).
  Agent-only skills (`user-invocable: false`) still fire in native form but are
  hidden from terminal menus.
- `getProviderSkillsForSlashMenu(skills, showSkillsInSlashMenu)` (:46):
  dedupe by lowercased name (`dedupeProviderSkillsByName`), filter invocable;
  `[]` when the setting is off.
- `getProviderSlashCommandsForSlashMenu(slashCommands, skills)` (:56): dedupe
  **against** invocable skills *even when skills are hidden* — Claude lists each
  user-invocable skill as a native command too; showing both double-lists.
- `resolveProviderSkillsForCwd / resolveProviderSlashCommandsForCwd` (:~135):
  per-cwd snapshot wins over global `provider.skills`; snapshot currency via
  `isProviderWorkspaceSnapshotCurrent(snapshot, nowMs)` + TTL.
- `isSkillReloadCommand(prompt)` (:128): exact-match `/reload-skills|/reload-plugins`
  (trim+lowercase); note the comment — *"the agent reloads skills on these, but
  the composer's per-cwd skill list is cached separately"* — terminal must
  refresh its own snapshot, not assume the reload took effect locally.

Dispatch semantics: a skill invocation (`$name` or `/skill:<name>` inserted by
the menu) is **sent** as a normal message (not local); native commands
(`/compact`, `/goal`, provider `init.commands`…) likewise send, but
`CommandPolicy` refuses to steer them into an active turn (`isSlashCommand`
⇒ steer downgraded; `/compact`/`/logout` are native-maintenance commands ⇒
`queue_after_active`, §1.2/§4.1). Claude quirk (server-side, do not reimplement):
`planClaudeSkillDispatch` in `apps/server/src/provider/Drivers/ClaudeSkillDispatch.ts`
splits leading text and moves the final `$name` to `/name …` as the last block.

**Relay gaps:** `relay/t3.py:catalog()` reads only `models[].slug` from
`server.getConfig` — no `slashCommands`, `skills`, or `workspaceSnapshots` are
retained, so no menu, no dedupe, no per-cwd resolution is possible today.
T3-mode slash text goes straight to `message.dispatch` (§0 risk 2), including
commands upstream treats as local. Standalone mode is the mirror image: `/use`,
`/model` etc. are Relay-local and provider commands are never forwarded
(`README.md:65`) — the terminal needs one explicit routing table, not mode-dependent accidents.

---

## 5. Plan mode, runtime modes, approvals & user input

### 5.1 Policy vocabulary (contracts)

`packages/contracts/src/providerPolicy.ts` (imports `ChatImageAttachment,
ChatFileAttachment, PROVIDER_SEND_TURN_MAX_ATTACHMENTS` from `./chatAttachment.ts`,
`* as Schema` from `effect/Schema`):

- `RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access"`
  (:25; rank 0–3, `isRuntimeModeAbove(mode, ceiling)` :42).
  **`DEFAULT_RUNTIME_MODE = "full-access"` (:32)** — Relay's hardcoded
  `"approval-required"` on create (`relay/t3.py:288`) is a deliberate safer
  divergence from upstream default; keep it, but surface it (users resuming in
  desktop see a different default than new-web threads).
- `ProviderInteractionMode = "default" | "plan"` (:45),
  `DEFAULT_PROVIDER_INTERACTION_MODE = "default"` (:47).
- `ProviderApprovalPolicy = "untrusted" | "on-failure" | "on-request" | "never"`;
  `ProviderSandboxMode = "read-only" | "workspace-write" | "danger-full-access"`.
- `ProviderApprovalDecision = "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel"` (:58).
- `ProviderUserInputAnswers = Record<string, unknown>` (:~95);
  `UserInputAttachments = Record<string, ChatAttachment[]>` (max
  `PROVIDER_SEND_TURN_MAX_ATTACHMENTS` per question);
  `UserInputAttachmentAnswerPayload {requestId, questionTextById?, answers, attachmentsByQuestionId}` (:103).

Thread fields (`orchestrationV2.ts`): `runtimeMode` + `interactionMode` on
thread/run/dispatch (:572-573, :2583-84, :3649-50, …); commands
`thread.runtime-mode.set` (:3917), `thread.interaction-mode.set` (:3923).
Client helpers: `setThreadRuntimeMode`, `setThreadInteractionMode`
(`operations/commands.ts`, §1.1). Capabilities gate in-session switching:
`supportsRuntimeModeSwitchInSession` (`orchestrationV2.ts:351`, alongside
`supportsProviderSwitchingViaHandoff` :350) — check before offering a mode
toggle; unsupported ⇒ mode applies next session/turn at best.

### 5.2 Ceiling + supported-mode fallbacks (gotchas)

`apps/server/src/orchestration-v2/RuntimePolicy.ts` (imports `isRuntimeModeAbove`,
`managedRuntimeModeCeilingMessage`, `RuntimeMode`, … from `@t3tools/contracts`):

- `RuntimePolicyAboveCeilingError` (:44): managed policy
  `limits.maxRuntimeMode` refuses turn dispatch above ceiling — including
  *resumed* runs whose thread predates the policy (orchestrator never saw them).
  Message: ceiling text + "Switch this thread's mode to continue."
  Terminal must catch this error class specifically and offer the mode switch,
  not a generic retry.
- `providerRuntimeMode(runtimeMode, supportedRuntimeModes)` (:82): if the
  provider doesn't list the thread's mode, **downgrade to `"approval-required"`**
  silently server-side. Terminal display of "current mode" from the thread
  projection can therefore disagree with what the provider actually runs after
  a provider switch.
- `/clear` mechanics: `message.dispatch.freshContext?: boolean` —
  *"Start a new provider session without the thread's earlier context. Never
  steers"* (`orchestrationV2.ts` :~3965). So local `/clear` ⇒ next send carries
  `freshContext: true` and `start_immediately`, not a queued steer.

### 5.3 Plan mode surface

Interaction mode `plan` is a per-turn/thread setting, not a command: the
adapter runs the provider in plan collaboration mode (Codex fixture transcript
shows `collaborationMode:{mode:"plan", settings:{developer_instructions:
"…Prefer request_user_input… wrap plan in <proposed_plan>"}}` in
`testkit/fixtures/plan_questions/codex_transcript.ndjson`). Outputs are
`proposed_plan` turn items (`orchestrationV2.ts:1686,2112,3167`;
`{kind:"proposed_plan", status:"draft"|"active"|…, markdown}`) and
`todo_list` items; accepted plans chain via `message.dispatch.sourcePlanRef
{threadId, planId}` (`orchestrationV2.ts` :~3975) and `Orchestrator.ts:8480`
(`sourcePlanArtifact?.kind === "proposed_plan"`). Plan-mode clarifying
questions arrive as `user_input` runtime requests (below), not as plan text.
Terminal needs: mode indicator + toggle (`thread.interaction-mode.set`),
`proposed_plan` rendering with draft/active state, and an explicit
"accept plan → send implementation turn with `sourcePlanRef`" action.
Relay today: none of this; `interactionMode:"default"` hardcoded at create.

### 5.4 Runtime requests: approvals + user input (one channel, two shapes)

`OrchestrationV2RuntimeRequest` kinds: `command`, `file-read`, `file-change`,
`mcp-elicitation`, `permission` (`ProviderRequestKind`, providerPolicy :49)
**plus** `dynamic_tool_call`, `user_input`, `auth_refresh` in the broader
orchestration union. Response channel:
`runtime-request.respond {commandId, threadId, requestId, decision?, feedback?, answers?, attachmentsByQuestionId?}`
(`orchestrationV2.ts:4080`) — approvals use `decision` (+optional `feedback`),
user input uses `answers` (+`attachmentsByQuestionId`), **never both**.
Dismissal: separate `thread.user-input.dismiss {commandId, threadId, requestId}` (:4090).

Client-runtime helpers (all pure/portable — the highest-value reuse targets):

- `respondToThreadApproval({threadId, requestId, decision, feedback?})` and
  `respondToThreadUserInput({threadId, requestId, answers, attachmentsByQuestionId?})`,
  `dismissThreadUserInput({threadId, requestId})` —
  `packages/client-runtime/src/operations/commands.ts:1087-1120`
  (export `@t3tools/client-runtime/operations`). Approval variant spreads
  `feedback` only when defined; user-input variant never sends `decision`.
- `ThreadPendingApproval` projection + `sendApprovalFeedback(approval, feedback, respond)`
  and `declinePendingApprovals(approvals, respond)` —
  `packages/client-runtime/src/state/threadRequests.ts:29-52`
  (export `@t3tools/client-runtime/state/thread-requests`; imports contracts
  types incl. `ProviderApprovalOption`, `ProviderApprovalPushHooks`,
  `ProviderApprovalFullAccessOverride`). Rules: feedback only when
  `supportsFeedback && responseCapability === "live"` (sent as `decline` +
  feedback); declining-on-redirect skips non-`live` requests ("can no longer
  answer has nothing to decline") but fails fast on the first live decline error.
  `ThreadPendingApproval.responseCapability: "live" | "not_resumable"` —
  in current contracts there is also a `message` capability on the wire type;
  treat anything non-`live` as unanswerable-in-place.
- `resolvePendingUserInputAnswer(question, draft)`,
  `normalizeSelectedOptionValues(question, values)` —
  `packages/client-runtime/src/state/pendingUserInput.ts`
  (export `@t3tools/client-runtime/state/pending-user-input`). Rules worth
  porting verbatim: provider option **values stay exact** (whitespace included;
  label-matching only for value-less options); `attachmentsBlocked` ⇒ unanswered;
  multi-select + `required` + `minSelections` ⇒ custom text/attachments cannot
  substitute for the minimum checked options; checking nothing = "none" unless
  required; `required:false` + no options ⇒ `""`.
- Out-of-band cards (separate RPCs, not `runtime-request.respond`):
  `secrets.answerRequest` (supports `delivery:"file"` owner-only secret file),
  `peerLinks.answerRequest`, `agentFeedback.answerRequest` — plus turn-item
  card types `secret_request`, `link_request`, `handoff_request`,
  `feedback_request`. Client models:
  `@t3tools/client-runtime/secret-request`, `/feedback-request`,
  `/handoff-request`, `/link-request`. Terminal: masked input, never echo
  secrets to scrollback/transcript, prefer `delivery:"file"` when offered.

**Relay gaps:** `APPROVAL_KINDS` (`relay/t3.py:25`) excludes `user_input`,
`dynamic_tool_call`, `auth_refresh` — those pending requests are invisible in
`snapshot()` (`relay/t3.py:261-274`) yet block the turn (and block
usage-limit recovery, §2.2). Only `accept`/`decline` are ever sent; no
`acceptForSession`/`acceptAlways` (users re-approve every edit), no feedback,
no answers/attachments, no `thread.user-input.dismiss`, no `pushHooks` detail
(the prompt string falls back to `Allow <kind>?`). `_review_approval`
(`relay/t3_ui.py:725-736`) shows prompt text only — command/file details,
options, and full-access-override reasons (`ask_rule` vs `provider_check`,
providerPolicy :66) are dropped.

---

## 6. `@t3tools/client-runtime` reuse inventory (v0.1.15)

Package: `packages/client-runtime/package.json` — `"private": true`, **no root
`index.ts` and no `"."` export**; consumers import narrow subpaths
(`@t3tools/client-runtime/<export>`). A terminal port (Python or TS sidecar)
should vendor/port the pure helpers below; the Atom/Effect state layer
(`state/*` atoms, `connection/`, `rpc/`) is framework machinery to reimplement
against RPC, not port.

| Subpath export | File | Symbols to reuse | Notes |
|---|---|---|---|
| `./handoff` | `src/handoff.ts` | `resolvePendingHandoff`, `resolveHandoffEndpoints` | §1.3 predicate; pure |
| `./providerSkills` | `src/providerSkills.ts` | `getProviderSkillsForSlashMenu`, `getProviderSlashCommandsForSlashMenu`, `isProviderSkillUserInvocable`, `dedupeProviderSkillsByName`, `resolveProviderSkillsForCwd`, `resolveProviderSlashCommandsForCwd`, `isSkillReloadCommand`, `resolveProviderSkillSourceKind` | §4.3; snapshot TTL via contracts |
| `./state/composer-dispatch` | `src/state/composerDispatch.ts` | `composerRunsDraftLocally`, `resolveComposerDispatchMode`, `compactionBlocksSteering`, `alternateComposerDispatchAction` | §4.1 gate; pure |
| `./state/thread-requests` | `src/state/threadRequests.ts` | `ThreadPendingApproval`, `sendApprovalFeedback`, `declinePendingApprovals`, approval text sanitization (`UNDRAWN` handling) | §5.4; feedback/decline rules |
| `./state/pending-user-input` | `src/state/pendingUserInput.ts` | `resolvePendingUserInputAnswer`, `normalizeSelectedOptionValues`, `PendingUserInputQuestion/DraftAnswer` | §5.4 answer rules; pure |
| `./work-log/user-input` | `src/work-log/userInput.ts` | `getQuestionTextPreview`, `hasQuestionAnswer` (take `UserInputAttachmentAnswerPayload`) | render answered questions in transcript |
| `./state/usage` | `src/state/usage.ts` | `refreshUsageLimits`, `refreshUsage`, `usageSummaryInput`, `resetCreditFailureText`, `environmentIdsKey` | §2.1; 5-min auto-refresh throttle |
| `./state/usage-progress`, `./state/usage-access` | `src/state/usageProgress.ts`, `usageAccess.ts` | usage atom families | only if reimplementing atom layer |
| `./state/thread-provider-instance` | `src/state/threadProviderInstance.ts` | `resolveThreadProviderInstance`, `createThreadRowProviderInstanceResolver`, `providerInstanceNameLabel` | §1.3; env-scoped identity |
| `./operations` | `src/operations/commands.ts` (+`index.ts` re-exports) | `setThreadRuntimeMode`, `setThreadInteractionMode`, `respondToThreadApproval`, `respondToThreadUserInput`, `dismissThreadUserInput`, dispatch allocators | command payload shapes §1.1/§5.4 |
| `./handoff-request`, `./secret-request`, `./feedback-request`, `./link-request`, `./side-thread` | `src/handoffRequest.ts` etc. | card payload models | §3.2/§5.4 |
| `@t3tools/shared/composerTrigger` | `packages/shared/src/composerTrigger.ts` | `detectComposerTrigger`, `isClearComposerCommand`, `parseSideChatCommand`, `isSlashCommand`, `isPathWord`, `isCurrencyAmountQuery`, `serializeComposerFileLink` | §4.2; note web also has a copy in `apps/web/src/composer-logic.ts:284` (`detectComposerTrigger`) — port the shared one |
| `@t3tools/shared/usageLimits` | `packages/shared/src/usageLimits.ts` | `isUsageLimitsCommand`, `withUsageLimitsCommands`, `collectProviderUsageLimits`, `hasProviderUsageLimits`, `exhaustedUsageWindow` | §2.1 |

Imports pattern (from web): `import { isSkillReloadCommand } from "@t3tools/client-runtime/providerSkills"`,
`import { parseCodexFeedbackCommand } from "@t3tools/client-runtime/state/threads"`,
`import { composerRunsDraftLocally } from "@t3tools/client-runtime/state/composer-dispatch"`
(`apps/web/src/components/chat/ChatComposer.tsx:292-296`, `useComposerSend.ts:23-24`).

---

## 7. Policy gotchas checklist

1. **Slash ⇒ no steer.** `CommandPolicy`: `steer_active` + `isSlashCommand`
   downgrades to queue; `/compact`+`/logout` (native maintenance) always queue.
   `compactionBlocksSteering` additionally blocks steering *into* a running
   compaction unless the provider declares `steersDuringCompaction`.
2. **Provider switch waits.** `providerSwitchWaitsForTurn` (§1.2): switches to
   providers lacking interrupt-restart steering queue after the turn. Surface
   "takes effect next turn" copy; don't retry as steer.
3. **Mode ceiling is server-enforced at dispatch**, including for resumed runs
   (`RuntimePolicyAboveCeilingError`). Catch by tag; offer
   `thread.runtime-mode.set` down to ceiling. `isRuntimeModeAbove` rank:
   approval-required(0) < auto-accept-edits(1) < auto(2) < full-access(3).
4. **Unsupported runtime mode silently downgrades** to `approval-required`
   (`providerRuntimeMode`). After a provider switch, re-read effective mode.
5. **`interactionMode` applies next turn** (`reuse` transition). Toggling plan
   mid-turn does not alter the running turn.
6. **Fresh context never steers.** `/clear` ⇒ `freshContext:true` +
   `start_immediately`; if a turn is active, the fresh session starts after —
   don't send it as `steer_active`.
7. **Local drafts never queue/steer** (composerRunsDraftLocally doc). `/side`
   bypasses even the `holdsOnlyText` gate; `/clear`/`/usage-limits`/`/feedback`
   require text-only drafts (attachments force a real send).
8. **Handoff defers behind slash commands** and slash-quotes history (§3.1);
   a native-command turn right after a switch will *not* carry inline context —
   terminal should not claim context transferred on that turn.
9. **Usage-limit recovery yields to pending requests**: any pending runtime
   request blocks arming/firing (§2.2 guards). Approvals UI must be resolved first.
10. **Skill dedupe is case-insensitive, name-only**; per-cwd snapshots replace
    globals; stale snapshots (TTL 5 min / `slashCommandsPending`) may show an
    empty menu — render "loading commands…" not "none available".
11. **Feedback only on `live` + `supportsFeedback`**; decline-with-feedback is
    the only feedback channel. `acceptAlways` on MCP-elicitation/permission
    kinds may be absent from `options` — render options from the request
    (`ProviderApprovalOption[]`), don't hardcode the five decisions.
12. **User-input answers: exact option values**; multi-select minimums can't be
    bypassed with custom text (§5.4). Dismiss ≠ decline (separate command).

---

## 8. Test fixtures worth mining (upstream, no paid prompts)

Replay harness: `apps/server/src/orchestration-v2/testkit/` —
`ProviderReplayHarness.ts`, `OrchestratorScenario.ts`, `ProviderSwitch.integration.test.ts`,
`fixtures/index.ts` (scenario registry). Each fixture = `input.ts` +
`<provider>_transcript.ndjson` + `output.ts` assertions; deterministic, no credentials.

| Fixture / test | Covers |
|---|---|
| `testkit/fixtures/usage_limit/` (`claude_transcript.ndjson`, `claude_output.ts`, …) + `UsageLimitRecoveryWorker.test.ts` | §2.2 failure → arm → resume guards |
| `testkit/fixtures/proposed_plan/` (`codex_output.ts`, `cursor_output.ts`) + `plan_questions/` | §5.3 plan items, plan-mode `request_user_input` |
| `ProviderSwitchService.test.ts`, `ProviderSessionTransitionPolicy.test.ts`, `testkit/ProviderSwitch.integration.test.ts`, `modelSwitch.test.ts`, `SelectionRestart.integration.test.ts` | §1.2 transition matrix |
| `ContextHandoffService.test.ts`, `ContextHandoffBudget.test.ts`, `testkit/fixtures/claude_compact_after_peer_turn*` | §3.1 budget/defer/slash-quote |
| `testkit/fixtures/skill_invocation/`, `opencode2_skill/`, `claude_compact_after_resume_wake/` | §4.3 skill dispatch, compaction edges |
| `testkit/fixtures/acp_elicitation/`, `muse_subagent_approval/`, `subagent_v2_approval/`, `subagent_v2_nested_approval/`, `opencode_child_approval/`, `opencode_running_child_approval/` | §5.4 approval cards incl. nested-child attribution |
| `packages/client-runtime/src/handoff.test.ts`, `providerSkills.test.ts`, `state/composerDispatch.test.ts`, `state/threadRequests.test.ts`, `state/pendingUserInput.test.ts`, `state/usage.test.ts`, `operations/commands.test.ts` | pure-helper unit suites — port cases verbatim to terminal tests |
| `packages/shared/src/composerTrigger.test.ts`, `usageLimits.test.ts`, `inlineSkills.test.ts` | §4.2 triggers/currency/path guards; §2.1 injection coverage |
| `apps/server/src/orchestration-v2/RuntimePolicy.test.ts`, `RuntimeRequestService.test.ts`, `CommandPolicy.test.ts` | §5.2 ceiling, §7 gotchas 1–3 |

Acceptance checks for the terminal (core-flow slice):
switch Claude→Codex idle (handoff row + context continuity, §1.3 preview matches
committed item); switch to same-driver different instance (groupKey handoff);
same-instance model change (no handoff row); `/usage-limits` draws no turn and
shows reset-at; usage-limit failure shows armed/resume state (§2.2); `/clear`
keeps scrollback, next send `freshContext`; `/side x` forks; `$5` opens no menu,
`/src/a.ts` is a path not a command; skill appears once under both `$` and `/`;
plan toggle → `proposed_plan` draft → accept sends `sourcePlanRef`;
approval `acceptForSession` persists; `user_input` multi-select minimum enforced;
non-`live` request renders as unanswerable with dismiss path where allowed.

## 9. Relay implementation order (suggested, core flow only)

1. Retain full provider payload in `catalog()` (`driver`, `continuation`,
   `slashCommands`, `skills`, `workspaceSnapshots`, model options) — unblocks §1.3/§4.3.
2. Emit `thread.model-selection.set` + `thread.runtime-mode.set` +
   `thread.interaction-mode.set` from `:use`/`:model`/new mode toggles (§1.1, §5.1).
3. Port `composerRunsDraftLocally` gate + trigger detection (§4.1–4.2); route
   `/model /plan /default /clear /side /usage-limits /feedback` locally,
   `/reload-skills|plugins` locally-then-send, everything else to dispatch.
4. Port `resolvePendingHandoff` preview into the switch confirm (§1.3, §3.1).
5. Approvals: render options/feedback/capability/pushHooks; add user-input
   answering via `resolvePendingUserInputAnswer` rules; stop filtering kinds (§5.4).
6. Usage-limits view + failed-run (`usage_limit`) banner with reset-at (§2).
7. Plan surface: toggle, `proposed_plan` rendering, accept-with-`sourcePlanRef` (§5.3).
