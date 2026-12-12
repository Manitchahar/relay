import React from "react";
import { Box, Text } from "ink";
import { colorProps, type Theme } from "../theme.ts";
import { displayWidth, sanitizeControlText, truncateEnd, truncateTitle } from "../text.ts";

export interface HeaderHarness {
  id: string;
  label: string;
  limited?: boolean | undefined;
  usage?: string | undefined;
  resets?: string | undefined;
}

export interface HeaderProps {
  project: string;
  thread: string;
  harnesses: readonly HeaderHarness[];
  selected?: string | undefined;
  width: number;
  compact: boolean;
  theme: Theme;
}

interface Pill {
  id: string;
  label: string;
  active: boolean;
  limited: boolean;
  text: string;
}

function buildPills(
  harnesses: readonly HeaderHarness[],
  selected: string | undefined,
  includeResets: boolean,
  maxPillCols: number,
): Pill[] {
  return harnesses.map((h) => {
    const rawLabel = sanitizeControlText(h.label, { multiline: false }).trim() ||
      sanitizeControlText(h.id, { multiline: false }).trim() ||
      "?";
    const clean = truncateEnd(rawLabel, 14);
    const active = h.id === selected;
    const limited = Boolean(h.limited);
    let inner = clean;
    if (limited) {
      const cleanResets =
        includeResets && h.resets
          ? truncateEnd(sanitizeControlText(h.resets, { multiline: false }).trim(), 18)
          : "";
      const suffix = cleanResets ? ` (limit · ${cleanResets})` : " (limit)";
      const combined = `${clean}${suffix}`;
      if (displayWidth(combined) + (active ? 2 : 0) <= maxPillCols) {
        inner = combined;
      } else {
        const shortSuffix = " (limit)";
        const shortMaxLabel = Math.max(4, maxPillCols - displayWidth(shortSuffix) - (active ? 2 : 0));
        inner = `${truncateEnd(clean, shortMaxLabel)}${shortSuffix}`;
      }
    }
    const text = truncateEnd(active ? `[${inner}]` : inner, maxPillCols);
    return {
      id: h.id,
      label: clean,
      active,
      limited,
      text,
    };
  });
}

function selectVisiblePills(
  harnesses: readonly HeaderHarness[],
  selected: string | undefined,
  maxCols: number,
  compact: boolean,
): { pills: Pill[]; omitted: boolean } {
  if (harnesses.length === 0) return { pills: [], omitted: false };

  let all = buildPills(harnesses, selected, !compact, maxCols);
  const totalWidth = (list: Pill[]) =>
    list.reduce((acc, p, i) => acc + (i > 0 ? 1 : 0) + displayWidth(p.text), 0);

  if (totalWidth(all) > maxCols && !compact) {
    // Drop resets text first before omitting neighbor tabs.
    all = buildPills(harnesses, selected, false, maxCols);
  }
  if (totalWidth(all) <= maxCols) return { pills: all, omitted: false };

  // Keep selected harness prioritized, then add neighbors that fit.
  const activeIdx = Math.max(0, all.findIndex((p) => p.active));
  const picked = new Set<number>([activeIdx]);
  let used = displayWidth(all[activeIdx]!.text);

  let left = activeIdx - 1;
  let right = activeIdx + 1;
  while (left >= 0 || right < all.length) {
    let added = false;
    if (right < all.length) {
      const w = 1 + displayWidth(all[right]!.text);
      if (used + w + 2 <= maxCols) {
        picked.add(right);
        used += w;
        added = true;
      }
      right++;
    }
    if (left >= 0) {
      const w = 1 + displayWidth(all[left]!.text);
      if (used + w + 2 <= maxCols) {
        picked.add(left);
        used += w;
        added = true;
      }
      left--;
    }
    if (!added && left < 0 && right >= all.length) break;
    if (!added) break;
  }

  const ordered = all.filter((_, idx) => picked.has(idx));
  return { pills: ordered, omitted: ordered.length < all.length };
}

export function Header({
  project,
  thread,
  harnesses,
  selected,
  width,
  compact,
  theme,
}: HeaderProps): React.JSX.Element {
  const maxHarnessCols = Math.max(12, Math.floor(width * 0.6));
  const { pills, omitted } = selectVisiblePills(harnesses, selected, maxHarnessCols, compact);

  const pillsWidth =
    pills.reduce((acc, p, idx) => acc + (idx > 0 ? 1 : 0) + displayWidth(p.text), 0) +
    (omitted ? 2 : 0) +
    (pills.length === 0 ? 10 : 0);

  // Reserve 4 cells for "❯❯▂ " and 1 gap cell before pills.
  const leftTextBudget = Math.max(6, width - pillsWidth - 5);
  const cleanProject = sanitizeControlText(project, { multiline: false }) || "relay";
  const cleanThread = sanitizeControlText(thread, { multiline: false });

  let leftTitle = cleanProject;
  if (!compact && cleanThread && cleanThread !== cleanProject) {
    const combined = `${cleanProject} · ${cleanThread}`;
    if (displayWidth(combined) <= leftTextBudget) {
      leftTitle = combined;
    } else if (leftTextBudget >= 13) {
      const projPart = truncateTitle(cleanProject, Math.max(6, leftTextBudget - 8));
      const threadBudget = Math.max(4, leftTextBudget - displayWidth(projPart) - 3);
      leftTitle = `${projPart} · ${truncateTitle(cleanThread, threadBudget)}`;
    }
  }
  leftTitle = truncateTitle(leftTitle, leftTextBudget);

  return (
    <Box flexDirection="row" justifyContent="space-between" width="100%" height={1}>
      <Box flexDirection="row" flexShrink={1}>
        <Text {...colorProps(theme.muted)} dimColor>
          ❯
        </Text>
        <Text {...colorProps(theme.bright)} bold>
          ❯
        </Text>
        <Text {...colorProps(theme.amber)} bold>
          ▂
        </Text>
        <Text> </Text>
        <Text {...colorProps(theme.bright)} bold wrap="truncate-end">
          {leftTitle}
        </Text>
      </Box>
      <Box flexDirection="row" flexShrink={0}>
        {pills.length === 0 ? (
          <Text {...colorProps(theme.muted)} dimColor>
            no harness
          </Text>
        ) : (
          <>
            {pills.map((pill, idx) => {
              const pillColor = pill.limited
                ? pill.active
                  ? theme.danger
                  : theme.muted
                : pill.active
                  ? theme.amber
                  : theme.muted;
              return (
                <Box key={pill.id} flexDirection="row">
                  {idx > 0 ? <Text> </Text> : null}
                  <Text
                    {...colorProps(pillColor)}
                    bold={pill.active && !pill.limited}
                    dimColor={pill.limited || !pill.active}
                  >
                    {pill.text}
                  </Text>
                </Box>
              );
            })}
            {omitted ? (
              <Text {...colorProps(theme.muted)} dimColor>
                {" …"}
              </Text>
            ) : null}
          </>
        )}
      </Box>
    </Box>
  );
}
