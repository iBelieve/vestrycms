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
  /**
   * In `astro dev`, the dev server's middleware checks sign-in and says who
   * the user is in a header; false in a build.
   */
  export const devProxy: boolean;
}

declare module "virtual:vestry/custom-pages" {
  /** Loads each custom page's component, by the page's key. */
  const pages: Record<
    string,
    () => Promise<{ default: import("react").ComponentType }>
  >;
  export default pages;
}

declare module "virtual:vestry/custom-page-handlers" {
  /** Loads each custom page's request handler, by the page's key. */
  const handlers: import("./core/custom-pages.js").PageHandlers;
  export default handlers;
}

declare module "virtual:vestry/formatter" {
  export const available: boolean;
  /**
   * The sources of patterns of files to save as written (`.prettierignore`,
   * Oxfmt's `ignorePatterns`): a file any of them ignores.
   */
  export const ignore: string[];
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
