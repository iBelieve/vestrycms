/** What the generated Zod schemas accept and return, by field type. */
import type { SchemaContext } from "astro/content/config";
import { z } from "astro/zod";
import { describe, expect, it } from "vitest";
import { fieldSchemas } from "../src/astro/schema.js";
import { withTemplate } from "../src/astro/template.js";
import { collection, fields } from "../src/config/index.js";
import type { Field, Schema } from "../src/config/types.js";
import { validate } from "../src/ui/lib/utils.js";

/** Stands in for Astro's `image()`, which resolves the path. */
const context = {
  image: () => z.string().transform((src) => ({ src })),
} as unknown as SchemaContext;

const parse = (schema: Schema, data: unknown) =>
  z.object(fieldSchemas(schema, context)).safeParse(data);

/** The value a field gives for what a file has. */
const read = (field: Field, value: unknown) => {
  const result = parse({ field }, { field: value });
  if (!result.success) throw result.error;
  return result.data.field;
};

const accepts = (field: Field, value: unknown) =>
  parse({ field }, { field: value }).success;

const options = [
  { label: "A", value: "a" },
  { label: "B", value: "b" },
];
const directory = "src/assets";

describe("generated schemas", () => {
  it.each<[string, Field, unknown, unknown]>([
    ["text", fields.text(), "Hi", "Hi"],
    ["number", fields.number(), 0, 0],
    ["boolean", fields.boolean(), false, false],
    ["date", fields.date(), "2026-06-14", new Date("2026-06-14")],
    [
      "date YAML has read",
      fields.date(),
      new Date("2026-06-14"),
      new Date("2026-06-14"),
    ],
    [
      "date with a time",
      fields.date({ time: "optional" }),
      "2026-06-14T09:00",
      "2026-06-14T09:00",
    ],
    [
      "date without its optional time, as YAML has read it",
      fields.date({ time: "optional" }),
      new Date("2026-06-14"),
      "2026-06-14",
    ],
    [
      "wall-clock time YAML has read",
      fields.datetime(),
      new Date("2026-06-14T09:00:00Z"),
      "2026-06-14T09:00",
    ],
    [
      "wall-clock midnight YAML has read",
      fields.datetime(),
      new Date("2026-06-14T00:00:00Z"),
      "2026-06-14T00:00",
    ],
    [
      "list of lists",
      fields.array(fields.array(fields.text())),
      [["a"], []],
      [["a"], []],
    ],
    [
      "instant",
      fields.datetime({ storage: "iso" }),
      "2026-06-14T09:00:00.000Z",
      new Date("2026-06-14T09:00:00Z"),
    ],
    [
      "automatic instant",
      fields.datetime({ autoUpdate: true }),
      "2026-06-14T09:00:00.000Z",
      new Date("2026-06-14T09:00:00Z"),
    ],
    ["select", fields.select({ options }), "a", "a"],
    ["multiselect", fields.multiselect({ options }), ["a", "b"], ["a", "b"]],
    [
      "image",
      fields.image({ directory }),
      "../assets/a.png",
      { src: "../assets/a.png" },
    ],
    [
      "public image",
      fields.image({ directory: "public/images" }),
      "/images/a.png",
      "/images/a.png",
    ],
    ["file", fields.file({ directory }), "../assets/a.pdf", "../assets/a.pdf"],
    [
      "reference",
      fields.reference({ collection: "people" }),
      7,
      { collection: "people", id: "7" },
    ],
    ["json", fields.json(), { a: [1] }, { a: [1] }],
    [
      "crop",
      fields.crop({ image: "cover" }),
      { x: 0, y: 1, width: 2, height: 3 },
      { x: 0, y: 1, width: 2, height: 3 },
    ],
    [
      "focal point",
      fields.focalPoint({ image: "cover" }),
      { x: 50, y: 25 },
      { x: 50, y: 25 },
    ],
    [
      "list with an item left blank",
      fields.array(fields.image({ directory })),
      ["a.png", ""],
      [{ src: "a.png" }],
    ],
    [
      "tree",
      fields.tree({
        fields: { icon: fields.image({ directory }) },
        childrenKey: "items",
      }),
      [{ icon: "a.png", items: [{ icon: "b.png", items: null }] }],
      [
        {
          icon: { src: "a.png" },
          items: [{ icon: { src: "b.png" }, items: [] }],
        },
      ],
    ],
    [
      "blocks",
      fields.blocks({
        typeKey: "kind",
        types: {
          photo: { fields: { image: fields.image({ directory }) } },
          rule: { fields: {} },
        },
      }),
      [{ kind: "photo", image: "a.png" }, { kind: "rule" }],
      [{ kind: "photo", image: { src: "a.png" } }, { kind: "rule" }],
    ],
  ])("reads a %s", (_, field, stored, value) => {
    expect(read(field, stored)).toEqual(value);
    // A field cleared in the control panel has no value; a list is empty.
    for (const blank of ["", null, undefined])
      expect(read(field, blank)).toEqual(Array.isArray(value) ? [] : undefined);
    expect(accepts({ ...field, required: true }, stored)).toBe(true);
    for (const blank of ["", null, undefined])
      expect(accepts({ ...field, required: true }, blank)).toBe(false);
  });

  it("leaves out optional fields an entry does not have", () => {
    expect(
      parse({ a: fields.text(), b: fields.image({ directory }) }, {}).data,
    ).toEqual({});
  });

  it("gives an empty list for one an entry does not have", () => {
    const list = fields.array(fields.text(), { min: 2 });
    const forSome = fields.array(fields.text(), {
      required: true,
      entries: ["index"],
    });
    const blocks = fields.blocks({ types: { list: { fields: { list } } } });
    expect(
      parse(
        {
          list,
          forSome,
          kinds: fields.multiselect({ options }),
          menu: fields.tree({ fields: { list } }),
          blocks,
          object: fields.object({ list }),
        },
        { menu: [{}], blocks: [{ type: "list" }], object: {} },
      ).data,
    ).toEqual({
      list: [],
      forSome: [],
      kinds: [],
      menu: [{ list: [], children: [] }],
      blocks: [{ type: "list", list: [] }],
      object: { list: [] },
    });
  });

  it.each<[Field, unknown]>([
    [fields.text(), 7],
    [fields.date(), "soon"],
    [fields.date({ time: "optional" }), "soon"],
    [fields.select({ options }), "c"],
    [fields.multiselect({ options }), ["c"]],
    [fields.blocks({ types: { rule: { fields: {} } } }), [{ type: "gone" }]],
  ])("refuses a value of the wrong kind (%#)", (field, value) => {
    expect(accepts(field, value)).toBe(false);
  });

  it("lets entries leave out lists in the JSON Schema editors use", () => {
    const schema = z.object(
      fieldSchemas(
        {
          title: fields.text({ required: true }),
          tags: fields.array(fields.text()),
          menu: fields.tree({ fields: {} }),
        },
        context,
      ),
    );
    // As Astro makes it from a collection's schema.
    const json = JSON.stringify(
      z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }),
    );
    expect(json.match(/"required":\[.*?\]/g)).toEqual(['"required":["title"]']);
  });

  it("does not require a field that is for some entries only", () => {
    expect(
      accepts(fields.text({ required: true, entries: ["index"] }), undefined),
    ).toBe(true);
  });

  const link = fields.object({ url: fields.text({ required: true }) });
  it.each<[Field, unknown]>([
    [fields.text({ required: true }), ""],
    [fields.text({ maxLength: 2 }), "ab"],
    [fields.text({ maxLength: 2 }), "abc"],
    [fields.text({ pattern: "^a" }), "b"],
    [fields.text({ pattern: "^a" }), ""],
    [fields.textarea({ maxLength: 2 }), "abc"],
    [fields.number({ min: 1 }), 0],
    [fields.number({ min: 1, max: 3 }), 2],
    [fields.number({ max: 3 }), 4],
    [fields.array(fields.text(), { required: true }), []],
    [fields.array(fields.text(), { min: 2 }), []],
    [fields.array(fields.text(), { min: 2 }), ["a"]],
    [fields.array(fields.text(), { min: 2 }), ["a", ""]],
    [fields.array(fields.text(), { required: true }), [""]],
    [fields.array(fields.text(), { max: 1 }), ["a", ""]],
    [fields.array(fields.text(), { max: 1 }), ["a", "b"]],
    [fields.multiselect({ options, required: true }), []],
    [link, {}],
    [link, undefined],
    [fields.array(link), [{ url: "/" }, {}]],
    [
      fields.tree({ fields: { title: fields.text({ required: true }) } }),
      [{ title: "A", children: [{}] }],
    ],
    [
      fields.blocks({ types: { link: { fields: link.fields } } }),
      [{ type: "link" }],
    ],
  ])("accepts just what the control panel saves (%#)", (field, value) => {
    const saves = validate({ field }, { field: value }).length === 0;
    expect(accepts(field, value)).toBe(saves);
  });
});

describe("an entry's template", () => {
  const pages = {
    label: "Pages",
    path: "src/content/pages/*.md",
    schema: {},
    templateField: "kind",
  };
  const templates = { home: { slugs: ["index"] }, plain: {}, wide: {} };
  const chosen = collection({ ...pages, templates });
  const defaulted = collection({
    ...pages,
    templates,
    defaultTemplate: "plain",
  });

  it("is named in the data, whether or not the file names it", () => {
    expect(withTemplate(chosen, "index", { kind: "wide", a: 1 })).toEqual({
      kind: "home",
      a: 1,
    });
    expect(withTemplate(chosen, "about", { kind: "wide" })).toEqual({
      kind: "wide",
    });
    expect(withTemplate(defaulted, "about", {})).toEqual({ kind: "plain" });
  });

  it("is left out when the entry has none", () => {
    for (const kind of [undefined, null, ""])
      expect(withTemplate(chosen, "about", { kind, a: 1 })).toEqual({ a: 1 });
    // Without templates the key is a field like any other.
    expect(withTemplate(collection(pages), "a", { kind: "x" })).toEqual({
      kind: "x",
    });
  });

  it("must be one the entry can use", () => {
    for (const kind of ["home", "gone"])
      expect(() => withTemplate(defaulted, "about", { kind })).toThrow(
        /"about" in src\/content\/pages\/\*\.md has kind/,
      );
  });
});
