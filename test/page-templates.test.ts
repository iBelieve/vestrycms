/** Per-entry templates: which one applies, switching, the server and the config checks. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyTemplate,
  collection,
  defineConfig,
  entryTemplate,
  fields,
} from "../src/config/index.js";
import type { CollectionConfig } from "../src/config/types.js";
import { validateConfig } from "../src/config/validate.js";
import { ContentService } from "../src/core/service.js";
import { LocalSource } from "../src/core/sources/local.js";
import { buildIndex } from "../src/integration/build-index.js";
import {
  EMPTY_SHELF,
  newEntryData,
  removedByTemplate,
  switchTemplate,
  templateOptions,
} from "../src/ui/pages/entry-template.js";

const pages = (overrides: Partial<CollectionConfig> = {}) =>
  collection({
    label: "Pages",
    path: "src/pages/**.md",
    schema: { title: fields.text() },
    defaultTemplate: "standard",
    templates: {
      home: {
        slugs: ["index"],
        schema: { hero: fields.object({ heading: fields.text() }) },
      },
      standard: { schema: { banner: fields.boolean(), lead: fields.text() } },
      team: {
        label: "Team page",
        body: false,
        schema: {
          lead: fields.array(fields.text()),
          people: fields.array(fields.reference({ collection: "people" })),
          layout: fields.select({
            options: [{ label: "Grid", value: "grid" }],
          }),
        },
      },
      article: { schema: { lead: fields.text() } },
    },
    ...overrides,
  });

describe("entryTemplate", () => {
  it("takes the slug's template, then the file's, then the default", () => {
    const col = pages();
    expect(entryTemplate(col, "index", { template: "team" })).toBe("home");
    expect(entryTemplate(col, "Index", {})).toBe("home");
    expect(entryTemplate(col, "about", { template: "team" })).toBe("team");
    expect(entryTemplate(col, "about", {})).toBe("standard");
    expect(entryTemplate(pages({ defaultTemplate: undefined }), "a", {})).toBe(
      undefined,
    );
  });

  it("gives none for a name that isn't a choice", () => {
    for (const template of ["home", "gone", "constructor", 3])
      expect(entryTemplate(pages(), "about", { template })).toBe(undefined);
  });

  it("reads the collection's templateField", () => {
    const col = pages({ templateField: "layout" });
    expect(entryTemplate(col, "about", { layout: "article" })).toBe("article");
  });

  it("puts a template's sections and body in place of the collection's", () => {
    const col = pages({ sections: ["body"], body: { label: "Text" } });
    expect(applyTemplate(col, "team")).toMatchObject({
      sections: ["body"],
      body: false,
    });
    expect(Object.keys(applyTemplate(col, "article").schema)).toEqual([
      "title",
      "lead",
    ]);
    expect(applyTemplate(col, undefined)).toBe(col);
  });
});

describe("switchTemplate", () => {
  const saved = {
    data: { lead: "Hi", title: "About", extra: 1, banner: true },
    body: "Text",
  };

  it("keeps shared, common and undescribed values, and drops the rest", () => {
    const { state } = switchTemplate(
      pages(),
      saved,
      EMPTY_SHELF,
      "article",
      saved.data,
    );
    expect(state).toEqual({
      data: { lead: "Hi", title: "About", extra: 1, template: "article" },
      body: "Text",
    });
  });

  it("drops a value of another type, and the body where there is none", () => {
    const { state } = switchTemplate(
      pages(),
      saved,
      EMPTY_SHELF,
      "team",
      saved.data,
    );
    expect(state).toEqual({
      data: { title: "About", extra: 1, layout: "grid", template: "team" },
      body: "",
    });
    expect(removedByTemplate(pages(), saved, state.data)).toEqual([
      "Banner",
      "Lead",
      "Content",
    ]);
  });

  it("gives back exactly what was saved, by way of other templates", () => {
    const col = pages();
    let now: ReturnType<typeof switchTemplate> = {
      state: saved,
      shelf: EMPTY_SHELF,
    };
    for (const to of ["team", "article", "team", "standard"])
      now = switchTemplate(col, now.state, now.shelf, to, saved.data);
    expect(JSON.stringify(now.state)).toBe(JSON.stringify(saved));
    expect(removedByTemplate(col, saved, now.state.data)).toEqual([]);
  });

  it("can leave a template that no longer exists, for none", () => {
    const col = pages({ defaultTemplate: undefined });
    const gone = { data: { title: "A", template: "gone" }, body: "" };
    expect(templateOptions(col, gone.data).at(-1)).toEqual({
      value: "gone",
      label: "Unknown template “gone”",
    });
    const { state } = switchTemplate(
      col,
      gone,
      EMPTY_SHELF,
      undefined,
      gone.data,
    );
    expect(state.data).toEqual({ title: "A" });
  });

  it("starts a new entry on the default template, by name", () => {
    expect(newEntryData(pages())).toEqual({
      template: "standard",
      banner: false,
    });
    expect(newEntryData(pages({ defaultTemplate: undefined }))).toEqual({});
  });
});

describe("the server", () => {
  const config = defineConfig({
    repo: { owner: "o", name: "r" },
    collections: {
      pages: pages(),
      people: collection({
        label: "People",
        path: "src/people/*.md",
        schema: { title: fields.text() },
      }),
      rows: collection({
        label: "Rows",
        path: "src/rows.yaml",
        schema: { id: fields.text() },
        templates: {
          first: {
            slugs: ["one"],
            schema: { who: fields.reference({ collection: "people" }) },
          },
          pic: { schema: { image: fields.image({ directory: "src/pics" }) } },
        },
      }),
    },
  });
  const files = {
    "src/pages/index.md": "---\ntitle: Home\nhero:\n  heading: Hi\n---\n",
    "src/pages/team.md":
      "---\ntitle: Team\ntemplate: team\npeople:\n  - ann\n---\n",
    "src/pages/about.md": "---\ntitle: About\npeople:\n  - ann\n---\n",
    "src/people/ann.md": "---\ntitle: Ann\n---\n",
    "src/rows.yaml":
      "- id: one\n  who: ann\n- id: two\n  who: ann\n- id: three\n  template: pic\n  image: ./pics/a.png\n",
  };
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0))
      await rm(root, { recursive: true, force: true });
  });
  async function open() {
    const root = await mkdtemp(path.join(tmpdir(), "vestry-page-templates-"));
    roots.push(root);
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    const index = await buildIndex(root, config);
    return {
      root,
      index,
      service: new ContentService(config, new LocalSource(root), index),
      read: (file: string) => readFile(path.join(root, file), "utf8"),
    };
  }

  it("follows a rename through the fields of each entry's template", async () => {
    const { service, read, index } = await open();
    // Listings hold a template's references, and leave out other nested data.
    expect(index.files["src/pages/team.md"].data).toHaveProperty("people");
    expect(index.files["src/pages/index.md"].data).not.toHaveProperty("hero");
    const found = await service.referencesTo("people", "ann");
    expect(found.map((r) => r.slug)).toEqual(["team", "one"]);
    await service.saveEntry("people", "ann", {
      data: { title: "Ann" },
      slug: "anna",
    });
    expect(await read("src/pages/team.md")).toContain("- anna");
    expect(await read("src/pages/about.md")).toContain("- ann\n");
    const rows = await read("src/rows.yaml");
    expect(rows).toContain("id: one\n  who: anna");
    expect(rows).toContain("id: two\n  who: ann\n");
  });

  it("reads and writes a template's assets, and allows their folder", async () => {
    const { service, read } = await open();
    const entry = await service.getEntry("rows", "three");
    expect(entry?.data.image).toBe("src/pics/a.png");
    await service.saveEntry("rows", "three", { data: entry!.data });
    expect(await read("src/rows.yaml")).toContain("image: ./pics/a.png");
    expect(service.allowedDirectories()).toContain("src/pics");
  });

  it("keeps a fixed template's entry where it is", async () => {
    const { service } = await open();
    await expect(service.deleteEntry("pages", "index")).rejects.toThrow(
      /reserved/,
    );
    await expect(
      service.saveEntry("pages", "about", { data: {}, slug: "index" }),
    ).rejects.toThrow(/reserved/);
    // Unlike a reserved slug, it leaves the slugs under it free.
    await expect(
      service.saveEntry("pages", null, { data: {}, slug: "index/more" }),
    ).resolves.toMatchObject({ slug: "index/more" });
  });
});

describe("the config check", () => {
  const check = (overrides: Partial<CollectionConfig>) => () =>
    validateConfig(
      defineConfig({
        repo: { owner: "o", name: "r" },
        collections: { pages: pages(overrides) },
      }),
    );
  const only = (template: unknown, rest: Partial<CollectionConfig> = {}) =>
    check({
      defaultTemplate: undefined,
      templates: { a: template } as CollectionConfig["templates"],
      ...rest,
    });

  it("accepts templates", () => {
    expect(check({})).not.toThrow();
    expect(only({})).not.toThrow();
  });

  it.each<[string, () => void, RegExp]>([
    ["no templates", check({ templates: undefined }), /has no templates/],
    ["a list", check({ templates: [] as never }), /must be an object/],
    ["a non-object", only("x"), /template "a" must be an object/],
    [
      "no name",
      check({ defaultTemplate: undefined, templates: { "": {} } }),
      /no name/,
    ],
    ["an empty key", check({ templateField: "" }), /must be a frontmatter key/],
    [
      "a shared key",
      only({ schema: { title: fields.text() } }),
      /"title" is already a field of every entry/,
    ],
    [
      "the template's key",
      only({ schema: { template: fields.text() } }),
      /"template" is where each entry's template is saved/,
    ],
    [
      "the template's key, shared",
      only({}, { templateField: "title" }),
      /also a field/,
    ],
    [
      "the status field",
      only(
        { schema: { draft: fields.boolean() } },
        { status: { field: "draft" } },
      ),
      /status\.field/,
    ],
    [
      "a file name's date",
      only({ schema: { date: fields.date({ storeIn: "filename" }) } }),
      /only for a field every entry has/,
    ],
    [
      "an unknown component",
      only({ body: { components: ["Nope"] } }),
      /unknown component "Nope"/,
    ],
    ["no slugs", only({ slugs: [] }), /no entry could use it/],
    ["a bad slug", only({ slugs: ["../x"] }), /not a slug/],
    [
      "a slug twice",
      check({
        defaultTemplate: undefined,
        templates: { a: { slugs: ["x"] }, b: { slugs: ["X"] } },
      }),
      /so is template "a"/,
    ],
    ["an unknown default", check({ defaultTemplate: "x" }), /not one of/],
    ["a fixed default", check({ defaultTemplate: "home" }), /fixed to its/],
  ])("refuses %s", (_, run, message) => {
    expect(run).toThrow(message);
  });
});
