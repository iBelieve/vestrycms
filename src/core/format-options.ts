import { ignoreMatcher } from "./ignore.js";

/** Formatter options, as Prettier takes them. */
export type FormatOptions = Record<string, unknown>;

/** Options for the files that match `files` and not `excludeFiles`. */
export interface FormatRule {
  /** Patterns relative to the project root, with `.gitignore`'s rules. */
  files: string[];
  excludeFiles?: string[];
  options: FormatOptions;
}

/**
 * How the project formats its files, as the control panel needs it: the
 * formatter's defaults, the config's own options and its overrides, and the
 * `.editorconfig` sections that fill in what the config leaves unset.
 */
export interface FormatSettings {
  defaults: FormatOptions;
  options: FormatOptions;
  overrides: FormatRule[];
  editorconfig: FormatRule[];
}

/**
 * The options a file is formatted with. The config's options, then each
 * override that matches the file in order, win over `.editorconfig`, which
 * wins over the defaults (Oxfmt's order; for Prettier, Vestry resolves the
 * config in Node and sends only `options`).
 */
export function optionsFor(
  filepath: string,
  settings: FormatSettings,
): FormatOptions {
  const set = { ...settings.options };
  for (const rule of matching(filepath, settings.overrides))
    Object.assign(set, rule.options);
  const editorconfig: FormatOptions = {};
  for (const rule of matching(filepath, settings.editorconfig))
    Object.assign(editorconfig, rule.options);
  return { ...settings.defaults, ...editorconfig, ...set };
}

function matching(filepath: string, rules: FormatRule[]): FormatRule[] {
  return rules.filter(
    (rule) =>
      ignoreMatcher(rule.files.join("\n"))(filepath) &&
      !ignoreMatcher((rule.excludeFiles ?? []).join("\n"))(filepath),
  );
}
