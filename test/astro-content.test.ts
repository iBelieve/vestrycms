/** Generated content collections, loaded by Astro in a temporary project. */
import { createRequire } from "node:module";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sync } from "astro";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { serializeEntry } from "../src/core/entries.js";

const src = fileURLToPath(new URL("../src", import.meta.url));

const VESTRY_CONFIG = `
import { collection, defineConfig, fields, singleton } from "${src}/config/index.ts";

export default defineConfig({
  repo: { owner: "o", name: "r" },
  collections: {
    posts: collection({
      label: "Posts",
      path: "src/content/posts/**.md",
      schema: {
        title: fields.text({ required: true }),
        date: fields.date({ storeIn: "filename" }),
        cover: fields.image({ directory: "src/assets" }),
        author: fields.reference({ collection: "people" }),
        tags: fields.array(fields.text()),
      },
    }),
    guides: collection({
      label: "Guides",
      path: "src/content/guides/**/index.md",
      schema: { title: fields.text() },
    }),
    pages: collection({
      label: "Pages",
      path: "src/content/pages/*.md",
      schema: { title: fields.text({ required: true }) },
      templates: {
        home: {
          slugs: ["index"],
          schema: { hero: fields.image({ directory: "src/assets" }) },
        },
        landing: { schema: { offer: fields.text({ required: true }) } },
      },
    }),
    parts: collection({
      label: "Parts",
      path: "src/content/parts/part-**.md",
      schema: { title: fields.text() },
    }),
    ranks: collection({
      label: "Ranks",
      path: "src/data/ranks.yaml",
      schema: { id: fields.number({ required: true }) },
    }),
    notes: collection({
      label: "Notes",
      path: "src/content/notes/*.yaml",
      schema: { when: fields.text(), code: fields.text() },
    }),
    people: collection({
      label: "People",
      path: "src/data/people.yaml",
      idField: "name",
      schema: { name: fields.text({ required: true }), id: fields.number() },
    }),
  },
  singletons: {
    home: singleton({
      label: "Home",
      path: "src/data/home.json",
      schema: { tagline: fields.text(/* tagline */) },
    }),
  },
});
`;

const CONTENT_CONFIG = `
import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { contentCollection, contentSingleton } from "${src}/astro/index.ts";
import config from "../vestry.config";

const { posts, guides, pages, parts, ranks, notes, people } = config.collections;
export const collections = {
  posts: defineCollection(
    contentCollection(posts, {
      extend: ({ fields }) => ({
        tags: fields.tags.transform((tags) => tags ?? []),
        legacy: z.string().optional(),
      }),
    }),
  ),
  guides: defineCollection(contentCollection(guides)),
  pages: defineCollection(
    contentCollection(pages, {
      extend: ({ fields }) => ({
        title: fields.title.transform((title) => title.toUpperCase()),
      }),
    }),
  ),
  parts: defineCollection(contentCollection(parts)),
  ranks: defineCollection(contentCollection(ranks)),
  notes: defineCollection(contentCollection(notes)),
  people: defineCollection(contentCollection(people)),
  home: defineCollection(contentSingleton(config.singletons.home)),
};
`;

const PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

const FILES: Record<string, string | Buffer> = {
  "package.json": "{}",
  "vestry.config.ts": VESTRY_CONFIG,
  "src/content.config.ts": CONTENT_CONFIG,
  "src/assets/cover.gif": PIXEL,
  "src/content/posts/2026-03-01-Hello.World.md": `---
title: Hello
cover: ../../assets/cover.gif
author: Ada
legacy: kept
---

Text.
`,
  "src/content/posts/notes/2026-04-02-blank.md": `---
title: Blank
cover: ""
author: ""
tags:
---
`,
  "src/content/posts/_draft.md": "---\n---\n",
  "src/content/posts/_drafts/one.md": "---\n---\n",
  "src/content/guides/index.md": "---\ntitle: Not listed\n---\n",
  "src/content/parts/part-one.md": "---\ntitle: One\n---\n",
  "src/content/parts/part-a/b.md": "---\ntitle: B\n---\n",
  "src/content/parts/sub/part-x.md": "---\ntitle: Not listed\n---\n",
  "src/data/ranks.yaml": "- id: 10\n- id: 2\n- id: 1\n",
  "src/content/notes/a.yaml": serializeEntry("yaml", {
    data: { when: "2026-06-14", code: "0123" },
    body: "",
  }),
  "src/content/guides/start/index.md": "---\ntitle: Start\n---\n",
  "src/content/guides/start/other.md": "---\ntitle: Other\n---\n",
  "src/content/pages/index.md":
    "---\ntitle: Home\nhero: ../../assets/cover.gif\noffer: Not here\n---\n",
  "src/content/pages/sale.md":
    "---\ntemplate: landing\ntitle: Sale\noffer: Half off\n---\n",
  "src/content/pages/about.md": "---\ntitle: About\noffer: Not here\n---\n",
  "src/data/people.yaml": "- name: Ada\n  id: 7\n- name: Bo\n",
  "src/data/home.json": '{ "tagline": "Hi" }\n',
};

/** The reader of Astro's data store, from Astro's own dependencies. */
async function storeReader(): Promise<(stored: unknown) => unknown> {
  const astro = createRequire(
    createRequire(import.meta.url).resolve("astro/package.json"),
  );
  const devalue = await import(pathToFileURL(astro.resolve("devalue")).href);
  return devalue.unflatten;
}

let root: string;

const write = async (file: string, content: string | Buffer) => {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), content);
};

/** Has Astro load the content, and reads what it stored: data by entry id. */
async function load() {
  await sync({
    root,
    logLevel: "silent",
    cacheDir: "./.cache",
    configFile: false,
  });
  const unflatten = await storeReader();
  const store = unflatten(
    JSON.parse(
      await readFile(path.join(root, ".cache/data-store.json"), "utf8"),
    ),
  ) as Map<string, Map<string, { data: unknown }>>;
  return (collection: string) =>
    Object.fromEntries(
      [...(store.get(collection) ?? [])].map(([id, { data }]) => [id, data]),
    );
}

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "vestry-astro-"));
  for (const [file, content] of Object.entries(FILES))
    await write(file, content);
  await symlink(
    fileURLToPath(new URL("../node_modules", import.meta.url)),
    path.join(root, "node_modules"),
  );
});

afterAll(() => rm(root, { recursive: true, force: true }));

describe("content collections in Astro", { timeout: 60_000 }, () => {
  it("loads the entries Vestry lists, by their slugs", async () => {
    const entries = await load();
    expect(entries("posts")).toEqual({
      "2026-03-01-Hello.World": {
        title: "Hello",
        date: new Date("2026-03-01"),
        cover: expect.stringContaining("cover.gif"),
        author: { collection: "people", id: "Ada" },
        tags: [],
        legacy: "kept",
      },
      "notes/2026-04-02-blank": {
        title: "Blank",
        date: new Date("2026-04-02"),
        tags: [],
      },
    });
    expect(entries("guides")).toEqual({ start: { title: "Start" } });
    expect(entries("parts")).toEqual({
      one: { title: "One" },
      "a/b": { title: "B" },
    });
    expect(entries("notes")).toEqual({
      a: { when: "2026-06-14", code: "0123" },
    });
    expect(entries("ranks")).toEqual({
      10: { id: 10 },
      2: { id: 2 },
      1: { id: 1 },
    });
    expect(entries("people")).toEqual({
      Ada: { name: "Ada", id: 7 },
      Bo: { name: "Bo" },
    });
    expect(entries("home")).toEqual({ home: { tagline: "Hi" } });
  });

  it("gives each entry the fields of its template", async () => {
    expect((await load())("pages")).toEqual({
      index: {
        template: "home",
        title: "HOME",
        hero: expect.stringContaining("cover.gif"),
      },
      sale: { template: "landing", title: "SALE", offer: "Half off" },
      about: { title: "ABOUT" },
    });
  });

  it("reads unchanged entries again when their Vestry config changes", async () => {
    await write(
      "vestry.config.ts",
      VESTRY_CONFIG.replace("schema: { title: fields.text() }", "schema: { }"),
    );
    expect((await load())("guides")).toEqual({ start: {} });
  });

  const about = "src/content/pages/about.md";
  const people = "src/data/people.yaml";
  it.each([
    [about, "---\ntitle: A\ntemplate: home\n---\n", /not a template it can/],
    [about, "---\ntitle: A\ntemplate: gone\n---\n", /not a template it can/],
    [about, "---\ntitle: A\ntemplate: landing\n---\n", /offer/],
    [people, "- name: Ada\n- name: Ada\n", /needs its own "name"/],
    [people, "- id: 1\n", /needs its own "name"/],
    [people, "- name:\n", /needs its own "name"/],
    [people, '- name: 1\n- name: "1"\n', /needs its own "name"/],
  ])("refuses %s when it is wrong (%#)", async (file, content, message) => {
    await write(file, content);
    await expect(load()).rejects.toThrow(message);
    await write(file, FILES[file]);
  });
});
