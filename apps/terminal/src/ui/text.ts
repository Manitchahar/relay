import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// OSC, DCS/PM/APC, 7-bit/8-bit CSI, and 2-byte ESC sequences.
const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g;
const ANSI_STRING_SEQ_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|$)/g;
const ANSI_CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]?/g;
const ANSI_ESC_RE = /\x1b(?:[ -/]+[@-~]|[@-Z\\-_])?/g;
const BIDI_CONTROL_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const C0_C1_OTHER_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Strip ANSI escape sequences and unsafe control characters from untrusted text.
 */
export function sanitizeControlText(input: string, options?: { multiline?: boolean }): string {
  if (!input) return "";
  const multiline = options?.multiline ?? false;

  // Replace unpaired surrogates first so stripping control sequences never fuses them into a pair.
  let text = input
    .replace(LONE_SURROGATE_RE, "\uFFFD")
    .replace(ANSI_OSC_RE, "")
    .replace(ANSI_STRING_SEQ_RE, "")
    .replace(ANSI_CSI_RE, "")
    .replace(ANSI_ESC_RE, "")
    .replace(BIDI_CONTROL_RE, "");

  text = text.replace(/\r\n?/g, multiline ? "\n" : " ");
  text = text.replace(/\t/g, "  ");
  text = text.replace(C0_C1_OTHER_RE, "");
  if (!multiline) {
    text = text.replace(/\n/g, " ");
  }
  return text;
}

/**
 * Segment text into user-perceived grapheme clusters.
 */
export function toGraphemes(text: string): string[] {
  if (!text) return [];
  return Array.from(GRAPHEME_SEGMENTER.segment(text), (part) => part.segment);
}

/**
 * Measure terminal cell width of sanitized text.
 */
export function displayWidth(text: string): number {
  if (!text) return 0;
  return stringWidth(text);
}

/**
 * Slice text to at most maxCodeUnits UTF-16 code units without cutting inside
 * a grapheme cluster (or surrogate pair / combining sequence).
 */
export function sliceByGraphemes(text: string, maxCodeUnits: number): string {
  if (maxCodeUnits <= 0 || !text) return "";
  if (text.length <= maxCodeUnits) return text;
  let end = 0;
  for (const part of GRAPHEME_SEGMENTER.segment(text)) {
    const nextEnd = part.index + part.segment.length;
    if (nextEnd > maxCodeUnits) break;
    end = nextEnd;
  }
  return text.slice(0, end);
}

/**
 * Truncate text at a grapheme boundary so its display width is at most maxCols.
 */
export function truncateEnd(text: string, maxCols: number, ellipsis = "…"): string {
  if (maxCols <= 0) return "";
  const clean = sanitizeControlText(text, { multiline: false });
  if (displayWidth(clean) <= maxCols) return clean;

  const ellipsisWidth = displayWidth(ellipsis);
  if (maxCols <= ellipsisWidth) {
    let out = "";
    let used = 0;
    for (const g of toGraphemes(clean)) {
      const w = displayWidth(g);
      if (used + w > maxCols) break;
      out += g;
      used += w;
    }
    return out;
  }

  const budget = maxCols - ellipsisWidth;
  let out = "";
  let used = 0;
  for (const g of toGraphemes(clean)) {
    const w = displayWidth(g);
    if (used + w > budget) break;
    out += g;
    used += w;
  }
  return out + ellipsis;
}

/**
 * Truncate a title at a word boundary with an ellipsis; if the first word alone
 * exceeds the budget, cut inside it at a grapheme boundary.
 */
export function truncateTitle(text: string, maxCols: number, ellipsis = "…"): string {
  if (maxCols <= 0) return "";
  const clean = sanitizeControlText(text, { multiline: false });
  if (displayWidth(clean) <= maxCols) return clean;

  const ellipsisWidth = displayWidth(ellipsis);
  if (maxCols <= ellipsisWidth) {
    return truncateEnd(clean, maxCols, ellipsis);
  }

  const budget = maxCols - ellipsisWidth;
  const graphemes = toGraphemes(clean);
  let fitCount = 0;
  let used = 0;
  for (const g of graphemes) {
    const w = displayWidth(g);
    if (used + w > budget) break;
    used += w;
    fitCount++;
  }

  if (fitCount === 0) {
    return ellipsis;
  }

  let cutAt = fitCount;
  const prevIsSpace = /\s/.test(graphemes[fitCount - 1]!);
  const nextIsSpace = fitCount < graphemes.length && /\s/.test(graphemes[fitCount]!);
  if (!prevIsSpace && !nextIsSpace) {
    let ws = fitCount - 1;
    while (ws >= 0 && !/\s/.test(graphemes[ws]!)) ws--;
    if (ws > 0 && graphemes.slice(0, ws).some((g) => !/\s/.test(g))) {
      cutAt = ws;
    }
  }

  let end = cutAt;
  while (end > 0 && /\s/.test(graphemes[end - 1]!)) end--;
  if (end === 0) end = cutAt;

  const out = graphemes.slice(0, end).join("") + ellipsis;
  return displayWidth(out) <= maxCols ? out : truncateEnd(clean, maxCols, ellipsis);
}

/**
 * Wrap sanitized multiline text to at most maxCols columns per line.
 */
export function wrapTextLines(text: string, maxCols: number): string[] {
  const width = Math.max(1, maxCols);
  const clean = sanitizeControlText(text, { multiline: true });
  if (clean === "") return [""];
  const wrapped = wrapAnsi(clean, width, {
    hard: true,
    trim: false,
    wordWrap: true,
  });
  return wrapped.split("\n");
}

export interface ComposerVisualRow {
  start: number;
  end: number;
  graphemes: string[];
  cells: number;
}

export interface ComposerWrapped {
  rows: ComposerVisualRow[];
  cursorRow: number;
  cursorCol: number;
}

/**
 * Wrap composer graphemes into bounded visual rows using word boundaries
 * (falling back to grapheme boundaries for long tokens) and locate the cursor.
 */
export function wrapComposerLines(
  graphemes: string[],
  cursorInput: number,
  maxCols: number,
): ComposerWrapped {
  const width = Math.max(1, maxCols);
  const cursor = Math.max(0, Math.min(cursorInput, graphemes.length));

  const rows: ComposerVisualRow[] = [];
  let cursorRow = 0;
  let cursorCol = 0;
  let cursorFound = false;

  const pushGrapheme = (
    row: ComposerVisualRow,
    g: string,
    index: number,
    w: number,
  ): void => {
    if (cursor === index && !cursorFound) {
      cursorRow = rows.length;
      cursorCol = row.graphemes.length;
      cursorFound = true;
    }
    row.graphemes.push(g);
    row.end = index + 1;
    row.cells += w;
  };

  // Split into logical lines first so newlines always start a fresh row.
  let lineStart = 0;
  while (lineStart <= graphemes.length) {
    let lineEnd = lineStart;
    while (lineEnd < graphemes.length && graphemes[lineEnd] !== "\n") {
      lineEnd++;
    }

    let current: ComposerVisualRow = { start: lineStart, end: lineStart, graphemes: [], cells: 0 };
    let i = lineStart;
    while (i < lineEnd) {
      const g = graphemes[i]!;
      if (/\s/.test(g)) {
        const w = Math.max(0, displayWidth(g));
        if (current.graphemes.length > 0 && current.cells + w > width) {
          rows.push(current);
          current = { start: i, end: i, graphemes: [], cells: 0 };
        }
        pushGrapheme(current, g, i, w);
        i++;
        continue;
      }

      // Collect a contiguous non-whitespace word so we wrap between words whenever possible.
      let wordEnd = i;
      let wordWidth = 0;
      while (wordEnd < lineEnd && !/\s/.test(graphemes[wordEnd]!)) {
        wordWidth += Math.max(0, displayWidth(graphemes[wordEnd]!));
        wordEnd++;
      }

      if (current.graphemes.length > 0 && current.cells + wordWidth > width) {
        rows.push(current);
        current = { start: i, end: i, graphemes: [], cells: 0 };
      }

      for (let j = i; j < wordEnd; j++) {
        const wg = graphemes[j]!;
        const w = Math.max(0, displayWidth(wg));
        if (current.graphemes.length > 0 && current.cells + w > width) {
          rows.push(current);
          current = { start: j, end: j, graphemes: [], cells: 0 };
        }
        pushGrapheme(current, wg, j, w);
      }
      i = wordEnd;
    }

    if (cursor === lineEnd && !cursorFound) {
      cursorRow = rows.length;
      cursorCol = current.graphemes.length;
      cursorFound = true;
    }
    rows.push(current);

    if (lineEnd >= graphemes.length) break;
    lineStart = lineEnd + 1;
  }

  if (!cursorFound) {
    const lastIdx = Math.max(0, rows.length - 1);
    cursorRow = lastIdx;
    cursorCol = rows[lastIdx]?.graphemes.length ?? 0;
  }

  return { rows, cursorRow, cursorCol };
}

interface LogicalLine {
  start: number;
  end: number;
}

function getLogicalLines(graphemes: string[]): LogicalLine[] {
  const lines: LogicalLine[] = [];
  let start = 0;
  for (let i = 0; i < graphemes.length; i++) {
    if (graphemes[i] === "\n") {
      lines.push({ start, end: i });
      start = i + 1;
    }
  }
  lines.push({ start, end: graphemes.length });
  return lines;
}

/**
 * Move cursor to the previous or next logical line, or return null if at edge.
 */
export function moveCursorVertical(
  graphemes: string[],
  cursorInput: number,
  dir: -1 | 1,
): number | null {
  const cursor = Math.max(0, Math.min(cursorInput, graphemes.length));
  const lines = getLogicalLines(graphemes);
  let lineIdx = lines.length - 1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (cursor >= line.start && cursor <= line.end) {
      lineIdx = i;
      break;
    }
  }
  const targetIdx = lineIdx + dir;
  if (targetIdx < 0 || targetIdx >= lines.length) {
    return null;
  }
  const curLine = lines[lineIdx]!;
  const targetLine = lines[targetIdx]!;
  const col = cursor - curLine.start;
  return Math.min(targetLine.end, targetLine.start + col);
}

/**
 * Find the start or end grapheme index of the logical line containing cursor.
 */
export function findLineBoundary(
  graphemes: string[],
  cursorInput: number,
  edge: "start" | "end",
): number {
  const cursor = Math.max(0, Math.min(cursorInput, graphemes.length));
  const lines = getLogicalLines(graphemes);
  for (const line of lines) {
    if (cursor >= line.start && cursor <= line.end) {
      return edge === "start" ? line.start : line.end;
    }
  }
  return edge === "start" ? 0 : graphemes.length;
}

/**
 * Delete the word immediately before cursor (Ctrl+W behavior).
 */
export function deleteWordBackward(
  graphemes: string[],
  cursorInput: number,
): { graphemes: string[]; cursor: number } {
  const cursor = Math.max(0, Math.min(cursorInput, graphemes.length));
  if (cursor === 0) return { graphemes, cursor: 0 };

  let pos = cursor;
  while (pos > 0 && /\s/.test(graphemes[pos - 1]!)) {
    pos--;
  }
  while (pos > 0 && !/\s/.test(graphemes[pos - 1]!)) {
    pos--;
  }
  const next = [...graphemes.slice(0, pos), ...graphemes.slice(cursor)];
  return { graphemes: next, cursor: pos };
}
