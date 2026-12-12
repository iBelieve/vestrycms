import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  FormatOptions,
  FormatRule,
  FormatSettings,
} from "../core/format-options.js";

/**
 * Oxfmt formats JavaScript and TypeScript itself, and Markdown, MDX, YAML
 * and the rest of what Vestry saves with the Prettier it bundles, given the
 * project's options. So the control panel formats as `oxfmt` does by running
 * Prettier with the options Oxfmt would pass it: this module reads them from
 * the project's Oxfmt config and `.editorconfig`.
 */

/** The names Oxfmt looks for, in its order. */
const OXFMT_CONFIGS = [
  ".oxfmtrc.json",
  ".oxfmtrc.jsonc",
  "oxfmt.config.ts",
  "oxfmt.config.mts",
];

/** Oxfmt's defaults where they differ from Prettier's. */
const OXFMT_DEFAULTS: FormatOptions = { printWidth: 100 };

/** Options Oxfmt shares with Prettier that bear on the files Vestry saves. */
const PRETTIER_OPTIONS = new Set([
  "arrowParens",
  "bracketSameLine",
  "bracketSpacing",
  "embeddedLanguageFormatting",
  "endOfLine",
  "htmlWhitespaceSensitivity",
  "jsxSingleQuote",
  "objectWrap",
  "printWidth",
  "proseWrap",
  "quoteProps",
  "semi",
  "singleAttributePerLine",
  "singleQuote",
  "tabWidth",
  "trailingComma",
  "useTabs",
]);

interface OxfmtConfig {
  ignorePatterns?: string[];
  overrides?: {
    files: string[];
    excludeFiles?: string[];
    options?: Record<string, unknown>;
  }[];
  [option: string]: unknown;
}

/** The project's Oxfmt config file, if it has one at its root. */
export function findOxfmtConfig(root: string): string | null {
  for (const name of OXFMT_CONFIGS) {
    const file = path.join(root, name);
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * The project's formatting as Oxfmt would apply it, and the patterns of the
 * files it leaves alone (its `ignorePatterns`). Only the root config counts:
 * nested configs in subdirectories are not read.
 */
export async function oxfmtSettings(
  root: string,
): Promise<{ settings: FormatSettings; ignorePatterns: string[] }> {
  const file = findOxfmtConfig(root);
  const config = file ? await loadConfig(file) : {};
  const { ignorePatterns = [], overrides = [], ...options } = config;
  return {
    settings: {
      defaults: OXFMT_DEFAULTS,
      options: prettierOptions(options),
      overrides: overrides.map((rule) => ({
        files: rule.files,
        excludeFiles: rule.excludeFiles,
        options: prettierOptions(rule.options ?? {}),
      })),
      editorconfig: readEditorconfig(root),
    },
    ignorePatterns,
  };
}

async function loadConfig(file: string): Promise<OxfmtConfig> {
  if (/\.jsonc?$/.test(file)) return parseJsonc(readFileSync(file, "utf8"));
  // `oxfmt.config.ts`: Node strips the types (22.18 and later).
  const mod = await import(/* @vite-ignore */ pathToFileURL(file).href);
  return (mod.default ?? {}) as OxfmtConfig;
}

/** Keeps the options Prettier knows, dropping Oxfmt's own (`sortImports`, …). */
export function prettierOptions(options: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(options).filter(([key]) => PRETTIER_OPTIONS.has(key)),
  );
}

/** JSON with comments and trailing commas, as `.oxfmtrc.json` may have. */
export function parseJsonc(text: string): OxfmtConfig {
  let json = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const end = stringEnd(text, i);
      json += text.slice(i, end);
      i = end - 1;
    } else if (char === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = (end < 0 ? text.length : end + 2) - 1;
    } else json += char;
  }
  return JSON.parse(json.replace(/,(\s*[\]}])/g, "$1")) as OxfmtConfig;
}

/** The index just past the string literal that starts at `start`. */
function stringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
  return i + 1;
}

/**
 * The root `.editorconfig`'s sections, as the Prettier options Oxfmt takes
 * from them (it reads only that one file, and ignores `root`).
 */
function readEditorconfig(root: string): FormatRule[] {
  const file = path.join(root, ".editorconfig");
  return existsSync(file) ? parseEditorconfig(readFileSync(file, "utf8")) : [];
}

export function parseEditorconfig(text: string): FormatRule[] {
  const rules: FormatRule[] = [];
  let properties: Record<string, string> | null = null;
  const close = (section: string | null) => {
    if (section !== null && properties)
      rules.push({
        files: expandBraces(section),
        options: editorconfigOptions(properties),
      });
  };
  let section: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.*)\]$/.exec(line);
    if (header) {
      close(section);
      section = header[1];
      properties = {};
    } else if (properties) {
      const eq = line.indexOf("=");
      if (eq > 0)
        properties[line.slice(0, eq).trim().toLowerCase()] = line
          .slice(eq + 1)
          .trim()
          .toLowerCase();
    }
  }
  close(section);
  return rules.filter((rule) => Object.keys(rule.options).length > 0);
}

/** The properties Oxfmt reads: line endings, indentation and line length. */
function editorconfigOptions(props: Record<string, string>): FormatOptions {
  const options: FormatOptions = {};
  if (["lf", "crlf", "cr"].includes(props.end_of_line))
    options.endOfLine = props.end_of_line;
  if (props.indent_style === "tab") options.useTabs = true;
  if (props.indent_style === "space") options.useTabs = false;
  const width = Number(
    props.indent_size === "tab" ? props.tab_width : props.indent_size,
  );
  if (Number.isInteger(width) && width > 0) options.tabWidth = width;
  const lineLength = Number(props.max_line_length);
  if (Number.isInteger(lineLength) && lineLength > 0)
    options.printWidth = lineLength;
  return options;
}

/** `*.{yml,yaml}` as `*.yml` and `*.yaml`. */
export function expandBraces(glob: string): string[] {
  const match = /\{([^{}]*,[^{}]*)\}/.exec(glob);
  if (!match) return [glob];
  const before = glob.slice(0, match.index);
  const after = glob.slice(match.index + match[0].length);
  return match[1]
    .split(",")
    .flatMap((choice) => expandBraces(before + choice + after));
}
