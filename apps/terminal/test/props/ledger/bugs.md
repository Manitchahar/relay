# Bugs ledger — every fixed bug and the property test that guards it

Scope: commits `bbc285a..3c12202` on the terminal branch (the old Python version is out of
scope). Sources: the diffs under `src/`, `scripts/` and `.github/` in every commit, comments in
`src/` that explain a past problem, the regression examples in `test/*.test.ts`, the `B1`–`B47`
headers in `test/props/*.prop.test.ts`, `PLAN.md` and both READMEs. The initial TypeScript
commit (`222fa7a`) mostly landed code and its acceptance tests together; rows marked with it are
behaviours whose defects were found against that first implementation and are pinned by the
example tests from day one.

Method: for each rule there is a mutation in [`../mutants/`](../mutants/) that puts the bug back
in a copy of the tree. Every run below was re-done for this audit with the current
`scripts/mutant.mjs` (earlier results were discarded): the unmodified copy must pass first, then
the mutant must fail a test named for the rule (`MUTANT CAUGHT by:`). Rerun all of them with `node scripts/mutants.mjs`, or some with `node scripts/mutants.mjs B17`. A mutant only counts
when the rule in its file name is the one that fails.

Status words: **CAUGHT** = mutant fails the named rule's test. **SURVIVED** = the rule's test
file still passed with the bug back (a real gap). **Not proved here** = deliberately left to
a later step (see "Added after the audit") or not property-testable (see "Could not check").

| Bug — what the user saw | Commit | Rule | Mutation | Result |
| --- | --- | --- | --- | --- |
| Thread, chat list or settings silently stop updating while Relay still says "ready", after a live stream ends or fails | `67b37aa` | B1 | `B1-no-ended-recovery.mjs` | CAUGHT |
| Selecting a thread while the connection is still coming up never subscribes to it (blank/wrong thread) | `222fa7a` | B2 (in the B1–B4 model test) | `B2-select-while-connecting-lost.mjs` | CAUGHT |
| A thread that errors before the shell is ready shows its old copy with no error once "ready" | `67b37aa` | B3 | `B3-early-thread-error-masked.mjs` | CAUGHT |
| Reconnect reuses a burnt one-use ticket, or a write dropped mid-send is replayed (duplicate prompt / dead connection) | `222fa7a` | B4 (in the B1–B4 model test) | `B4-ticket-reused.mjs` | CAUGHT (fresh-ticket aspect; no-replay is asserted in the same model test) |
| Quitting mid-connect/retry leaves sockets opening, `prepare()` calls and notifications running | `222fa7a` | B5 | `B5-close-select-still-works.mjs` | CAUGHT (combined broken close; removing only the closed flag, only the fiber interrupt, or only the scope close each survived — close has redundant guards) |
| Chat list/thread text goes backwards, duplicates, or a gap is silently swallowed instead of resyncing | `222fa7a` | B6 | `B6-shell-out-of-order-applied.mjs` | CAUGHT (shell aspect; thread/config aspects are asserted by the other B6 tests) |
| The harness chosen for a new thread changes by itself when a provider finishes loading; the send uses a different harness than the one shown | `222fa7a` | B7 | `B7-new-selection-unpinned.mjs` | CAUGHT |
| One stray Esc (e.g. the one that closed a dialog) stops a running turn; or a second Esc minutes later still stops it | `222fa7a` | B8 | `B8-stop-window-too-long.mjs` | CAUGHT |
| Cross-harness send confirmation focuses Cancel, so a plain Enter there does nothing | `222fa7a` | B9 | `B9-handoff-focus-cancel.mjs` | CAUGHT |
| A message starting with blank/odd-whitespace lines gets an empty or surrogate-split title, or its text is altered | `222fa7a` | B10 | `B10-title-code-units.mjs` | CAUGHT |
| An approval can be answered twice, answered for the wrong thread after switching, or not retried after a failed answer | `222fa7a` | B11 | `B11-approval-reanswerable.mjs` | CAUGHT |
| Double Enter sends the prompt twice; a failed send loses the draft or silently retries it | `222fa7a` | B12 | `B12-second-send-while-inflight.mjs` | CAUGHT (in-flight flag never set; removing only `send()`'s own guard survived — `submit()`'s guard is redundant) |
| A thread error is hidden while "ready", or the previous thread's lines are shown under the new thread | `222fa7a` | B13 | `B13-stale-thread-data-shown.mjs` | CAUGHT |
| A send goes ahead on an exhausted/limited harness with no warning | `222fa7a` | B14 | `B14-limited-send-allowed.mjs` | CAUGHT |
| Keys arriving merged in one read are lost or misread; the Enter inside a paste auto-sends half a paste | `7118d26` | B15 | `B15-chunk-not-split.mjs` | CAUGHT |
| History browsing restores another thread's draft (when the drafts happen to be equal); an unsent draft is overwritten by Up/Down | `7118d26` | B16 | `B16-equal-draft-switch.mjs` | CAUGHT |
| Dialog keys leak into the composer, or pasted "y" answers an approval nobody saw | `081b8fe`, `7118d26` | B17 | `B80-decision-keys-dead.mjs` | **SURVIVED** B17, which only checked answers that were emitted, never that y/n emit one. Filled by B80 below |
| Ctrl keys act on the chat behind an open dialog | `081b8fe`, `7118d26` | B17 | `B17-global-keys-through-dialog.mjs` | CAUGHT |
| A pasted "y" answers an approval nobody saw | `081b8fe`, `7118d26` | B17 | `B17-paste-answers-approval.mjs` | CAUGHT |
| Text pasted without paste markers answers a question with its Enter | `7118d26` | B17 | `B17-unmarked-paste-answers.mjs` | CAUGHT |
| Enter chooses a different item than the one highlighted after filtering | `081b8fe` | B17 | `B17-enter-ignores-filter.mjs` | CAUGHT |
| Quitting leaves the terminal in raw mode / alternate screen, cursor hidden, bracketed paste on | `222fa7a` | B18 | `B18-ctrlq-no-quit.mjs` | CAUGHT (Ctrl+Q exit path; the unmount path is in the same test) |
| Relay runs a `.cmd`/`.bat`/`.ps1` shim through a shell on Windows instead of the native binary | `222fa7a` | B19 | `B19-shim-spawned-directly.mjs` | CAUGHT |
| A project folder plants `t3`/`copilot` in a relative or project-local PATH entry and Relay runs it | `222fa7a` | B20 | `B20-relative-path-trusted.mjs` | CAUGHT |
| Relay creates/uses the user's own `~/.t3` home (or the wrong home per platform), or adopts a foreign non-empty folder as its home | `222fa7a` | B21 | `B21-default-home-is-t3.mjs` | CAUGHT (default-home aspect; refusal aspects are asserted by the other B21 tests) |
| Turning Copilot on replaces the user's existing T3 settings/providers instead of merging | `222fa7a` | B22 | `B22-settings-overwritten.mjs` | CAUGHT |
| A leftover, stale, garbage or non-loopback runtime file blocks start-up, or Relay connects to the wrong/remote server | `222fa7a` | B23 | `B23-nonloopback-accepted.mjs` | CAUGHT (own-start test; the attach-refusal aspect is asserted by the other B23 test) |
| A token, ticket or response body from the CLI/server appears in an error message shown to the user | `222fa7a` | B24 | `B24-secrets-not-redacted.mjs` | CAUGHT |
| The composer wraps in the middle of a word, or the cursor lands on the wrong row/column | `222fa7a` | B25 | `B25-word-split.mjs` | CAUGHT |
| Transcript or frame rows come out wider than the terminal at odd sizes | `222fa7a` | B26 | `B26-assistant-rows-too-wide.mjs` | CAUGHT |
| At 46 columns the selected harness (and its limit marker) is pushed out of the header | `222fa7a` | B27 | `B27-selected-pill-not-prioritised.mjs` | CAUGHT (pill-priority aspect; wide-emoji label width not proved here — see gaps) |
| Server text injects ANSI/OSC/C1/bidi controls into the user's terminal | `222fa7a` | B28 | `B28-sanitize-passthrough.mjs` | CAUGHT |
| An approval is waiting but nothing at compact size says to press ^R | `222fa7a` | B29 | `B29-pending-cue-hidden.mjs` | CAUGHT |
| Styled Markdown shows raw `**`, backticks, `##`, `](` or `>` markers in the transcript | `222fa7a` | B30 | `B30-bold-markers-leak.mjs` | CAUGHT |
| Ordinary text is mangled (snake_case, paths, globs, `$25`, `2*3*4`), or user/tool text is parsed as Markdown | `222fa7a` | B31 | `B31-all-roles-parsed.mjs` | CAUGHT (role aspect; the mangling categories are asserted by the other B31 tests) |
| Fenced code rows carry fence backticks or styling instead of just code plus indentation | `222fa7a` | B32 | `B32-fence-leaks-backticks.mjs` | CAUGHT |
| Deeply nested blockquotes overflow narrow terminals (and can hang the parser); streaming partial Markdown throws | `3130bd3` | B33 | `B33-narrow-quote-bar.mjs` | CAUGHT (narrow-width bar aspect; the depth cap is asserted by the same tests) |
| Cached transcript rows from a different line are shown after a resize/edit (cache-key collision) | `3130bd3` | B34 | `B34-cache-key-collision.mjs` | CAUGHT |
| A failed tool call looks exactly like a completed one without colour, or tool calls get blank rows between them | `222fa7a` | B35 | `B35-tool-failed-glyph-lost.mjs` | CAUGHT |
| Deleted (or archived) chats reappear in the chat list | `fcb3b9e` | B36 | `B36-deleted-threads-listed.mjs` | CAUGHT |
| Usage is guessed for harnesses whose limits are unknown/unavailable, or the limited/”resets” state is wrong | `222fa7a` | B37 | `B37-unknown-usage-invented.mjs` | CAUGHT |
| A new thread defaults to a harness that cannot run here, or ignores the configured project/server default | `222fa7a` | B38 | `B38-unusable-default-kept.mjs` | CAUGHT |
| A Relay colon command (known or unknown) is sent to the agent and spends a turn | `222fa7a` | B39 | `B39-colon-command-sent.mjs` | CAUGHT |
| An approval card does not say who wants what, or a stale/no-longer-live request is still offered as decidable | `081b8fe` | B40 | `B40-stale-request-decidable.mjs` | CAUGHT (decidable aspect; the full-path/preview aspect is asserted by B40 but not mutation-proved here — see gaps) |
| A native slash command submitted while a turn runs is steered into it (and rejected/lost) instead of queued | `222fa7a` (mandatory example added `e1a6a69`) | B41 | `B41-slash-steered.mjs` | CAUGHT |
| Server-supplied titles, labels, prompts, file names or diffs carry terminal escapes into the displayed data | `222fa7a` | B42 | `B42-server-controls-leak.mjs` | CAUGHT |
| Starting Relay through the installed `relay` command (a link or shim) does nothing, `--help` included; importing the module starts the app | `222fa7a` | B43 | `B43-link-entry-not-recognised.mjs` | CAUGHT |
| A bad flag is accepted, flags are order-dependent, a missing value is taken from the next flag, or the error message echoes raw control characters from argv unbounded | `fcb3b9e` (sanitised/bounded errors), `222fa7a` (flag rules) | B44 | `B44-usage-error-raw.mjs` | CAUGHT |
| One teardown step throws and the T3 server/process is left running | `222fa7a` | B45 | `B45-teardown-stops-at-throw.mjs` | CAUGHT |
| The exit summary line is unbounded, carries control characters, or is cut mid-grapheme | `fcb3b9e` | B46 | `B46-exit-summary-unbounded.mjs` | CAUGHT |
| The demo engine accepts commands after it is closed | `222fa7a` | B47 | `B47-demo-works-after-close.mjs` | CAUGHT (after-close aspect; other demo behaviour not proved here — see gaps) |
| Pressing y/n does not answer an approval at all (you had to navigate the dialog) | `081b8fe` | B80 (new, fills the B17 gap) | `B80-decision-keys-dead.mjs` | CAUGHT by B80 in `history.prop.test.ts` (same mutant SURVIVED B17) |
| The requests picker lists bare titles, so command/file/view-only requests are indistinguishable | `081b8fe` | B81 (new) | `B81-picker-hint-no-intent.mjs` | CAUGHT |
| The decision dialog does not name the answering keys (cue read “approve/reject”, or no y/n cue at wide widths) | `081b8fe` | B82 (new) | `B82-decision-cue-old-words.mjs` | CAUGHT |
| Starting Relay in a folder that matches no T3 project silently opens an unrelated project | `222fa7a` | B83 (new) | `B83-mismatch-picks-first.mjs` | CAUGHT |
| A stale notice (“nothing was sent”, “limit reached”, …) sticks on screen through later actions | `222fa7a` | B84 (new) | `B84-notice-never-clears.mjs` | CAUGHT |
| An incompatible T3 protocol version is retried forever / fails with a cryptic socket error instead of refusing at once and saying to update | `222fa7a` | B85 (new) | `B85-protocol-check-removed.mjs` | CAUGHT |
| First live run fails with “T3 CLI not found, run it yourself”, and an ambient T3 of the wrong version is preferred over the pinned runtime | `0369b1d` | — (host install examples) | — | Not proved here — download/lookup order left to the host agent (see gaps) |
| A file approval shows a bare file name/prompt instead of the full path and what would be written | `081b8fe` | B40 (asserted) | — | Not mutation-proved here — approval path/preview left to the turns agent (see gaps) |
| A harness label containing wide emoji pushes the selected harness out of the header, or overflows it | `222fa7a` | B27 (partial) | — | Not proved here — emoji header left to the layout agent (see gaps) |
| Demo behaviour (queueing, handoff, approval/quota scenes) diverges from the real engine | `222fa7a` | B47 (partial) | `B47-demo-works-after-close.mjs` (closed aspect only) | Not proved here beyond the closed aspect — demo behaviour left to the entry agent (see gaps) |
| Clean-clone walkthrough: README requirements, commands, harness count and key table were wrong | `4d021d5` | — | — | Docs only; no runtime behaviour to property-test |
| The mutation tool counted a crashed test file as “mutant caught”, giving false proof | `3c12202` | — | — | Verified during this audit instead: the tool returns `INVALID RUN` for a baseline failure and for a hanging mutant. The tool is the harness, so it has no property test of its own |
| UI tests silently did nothing on CI (Ink stays quiet when `CI` is set), a false green | `2e1e534` | — (example tests) | — | Test infrastructure only; the CI job itself is the guard |
| The PTY smoke script could pass without proving keyboard input reaches the app, hung on macOS quit with no diagnosis, or looked for the wrong installed-command path on Windows | `8b11c16`, `2e0aef6`, `40ebe12` | — | — | Unix-only script; not runnable on this Windows host (see “Could not check”) |
| The fake T3 would not exec on Unix and a tight readiness timeout flaked on busy CI machines | `82a62a6` | — | — | Test infrastructure only |
| Generated usage cases stopped type-inferring with the installed fast-check types | `0b38f1b` | — | — | Compile-time only; guarded by the typecheck script |

## Added after the audit

These were open gaps or were found later. All are in `node scripts/mutants.mjs`.

| Bug — what the user saw | Rule | Mutation | Result |
| --- | --- | --- | --- |
| An installed T3 is ignored and downloaded again, or the wrong one is used | B48 | `B48-cached-after-download.mjs` | CAUGHT, all 243 combinations |
| A half-finished download is started | B49 | `B49-half-install-accepted.mjs` | CAUGHT |
| A blocked download ends in an unclear error although a usable T3 is installed | B50 | `B50-no-fallback-after-blocked-download.mjs` | CAUGHT |
| Cancelling a download leaves its files, or deletes another window's | B51 | `B51-own-staging-left.mjs`, `B51-every-staging-folder-removed.mjs` | CAUGHT |
| The download fails behind a company proxy | B52 | `B52-proxy-not-passed.mjs` | CAUGHT |
| A `.cmd` shim is run | B53 | `B53-shim-executed.mjs` | CAUGHT |
| An approval does not show which files change | B54 | `B54-approval-hides-files.mjs` | CAUGHT |
| An approval does not say which agent asks for what | B55 | `B55-approval-without-harness.mjs` | CAUGHT |
| A long change looks complete because the hidden lines are not counted | B56 | `B56-hidden-lines-not-counted.mjs` | CAUGHT |
| Emoji titles wrap the header or draw harness names twice | B60 | `B60-emoji-counted-narrow.mjs` | CAUGHT |
| Titles are cut in the middle of a word | B61 | `B61-title-cut-mid-word.mjs` | CAUGHT |
| The demo opens empty | B66 | `B66-demo-starts-empty.mjs` | CAUGHT |
| Mentioning "quota demo" in a message starts that scene | B67 | `B67-scene-on-mention.mjs` | CAUGHT |
| A queued message runs during the current turn | B68 | `B68-queued-runs-at-once.mjs` | CAUGHT |
| `relay` installed through a linked folder does nothing | B69 | none: it tests the built bundle, which a mutant does not rebuild | Test only; B43 has the same rule for the source |
| An approval can be answered twice | B70 | `B70-answer-twice.mjs` | CAUGHT |
| A second approval hides the first for good | B71 | `B71-first-request-orphaned.mjs` | CAUGHT |
| Stopping an unknown turn stops the latest | B72 | `B72-unknown-run-stops-latest.mjs` | CAUGHT |
| Switching harness before sending loses the context | B73 | `B73-switch-loses-handoff.mjs` | CAUGHT |
| A new chat replaces an existing one | B74 | `B74-create-replaces-thread.mjs` | CAUGHT |
| Two items share one position after an approval | B75 | `B75-duplicate-ordinal.mjs` | CAUGHT |
| Stopping a finished turn marks it as interrupted | B76 | `B76-finished-run-interrupted.mjs` | CAUGHT |

## Could not check

- `scripts/smoke-pty.py` and the CI install check (commits `8b11c16`, `2e0aef6`, `40ebe12`): they
  need a Unix pseudo-terminal; this host is Windows. Their behaviours have no property test.
- Bundle/manifest behaviours in `test/A-build.test.ts` (pinned versions, bundle externals,
  clean bootstrap): only example tests exist. Running a full bundle per property case is not
  practical; the download-commit part of this (the `t3` external) is covered by B48–B53.
- Audit base was `bbc285a..3c12202`. A further commit by another agent landed during the audit;
  it is outside this ledger's range. Some mutation runs also executed while other agents had
  uncommitted changes in `controller.ts`/`demo.ts`/`main.tsx`; every run re-verified that the
  unmodified copy passes before applying its mutant, and the mutants touch only their named file.
