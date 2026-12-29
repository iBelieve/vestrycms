/**
 * The type of an entry's data in Astro, worked out from its Vestry fields.
 * `schema.ts` builds the Zod schemas that produce these values, so a change
 * here needs one there.
 */
import type { SchemaContext } from "astro/content/config";
import type { z } from "astro/zod";
import type {
  ArrayField,
  BlocksField,
  DateField,
  EntryTemplate,
  Field,
  FieldType,
  ImageField,
  MultiselectField,
  ObjectField,
  ReferenceField,
  Schema,
  SelectField,
  TreeField,
} from "../config/types.js";

export type Prettify<T> = { [K in keyof T]: T[K] } & {};

/** The types of field whose value is a list, which is empty if missing. */
export type ListType = "array" | "blocks" | "multiselect" | "tree";

/** The keys of the fields that are lists or given `required: true`. */
type PresentKeys<S> = {
  [K in keyof S]: S[K] extends { type: ListType }
    ? K
    : S[K] extends { required?: infer R }
      ? [Exclude<R, undefined>] extends [never]
        ? never
        : [Exclude<R, undefined>] extends [true]
          ? K
          : never
      : never;
}[keyof S];

/**
 * An entry's data: a value for each field, which only a list or a required
 * one always has. A schema whose keys TypeScript does not know gives unknown values.
 */
export type SchemaData<S extends Schema> = string extends keyof S
  ? Record<string, unknown>
  : Prettify<
      { [K in PresentKeys<S>]: FieldValue<S[K]> } & {
        [K in Exclude<keyof S, PresentKeys<S>>]?: FieldValue<S[K]> | undefined;
      }
    >;

/**
 * The data of a collection's entries: with `templates` (`T`, the fields each
 * adds), one of a union told apart by the template's name under `K`. Entries
 * can have none only without a default (`D`).
 */
export type EntryData<
  S extends Schema,
  T extends Record<string, EntryTemplate>,
  K extends string,
  D extends string,
> = [keyof T] extends [never]
  ? SchemaData<S>
  : string extends keyof T
    ? SchemaData<S>
    : | {
          [Name in keyof T]: Prettify<
            { [P in K]: Name } & SchemaData<S> & TemplateData<T[Name]>
          >;
        }[keyof T]
      | ([D] extends [never]
          ? Prettify<{ [P in K]?: undefined } & SchemaData<S>>
          : never);

/** The data of a template's own fields; it need not have any. */
type TemplateData<T extends EntryTemplate> = T extends { schema: infer S }
  ? S extends Schema
    ? SchemaData<S>
    : unknown
  : unknown;

/** The value of a field that has one; `unknown` for a plain `Field`. */
type FieldValue<F extends Field> = Field extends F
  ? unknown
  : FieldValues<F>[F["type"]];

/** The value of a field `F` of each type. */
interface FieldValues<F> extends Record<FieldType, unknown> {
  text: string;
  textarea: string;
  slug: string;
  number: number;
  boolean: boolean;
  // A date that may or may not have a time is only known to be one or other.
  date: DateField extends F ? Date | string : DateValue<Option<F, "time">>;
  datetime: DatetimeValue<Option<F, "storage">, Option<F, "autoUpdate">>;
  select: F extends SelectField<boolean, infer V> ? V : never;
  multiselect: F extends MultiselectField<boolean, infer V> ? V[] : never;
  color: string;
  image: F extends ImageField<boolean, infer D>
    ? ImageValue<D, Option<F, "storeAs">>
    : never;
  file: string;
  reference: F extends ReferenceField<boolean, infer C>
    ? { collection: C; id: string }
    : never;
  object: F extends ObjectField<boolean, infer S> ? SchemaData<S> : never;
  array: F extends ArrayField<boolean, infer Item> ? FieldValue<Item>[] : never;
  blocks: F extends BlocksField<boolean, infer B, infer K>
    ? Block<B, K>[]
    : never;
  markdown: string;
  code: string;
  json: unknown;
  crop: { x: number; y: number; width: number; height: number };
  focalPoint: { x: number; y: number };
  tree: F extends TreeField<boolean, infer S, infer K>
    ? TreeNode<S, K>[]
    : never;
}

/** The type of a field's option, or never if it is not set. */
type Option<F, Key extends string> = Key extends keyof F
  ? Exclude<F[Key], undefined>
  : never;

/** A date with an optional time is kept as text, since it has no time zone. */
type DateValue<T> = [T] extends [never] ? Date : string;

/** An instant is a `Date`; a wall-clock time, which has no time zone, is text. */
type DatetimeValue<St, A> = [St] extends [never]
  ? // `autoUpdate` makes it an instant; `boolean` may or may not.
    true extends A
    ? [A] extends [true]
      ? Date
      : Date | string
    : string
  : St extends "iso"
    ? Date
    : string;

/** An image as Astro's `image()` resolves it. */
type AstroImage = z.output<ReturnType<SchemaContext["image"]>>;

/**
 * An image stored relative to the entry is resolved by Astro; one stored in
 * another form is text. `storeAs` defaults by the directory, as in
 * `defaultStorage`.
 */
type ImageValue<D extends string, St> = [St] extends [never]
  ? D extends `${"" | "/" | "./"}public${"" | `/${string}`}`
    ? string
    : string extends D
      ? AstroImage | string
      : AstroImage
  : St extends "relative"
    ? AstroImage
    : string;

type TreeNode<S extends Schema, K extends string> = SchemaData<S> & {
  [P in K]: TreeNode<S, K>[];
};

/** One of the kinds of block, told apart by its type under `K`. */
type Block<B extends Record<string, Schema>, K extends string> = {
  [Name in keyof B]: Prettify<{ [P in K]: Name } & SchemaData<B[Name]>>;
}[keyof B];
