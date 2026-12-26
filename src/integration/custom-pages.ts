import path from "node:path";
import type { VestryConfig } from "../config/types.js";

/**
 * Generates a module whose default export loads each custom page's
 * `component` (for the browser) or `api` (for the server), by its key. Each
 * is a dynamic import, so a page's code loads when it's opened.
 */
export function pageModules(
  root: string,
  config: VestryConfig,
  kind: "component" | "api",
): string {
  const entries = Object.entries(config.customPages ?? {}).flatMap(
    ([key, page]) => {
      const file = page[kind];
      return file
        ? [
            `${JSON.stringify(key)}: () => import(${JSON.stringify(path.join(root, file))}),`,
          ]
        : [];
    },
  );
  return `export default {\n${entries.join("\n")}\n};`;
}

/**
 * Whether an import is of React by a custom page's component (or a module
 * beside or below it). Those resolve to the control panel's own copy: hooks
 * and context need the page and the panel to share one, and the site then
 * needs only React's types.
 */
export function isPageReact(
  root: string,
  config: VestryConfig,
  id: string,
  importer: string | undefined,
): boolean {
  if (!importer || !/^react(-dom)?(\/|$)/.test(id)) return false;
  return Object.values(config.customPages ?? {}).some((page) =>
    importer.startsWith(
      `${path.dirname(path.join(root, page.component))}${path.sep}`,
    ),
  );
}
