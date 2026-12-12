import type { TextProps } from "ink";

export interface Theme {
  noColor: boolean;
  amber: string | undefined;
  amberBright: string | undefined;
  user: string | undefined;
  assistant: string | undefined;
  tool: string | undefined;
  system: string | undefined;
  danger: string | undefined;
  muted: string | undefined;
  bright: string | undefined;
  code: string | undefined;
  link: string | undefined;
  heading: string | undefined;
}

/**
 * Resolve Relay's quiet terminal palette while honoring NO_COLOR.
 */
export function getTheme(): Theme {
  const noColor = Boolean(process.env.NO_COLOR && process.env.NO_COLOR !== "");
  if (noColor) {
    return {
      noColor: true,
      amber: undefined,
      amberBright: undefined,
      user: undefined,
      assistant: undefined,
      tool: undefined,
      system: undefined,
      danger: undefined,
      muted: undefined,
      bright: undefined,
      code: undefined,
      link: undefined,
      heading: undefined,
    };
  }
  return {
    noColor: false,
    amber: "#f08c00",
    amberBright: "#ffc04d",
    user: "cyan",
    assistant: "green",
    tool: "magenta",
    system: "yellow",
    danger: "red",
    muted: "gray",
    bright: "white",
    code: "#ffc04d",
    link: "cyan",
    heading: "white",
  };
}

/**
 * Return exactOptionalPropertyTypes-safe color prop for Ink <Text>.
 */
export function colorProps(color: string | undefined): Pick<TextProps, "color"> {
  return color === undefined ? {} : { color };
}
