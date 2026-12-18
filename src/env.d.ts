declare module "virtual:vestry/config" {
  const config: import("./config/types.js").VestryConfig;
  export default config;
}

declare module "virtual:vestry/index" {
  const index: import("./core/index-types.js").BuildIndex;
  export default index;
}

declare module "virtual:vestry/runtime" {
  export const basePath: string;
  export const name: string;
}

declare module "virtual:vestry/formatter" {
  export const available: boolean;
  /**
   * The project's folder from where the formatter runs (`sites/blog` in a
   * monorepo formatted from its root, else `""`): the ignore patterns and
   * `settings`' globs match a file by its path from there.
   */
  export const pathPrefix: string;
  /**
   * The sources of patterns of files to save as written (`.prettierignore`,
   * Oxfmt's `ignorePatterns`): a file any of them ignores.
   */
  export const ignore: string[];
  /**
   * The project's own `.prettierignore` when the formatter runs from a
   * folder above it: patterns that match a file by its path in the project.
   */
  export const siteIgnore: string[];
  /** The project's options, for `optionsFor` (`core/format-options.ts`). */
  export const settings: import("./core/format-options.js").FormatSettings;
  /** Formats with Prettier, given the file's options and its `filepath`. */
  export function formatFile(
    text: string,
    options: Record<string, unknown>,
  ): Promise<string>;
}

declare module "virtual:vestry/logo" {
  /** The logo for dark surfaces as a build asset, or null to load it through the API. */
  export const onDark: string | null;
  /** The logo for light surfaces as a build asset, or null to load it through the API. */
  export const onLight: string | null;
}
