# Relay terminal delivery plan

**Goal** — Start in a project from the VS Code terminal, choose an installed harness, and continue a single T3 thread when that harness hits a limit. Keep the draft, history, tools, human decisions and native session semantics. A switch is explicit. Relay never guesses balances or silently spends the next provider's quota.

## Start here

Read [native proof](docs/research/native.md) first. Use [build](docs/research/build.md), [transport](docs/research/transport.md), [turns](docs/research/turns.md), [terminal design](docs/research/design.md) and the [parity matrix](T3-PARITY.md) for detail. The decisions here supersede alternatives in the research notes.

- [x] Verify [T3 v0.1.15](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15) at `4a68c84103da3859d8b363a009216590b1b795ed` against the remote tag. Use that SHA even though the manifest says 0.1.14.
- [x] Prove native TS session, shell, create, supervised empty thread, streamed projection and safe cleanup on Windows using Node 24.15 and an isolated headless T3 server. No paid prompts.
- [x] Check upstream clients, three terminal references, npm dependency resolution and Ink layout. Document failure modes, reproduction and file boundaries.

## Architecture and scope

Keep `apps/terminal` as an independently buildable TypeScript frontend inside Relay. The upstream source cache is disposable. The distribution should ship the compiled client with notices, with no Git checkout required by the end user. T3's official local executable owns the server, storage, native CLI adapters, model selection, context handoff, permissions, checkpoints and orchestration. Relay owns terminal input, display, connection lifetime and local presentation. No provider keys, hand-built transcripts, duplicated provider adapters, hosted Relay service or Relay analytics. A pre-existing T3 server and individual providers retain their own policies.

For a future upstream contribution keep the frontend portable to an upstream workspace. Replace the build overlay with workspace dependencies and a public session factory export there. No upstream modifications, fork publication or PR are required for local development.

## First implementation wave

Each row is an independent assignment, including its tests. Paths are relative to `apps/terminal`. Read the shared `src/api.ts` first. Use explicit .ts/.tsx import extensions. Only A installs dependencies or changes generated links. Tests live under `test/<letter>-*.test.ts`, run with `node --import tsx --test <file>`. Keep changes local. Do not touch real user data, accounts or paid agents. Return files, exact tests and unresolved issues. A checkbox means its acceptance checks ran, not simply that files exist.

| ID | Exclusive files | Implementation and completion test |
|---|---|---|
| A · Build | package files, tsconfig, scripts/, .gitignore, notices | Pin SHA and dependencies, support a local Git source and clean fetch, link the unmodified packages after npm ci. Provide dev, test, typecheck and build scripts. Verify actual session import, clean bootstrap twice, no cache in Git. Build a usable Node entry with licenses. |
| B · Local host | src/host.ts | Implement openHost. Resolve explicit executable, trusted PATH or cached runtime. Attach by default, validate runtime PID, host, port, descriptor, version, scope and redirects. Explicit --start uses a new owned home, loopback, no browser and telemetry opt-out. Close only children created here. Test malformed state, missing binary, remote target, stale PID, scoped ticket renewal, timeout, redaction and cleanup. |
| C · T3 client | src/t3/ | Implement connect with the proven factory. Maintain config, shell and selected thread, use upstream thread-stream reducer. Unsubscribe obsolete streams, show disconnect, get fresh ticket and snapshots on recovery, never replay writes. Test real empty thread on disposable server plus mock events, interrupted connection and teardown. |
| D · Turns | src/turns.ts | Implement project, catalog, projection to display data and typed command factories. Honor provider instance IDs, persisted model options, native commands, handoff hints, mode ceiling, runtime requests and limits. Use upstream helpers where possible. Test command shapes, rejected/stale requests, usage unknown, interrupted turn and same-thread switch. |
| E · Controller | src/controller.ts | Implement createController. Own selected project/thread, local intent, drafts, modal state and one in-flight mutation. Guard stale async updates. Test fake feeds, project mismatch, cancel/confirm handoff, busy queue vs steer, no double-send, error recovery, stop and approvals. |
| F · Terminal | src/ui/ | Export Terminal in src/ui/index.tsx. Ink 8 keyboard and paste events, grapheme editing, scroll, focus and responsive views. Test 46×12, 80×24 and 120×36, long prompts, escaped control text, Unicode, modal cancel and resize. No persistent sidebar. |
| G · Entry and demo | src/main.tsx, src/demo.ts, README.md within apps/terminal | Wire host → engine → controller → UI. Parse flags, fail safely for non-TTY, offer deterministic offline demo with two harnesses, approvals, limit and handoff, restore terminal on exit. Test help, demo without T3, invalid flags and cleanup. Document working commands. |

**Status 2026-12-12:** A–G integrated and verified on Windows. more than 550 tests pass; the opt-in clean bootstrap is skipped by default and passed separately. Typecheck has 0 frontend errors (2 known upstream exceptions). The bundle was driven in a real Windows pseudo-terminal: the full demo, a live Claude to Copilot handoff, a live Claude file approval, quit and reopen, two windows on one server, and a read-only attach to a running T3 Code. `npm install -g ./dist` works. Not yet verified: macOS and Linux, a real Codex limit or Codex handoff, and every release gate below.

The integrator owns `src/api.ts`, this plan and root docs. A prepares dependencies while B–G use source, fixtures and the research recipe. Dependencies between modules are type-only where possible. Integrate A+B+C first and D+E+F with the demo in parallel, then run G with the live server. If interrupted, inspect the checkout and rerun the acceptance tests before assigning an unfinished row.

## Interaction contract

1. Start attached to a local server with an exact normalized workspace match, or show a focused project picker. Never choose an unrelated folder silently. A new thread defaults to approval-required and default interaction. Show the actual mode of an existing thread. No mutation on startup.
2. Full-width transcript, compact project and thread header, speaker labels, amber active harness, one composer and one contextual footer. At 46×12 preserve input and decisions before decoration. Honor NO_COLOR. Copyable output, bounded scroll, visible pending tool state. No ANSI from server content.
3. Tab and Shift+Tab cycle ready instances without sending. Keep the current draft and selection per thread. F2 or Ctrl+B opens threads. Ctrl+P opens actions. Esc backs out. Ctrl+J inserts a newline. Ctrl+Q exits. While a picker owns focus, keys act only there. Provide typed fallbacks for terminals that intercept shortcuts.
4. Enter sends once. When busy offer queue, eligible steer or cancel. Block steering for native commands, compaction and incompatible selections. Show source and destination before sending a cross-harness turn. Keep partial output visible. On quota failure let the user choose the next provider and edit the continuation. Surface scheduled server recovery and avoid a race with it. Never synthesize or silently replay the failed prompt.
5. Reserve colon commands for Relay. Mirror T3's client controls for /model, /usage-limits, /plan, /default, /clear, /side, /btw and /feedback only where applicable. Explain unimplemented local actions without spending a turn. Forward native slash input unchanged. Use advertised skills and commands for completion. A dollar amount is never a skill.
6. Show request detail, provider and effective permission scope. Explicit allow or decline only for actionable requests. Esc dismisses locally, leaving the request pending. Refresh before replying to stale IDs. Unsupported input, secret, link and handoff requests must be visible with a clear route to the owning client. Never paste secrets into the chat.

## Integration and release gates

- [ ] Run npm ci, pinned bootstrap, typecheck, tests, bundle and CLI help in a fresh directory. Run the bundled demo without upstream cache access. Confirm notices, source pin and reproducible lockfile. Verify Windows and Linux separately.
- [ ] Fake two providers, including two instances of the same driver. Test composing during streaming, switch cancellation, repeated Enter, reconnect after accepted write, wrong project, mode rejection, question blocking, trusted vs untrusted control codes, narrow dialogs and exit restoration. Measure cold start and memory on both hosts.
- [ ] Use a temporary project and T3 home only. Check readiness, catalog, snapshot, create, model setting, readback, interrupted transport and reconnection. Delete only the empty test thread with onlyIfUnused. Stop only the owned test process. Test timeouts with a fake executable.
- [ ] Use an isolated fixture provider for a lossless two-turn switch, tool approval, user input, 429 with partial text, server recovery race and restart. Live commercial completions need a separate explicit cost decision. Report exactly which paths were simulated.
- [ ] Inspect install output and logs for tokens, prompt text, URLs carrying tickets, unexpected telemetry or persistent credentials. Confirm no automatic downloads at app startup. Document T3 requirements and policy limitations. Fail with an actionable version message on protocol mismatch.
- [ ] Upgrade process — inspect release/license changes, change one SHA and matching external pins, rebuild from scratch, rerun the matrix on old/new runtime and roll back the pin on incompatibility. Keep the session import isolated.

## Follow-on parity queue

Each item extends the existing upstream service. Read the corresponding [source paths and acceptance cases](T3-PARITY.md#3-terminal-parity-matrix) before assigning. Keep unavailable features explicit. No destructive or external live test in an ordinary user workspace.

| Depends on | Deliverable | Acceptance |
|---|---|---|
| C, D, E | Earlier history, search, session import, project folders, titles, archive, settle, snooze, pin, side threads and synced selection | A second client sees updates. Paging preserves anchor and de-duplicates deltas. |
| D, E, F | Provider options, actual usage windows and reset, command/skill catalogs, @ and # references, attachments, plan review, fresh session and side chat | $25 stays text. Attachments survive queue edits. Local controls send zero prompts. |
| C, D, E | Deferred and restart dispatch, queue reorder, cancel, edit, promote, recovery and compaction | Reconnect during promotion leaves exactly one active copy. |
| D, F | Structured questions, approval feedback, mode picker, secret/link/handoff cards, masked input and scoped grants | Enforce response capability and policy ceiling. No secret in logs, drafts or history. |
| B, C, F | Checkpoint diff, confirmed rollback, worktrees, task folders, setup and terminal attach | Disposable repo restores selected turn. Resize and reattach preserve output. Confirm layout execution. |
| C, F | Git status, branches, stacked actions, issues, PR checks and review, provider and MCP setup | Mock pushes and remote writes. Require explicit intent and the needed additional scopes. |
| C, E | Delegated task tree, workflow questions, schedules, webhook status | Navigate parent and child, answer a fixture question and cancel one scheduled run. |
| B, C | Optional paired environments, peer handoff and adoption | Implement full host adapters from transport research. Validate identity, revocation and transfer fencing separately from local mode. |
| F, G | Optional mouse hit targets, themes, bindings, accessibility, external preview, device and voice actions | Preserve text selection, restore terminal modes and offer keyboard equivalents. Explain unsupported capabilities or open requested external tools explicitly. |
