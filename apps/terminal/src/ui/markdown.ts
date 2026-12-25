import { displayWidth, sanitizeControlText, toGraphemes, truncateEnd } from "./text.ts";

export type SpanTone =
  | "normal"
  | "heading"
  | "code"
  | "codeBlock"
  | "link"
  | "muted"
  | "marker"
  | "tableHeader"
  | "tableBorder"
  | "hr";

export interface TextSpan {
  text: string;
  tone?: SpanTone | undefined;
  bold?: boolean | undefined;
  italic?: boolean | undefined;
  strike?: boolean | undefined;
  underline?: boolean | undefined;
  dim?: boolean | undefined;
}

export interface RenderedMarkdownRow {
  spans: TextSpan[];
  text: string;
}

export interface MarkdownRenderResult {
  inlineStart: boolean;
  rows: RenderedMarkdownRow[];
}

type Align = "left" | "center" | "right";

type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "link"; children: InlineNode[]; url: string; showUrl: boolean };

interface ListItem {
  depth: number;
  ordered: boolean;
  marker: string;
  task?: "todo" | "done" | undefined;
  inlines: InlineNode[];
}

type BlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineNode[] }
  | { type: "paragraph"; inlines: InlineNode[] }
  | { type: "code"; lang: string; lines: string[]; closed: boolean }
  | { type: "blockquote"; blocks: BlockNode[] }
  | { type: "list"; items: ListItem[] }
  | { type: "table"; alignments: Align[]; headers: InlineNode[][]; rows: InlineNode[][][] }
  | { type: "hr" };

const ASCII_PRINTABLE_RE = /^[\x20-\x7e]*$/;
const FENCE_OPEN_RE = /^([ ]{0,3})(`{3,}|~{3,})(.*)$/;
const HR_RE = /^[ ]{0,3}(?:([-*_])(?:[ ]*\1){2,})[ ]*$/;
const HEADING_RE = /^[ ]{0,3}(#{1,6})(?:[ ]+(.*)|[ ]*)$/;
const BLOCKQUOTE_PREFIX_RE = /^[ ]{0,3}> ?/;
// Cap parser depth independently of screen width. The AST is reused on resize.
const MAX_BLOCKQUOTE_DEPTH = 64;
// Each link label is parsed on its own, so links inside links cost a full scan
// (and a stack frame) per level. Deeper ones stay visible as plain text.
const MAX_LINK_DEPTH = 32;
// Allow room for a nine-digit ordered-list marker, a space and a wide glyph.
const MIN_QUOTE_INNER_WIDTH = 13;
const UL_RE = /^([ ]*)([-*+])[ ]+(.*)$/;
const OL_RE = /^([ ]*)(\d{1,9})([.)])[ ]+(.*)$/;
const TASK_RE = /^\[([ xX])\](?:[ ]+(.*)|[ ]*)$/;
const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const HTTP_URL_RE = /^https?:\/\/\S+$/i;

const MAX_AST_CACHE = 1024;
// Bounds memory while a long reply streams: each update is a new, longer key.
const MAX_AST_CACHE_CHARS = 1_000_000;
const astCache = new Map<string, readonly BlockNode[]>();
let astCacheChars = 0;

function dropOldestAst(): void {
  const oldestKey = astCache.keys().next().value;
  if (oldestKey === undefined) return;
  astCache.delete(oldestKey);
  astCacheChars -= oldestKey.length;
}

/** Sizes of the parsed-Markdown cache, for tests. */
export const astCacheStats = (): { entries: number; chars: number } => ({ entries: astCache.size, chars: astCacheChars });

const MAX_GLYPH_WIDTH_CACHE = 4096;
const glyphWidthCache = new Map<string, number>();

function cellWidth(grapheme: string): number {
  if (grapheme.length === 1) {
    const code = grapheme.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
  }
  const cached = glyphWidthCache.get(grapheme);
  if (cached !== undefined) return cached;
  const w = Math.max(0, displayWidth(grapheme));
  if (glyphWidthCache.size >= MAX_GLYPH_WIDTH_CACHE) {
    const firstKey = glyphWidthCache.keys().next().value;
    if (firstKey !== undefined) glyphWidthCache.delete(firstKey);
  }
  glyphWidthCache.set(grapheme, w);
  return w;
}

function fastDisplayWidth(text: string): number {
  if (!text) return 0;
  if (ASCII_PRINTABLE_RE.test(text)) return text.length;
  return displayWidth(text);
}

// ---------------------------------------------------------------------------
// Inline parser
// ---------------------------------------------------------------------------

function isSpaceChar(ch: string): boolean {
  return ch === "" || /\s/.test(ch);
}

function isWordChar(ch: string): boolean {
  return ch !== "" && /[\p{L}\p{N}_]/u.test(ch);
}

function isPunctChar(ch: string): boolean {
  return ch !== "" && !isSpaceChar(ch) && !isWordChar(ch);
}

function isPathPunct(ch: string): boolean {
  return ch === "/" || ch === "\\" || ch === ".";
}

// Whether the whitespace-delimited token before a backslash contains a
// drive pattern such as "C:" (protecting paths like C:\Users\x from
// backslash unescaping) is tracked in parseInlines with a forward-only
// scan: winScanIdx never moves backwards, so all queries together cost
// O(text.length) instead of rescanning the token at every backslash.

type InlineToken =
  | { kind: "node"; node: InlineNode }
  | {
      kind: "delim";
      char: "*" | "_" | "~";
      count: number;
      origCount: number;
      canOpen: boolean;
      canClose: boolean;
    };

function mergeAdjacentText(nodes: InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (n.type === "text" && prev?.type === "text") {
      prev.text += n.text;
    } else {
      out.push(n);
    }
  }
  return out;
}

function tryMatchCodeSpan(text: string, start: number): { text: string; nextIdx: number } | null {
  let openLen = 0;
  while (start + openLen < text.length && text[start + openLen] === "`") {
    openLen++;
  }
  let i = start + openLen;
  while (i < text.length) {
    if (text[i] === "`") {
      let runLen = 0;
      while (i + runLen < text.length && text[i + runLen] === "`") {
        runLen++;
      }
      if (runLen === openLen) {
        let inner = text.slice(start + openLen, i);
        if (
          inner.length >= 2 &&
          inner.startsWith(" ") &&
          inner.endsWith(" ") &&
          !/^ +$/.test(inner)
        ) {
          inner = inner.slice(1, -1);
        }
        return { text: inner, nextIdx: i + runLen };
      }
      i += runLen;
    } else {
      i++;
    }
  }
  return null;
}

// Match results learned while scanning one text, reused by later "["
// attempts in the same parseInlines call. A scan records the match (or
// no-match at end-of-text) for every opener it visits, so a run of
// unmatched "[a" or "[a](" costs one scan total, not one scan per opener.
// Bracket steps depend only on position, so matches read off a scan are
// exactly what a scan from that opener would find. A "(" is only recorded
// when the scan reached it outside quotes, which is the state its own scan
// starts in, so its recorded match is likewise exact.
interface LinkMatchCaches {
  bracket: Map<number, number>;
  paren: Map<number, number>;
}

function tryMatchLink(
  text: string,
  start: number,
  caches: LinkMatchCaches,
): { label: string; url: string; nextIdx: number } | null {
  // text[start] === "["
  let i: number;
  const cachedBracket = caches.bracket.get(start);
  if (cachedBracket !== undefined) {
    if (cachedBracket < 0) return null;
    i = cachedBracket;
  } else {
    const openStack = [start];
    i = start + 1;
    let close = -1;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        const code = tryMatchCodeSpan(text, i);
        if (code) {
          i = code.nextIdx;
          continue;
        }
      }
      if (ch === "[") {
        openStack.push(i);
      } else if (ch === "]") {
        const open = openStack.pop()!;
        caches.bracket.set(open, i);
        if (openStack.length === 0) {
          close = i;
          break;
        }
      }
      i++;
    }
    if (close < 0) {
      for (const open of openStack) caches.bracket.set(open, -1);
      return null;
    }
    i = close;
  }
  if (i >= text.length || text[i] !== "]") return null;
  const label = text.slice(start + 1, i);
  if (text[i + 1] !== "(") return null;

  const parenIdx = i + 1;
  let j: number;
  const cachedParen = caches.paren.get(parenIdx);
  if (cachedParen !== undefined) {
    if (cachedParen < 0) return null;
    j = cachedParen;
  } else {
    const openStack = [parenIdx];
    j = parenIdx + 1;
    let inQuotes = false;
    let close = -1;
    while (j < text.length) {
      const ch = text[j]!;
      if (ch === "\\" && !inQuotes) {
        j += 2;
        continue;
      }
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (!inQuotes) {
        if (ch === "(") {
          openStack.push(j);
        } else if (ch === ")") {
          const open = openStack.pop()!;
          caches.paren.set(open, j);
          if (openStack.length === 0) {
            close = j;
            break;
          }
        }
      }
      j++;
    }
    if (close < 0) {
      for (const open of openStack) caches.paren.set(open, -1);
      return null;
    }
    j = close;
  }
  if (j >= text.length || text[j] !== ")") return null;

  let rawDest = text.slice(i + 2, j).trim();
  if (!rawDest) return null;

  // Strip optional <...> or trailing "title" / 'title'
  if (rawDest.startsWith("<")) {
    const closeAngle = rawDest.indexOf(">");
    if (closeAngle > 1) {
      rawDest = rawDest.slice(1, closeAngle).trim();
    }
  } else {
    const spaceIdx = rawDest.search(/\s/);
    if (spaceIdx > 0) {
      rawDest = rawDest.slice(0, spaceIdx);
    }
  }
  if (!rawDest) return null;

  return { label, url: rawDest, nextIdx: j + 1 };
}

export function parseInlines(text: string, linkDepth = 0): InlineNode[] {
  if (!text) return [];
  const tokens: InlineToken[] = [];
  let textBuf = "";

  const flushText = () => {
    if (textBuf) {
      tokens.push({ kind: "node", node: { type: "text", text: textBuf } });
      textBuf = "";
    }
  };

  const linkCaches: LinkMatchCaches = { bracket: new Map(), paren: new Map() };

  // Forward-only Windows-drive scan: winScanIdx only moves forward across
  // queries in this loop, so all queries together cost O(text.length).
  let winScanIdx = 0;
  let winTokenHasDrive = false;
  const hasWindowsDriveBefore = (slashIdx: number): boolean => {
    while (winScanIdx < slashIdx) {
      const idx = winScanIdx++;
      const c = text[idx]!;
      if (/\s/.test(c)) {
        winTokenHasDrive = false;
        continue;
      }
      if (
        c === ":" &&
        idx >= 1 &&
        /[A-Za-z]/.test(text[idx - 1]!) &&
        (idx === 1 || /[\s("'\[`*_]/.test(text[idx - 2]!))
      ) {
        winTokenHasDrive = true;
      }
    }
    return winTokenHasDrive;
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;

    // Backslash escape for Markdown punctuation (outside Windows paths).
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1]!;
      if (ASCII_PUNCT_RE.test(next) && !hasWindowsDriveBefore(i)) {
        textBuf += next;
        i += 2;
        continue;
      }
      textBuf += ch;
      i++;
      continue;
    }

    // Inline code span.
    if (ch === "`") {
      const matched = tryMatchCodeSpan(text, i);
      if (matched) {
        flushText();
        tokens.push({ kind: "node", node: { type: "code", text: matched.text } });
        i = matched.nextIdx;
        continue;
      }
      // Unmatched backtick run stays literal.
      while (i < text.length && text[i] === "`") {
        textBuf += "`";
        i++;
      }
      continue;
    }

    // Links: [label](url) (or image ![alt](url) -> treat ! literally or skip ! and render link).
    if (ch === "[") {
      const matched = linkDepth < MAX_LINK_DEPTH ? tryMatchLink(text, i, linkCaches) : null;
      if (matched) {
        flushText();
        const children = parseInlines(matched.label, linkDepth + 1);
        tokens.push({
          kind: "node",
          node: {
            type: "link",
            children: children.length > 0 ? children : [{ type: "text", text: matched.url }],
            url: matched.url,
            showUrl: HTTP_URL_RE.test(matched.url),
          },
        });
        i = matched.nextIdx;
        continue;
      }
      textBuf += "[";
      i++;
      continue;
    }

    // Emphasis / strikethrough delimiters: *, _, ~~
    if (ch === "*" || ch === "_" || ch === "~") {
      let count = 0;
      while (i + count < text.length && text[i + count] === ch) {
        count++;
      }
      const before = i > 0 ? text[i - 1]! : "";
      const after = i + count < text.length ? text[i + count]! : "";

      if (ch === "~") {
        if (count === 2) {
          const leftFlanking =
            !isSpaceChar(after) && (!isPunctChar(after) || isSpaceChar(before) || isPunctChar(before));
          const rightFlanking =
            !isSpaceChar(before) && (!isPunctChar(before) || isSpaceChar(after) || isPunctChar(after));
          if (leftFlanking || rightFlanking) {
            flushText();
            tokens.push({
              kind: "delim",
              char: "~",
              count: 2,
              origCount: 2,
              canOpen: leftFlanking,
              canClose: rightFlanking,
            });
            i += count;
            continue;
          }
        }
        textBuf += text.slice(i, i + count);
        i += count;
        continue;
      }

      const leftFlanking =
        !isSpaceChar(after) && (!isPunctChar(after) || isSpaceChar(before) || isPunctChar(before));
      const rightFlanking =
        !isSpaceChar(before) && (!isPunctChar(before) || isSpaceChar(after) || isPunctChar(after));

      let canOpen: boolean;
      let canClose: boolean;
      if (ch === "_") {
        canOpen = leftFlanking && (!rightFlanking || isPunctChar(before)) && !isPathPunct(before);
        canClose = rightFlanking && (!leftFlanking || isPunctChar(after));
      } else {
        // Protect globs (src/*.ts) and multiplication (2*3*4, 2 * 3 * 4).
        const intrawordSingle = count === 1 && isWordChar(before) && isWordChar(after);
        const globLikeOpen = isPathPunct(before) || (count === 1 && after === ".");
        const globLikeClose = isPathPunct(after) && isPathPunct(before);
        canOpen = leftFlanking && !intrawordSingle && !globLikeOpen;
        canClose = rightFlanking && !intrawordSingle && !globLikeClose;
      }

      if (canOpen || canClose) {
        flushText();
        tokens.push({
          kind: "delim",
          char: ch,
          count,
          origCount: count,
          canOpen,
          canClose,
        });
      } else {
        textBuf += text.slice(i, i + count);
      }
      i += count;
      continue;
    }

    textBuf += ch;
    i++;
  }
  flushText();

  // Delimiter resolution stack.
  const openStack: number[] = [];
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx]!;
    if (tok.kind !== "delim") continue;

    while (tok.count > 0 && tok.canClose) {
      let matchPos = -1;
      for (let s = openStack.length - 1; s >= 0; s--) {
        const openIdx = openStack[s]!;
        const opener = tokens[openIdx]!;
        if (opener.kind !== "delim" || opener.count === 0 || opener.char !== tok.char) continue;
        if (tok.char === "~" && (opener.count !== 2 || tok.count !== 2)) continue;
        if (
          (opener.canOpen && opener.canClose) ||
          (tok.canOpen && tok.canClose)
        ) {
          if (
            (opener.origCount + tok.origCount) % 3 === 0 &&
            (opener.origCount % 3 !== 0 || tok.origCount % 3 !== 0)
          ) {
            continue;
          }
        }
        matchPos = s;
        break;
      }

      if (matchPos === -1) break;

      const openIdx = openStack[matchPos]!;
      const opener = tokens[openIdx]!;
      if (opener.kind !== "delim") break;

      const useCount = opener.char === "~" ? 2 : opener.count >= 2 && tok.count >= 2 ? 2 : 1;
      opener.count -= useCount;
      tok.count -= useCount;

      // Discard unmatched openers strictly between openIdx and idx.
      openStack.splice(matchPos + 1);
      if (opener.count === 0) {
        openStack.splice(matchPos, 1);
      }

      // Collect inner nodes between openIdx and idx and wrap them.
      const innerNodes: InlineNode[] = [];
      for (let k = openIdx + 1; k < idx; k++) {
        const inner = tokens[k]!;
        if (inner.kind === "node") {
          innerNodes.push(inner.node);
        } else if (inner.count > 0) {
          innerNodes.push({ type: "text", text: inner.char.repeat(inner.count) });
          inner.count = 0;
        }
      }
      // Clear consumed inner slots into a single wrapped node at openIdx + 1.
      const wrapped: InlineNode =
        opener.char === "~"
          ? { type: "strike", children: mergeAdjacentText(innerNodes) }
          : useCount === 2
            ? { type: "bold", children: mergeAdjacentText(innerNodes) }
            : { type: "italic", children: mergeAdjacentText(innerNodes) };

      tokens.splice(openIdx + 1, idx - openIdx - 1, { kind: "node", node: wrapped });
      idx = openIdx + 2;
      // Shift openStack indices if any (none above openIdx remain because we spliced matchPos+1).
    }

    const updated = tokens[idx];
    if (updated?.kind === "delim" && updated.count > 0 && updated.canOpen) {
      openStack.push(idx);
    }
  }

  const result: InlineNode[] = [];
  for (const tok of tokens) {
    if (tok.kind === "node") {
      result.push(tok.node);
    } else if (tok.count > 0) {
      result.push({ type: "text", text: tok.char.repeat(tok.count) });
    }
  }
  return mergeAdjacentText(result);
}

// ---------------------------------------------------------------------------
// Table helpers
// ---------------------------------------------------------------------------

function hasUnescapedPipe(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && i + 1 < line.length) {
      i++;
      continue;
    }
    if (line[i] === "|") return true;
  }
  return false;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  let start = 0;
  let end = trimmed.length;
  if (trimmed.startsWith("|")) start = 1;
  if (end > start && trimmed[end - 1] === "|" && (end - 2 < start || trimmed[end - 2] !== "\\")) {
    end--;
  }

  const cells: string[] = [];
  let current = "";
  let i = start;
  while (i < end) {
    const ch = trimmed[i]!;
    if (ch === "\\" && i + 1 < end && trimmed[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }
    if (ch === "`") {
      const code = tryMatchCodeSpan(trimmed.slice(0, end), i);
      if (code) {
        current += trimmed.slice(i, code.nextIdx);
        i = code.nextIdx;
        continue;
      }
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string, expectedCols: number): Align[] | null {
  if (!hasUnescapedPipe(line)) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0 || cells.length !== expectedCols) return null;
  if (expectedCols === 1 && !line.trim().startsWith("|")) return null;

  const alignments: Align[] = [];
  for (const c of cells) {
    if (!/^:?-{1,}:?$/.test(c)) return null;
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    alignments.push(left && right ? "center" : right ? "right" : "left");
  }
  return alignments;
}

// ---------------------------------------------------------------------------
// Block parser
// ---------------------------------------------------------------------------

function isBlockStart(lines: readonly string[], idx: number): boolean {
  const line = lines[idx]!;
  if (!line.trim()) return true;
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (BLOCKQUOTE_PREFIX_RE.test(line)) return true;
  if (UL_RE.test(line) || OL_RE.test(line)) return true;
  if (idx + 1 < lines.length && hasUnescapedPipe(line)) {
    const headerCells = splitTableRow(line);
    if (headerCells.length > 0 && parseTableSeparator(lines[idx + 1]!, headerCells.length)) {
      return true;
    }
  }
  return false;
}

function parseListLine(
  line: string,
): { indent: number; ordered: boolean; marker: string; body: string } | null {
  const ul = UL_RE.exec(line);
  if (ul) {
    return { indent: ul[1]!.length, ordered: false, marker: ul[2]!, body: ul[3]! };
  }
  const ol = OL_RE.exec(line);
  if (ol) {
    return { indent: ol[1]!.length, ordered: true, marker: `${ol[2]!}${ol[3]!}`, body: ol[4]! };
  }
  return null;
}

function stripAllQuotePrefixes(line: string): string {
  let pos = 0;
  while (pos < line.length) {
    let spaces = 0;
    while (spaces < 3 && pos + spaces < line.length && line[pos + spaces] === " ") {
      spaces++;
    }
    if (pos + spaces >= line.length || line[pos + spaces] !== ">") break;
    pos += spaces + 1;
    if (pos < line.length && line[pos] === " ") pos++;
  }
  return pos === 0 ? line : line.slice(pos);
}

export function parseBlocks(rawLines: readonly string[], quoteDepth = 0): BlockNode[] {
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i]!;

    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block.
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const fenceStr = fenceMatch[2]!;
      const fenceChar = fenceStr[0]!;
      const fenceLen = fenceStr.length;
      const rawInfo = fenceMatch[3]!.trim();
      if (!(fenceChar === "`" && rawInfo.includes("`"))) {
        const lang = rawInfo.split(/\s+/)[0] ?? "";
        const codeLines: string[] = [];
        let closed = false;
        i++;
        while (i < rawLines.length) {
          const cur = rawLines[i]!;
          const closeMatch = /^[ ]{0,3}(`+|~+)[ ]*$/.exec(cur);
          if (closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
            closed = true;
            i++;
            break;
          }
          codeLines.push(cur);
          i++;
        }
        blocks.push({ type: "code", lang, lines: codeLines, closed });
        continue;
      }
    }

    // Table (header + separator + body rows).
    if (i + 1 < rawLines.length && hasUnescapedPipe(line)) {
      const headerCells = splitTableRow(line);
      const alignments =
        headerCells.length > 0 ? parseTableSeparator(rawLines[i + 1]!, headerCells.length) : null;
      if (alignments) {
        const headers = headerCells.map((c) => parseInlines(c));
        const rows: InlineNode[][][] = [];
        i += 2;
        while (i < rawLines.length) {
          const rowLine = rawLines[i]!;
          if (!rowLine.trim() || !hasUnescapedPipe(rowLine)) break;
          if (FENCE_OPEN_RE.test(rowLine) || HEADING_RE.test(rowLine) || BLOCKQUOTE_PREFIX_RE.test(rowLine)) {
            break;
          }
          const rawCells = splitTableRow(rowLine);
          const fitted: InlineNode[][] = [];
          for (let c = 0; c < alignments.length; c++) {
            if (c < alignments.length - 1 || rawCells.length <= alignments.length) {
              fitted.push(parseInlines(rawCells[c] ?? ""));
            } else {
              // Extra cells past the header width are folded into the last
              // column, separated by " | " as written, never dropped.
              const combined = [...parseInlines(rawCells[c] ?? "")];
              for (const extra of rawCells.slice(c + 1)) {
                combined.push({ type: "text", text: " | " });
                combined.push(...parseInlines(extra));
              }
              fitted.push(mergeAdjacentText(combined));
            }
          }
          rows.push(fitted);
          i++;
        }
        blocks.push({ type: "table", alignments, headers, rows });
        continue;
      }
    }

    // Horizontal rule.
    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // ATX Heading.
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      let text = (headingMatch[2] ?? "").trim();
      text = text.replace(/[ ]+#+[ ]*$/, "").replace(/^#+[ ]*$/, "");
      blocks.push({ type: "heading", level, inlines: parseInlines(text) });
      i++;
      continue;
    }

    // Blockquote.
    if (BLOCKQUOTE_PREFIX_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < rawLines.length) {
        const qm = BLOCKQUOTE_PREFIX_RE.exec(rawLines[i]!);
        if (!qm) break;
        const raw = rawLines[i]!;
        quoteLines.push(quoteDepth + 1 >= MAX_BLOCKQUOTE_DEPTH
          ? stripAllQuotePrefixes(raw)
          : raw.slice(qm[0].length));
        i++;
      }
      blocks.push({ type: "blockquote", blocks: parseBlocks(quoteLines, quoteDepth + 1) });
      continue;
    }

    // List (bullet / ordered / task, with nesting).
    const firstList = parseListLine(line);
    if (firstList) {
      const items: ListItem[] = [];
      const indentStack: number[] = [firstList.indent];

      while (i < rawLines.length) {
        const curLine = rawLines[i]!;
        if (!curLine.trim()) {
          // Allow single blank line between list items if next non-blank line is also a list item.
          let look = i + 1;
          while (look < rawLines.length && !rawLines[look]!.trim()) look++;
          if (look === i + 1 && look < rawLines.length && parseListLine(rawLines[look]!)) {
            i++;
            continue;
          }
          break;
        }
        const parsed = parseListLine(curLine);
        if (!parsed) break;

        while (indentStack.length > 1 && parsed.indent < indentStack[indentStack.length - 1]!) {
          indentStack.pop();
        }
        if (parsed.indent > indentStack[indentStack.length - 1]!) {
          indentStack.push(parsed.indent);
        }
        const depth = indentStack.length - 1;

        let body = parsed.body;
        let task: "todo" | "done" | undefined;
        const taskMatch = TASK_RE.exec(body);
        if (taskMatch) {
          task = taskMatch[1]!.toLowerCase() === "x" ? "done" : "todo";
          body = taskMatch[2] ?? "";
        }

        i++;
        // Collect indented or lazy continuation lines for this list item.
        while (i < rawLines.length) {
          const cont = rawLines[i]!;
          if (!cont.trim() || isBlockStart(rawLines, i)) break;
          body += " " + cont.trim();
          i++;
        }

        items.push({
          depth,
          ordered: parsed.ordered,
          marker: parsed.marker,
          task,
          inlines: parseInlines(body),
        });
      }

      blocks.push({ type: "list", items });
      continue;
    }

    // Paragraph.
    const paraLines: string[] = [line.trimEnd()];
    i++;
    while (i < rawLines.length && !isBlockStart(rawLines, i)) {
      paraLines.push(rawLines[i]!.trim());
      i++;
    }
    blocks.push({ type: "paragraph", inlines: parseInlines(paraLines.join(" ")) });
  }

  return blocks;
}

function getAst(cleanText: string): readonly BlockNode[] {
  const cached = astCache.get(cleanText);
  if (cached) return cached;
  const parsed = parseBlocks(cleanText.split("\n"));
  if (astCache.size >= MAX_AST_CACHE) dropOldestAst();
  astCache.set(cleanText, parsed);
  astCacheChars += cleanText.length;
  while (astCacheChars > MAX_AST_CACHE_CHARS && astCache.size > 1) dropOldestAst();
  return parsed;
}

// ---------------------------------------------------------------------------
// Inline AST -> styled TextSpan[]
// ---------------------------------------------------------------------------

function sameStyle(a: TextSpan, b: TextSpan): boolean {
  return (
    a.tone === b.tone &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.strike) === Boolean(b.strike) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.dim) === Boolean(b.dim)
  );
}

function mergeSpans(spans: TextSpan[]): TextSpan[] {
  const out: TextSpan[] = [];
  for (const s of spans) {
    if (!s.text) continue;
    const prev = out[out.length - 1];
    if (prev && sameStyle(prev, s)) {
      prev.text += s.text;
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

// Walks with an explicit stack: emphasis can nest as deep as the text is long,
// and recursion would overflow the call stack on such a reply.
function inlinePlainText(nodes: readonly InlineNode[]): string {
  let out = "";
  const stack = [{ list: nodes, at: 0 }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    const n = frame.list[frame.at++];
    if (!n) stack.pop();
    else if (n.type === "text" || n.type === "code") out += n.text;
    else stack.push({ list: n.children, at: 0 });
  }
  return out;
}

interface InheritedStyle {
  tone?: SpanTone | undefined;
  bold?: boolean | undefined;
  italic?: boolean | undefined;
  strike?: boolean | undefined;
  underline?: boolean | undefined;
  dim?: boolean | undefined;
}

function flattenInlines(
  nodes: readonly InlineNode[],
  noColor: boolean,
  inherited: InheritedStyle = {},
): TextSpan[] {
  const out: TextSpan[] = [];
  // An explicit stack, for the same reason as in inlinePlainText. `after` is
  // printed once everything inside the node has been.
  const stack: { list: readonly InlineNode[]; at: number; style: InheritedStyle; after?: TextSpan }[] = [
    { list: nodes, at: 0, style: inherited },
  ];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    const { style } = frame;
    const n = frame.list[frame.at++];
    if (!n) {
      stack.pop();
      if (frame.after) out.push(frame.after);
      continue;
    }
    switch (n.type) {
      case "text":
        if (n.text) out.push({ text: n.text, ...style });
        break;
      case "code":
        out.push({
          text: noColor ? `\`${n.text}\`` : n.text,
          tone: "code",
          bold: style.bold,
        });
        break;
      case "bold":
        stack.push({ list: n.children, at: 0, style: { ...style, bold: true } });
        break;
      case "italic":
        stack.push({ list: n.children, at: 0, style: { ...style, italic: true } });
        break;
      case "strike":
        if (noColor) {
          out.push({ text: "~~", ...style });
          stack.push({ list: n.children, at: 0, style, after: { text: "~~", ...style } });
        } else {
          stack.push({ list: n.children, at: 0, style: { ...style, strike: true } });
        }
        break;
      case "link": {
        const inside = { list: n.children, at: 0, style: { ...style, tone: "link" as const, underline: true } };
        stack.push(
          n.showUrl && inlinePlainText(n.children) !== n.url
            ? { ...inside, after: { text: ` (${n.url})`, tone: "muted", dim: true, bold: style.bold } }
            : inside,
        );
        break;
      }
    }
  }
  return [...keepCharactersWhole(mergeSpans(out))];
}

// ---------------------------------------------------------------------------
// Styled span wrapping (display-width & grapheme safe)
// ---------------------------------------------------------------------------

interface StyledAtom {
  g: string;
  w: number;
  isSpace: boolean;
  style: Omit<TextSpan, "text">;
}

/**
 * Formatting can start inside one visible character ("**1**" followed by a combining keycap).
 * Give each whole character to the span it starts in, so it is measured and wrapped as one.
 */
function keepCharactersWhole(spans: readonly TextSpan[]): readonly TextSpan[] {
  const safe = (i: number) =>
    spans[i]!.text.charCodeAt(0) < 0x80 && spans[i - 1]!.text.charCodeAt(spans[i - 1]!.text.length - 1) < 0x80;
  if (spans.every((s, i) => s.text !== "" && (i === 0 || safe(i)))) return spans;
  const texts = spans.map(() => "");
  let owner = 0;
  let at = 0;
  let end = spans[0]?.text.length ?? 0;
  for (const g of toGraphemes(spans.map((s) => s.text).join(""))) {
    while (at >= end && owner < spans.length - 1) end += spans[++owner]!.text.length;
    texts[owner] += g;
    at += g.length;
  }
  return spans.map((s, i) => ({ ...s, text: texts[i]! })).filter((s) => s.text !== "");
}

function spansToAtoms(spans: readonly TextSpan[]): StyledAtom[] {
  const atoms: StyledAtom[] = [];
  for (const span of keepCharactersWhole(spans)) {
    if (!span.text) continue;
    const style: Omit<TextSpan, "text"> = {
      tone: span.tone,
      bold: span.bold,
      italic: span.italic,
      strike: span.strike,
      underline: span.underline,
      dim: span.dim,
    };
    if (ASCII_PRINTABLE_RE.test(span.text)) {
      for (let i = 0; i < span.text.length; i++) {
        const ch = span.text[i]!;
        atoms.push({ g: ch, w: 1, isSpace: ch === " ", style });
      }
    } else {
      for (const g of toGraphemes(span.text)) {
        atoms.push({
          g,
          w: cellWidth(g),
          isSpace: /\s/.test(g),
          style,
        });
      }
    }
  }
  return atoms;
}

function atomsToRow(atoms: readonly StyledAtom[]): RenderedMarkdownRow {
  const spans: TextSpan[] = [];
  let fullText = "";
  for (const a of atoms) {
    fullText += a.g;
    const prev = spans[spans.length - 1];
    if (
      prev &&
      prev.tone === a.style.tone &&
      Boolean(prev.bold) === Boolean(a.style.bold) &&
      Boolean(prev.italic) === Boolean(a.style.italic) &&
      Boolean(prev.strike) === Boolean(a.style.strike) &&
      Boolean(prev.underline) === Boolean(a.style.underline) &&
      Boolean(prev.dim) === Boolean(a.style.dim)
    ) {
      prev.text += a.g;
    } else {
      spans.push({ text: a.g, ...a.style });
    }
  }
  return { spans, text: fullText };
}

export function wrapStyledSpans(
  spans: readonly TextSpan[],
  firstWidth: number,
  contWidth: number,
  firstPrefix: readonly TextSpan[] = [],
  contPrefix: readonly TextSpan[] = [],
): RenderedMarkdownRow[] {
  const atoms = spansToAtoms(spans);
  const firstPrefixAtoms = spansToAtoms(firstPrefix);
  const contPrefixAtoms = spansToAtoms(contPrefix);
  const firstPrefixWidth = firstPrefixAtoms.reduce((acc, a) => acc + a.w, 0);
  const contPrefixWidth = contPrefixAtoms.reduce((acc, a) => acc + a.w, 0);

  const firstBudget = Math.max(1, firstWidth - firstPrefixWidth);
  const contBudget = Math.max(1, contWidth - contPrefixWidth);

  // Shrink a prefix (marker, indent, "Header: ") from the right so the
  // first content atom on a row fits the row width. Decoration is dropped
  // before any text is, so rows fit at every width from 1 up.
  const truncatePrefixAtoms = (prefixAtoms: readonly StyledAtom[], maxWidth: number): StyledAtom[] => {
    const out: StyledAtom[] = [];
    let used = 0;
    for (const a of prefixAtoms) {
      if (used + a.w > maxWidth) break;
      out.push(a);
      used += a.w;
    }
    return out;
  };

  if (atoms.length === 0) {
    return [atomsToRow(truncatePrefixAtoms(firstPrefixAtoms, Math.max(0, firstWidth)))];
  }

  const rows: RenderedMarkdownRow[] = [];
  let rowAtoms: StyledAtom[] = [...firstPrefixAtoms];
  let rowContentWidth = 0;
  let currentBudget = firstBudget;
  let hasContent = false;
  let rowLimit = firstWidth;
  let rowPrefixWidth = firstPrefixWidth;

  const fitPrefixFor = (atomWidth: number) => {
    if (hasContent) return;
    const limit = Math.max(0, rowLimit - atomWidth);
    if (rowPrefixWidth > limit) {
      rowAtoms = truncatePrefixAtoms(rowAtoms, limit);
      rowPrefixWidth = rowAtoms.reduce((acc, a) => acc + a.w, 0);
      currentBudget = Math.max(0, rowLimit - rowPrefixWidth);
    }
  };

  const flushRow = () => {
    rows.push(atomsToRow(rowAtoms));
    rowAtoms = [...contPrefixAtoms];
    rowContentWidth = 0;
    currentBudget = contBudget;
    hasContent = false;
    rowLimit = contWidth;
    rowPrefixWidth = contPrefixWidth;
  };

  let i = 0;
  while (i < atoms.length) {
    const atom = atoms[i]!;
    if (atom.isSpace) {
      if (!hasContent && rows.length > 0) {
        // Drop leading space right after a soft line wrap.
        i++;
        continue;
      }
      if (hasContent && rowContentWidth + atom.w > currentBudget) {
        flushRow();
        i++;
        continue;
      }
      fitPrefixFor(atom.w);
      rowAtoms.push(atom);
      rowContentWidth += atom.w;
      hasContent = true;
      i++;
      continue;
    }

    // Collect contiguous non-space word across styles.
    let wordEnd = i;
    let wordWidth = 0;
    while (wordEnd < atoms.length && !atoms[wordEnd]!.isSpace) {
      wordWidth += atoms[wordEnd]!.w;
      wordEnd++;
    }

    if (hasContent && rowContentWidth + wordWidth > currentBudget) {
      flushRow();
    }

    for (let j = i; j < wordEnd; j++) {
      const wa = atoms[j]!;
      if (hasContent && rowContentWidth + wa.w > currentBudget) {
        flushRow();
      }
      fitPrefixFor(wa.w);
      rowAtoms.push(wa);
      rowContentWidth += wa.w;
      hasContent = true;
    }
    i = wordEnd;
  }

  if (hasContent || rows.length === 0) {
    rows.push(atomsToRow(rowAtoms));
  }
  return rows;
}

function wrapRawTextPreservingIndent(
  line: string,
  availWidth: number,
  prefixSpan: TextSpan,
  textStyle: Omit<TextSpan, "text">,
): RenderedMarkdownRow[] {
  const atoms = spansToAtoms([{ text: line, ...textStyle }]);
  const truncateSpanText = (span: TextSpan, maxWidth: number): TextSpan => {
    let used = 0;
    let text = "";
    for (const g of toGraphemes(span.text)) {
      const w = cellWidth(g);
      if (used + w > maxWidth) break;
      text += g;
      used += w;
    }
    return { ...span, text };
  };
  if (atoms.length === 0) {
    const span = truncateSpanText(prefixSpan, Math.max(0, availWidth));
    return [span.text ? { spans: [span], text: span.text } : { spans: [], text: "" }];
  }

  // Shrink the two-space indent when the widest atom in the line would not
  // fit beside it, so the row fits at every width from 1 up.
  const origPrefixWidth = fastDisplayWidth(prefixSpan.text);
  const maxAtomWidth = atoms.reduce((acc, a) => Math.max(acc, a.w), 0);
  const prefixWidth = Math.min(origPrefixWidth, Math.max(0, availWidth - maxAtomWidth));
  const budget = Math.max(1, availWidth - prefixWidth);
  const effectivePrefixSpan = prefixWidth < origPrefixWidth ? truncateSpanText(prefixSpan, prefixWidth) : prefixSpan;

  // Keep leading indentation intact on row 0; wrap remaining code words cleanly.
  let leadEnd = 0;
  let leadWidth = 0;
  while (leadEnd < atoms.length && atoms[leadEnd]!.isSpace) {
    if (leadWidth + atoms[leadEnd]!.w > budget) break;
    leadWidth += atoms[leadEnd]!.w;
    leadEnd++;
  }

  const rows: RenderedMarkdownRow[] = [];
  let rowAtoms: StyledAtom[] = atoms.slice(0, leadEnd);
  let used = leadWidth;

  const flush = () => {
    const built = atomsToRow(rowAtoms);
    rows.push({
      spans: effectivePrefixSpan.text ? [effectivePrefixSpan, ...built.spans] : built.spans,
      text: effectivePrefixSpan.text + built.text,
    });
    rowAtoms = [];
    used = 0;
  };

  let i = leadEnd;
  while (i < atoms.length) {
    const atom = atoms[i]!;
    if (atom.isSpace) {
      if (rowAtoms.length > 0 && used + atom.w > budget) {
        flush();
        i++;
        continue;
      }
      rowAtoms.push(atom);
      used += atom.w;
      i++;
      continue;
    }

    let wordEnd = i;
    let wordWidth = 0;
    while (wordEnd < atoms.length && !atoms[wordEnd]!.isSpace) {
      wordWidth += atoms[wordEnd]!.w;
      wordEnd++;
    }

    if (rowAtoms.length > 0 && used + wordWidth > budget) {
      flush();
    }

    for (let j = i; j < wordEnd; j++) {
      const wa = atoms[j]!;
      if (rowAtoms.length > 0 && used + wa.w > budget) {
        flush();
      }
      rowAtoms.push(wa);
      used += wa.w;
    }
    i = wordEnd;
  }

  if (rowAtoms.length > 0 || rows.length === 0) {
    const built = atomsToRow(rowAtoms);
    rows.push({
      spans: effectivePrefixSpan.text ? [effectivePrefixSpan, ...built.spans] : built.spans,
      text: effectivePrefixSpan.text + built.text,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Table rendering
// ---------------------------------------------------------------------------

function padSpansRow(
  row: RenderedMarkdownRow,
  targetWidth: number,
  align: Align,
): TextSpan[] {
  const curWidth = fastDisplayWidth(row.text);
  const pad = Math.max(0, targetWidth - curWidth);
  if (pad === 0) return row.spans;
  if (align === "right") {
    return [{ text: " ".repeat(pad) }, ...row.spans];
  }
  if (align === "center") {
    const left = Math.floor(pad / 2);
    const right = pad - left;
    return [
      ...(left > 0 ? [{ text: " ".repeat(left) }] : []),
      ...row.spans,
      ...(right > 0 ? [{ text: " ".repeat(right) }] : []),
    ];
  }
  return [...row.spans, { text: " ".repeat(pad) }];
}

function renderTable(
  block: Extract<BlockNode, { type: "table" }>,
  availWidth: number,
  noColor: boolean,
): RenderedMarkdownRow[] {
  const numCols = block.headers.length;
  if (numCols === 0) return [];

  const headerSpans = block.headers.map((cell) =>
    flattenInlines(cell, noColor, { tone: "tableHeader", bold: true }),
  );
  const bodySpans = block.rows.map((row) =>
    row.map((cell) => flattenInlines(cell, noColor)),
  );

  const naturalWidths = headerSpans.map((hs, c) => {
    let maxW = hs.reduce((acc, s) => acc + fastDisplayWidth(s.text), 0);
    for (const r of bodySpans) {
      const cellW = (r[c] ?? []).reduce((acc, s) => acc + fastDisplayWidth(s.text), 0);
      if (cellW > maxW) maxW = cellW;
    }
    return Math.max(1, maxW);
  });

  const sepWidth = 3 * (numCols - 1);
  const contentBudget = availWidth - sepWidth;
  const minWidths = naturalWidths.map((w) => Math.min(w, 12));
  const minRequired = minWidths.reduce((a, b) => a + b, 0);

  // Fall back to "Header: value" blocks when terminal is too narrow for legible columns.
  if (availWidth < 24 || contentBudget < minRequired) {
    const out: RenderedMarkdownRow[] = [];
    const headerNames = block.headers.map((h) => inlinePlainText(h) || "Column");
    if (bodySpans.length === 0) {
      out.push(
        ...wrapStyledSpans(
          [{ text: headerNames.join(" · "), tone: "tableHeader", bold: true }],
          availWidth,
          availWidth,
        ),
      );
      return out;
    }
    for (let r = 0; r < bodySpans.length; r++) {
      if (r > 0) out.push({ spans: [], text: "" });
      const rowCells = bodySpans[r]!;
      for (let c = 0; c < numCols; c++) {
        const prefix: TextSpan[] = [{ text: `${headerNames[c]!}: `, tone: "tableHeader", bold: true }];
        const cell = rowCells[c] ?? [];
        const val = cell.length > 0 ? cell : [{ text: "—", tone: "muted" as const, dim: true }];
        out.push(...wrapStyledSpans(val, availWidth, availWidth, prefix, [{ text: "  " }]));
      }
    }
    return out;
  }

  // Allocate column widths proportionally within contentBudget.
  const totalNatural = naturalWidths.reduce((a, b) => a + b, 0);
  const colWidths = [...naturalWidths];
  if (totalNatural > contentBudget) {
    for (let c = 0; c < numCols; c++) {
      colWidths[c] = minWidths[c]!;
    }
    let remaining = contentBudget - minRequired;
    while (remaining > 0) {
      let progressed = false;
      for (let c = 0; c < numCols && remaining > 0; c++) {
        if (colWidths[c]! < naturalWidths[c]!) {
          colWidths[c]!++;
          remaining--;
          progressed = true;
        }
      }
      if (!progressed) break;
    }
  }

  const out: RenderedMarkdownRow[] = [];

  const renderGridRow = (cells: readonly TextSpan[][], alignments: readonly Align[], isHeader: boolean) => {
    const wrappedCells = cells.map((cellSpans, c) =>
      cellSpans.length > 0
        ? wrapStyledSpans(cellSpans, colWidths[c]!, colWidths[c]!)
        : [{ spans: [] as TextSpan[], text: "" }],
    );
    const maxLines = wrappedCells.reduce((acc, wc) => Math.max(acc, wc.length), 1);
    for (let lineIdx = 0; lineIdx < maxLines; lineIdx++) {
      const rowSpans: TextSpan[] = [];
      for (let c = 0; c < numCols; c++) {
        if (c > 0) {
          rowSpans.push({ text: " │ ", tone: "tableBorder", dim: true });
        }
        const cellLine = wrappedCells[c]![lineIdx] ?? { spans: [], text: "" };
        const isLastCol = c === numCols - 1;
        const padded =
          isLastCol && alignments[c] === "left"
            ? cellLine.spans
            : padSpansRow(cellLine, colWidths[c]!, alignments[c]!);
        for (const ps of padded) {
          rowSpans.push(isHeader ? { ...ps, bold: true } : ps);
        }
      }
      const merged = mergeSpans(rowSpans);
      out.push({
        spans: merged,
        text: merged.map((s) => s.text).join(""),
      });
    }
  };

  renderGridRow(headerSpans, block.alignments, true);

  const ruleText = colWidths.map((w) => "─".repeat(w)).join("─┼─");
  out.push({
    spans: [{ text: ruleText, tone: "tableBorder", dim: true }],
    text: ruleText,
  });

  for (const rowCells of bodySpans) {
    renderGridRow(rowCells, block.alignments, false);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Block renderer
// ---------------------------------------------------------------------------

function renderBlockList(
  blocks: readonly BlockNode[],
  firstWidth: number,
  contWidth: number,
  noColor: boolean,
  isRoot: boolean,
): { inlineStart: boolean; rows: RenderedMarkdownRow[] } {
  if (blocks.length === 0) {
    return { inlineStart: true, rows: [{ spans: [], text: "" }] };
  }

  const firstBlock = blocks[0]!;
  const inlineStart =
    isRoot && (firstBlock.type === "paragraph" || firstBlock.type === "heading");

  const rows: RenderedMarkdownRow[] = [];

  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b]!;
    const useFirstWidth = b === 0 && inlineStart;
    const blockFirstWidth = useFirstWidth ? firstWidth : contWidth;

    if (b > 0) {
      // Quiet single blank line between top-level blocks (compact between list & heading etc.).
      rows.push({ spans: [], text: "" });
    }

    switch (block.type) {
      case "heading": {
        const spans = flattenInlines(block.inlines, noColor, {
          tone: "heading",
          bold: true,
        });
        rows.push(...wrapStyledSpans(spans, blockFirstWidth, contWidth));
        break;
      }

      case "paragraph": {
        const spans = flattenInlines(block.inlines, noColor);
        rows.push(...wrapStyledSpans(spans, blockFirstWidth, contWidth));
        break;
      }

      case "hr": {
        const ruleWidth = Math.max(1, Math.min(contWidth, 48));
        const text = "─".repeat(ruleWidth);
        rows.push({ spans: [{ text, tone: "hr", dim: true }], text });
        break;
      }

      case "code": {
        // No box characters: whatever is on these rows ends up in a copy from the terminal.
        if (block.lang) {
          const label = truncateEnd(block.lang, contWidth);
          rows.push({ spans: [{ text: label, tone: "muted", dim: true }], text: label });
        }
        const indent: TextSpan = { text: "  " };
        const codeLines = block.lines.length > 0 ? block.lines : [""];
        for (const codeLine of codeLines) {
          rows.push(
            ...wrapRawTextPreservingIndent(codeLine, contWidth, indent, { tone: "codeBlock" }),
          );
        }
        break;
      }

      case "blockquote": {
        const showBar = contWidth >= MIN_QUOTE_INNER_WIDTH + 2;
        const innerBudget = showBar ? contWidth - 2 : contWidth;
        const inner = renderBlockList(block.blocks, innerBudget, innerBudget, noColor, false);
        if (!showBar) {
          for (const row of inner.rows) rows.push(row);
          break;
        }
        const quotePrefix: TextSpan = { text: "│ ", tone: "muted", dim: true };
        for (const r of inner.rows) {
          const spans = mergeSpans([quotePrefix, ...r.spans]);
          rows.push({
            spans,
            text: "│ " + r.text,
          });
        }
        break;
      }

      case "list": {
        for (const item of block.items) {
          // Keep nesting legible even on narrow terminals by capping indent.
          const maxIndent = Math.max(0, contWidth - MIN_QUOTE_INNER_WIDTH);
          const indentStr = " ".repeat(Math.min(item.depth * 2, maxIndent));
          let markerSpan: TextSpan;
          if (item.task === "done") {
            markerSpan = { text: "[✓] ", tone: "marker", bold: true };
          } else if (item.task === "todo") {
            markerSpan = { text: "[ ] ", tone: "muted", dim: true };
          } else if (item.ordered) {
            markerSpan = { text: `${item.marker} `, tone: "marker" };
          } else {
            const bullet = item.depth === 0 ? "• " : item.depth === 1 ? "◦ " : "▪ ";
            markerSpan = { text: bullet, tone: "marker" };
          }

          const firstPrefix: TextSpan[] = indentStr
            ? [{ text: indentStr }, markerSpan]
            : [markerSpan];
          const prefixWidth = fastDisplayWidth(indentStr) + fastDisplayWidth(markerSpan.text);
          const contPrefix: TextSpan[] = [{ text: " ".repeat(prefixWidth) }];
          const itemSpans = flattenInlines(item.inlines, noColor);
          rows.push(
            ...wrapStyledSpans(itemSpans, contWidth, contWidth, firstPrefix, contPrefix),
          );
        }
        break;
      }

      case "table": {
        rows.push(...renderTable(block, contWidth, noColor));
        break;
      }
    }
  }

  return { inlineStart, rows };
}

/**
 * Sanitize, parse, and wrap assistant Markdown into terminal-width-bounded styled rows.
 */
export function renderMarkdown(
  rawText: string,
  options: { firstWidth: number; contWidth: number; noColor: boolean },
): MarkdownRenderResult {
  const clean = sanitizeControlText(rawText, { multiline: true });
  if (clean === "") {
    return { inlineStart: true, rows: [{ spans: [], text: "" }] };
  }
  const blocks = getAst(clean);
  return renderBlockList(
    blocks,
    Math.max(1, options.firstWidth),
    Math.max(1, options.contWidth),
    options.noColor,
    true,
  );
}
