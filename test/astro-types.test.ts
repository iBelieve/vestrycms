/** The types `vestrycms/astro` gives an entry's data. Checked by `pnpm typecheck`. */
import type { ImageMetadata } from "astro";
import { z } from "astro/zod";
import { describe, expectTypeOf, it } from "vitest";
import {
  contentCollection,
  type ContentCollection,
  contentSingleton,
} from "../src/astro/index.js";
import {
  collection,
  type CollectionConfig,
  defineConfig,
  type DateField,
  type Field,
  fields,
  type Schema,
  singleton,
  type TextField,
} from "../src/config/index.js";

type Data<C> = C extends { schema: (context: never) => infer T }
  ? z.output<T>
  : never;

const dataOf = <S extends Schema>(schema: S) => {
  const content = contentCollection(
    collection({ label: "Test", path: "src/content/test/*.mdx", schema }),
  );
  return null as unknown as Data<typeof content>;
};

describe("entry data types", () => {
  it("makes only required fields always present", () => {
    const data = dataOf({
      title: fields.text({ required: true }),
      subtitle: fields.text(),
      notes: fields.textarea({ required: false }),
    });
    expectTypeOf(data).toEqualTypeOf<{
      title: string;
      subtitle?: string | undefined;
      notes?: string | undefined;
    }>();
  });

  it("always has a list", () => {
    const data = dataOf({
      list: fields.array(fields.text()),
      optional: fields.array(fields.text(), { required: false }),
      kinds: fields.multiselect({ options: [{ label: "A", value: "a" }] }),
      copied: { ...fields.array(fields.text()), label: "Copied" },
    });
    expectTypeOf(data).toEqualTypeOf<{
      list: string[];
      optional: string[];
      kinds: "a"[];
      copied: string[];
    }>();
  });

  it("does not trust a required it cannot read", () => {
    const text = (options: { required?: boolean } = {}) => fields.text(options);
    expectTypeOf(dataOf({ a: text({ required: true }) })).toEqualTypeOf<{
      a?: string | undefined;
    }>();
    expectTypeOf(dataOf({ a: fields.text() as TextField })).toEqualTypeOf<{
      a?: string | undefined;
    }>();
    expectTypeOf(
      dataOf({ a: { ...fields.text(), required: true as const } }),
    ).toEqualTypeOf<{ a: string }>();
  });

  it("types each kind of value", () => {
    const required = true;
    const data = dataOf({
      number: fields.number({ required }),
      boolean: fields.boolean({ required }),
      date: fields.date({ required }),
      time: fields.date({ required, time: "optional" }),
      local: fields.datetime({ required }),
      iso: fields.datetime({ required, storage: "iso" }),
      updated: fields.datetime({ required, autoUpdate: true }),
      updatedLocal: fields.datetime({
        required,
        autoUpdate: true,
        storage: "local",
      }),
      select: fields.select({
        required,
        options: [
          { label: "A", value: "a" },
          { label: "B", value: "b" },
        ],
      }),
      multiselect: fields.multiselect({
        required,
        options: [
          { label: "A", value: "a" },
          { label: "B", value: "b" },
        ],
      }),
      author: fields.reference({ required, collection: "authors" }),
      list: fields.array(fields.text(), { required }),
      json: fields.json({ required }),
    });
    expectTypeOf(data).toEqualTypeOf<{
      number: number;
      boolean: boolean;
      date: Date;
      time: string;
      local: string;
      iso: Date;
      updated: Date;
      updatedLocal: string;
      select: "a" | "b";
      multiselect: ("a" | "b")[];
      author: { collection: "authors"; id: string };
      list: string[];
      json: unknown;
    }>();
  });

  it("resolves only the images Astro resolves", () => {
    const required = true;
    const folder = "covers" as string;
    const data = dataOf({
      src: fields.image({ required, directory: "src/assets" }),
      built: fields.image({
        required,
        directory: `src/${folder}`,
        storeAs: "relative",
      }),
      public: fields.image({ required, directory: "public/images" }),
      dotted: fields.image({ required, directory: "./public/images" }),
      name: fields.image({
        required,
        directory: "src/assets",
        storeAs: "filename",
      }),
      file: fields.file({ required, directory: "src/assets" }),
    });
    expectTypeOf<typeof data.src>().toExtend<ImageMetadata>();
    expectTypeOf<typeof data.built>().toExtend<ImageMetadata>();
    expectTypeOf<typeof data.public>().toEqualTypeOf<string>();
    expectTypeOf<typeof data.dotted>().toEqualTypeOf<string>();
    expectTypeOf<typeof data.name>().toEqualTypeOf<string>();
    expectTypeOf<typeof data.file>().toEqualTypeOf<string>();
  });

  it("reads options off copied, plain and literal fields", () => {
    const required = true as const;
    const data = dataOf({
      copied: { ...fields.date({ required }), label: "Published" },
      copiedTime: { ...fields.date({ required, time: "optional" }), label: "" },
      plain: fields.array(fields.date() as DateField, { required }),
      literal: { type: "date", required },
      literalTime: { type: "datetime", required },
      copiedIso: {
        ...fields.datetime({ required, storage: "iso" }),
        label: "",
      },
    });
    expectTypeOf<typeof data.copied>().toEqualTypeOf<Date>();
    expectTypeOf<typeof data.copiedTime>().toEqualTypeOf<string>();
    expectTypeOf<typeof data.plain>().toEqualTypeOf<(Date | string)[]>();
    expectTypeOf<typeof data.literal>().toEqualTypeOf<Date>();
    expectTypeOf<typeof data.literalTime>().toEqualTypeOf<string>();
    expectTypeOf<typeof data.copiedIso>().toEqualTypeOf<Date>();
  });

  it("types nested fields", () => {
    const link = fields.object({
      text: fields.text({ required: true }),
      url: fields.text(),
    });
    const data = dataOf({
      link,
      options: fields.object({
        label: "Options",
        required: true,
        fields: { a: fields.number() },
      }),
      table: fields.array(fields.array(fields.text(), { required: true })),
      links: fields.array({ of: link, required: true, itemLabel: "text" }),
      menu: fields.tree({
        required: true,
        fields: { title: fields.text({ required: true }) },
        childrenKey: "items",
      }),
    });
    type Link = { text: string; url?: string | undefined };
    expectTypeOf<typeof data.link>().toEqualTypeOf<Link | undefined>();
    expectTypeOf<typeof data.options>().toEqualTypeOf<{
      a?: number | undefined;
    }>();
    expectTypeOf<typeof data.table>().toEqualTypeOf<string[][]>();
    expectTypeOf<typeof data.links>().toEqualTypeOf<Link[]>();
    type Node = (typeof data.menu)[number];
    expectTypeOf<Node["title"]>().toEqualTypeOf<string>();
    expectTypeOf<Node["items"]>().toEqualTypeOf<Node[]>();
  });

  it("tells mixed blocks apart by their type", () => {
    const data = dataOf({
      modules: fields.blocks({
        required: true,
        types: {
          heading: { fields: { text: fields.text({ required: true }) } },
          count: { fields: { text: fields.number() } },
        },
      }),
      keyed: fields.blocks({
        typeKey: "_type",
        types: { spacer: { fields: {} } },
      }),
    });
    expectTypeOf(data).toEqualTypeOf<{
      modules: (
        | { type: "heading"; text: string }
        | { type: "count"; text?: number | undefined }
      )[];
      keyed: { _type: "spacer" }[];
    }>();
    fields.blocks({
      types: {
        // @ts-expect-error -- not an option
        heading: { fields: {}, itemLable: "text" },
      },
    });
  });

  it("keeps each collection's type through defineConfig", () => {
    const config = defineConfig({
      repo: { owner: "o", name: "r" },
      collections: {
        posts: collection({
          label: "Posts",
          path: "src/content/posts/*.mdx",
          schema: { title: fields.text({ required: true }) },
        }),
        plain: {
          label: "Plain",
          path: "src/content/plain/*.mdx",
          schema: { title: fields.text({ required: true }) },
        },
      },
      singletons: {
        home: singleton({
          label: "Home",
          path: "src/content/home.mdx",
          schema: { tagline: fields.text() },
        }),
      },
    });
    const posts = contentCollection(config.collections.posts);
    const plain = contentCollection(config.collections.plain);
    const home = contentSingleton(config.singletons.home);
    expectTypeOf<Data<typeof posts>>().toEqualTypeOf<{ title: string }>();
    expectTypeOf<Data<typeof plain>>().toEqualTypeOf<{ title: string }>();
    expectTypeOf<Data<typeof home>>().toEqualTypeOf<{
      tagline?: string | undefined;
    }>();
  });

  it("tells templates apart by their name", () => {
    const base = {
      label: "Pages",
      path: "src/content/pages/*.mdx",
      schema: { title: fields.text({ required: true }) },
    };
    const templates = {
      home: { slugs: ["index"], schema: { hero: fields.text() } },
      plain: { label: "Plain" },
    };
    const extend = () => ({ order: z.number() });
    const chosen = contentCollection(collection({ ...base, templates }));
    expectTypeOf<Data<typeof chosen>>().toEqualTypeOf<
      | { template: "home"; title: string; hero?: string | undefined }
      | { template: "plain"; title: string }
      | { template?: undefined; title: string }
    >();
    const defaulted = contentCollection(
      collection({
        ...base,
        templateField: "kind",
        defaultTemplate: "plain",
        templates: {
          home: { slugs: ["index"], schema: { hero: fields.text() } },
          plain: { label: "Plain" },
        },
      }),
      { extend },
    );
    expectTypeOf<Data<typeof defaulted>>().toEqualTypeOf<
      | {
          kind: "home";
          title: string;
          hero?: string | undefined;
          order: number;
        }
      | { kind: "plain"; title: string; order: number }
    >();
    collection({
      ...base,
      // @ts-expect-error -- not an option
      templates: { home: { slug: ["index"] } },
    });
  });

  it("adds and replaces fields", () => {
    const content = contentCollection(
      collection({
        label: "Posts",
        path: "src/content/posts/*.mdx",
        schema: {
          title: fields.text({ required: true }),
          tags: fields.array(fields.text()),
        },
      }),
      {
        extend: ({ fields }) => ({
          tags: fields.tags.transform((tags) => tags.join(", ")),
          count: fields.title.transform((title) => title.length),
        }),
      },
    );
    expectTypeOf<Data<typeof content>>().toEqualTypeOf<{
      title: string;
      tags: string;
      count: number;
    }>();
  });

  it("still takes the plain types, and refuses unknown options", () => {
    const plain: CollectionConfig = collection({
      label: "Posts",
      path: "src/content/posts/*.mdx",
      schema: { title: fields.text({ required: true }) },
    });
    expectTypeOf(contentCollection(plain)).toExtend<
      ContentCollection<Record<string, unknown>>
    >();
    expectTypeOf(fields.select({ options: [] })).toExtend<Field>();
    // @ts-expect-error -- not an option
    fields.text({ requird: true });
    collection({
      label: "Posts",
      path: "src/content/posts/*.mdx",
      schema: {},
      // @ts-expect-error -- not an option
      titelField: "title",
    });
    defineConfig({
      repo: { owner: "o", name: "r" },
      collections: {
        posts: {
          label: "Posts",
          path: "src/content/posts/*.mdx",
          schema: {},
          // @ts-expect-error -- not an option
          titelField: "title",
        },
      },
    });
  });
});
