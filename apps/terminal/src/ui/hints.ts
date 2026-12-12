import type { Dialog } from "../api.ts";
import { displayWidth, truncateEnd } from "./text.ts";

export interface HintContext {
  width: number;
  hasDialog?: boolean | undefined;
  dialogKind?: Dialog["kind"] | undefined;
  dialogIsHelp?: boolean | undefined;
  dialogFilterable?: boolean | undefined;
  dialogHasMatches?: boolean | undefined;
  dialogHasFilter?: boolean | undefined;
  busy?: boolean | undefined;
  canCycle?: boolean | undefined;
  hasDraft?: boolean | undefined;
  pending?: number | undefined;
}

interface ShortcutCapabilities {
  canCycle: boolean;
  canHelp: boolean;
  canStop: boolean;
  canConfirm: boolean;
  hasFilter: boolean;
}

function getCapabilities(ctx: HintContext): ShortcutCapabilities {
  const busy = Boolean(ctx.busy);
  return {
    canCycle: ctx.canCycle ?? !busy,
    canHelp: !ctx.hasDraft,
    canStop: busy,
    canConfirm: ctx.dialogHasMatches ?? true,
    hasFilter: Boolean(ctx.dialogHasFilter),
  };
}

/**
 * Join hint segments that fit whole within maxCols, dropping trailing segments
 * rather than cutting any shortcut token mid-word.
 */
export function fitHintSegments(
  segments: readonly string[],
  maxCols: number,
  sep = " · ",
): string {
  if (maxCols <= 0 || segments.length === 0) return "";
  const sepWidth = displayWidth(sep);
  let out = "";
  let used = 0;
  for (const seg of segments) {
    const w = displayWidth(seg);
    if (w === 0) continue;
    const need = out === "" ? w : sepWidth + w;
    if (used + need > maxCols) break;
    out = out === "" ? seg : `${out}${sep}${seg}`;
    used += need;
  }
  return out;
}

export interface FooterHints {
  lead?: string;
  rest: string;
}

export function getFooterHints(ctx: HintContext): FooterHints {
  const { width } = ctx;
  const caps = getCapabilities(ctx);
  const pending = ctx.pending ?? 0;

  if (!ctx.hasDialog && pending > 0) {
    const rawLead = pending > 1 && width >= 58 ? `^R answer (${pending})` : "^R answer";
    const lead = displayWidth(rawLead) <= width ? rawLead : fitHintSegments(["^R answer"], width);
    const restSegments =
      width < 58
        ? [
            ...(caps.canCycle ? ["⇥ agent"] : []),
            caps.canStop ? "Esc stop" : "^P cmds",
            "^Q quit",
          ]
        : width < 100
          ? [
              ...(caps.canCycle ? ["Tab harness"] : []),
              ...(caps.canStop ? ["Esc stop"] : []),
              "^P actions",
              ...(!caps.canStop ? ["^B threads"] : []),
              ...(caps.canHelp ? ["? help"] : []),
              "^Q quit",
            ]
          : [
              ...(caps.canCycle ? ["Tab/S-Tab harness"] : []),
              ...(caps.canStop ? ["Esc stop"] : []),
              "^P actions",
              "^B threads",
              ...(!caps.canStop ? ["^N new"] : []),
              ...(caps.canHelp ? ["? help"] : []),
              "^Q quit",
            ];
    const leadWidth = displayWidth(lead);
    const restBudget = Math.max(0, width - leadWidth - (lead ? 3 : 0));
    return {
      lead,
      rest: fitHintSegments(restSegments, restBudget),
    };
  }

  let segments: string[];
  if (ctx.hasDialog) {
    const isHelp = ctx.dialogKind === "help" || Boolean(ctx.dialogIsHelp);
    const escHint = caps.hasFilter ? "Esc clear filter" : "Esc back";
    if (isHelp) {
      segments =
        width < 58
          ? ["↑↓ scroll", "Esc close"]
          : ["↑↓/PgUp/PgDn scroll", "Home/End jump", "Esc close"];
    } else if (width < 58) {
      segments = [
        "↑↓ pick",
        ...(caps.canConfirm ? ["Enter ok"] : []),
        escHint,
      ];
    } else if (ctx.dialogFilterable) {
      segments = [
        "↑↓/Tab select",
        ...(caps.canConfirm ? ["Enter confirm"] : []),
        escHint,
        "type to filter",
      ];
    } else {
      segments = [
        "↑↓/←→/Tab select",
        ...(caps.canConfirm ? ["Enter confirm"] : []),
        escHint,
      ];
    }
  } else if (width < 36) {
    segments = [
      ...(caps.canCycle ? ["⇥ agent"] : []),
      caps.canStop ? "Esc stop" : "^P cmds",
      "^Q quit",
    ];
  } else if (width < 58) {
    segments = [
      ...(caps.canCycle ? ["⇥ agent"] : []),
      ...(caps.canStop ? ["Esc stop"] : []),
      "^P cmds",
      ...(caps.canHelp ? ["? help"] : []),
      "^Q quit",
    ];
  } else if (width < 100) {
    segments = [
      ...(caps.canCycle ? ["Tab harness"] : []),
      ...(caps.canStop ? ["Esc stop"] : []),
      "^P actions",
      "F2/^B threads",
      ...(!caps.canStop ? ["PgUp scroll"] : []),
      ...(caps.canHelp ? ["? help"] : []),
      "^Q quit",
    ];
  } else {
    segments = [
      ...(caps.canCycle ? ["Tab/S-Tab harness"] : []),
      ...(caps.canStop ? ["Esc stop"] : []),
      "^P actions",
      "^B threads",
      "^N new",
      "^J line",
      ...(!caps.canStop ? ["PgUp/Dn scroll"] : []),
      ...(caps.canHelp ? ["? help"] : []),
      "^Q quit",
    ];
  }

  return { rest: fitHintSegments(segments, width) };
}

export function getWelcomeHints(ctx: HintContext): string {
  const { width } = ctx;
  const caps = getCapabilities(ctx);
  const segments =
    width >= 48
      ? [
          ...(caps.canCycle ? ["Tab harness"] : []),
          "^P actions",
          "^B threads",
          ...(caps.canHelp ? ["? help"] : []),
        ]
      : width >= 43
        ? [
            ...(caps.canCycle ? ["Tab harness"] : []),
            "^P cmds",
            "^B threads",
            ...(caps.canHelp ? ["? help"] : []),
          ]
        : width >= 34
          ? [
              ...(caps.canCycle ? ["Tab harness"] : []),
              "^P cmds",
              ...(caps.canHelp ? ["? help"] : []),
            ]
          : [
              ...(caps.canCycle ? ["Tab agent"] : []),
              "^P cmds",
              ...(caps.canHelp ? ["? help"] : []),
            ];

  return fitHintSegments(segments, width);
}

export function getComposerPlaceholder(ctx: HintContext & { compact: boolean }): string {
  if (ctx.compact) return truncateEnd("Message…", Math.max(4, ctx.width));
  const caps = getCapabilities(ctx);
  const maxCols = Math.max(4, ctx.width);
  if (displayWidth("Message…") > maxCols) {
    return truncateEnd("Message…", maxCols);
  }
  const hints = [
    "^P actions",
    ...(caps.canCycle ? ["Tab harness"] : []),
    ...(caps.canHelp ? ["? help"] : []),
  ];
  const prefix = "Message… (";
  const suffix = ")";
  const budget = maxCols - displayWidth(prefix) - displayWidth(suffix);
  const fitted = fitHintSegments(hints, budget, ", ");
  return fitted ? `${prefix}${fitted}${suffix}` : "Message…";
}
