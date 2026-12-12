import { Box, useInput, usePaste, useStdin, useWindowSize, type Key } from "ink";
import type { EventEmitter } from "node:events";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Controller, Dialog, Intent, View } from "../api.ts";
import { Composer } from "./components/Composer.tsx";
import { Footer } from "./components/Footer.tsx";
import { Header } from "./components/Header.tsx";
import { PickerDialog, filterDialogItems } from "./components/PickerDialog.tsx";
import { Transcript } from "./components/Transcript.tsx";
import {
  classifyKey,
  classifyRawSequence,
  isPlainInput,
  isUnbracketedPaste,
  splitKeyPresses,
} from "./keymap.ts";
import { buildTranscriptRows, computeLayout } from "./layout.ts";
import {
  deleteWordBackward,
  findLineBoundary,
  moveCursorVertical,
  sanitizeControlText,
  sliceByGraphemes,
  toGraphemes,
  wrapComposerLines,
  wrapTextLines,
} from "./text.ts";
import { getTheme } from "./theme.ts";

function getDialogKey(dialog: Dialog | undefined): string {
  if (!dialog) return "";
  // Decision detail updates must preserve the user's selected choice; other dialogs key on displayed content.
  const detail = dialog.kind === "decision" ? "" : (dialog.detail ?? "");
  return JSON.stringify([
    dialog.kind ?? "",
    dialog.focus ?? 0,
    dialog.title,
    detail,
    dialog.items.map((i) => [i.id, i.label, i.hint ?? ""]),
  ]);
}

function isDialogHelp(dialog: Dialog | undefined): boolean {
  return Boolean(dialog && (dialog.kind === "help" || (dialog.items.length === 0 && Boolean(dialog.detail))));
}

function isDialogFilterable(dialog: Dialog | undefined, filterQuery: string): boolean {
  if (!dialog || isDialogHelp(dialog)) return false;
  if (dialog.kind === "decision" || dialog.kind === "confirm") return false;
  return !(dialog.items.length <= 3 && Boolean(dialog.detail) && filterQuery.length === 0);
}

function getMaxHelpScroll(dialog: Dialog | undefined, columns: number, bodyRows: number): number {
  if (!isDialogHelp(dialog) || !dialog?.detail) return 0;
  const rows = wrapTextLines(dialog.detail, Math.max(10, columns - 2)).length;
  return Math.max(0, rows - Math.max(1, bodyRows - 1));
}

export interface TerminalProps {
  controller: Controller;
  columns?: number | undefined;
  rows?: number | undefined;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MAX_HISTORY = 50;
const MAX_PASTE_CHARS = 32_768;
// Input this soon after part of an unbracketed paste is the rest of that paste, not a person typing.
const PASTE_CONTINUES_MS = 100;

export function Terminal({ controller, columns: propColumns, rows: propRows }: TerminalProps): React.JSX.Element {
  const view = useSyncExternalStore(controller.subscribe, controller.getView, controller.getView);
  const windowSize = useWindowSize();
  const stdinInfo = useStdin() as ReturnType<typeof useStdin> & {
    internal_eventEmitter?: EventEmitter;
  };
  const { isRawModeSupported, internal_eventEmitter: inputEmitter } = stdinInfo;

  const width = Math.max(20, propColumns ?? windowSize.columns);
  const height = Math.max(6, propRows ?? windowSize.rows);
  const theme = getTheme();

  // Draft & grapheme cursor state.
  const sanitizedDraft = useMemo(
    () => sanitizeControlText(view.draft, { multiline: true }),
    [view.draft],
  );
  const draftGraphemes = useMemo(() => toGraphemes(sanitizedDraft), [sanitizedDraft]);

  const expectedDraftRef = useRef<string>(view.draft);
  const draftKeyRef = useRef(view.draftKey);
  const [cursorState, setCursorState] = useState<number>(() => draftGraphemes.length);
  const isExternalDraftChange = view.draftKey !== draftKeyRef.current || view.draft !== expectedDraftRef.current;
  const cursor = isExternalDraftChange
    ? draftGraphemes.length
    : Math.max(0, Math.min(cursorState, draftGraphemes.length));

  const liveDraftRef = useRef<{ text: string; graphemes: string[]; cursor: number }>({
    text: sanitizedDraft,
    graphemes: draftGraphemes,
    cursor,
  });
  liveDraftRef.current = { text: sanitizedDraft, graphemes: draftGraphemes, cursor };

  useLayoutEffect(() => {
    if (view.draftKey !== draftKeyRef.current || view.draft !== expectedDraftRef.current) {
      draftKeyRef.current = view.draftKey;
      expectedDraftRef.current = view.draft;
      // Another thread's draft (or a cleared one): never restore history state from before.
      historyIndexRef.current = null;
      draftStashRef.current = "";
      rawPasteRef.current = null;
      setCursorState(draftGraphemes.length);
    } else if (cursorState > draftGraphemes.length) {
      setCursorState(draftGraphemes.length);
    }
  }, [view.draftKey, view.draft, draftGraphemes.length, cursorState]);

  // Dialog highlight, filter & detail-scroll state, reset when dialog changes.
  const dialogKey = getDialogKey(view.dialog);
  const prevDialogKeyRef = useRef<string>(dialogKey);
  const initialFocus = useMemo(() => {
    const count = view.dialog?.items.length ?? 0;
    if (count === 0) return 0;
    const raw = view.dialog?.focus ?? 0;
    return Math.max(0, Math.min(raw, count - 1));
  }, [view.dialog]);

  const [highlightState, setHighlightState] = useState<number>(() => initialFocus);
  const [filterState, setFilterState] = useState<string>("");
  const [detailScrollState, setDetailScrollState] = useState<number>(0);

  const dialogChanged = dialogKey !== prevDialogKeyRef.current;
  const filterQuery = dialogChanged ? "" : filterState;
  const filteredItems = useMemo(
    () => (view.dialog ? filterDialogItems(view.dialog.items, filterQuery) : []),
    [view.dialog, filterQuery],
  );
  const highlightIndex = dialogChanged
    ? initialFocus
    : filteredItems.length > 0
      ? Math.max(0, Math.min(highlightState, filteredItems.length - 1))
      : 0;
  const detailScroll = dialogChanged ? 0 : detailScrollState;

  const liveDialogRef = useRef({ highlightIndex, filterQuery, filteredItems, detailScroll });
  liveDialogRef.current = { highlightIndex, filterQuery, filteredItems, detailScroll };

  useLayoutEffect(() => {
    if (dialogKey !== prevDialogKeyRef.current) {
      prevDialogKeyRef.current = dialogKey;
      setHighlightState(initialFocus);
      setFilterState("");
      setDetailScrollState(0);
    }
  }, [dialogKey, initialFocus]);

  // Local prompt history (Up/Down at draft edges) & quit-arm state.
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef<number | null>(null);
  const draftStashRef = useRef<string>("");
  const [quitArmed, setQuitArmed] = useState<boolean>(false);
  const liveQuitArmedRef = useRef<boolean>(false);
  liveQuitArmedRef.current = quitArmed;

  // Busy spinner animation only in live interactive mode.
  const [spinnerIndex, setSpinnerIndex] = useState<number>(0);
  useEffect(() => {
    if (!view.busy || !isRawModeSupported) return;
    const timer = setInterval(() => {
      setSpinnerIndex((n) => (n + 1) % SPINNER_FRAMES.length);
    }, 90);
    return () => clearInterval(timer);
  }, [view.busy, isRawModeSupported]);

  // Pre-compute composer wrapping, notice wrapping, and layout budget.
  const alertText = quitArmed
    ? "Press ^C again or ^Q to quit"
    : view.notice
      ? sanitizeControlText(view.notice, { multiline: false })
      : "";
  const noticeLines = useMemo(
    () => (alertText ? wrapTextLines(alertText, Math.max(6, width - 2)) : []),
    [alertText, width],
  );
  const provisionalBudget = computeLayout(width, height, 1, noticeLines.length);
  const wrappedComposer = useMemo(
    () => wrapComposerLines(draftGraphemes, cursor, provisionalBudget.composerTextWidth),
    [draftGraphemes, cursor, provisionalBudget.composerTextWidth],
  );
  const layout = computeLayout(width, height, wrappedComposer.rows.length, noticeLines.length);

  const isHelpOverlay = isDialogHelp(view.dialog);
  const maxHelpScroll = useMemo(
    () => getMaxHelpScroll(view.dialog, layout.columns, layout.bodyRows),
    [view.dialog, layout.columns, layout.bodyRows],
  );

  // Transcript visual rows & bounded scroll offset.
  const transcriptRows = useMemo(
    () =>
      buildTranscriptRows(view.lines, layout.columns, {
        compact: layout.isCompact,
        pending: view.pending,
        noColor: theme.noColor,
      }),
    [view.lines, layout.columns, layout.isCompact, view.pending, theme.noColor],
  );
  const [scrollOffset, setScrollOffset] = useState<number>(0);
  const liveScrollOffsetRef = useRef<number>(0);
  liveScrollOffsetRef.current = scrollOffset;
  const liveLayoutRef = useRef({
    columns: layout.columns,
    bodyRows: layout.bodyRows,
    transcriptRowCount: transcriptRows.length,
  });
  liveLayoutRef.current = {
    columns: layout.columns,
    bodyRows: layout.bodyRows,
    transcriptRowCount: transcriptRows.length,
  };
  const prevTotalRowsRef = useRef<number>(transcriptRows.length);

  useLayoutEffect(() => {
    const prev = prevTotalRowsRef.current;
    const curr = transcriptRows.length;
    prevTotalRowsRef.current = curr;
    if (view.lines.length === 0) {
      if (scrollOffset !== 0) setScrollOffset(0);
      return;
    }
    const maxScroll = Math.max(0, curr - layout.bodyRows);
    if (scrollOffset > 0 && curr > prev) {
      setScrollOffset((s) => Math.min(maxScroll, s + (curr - prev)));
    } else if (scrollOffset > maxScroll) {
      setScrollOffset(maxScroll);
    }
  }, [transcriptRows.length, view.lines.length, layout.bodyRows, scrollOffset]);

  const applyDraftEdit = useCallback(
    (nextGraphemes: string[], nextCursor: number) => {
      if (controller.getView().dialog) return;
      const clampedRaw = Math.max(0, Math.min(nextCursor, nextGraphemes.length));
      let targetUtf16 = 0;
      for (let i = 0; i < clampedRaw; i++) {
        targetUtf16 += nextGraphemes[i]!.length;
      }
      const nextText = nextGraphemes.join("");
      const resegmented = toGraphemes(nextText);
      let mappedCursor = 0;
      let utf16Offset = 0;
      while (mappedCursor < resegmented.length && utf16Offset < targetUtf16) {
        utf16Offset += resegmented[mappedCursor]!.length;
        mappedCursor++;
      }
      expectedDraftRef.current = nextText;
      liveDraftRef.current = {
        text: nextText,
        graphemes: resegmented,
        cursor: mappedCursor,
      };
      setCursorState(mappedCursor);
      historyIndexRef.current = null;
      // Compare with the controller, not this render's closure: several keys can arrive in one chunk.
      if (nextText !== controller.getView().draft) {
        controller.act({ type: "draft", text: nextText });
      }
    },
    [controller],
  );

  const moveCursorOnly = useCallback((nextCursor: number) => {
    const clamped = Math.max(0, Math.min(nextCursor, liveDraftRef.current.graphemes.length));
    liveDraftRef.current = { ...liveDraftRef.current, cursor: clamped };
    setCursorState(clamped);
  }, []);

  // Several keys can arrive before React renders the result of a thread switch.
  const syncLiveDraft = useCallback(() => {
    const { draft, draftKey } = controller.getView();
    if (draftKey === draftKeyRef.current && draft === expectedDraftRef.current) return;
    draftKeyRef.current = draftKey;
    rawPasteRef.current = null;
    const text = sanitizeControlText(draft, { multiline: true });
    const graphemes = toGraphemes(text);
    expectedDraftRef.current = draft;
    liveDraftRef.current = { text, graphemes, cursor: graphemes.length };
    historyIndexRef.current = null;
    draftStashRef.current = "";
    setCursorState(graphemes.length);
  }, [controller]);

  const sendIntent = useCallback(
    (intent: Intent) => {
      controller.act(intent);
      if (intent.type === "choose" || intent.type === "new") syncLiveDraft();
    },
    [controller, syncLiveDraft],
  );

  const insertText = useCallback(
    (text: string) => {
      const ins = toGraphemes(text);
      if (ins.length === 0) return;
      const cur = liveDraftRef.current;
      applyDraftEdit(
        [...cur.graphemes.slice(0, cur.cursor), ...ins, ...cur.graphemes.slice(cur.cursor)],
        cur.cursor + ins.length,
      );
    },
    [applyDraftEdit],
  );

  // Unbracketed multi-line paste in progress: when its last part arrived, and the trailing line
  // breaks held back so that a paste ending in a newline leaves no empty last line. `cr`: that part
  // ended in CR, so an LF starting the next one belongs to the same line break.
  const rawPasteRef = useRef<{ at: number; breaks: string; cr: boolean } | null>(null);
  const insertRawPaste = (input: string): void => {
    if (controller.getView().dialog) return;
    const prev = rawPasteRef.current;
    const part = prev?.cr && input.startsWith("\n") ? input.slice(1) : input;
    const prevBreaks = prev?.breaks ?? "";
    const cleanPart = sliceByGraphemes(
      sanitizeControlText(part, { multiline: true }),
      Math.max(0, MAX_PASTE_CHARS - prevBreaks.length),
    );
    const text = prevBreaks + cleanPart;
    const body = text.replace(/\n+$/, "");
    insertText(body);
    rawPasteRef.current = { at: performance.now(), breaks: text.slice(body.length), cr: input.endsWith("\r") };
  };

  // Track the dialog rendered on screen when a stdin chunk starts; drop the rest of any chunk
  // once the dialog identity changes (or if the live view has an unrendered dialog change).
  const renderedDialogRef = useRef<Dialog | undefined>(undefined);
  useEffect(() => {
    renderedDialogRef.current = view.dialog;
  }, [view.dialog]);

  const chunkGuardRef = useRef<{ dialog: Dialog | undefined; tainted: boolean } | null>(null);
  const taintChunk = useCallback(() => {
    if (chunkGuardRef.current) {
      chunkGuardRef.current.tainted = true;
    }
  }, []);
  const beginChunkEvent = useCallback((): { ok: true; view: View; dialog: Dialog | undefined } | { ok: false } => {
    const liveView = controller.getView();
    let guard = chunkGuardRef.current;
    if (guard === null) {
      const initialDialog = renderedDialogRef.current;
      guard = { dialog: initialDialog, tainted: liveView.dialog !== initialDialog };
      chunkGuardRef.current = guard;
      queueMicrotask(() => {
        chunkGuardRef.current = null;
      });
    } else if (liveView.dialog !== guard.dialog) {
      guard.tainted = true;
    }
    if (guard.tainted) {
      return { ok: false };
    }
    return { ok: true, view: liveView, dialog: guard.dialog };
  }, [controller]);

  const liveBeginChunkRef = useRef(beginChunkEvent);
  liveBeginChunkRef.current = beginChunkEvent;
  const liveSendIntentRef = useRef(sendIntent);
  liveSendIntentRef.current = sendIntent;

  // Detect F1 / F2 from Ink's raw input event stream (useInput strips function keys).
  useEffect(() => {
    if (!inputEmitter || typeof inputEmitter.on !== "function") return;
    const onRawInput = (seq: unknown) => {
      if (typeof seq !== "string") return;
      const chunk = liveBeginChunkRef.current();
      if (!chunk.ok || chunk.view.dialog) return;
      const fn = classifyRawSequence(seq);
      if (!fn) return;
      if (liveQuitArmedRef.current) {
        liveQuitArmedRef.current = false;
        setQuitArmed(false);
      }
      liveSendIntentRef.current({ type: fn === "f1" ? "help" : "threads" });
    };
    inputEmitter.on("input", onRawInput);
    return () => {
      inputEmitter.off("input", onRawInput);
    };
  }, [inputEmitter]);

  usePaste((rawPasted) => {
    const chunk = beginChunkEvent();
    if (!chunk.ok) return;
    const liveView = chunk.view;
    const liveDialog = liveView.dialog;
    const clean = sliceByGraphemes(
      sanitizeControlText(rawPasted, { multiline: !liveDialog }),
      MAX_PASTE_CHARS,
    );
    if (!clean) return;
    liveQuitArmedRef.current = false;
    setQuitArmed(false);
    rawPasteRef.current = null;
    syncLiveDraft();

    if (liveDialog) {
      if (isDialogFilterable(liveDialog, liveDialogRef.current.filterQuery)) {
        const nextQuery = liveDialogRef.current.filterQuery + clean;
        const nextFiltered = filterDialogItems(liveDialog.items, nextQuery);
        liveDialogRef.current = {
          ...liveDialogRef.current,
          filterQuery: nextQuery,
          filteredItems: nextFiltered,
          highlightIndex: 0,
        };
        setFilterState(nextQuery);
        setHighlightState(0);
      }
      return;
    }

    insertText(clean);
  });

  useInput((input, key) => {
    const chunk = beginChunkEvent();
    if (!chunk.ok) return;
    const liveView = chunk.view;
    const liveDialog = liveView.dialog;
    const plain = isPlainInput(key);

    if (liveDialog) {
      rawPasteRef.current = null;
      const liveIsHelp = isDialogHelp(liveDialog);
      const liveFilterable = isDialogFilterable(liveDialog, liveDialogRef.current.filterQuery);
      if (plain && input.length > 1) {
        // Help only scrolls, so a held j/k may arrive merged.
        if (liveIsHelp) {
          for (const char of input) {
            const curView = controller.getView();
            if (curView.dialog !== chunk.dialog) {
              taintChunk();
              return;
            }
            handleKey(char, key, curView);
          }
          return;
        }
        // Merged text with no filter to go into is a paste; its Enter or "y" must not answer.
        if (!liveFilterable && /[^\x00-\x1f\x7f]/.test(input)) return;
        // Several lines: filter text as a whole, never a choice.
        if (isUnbracketedPaste(input)) {
          handleKey(input, key, liveView);
          return;
        }
      }
    } else {
      const raw = rawPasteRef.current;
      const continues =
        raw !== null &&
        performance.now() - raw.at < PASTE_CONTINUES_MS &&
        (plain || (key.return && !key.meta && !key.shift && !key.ctrl && !key.super && !key.hyper));
      if (!continues) rawPasteRef.current = null;
      if (continues || (plain && isUnbracketedPaste(input))) {
        liveQuitArmedRef.current = false;
        setQuitArmed(false);
        syncLiveDraft();
        insertRawPaste(key.return ? "\r" : input);
        return;
      }
    }

    const presses = splitKeyPresses(input, key);
    for (const press of presses) {
      // Read the live view before every event of a chunk; drop the rest if the dialog changed.
      const curView = controller.getView();
      if (curView.dialog !== chunk.dialog) {
        taintChunk();
        return;
      }
      syncLiveDraft();
      let text = press.input;
      // "?" is the help key only while the composer is empty, also when more text follows it.
      while (
        !curView.dialog && text.length > 1 && isPlainInput(press.key) &&
        liveDraftRef.current.graphemes.length === 0 && toGraphemes(text)[0] === "?"
      ) {
        handleKey("?", press.key, curView);
        if (controller.getView().dialog !== chunk.dialog) {
          taintChunk();
          return;
        }
        text = text.slice(1);
      }
      handleKey(text, press.key, curView);
    }
  });

  function handleKey(input: string, key: Key, liveView: View): void {
    const liveDialog = liveView.dialog;
    const liveIsHelp = isDialogHelp(liveDialog);
    const liveMaxHelpScroll = getMaxHelpScroll(
      liveDialog,
      liveLayoutRef.current.columns,
      liveLayoutRef.current.bodyRows,
    );
    const dlg = liveDialogRef.current;
    const action = classifyKey(input, key, {
      hasDialog: Boolean(liveDialog),
      dialogKind: liveDialog?.kind,
      dialogItemCount: liveDialog?.items.length ?? 0,
      hasFilter: dlg.filterQuery.length > 0,
      hasDetail: Boolean(liveDialog?.detail),
      hasDraft: liveDraftRef.current.graphemes.length > 0,
    });

    if (action.kind === "noop") {
      return;
    }

    if (action.kind !== "ctrl_c" && liveQuitArmedRef.current) {
      liveQuitArmedRef.current = false;
      setQuitArmed(false);
    }

    switch (action.kind) {
      case "quit":
        sendIntent({ type: "quit" });
        return;

      case "ctrl_c":
        if (liveView.busy) {
          sendIntent({ type: "stop" });
        } else if (liveQuitArmedRef.current) {
          liveQuitArmedRef.current = false;
          setQuitArmed(false);
          sendIntent({ type: "quit" });
        } else {
          liveQuitArmedRef.current = true;
          setQuitArmed(true);
        }
        return;

      case "escape_or_stop":
        if (liveView.busy) {
          sendIntent({ type: "stop" });
        } else if (liveScrollOffsetRef.current > 0) {
          liveScrollOffsetRef.current = 0;
          setScrollOffset(0);
        } else {
          sendIntent({ type: "back" });
        }
        return;

      // Dialog actions
      case "dialog_back":
        if (dlg.filterQuery.length > 0 && liveDialog) {
          const nextFiltered = filterDialogItems(liveDialog.items, "");
          liveDialogRef.current = {
            ...dlg,
            filterQuery: "",
            filteredItems: nextFiltered,
            highlightIndex: 0,
          };
          setFilterState("");
          setHighlightState(0);
        } else {
          sendIntent({ type: "back" });
        }
        return;

      case "dialog_scroll": {
        const next = Math.max(0, Math.min(liveMaxHelpScroll, dlg.detailScroll + action.delta));
        liveDialogRef.current = { ...dlg, detailScroll: next };
        setDetailScrollState(next);
        return;
      }

      case "dialog_scroll_page": {
        const step = Math.max(1, liveLayoutRef.current.bodyRows - 3) * action.dir;
        const next = Math.max(0, Math.min(liveMaxHelpScroll, dlg.detailScroll + step));
        liveDialogRef.current = { ...dlg, detailScroll: next };
        setDetailScrollState(next);
        return;
      }

      case "dialog_move": {
        if (dlg.filteredItems.length === 0) return;
        const next = Math.max(
          0,
          Math.min(dlg.filteredItems.length - 1, dlg.highlightIndex + action.delta),
        );
        liveDialogRef.current = { ...dlg, highlightIndex: next };
        setHighlightState(next);
        return;
      }

      case "dialog_edge": {
        if (liveIsHelp) {
          const next = action.edge === "start" ? 0 : liveMaxHelpScroll;
          liveDialogRef.current = { ...dlg, detailScroll: next };
          setDetailScrollState(next);
          return;
        }
        if (dlg.filteredItems.length === 0) return;
        const next = action.edge === "start" ? 0 : dlg.filteredItems.length - 1;
        liveDialogRef.current = { ...dlg, highlightIndex: next };
        setHighlightState(next);
        return;
      }

      case "dialog_choose": {
        const chosen = dlg.filteredItems[dlg.highlightIndex];
        if (chosen) {
          sendIntent({ type: "choose", id: chosen.id });
        }
        return;
      }

      case "dialog_answer":
        if (dlg.filteredItems.some((i) => i.id === action.id)) sendIntent({ type: "choose", id: action.id });
        return;

      case "dialog_filter_append": {
        if (!liveDialog) return;
        const nextQuery = dlg.filterQuery + action.text;
        const nextFiltered = filterDialogItems(liveDialog.items, nextQuery);
        liveDialogRef.current = {
          ...dlg,
          filterQuery: nextQuery,
          filteredItems: nextFiltered,
          highlightIndex: 0,
        };
        setFilterState(nextQuery);
        setHighlightState(0);
        return;
      }

      case "dialog_filter_backspace":
        if (dlg.filterQuery.length > 0 && liveDialog) {
          const g = toGraphemes(dlg.filterQuery);
          const nextQuery = g.slice(0, -1).join("");
          const nextFiltered = filterDialogItems(liveDialog.items, nextQuery);
          liveDialogRef.current = {
            ...dlg,
            filterQuery: nextQuery,
            filteredItems: nextFiltered,
            highlightIndex: 0,
          };
          setFilterState(nextQuery);
          setHighlightState(0);
        }
        return;

      // Global composer intents
      case "cycle_harness":
        sendIntent({ type: "cycle", step: action.step });
        return;
      case "open_threads":
        sendIntent({ type: "threads" });
        return;
      case "open_actions":
        sendIntent({ type: "actions" });
        return;
      case "new_thread":
        sendIntent({ type: "new" });
        return;
      case "open_requests":
        sendIntent({ type: "requests" });
        return;
      case "open_help":
        sendIntent({ type: "help" });
        return;

      // Scroll
      case "scroll_lines": {
        const maxScroll = Math.max(0, liveLayoutRef.current.transcriptRowCount - liveLayoutRef.current.bodyRows);
        const next = Math.max(0, Math.min(maxScroll, liveScrollOffsetRef.current + action.delta));
        liveScrollOffsetRef.current = next;
        setScrollOffset(next);
        return;
      }
      case "scroll_page": {
        const maxScroll = Math.max(0, liveLayoutRef.current.transcriptRowCount - liveLayoutRef.current.bodyRows);
        const step = Math.max(1, liveLayoutRef.current.bodyRows - 2) * (action.dir === -1 ? 1 : -1);
        const next = Math.max(0, Math.min(maxScroll, liveScrollOffsetRef.current + step));
        liveScrollOffsetRef.current = next;
        setScrollOffset(next);
        return;
      }
      case "scroll_edge": {
        const maxScroll = Math.max(0, liveLayoutRef.current.transcriptRowCount - liveLayoutRef.current.bodyRows);
        const next = action.edge === "top" ? maxScroll : 0;
        liveScrollOffsetRef.current = next;
        setScrollOffset(next);
        return;
      }

      // Composer editing
      case "composer_insert":
        insertText(action.text);
        return;

      case "composer_newline":
        insertText("\n");
        return;

      case "composer_backspace": {
        const cur = liveDraftRef.current;
        if (cur.cursor === 0) return;
        const next = [
          ...cur.graphemes.slice(0, cur.cursor - 1),
          ...cur.graphemes.slice(cur.cursor),
        ];
        applyDraftEdit(next, cur.cursor - 1);
        return;
      }

      case "composer_delete": {
        const cur = liveDraftRef.current;
        if (cur.cursor >= cur.graphemes.length) return;
        const next = [
          ...cur.graphemes.slice(0, cur.cursor),
          ...cur.graphemes.slice(cur.cursor + 1),
        ];
        applyDraftEdit(next, cur.cursor);
        return;
      }

      case "composer_delete_word": {
        const cur = liveDraftRef.current;
        const res = deleteWordBackward(cur.graphemes, cur.cursor);
        applyDraftEdit(res.graphemes, res.cursor);
        return;
      }

      case "composer_kill_to_start": {
        const cur = liveDraftRef.current;
        const start = findLineBoundary(cur.graphemes, cur.cursor, "start");
        if (start === cur.cursor) return;
        const next = [...cur.graphemes.slice(0, start), ...cur.graphemes.slice(cur.cursor)];
        applyDraftEdit(next, start);
        return;
      }

      case "composer_kill_to_end": {
        const cur = liveDraftRef.current;
        const end = findLineBoundary(cur.graphemes, cur.cursor, "end");
        if (end === cur.cursor) return;
        const next = [...cur.graphemes.slice(0, cur.cursor), ...cur.graphemes.slice(end)];
        applyDraftEdit(next, cur.cursor);
        return;
      }

      case "composer_line_edge":
        moveCursorOnly(
          findLineBoundary(liveDraftRef.current.graphemes, liveDraftRef.current.cursor, action.edge),
        );
        return;

      case "composer_move_x": {
        const cur = liveDraftRef.current;
        if (!action.byWord) {
          moveCursorOnly(cur.cursor + action.delta);
          return;
        }
        let pos = cur.cursor;
        if (action.delta < 0) {
          while (pos > 0 && /\s/.test(cur.graphemes[pos - 1]!)) pos--;
          while (pos > 0 && !/\s/.test(cur.graphemes[pos - 1]!)) pos--;
        } else {
          while (pos < cur.graphemes.length && !/\s/.test(cur.graphemes[pos]!)) pos++;
          while (pos < cur.graphemes.length && /\s/.test(cur.graphemes[pos]!)) pos++;
        }
        moveCursorOnly(pos);
        return;
      }

      case "composer_move_y": {
        if (controller.getView().dialog) return;
        const cur = liveDraftRef.current;
        const moved = moveCursorVertical(cur.graphemes, cur.cursor, action.delta);
        if (moved !== null) {
          moveCursorOnly(moved);
          return;
        }
        // At top/bottom edge of draft: navigate prompt history.
        const hist = historyRef.current;
        if (hist.length === 0) return;

        if (action.delta < 0) {
          if (historyIndexRef.current === null) {
            draftStashRef.current = cur.text;
            historyIndexRef.current = hist.length - 1;
          } else if (historyIndexRef.current > 0) {
            historyIndexRef.current--;
          } else {
            return;
          }
          const entry = hist[historyIndexRef.current]!;
          const g = toGraphemes(entry);
          expectedDraftRef.current = entry;
          liveDraftRef.current = { text: entry, graphemes: g, cursor: g.length };
          setCursorState(g.length);
          controller.act({ type: "draft", text: entry });
        } else if (historyIndexRef.current !== null) {
          if (historyIndexRef.current < hist.length - 1) {
            historyIndexRef.current++;
            const entry = hist[historyIndexRef.current]!;
            const g = toGraphemes(entry);
            expectedDraftRef.current = entry;
            liveDraftRef.current = { text: entry, graphemes: g, cursor: g.length };
            setCursorState(g.length);
            controller.act({ type: "draft", text: entry });
          } else {
            historyIndexRef.current = null;
            const restored = draftStashRef.current;
            const g = toGraphemes(restored);
            expectedDraftRef.current = restored;
            liveDraftRef.current = { text: restored, graphemes: g, cursor: g.length };
            setCursorState(g.length);
            controller.act({ type: "draft", text: restored });
          }
        }
        return;
      }

      case "composer_submit": {
        const trimmed = liveDraftRef.current.text.trim();
        if (trimmed.length === 0) return;
        const hist = historyRef.current;
        if (hist[hist.length - 1] !== liveDraftRef.current.text) {
          hist.push(liveDraftRef.current.text);
          if (hist.length > MAX_HISTORY) hist.shift();
        }
        historyIndexRef.current = null;
        draftStashRef.current = "";
        liveScrollOffsetRef.current = 0;
        setScrollOffset(0);
        sendIntent({ type: "submit" });
        return;
      }
    }
  }

  const activeHarness = view.harnesses.find((h) => h.id === view.selected);
  const dialogFilterable = isDialogFilterable(view.dialog, filterQuery);
  const canCycle = !view.busy && view.harnesses.length > 1;
  const hasDraft = draftGraphemes.length > 0;

  const frame = (
    <Box
      flexDirection="column"
      flexShrink={0}
      {...(propColumns !== undefined ? { width: layout.columns } : {})}
      height={layout.rows}
      overflow="hidden"
    >
      <Header
        project={view.project}
        thread={view.thread}
        harnesses={view.harnesses}
        selected={view.selected}
        width={layout.columns}
        compact={layout.isCompact}
        theme={theme}
      />

      {view.dialog ? (
        <PickerDialog
          dialog={view.dialog}
          filteredItems={filteredItems}
          highlightIndex={highlightIndex}
          filterQuery={filterQuery}
          detailScroll={detailScroll}
          bodyRows={layout.bodyRows}
          width={layout.columns}
          theme={theme}
        />
      ) : (
        <Transcript
          rows={transcriptRows}
          bodyRows={layout.bodyRows}
          scrollOffset={scrollOffset}
          width={layout.columns}
          compact={layout.isCompact}
          project={view.project}
          harnesses={view.harnesses}
          selected={view.selected}
          busy={view.busy}
          canCycle={canCycle}
          hasDraft={hasDraft}
          theme={theme}
        />
      )}

      <Composer
        wrapped={wrappedComposer}
        hasDraft={hasDraft}
        composerRows={layout.composerRows}
        noticeRows={layout.noticeRows}
        noticeLines={noticeLines}
        showMeta={layout.metaRows > 0}
        width={layout.columns}
        compact={layout.isCompact}
        harnessLabel={activeHarness?.label}
        model={view.model}
        mode={view.mode}
        status={view.status}
        busy={view.busy}
        canCycle={canCycle}
        pending={view.pending}
        spinnerChar={SPINNER_FRAMES[spinnerIndex] ?? "⠋"}
        scrollOffset={scrollOffset}
        hasDialog={Boolean(view.dialog)}
        theme={theme}
      />

      {layout.footerRows > 0 ? (
        <Footer
          width={layout.columns}
          hasDialog={Boolean(view.dialog)}
          dialogKind={view.dialog?.kind}
          dialogIsHelp={isHelpOverlay}
          dialogFilterable={dialogFilterable}
          dialogHasFilter={filterQuery.length > 0}
          dialogHasMatches={filteredItems.length > 0}
          busy={view.busy}
          canCycle={canCycle}
          hasDraft={hasDraft}
          pending={view.pending}
          theme={theme}
        />
      ) : null}
    </Box>
  );
  const realRows = propRows ?? windowSize.rows;
  if (realRows >= layout.rows) return frame;
  // The window is shorter than the smallest frame: show its bottom, where the composer is,
  // instead of letting the terminal scroll.
  return (
    <Box flexDirection="column" justifyContent="flex-end" height={Math.max(1, realRows)} overflow="hidden">
      {frame}
    </Box>
  );
}
