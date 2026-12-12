import React from "react";
import { Box, Text } from "ink";
import type { Dialog } from "../../api.ts";
import { getFooterHints } from "../hints.ts";
import { colorProps, type Theme } from "../theme.ts";

export interface FooterProps {
  width: number;
  hasDialog: boolean;
  dialogKind?: Dialog["kind"] | undefined;
  dialogIsHelp?: boolean | undefined;
  dialogFilterable: boolean;
  dialogHasFilter?: boolean | undefined;
  dialogHasMatches?: boolean | undefined;
  busy: boolean;
  canCycle?: boolean | undefined;
  hasDraft?: boolean | undefined;
  pending?: number | undefined;
  theme: Theme;
}

export function Footer({
  width,
  hasDialog,
  dialogKind,
  dialogIsHelp = false,
  dialogFilterable,
  dialogHasFilter = false,
  dialogHasMatches = true,
  busy,
  canCycle,
  hasDraft = false,
  pending = 0,
  theme,
}: FooterProps): React.JSX.Element {
  const { lead, rest } = getFooterHints({
    width,
    hasDialog,
    dialogKind,
    dialogIsHelp,
    dialogFilterable,
    dialogHasFilter,
    dialogHasMatches,
    busy,
    canCycle,
    hasDraft,
    pending,
  });

  if (lead) {
    return (
      <Box flexDirection="row" width="100%" height={1}>
        <Text {...colorProps(theme.amber)} bold>
          {lead}
        </Text>
        {rest ? (
          <Text {...colorProps(theme.muted)} dimColor wrap="truncate-end">
            {" · "}
            {rest}
          </Text>
        ) : null}
      </Box>
    );
  }

  return (
    <Box flexDirection="row" width="100%" height={1}>
      <Text {...colorProps(theme.muted)} dimColor wrap="truncate-end">
        {rest}
      </Text>
    </Box>
  );
}
