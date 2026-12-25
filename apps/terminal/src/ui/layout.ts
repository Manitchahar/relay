import type { Line } from "../api.ts";
import { renderMarkdown, type TextSpan } from "./markdown.ts";
import { displayWidth, sanitizeControlText, toGraphemes, truncateEnd, wrapTextLines } from "./text.ts";

export interface LayoutBudget {
  columns: number;
  rows: number;
  isCompact: boolean;
  isTiny: boolean;
  headerRows: number;
  noticeRows: number;
  metaRows: number;
  composerRows: number;
  maxComposerRows: number;
  composerTextWidth: number;
  bodyRows: number;
  footerRows: number;
}

export interface TranscriptVisualRow {
  key: string;
  role: Line["role"];
  prefix: string;
  text: string;
  spans?: readonly TextSpan[] | undefined;
  isHeaderLine: boolean;
  isActionCue?: boolean;
  isFailed?: boolean;
}

const MAX_BUFFER_ROWS = 2000;
const MAX_LINE_CACHE = 4096;
// A streaming reply adds a longer key on every update, so the entry cap alone does not bound memory.
const MAX_LINE_CACHE_CHARS = 1_000_000;

type CachedRowTemplate = Omit<TranscriptVisualRow, "key">;

interface LineWeakCacheEntry {
  role: Line["role"];
  label: string | undefined;
  text: string;
  width: number;
  compact: boolean;
  noColor: boolean;
  rows: readonly CachedRowTemplate[];
}

const lineObjCache = new WeakMap<Line, LineWeakCacheEntry>();
const lineTextCache = new Map<string, readonly CachedRowTemplate[]>();
let lineCacheChars = 0;

function dropOldestLine(): void {
  const oldestKey = lineTextCache.keys().next().value;
  if (oldestKey === undefined) return;
  lineTextCache.delete(oldestKey);
  lineCacheChars -= oldestKey.length;
}

/** Sizes of the line cache, for tests. */
export const lineCacheStats = (): { entries: number; chars: number } => ({ entries: lineTextCache.size, chars: lineCacheChars });

/**
 * Compute responsive frame row and column budgets.
 */
export function computeLayout(
  columns: number,
  rows: number,
  composerLineCount: number,
  noticeLineCount = 0,
): LayoutBudget {
  const cols = Math.max(20, Math.floor(columns));
  const totalRows = Math.max(6, Math.floor(rows));
  const isCompact = cols < 60 || totalRows < 16;
  const isTiny = cols < 38 || totalRows < 9;

  const headerRows = 1;
  const footerRows = totalRows >= 7 ? 1 : 0;
  const metaRows = totalRows >= 9 ? 1 : 0;

  let maxComposerRows = 6;
  if (totalRows <= 10) maxComposerRows = 2;
  else if (totalRows <= 15) maxComposerRows = 3;
  else if (totalRows === 16) maxComposerRows = 4;
  else if (totalRows <= 28) maxComposerRows = 5;

  const composerRows = Math.min(maxComposerRows, Math.max(1, composerLineCount));
  const maxNoticeRows = totalRows >= 18 ? 3 : totalRows >= 10 ? 2 : 1;
  const availForNotice = Math.max(0, totalRows - headerRows - metaRows - composerRows - footerRows - 2);
  const noticeRows = Math.min(Math.max(0, noticeLineCount), maxNoticeRows, availForNotice);
  const bodyRows = Math.max(2, totalRows - headerRows - noticeRows - metaRows - composerRows - footerRows);
  // Reserve 2 columns for prompt glyph ("❯ ") and 1 column for trailing cursor.
  const composerTextWidth = Math.max(4, cols - 3);

  return {
    columns: cols,
    rows: totalRows,
    isCompact,
    isTiny,
    headerRows,
    noticeRows,
    metaRows,
    composerRows,
    maxComposerRows,
    composerTextWidth,
    bodyRows,
    footerRows,
  };
}

function wrapWithLead(text: string, firstWidth: number, contWidth: number): string[] {
  const clean = sanitizeControlText(text, { multiline: true });
  const paragraphs = clean.split("\n");
  const out: string[] = [];

  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p]!;
    if (p === 0) {
      if (para === "") {
        out.push("");
        continue;
      }
      const firstPass = wrapTextLines(para, Math.max(4, firstWidth));
      const line0 = firstPass[0] ?? "";
      const paraGraphemes = toGraphemes(para);
      const consumed = toGraphemes(line0).length;
      out.push(paraGraphemes.slice(0, consumed).join(""));
      const tail = paraGraphemes.slice(consumed).join("").replace(/^\s+/, "");
      if (tail.length > 0) {
        out.push(...wrapTextLines(tail, Math.max(4, contWidth)));
      }
    } else {
      out.push(...wrapTextLines(para, Math.max(4, contWidth)));
    }
  }

  return out.length > 0 ? out : [""];
}

function defaultSpeakerLabel(role: Line["role"], rawLabel?: string): string {
  const clean = rawLabel ? sanitizeControlText(rawLabel, { multiline: false }).trim() : "";
  if (clean.length > 0) return clean;
  switch (role) {
    case "user":
      return "you";
    case "assistant":
      return "agent";
    case "tool":
      return "tool";
    case "system":
      return "system";
  }
}

function isRequestLine(line: Line): boolean {
  if (line.role !== "system" || !line.label) return false;
  const label = sanitizeControlText(line.label, { multiline: false }).trim().toLowerCase();
  return label === "approval" || label === "question" || label === "request";
}

function isFailedToolLine(line: Line): boolean {
  const lbl = line.label
    ? sanitizeControlText(line.label, { multiline: false }).trim().toLowerCase()
    : "";
  if (lbl === "failed" || lbl === "error" || lbl === "cancelled" || lbl === "interrupted") {
    return true;
  }
  if (lbl !== "completed") {
    const txt = sanitizeControlText(line.text, { multiline: false }).trim().toLowerCase();
    if (/^(?:failed|error)\b[:\s-]|\[(failed|error)\]/i.test(txt)) {
      return true;
    }
  }
  return false;
}

function computeLineRows(
  line: Line,
  width: number,
  compact: boolean,
  noColor: boolean,
): readonly CachedRowTemplate[] {
  const label = truncateEnd(
    defaultSpeakerLabel(line.role, line.label),
    Math.max(6, Math.floor(width / 3)),
  );

  if (line.role === "tool") {
    const failed = isFailedToolLine(line);
    const glyph = failed ? "✕" : "⚙";
    const leadPrefix = compact
      ? failed
        ? `${glyph} failed · `
        : `${glyph} `
      : `${glyph} ${label} · `;
    const firstAvail = Math.max(1, width - displayWidth(leadPrefix));
    const collapsed = sanitizeControlText(line.text, { multiline: false })
      .replace(/\s+/g, " ")
      .trim();
    const singleRowText = truncateEnd(collapsed, firstAvail);
    return [
      {
        role: "tool",
        prefix: leadPrefix,
        text: singleRowText,
        isHeaderLine: true,
        isFailed: failed,
      },
    ];
  }

  if (line.role === "assistant") {
    const leadPrefix = compact ? `${label}: ` : `◆ ${label}  `;
    const contPrefix = "  ";
    const firstAvail = Math.max(1, width - displayWidth(leadPrefix));
    const contAvail = Math.max(1, width - displayWidth(contPrefix));
    const rendered = renderMarkdown(line.text, {
      firstWidth: firstAvail,
      contWidth: contAvail,
      noColor,
    });

    if (rendered.inlineStart) {
      return rendered.rows.map((r, idx) => ({
        role: "assistant",
        prefix: idx === 0 ? leadPrefix : contPrefix,
        text: r.text,
        spans: r.spans,
        isHeaderLine: idx === 0,
      }));
    }

    const headerPrefix = compact ? `${label}:` : `◆ ${label}`;
    const out: CachedRowTemplate[] = [
      {
        role: "assistant",
        prefix: headerPrefix,
        text: "",
        isHeaderLine: true,
      },
    ];
    for (const r of rendered.rows) {
      out.push({
        role: "assistant",
        prefix: contPrefix,
        text: r.text,
        spans: r.spans,
        isHeaderLine: false,
      });
    }
    return out;
  }

  // User and system lines remain literal.
  let leadPrefix: string;
  let contPrefix: string;
  if (line.role === "user") {
    leadPrefix = compact ? `${label}: ` : `┃ ${label}  `;
    contPrefix = compact ? "  " : "┃ ";
  } else {
    leadPrefix = compact ? "• " : `• ${label} · `;
    contPrefix = "  ";
  }

  const firstAvail = Math.max(1, width - displayWidth(leadPrefix));
  const contAvail = Math.max(1, width - displayWidth(contPrefix));
  const wrapped = wrapWithLead(line.text, firstAvail, contAvail);
  return wrapped.map((text, r) => ({
    role: line.role,
    prefix: r === 0 ? leadPrefix : contPrefix,
    text,
    isHeaderLine: r === 0,
  }));
}

function freezeRowTemplates(rows: readonly CachedRowTemplate[]): readonly CachedRowTemplate[] {
  for (const row of rows) {
    if (row.spans) {
      for (const span of row.spans) {
        Object.freeze(span);
      }
      Object.freeze(row.spans);
    }
    Object.freeze(row);
  }
  return Object.freeze(rows);
}

function formatPendingCue(
  width: number,
  pending: number,
  compact: boolean,
  attached: boolean,
): { prefix: string; text: string } {
  if (attached) {
    const prefix = "  ";
    const avail = Math.max(1, width - displayWidth(prefix));
    if (pending <= 1) {
      return { prefix, text: truncateEnd("▸ ^R answer", avail) };
    }
    const countSuffix = `(${pending} pending)`;
    for (const candidate of [`▸ ^R answer ${countSuffix}`, `▸ ^R ${countSuffix}`, countSuffix]) {
      if (displayWidth(candidate) <= avail) return { prefix, text: candidate };
    }
    return { prefix, text: truncateEnd(countSuffix, avail) };
  }

  const fullPrefix = compact ? "• " : "• request · ";
  if (pending <= 1) {
    for (const prefix of [fullPrefix, "• "]) {
      if (displayWidth(prefix + "^R answer") <= width) return { prefix, text: "^R answer" };
    }
    return { prefix: "• ", text: truncateEnd("^R answer", Math.max(1, width - 2)) };
  }

  const countSuffix = `(${pending} pending)`;
  const candidates: readonly { prefix: string; text: string }[] = [
    { prefix: fullPrefix, text: `^R answer ${countSuffix}` },
    { prefix: fullPrefix, text: `^R ${countSuffix}` },
    { prefix: "• ", text: `^R answer ${countSuffix}` },
    { prefix: "• ", text: `^R ${countSuffix}` },
    { prefix: "• ", text: countSuffix },
    { prefix: "", text: countSuffix },
  ];
  for (const candidate of candidates) {
    if (displayWidth(candidate.prefix + candidate.text) <= width) return candidate;
  }
  return { prefix: "", text: truncateEnd(countSuffix, Math.max(1, width)) };
}

function getCachedLineRows(
  line: Line,
  width: number,
  compact: boolean,
  noColor: boolean,
): readonly CachedRowTemplate[] {
  const objHit = lineObjCache.get(line);
  if (
    objHit &&
    objHit.role === line.role &&
    objHit.label === line.label &&
    objHit.text === line.text &&
    objHit.width === width &&
    objHit.compact === compact &&
    objHit.noColor === noColor
  ) {
    return objHit.rows;
  }

  const labelPart = line.label === undefined ? "-1:" : `${line.label.length}:${line.label}`;
  const contentKey = `${line.role.length}:${line.role}|${labelPart}|${width}|${compact ? 1 : 0}|${noColor ? 1 : 0}|${line.text}`;
  let rows = lineTextCache.get(contentKey);
  if (rows) {
    // Refresh LRU order.
    lineTextCache.delete(contentKey);
    lineTextCache.set(contentKey, rows);
  } else {
    rows = freezeRowTemplates(computeLineRows(line, width, compact, noColor));
    if (lineTextCache.size >= MAX_LINE_CACHE) {
      dropOldestLine();
    }
    lineTextCache.set(contentKey, rows);
    lineCacheChars += contentKey.length;
    while (lineCacheChars > MAX_LINE_CACHE_CHARS && lineTextCache.size > 1) dropOldestLine();
  }

  lineObjCache.set(line, {
    role: line.role,
    label: line.label,
    text: line.text,
    width,
    compact,
    noColor,
    rows,
  });
  return rows;
}

/**
 * Convert transcript lines into bounded, control-safe visual rows fitted to width.
 */
/** Blank row before a line; consecutive tool calls read as one group. */
function hasGap(lines: readonly Line[], i: number, compact: boolean): boolean {
  if (i === 0 || compact) return false;
  return !(lines[i]!.role === "tool" && lines[i - 1]!.role === "tool");
}

export function buildTranscriptRows(
  lines: readonly Line[],
  width: number,
  options?: { compact?: boolean; pending?: number | undefined; noColor?: boolean | undefined },
): TranscriptVisualRow[] {
  const compact = options?.compact ?? width < 58;
  const pending = options?.pending ?? 0;
  const noColor = options?.noColor ?? Boolean(process.env.NO_COLOR && process.env.NO_COLOR !== "");
  if (lines.length === 0) return [];

  let lastRequestIdx = -1;
  if (pending > 0) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (isRequestLine(lines[i]!)) {
        lastRequestIdx = i;
        break;
      }
    }
  }

  const perLine: (readonly CachedRowTemplate[])[] = new Array(lines.length);
  let totalRows = 0;
  for (let i = 0; i < lines.length; i++) {
    const lineRows = getCachedLineRows(lines[i]!, width, compact, noColor);
    perLine[i] = lineRows;
    if (hasGap(lines, i, compact)) totalRows++;
    totalRows += lineRows.length;
    if (pending > 0 && i === lastRequestIdx) totalRows++;
  }
  const hasTrailingCue = pending > 0 && lastRequestIdx === -1;
  if (hasTrailingCue) totalRows++;

  let skip = Math.max(0, totalRows - MAX_BUFFER_ROWS);
  const rows: TranscriptVisualRow[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (hasGap(lines, i, compact)) {
      if (skip > 0) {
        skip--;
      } else {
        rows.push({
          key: `gap-${i}`,
          role: line.role,
          prefix: "",
          text: "",
          isHeaderLine: false,
        });
      }
    }

    const lineRows = perLine[i]!;
    if (skip >= lineRows.length) {
      skip -= lineRows.length;
    } else {
      for (let r = skip; r < lineRows.length; r++) {
        const tmpl = lineRows[r]!;
        rows.push({
          key: `line-${i}-${r}`,
          ...tmpl,
        });
      }
      skip = 0;
    }

    if (pending > 0 && i === lastRequestIdx) {
      if (skip > 0) {
        skip--;
      } else {
        const cue = formatPendingCue(width, pending, compact, true);
        rows.push({
          key: `line-${i}-pending`,
          role: "system",
          prefix: cue.prefix,
          text: cue.text,
          isHeaderLine: false,
          isActionCue: true,
        });
      }
    }
  }

  if (hasTrailingCue && skip === 0) {
    const cue = formatPendingCue(width, pending, compact, false);
    rows.push({
      key: "pending-request-cue",
      role: "system",
      prefix: cue.prefix,
      text: cue.text,
      isHeaderLine: true,
      isActionCue: true,
    });
  }

  return rows;
}
