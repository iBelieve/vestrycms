import type { TextDecorationConfig } from "./types.js";

/**
 * A text decoration's pattern as a global regular expression. Throws, as
 * `RegExp` does, when the pattern or flags are invalid.
 */
export function decorationRegExp(d: TextDecorationConfig): RegExp {
  const flags = [...new Set(`g${d.flags ?? ""}`)].join("");
  return new RegExp(d.pattern, flags);
}
