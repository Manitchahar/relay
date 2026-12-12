import React from "react";
import { Box, Text } from "ink";
import { getComposerPlaceholder } from "../hints.ts";
import { colorProps, type Theme } from "../theme.ts";
import type { ComposerWrapped } from "../text.ts";
import { displayWidth, sanitizeControlText, truncateEnd } from "../text.ts";

export interface ComposerProps {
  wrapped: ComposerWrapped;
  hasDraft: boolean;
  composerRows: number;
  noticeRows: number;
  noticeLines: readonly string[];
  showMeta: boolean;
  width: number;
  compact: boolean;
  harnessLabel?: string | undefined;
  model?: string | undefined;
  mode: string;
  status: string;
  busy: boolean;
  canCycle?: boolean | undefined;
  pending?: number | undefined;
  spinnerChar: string;
  scrollOffset: number;
  hasDialog: boolean;
  theme: Theme;
}

interface StatusPart {
  key: "harness" | "model" | "mode" | "status";
  text: string;
  color: string | undefined;
  dim?: boolean;
}

function statusColor(status: string, busy: boolean, pending: number, theme: Theme): string | undefined {
  if (busy || pending > 0) return theme.amber;
  const lower = status.toLowerCase();
  if (lower.includes("limit") || lower.includes("disconnect") || lower.includes("error")) {
    return theme.danger;
  }
  if (lower.includes("connect") || lower.includes("wait") || lower.includes("request")) {
    return theme.system;
  }
  return theme.muted;
}

function fitStatusSegments(parts: StatusPart[], budget: number): StatusPart[] {
  if (parts.length === 0 || budget <= 0) return [];
  const totalWidth = parts.reduce((acc, p, idx) => acc + (idx > 0 ? 3 : 0) + displayWidth(p.text), 0);
  if (totalWidth <= budget) return parts;

  // Always preserve the trailing status state; shed/truncate mode before model/harness.
  const statusPart = parts[parts.length - 1]!;
  const prefixParts = parts.slice(0, -1);
  const statusCap = Math.min(displayWidth(statusPart.text), Math.max(12, Math.floor(budget * 0.65)));
  const fittedStatus: StatusPart = { ...statusPart, text: truncateEnd(statusPart.text, statusCap) };
  const statusW = displayWidth(fittedStatus.text);

  let remaining = Math.max(0, budget - statusW);
  const kept: StatusPart[] = [];

  // Prioritize harness and model intact, then fit mode into whatever remains.
  const modeIdx = prefixParts.findIndex((p) => p.key === "mode");
  const primary = prefixParts.filter((p) => p.key !== "mode");
  const modePart = modeIdx >= 0 ? prefixParts[modeIdx] : undefined;

  for (const part of primary) {
    const need = displayWidth(part.text) + 3;
    if (remaining >= need) {
      kept.push(part);
      remaining -= need;
    } else if (remaining >= 7) {
      kept.push({ ...part, text: truncateEnd(part.text, remaining - 3) });
      remaining = 0;
      break;
    }
  }

  if (modePart && remaining >= 7) {
    const fittedMode = truncateEnd(modePart.text, remaining - 3);
    if (fittedMode) {
      kept.push({ ...modePart, text: fittedMode });
    }
  }

  return [...kept, fittedStatus];
}

export function Composer({
  wrapped,
  hasDraft,
  composerRows,
  noticeRows,
  noticeLines,
  showMeta,
  width,
  compact,
  harnessLabel,
  model,
  mode,
  status,
  busy,
  canCycle,
  pending = 0,
  spinnerChar,
  scrollOffset,
  hasDialog,
  theme,
}: ComposerProps): React.JSX.Element {
  const cleanHarness = harnessLabel ? sanitizeControlText(harnessLabel, { multiline: false }) : "";
  const cleanModel = model ? sanitizeControlText(model, { multiline: false }) : "";
  const cleanMode = sanitizeControlText(mode, { multiline: false }) || "default";
  const cleanStatus = sanitizeControlText(status, { multiline: false }) || "ready";

  const scrollBadge = scrollOffset > 0 ? `↑ ${scrollOffset}L` : "";
  const statusText = busy ? `${spinnerChar} ${cleanStatus === "ready" ? "running" : cleanStatus}` : cleanStatus;

  // Compute composer visible window around cursorRow.
  let windowStart = 0;
  if (wrapped.rows.length > composerRows) {
    windowStart = Math.max(
      0,
      Math.min(wrapped.cursorRow - composerRows + 1, wrapped.rows.length - composerRows),
    );
  }
  const visibleRows = wrapped.rows.slice(windowStart, windowStart + composerRows);

  const placeholder = getComposerPlaceholder({
    width: Math.max(4, width - 4),
    compact,
    busy,
    canCycle,
    hasDraft,
  });
  const promptGlyph = busy ? "▸ " : "❯ ";

  const rightBudget = scrollBadge ? Math.min(displayWidth(scrollBadge), Math.max(6, Math.floor(width * 0.25))) : 0;
  const leftBudget = Math.max(8, width - rightBudget - (rightBudget > 0 ? 1 : 0));

  const leftParts: StatusPart[] = [];
  if (cleanHarness && !compact) {
    leftParts.push({ key: "harness", text: cleanHarness, color: theme.amberBright });
  }
  if (cleanModel) {
    leftParts.push({ key: "model", text: cleanModel, color: theme.user });
  }
  if (cleanMode) {
    leftParts.push({
      key: "mode",
      text: cleanMode,
      color: cleanMode === "plan" ? theme.system : theme.muted,
      dim: cleanMode !== "plan",
    });
  }
  const sColor = statusColor(cleanStatus, busy, pending, theme);
  leftParts.push({
    key: "status",
    text: statusText,
    color: sColor,
    dim: !busy && pending === 0 && sColor === theme.muted,
  });

  const fittedParts = fitStatusSegments(leftParts, leftBudget);
  const renderedLeft: { text: string; color: string | undefined; dim?: boolean }[] = [];
  for (let i = 0; i < fittedParts.length; i++) {
    const part = fittedParts[i]!;
    if (i > 0) {
      renderedLeft.push({ text: " · ", color: theme.muted, dim: true });
    }
    renderedLeft.push(part);
  }

  const visibleNoticeLines = noticeRows > 0 ? noticeLines.slice(0, noticeRows) : [];
  const noticeTruncated = noticeRows > 0 && noticeLines.length > noticeRows;

  return (
    <Box flexDirection="column" width="100%">
      {visibleNoticeLines.map((line, idx) => {
        const prefix = idx === 0 ? "▸ " : "  ";
        const isLast = idx === visibleNoticeLines.length - 1;
        const text =
          isLast && noticeTruncated
            ? truncateEnd(`${line} …`, Math.max(4, width - 2))
            : truncateEnd(line, Math.max(4, width - 2));
        return (
          <Box key={`notice-${idx}`} flexDirection="row" width="100%" height={1}>
            <Text {...colorProps(theme.system)} bold={idx === 0} wrap="truncate-end">
              {prefix}
              {text}
            </Text>
          </Box>
        );
      })}

      {showMeta ? (
        <Box flexDirection="row" justifyContent="space-between" width="100%" height={1}>
          <Box flexDirection="row" flexShrink={1}>
            {renderedLeft.map((seg, idx) => (
              <Text key={idx} {...colorProps(seg.color)} dimColor={Boolean(seg.dim)}>
                {seg.text}
              </Text>
            ))}
          </Box>
          {scrollBadge ? (
            <Text {...colorProps(theme.amber)} bold wrap="truncate-end">
              {truncateEnd(scrollBadge, rightBudget)}
            </Text>
          ) : null}
        </Box>
      ) : null}

      <Box flexDirection="column" height={composerRows} width="100%">
        {!hasDraft ? (
          <Box flexDirection="row" width="100%">
            <Text {...colorProps(hasDialog ? theme.muted : theme.amber)} bold={!hasDialog}>
              {promptGlyph}
            </Text>
            {!hasDialog ? (
              <Text {...colorProps(theme.amber)} bold>
                ▂
              </Text>
            ) : null}
            <Text {...colorProps(theme.muted)} dimColor wrap="truncate-end">
              {hasDialog ? "" : " "}
              {placeholder}
            </Text>
          </Box>
        ) : (
          visibleRows.map((row, offset) => {
            const rowIdx = windowStart + offset;
            const isCursorRow = !hasDialog && rowIdx === wrapped.cursorRow;
            const prefix = rowIdx === 0 ? promptGlyph : "· ";

            if (!isCursorRow) {
              return (
                <Box key={`row-${rowIdx}`} flexDirection="row" width="100%">
                  <Text
                    {...colorProps(rowIdx === 0 && !hasDialog ? theme.amber : theme.muted)}
                    bold={rowIdx === 0 && !hasDialog}
                    dimColor={rowIdx > 0 || hasDialog}
                  >
                    {prefix}
                  </Text>
                  <Text>{row.graphemes.join("")}</Text>
                </Box>
              );
            }

            const before = row.graphemes.slice(0, wrapped.cursorCol).join("");
            const hasCharAtCursor = wrapped.cursorCol < row.graphemes.length;
            const atChar = hasCharAtCursor ? row.graphemes[wrapped.cursorCol]! : "";
            const after = hasCharAtCursor ? row.graphemes.slice(wrapped.cursorCol + 1).join("") : "";

            return (
              <Box key={`row-${rowIdx}`} flexDirection="row" width="100%">
                <Text
                  {...colorProps(rowIdx === 0 ? theme.amber : theme.muted)}
                  bold={rowIdx === 0}
                  dimColor={rowIdx > 0}
                >
                  {prefix}
                </Text>
                <Text>{before}</Text>
                {hasCharAtCursor ? (
                  <>
                    <Text inverse>{atChar}</Text>
                    <Text>{after}</Text>
                  </>
                ) : (
                  <Text {...colorProps(theme.amber)} bold>
                    ▂
                  </Text>
                )}
              </Box>
            );
          })
        )}
      </Box>
    </Box>
  );
}
