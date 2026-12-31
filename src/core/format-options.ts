import { globMatcher } from "./ignore.js";

/** Formatter options, as Prettier takes them. */
export type FormatOptions = Record<string, unknown>;

/** Options for the files that match `files` and not `excludeFiles`. */
export interface FormatRule {
  /** Globs relative to the project root, as Prettier's `overrides` take them. */
  files: string[];
  excludeFiles?: string[];
  options: FormatOptions;
}

/** A section of `.editorconfig`: its glob and its properties, as written. */
export interface EditorconfigSection {
  files: string[];
  properties: Record<string, string>;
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
  editorconfig: EditorconfigSection[];
  /**
   * When the `.editorconfig` is in a folder above the formatter's: the path
   * from it to the formatter's folder, since its globs match from there.
   */
  editorconfigPrefix?: string;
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
  for (const rule of settings.overrides)
    if (
      globMatcher(rule.files)(filepath) &&
      !globMatcher(rule.excludeFiles ?? [])(filepath)
    )
      Object.assign(set, rule.options);
  const prefix = settings.editorconfigPrefix;
  const editorconfig = editorconfigOptions(
    editorconfigFor(
      prefix ? `${prefix}/${filepath}` : filepath,
      settings.editorconfig,
    ),
  );
  return { ...settings.defaults, ...editorconfig, ...set };
}

/**
 * The `.editorconfig` properties of a file: those of every section that
 * matches it, a later section's over an earlier one's. `unset` clears a
 * property; an `indent_size` that isn't a number (`tab`) leaves it as it
 * was, as in Oxfmt.
 */
function editorconfigFor(
  filepath: string,
  sections: EditorconfigSection[],
): Record<string, string> {
  const properties: Record<string, string> = {};
  for (const section of sections) {
    if (!globMatcher(section.files)(filepath)) continue;
    for (const [key, value] of Object.entries(section.properties))
      if (value === "unset") delete properties[key];
      else if (key !== "indent_size" || size(value)) properties[key] = value;
  }
  return properties;
}

/**
 * The options Oxfmt takes from a file's `.editorconfig` properties: line
 * endings, indentation, line length (`off` leaves the default) and the
 * final newline.
 */
function editorconfigOptions(props: Record<string, string>): FormatOptions {
  const options: FormatOptions = {};
  if (["lf", "crlf", "cr"].includes(props.end_of_line))
    options.endOfLine = props.end_of_line;
  if (props.indent_style === "tab" || props.indent_style === "space")
    options.useTabs = props.indent_style === "tab";
  const tabWidth =
    props.indent_style === "space"
      ? (size(props.indent_size) ?? size(props.tab_width))
      : (size(props.tab_width) ?? size(props.indent_size));
  if (tabWidth) options.tabWidth = tabWidth;
  const printWidth = size(props.max_line_length);
  if (printWidth) options.printWidth = printWidth;
  if (["true", "false"].includes(props.insert_final_newline))
    options.insertFinalNewline = props.insert_final_newline === "true";
  return options;
}

/** A positive whole number, or `undefined`. */
function size(value: string | undefined): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : undefined;
}
