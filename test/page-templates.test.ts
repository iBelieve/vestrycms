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
import type { BlocksField, CollectionConfig } from "../src/config/types.js";
import { validateConfig } from "../src/config/validate.js";
import { ContentService } from "../src/core/service.js";
import { LocalSource } from "../src/core/sources/local.js";
import { buildIndex } from "../src/integration/build-index.js";
import {
  newEntryData,
  newEntryShelf,
  removedByTemplate,
  savedEntryShelf,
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

  it("knows a folder's index page by Astro's id for it", () => {
    const col = pages({
      templates: { a: { slugs: ["sermons/index"] } },
      defaultTemplate: undefined,
    });
    expect(entryTemplate(col, "sermons", {})).toBe("a");
    expect(entryTemplate(col, "sermons/index", {})).toBe("a");
    expect(entryTemplate(col, "sermons/one", {})).toBeUndefined();
  });

  it("leaves dots out of slugs, as Astro's ids do", () => {
    const col = pages({
      templates: { a: { slugs: ["v1.0"] } },
      defaultTemplate: undefined,
    });
    expect(entryTemplate(col, "v10", {})).toBe("a");
  });

  it("compares a list's ids as they are, and numbers by name", () => {
    const col = pages({
      path: "src/releases.yaml",
      defaultTemplate: undefined,
      templates: { a: { slugs: ["1.2"] }, 404: {} },
    });
    expect(entryTemplate(col, "1.2", {})).toBe("a");
    expect(entryTemplate(col, "12", {})).toBeUndefined();
    expect(entryTemplate(col, "x", { template: 404 })).toBe("404");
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
  type State = { data: Record<string, unknown>; body: string };

  /** The entry after it goes through these templates in turn. */
  function through(
    col: CollectionConfig,
    entry: State,
    ...names: (string | undefined)[]
  ): State {
    return visit(col, entry, ...names).state;
  }
  function visit(
    col: CollectionConfig,
    entry: State,
    ...names: (string | undefined)[]
  ) {
    let now: ReturnType<typeof switchTemplate> = {
      state: entry,
      shelf: savedEntryShelf(col, entry),
    };
    for (const to of names)
      now = switchTemplate({
        col,
        ...now,
        to,
        saved: entry,
        filePath: "src/pages/about.md",
      });
    return now;
  }
  /** What saving would leave out after those switches. */
  function removed(col: CollectionConfig, entry: State, ...names: string[]) {
    const { state, shelf } = visit(col, entry, ...names);
    return removedByTemplate(col, entry, state, shelf);
  }
  const only = (templates: CollectionConfig["templates"]) =>
    pages({ defaultTemplate: undefined, templates });

  it("keeps shared, common and undescribed values, and drops the rest", () => {
    expect(through(pages(), saved, "article")).toEqual({
      data: { lead: "Hi", title: "About", extra: 1, template: "article" },
      body: "Text",
    });
  });

  it("drops a value of another type, and the body where there is none", () => {
    expect(through(pages(), saved, "team")).toEqual({
      data: { title: "About", extra: 1, layout: "grid", template: "team" },
      body: "",
    });
    expect(removed(pages(), saved, "team")).toEqual([
      "Banner",
      "Lead",
      "Content",
    ]);
  });

  it("gives back exactly what was saved, by way of other templates", () => {
    const state = through(
      pages(),
      saved,
      "team",
      "article",
      "team",
      "standard",
    );
    expect(JSON.stringify(state)).toBe(JSON.stringify(saved));
    expect(
      removed(pages(), saved, "team", "article", "team", "standard"),
    ).toEqual([]);
  });

  it("gives back a value whose key another template uses for another type", () => {
    const col = only({
      a: { schema: { x: fields.text() } },
      b: { schema: { x: fields.boolean() } },
      c: {},
    });
    const entry = { data: { template: "a", x: "hello" }, body: "" };
    expect(through(col, entry, "b", "c", "a")).toEqual(entry);
  });

  it("gives back a reference that the other template's empty field couldn't hold", () => {
    const ref = (name: string) => fields.reference({ collection: name });
    const col = only({
      a: { schema: { x: ref("people") } },
      b: { schema: { x: ref("teams") } },
    });
    const entry = { data: { template: "a", x: "ann" }, body: "" };
    expect(through(col, entry, "b").data).toEqual({ template: "b" });
    expect(through(col, entry, "b", "a")).toEqual(entry);
  });

  it("keeps the latest edit, whichever template it was made under", () => {
    const col = only({
      a: { schema: { lead: fields.text() } },
      b: { schema: { lead: fields.text() } },
      n: { body: false },
    });
    const args = { col, filePath: "src/pages/about.md" };
    const entry = { data: { template: "a", lead: "one" }, body: "one" };
    let now = switchTemplate({
      ...args,
      state: entry,
      shelf: savedEntryShelf(col, entry),
      to: "b",
      saved: entry,
    });
    const edited = { data: { template: "b", lead: "two" }, body: "two" };
    now = switchTemplate({
      ...args,
      ...now,
      state: edited,
      to: "n",
      saved: edited,
    });
    now = switchTemplate({ ...args, ...now, to: "a", saved: edited });
    expect(now.state).toEqual({
      data: { template: "a", lead: "two" },
      body: "two",
    });
  });

  it("keeps a toggle off, and says so when it would come back on", () => {
    const on = { showNav: fields.boolean({ default: true }) };
    const col = only({ a: { schema: on }, b: {}, c: { schema: on } });
    const entry = { data: { template: "a", showNav: false }, body: "" };
    expect(removed(col, entry, "b")).toEqual(["Show Nav"]);
    expect(through(col, entry, "b", "c").data.showNav).toBe(false);
  });

  it("gives a new entry the chosen template's defaults, but keeps edits", () => {
    const col = pages({
      defaultTemplate: "a",
      templates: {
        a: { schema: { nav: fields.boolean(), lead: fields.text() } },
        b: {
          schema: {
            nav: fields.boolean({ default: true }),
            lead: fields.text({ default: "Hello" }),
          },
        },
      },
    });
    const state = { data: newEntryData(col), body: "" };
    const args = {
      col,
      shelf: newEntryShelf(col),
      to: "b",
      saved: state,
      filePath: "",
    };
    expect(switchTemplate({ ...args, state }).state.data).toEqual({
      template: "b",
      nav: true,
      lead: "Hello",
    });
    const edited = { data: { ...state.data, lead: "Mine" }, body: "" };
    expect(switchTemplate({ ...args, state: edited }).state.data).toEqual({
      template: "b",
      nav: true,
      lead: "Mine",
    });
  });

  it("doesn't take a previewed template's default for an edit", () => {
    const layout = (...values: string[]) =>
      fields.select({
        options: values.map((value) => ({ label: value, value })),
      });
    const col = only({
      a: { schema: { layout: layout("wide", "plain") } },
      b: { schema: { layout: layout("plain", "grid") } },
    });
    const entry = { data: { template: "a", layout: "wide" }, body: "" };
    expect(through(col, entry, "b").data.layout).toBe("plain");
    expect(through(col, entry, "b", "a")).toEqual(entry);
  });

  it("treats a template named by a number like any other", () => {
    const x = { x: fields.text() };
    const col = only({ b: { schema: x }, 2024: { schema: x }, n: {} });
    const entry = { data: { template: "b", x: "old" }, body: "" };
    const first = visit(col, entry, "2024");
    const args = { col, saved: entry, filePath: "" };
    const edited = {
      data: { ...first.state.data, x: "new" },
      body: "",
    };
    const next = switchTemplate({
      ...args,
      state: edited,
      shelf: first.shelf,
      to: "n",
    });
    expect(
      switchTemplate({ ...args, ...next, to: "b" }).state.data,
    ).toMatchObject({ x: "new" });
  });

  it("carries an object only if both templates have a field for all it holds", () => {
    const text = fields.text();
    const col = only({
      a: { schema: { hero: fields.object({ h: text, image: text }) } },
      b: { schema: { hero: fields.object({ h: text }) } },
    });
    const entry = (template: string, hero: object) => ({
      data: { template, hero },
      body: "",
    });
    const plain = entry("a", { h: "Hi" });
    expect(through(col, plain, "b").data.hero).toEqual({ h: "Hi" });
    for (const [from, to] of ["ab", "ba"]) {
      const full = entry(from, { h: "Hi", image: "x.png" });
      expect(through(col, full, to).data.hero).not.toHaveProperty("image");
      expect(removed(col, full, to)).toEqual(["Hero"]);
      expect(through(col, full, to, from)).toEqual(full);
    }
  });

  it("goes back to the saved values from a draft of another template", () => {
    const col = only({
      a: { schema: { x: fields.text() } },
      b: { body: false },
    });
    const saved = { data: { template: "a", x: "hello" }, body: "Text" };
    const { state } = switchTemplate({
      col,
      state: { data: { template: "b" }, body: "" },
      shelf: savedEntryShelf(col, saved),
      to: "a",
      saved,
      filePath: "",
    });
    expect(state).toEqual(saved);
  });

  it("doesn't list what saving keeps", () => {
    const col = only({
      a: { body: false },
      b: { schema: { offer: fields.text() } },
    });
    const entry = { data: { template: "a", offer: "stray" }, body: "Hidden" };
    expect(through(col, entry, "b", "a")).toEqual(entry);
    expect(removed(col, entry, "b", "a")).toEqual([]);
  });

  it("carries dates and times only in the same form", () => {
    const col = only({
      a: {
        schema: {
          at: fields.datetime({ storage: "iso" }),
          on: fields.date({ time: "optional" }),
        },
      },
      b: { schema: { at: fields.datetime(), on: fields.date() } },
    });
    const entry = (on: string) => ({
      data: { template: "a", at: "2026-06-14T14:00:00.000Z", on },
      body: "",
    });
    expect(through(col, entry("2026-06-14T10:00"), "b").data).toEqual({
      template: "b",
    });
    expect(through(col, entry("2026-06-14"), "b").data).toEqual({
      template: "b",
      on: "2026-06-14",
    });
  });

  it("lists what was typed since the last save", () => {
    const col = only({
      a: { schema: { lead: fields.text() } },
      n: { body: false },
    });
    const blank = { data: { template: "a" }, body: "" };
    const typed = { data: { template: "a", lead: "New" }, body: "Text" };
    const { state, shelf } = switchTemplate({
      col,
      state: typed,
      shelf: savedEntryShelf(col, blank),
      to: "n",
      saved: blank,
      filePath: "",
    });
    expect(removedByTemplate(col, blank, state, shelf)).toEqual([
      "Lead",
      "Content",
    ]);
  });

  it("takes a value left in the file only if the field can show it", () => {
    const options = [{ label: "One", value: "one" }];
    const col = only({
      b: {
        schema: {
          hero: fields.image({ directory: "src/assets" }),
          kind: fields.select({ options }),
          kinds: fields.multiselect({ options }),
          rows: fields.array(fields.object({ n: fields.number() })),
          nav: fields.tree({ fields: { name: fields.text() } }),
          spot: fields.focalPoint({ image: "hero" }),
          any: fields.json(),
          parts: fields.blocks({
            types: { quote: { fields: { text: fields.text() } } },
          }),
        },
      },
    });
    const good = {
      kind: "one",
      kinds: ["one"],
      rows: [{ n: 1 }],
      nav: [{ name: "a", children: [{ name: "b" }] }],
      spot: { x: 1, y: 2 },
      any: [1],
      parts: [{ type: "quote", text: "Hi" }],
    };
    const bad = {
      hero: { image: "a.png" },
      kind: "two",
      kinds: "one",
      rows: [{ n: "1" }],
      nav: [{ name: "a", children: [3] }],
      spot: 4,
      parts: [{ type: "gone" }],
    };
    const old = (data: object) => ({
      data: { template: "old", ...data },
      body: "",
    });
    expect(through(col, old(good), "b").data).toMatchObject(good);
    expect(removed(col, old(good), "b")).toEqual([]);
    expect(through(col, old(bad), "b").data).toEqual({
      template: "b",
      kind: "one",
    });
    expect(removed(col, old(bad), "b")).toHaveLength(7);
    expect(through(col, old(bad), "b", "old")).toEqual(old(bad));
  });

  it("never loses a key the entry's own template doesn't describe", () => {
    const col = only({
      a: {},
      b: { schema: { offer: fields.text() } },
      c: {},
    });
    const entry = { data: { template: "a", offer: "stray" }, body: "" };
    expect(through(col, entry, "b").data.offer).toBe("stray");
    expect(through(col, entry, "b", "c").data.offer).toBe("stray");
    expect(through(col, entry, "b", "a")).toEqual(entry);
  });

  it("never loses body text the saved template already hid", () => {
    const col = only({ n: { body: false }, m: { body: false }, a: {} });
    const entry = { data: { template: "n" }, body: "BODY" };
    expect(through(col, entry, "m").body).toBe("BODY");
    expect(through(col, entry, "a").body).toBe("BODY");
    expect(through(col, entry, "a", "n")).toEqual(entry);
  });

  it("reads an image left in the file from where the file is", () => {
    const col = only({
      landing: { schema: { hero: fields.image({ directory: "src/assets" }) } },
    });
    const entry = {
      data: { template: "promo", hero: "../assets/a.png" },
      body: "",
    };
    expect(through(col, entry, "landing").data.hero).toBe("src/assets/a.png");
    expect(through(col, entry, "landing", "promo")).toEqual(entry);
  });

  it("carries a choice only to a field that offers it", () => {
    const layout = (...values: string[]) =>
      fields.select({
        options: values.map((value) => ({ label: value, value })),
      });
    const col = only({
      a: { schema: { layout: layout("grid", "list") } },
      b: { schema: { layout: layout("wide", "list") } },
      c: {
        schema: { rows: fields.array(fields.object({ kind: layout("x") })) },
      },
      d: {
        schema: { rows: fields.array(fields.object({ kind: layout("y") })) },
      },
    });
    const grid = { data: { template: "a", layout: "grid" }, body: "" };
    const state = through(col, grid, "b");
    expect(state.data.layout).toBe("wide");
    expect(removed(col, grid, "b")).toEqual(["Layout"]);
    const list = { data: { template: "a", layout: "list" }, body: "" };
    expect(through(col, list, "b").data.layout).toBe("list");
    const rows = { data: { template: "c", rows: [{ kind: "x" }] }, body: "" };
    expect(through(col, rows, "d").data).not.toHaveProperty("rows");
  });

  it("carries a tree whose nodes fit, at every depth", () => {
    const tree = (kind: "text" | "number") =>
      fields.tree({ fields: { name: fields.text(), n: fields[kind]() } });
    const col = only({
      a: { schema: { nav: tree("number") } },
      b: { schema: { nav: tree("text") } },
    });
    const entry = (child: object) => ({
      data: { template: "a", nav: [{ name: "x", children: [child] }] },
      body: "",
    });
    expect(through(col, entry({ name: "y" }), "b").data).toHaveProperty("nav");
    expect(through(col, entry({ n: 1 }), "b").data).not.toHaveProperty("nav");
  });

  it("carries mixed blocks whose kinds fit", () => {
    const text = { fields: { text: fields.text() } };
    const list = (types: BlocksField["types"], typeKey?: string) => ({
      schema: { sections: fields.blocks({ types, typeKey }) },
    });
    const col = only({
      a: list({ quote: text, stat: { fields: { n: fields.number() } } }),
      b: list({ quote: text, stat: text }),
      c: list({ quote: text }, "kind"),
    });
    const entry = (...sections: object[]) => ({
      data: { template: "a", sections },
      body: "",
    });
    const quote = { type: "quote", text: "Hi" };
    const kept = (to: string, ...sections: object[]) =>
      through(col, entry(...sections), to).data.sections;
    expect(kept("b", quote)).toEqual([quote]);
    expect(kept("b", quote, { type: "stat", n: 1 })).toBeUndefined();
    expect(kept("c", quote)).toBeUndefined();
    const both = entry(quote, { type: "stat", n: 1 });
    expect(removed(col, both, "b")).toEqual(["Sections"]);
    expect(through(col, both, "b", "a")).toEqual(both);
  });

  it("can leave a template that no longer exists, for none", () => {
    const col = pages({ defaultTemplate: undefined });
    const gone = { data: { title: "A", template: "gone" }, body: "" };
    expect(templateOptions(col, gone.data).at(-1)).toEqual({
      value: "gone",
      label: "Unknown template “gone”",
    });
    expect(through(col, gone, undefined).data).toEqual({ title: "A" });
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
    [
      "a block with no fields",
      only({ schema: { parts: { type: "blocks", types: { quote: {} } } } }),
      /template "a": "parts" block type "quote" needs fields/,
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
