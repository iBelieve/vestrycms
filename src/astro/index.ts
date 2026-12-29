/**
 * Astro content collections from a Vestry config, so that a site declares its
 * fields once. For `src/content.config.ts`; `vestry.config.ts` is bundled for
 * the control panel, so nothing it imports may import Astro.
 */
import { createRequire } from "node:module";
import type { SchemaContext } from "astro/content/config";
import { file, glob, type Loader } from "astro/loaders";
import { z } from "astro/zod";
import { templateKey } from "../config/templates.js";
import type {
  CollectionConfig,
  EntryTemplate,
  Schema,
  SingletonConfig,
} from "../config/types.js";
import { parseEntryList } from "../core/entries.js";
import {
  basename,
  collectionFormat,
  dirname,
  joinPath,
  type PathPattern,
  parsePathPattern,
  slugFromPath,
} from "../core/paths.js";
import { withFilenameDate } from "../core/values.js";
import { type FieldSchemas, fieldSchemas } from "./schema.js";
import { withTemplate } from "./template.js";
import type { EntryData, Prettify, SchemaData } from "./types.js";

/** Fields a site adds to the generated ones, or puts in their place. */
type Extension = Record<string, z.ZodType>;

export interface ContentOptions<S extends Schema, E extends Extension> {
  /**
   * Fields to add to the schema, or to use instead of the generated ones.
   * `fields` has the generated schema of each field, to build on:
   *
   * ```ts
   * extend: ({ fields }) => ({
   *   tags: fields.tags.transform((tags) => tags.toSorted()),
   * })
   * ```
   */
  extend?: (context: SchemaContext & { fields: FieldSchemas<S> }) => E;
}

/** Entry data (each kind, if a union) with the fields of an extension. */
type Extended<Data, E extends Extension> = Data extends unknown
  ? Prettify<Omit<Data, keyof E> & { [K in keyof E]: z.output<E[K]> }>
  : never;

/** What Astro's `defineCollection` takes. */
export interface ContentCollection<Data> {
  loader: Loader;
  schema: (context: SchemaContext) => z.ZodType<Data>;
}

/**
 * The loader and schema of a Vestry collection, for Astro's
 * `defineCollection`. An entry's id is its slug in Vestry.
 */
export function contentCollection<
  S extends Schema,
  T extends Record<string, EntryTemplate>,
  K extends string,
  D extends string,
  E extends Extension = Record<never, never>,
>(
  config: CollectionConfig<S, T, K, D>,
  options: ContentOptions<S, E> = {},
): ContentCollection<Extended<EntryData<S, T, K, D>, E>> {
  const pattern = parsePathPattern(config.path);
  return {
    loader: vestryLoader(
      config,
      pattern.single ? listLoader(config) : filesLoader(pattern),
      (slug, loaded) => {
        const data = pattern.single
          ? (loaded.item as Record<string, unknown>)
          : withFilenameDate(config.schema, loaded, slug);
        return withTemplate(config, slug, data);
      },
    ),
    schema: contentSchema(config.schema, options, (shared, context) =>
      config.templates ? templatesSchema(config, shared, context) : shared,
    ),
  };
}

/**
 * The loader and schema of a Vestry singleton, for Astro's
 * `defineCollection`: a collection of one entry, whose id is its file's name
 * without the extension.
 */
export function contentSingleton<
  S extends Schema,
  E extends Extension = Record<never, never>,
>(
  config: SingletonConfig<S>,
  options: ContentOptions<S, E> = {},
): ContentCollection<Extended<SchemaData<S>, E>> {
  const { prefix, directory } = parsePathPattern(config.path);
  const name = basename(prefix);
  return {
    loader: vestryLoader(
      config,
      glob({
        base: directory || ".",
        pattern: name,
        generateId: () => name.replace(/\.[^.]+$/, ""),
      }),
    ),
    schema: contentSchema(config.schema, options),
  };
}

/** The schema of `fields` and the site's own, which `build` can add to. */
function contentSchema<S extends Schema, E extends Extension, Data>(
  schema: S,
  { extend }: ContentOptions<S, E>,
  build = (shared: z.ZodObject, _context: SchemaContext): z.ZodType => shared,
) {
  return (context: SchemaContext) => {
    const fields = fieldSchemas(schema, context);
    const extension = extend?.({ ...context, fields });
    return build(
      z.object({ ...fields, ...extension }),
      context,
    ) as z.ZodType<Data>;
  };
}

/**
 * The schema of a collection with templates: a union told apart by the
 * template's name, which `withTemplate` has put in the data.
 */
function templatesSchema(
  config: CollectionConfig,
  shared: z.ZodObject,
  context: SchemaContext,
): z.ZodType {
  const key = templateKey(config);
  const kinds = Object.entries(config.templates ?? {}).map(([name, template]) =>
    // The shared schema goes last: the site's own fields win.
    z.object({
      ...fieldSchemas(template.schema ?? {}, context),
      ...shared.shape,
      [key]: z.literal(name),
    }),
  );
  if (config.defaultTemplate === undefined)
    kinds.push(shared.extend({ [key]: z.undefined().optional() }));
  return z.discriminatedUnion(key, kinds as [z.ZodObject]);
}

/**
 * Loads a collection of a file per entry: the files Vestry lists, which
 * leaves out names that start with `_`.
 */
function filesLoader(pattern: PathPattern): Loader {
  const base = dirname(pattern.prefix);
  const start = `${basename(pattern.prefix)}[^_]*`;
  return glob({
    base: base || ".",
    pattern: pattern.deep
      ? deepGlob(start, pattern.suffix)
      : start + pattern.suffix,
    generateId: ({ entry }) =>
      slugFromPath(pattern, joinPath(base, entry)) ?? entry,
  });
}

/**
 * The glob of a path with folders (`posts/**.mdx`, `posts/**` +
 * `/index.md`). An entry's first folder or name begins with `start`, and `**`
 * spans folders only as a whole segment, which Vestry's need not be. Until
 * Astro 7, dev also reads a changed file that only the `!` pattern matches,
 * so paths without folders do without one.
 */
const deepGlob = (start: string, suffix: string): string[] => [
  ...(suffix.startsWith("/")
    ? [`${start}/**${suffix}`]
    : [start + suffix, `${start}/**/[^_]*${suffix}`]),
  "!**/_*/**",
];

/**
 * Loads a collection kept in one file, by its `idField`. Each entry's data is
 * under `item`, since Astro takes the id from the data's own `id`.
 */
function listLoader(config: CollectionConfig): Loader {
  const idField = config.idField ?? "id";
  return file(parsePathPattern(config.path).prefix, {
    parser: (text) => {
      const entries = parseEntryList(collectionFormat(config), text).map(
        (item) => ({ id: String(item[idField] ?? ""), item }),
      );
      const ids = new Set(entries.map((entry) => entry.id));
      if (ids.size < entries.length || ids.has(""))
        throw new Error(
          `[vestry] every entry in ${config.path} needs its own "${idField}"`,
        );
      return entries;
    },
  });
}

const { version } = createRequire(import.meta.url)("../../package.json") as {
  version: string;
};

/**
 * Adds to Astro's loader what it cannot know: that entries it has cached are
 * out of date when their Vestry config, or Vestry itself, changes (Astro
 * only watches its own), and, with `complete`, the data an entry has by its
 * slug.
 */
function vestryLoader(
  config: CollectionConfig | SingletonConfig,
  loader: Loader,
  complete = (_slug: string, data: Record<string, unknown>) => data,
): Loader {
  return {
    name: "vestry",
    load: (context) => {
      const digest = context.generateDigest(JSON.stringify([version, config]));
      if (context.meta.get("vestry-config") !== digest) context.store.clear();
      context.meta.set("vestry-config", digest);
      return loader.load({
        ...context,
        parseData: (entry) =>
          context.parseData({
            ...entry,
            data: complete(entry.id, entry.data) as typeof entry.data,
          }),
      });
    },
  };
}
