import type {
  ArrayField,
  AssetStorage,
  BlocksField,
  BooleanField,
  CodeField,
  ColorField,
  CropField,
  DateField,
  DatetimeField,
  Field,
  FileField,
  FocalPointField,
  ImageField,
  JsonField,
  MarkdownField,
  MultiselectField,
  NumberField,
  ObjectField,
  ReferenceField,
  Schema,
  SelectField,
  SlugField,
  TextField,
  TextareaField,
  TreeField,
} from "./types.js";

type Opts<T extends Field> = Omit<T, "type">;

/**
 * Field builders. Each returns a plain object; the `type` discriminant is all
 * the control panel and the server need. The type parameters remember the
 * options that decide the type of the field's value in Astro
 * (`vestrycms/astro`); an option left out counts as not set.
 */
export const fields = {
  text: <R extends boolean = false>(
    opts: Opts<TextField<R>> = {},
  ): NoInfer<TextField<R>> => ({ type: "text", ...opts }),
  textarea: <R extends boolean = false>(
    opts: Opts<TextareaField<R>> = {},
  ): NoInfer<TextareaField<R>> => ({ type: "textarea", ...opts }),
  slug: <R extends boolean = false>(
    opts: Opts<SlugField<R>> = {},
  ): NoInfer<SlugField<R>> => ({ type: "slug", ...opts }),
  number: <R extends boolean = false>(
    opts: Opts<NumberField<R>> = {},
  ): NoInfer<NumberField<R>> => ({ type: "number", ...opts }),
  boolean: <R extends boolean = false>(
    opts: Opts<BooleanField<R>> = {},
  ): NoInfer<BooleanField<R>> => ({ type: "boolean", ...opts }),
  date: <R extends boolean = false, T extends "optional" = never>(
    opts: Opts<DateField<R, T>> = {},
  ): NoInfer<DateField<R, T>> => ({ type: "date", ...opts }),
  datetime: <
    R extends boolean = false,
    St extends "local" | "iso" = never,
    A extends boolean = false,
  >(
    opts: Opts<DatetimeField<R, St, A>> = {},
  ): NoInfer<DatetimeField<R, St, A>> => ({ type: "datetime", ...opts }),
  select: <V extends string, R extends boolean = false>(
    opts: Opts<SelectField<R, V>>,
  ): NoInfer<SelectField<R, V>> => ({ type: "select", ...opts }),
  multiselect: <V extends string, R extends boolean = false>(
    opts: Opts<MultiselectField<R, V>>,
  ): NoInfer<MultiselectField<R, V>> => ({ type: "multiselect", ...opts }),
  color: <R extends boolean = false>(
    opts: Opts<ColorField<R>> = {},
  ): NoInfer<ColorField<R>> => ({ type: "color", ...opts }),
  image: <
    D extends string,
    R extends boolean = false,
    St extends AssetStorage = never,
  >(
    opts: Opts<ImageField<R, D, St>>,
  ): NoInfer<ImageField<R, D, St>> => ({ type: "image", ...opts }),
  file: <R extends boolean = false>(
    opts: Opts<FileField<R>>,
  ): NoInfer<FileField<R>> => ({ type: "file", ...opts }),
  reference: <C extends string, R extends boolean = false>(
    opts: Opts<ReferenceField<R, C>>,
  ): NoInfer<ReferenceField<R, C>> => ({ type: "reference", ...opts }),
  object: objectField,
  array: arrayField,
  /** A list of mixed blocks: `blocks({ types: { quote: { fields: {…} } } })`. */
  blocks: <
    B extends Record<string, Schema>,
    R extends boolean = false,
    K extends string = "type",
  >(
    opts: Opts<BlocksField<R, B, K>>,
  ): NoInfer<BlocksField<R, B, K>> => ({ type: "blocks", ...opts }),
  markdown: <R extends boolean = false>(
    opts: Opts<MarkdownField<R>> = {},
  ): NoInfer<MarkdownField<R>> => ({ type: "markdown", ...opts }),
  code: <R extends boolean = false>(
    opts: Opts<CodeField<R>> = {},
  ): NoInfer<CodeField<R>> => ({ type: "code", ...opts }),
  json: <R extends boolean = false>(
    opts: Opts<JsonField<R>> = {},
  ): NoInfer<JsonField<R>> => ({ type: "json", ...opts }),
  crop: <R extends boolean = false>(
    opts: Opts<CropField<R>>,
  ): NoInfer<CropField<R>> => ({ type: "crop", ...opts }),
  focalPoint: <R extends boolean = false>(
    opts: Opts<FocalPointField<R>>,
  ): NoInfer<FocalPointField<R>> => ({ type: "focalPoint", ...opts }),
  tree: <
    S extends Schema,
    R extends boolean = false,
    K extends string = "children",
  >(
    opts: Opts<TreeField<R, S, K>>,
  ): NoInfer<TreeField<R, S, K>> => ({ type: "tree", ...opts }),
};

/** `object(fields, opts)` or a single options object, `object({ fields, label })`. */
function objectField<S extends Schema, R extends boolean = false>(
  opts: Opts<ObjectField<R, S>>,
): NoInfer<ObjectField<R, S>>;
function objectField<S extends Schema, R extends boolean = false>(
  fields: S,
  extra?: Omit<Opts<ObjectField<R>>, "fields">,
): NoInfer<ObjectField<R, S>>;
function objectField(
  fieldsOrOpts: Schema | Opts<ObjectField>,
  extra: Omit<Opts<ObjectField>, "fields"> = {},
): ObjectField {
  if ("fields" in fieldsOrOpts && isSchema(fieldsOrOpts.fields)) {
    return { type: "object", ...(fieldsOrOpts as Opts<ObjectField>) };
  }
  return { type: "object", fields: fieldsOrOpts as Schema, ...extra };
}

/**
 * `array(of, opts)` or, like every other builder, a single options
 * object: `array({ of, addLabel })`.
 */
function arrayField<F extends Field, R extends boolean = false>(
  // A field with an `of` of its own, a nested list, is not options.
  opts: Opts<ArrayField<R, F>> & { type?: never },
): NoInfer<ArrayField<R, F>>;
function arrayField<F extends Field, R extends boolean = false>(
  of: F,
  extra?: Omit<Opts<ArrayField<R>>, "of">,
): NoInfer<ArrayField<R, F>>;
function arrayField(
  ofOrOpts: Field | Opts<ArrayField>,
  extra: Omit<Opts<ArrayField>, "of"> = {},
): ArrayField {
  if (!("type" in ofOrOpts)) return { type: "array", ...ofOrOpts };
  return { type: "array", of: ofOrOpts, ...extra };
}

function isSchema(value: unknown): value is Schema {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).every(
      (f) => typeof f === "object" && f !== null && "type" in f,
    )
  );
}
