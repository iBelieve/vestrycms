import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { VestryConfig } from "../config/types.js";
import type { FormatSettings } from "../core/format-options.js";
import { findOxfmtConfig, oxfmtSettings } from "./oxfmt.js";

type Formatter = "prettier" | "oxfmt";

/**
 * Generates the `virtual:vestry/formatter` module. When the project formats
 * with Prettier or Oxfmt, the control panel formats files the same way
 * before saving, so commits made through Vestry match what `prettier
 * --check` or `oxfmt --check` expects. Otherwise the module is a no-op.
 *
 * Both run Prettier in the browser: Prettier with the project's own
 * Prettier and config, and Oxfmt with Vestry's Prettier and the options
 * Oxfmt would give its bundled Prettier for Markdown, MDX, YAML and JSON
 * (see `oxfmt.ts`). The files the formatter is told to leave alone
 * (`.prettierignore`, and Oxfmt's `ignorePatterns`) are saved as written.
 *
 * `format: false` always gives the no-op module.
 */
export async function formatterModule(
  root: string,
  format: VestryConfig["format"] = true,
): Promise<string> {
  const formatter = detectFormatter(root, format);
  const prettier = formatter && browserPrettier(root, formatter);
  if (!prettier) return NONE;
  const prettierIgnore = readIgnore(path.join(root, ".prettierignore"));
  if (formatter === "oxfmt") {
    const { settings, ignorePatterns } = await oxfmtSettings(root);
    const ignore = [prettierIgnore, ...ignorePatterns].filter(Boolean);
    return moduleSource(prettier, ignore.join("\n"), settings);
  }
  return moduleSource(prettier, prettierIgnore, {
    defaults: {},
    options: await prettierConfig(root, prettier.require),
    overrides: [],
    editorconfig: [],
  });
}

const NONE = `export const available = false;\nexport const ignore = "";\nexport const settings = { defaults: {}, options: {}, overrides: [], editorconfig: [] };\nexport async function formatFile(text) { return text; }\n`;

/**
 * Which formatter the project uses: Oxfmt if it has an Oxfmt config or lists
 * `oxfmt` in its `package.json`, else Prettier if it has a Prettier config or
 * lists `prettier`. A Prettier that is only there for another package (as
 * Vestry's own is) doesn't count. `format: "prettier"` or `"oxfmt"` names it
 * instead.
 */
export function detectFormatter(
  root: string,
  format: VestryConfig["format"],
): Formatter | null {
  if (format === false) return null;
  if (format === "prettier" || format === "oxfmt") return format;
  const pkg = readPackage(root);
  const dependencies = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  if (findOxfmtConfig(root) || dependencies.has("oxfmt")) return "oxfmt";
  if (dependencies.has("prettier") || pkg.prettier || hasPrettierConfig(root))
    return "prettier";
  return null;
}

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  prettier?: unknown;
}

function readPackage(root: string): PackageJson {
  try {
    return JSON.parse(
      readFileSync(path.join(root, "package.json"), "utf8"),
    ) as PackageJson;
  } catch {
    return {};
  }
}

/** `.prettierrc`, `.prettierrc.json`, `prettier.config.js`, … */
function hasPrettierConfig(root: string): boolean {
  try {
    return readdirSync(root).some((name) =>
      /^(\.prettierrc(\..+)?|prettier\.config\.[cm]?[jt]s)$/.test(name),
    );
  } catch {
    return false;
  }
}

interface BrowserPrettier {
  /** Resolves from where this Prettier was found. */
  require: NodeJS.Require;
  standalone: string;
  plugins: Record<string, string>;
}

/**
 * Prettier's browser build. Prettier is the project's own: a project without
 * it isn't formatted. Oxfmt bundles its Prettier, so for Oxfmt it is
 * Vestry's.
 */
function browserPrettier(
  root: string,
  formatter: Formatter,
): BrowserPrettier | null {
  const from =
    formatter === "prettier"
      ? path.join(root, "package.json")
      : fileURLToPath(import.meta.url);
  const require = createRequire(from);
  try {
    // Resolve the ESM builds explicitly: `require.resolve` would pick the
    // CommonJS entry, which doesn't load as a module in the browser.
    const pkgDir = path.dirname(require.resolve("prettier/package.json"));
    const standalone = path.join(pkgDir, "standalone.mjs");
    const plugins = {
      markdown: path.join(pkgDir, "plugins/markdown.mjs"),
      yaml: path.join(pkgDir, "plugins/yaml.mjs"),
      babel: path.join(pkgDir, "plugins/babel.mjs"),
      estree: path.join(pkgDir, "plugins/estree.mjs"),
    };
    if (![standalone, ...Object.values(plugins)].every((p) => existsSync(p)))
      return null;
    return { require, standalone, plugins };
  } catch {
    return null;
  }
}

/** The project's Prettier config, resolved in Node. */
async function prettierConfig(
  root: string,
  require: NodeJS.Require,
): Promise<Record<string, unknown>> {
  try {
    const prettier = await import(
      /* @vite-ignore */ pathToFileURL(require.resolve("prettier")).href
    );
    const resolved = await prettier.resolveConfig(
      path.join(root, "README.md"),
      { editorconfig: true },
    );
    if (!resolved) return {};
    // Plugins from the config are resolved in Node; the browser gets the fixed set.
    const { plugins: _, ...options } = resolved as Record<string, unknown>;
    return options;
  } catch {
    return {};
  }
}

function readIgnore(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function moduleSource(
  prettier: BrowserPrettier,
  ignore: string,
  settings: FormatSettings,
): string {
  const names = Object.keys(prettier.plugins);
  return [
    `import * as prettier from ${JSON.stringify(prettier.standalone)};`,
    ...Object.entries(prettier.plugins).map(
      ([name, p]) => `import * as ${name} from ${JSON.stringify(p)};`,
    ),
    `export const available = true;`,
    `export const ignore = ${JSON.stringify(ignore)};`,
    `export const settings = ${JSON.stringify(settings)};`,
    `export async function formatFile(text, options) {`,
    `  return prettier.format(text, { ...options, plugins: [${names.join(", ")}] });`,
    `}`,
    "",
  ].join("\n");
}
