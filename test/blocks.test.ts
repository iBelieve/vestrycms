import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { collection, defineConfig, fields } from "../src/config/index.js";
import type { BlocksField } from "../src/config/types.js";
import { ContentService } from "../src/core/service.js";
import { LocalSource } from "../src/core/sources/local.js";
import {
  summaryData,
  toEditorValues,
  toStoredValues,
} from "../src/core/values.js";
import { newBlock, summarizeBlock, validate } from "../src/ui/lib/utils.js";
import { readOnlySchema } from "../src/ui/pages/entry-editing.js";

const modules = fields.blocks({
  typeKey: "_type",
  min: 1,
  max: 4,
  types: {
    photo: {
      fields: {
        image: fields.image({ directory: "src/assets/photos" }),
        alt: fields.text({ required: true }),
        wide: fields.boolean({ default: true }),
      },
    },
    related: {
      itemLabel: "heading",
      fields: {
        heading: fields.text(),
        person: fields.reference({ collection: "people" }),
      },
    },
  },
});
const schema = { title: fields.text(), modules };

const roots: string[] = [];
afterAll(() =>
  Promise.all(roots.map((r) => rm(r, { recursive: true, force: true }))),
);

describe("a blocks field", () => {
  it("converts image paths by each block's type, and leaves unknown types alone", () => {
    const stored = {
      modules: [
        { _type: "photo", image: "../../assets/photos/a.jpg" },
        // Only a photo's `image` is an image.
        { _type: "related", image: "../../assets/photos/a.jpg" },
        { _type: "toString", image: "x" },
        { image: "x" },
        "text",
        null,
      ],
    };
    const file = "src/content/pages/a.md";
    const edited = toEditorValues(schema, stored, file);
    expect((edited.modules as unknown[])[0]).toEqual({
      _type: "photo",
      image: "src/assets/photos/a.jpg",
    });
    expect((edited.modules as unknown[]).slice(1)).toEqual(
      stored.modules.slice(1),
    );
    expect(toStoredValues(schema, edited, file)).toEqual(stored);
  });

  it("checks each block against its type's fields", () => {
    const errors = (value: unknown[]) =>
      validate(schema, { modules: value }).map(
        (e) => `${e.path}: ${e.message}`,
      );
    expect(
      errors([
        { _type: "related" },
        { _type: "photo" },
        { _type: "old" },
        null,
      ]),
    ).toEqual(["modules.1.alt: Alt is required"]);
    expect(errors(Array(5).fill({ _type: "related" }))).toEqual([
      "modules: Modules allows at most 4 items",
    ]);
  });

  it("starts a block with its type and defaults, and titles it without the type", () => {
    expect(newBlock(modules, "photo")).toEqual({ _type: "photo", wide: true });
    expect(summarizeBlock(modules, { _type: "photo" })).toBe("");
    expect(
      summarizeBlock(modules, {
        _type: "related",
        person: "ann",
        heading: "Us",
      }),
    ).toBe("Us");
    expect(summarizeBlock(modules, { _type: "old", title: "x" })).toBe("");
  });

  it("makes the fields of every type read-only", () => {
    const readOnly = readOnlySchema(schema).modules;
    expect(
      readOnly.type === "blocks" && readOnly.types.photo.fields.alt.readOnly,
    ).toBe(true);
  });

  it("stays out of listings unless it holds references", () => {
    const col = (field: BlocksField) =>
      collection({ label: "P", path: "p/*.md", schema: { modules: field } });
    const data = { modules: [] };
    expect(summaryData(col(modules), data)).toEqual(data);
    const { photo } = modules.types;
    expect(summaryData(col({ ...modules, types: { photo } }), data)).toEqual(
      {},
    );
  });

  it("follows a renamed entry, and lets its images be read", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "vestry-blocks-"));
    roots.push(root);
    await mkdir(path.join(root, "src/content/people"), { recursive: true });
    await writeFile(
      path.join(root, "src/content/people/ann.md"),
      "---\ntitle: Ann\n---\n",
    );
    const service = new ContentService(
      defineConfig({
        repo: { owner: "o", name: "r" },
        collections: {
          people: collection({
            label: "People",
            path: "src/content/people/*.md",
            schema: { title: fields.text() },
          }),
          pages: collection({
            label: "Pages",
            path: "src/data/pages.json",
            schema: { id: fields.text(), modules },
          }),
        },
      }),
      new LocalSource(root),
      { builtAt: "", files: {} },
    );
    expect(service.allowedDirectories()).toContain("src/assets/photos");
    await service.saveEntry("pages", null, {
      data: {
        id: "home",
        modules: [{ _type: "related", heading: "Us", person: "ann" }],
      },
    });
    const refs = await service.referencesTo("people", "ann");
    expect(refs.map((r) => r.slug)).toEqual(["home"]);
    const { sha } = (await service.getEntry("people", "ann"))!;
    await service.saveEntry("people", "ann", {
      data: { title: "Ann" },
      slug: "anna",
      sha,
    });
    expect(
      JSON.parse(
        await readFile(path.join(root, "src/data/pages.json"), "utf8"),
      ),
    ).toEqual([
      {
        id: "home",
        modules: [{ _type: "related", heading: "Us", person: "anna" }],
      },
    ]);
  });
});
