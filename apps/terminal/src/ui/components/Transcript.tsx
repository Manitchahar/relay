import React from "react";
import { Box, Text } from "ink";
import type { View } from "../../api.ts";
import { getWelcomeHints } from "../hints.ts";
import type { TranscriptVisualRow } from "../layout.ts";
import type { SpanTone } from "../markdown.ts";
import { colorProps, type Theme } from "../theme.ts";
import { displayWidth, sanitizeControlText, truncateEnd, truncateTitle } from "../text.ts";

export interface TranscriptProps {
  rows: readonly TranscriptVisualRow[];
  bodyRows: number;
  scrollOffset: number;
  width: number;
  compact: boolean;
  project: string;
  harnesses?: readonly View["harnesses"][number][] | undefined;
  selected?: string | undefined;
  busy?: boolean | undefined;
  canCycle?: boolean | undefined;
  hasDraft?: boolean | undefined;
  theme: Theme;
}

function prefixColor(row: TranscriptVisualRow, theme: Theme): string | undefined {
  if (row.isFailed) return theme.danger;
  switch (row.role) {
    case "user":
      return theme.user;
    case "assistant":
      return theme.assistant;
    case "tool":
      return theme.tool;
    case "system":
      return theme.system;
  }
}

function spanColor(tone: SpanTone | undefined, theme: Theme): string | undefined {
  switch (tone) {
    case "heading":
      return theme.heading;
    case "code":
    case "codeBlock":
      return theme.code;
    case "link":
      return theme.link;
    case "muted":
    case "tableBorder":
    case "hr":
      return theme.muted;
    case "marker":
      return theme.assistant;
    case "tableHeader":
      return theme.bright;
    default:
      return undefined;
  }
}

function Welcome({
  bodyRows,
  width,
  compact,
  project,
  harnesses,
  selected,
  busy,
  canCycle,
  hasDraft,
  theme,
}: {
  bodyRows: number;
  width: number;
  compact: boolean;
  project: string;
  harnesses: readonly View["harnesses"][number][];
  selected?: string | undefined;
  busy: boolean;
  canCycle: boolean;
  hasDraft: boolean;
  theme: Theme;
}): React.JSX.Element {
  const indent = width >= 36 ? "  " : " ";
  const innerWidth = Math.max(12, width - indent.length);
  const cleanProject =
    sanitizeControlText(project, { multiline: false }).trim() || "workspace";

  // Reserve 1 row for project header, plus 1 for key hints when bodyRows >= 3.
  const showHints = bodyRows >= 3;
  const maxHarnessRows = Math.max(
    0,
    bodyRows - 1 - (showHints ? 1 : 0) - (bodyRows >= 7 ? 2 : 0),
  );

  let visibleHarnesses = harnesses;
  if (harnesses.length > maxHarnessRows && maxHarnessRows > 0) {
    const activeIdx = Math.max(0, harnesses.findIndex((h) => h.id === selected));
    const start = Math.max(
      0,
      Math.min(activeIdx, harnesses.length - maxHarnessRows),
    );
    visibleHarnesses = harnesses.slice(start, start + maxHarnessRows);
  } else if (maxHarnessRows === 0) {
    visibleHarnesses = [];
  }

  const showSpacers = bodyRows >= 7 && visibleHarnesses.length > 0;
  const maxLabelWidth = visibleHarnesses.reduce((acc, h) => {
    const lbl =
      sanitizeControlText(h.label, { multiline: false }).trim() ||
      sanitizeControlText(h.id, { multiline: false }).trim() ||
      "?";
    return Math.max(acc, Math.min(14, displayWidth(lbl)));
  }, 6);

  const hintsText = getWelcomeHints({
    width: innerWidth,
    busy,
    canCycle,
    hasDraft,
  });

  const titleSuffix = innerWidth >= displayWidth(cleanProject) + 13 ? " · new thread" : "";

  return (
    <Box flexDirection="column" height={bodyRows} justifyContent="center" width="100%">
      <Box flexDirection="row" width="100%">
        <Text>{indent}</Text>
        <Text {...colorProps(theme.bright)} bold wrap="truncate-end">
          {truncateTitle(cleanProject, Math.max(6, innerWidth - displayWidth(titleSuffix)))}
        </Text>
        {titleSuffix ? (
          <Text {...colorProps(theme.muted)} dimColor>
            {titleSuffix}
          </Text>
        ) : null}
      </Box>

      {showSpacers ? <Text> </Text> : null}

      {maxHarnessRows > 0 && harnesses.length === 0 ? (
        <Box flexDirection="row" width="100%">
          <Text {...colorProps(theme.muted)} dimColor wrap="truncate-end">
            {indent}
            {truncateEnd("connecting to harnesses…", innerWidth)}
          </Text>
        </Box>
      ) : (
        visibleHarnesses.map((h) => {
          const isSelected = h.id === selected;
          const isLimited = Boolean(h.limited);
          const rawLabel =
            sanitizeControlText(h.label, { multiline: false }).trim() ||
            sanitizeControlText(h.id, { multiline: false }).trim() ||
            "?";
          const label = truncateEnd(rawLabel, Math.min(14, Math.max(6, Math.floor(innerWidth * 0.45))));
          const marker = isSelected ? "▸ " : "  ";
          const padLen = Math.max(1, maxLabelWidth - displayWidth(label) + 2);
          const gap = " ".repeat(padLen);

          let detailText = "";
          if (isLimited) {
            const cleanResets = h.resets
              ? sanitizeControlText(h.resets, { multiline: false }).trim()
              : "";
            detailText = cleanResets ? `limit · ${cleanResets}` : "limit reached";
          } else if (h.usage) {
            detailText = sanitizeControlText(h.usage, { multiline: false }).trim();
          } else {
            detailText = "ready";
          }

          const usedCols = displayWidth(marker) + displayWidth(label) + padLen;
          const detailBudget = Math.max(0, innerWidth - usedCols);
          const fittedDetail = detailBudget >= 4 ? truncateEnd(detailText, detailBudget) : "";
          const labelColor = isLimited
            ? isSelected
              ? theme.danger
              : theme.muted
            : isSelected
              ? theme.amber
              : theme.bright;

          return (
            <Box key={h.id} flexDirection="row" width="100%">
              <Text>{indent}</Text>
              <Text
                {...colorProps(isSelected ? (isLimited ? theme.danger : theme.amber) : theme.muted)}
                bold={isSelected && !isLimited}
                dimColor={!isSelected || isLimited}
              >
                {marker}
              </Text>
              <Text
                {...colorProps(labelColor)}
                bold={isSelected && !isLimited}
                dimColor={isLimited}
              >
                {label}
              </Text>
              {fittedDetail ? (
                <Text
                  {...colorProps(isLimited ? theme.danger : theme.muted)}
                  dimColor={!isLimited || isSelected}
                  wrap="truncate-end"
                >
                  {gap}
                  {fittedDetail}
                </Text>
              ) : null}
            </Box>
          );
        })
      )}

      {showSpacers ? <Text> </Text> : null}

      {showHints ? (
        <Box flexDirection="row" width="100%">
          <Text {...colorProps(theme.muted)} dimColor={!compact} wrap="truncate-end">
            {indent}
            {hintsText}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}

export function Transcript({
  rows,
  bodyRows,
  scrollOffset,
  width,
  compact,
  project,
  harnesses = [],
  selected,
  busy = false,
  canCycle = !busy && harnesses.length > 1,
  hasDraft = false,
  theme,
}: TranscriptProps): React.JSX.Element {
  if (rows.length === 0) {
    return (
      <Welcome
        bodyRows={bodyRows}
        width={width}
        compact={compact}
        project={project}
        harnesses={harnesses}
        selected={selected}
        busy={busy}
        canCycle={canCycle}
        hasDraft={hasDraft}
        theme={theme}
      />
    );
  }

  const maxScroll = Math.max(0, rows.length - bodyRows);
  const clampedScroll = Math.min(Math.max(0, scrollOffset), maxScroll);
  const end = rows.length - clampedScroll;
  const start = Math.max(0, end - bodyRows);
  const visible = rows.slice(start, end);

  return (
    <Box flexDirection="column" height={bodyRows} justifyContent="flex-end" width="100%">
      {visible.map((row) => {
        if (row.prefix === "" && row.text === "") {
          return <Text key={row.key}> </Text>;
        }
        if (row.isActionCue) {
          return (
            <Box key={row.key} flexDirection="row" width="100%">
              <Text {...colorProps(theme.amber)}>{row.prefix}</Text>
              <Text {...colorProps(theme.amber)} bold wrap="truncate-end">
                {row.text}
              </Text>
            </Box>
          );
        }
        const pColor = prefixColor(row, theme);
        const bodyDim = (row.role === "tool" && !row.isFailed) || row.role === "system";
        const bodyColor = row.isFailed
          ? theme.danger
          : row.role === "system"
            ? theme.muted
            : undefined;
        return (
          <Box key={row.key} flexDirection="row" width="100%">
            <Text
              {...colorProps(pColor)}
              bold={
                Boolean(row.isFailed) ||
                (row.isHeaderLine && (row.role === "user" || row.role === "assistant"))
              }
              dimColor={!row.isHeaderLine && row.role !== "user"}
            >
              {row.prefix}
            </Text>
            {row.spans && row.spans.length > 0 ? (
              <Text wrap="truncate-end">
                {row.spans.map((span, idx) => (
                  <Text
                    key={idx}
                    {...colorProps(spanColor(span.tone, theme))}
                    bold={Boolean(span.bold)}
                    italic={Boolean(span.italic)}
                    strikethrough={Boolean(span.strike)}
                    underline={Boolean(span.underline)}
                    dimColor={!theme.noColor && Boolean(span.dim)}
                  >
                    {span.text}
                  </Text>
                ))}
              </Text>
            ) : (
              <Text
                {...colorProps(bodyColor)}
                dimColor={bodyDim}
                wrap="truncate-end"
              >
                {row.text}
              </Text>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
