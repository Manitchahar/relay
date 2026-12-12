import React from "react";
import { Box, Text } from "ink";
import type { Dialog } from "../../api.ts";
import { colorProps, type Theme } from "../theme.ts";
import { displayWidth, sanitizeControlText, truncateEnd, truncateTitle, wrapTextLines } from "../text.ts";

export interface PickerDialogProps {
  dialog: Dialog;
  filteredItems: readonly Dialog["items"][number][];
  highlightIndex: number;
  filterQuery: string;
  detailScroll?: number | undefined;
  bodyRows: number;
  width: number;
  theme: Theme;
}

export function filterDialogItems(
  items: readonly Dialog["items"][number][],
  query: string,
): Dialog["items"][number][] {
  const clean = sanitizeControlText(query, { multiline: false }).trim().toLowerCase();
  if (!clean) return [...items];
  return items.filter((item) => {
    const label = sanitizeControlText(item.label, { multiline: false }).toLowerCase();
    const hint = item.hint ? sanitizeControlText(item.hint, { multiline: false }).toLowerCase() : "";
    return label.includes(clean) || hint.includes(clean);
  });
}

type DecisionTone = "allow" | "decline" | "neutral";

function classifyDecisionItem(item: Dialog["items"][number]): DecisionTone {
  const id = item.id.trim().toLowerCase();
  const label = sanitizeControlText(item.label, { multiline: false }).trim().toLowerCase();
  if (/^(allow|accept|yes|approve)/.test(id) || /^(allow|accept|yes|approve)/.test(label)) {
    return "allow";
  }
  if (/^(decline|deny|reject|refuse)/.test(id) || /^(decline|deny|reject|refuse)/.test(label)) {
    return "decline";
  }
  return "neutral";
}

export function PickerDialog({
  dialog,
  filteredItems,
  highlightIndex,
  filterQuery,
  detailScroll = 0,
  bodyRows,
  width,
  theme,
}: PickerDialogProps): React.JSX.Element {
  const cleanTitle = sanitizeControlText(dialog.title, { multiline: false }) || "Select";
  const isHelpOverlay = dialog.kind === "help" || (dialog.items.length === 0 && Boolean(dialog.detail));

  if (isHelpOverlay) {
    const rawDetailLines = dialog.detail
      ? wrapTextLines(dialog.detail, Math.max(10, width - 2))
      : ["No help available."];
    const viewportRows = Math.max(1, bodyRows - 1);
    const maxScroll = Math.max(0, rawDetailLines.length - viewportRows);
    const clampedScroll = Math.max(0, Math.min(detailScroll, maxScroll));
    const visibleDetail = rawDetailLines.slice(clampedScroll, clampedScroll + viewportRows);
    const rightBadge =
      rawDetailLines.length > viewportRows
        ? `${clampedScroll + 1}-${clampedScroll + visibleDetail.length}/${rawDetailLines.length}`
        : "Esc close";

    return (
      <Box flexDirection="column" height={bodyRows} justifyContent="flex-end" width="100%">
        <Box flexDirection="row" justifyContent="space-between" width="100%">
          <Text {...colorProps(theme.amber)} bold wrap="truncate-end">
            {"▸ "}
            {truncateTitle(cleanTitle, Math.max(6, width - displayWidth(rightBadge) - 4))}
          </Text>
          <Text {...colorProps(theme.muted)} dimColor>
            {rightBadge}
          </Text>
        </Box>
        {visibleDetail.map((line, idx) => (
          <Box key={`help-${clampedScroll + idx}`} flexDirection="row" width="100%">
            <Text wrap="truncate-end">
              {"  "}
              {line}
            </Text>
          </Box>
        ))}
      </Box>
    );
  }

  const hasFilter = filterQuery.length > 0;
  const minItemRows = Math.max(1, Math.min(filteredItems.length || 1, bodyRows <= 6 ? 2 : 3));

  const titleCount =
    filteredItems.length > 0
      ? `${Math.min(highlightIndex + 1, filteredItems.length)}/${filteredItems.length}`
      : `0/${dialog.items.length}`;

  const rawDetailLines = dialog.detail
    ? wrapTextLines(dialog.detail, Math.max(10, width - 2))
    : [];

  // With only two rows the filter takes the title's place, so an item still fits below it.
  const filterInTitle = hasFilter && bodyRows < 3;
  const cleanFilter = sanitizeControlText(filterQuery, { multiline: false });
  const availableAfterHeader = Math.max(1, bodyRows - 1 - (hasFilter && !filterInTitle ? 1 : 0));
  const maxDetailRows =
    rawDetailLines.length === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            rawDetailLines.length,
            availableAfterHeader - minItemRows,
            Math.max(1, Math.floor(bodyRows * 0.45)),
          ),
        );

  const detailLines = rawDetailLines.slice(0, maxDetailRows);
  if (rawDetailLines.length > maxDetailRows && detailLines.length > 0) {
    const last = detailLines.length - 1;
    detailLines[last] = truncateEnd(`${detailLines[last]} …`, Math.max(10, width - 2));
  }

  const listRows = Math.max(1, availableAfterHeader - detailLines.length);
  const clampedIdx =
    filteredItems.length > 0 ? Math.max(0, Math.min(highlightIndex, filteredItems.length - 1)) : 0;

  let windowStart = 0;
  if (filteredItems.length > listRows) {
    const half = Math.floor(listRows / 2);
    windowStart = Math.max(0, Math.min(clampedIdx - half, filteredItems.length - listRows));
  }
  const visibleItems = filteredItems.slice(windowStart, windowStart + listRows);
  const isDecision = dialog.kind === "decision";

  return (
    <Box flexDirection="column" height={bodyRows} justifyContent="flex-end" width="100%">
      <Box flexDirection="row" justifyContent="space-between" width="100%">
        <Text {...colorProps(theme.amber)} bold wrap="truncate-end">
          {"▸ "}
          {truncateTitle(filterInTitle ? `filter: ${cleanFilter}` : cleanTitle, Math.max(6, width - displayWidth(titleCount) - 4))}
        </Text>
        <Text {...colorProps(theme.muted)} dimColor>
          {titleCount}
        </Text>
      </Box>

      {hasFilter && !filterInTitle ? (
        <Box flexDirection="row" width="100%">
          <Text {...colorProps(theme.muted)} dimColor>
            {"  filter: "}
          </Text>
          <Text {...colorProps(theme.amberBright)} wrap="truncate-end">
            {truncateEnd(cleanFilter, Math.max(4, width - 11))}
          </Text>
        </Box>
      ) : null}

      {detailLines.map((line, idx) => (
        <Box key={`detail-${idx}`} flexDirection="row" width="100%">
          <Text {...colorProps(theme.muted)} dimColor wrap="truncate-end">
            {"  "}
            {line}
          </Text>
        </Box>
      ))}

      {filteredItems.length === 0 ? (
        <Box flexDirection="row" width="100%">
          <Text {...colorProps(theme.muted)} dimColor>
            {"  No matching items"}
          </Text>
        </Box>
      ) : (
        visibleItems.map((item, offset) => {
          const idx = windowStart + offset;
          const active = idx === clampedIdx;
          const label = sanitizeControlText(item.label, { multiline: false });
          const rawHint = item.hint ? sanitizeControlText(item.hint, { multiline: false }) : "";
          const marker = active ? "▸ " : "  ";
          const avail = Math.max(6, width - 2);

          const tone: DecisionTone = isDecision ? classifyDecisionItem(item) : "neutral";
          const decisionCue =
            tone === "allow"
              ? width >= 42 && !rawHint
                ? "[✓ y]"
                : "[✓]"
              : tone === "decline"
                ? width >= 42 && !rawHint
                  ? "[✕ n]"
                  : "[✕]"
                : "";
          const hint = [decisionCue, rawHint].filter(Boolean).join(" ");

          let renderedLabel = label;
          let renderedHint = "";
          if (hint && avail > 16) {
            const labelBudget = Math.max(6, Math.floor(avail * 0.6));
            renderedLabel = truncateTitle(label, labelBudget);
            const hintBudget = Math.max(0, avail - displayWidth(renderedLabel) - 2);
            if (hintBudget >= 3) {
              renderedHint = "  " + truncateEnd(hint, hintBudget);
            }
          } else {
            renderedLabel = truncateTitle(label, avail);
          }

          const itemColor =
            tone === "allow"
              ? theme.assistant
              : tone === "decline"
                ? theme.danger
                : active
                  ? theme.amber
                  : undefined;

          return (
            <Box key={item.id} flexDirection="row" width="100%">
              <Text {...colorProps(itemColor)} bold={active} dimColor={isDecision && !active && tone === "neutral"}>
                {marker}
                {renderedLabel}
              </Text>
              {renderedHint ? (
                <Text
                  {...colorProps(
                    tone === "allow"
                      ? theme.assistant
                      : tone === "decline"
                        ? theme.danger
                        : theme.muted,
                  )}
                  bold={active && tone !== "neutral"}
                  dimColor={tone === "neutral"}
                >
                  {renderedHint}
                </Text>
              ) : null}
            </Box>
          );
        })
      )}
    </Box>
  );
}
