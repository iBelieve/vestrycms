/**
 * Zod schemas for Astro from Vestry fields. A schema accepts what the control
 * panel lets an editor save, and `types.ts` gives the type of what it returns.
 */
import type { SchemaContext } from "astro/content/config";
import { z } from "astro/zod";
import type { BlocksField, Field, Schema } from "../config/types.js";
import {
  blockTypeKey,
  datetimeStorage,
  defaultStorage,
} from "../core/values.js";
import type { ListType, SchemaData } from "./types.js";

/** The Zod schema of each field, by its key. */
export type FieldSchemas<S extends Schema> = {
  [K in keyof S]: z.ZodType<
    K extends keyof SchemaData<S> ? SchemaData<S>[K] : never
  >;
};

/** The Zod schema of each of `schema`'s fields. */
export function fieldSchemas<S extends Schema>(
  schema: S,
  context: SchemaContext,
): FieldSchemas<S> {
  return Object.fromEntries(
    Object.entries(schema).map(([key, field]) => [
      key,
      fieldSchema(field, context),
    ]),
  ) as FieldSchemas<S>;
}

/** The control panel clears a field by saving "", or null for a number. */
export const isBlank = (value: unknown) => value === null || value === "";

const blankAsMissing = (value: unknown) => (isBlank(value) ? undefined : value);

const LIST_TYPES: ReadonlySet<Field["type"]> = new Set<ListType>([
  "array",
  "blocks",
  "multiselect",
  "tree",
]);

/** A list that is empty when the file has none, so pages need not check. */
const orEmpty = (list: z.ZodType) =>
  z.preprocess((value) => blankAsMissing(value) ?? [], list);

function fieldSchema(field: Field, context: SchemaContext): z.ZodType {
  const value = valueSchema(field, context);
  // A field for some entries (`entries`) is only required in those.
  if (!field.required || field.entries)
    return LIST_TYPES.has(field.type)
      ? orEmpty(value)
      : z.preprocess(blankAsMissing, value.optional());
  // As in the control panel, an empty list does not fill a required field.
  return z.preprocess(
    (given) =>
      Array.isArray(given) && !given.length ? undefined : blankAsMissing(given),
    value.refine((result) => result !== undefined, "Required"),
  );
}

type ValueSchemas = {
  [Type in Field["type"]]: (
    field: Extract<Field, { type: Type }>,
    context: SchemaContext,
  ) => z.ZodType;
};

/** The schema of a field that has a value. */
function valueSchema(field: Field, context: SchemaContext): z.ZodType {
  const build = VALUES[field.type] as (
    field: Field,
    context: SchemaContext,
  ) => z.ZodType;
  return build(field, context);
}

const text = () => z.string();

const VALUES: ValueSchemas = {
  text: (field) => {
    const schema = limitLength(field);
    return field.pattern ? schema.regex(new RegExp(field.pattern)) : schema;
  },
  textarea: (field) => limitLength(field),
  slug: text,
  number: (field) => {
    let schema = z.number();
    if (field.min !== undefined) schema = schema.min(field.min);
    if (field.max !== undefined) schema = schema.max(field.max);
    return schema;
  },
  boolean: () => z.boolean(),
  date: (field) => (field.time ? dateOrTime : instant),
  datetime: (field) =>
    datetimeStorage(field) === "local" ? wallClock : instant,
  select: (field) => z.enum(field.options.map((option) => option.value)),
  multiselect: (field) =>
    z.array(z.enum(field.options.map((option) => option.value))),
  color: text,
  image: (field, context) =>
    defaultStorage(field) === "relative" ? context.image() : z.string(),
  file: text,
  reference: (field) =>
    z
      .union([z.string(), z.number()])
      .transform((id) => ({ collection: field.collection, id: String(id) })),
  object: (field, context) => z.object(fieldSchemas(field.fields, context)),
  array: (field, context) => listOf(valueSchema(field.of, context), field),
  blocks: (field, context) => listOf(blockSchema(field, context), field),
  markdown: text,
  code: text,
  json: () => z.unknown(),
  crop: () =>
    z.object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    }),
  focalPoint: () => z.object({ x: z.number(), y: z.number() }),
  tree: (field, context) => {
    const node: z.ZodType = z.object({
      ...fieldSchemas(field.fields, context),
      [field.childrenKey ?? "children"]: orEmpty(z.array(z.lazy(() => node))),
    });
    return z.array(node);
  },
};

function limitLength(field: { maxLength?: number }): z.ZodString {
  return field.maxLength ? z.string().max(field.maxLength) : z.string();
}

/**
 * A list, without the blank items an editor added and never filled in. As in
 * the control panel, `min` and `max` count those, and `min` is for a list
 * with something in it: whether it can be empty is up to `required`.
 */
const listOf = (
  item: z.ZodType,
  { min = 0, max = Infinity }: { min?: number; max?: number },
) =>
  z
    .array(z.unknown())
    .refine(
      (items) => !items.length || items.length >= min,
      `Needs at least ${min} items`,
    )
    .refine((items) => items.length <= max, `Allows at most ${max} items`)
    .transform((items) => items.filter((one) => !isBlank(one)))
    .pipe(z.array(item));

/** A block of any of the field's kinds. */
function blockSchema(field: BlocksField, context: SchemaContext): z.ZodType {
  const typeKey = blockTypeKey(field);
  const kinds = Object.entries(field.types).map(([name, type]) =>
    z.object({
      [typeKey]: z.literal(name),
      ...fieldSchemas(type.fields, context),
    }),
  );
  return z.discriminatedUnion(typeKey, kinds as [z.ZodObject]);
}

/** A date or an instant, as text or as the `Date` YAML may have read it as. */
const instant = z.union([z.date(), z.string()]).pipe(z.coerce.date());

/**
 * A time without a time zone, as text, `2026-06-14T09:00`. YAML reads an
 * unquoted one as a `Date` in UTC, which `toText` writes back.
 */
const zoneless = (toText: (date: Date) => string) =>
  z
    .union([z.date(), z.string()])
    .transform((value) => (typeof value === "string" ? value : toText(value)))
    .refine((value) => !Number.isNaN(Date.parse(value)), "Invalid date");

const wallClock = zoneless((date) => date.toISOString().slice(0, 16));

/** The same for a date whose time is optional: at midnight, it has none. */
const dateOrTime = zoneless((date) =>
  date
    .toISOString()
    .slice(0, 16)
    .replace(/T00:00$/, ""),
);
