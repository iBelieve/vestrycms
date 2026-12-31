/**
 * Formatting on save for a site in a monorepo that is formatted from the
 * repository's root: the ignore patterns and overrides match the file by
 * its path from there, and the formatter still gets the site's path.
 */
import { describe, expect, it, vi } from "vitest";
import { formatEntry } from "../../src/ui/lib/format.js";

const formatFile = vi.fn(async (text: string) => text.toUpperCase());
vi.mock("virtual:vestry/formatter", () => ({
  available: true,
  pathPrefix: "sites/blog",
  ignore: ["sites/blog/drafts/\nsites/shop/"],
  siteIgnore: ["fixtures/"],
  settings: {
    defaults: {},
    options: { printWidth: 70 },
    overrides: [
      { files: ["sites/blog/data/**"], options: { bracketSpacing: false } },
      { files: ["data/**"], options: { printWidth: 1 } },
    ],
    editorconfig: [],
  },
  formatFile,
}));

describe("formatEntry in a monorepo", () => {
  it("matches the patterns by the path from the repository's root", async () => {
    expect(await formatEntry("a: 1\n", "drafts/x.yaml", "yaml")).toBe("a: 1\n");
    expect(await formatEntry("a: 1\n", "fixtures/x.yaml", "yaml")).toBe(
      "a: 1\n",
    );
    expect(formatFile).not.toHaveBeenCalled();
    expect(await formatEntry("a: 1\n", "data/x.yaml", "yaml")).toBe("A: 1\n");
    expect(formatFile).toHaveBeenCalledWith("a: 1\n", {
      printWidth: 70,
      bracketSpacing: false,
      filepath: "data/x.yaml",
    });
  });
});
