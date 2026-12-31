import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { VestryConfig } from "../config/types.js";
import type { FormatSettings } from "../core/format-options.js";
import { findGitRoot, foldersUpTo, pathFrom } from "./git.js";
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
 * In a monorepo the formatter may be set up for the whole repository: its
 * config, ignore file and `.editorconfig` are read where it runs from (see
 * `formatSetup`), and their patterns match the site's files by their path
 * from there (`pathPrefix`).
 *
 * `format: false`, and an Oxfmt config Vestry cannot read, give the no-op
 * module.
 */
export async function formatterModule(
  root: string,
  format: VestryConfig["format"] = true,
): Promise<string> {
  const setup = formatSetup(root, format);
  const prettier = setup && browserPrettier(root, setup.formatter);
  if (!setup || !prettier) return NONE;
  const { formatter, home } = setup;
  const pathPrefix = pathFrom(home, root);
  const prettierIgnore = readIgnore(path.join(home, ".prettierignore"));
  // The project's own ignore file, if the formatter runs from above it:
  // its files stay as written when the formatter runs from the project too.
  const siteIgnore =
    home === root ? [] : [readIgnore(path.join(root, ".prettierignore"))];
  if (formatter === "oxfmt") {
    let oxfmt: Awaited<ReturnType<typeof oxfmtSettings>>;
    try {
      oxfmt = await oxfmtSettings(home);
    } catch (error) {
      // Formatting with options Oxfmt wouldn't use is worse than not at all.
      console.warn(
        "[vestry] Could not read the Oxfmt config, so saves are not formatted:",
        error,
      );
      return NONE;
    }
    // Each is a source of its own: a `!` in one doesn't undo the other.
    const ignore = [prettierIgnore, oxfmt.ignorePatterns.join("\n")];
    return moduleSource(prettier, {
      ignore: ignore.filter(Boolean),
      siteIgnore: siteIgnore.filter(Boolean),
      settings: oxfmt.settings,
      pathPrefix,
    });
  }
  return moduleSource(prettier, {
    ignore: [prettierIgnore].filter(Boolean),
    siteIgnore: siteIgnore.filter(Boolean),
    settings: {
      defaults: {},
      options: await prettierConfig(root, prettier.require),
      overrides: [],
      editorconfig: [],
    },
    pathPrefix,
  });
}

const NONE = `export const available = false;\nexport const pathPrefix = "";\nexport const ignore = [];\nexport const siteIgnore = [];\nexport const settings = { defaults: {}, options: {}, overrides: [], editorconfig: [] };\nexport async function formatFile(text) { return text; }\n`;

/**
 * Which formatter the project uses: Oxfmt if it has an Oxfmt config or lists
 * `oxfmt` in its `package.json`, else Prettier if it has a Prettier config or
 * lists `prettier`. A Prettier that is only there for another package (as
 * Vestry's own is) doesn't count. `format: "prettier"` or `"oxfmt"` names it
 * instead. See `formatSetup` for a project in a monorepo.
 */
export function detectFormatter(
  root: string,
  format: VestryConfig["format"],
): Formatter | null {
  return formatSetup(root, format)?.formatter ?? null;
}

/**
 * The project's formatter and the folder it runs from. In a monorepo
 * either may be set up above the project, so both are looked for from the
 * project's root up to its git checkout's (outside git, only in the
 * project's root): the formatter is the one the nearest folder sets up
 * (as `detectFormatter` reads a folder), and it runs from the nearest
 * folder with its config, else the nearest whose `package.json` lists
 * it, else the project's root.
 */
export function formatSetup(
  root: string,
  format: VestryConfig["format"],
): { formatter: Formatter; home: string } | null {
  if (format === false) return null;
  const folders = foldersUpTo(root, findGitRoot(root));
  const formatter =
    format === "prettier" || format === "oxfmt"
      ? format
      : folders.map(formatterIn).find((found) => found !== null);
  if (!formatter) return null;
  const configured =
    formatter === "oxfmt"
      ? (dir: string) => findOxfmtConfig(dir) !== null
      : (dir: string) =>
          hasPrettierConfig(dir) || readPackage(dir).prettier !== undefined;
  const home =
    folders.find(configured) ??
    folders.find((dir) => dependenciesOf(readPackage(dir)).has(formatter)) ??
    root;
  return { formatter, home };
}

/** The formatter one folder sets up (see `detectFormatter`), if any. */
function formatterIn(dir: string): Formatter | null {
  const pkg = readPackage(dir);
  const dependencies = dependenciesOf(pkg);
  if (findOxfmtConfig(dir) || dependencies.has("oxfmt")) return "oxfmt";
  if (dependencies.has("prettier") || pkg.prettier || hasPrettierConfig(dir))
    return "prettier";
  return null;
}

function dependenciesOf(pkg: PackageJson): Set<string> {
  return new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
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

/** The Prettier plugins for the files Vestry saves and their code blocks. */
const PLUGINS = [
  "markdown",
  "yaml",
  "babel",
  "estree",
  "typescript",
  "postcss",
  "html",
  "graphql",
];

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
    // Markdown's code blocks are formatted too, as `prettier` and `oxfmt` do.
    const plugins = Object.fromEntries(
      PLUGINS.map((name) => [name, path.join(pkgDir, `plugins/${name}.mjs`)]),
    );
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
  {
    ignore,
    siteIgnore,
    settings,
    pathPrefix,
  }: {
    ignore: string[];
    siteIgnore: string[];
    settings: FormatSettings;
    pathPrefix: string;
  },
): string {
  const names = Object.keys(prettier.plugins);
  return [
    `import * as prettier from ${JSON.stringify(prettier.standalone)};`,
    ...Object.entries(prettier.plugins).map(
      ([name, p]) => `import * as ${name} from ${JSON.stringify(p)};`,
    ),
    `export const available = true;`,
    `export const pathPrefix = ${JSON.stringify(pathPrefix)};`,
    `export const ignore = ${JSON.stringify(ignore)};`,
    `export const siteIgnore = ${JSON.stringify(siteIgnore)};`,
    `export const settings = ${JSON.stringify(settings)};`,
    // Oxfmt's `insertFinalNewline` is not Prettier's: it is applied after.
    `export async function formatFile(text, { insertFinalNewline, ...options }) {`,
    `  const formatted = await prettier.format(text, { ...options, plugins: [${names.join(", ")}] });`,
    `  return insertFinalNewline === false ? formatted.replace(/(?:\\r\\n|\\r|\\n)$/, "") : formatted;`,
    `}`,
    "",
  ].join("\n");
}
