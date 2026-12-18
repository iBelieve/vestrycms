/// <reference path="../../env.d.ts" />
import type { EntryFormat } from "../../config/types.js";
import { optionsFor } from "../../core/format-options.js";
import { ignoreMatcher } from "../../core/ignore.js";
import { keepDocument } from "../../mdx/index.js";

/**
 * Formats a file as the project's Prettier or Oxfmt would (via
 * `virtual:vestry/formatter`). Prettier is loaded lazily on first save so it
 * stays out of the initial bundle. Files the formatter is told to ignore
 * are returned as written.
 */
async function formatSource(text: string, filepath: string): Promise<string> {
  const mod = await import("virtual:vestry/formatter");
  if (!mod.available) return text;
  // The patterns match the path from where the formatter runs.
  const matchedPath = mod.pathPrefix
    ? `${mod.pathPrefix}/${filepath}`
    : filepath;
  // The ignore files cannot change while the page is open.
  ignored ??= mod.ignore.map(ignoreMatcher);
  siteIgnored ??= mod.siteIgnore.map(ignoreMatcher);
  if (
    ignored.some((matches) => matches(matchedPath)) ||
    siteIgnored.some((matches) => matches(filepath))
  )
    return text;
  return mod.formatFile(text, {
    ...optionsFor(matchedPath, mod.settings),
    filepath,
  });
}

let ignored: ((path: string) => boolean)[] | undefined;
let siteIgnored: ((path: string) => boolean)[] | undefined;

/** Formats an entry's file, keeping the body as written where formatting would change what it says. */
export async function formatEntry(
  text: string,
  filepath: string,
  format: EntryFormat,
): Promise<string> {
  const formatted = await formatSource(text, filepath);
  return format === "md" || format === "mdx"
    ? keepDocument(text, formatted, format)
    : formatted;
}
