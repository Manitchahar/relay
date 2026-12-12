# Terminal design research

Research only (2026-12-12), before UI implementation. Background: [native terminal feasibility](native.md) — Ink 8 on Node 24, Windows; `renderToString` verified at 46, 80 and 120 columns; use `useWindowSize`, `usePaste`, `useInput`, grapheme-aware editing, capped scroll regions, explicit dialog focus; Ink 8 has no built-in mouse hook.

## Headline finding: no drop-in Ink components in the invited sources

All three reference TUIs use **OpenTUI**, not Ink. Their components cannot be pasted into Relay; what transfers is interaction patterns and, cautiously, small framework-free logic:

| Source | Verified HEAD | License (verified at HEAD) | TUI stack (verified) | Verdict for Relay (Ink 8) |
| --- | --- | --- | --- | --- |
| [anomalyco/opencode](https://github.com/anomalyco/opencode) `dev` | `eb1a704506a34d95435bc27edcf5cd1511358ac2` | MIT (`LICENSE`, © 2025 opencode) | Solid + `@opentui/core`, `@opentui/keymap`, `@opentui/solid`, `effect` (`packages/tui/package.json`, blob `737b04e`) | **Pattern only.** Reimplement palette/dialog/keybind/history ideas in Ink. Do not copy `.tsx` (Solid/OpenTUI reconciler + workspace deps). |
| [XiaomiMiMo/MiMo-Code](https://github.com/XiaomiMiMo/MiMo-Code) `main` | `044040f973cdcfbc0dc56ca89e68e1930e305ddc` | MIT (`LICENSE`, © 2026 MiMo Code, Xiaomi Corporation; © 2025 opencode) | Structure mirrors an OpenCode fork (`packages/cli/src/cli/cmd/tui/…`); exact TUI deps **unverified** | **Pattern only.** No component reuse assumed. |
| [cline/cline](https://github.com/cline/cline) `main` | `e75f316da78292d15add2865b89eec8503f24b55` | Apache-2.0 (`LICENSE`, © 2026 Cline Bot Inc.; also `apps/cli/package.json`) | React 19.2.4 + `@opentui/react@0.4.3`, `@opentui/core@0.4.3`, `@opentui-ui/dialog`, `opentui-spinner`, `@clack/prompts` | **Pattern / pure-logic only.** JSX targets OpenTUI primitives, not Ink `<Box>/<Text>`. |

License duties if any code *is* lifted later (not recommended wholesale): MIT — keep copyright + permission notice in copies/substantial portions. Apache-2.0 — include the license, retain copyright/NOTICE attributions (presence of a root `NOTICE` file was not verified), mark modified files, no trademark grant. Prefer clean-room reimplementation of patterns, with source links in comments/docs.

## Verified examples (exact repo @ commit = path)

### OpenCode — patterns to reimplement

- `packages/tui/src/app.tsx` — single-prompt app shell, transient dialogs over transcript. Pattern: one focused surface at a time.
- `packages/tui/src/component/command-palette.tsx` (blob `2531b5f`) — Ctrl+P contextual palette. Pattern for Relay's command/model/thread picker.
- `packages/tui/src/component/dialog-model.tsx`, `dialog-session-list.tsx`, and many `component/dialog-*.tsx` — one dialog component per decision, keyboard-first list + filter. Pattern: Relay pickers are replacing-transcript views, not overlays.
- `packages/tui/src/prompt/history.tsx`, `prompt/stash.tsx`, `prompt/frecency.tsx` — prompt history, stash, recency-ranked completion. Pattern: Up/Down history + frecency ordering for `:resume`/model lists.
- `packages/tui/src/config/keybind.ts` — exported from `packages/tui/package.json` (`./config/keybind`). Pattern: central keymap table instead of scattered `useInput` checks; Relay keeps a small own table (below).
- `packages/tui/src/component/prompt/` and `packages/tui/src/prompt/*.ts` (e.g. `mention.ts`, `parse.ts`, `codec.ts`) — **unverified reuse candidates**: import graphs not inspected in this pass; treat as pattern references until audited.

### Xiaomi MiMo Code — patterns, one rejection

- `packages/cli/src/cli/cmd/tui/app.tsx` (blob `3da7f07`), `…/tui/component/` (tree `69b17f3`), `…/tui/routes/`, `…/tui/i18n/en.ts` — OpenCode-derived TUI plus i18n dictionaries. Pattern only; i18n is out of scope for Relay v1.
- `packages/cli/src/cli/cmd/tui/win32.ts` — **verified, rejected for Node**: uses Bun FFI (`bun:ffi` `dlopen("kernel32.dll")`) to clear `ENABLE_PROCESSED_INPUT` so Ctrl+C arrives as input. Useful *concept* (Windows Ctrl+C can become `CTRL_C_EVENT`, not stdin), but it needs Bun or a native addon — incompatible with minimal-dependency Node 24. Relay instead handles Ctrl+C/Ctrl+Q in Ink `useInput` and tests on this machine.
- MiMo's TUI `package.json`/dependency versions: **unavailable in this pass** (not fetched); do not cite MiMo component code as reusable until audited.

### Cline — React, but OpenTUI reconciler

- `apps/cli/src/tui/root.tsx` (39 KB), `index.tsx` — app root/composition. Pattern: root owns mode/focus, views are dumb.
- `apps/cli/src/tui/palette.ts`, `checkpoint-picker-items.ts` + `checkpoint-picker-items.test.ts` — picker item modelling/filtering, with unit tests. **Best light-adapt candidate in principle** (likely framework-free), but imports were not audited here: verify before adapting, and if adapted keep Apache-2.0 notices and mark changes.
- `apps/cli/src/tui/interactive-config.ts`, `themes.ts`, `components/`, `views/`, `hooks/` — config/theme tokens and component split. Pattern: a tiny own theme-token object (4–6 colours max); skip Cline's breadth.
- `apps/cli/src/tui/stdio-capture.ts` — pattern reminder: in a TUI child, never let stray stdout/stderr corrupt the frame; Relay logs go to a file/status line, never raw `console.log`.
- `@clack/prompts` (wizard prompts) and `@opentui-ui/dialog`: **do not adopt** — extra reconciler/dialog stacks and a second focus model fight Ink's `useInput`.

### Uncertain / not verified

- Ink 8.0.0 / React 19.3.0 / `string-width` 8.3.0 / `wrap-ansi` 10.0.2 licences: versions come from `native.md`'s smoke test; their `LICENSE` files were **not** re-verified here. Check at pin time in the lockfile before shipping.
- Whether any `prompt/*.ts` in OpenCode or `palette.ts` in Cline is dependency-free enough to adapt: **uncertain**, needs import audit.
- Old `sst/opencode` URLs: not used; citations above are the current `anomalyco/opencode` home.

## Proposed Relay UX (React + Ink 8, Node 24, minimal deps)

Dependencies: `ink@8.0.0`, `react@19.3.0` (per `native.md`), plus `string-width`/`wrap-ansi` only if Ink's own layout proves insufficient in tests. **No** `ink-text-input` (own grapheme editor, below), no markdown/highlighter/scrollbar libraries in v1 — plain wrapped text, capped tool/diff output.

### Layout — full width, no sidebar

One column, top to bottom: header → transcript → composer → hints footer. Focus is a single enum (`composer | palette | dialog`) routed by one `useInput` handler with priority dialog > palette > composer. No mouse in v1 (Ink 8 has no mouse hook; preserves terminal selection — per `native.md`).

**46×12 (dense VS Code terminal — the design floor):**

```
Relay · my-proj        [Codex] Claude Copilot
user: fix the parser …
agent: …(1 tool: edit src/a.ts +12 −3)
…transcript, latest lines only…
> draft text here_
⇥ harness · ^P cmds · PgUp scroll · ^Q quit
```

Row budget: header 1, harness inline in header (selected = bold + `[name]`, never colour-only), transcript 6–7, composer 1–3 (grows with wrapped draft, transcript shrinks), footer hint 1 (truncated to essentials). Pickers/dialogs replace the transcript area entirely (5–8 rows) — nothing overlays, nothing scrolls the frame.

**80×24:** header 1, transcript ~17, composer up to 5 rows, palette up to 10 rows, approval dialog shows capped diff (≤60k chars per existing Relay limits). Tool rows stay one-line summaries (`edit src/a.ts +12 −3`); full output only via an explicit expand/picker, capped.

### Harness switching (Tab)

- Composer focused, no dialog, no palette open: **Tab** cycles harness forward, **Shift+Tab** back. Draft text is kept, nothing is sent, selection locked while a turn runs (matches current Relay behaviour in `README.md`). In dialogs, Tab/Shift+Tab move between controls instead — focus decides, and the footer hint says which.
- Harness names are short (`Codex`/`Claude`/`Copilot`), truncated before the prompt ever is.

### Keys (small own keymap table, OpenCode-style, Ink-implemented)

| Key | Composer | Palette/picker | Dialog (approval etc.) |
| --- | --- | --- | --- |
| Enter | send | choose highlighted | confirm focused control |
| Alt+Enter / Ctrl+J | newline (the "extra newline key" from `native.md`; verify Ctrl+J doesn't collide on Windows Terminal) | — | — |
| Tab / Shift+Tab | cycle harness | next/prev item | next/prev control |
| ↑ / ↓ | prompt history (only at draft edges / precedence over history when list open) | move selection | move selection |
| PgUp / PgDn | scroll transcript, stay anchored-off until End/Esc | scroll list | scroll detail |
| Esc | interrupt turn; else jump transcript to bottom | close, restore draft+scroll | cancel/deny (explicit, never default-approve) |
| Ctrl+P | open command palette (transient picker) | filter as you type | — |
| Ctrl+C / Ctrl+Q | Ctrl+C: interrupt if running, else arm-quit hint; Ctrl+Q: quit | close picker | close dialog safely |
| Home/End | line start/end | list start/end | — |

Slash input: `/` in the composer opens the same picker pre-filtered to Relay's own commands (`/use`, `/model`, `/new`, `/resume`, `/diff`, `/stop`…); provider slash text is not forwarded (existing Relay rule).

### Editing, paste, scrolling

- Own editor state: draft as grapheme array (`Intl.Segmenter`, Node 24) + cursor grapheme index; display width via `string-width`; Ink wraps. Tested via `renderToString` at 46 and 80 cols (per `native.md`) before live use.
- `usePaste`: bracketed paste inserted as text only — strip ANSI/control chars, cap length, never split into key events, never auto-submit on embedded newline. (OpenCode/Cline handle paste natively in OpenTUI; in Ink this must be deliberate.)
- Transcript: pure viewport over a capped item list; render only visible rows; anchored to bottom unless the user scrolled up (PgUp), then hold position across new output and resize (`useWindowSize` re-wraps). No scrollbar widget — footer shows `↑`/`↓` offset hint when scrolled.
- Resize below ~40×8: still render, truncating header/hints first; never wrap the frame wider than the terminal.

### Component sketch (all own Ink components)

`App` (focus router + session state) · `Header` (project + harness tabs + status) · `Transcript`/`MessageRow`/`ToolRow` (one-line, capped) · `Composer` (grapheme editor) · `Picker` (palette/model/thread/command lists — one component, item arrays in, `onChoose` out; the Cline `checkpoint-picker-items` *shape* is the model) · `Dialog` (approval/confirm: explicit focus, Esc = safe outcome) · `Footer` (contextual hints) · trivial timer-based spinner text (no `opentui-spinner`).

### Explicitly not doing in v1

Sidebar or split panes; mouse/SGR input; markdown rendering or syntax highlighting; themes beyond a few tokens; i18n; external editor invocation (`$EDITOR` handoff can come later); any copied OpenCode/MiMo/Cline `.tsx`.

## Recommendation

Build Relay's Ink components fresh against the keymap/layout above, borrowing only *patterns* (transient palette, per-decision dialogs, central keymap, picker item model) with the citations in this file. The only near-term code-adapt candidates worth an import audit are Cline's `apps/cli/src/tui/checkpoint-picker-items.ts` (+ test) and OpenCode's framework-free `packages/tui/src/prompt/*.ts` helpers — both still need licence-notice handling. Everything else verified here is OpenTUI/Solid/Bun-coupled and should be treated as reference, not source.
