import type { Key } from "ink";
import type { Dialog } from "../api.ts";
import { sanitizeControlText } from "./text.ts";

export type KeyAction =
  | { kind: "noop" }
  // Dialog / picker actions
  | { kind: "dialog_move"; delta: number }
  | { kind: "dialog_scroll"; delta: number }
  | { kind: "dialog_scroll_page"; dir: -1 | 1 }
  | { kind: "dialog_edge"; edge: "start" | "end" }
  | { kind: "dialog_choose" }
  | { kind: "dialog_answer"; id: "allow" | "decline" }
  | { kind: "dialog_filter_append"; text: string }
  | { kind: "dialog_filter_backspace" }
  | { kind: "dialog_back" }
  // Composer actions
  | { kind: "composer_insert"; text: string }
  | { kind: "composer_newline" }
  | { kind: "composer_backspace" }
  | { kind: "composer_delete" }
  | { kind: "composer_delete_word" }
  | { kind: "composer_kill_to_start" }
  | { kind: "composer_kill_to_end" }
  | { kind: "composer_move_x"; delta: -1 | 1; byWord?: boolean }
  | { kind: "composer_move_y"; delta: -1 | 1 }
  | { kind: "composer_line_edge"; edge: "start" | "end" }
  | { kind: "composer_submit" }
  // Transcript scroll
  | { kind: "scroll_lines"; delta: number }
  | { kind: "scroll_page"; dir: -1 | 1 }
  | { kind: "scroll_edge"; edge: "top" | "bottom" }
  // Global / controller intents
  | { kind: "cycle_harness"; step: 1 | -1 }
  | { kind: "open_threads" }
  | { kind: "open_actions" }
  | { kind: "new_thread" }
  | { kind: "open_requests" }
  | { kind: "open_help" }
  | { kind: "escape_or_stop" }
  | { kind: "ctrl_c" }
  | { kind: "quit" };

export interface KeyContext {
  hasDialog: boolean;
  dialogKind?: Dialog["kind"] | undefined;
  dialogItemCount: number;
  hasFilter: boolean;
  hasDetail: boolean;
  hasDraft?: boolean | undefined;
}

const F1_RAW_RE = /^\x1b(?:OP|\[P|\[11~|\[\[A|\[1;\d+(?::[12])?P|\[11;\d+(?::[12])?~)$/;
const F2_RAW_RE = /^\x1b(?:OQ|\[Q|\[12~|\[\[B|\[1;\d+(?::[12])?Q|\[12;\d+(?::[12])?~)$/;

/**
 * Identify function keys (F1/F2) from Ink's raw input event stream because
 * Ink's useInput strips function-key names from Key.
 */
export function classifyRawSequence(seq: string): "f1" | "f2" | null {
  if (F1_RAW_RE.test(seq)) return "f1";
  if (F2_RAW_RE.test(seq)) return "f2";
  return null;
}

export interface KeyPress {
  input: string;
  key: Key;
}

const CONTROL_SPLIT_RE = /([\x00-\x1f\x7f])/;

/** True for an event that is plain input: text and/or raw control bytes, no decoded key or modifier. */
export function isPlainInput(key: Key): boolean {
  return !(
    key.eventType === "release" || key.ctrl || key.meta || key.super || key.hyper ||
    key.return || key.escape || key.tab || key.backspace || key.delete ||
    key.upArrow || key.downArrow || key.leftArrow || key.rightArrow ||
    key.pageUp || key.pageDown || key.home || key.end
  );
}

/**
 * A line break with anything after it cannot be a final Enter: the terminal pasted several lines
 * without bracketed-paste markers. CRLF is never produced by the Enter key either.
 */
export function isUnbracketedPaste(input: string): boolean {
  return /\r[^\r]/.test(input);
}

/**
 * Ink reports everything read at once as one event, so quick keys arrive merged ("ab\x7f", "a\x01b\r").
 * Split such an event back into the key presses it was made of.
 */
export function splitKeyPresses(input: string, key: Key): KeyPress[] {
  // Two quick Esc presses read at once look like Alt+Esc. They are how a turn is stopped.
  if (key.escape && key.meta && input === "\x1b") {
    const escape = { input: "", key: { ...key, meta: false } };
    return [escape, escape];
  }
  if (input.length <= 1 || !isPlainInput(key)) return [{ input, key }];
  const parts = input.split(CONTROL_SPLIT_RE).filter((part) => part !== "");
  // A tab before text is pasted indentation; a tab with no text after it is the Tab key.
  const lastText = parts.findLastIndex((part) => !CONTROL_SPLIT_RE.test(part));
  const presses: KeyPress[] = [];
  let text = "";
  const flushText = (): void => {
    if (text) presses.push({ input: text, key });
    text = "";
  };
  parts.forEach((part, i) => {
    if (!CONTROL_SPLIT_RE.test(part) || (part === "\t" && i < lastText)) {
      text += part;
      return;
    }
    flushText();
    const code = part.charCodeAt(0);
    const base: Key = { ...key, shift: false };
    if (part === "\r") presses.push({ input: "", key: { ...base, return: true } });
    else if (part === "\n") presses.push({ input: "\n", key: base });
    else if (part === "\t") presses.push({ input: "", key: { ...base, tab: true } });
    else if (part === "\x08" || part === "\x7f") presses.push({ input: "", key: { ...base, backspace: true } });
    else if (code >= 1 && code <= 26) {
      presses.push({ input: String.fromCharCode(code + 96), key: { ...base, ctrl: true } });
    }
  });
  flushText();
  return presses;
}

/**
 * Classify a key event in the active focus scope (dialog > composer).
 */
export function classifyKey(input: string, key: Key, ctx: KeyContext): KeyAction {
  if (key.eventType === "release") {
    return { kind: "noop" };
  }

  const lower = input.toLowerCase();

  if (key.ctrl && lower === "q") {
    return { kind: "quit" };
  }

  if (key.super || key.hyper) {
    return { kind: "noop" };
  }

  // Alt only edits the draft; in a dialog, or with any other key, it does nothing.
  if (key.meta) {
    if (!ctx.hasDialog) {
      if (key.return) return { kind: "composer_newline" };
      if (key.backspace) return { kind: "composer_delete_word" };
      // macOS terminals send Option+Left/Right as Alt+b/f.
      const plainAlt = !key.ctrl && !key.shift;
      if (key.leftArrow || (plainAlt && input === "b")) return { kind: "composer_move_x", delta: -1, byWord: true };
      if (key.rightArrow || (plainAlt && input === "f")) return { kind: "composer_move_x", delta: 1, byWord: true };
    }
    return { kind: "noop" };
  }

  // Dialog / picker owns all keyboard focus while open.
  if (ctx.hasDialog) {
    if (key.escape || (key.ctrl && lower === "c")) {
      return { kind: "dialog_back" };
    }

    const isHelpOverlay = ctx.dialogKind === "help" || (ctx.dialogItemCount === 0 && ctx.hasDetail);
    if (isHelpOverlay) {
      if (key.upArrow || (key.tab && key.shift) || (!key.ctrl && !key.meta && input === "k")) {
        return { kind: "dialog_scroll", delta: -1 };
      }
      if (key.downArrow || (key.tab && !key.shift) || (!key.ctrl && !key.meta && input === "j")) {
        return { kind: "dialog_scroll", delta: 1 };
      }
      if (key.pageUp) {
        return { kind: "dialog_scroll_page", dir: -1 };
      }
      if (key.pageDown) {
        return { kind: "dialog_scroll_page", dir: 1 };
      }
      if (key.home) {
        return { kind: "dialog_edge", edge: "start" };
      }
      if (key.end) {
        return { kind: "dialog_edge", edge: "end" };
      }
      return { kind: "noop" };
    }

    if (key.return) {
      return { kind: "dialog_choose" };
    }
    if (key.upArrow || (key.tab && key.shift)) {
      return { kind: "dialog_move", delta: -1 };
    }
    if (key.downArrow || (key.tab && !key.shift)) {
      return { kind: "dialog_move", delta: 1 };
    }
    if (key.pageUp) {
      return { kind: "dialog_move", delta: -5 };
    }
    if (key.pageDown) {
      return { kind: "dialog_move", delta: 5 };
    }
    if (key.home) {
      return { kind: "dialog_edge", edge: "start" };
    }
    if (key.end) {
      return { kind: "dialog_edge", edge: "end" };
    }

    const compactDecision =
      ctx.dialogKind === "decision" ||
      ctx.dialogKind === "confirm" ||
      (ctx.dialogItemCount <= 3 && ctx.hasDetail && !ctx.hasFilter);
    if (compactDecision) {
      if (ctx.dialogKind === "decision" && !key.ctrl && !key.meta) {
        if (lower === "y") return { kind: "dialog_answer", id: "allow" };
        if (lower === "n") return { kind: "dialog_answer", id: "decline" };
      }
      if (key.leftArrow) return { kind: "dialog_move", delta: -1 };
      if (key.rightArrow) return { kind: "dialog_move", delta: 1 };
      return { kind: "noop" };
    }

    if (key.backspace) {
      return { kind: "dialog_filter_backspace" };
    }
    if (!key.ctrl && !key.meta && input.length > 0) {
      const clean = sanitizeControlText(input, { multiline: false });
      if (clean.length > 0) {
        return { kind: "dialog_filter_append", text: clean };
      }
    }
    return { kind: "noop" };
  }

  // Composer focus
  if (key.ctrl && lower === "c") {
    return { kind: "ctrl_c" };
  }
  if (key.escape) {
    return { kind: "escape_or_stop" };
  }
  if (key.tab) {
    return { kind: "cycle_harness", step: key.shift ? -1 : 1 };
  }
  if (key.ctrl && lower === "b") {
    return { kind: "open_threads" };
  }
  if (key.ctrl && lower === "p") {
    return { kind: "open_actions" };
  }
  if (key.ctrl && lower === "n") {
    return { kind: "new_thread" };
  }
  if (key.ctrl && lower === "r") {
    return { kind: "open_requests" };
  }
  if (input === "?" && !key.ctrl && !key.meta && !ctx.hasDraft) {
    return { kind: "open_help" };
  }

  // Newline keys: Ctrl+J (often arrives as '\n' in Ink 8), Alt+Enter, Shift+Enter.
  if ((key.ctrl && lower === "j") || input === "\n" || (key.return && (key.meta || key.shift))) {
    return { kind: "composer_newline" };
  }
  if (key.return) {
    return { kind: "composer_submit" };
  }

  // Transcript scroll
  if (key.pageUp) {
    return { kind: "scroll_page", dir: -1 };
  }
  if (key.pageDown) {
    return { kind: "scroll_page", dir: 1 };
  }
  if (key.ctrl && key.upArrow) {
    return { kind: "scroll_lines", delta: 1 };
  }
  if (key.ctrl && key.downArrow) {
    return { kind: "scroll_lines", delta: -1 };
  }
  if (key.ctrl && key.home) {
    return { kind: "scroll_edge", edge: "top" };
  }
  if (key.ctrl && key.end) {
    return { kind: "scroll_edge", edge: "bottom" };
  }

  // Composer cursor & editing
  if (key.backspace) {
    return { kind: "composer_backspace" };
  }
  if (key.delete) {
    return { kind: "composer_delete" };
  }
  if (key.ctrl && lower === "w") {
    return { kind: "composer_delete_word" };
  }
  if (key.ctrl && lower === "u") {
    return { kind: "composer_kill_to_start" };
  }
  if (key.ctrl && lower === "k") {
    return { kind: "composer_kill_to_end" };
  }
  if (key.home || (key.ctrl && lower === "a")) {
    return { kind: "composer_line_edge", edge: "start" };
  }
  if (key.end || (key.ctrl && lower === "e")) {
    return { kind: "composer_line_edge", edge: "end" };
  }
  if (key.leftArrow) {
    return { kind: "composer_move_x", delta: -1, byWord: key.ctrl || key.meta };
  }
  if (key.rightArrow) {
    return { kind: "composer_move_x", delta: 1, byWord: key.ctrl || key.meta };
  }
  if (key.upArrow) {
    return { kind: "composer_move_y", delta: -1 };
  }
  if (key.downArrow) {
    return { kind: "composer_move_y", delta: 1 };
  }

  if (!key.ctrl && !key.meta && input.length > 0) {
    const clean = sanitizeControlText(input, { multiline: false });
    if (clean.length > 0) {
      return { kind: "composer_insert", text: clean };
    }
  }

  return { kind: "noop" };
}
