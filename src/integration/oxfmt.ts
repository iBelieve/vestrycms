import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  EditorconfigSection,
  FormatOptions,
  FormatRule,
  FormatSettings,
} from "../core/format-options.js";
import { findGitRoot, foldersUpTo, pathFrom } from "./git.js";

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

/**
 * Options Oxfmt shares with Prettier that bear on the files Vestry saves, and
 * Oxfmt's `insertFinalNewline`, which the formatter module applies itself.
 */
const PRETTIER_OPTIONS = new Set([
  "arrowParens",
  "bracketSameLine",
  "bracketSpacing",
  "embeddedLanguageFormatting",
  "endOfLine",
  "htmlWhitespaceSensitivity",
  "insertFinalNewline",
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

/**
 * Prettier's parser for each language Oxfmt's `associations` can give the
 * kinds of file Vestry saves.
 */
const PARSERS: Record<string, string> = {
  markdown: "markdown",
  mdx: "mdx",
  yaml: "yaml",
  json: "json",
  jsonc: "jsonc",
  json5: "json5",
};

interface OxfmtConfig {
  ignorePatterns?: string[];
  overrides?: {
    files: string[];
    excludeFiles?: string[];
    options?: Record<string, unknown>;
  }[];
  associations?: {
    files: string[];
    excludeFiles?: string[];
    language: string;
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
  const {
    ignorePatterns = [],
    overrides = [],
    associations = [],
    ...options
  } = config;
  return {
    settings: {
      defaults: OXFMT_DEFAULTS,
      options: prettierOptions(options),
      overrides: [
        ...overrides.map((rule) => ({
          files: rule.files,
          excludeFiles: rule.excludeFiles,
          options: prettierOptions(rule.options ?? {}),
        })),
        ...associationRules(associations),
      ],
      ...readEditorconfig(root),
    },
    ignorePatterns,
  };
}

/** `associations` as overrides that set Prettier's parser. */
function associationRules(
  associations: NonNullable<OxfmtConfig["associations"]>,
): FormatRule[] {
  return associations
    .filter((rule) => PARSERS[rule.language])
    .map((rule) => ({
      files: rule.files,
      excludeFiles: rule.excludeFiles,
      options: { parser: PARSERS[rule.language] },
    }));
}

async function loadConfig(file: string): Promise<OxfmtConfig> {
  if (/\.jsonc?$/.test(file)) return parseJsonc(readFileSync(file, "utf8"));
  // `oxfmt.config.ts`: Node strips the types (22.18 and later).
  const mod = await import(/* @vite-ignore */ pathToFileURL(file).href);
  return (mod.default ?? {}) as OxfmtConfig;
}

/**
 * Keeps the options Prettier knows, and `insertFinalNewline`, dropping
 * Oxfmt's own (`sortImports`, …).
 */
export function prettierOptions(options: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(options).filter(([key]) => PRETTIER_OPTIONS.has(key)),
  );
}

/** JSON with comments and trailing commas, as `.oxfmtrc.json` may have. */
export function parseJsonc(text: string): OxfmtConfig {
  // Strings are kept whole, so that what looks like a comment or a trailing
  // comma inside one is left alone.
  const json = text.replace(
    /"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|,(?=(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[\]}])/g,
    (token) => (token.startsWith('"') ? token : ""),
  );
  return JSON.parse(json) as OxfmtConfig;
}

/**
 * The sections of the `.editorconfig` Oxfmt reads: the nearest, from the
 * folder it runs from up to the top of the git checkout (only that one
 * file; Oxfmt ignores `root`). Its globs match a file by its path from the
 * `.editorconfig`'s own folder, so one above gives the path from there to
 * this folder (`editorconfigPrefix`). `optionsFor` turns a file's
 * properties into options.
 */
function readEditorconfig(
  root: string,
): Pick<FormatSettings, "editorconfig" | "editorconfigPrefix"> {
  for (const dir of foldersUpTo(root, findGitRoot(root))) {
    const file = path.join(dir, ".editorconfig");
    if (!existsSync(file)) continue;
    const prefix = pathFrom(dir, root);
    return {
      editorconfig: parseEditorconfig(readFileSync(file, "utf8")),
      ...(prefix && { editorconfigPrefix: prefix }),
    };
  }
  return { editorconfig: [] };
}

/** The properties Oxfmt reads. */
const EDITORCONFIG_PROPERTIES = new Set([
  "end_of_line",
  "indent_style",
  "indent_size",
  "tab_width",
  "max_line_length",
  "insert_final_newline",
]);

export function parseEditorconfig(text: string): EditorconfigSection[] {
  const sections: EditorconfigSection[] = [];
  let section: EditorconfigSection | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.*)\]$/.exec(line);
    if (header) {
      section = { files: [sectionGlob(header[1])], properties: {} };
      sections.push(section);
      continue;
    }
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim().toLowerCase();
    if (section && eq > 0 && EDITORCONFIG_PROPERTIES.has(key))
      section.properties[key] = line
        .slice(eq + 1)
        .trim()
        .toLowerCase();
  }
  return sections.filter(
    (section) => Object.keys(section.properties).length > 0,
  );
}

/**
 * A section's glob as `globMatcher` takes it: a leading `/` anchors it to
 * the root, as a `./` does there.
 */
function sectionGlob(glob: string): string {
  return glob.startsWith("/") ? `.${glob}` : glob;
}
