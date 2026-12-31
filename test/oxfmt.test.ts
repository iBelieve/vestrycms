import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { optionsFor, type FormatSettings } from "../src/core/format-options.js";
import {
  expandBraces,
  globMatcher,
  ignoreMatcher,
} from "../src/core/ignore.js";
import { formatterModule } from "../src/integration/formatter.js";
import {
  parseEditorconfig,
  parseJsonc,
  prettierOptions,
} from "../src/integration/oxfmt.js";

describe("parseJsonc", () => {
  it("reads JSON with comments and trailing commas", () => {
    expect(
      parseJsonc(`{
        // a comment
        "a": "// not a comment", /* another */
        "b": ["x /* y */", "say \\"hi\\"", "a, ]", "b,}",],
        "c": { "d": 1, // the last
        },
      }`),
    ).toEqual({
      a: "// not a comment",
      b: ["x /* y */", 'say "hi"', "a, ]", "b,}"],
      c: { d: 1 },
    });
  });
});

describe("prettierOptions", () => {
  it("keeps only the options Prettier shares, and insertFinalNewline", () => {
    expect(
      prettierOptions({
        $schema: "x",
        printWidth: 80,
        proseWrap: "always",
        sortImports: true,
        sortPackageJson: false,
        insertFinalNewline: false,
      }),
    ).toEqual({
      printWidth: 80,
      proseWrap: "always",
      insertFinalNewline: false,
    });
  });
});

describe("parseEditorconfig", () => {
  it("reads the properties Oxfmt uses, section by section", () => {
    expect(
      parseEditorconfig(`root = true
; a comment
[*]
charset = utf-8
end_of_line = CRLF
indent_style = space
indent_size = 4
max_line_length = off

[*.{md,mdx}]
max_line_length = 72
trim_trailing_whitespace = false

[/Makefile]
indent_style = tab
indent_size = tab
tab_width = 8

[*.txt]
charset = latin1
`),
    ).toEqual([
      {
        files: ["*"],
        properties: {
          end_of_line: "crlf",
          indent_style: "space",
          indent_size: "4",
          max_line_length: "off",
        },
      },
      { files: ["*.{md,mdx}"], properties: { max_line_length: "72" } },
      {
        files: ["./Makefile"],
        properties: { indent_style: "tab", indent_size: "tab", tab_width: "8" },
      },
    ]);
  });
});

describe("globMatcher", () => {
  it("matches a name in any directory, and a path from the root", () => {
    const matches = (patterns: string[], path: string) =>
      globMatcher(patterns)(path);
    expect(matches(["*.md"], "a/b.md")).toBe(true);
    expect(matches(["*.{yml,yaml}"], "a/b.yaml")).toBe(true);
    expect(matches(["notes/*.md"], "notes/a.md")).toBe(true);
    expect(matches(["notes/*.md"], "notes/sub/a.md")).toBe(false);
    expect(matches(["notes/**"], "notes/sub/a.md")).toBe(true);
    // A directory's name doesn't match the files in it.
    expect(matches(["notes"], "notes/a.md")).toBe(false);
    expect(matches(["./a.md"], "a.md")).toBe(true);
    expect(matches(["./a.md"], "b/a.md")).toBe(false);
    expect(matches([], "a.md")).toBe(false);
  });

  it("expands every brace group", () => {
    expect(expandBraces("{a,b}/*.{yml,yaml}")).toEqual([
      "a/*.yml",
      "a/*.yaml",
      "b/*.yml",
      "b/*.yaml",
    ]);
    expect(expandBraces("{single}.md")).toEqual(["{single}.md"]);
  });
});

describe("optionsFor", () => {
  const settings: FormatSettings = {
    defaults: { printWidth: 100, tabWidth: 2 },
    options: { proseWrap: "always" },
    overrides: [
      { files: ["*.{md,mdx}"], options: { printWidth: 60 } },
      {
        files: ["docs/*.md"],
        excludeFiles: ["docs/keep.md"],
        options: { printWidth: 40, proseWrap: "never" },
      },
    ],
    editorconfig: [
      {
        files: ["*"],
        properties: { indent_size: "4", max_line_length: "120" },
      },
      { files: ["*.md"], properties: { insert_final_newline: "false" } },
      {
        files: ["*.yaml"],
        properties: { indent_size: "unset", max_line_length: "off" },
      },
      { files: ["*.json"], properties: { tab_width: "8", indent_size: "tab" } },
    ],
  };

  it("applies the config, then its overrides, over editorconfig and the defaults", () => {
    expect(optionsFor("data.yml", settings)).toEqual({
      printWidth: 120,
      tabWidth: 4,
      proseWrap: "always",
    });
    expect(optionsFor("a/b.md", settings)).toEqual({
      printWidth: 60,
      tabWidth: 4,
      proseWrap: "always",
      insertFinalNewline: false,
    });
    expect(optionsFor("docs/a.md", settings)).toMatchObject({
      printWidth: 40,
      proseWrap: "never",
    });
    expect(optionsFor("docs/keep.md", settings).printWidth).toBe(60);
    expect(optionsFor("docs/sub/a.md", settings).printWidth).toBe(60);
  });

  it("merges a file's editorconfig sections before reading them", () => {
    // `unset` and `off` clear what an earlier section set.
    expect(optionsFor("data.yaml", settings)).toEqual({
      printWidth: 100,
      tabWidth: 2,
      proseWrap: "always",
    });
    // `tab_width` wins over `indent_size` (not `tab`, which is skipped).
    expect(optionsFor("data.json", settings).tabWidth).toBe(8);
  });
});

const exec = promisify(execFile);
const oxfmtBin = path.resolve("node_modules/.bin/oxfmt");
const fixtures = path.resolve("test/fixtures/mdx");
const prose =
  "A paragraph of plain prose that runs on well past any print width, with *emphasis*, `code` and [a link](https://example.com/a/rather/long/path) in it, and then some more words to pass a hundred characters.";
const list = `- First item, which is long enough that it should wrap once proseWrap is always.\n  - A nested item\n- Second\n\n1. One\n1. Two\n`;
const files: Record<string, string> = {
  "notes/a.md": `# Notes\n\n${prose}\n\n${list}`,
  "notes/sub/b.md": `${prose}\n\n${list}`,
  "notes/keep.md": `${prose}\n`,
  "drafts/x.md": `#   Draft\n\n${prose}\n*  odd list\n`,
  "ignored.md": `#   Ignored\n\n${prose}\n`,
  "data/site.yaml": `title:   "Site's \\"title\\""\nsocial: {twitter: x, github:   y}\nitems:\n    - name: 'one'\n      tags: [a,   b]\n    - name: two\nlong: ${prose}\n`,
  "data/menu.yml": `- label: Home\n  children: [{label: A}, {label: B}]\n`,
  "data/nav.json": `{"main":[{"label":"Home","href":"/"},{"label":"About us and our long history, which goes back a very long way indeed","href":"/about","children":[]}],"n":1}\n`,
  "notes/code.md": `# Code\n\n\`\`\`ts\nconst  a:number=1\n\`\`\`\n\n\`\`\`css\na{color:red}\n\`\`\`\n\n\`\`\`html\n<div><p>hi</p>\n</div>\n\`\`\`\n\n\`\`\`graphql\nquery{a{b}}\n\`\`\`\n\n\`\`\`vue\n<template><div>x</div></template>\n\`\`\`\n`,
  "pages/esm.md": `import {a,b} from 'x'\n\n#   Esm\n`,
  "content/page.mdx": `---\ntitle:   'A page'\ntags: [one,two]\n---\nimport Figure from "../components/Figure.astro"\nimport {a,b} from '../lib'\n\n${prose}\n\n<Figure src="x.jpg" caption='A caption that is rather long, to see how it is wrapped by the formatter here' />\n\n${list}`,
};
for (const name of readdirSync(fixtures))
  files[`content/${name}`] = readFileSync(path.join(fixtures, name), "utf8");

/**
 * The real check: a project formatted by the `oxfmt` CLI comes out exactly
 * as the control panel formats each file, with the module it is given.
 */
describe.each([
  {
    project: "a config with overrides, editorconfig and ignore patterns",
    config: `{
      "printWidth": 72,
      "proseWrap": "always",
      "singleQuote": true,
      "overrides": [
        { "files": ["*.yaml"], "options": { "bracketSpacing": false } },
        { "files": ["notes/*.md"], "excludeFiles": ["notes/keep.md"], "options": { "printWidth": 50 } },
      ],
      "ignorePatterns": ["drafts/"],
    }`,
    editorconfig:
      "root = true\n[*]\nindent_size = 4\nmax_line_length = 60\n[*.{yml,yaml}]\nindent_size = 2\n[*.json]\nindent_style = tab\n",
    changed: ["notes/a.md", "notes/keep.md", "data/nav.json"],
  },
  {
    project: "Oxfmt's defaults",
    config: "{}",
    editorconfig: null,
    changed: ["data/site.yaml", "data/nav.json", "content/page.mdx"],
  },
  {
    project: "editorconfig's line length and indentation",
    config: '{ "proseWrap": "always" }',
    editorconfig:
      "[*]\nmax_line_length = 60\nindent_size = 3\n[*.md]\nmax_line_length = 40\n",
    changed: ["notes/a.md", "data/nav.json"],
  },
  {
    project:
      "brace and directory globs, associations, the final newline and editorconfig's sections merged",
    config: `{
      "overrides": [
        { "files": ["*.{yml,json}"], "options": { "bracketSpacing": false } },
        { "files": ["data"], "options": { "printWidth": 30 } },
        { "files": ["notes/**"], "excludeFiles": ["**/keep.{md,txt}"], "options": { "proseWrap": "always" } },
        { "files": ["*.yml"], "options": { "insertFinalNewline": false } },
      ],
      "associations": [{ "files": ["pages/*.md"], "language": "mdx" }],
      "ignorePatterns": ["drafts/", "!ignored.md"],
    }`,
    editorconfig:
      "[*]\nindent_size = 3\ntab_width = 6\n[*.md]\ninsert_final_newline = false\n[*.yaml]\ntab_width = unset\nmax_line_length = 40\n[/data/site.yaml]\nmax_line_length = off\n[*.json]\nindent_size = tab\n",
    changed: [
      "notes/a.md",
      "notes/code.md",
      "data/menu.yml",
      "data/nav.json",
      "pages/esm.md",
    ],
  },
])(
  "formatting as Oxfmt, with $project",
  ({ config, editorconfig, changed }) => {
    let dir: string;

    beforeAll(async () => {
      dir = await mkdtemp(path.join(tmpdir(), "vestry-oxfmt-"));
      await writeFile(path.join(dir, ".oxfmtrc.jsonc"), config);
      if (editorconfig)
        await writeFile(path.join(dir, ".editorconfig"), editorconfig);
      await writeFile(path.join(dir, ".prettierignore"), "ignored.md\n");
      for (const [name, text] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
        await writeFile(path.join(dir, name), text);
      }
      await exec(oxfmtBin, ["."], { cwd: dir });
    });

    afterAll(() => rm(dir, { recursive: true, force: true }));

    it("has files Oxfmt changes and files it leaves alone", async () => {
      const changedFiles: string[] = [];
      for (const name of Object.keys(files))
        if ((await readFile(path.join(dir, name), "utf8")) !== files[name])
          changedFiles.push(name);
      expect(changedFiles).toEqual(expect.arrayContaining(changed));
      expect(changedFiles).not.toContain("ignored.md");
    });

    it.each(Object.keys(files))("%s", async (name) => {
      const source = await formatterModule(dir, "oxfmt");
      const modulePath = path.join(dir, `formatter-${Math.random()}.mjs`);
      await writeFile(modulePath, source);
      const mod = (await import(
        /* @vite-ignore */ pathToFileURL(modulePath).href
      )) as typeof import("virtual:vestry/formatter");
      expect(mod.available).toBe(true);
      const text = files[name];
      const ignored = mod.ignore.some((source) => ignoreMatcher(source)(name));
      const formatted = ignored
        ? text
        : await mod.formatFile(text, {
            ...optionsFor(name, mod.settings),
            filepath: name,
          });
      expect(formatted).toBe(await readFile(path.join(dir, name), "utf8"));
    });
  },
);

/**
 * A site in a folder of a monorepo that is formatted from its root: the
 * repository's config, ignore file and `.editorconfig` apply, their patterns
 * matching the site's files by their path from the root.
 */
describe("formatting as Oxfmt, for a site in a monorepo formatted from its root", () => {
  const site = "sites/blog";
  const siteFiles = Object.fromEntries(
    Object.entries(files).filter(([name]) => !name.startsWith("content/")),
  );
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(path.join(tmpdir(), "vestry-oxfmt-monorepo-"));
    await mkdir(path.join(repo, ".git"));
    await writeFile(
      path.join(repo, ".oxfmtrc.json"),
      JSON.stringify({
        printWidth: 72,
        overrides: [
          {
            files: [`${site}/notes/**`],
            excludeFiles: ["**/keep.md"],
            options: { proseWrap: "always", printWidth: 50 },
          },
        ],
        ignorePatterns: [`${site}/drafts/`],
      }),
    );
    await writeFile(
      path.join(repo, ".editorconfig"),
      `root = true\n[${site}/data/*.json]\nindent_style = tab\n`,
    );
    await writeFile(path.join(repo, ".prettierignore"), `${site}/ignored.md\n`);
    for (const [name, text] of Object.entries(siteFiles)) {
      const file = path.join(repo, site, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    await exec(oxfmtBin, ["."], { cwd: repo });
  });

  afterAll(() => rm(repo, { recursive: true, force: true }));

  it("has files Oxfmt changes and files it leaves alone", async () => {
    const read = (name: string) =>
      readFile(path.join(repo, site, name), "utf8");
    expect(await read("notes/a.md")).not.toBe(siteFiles["notes/a.md"]);
    expect(await read("data/nav.json")).toContain("\t");
    expect(await read("drafts/x.md")).toBe(siteFiles["drafts/x.md"]);
    expect(await read("ignored.md")).toBe(siteFiles["ignored.md"]);
  });

  it.each(Object.keys(siteFiles))("%s", async (name) => {
    const source = await formatterModule(path.join(repo, site));
    const modulePath = path.join(repo, `formatter-${Math.random()}.mjs`);
    await writeFile(modulePath, source);
    const mod = (await import(
      /* @vite-ignore */ pathToFileURL(modulePath).href
    )) as typeof import("virtual:vestry/formatter");
    expect(mod.pathPrefix).toBe(site);
    const text = siteFiles[name];
    const matched = `${mod.pathPrefix}/${name}`;
    const ignored = mod.ignore.some((source) => ignoreMatcher(source)(matched));
    const formatted = ignored
      ? text
      : await mod.formatFile(text, {
          ...optionsFor(matched, mod.settings),
          filepath: name,
        });
    expect(formatted).toBe(await readFile(path.join(repo, site, name), "utf8"));
  });
});

/**
 * A site that is formatted from its own folder of a monorepo (its Oxfmt
 * config there), with the `.editorconfig` at the repository's top, as for
 * the Wartburg site in `web/`: Oxfmt reads the nearest `.editorconfig` up
 * the tree, and matches its globs from that file's folder.
 */
describe("formatting as Oxfmt, for a site run from its own folder with the repository's .editorconfig", () => {
  const site = "web";
  const siteFiles = Object.fromEntries(
    Object.entries(files).filter(([name]) => !name.startsWith("content/")),
  );
  let repo: string;

  beforeAll(async () => {
    repo = await mkdtemp(path.join(tmpdir(), "vestry-oxfmt-web-"));
    await mkdir(path.join(repo, ".git"));
    await mkdir(path.join(repo, site));
    await writeFile(
      path.join(repo, site, ".oxfmtrc.json"),
      JSON.stringify({ proseWrap: "always", ignorePatterns: ["drafts/"] }),
    );
    await writeFile(path.join(repo, site, ".prettierignore"), "ignored.md\n");
    await writeFile(
      path.join(repo, ".editorconfig"),
      `root = true\n[*]\nindent_size = 4\n[${site}/notes/*.md]\nmax_line_length = 40\n[notes/*.md]\nmax_line_length = 70\n`,
    );
    for (const [name, text] of Object.entries(siteFiles)) {
      const file = path.join(repo, site, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    await exec(oxfmtBin, ["."], { cwd: path.join(repo, site) });
  });

  afterAll(() => rm(repo, { recursive: true, force: true }));

  it("has files the repository's .editorconfig changes", async () => {
    // Wrapped at the 40 columns of its `web/notes/*.md` section, not 70.
    const a = await readFile(path.join(repo, site, "notes/a.md"), "utf8");
    expect(a).toContain("\nA paragraph of plain prose that runs on\n");
  });

  it.each(Object.keys(siteFiles))("%s", async (name) => {
    const source = await formatterModule(path.join(repo, site));
    const modulePath = path.join(repo, `formatter-${Math.random()}.mjs`);
    await writeFile(modulePath, source);
    const mod = (await import(
      /* @vite-ignore */ pathToFileURL(modulePath).href
    )) as typeof import("virtual:vestry/formatter");
    expect(mod.pathPrefix).toBe("");
    expect(mod.settings.editorconfigPrefix).toBe(site);
    const text = siteFiles[name];
    const ignored = mod.ignore.some((source) => ignoreMatcher(source)(name));
    const formatted = ignored
      ? text
      : await mod.formatFile(text, {
          ...optionsFor(name, mod.settings),
          filepath: name,
        });
    expect(formatted).toBe(await readFile(path.join(repo, site, name), "utf8"));
  });
});
