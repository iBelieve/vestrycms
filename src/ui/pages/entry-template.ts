/**
 * An entry's template in the editor, apart from React: a new entry's
 * starting values, what switching templates does to the values already
 * there, and what saving would then remove from the file.
 */
import {
  applyTemplate,
  entryCollection,
  entryTemplate,
  offeredTemplates,
  templateKey,
} from "../../config/templates.js";
import type {
  BlocksField,
  CollectionConfig,
  Field,
  Schema,
  SelectOption,
  TreeField,
} from "../../config/types.js";
import {
  blockTypeKey,
  blockTypeOf,
  datetimeStorage,
  toEditorValues,
} from "../../core/values.js";
import {
  deepEqual,
  defaultValues,
  fieldLabel,
  titleCase,
} from "../lib/utils.js";

type Data = Record<string, unknown>;

interface EntryState {
  data: Data;
  body: string;
}

/** An entry as it stood under a template ("" for none). */
interface Held {
  name: string;
  state: EntryState;
  /**
   * The values the switch gave it there, defaults or what the file holds,
   * which don't count until changed.
   */
  filled: Data;
}

/** What an entry's switches since its last save have to remember. */
export interface Shelf {
  /** The entry as it left each template, latest first, the saved one included. */
  left: Held[];
  /** The values the last switch gave it. */
  filled: Data;
}

/** The shelf of a new entry, all of whose values are defaults. */
export const newEntryShelf = (col: CollectionConfig): Shelf => ({
  left: [],
  filled: allDefaults(entryCollection(col, null, {}).schema),
});

/** The shelf of an entry just opened or saved, which holds it as saved. */
export const savedEntryShelf = (
  col: CollectionConfig,
  saved: EntryState,
): Shelf => ({
  left: [
    {
      name: entryTemplate(col, null, saved.data) ?? "",
      state: saved,
      filled: {},
    },
  ],
  filled: {},
});

/** Every field's default, undefined where it has none. */
const allDefaults = (schema: Schema): Data => {
  const defaults = defaultValues(schema);
  return Object.fromEntries(
    Object.keys(schema).map((key) => [key, defaults[key]]),
  );
};

/** A new entry's values: its template, if it starts with one, and the defaults. */
export function newEntryData(col: CollectionConfig): Data {
  const name = entryTemplate(col, null, {});
  return {
    ...(name !== undefined && { [templateKey(col)]: name }),
    ...defaultValues(applyTemplate(col, name).schema),
  };
}

export const templateLabel = (col: CollectionConfig, name: string): string =>
  col.templates?.[name]?.label ?? titleCase(name);

/**
 * Whether `value`, of field `a`, can be a value of field `b`: they are the
 * same type of field, `b` offers what was chosen, and the values nested in
 * it fit too.
 */
function fits(a: Field, b: Field, value: unknown): boolean {
  if (isBlank(value)) return true;
  if (a.type !== b.type) return false;
  // `b` is the same type of field as `a`, which TypeScript can't tell.
  switch (a.type) {
    case "select":
    case "multiselect":
      return [value].flat().every((v) => isOption(b as typeof a, v));
    case "array":
      return all(value, (item) => fits(a.of, (b as typeof a).of, item));
    case "object":
      return fieldsFit(a.fields, (b as typeof a).fields, value);
    case "tree":
      return (
        childrenKey(a) === childrenKey(b as typeof a) &&
        all(value, (node) => nodeFits(a, b as typeof a, node))
      );
    case "blocks":
      return (
        blockTypeKey(a) === blockTypeKey(b as typeof a) &&
        all(value, (item) => blockFits(a, b as typeof a, item))
      );
    case "reference":
      return a.collection === (b as typeof a).collection;
    case "date":
      return !!(b as typeof a).time || !String(value).includes("T");
    case "datetime":
      return datetimeStorage(a) === datetimeStorage(b as typeof a);
    default:
      return true;
  }
}

const all = (value: unknown, test: (item: unknown) => boolean) =>
  !Array.isArray(value) || value.every(test);

/** A nested value that only one of the schemas has a field for doesn't fit. */
const fieldsFit = (a: Schema, b: Schema, value: unknown) =>
  Object.keys({ ...a, ...b }).every((key) => {
    const nested = (value as Data)?.[key];
    return a[key] && b[key]
      ? fits(a[key], b[key], nested)
      : !hasContent(nested);
  });

const childrenKey = (field: TreeField) => field.childrenKey ?? "children";

const nodeFits = (a: TreeField, b: TreeField, node: unknown): boolean =>
  fieldsFit(a.fields, b.fields, node) &&
  all((node as Data)?.[childrenKey(a)], (child) => nodeFits(a, b, child));

/** A block fits where its kind is offered too, with fields it fits. */
function blockFits(a: BlocksField, b: BlocksField, item: unknown): boolean {
  const [from, to] = [blockTypeOf(a, item), blockTypeOf(b, item)];
  return from && to ? fieldsFit(from.fields, to.fields, item) : from === to;
}

/** Whether a value of `key` can move from one schema's field to the other's. */
const carries = (from: Schema, to: Schema, key: string, value: unknown) =>
  from[key] !== undefined &&
  from[key].type === to[key]?.type &&
  fits(from[key], to[key], value);

/** Whether `value`, read from a file, has the shape a field's input needs. */
function shaped(field: Field, value: unknown): boolean {
  if (isBlank(value)) return true;
  switch (field.type) {
    case "object":
      return isRecord(value) && fieldsShaped(field.fields, value);
    case "array":
      return Array.isArray(value) && value.every((v) => shaped(field.of, v));
    case "tree":
      return Array.isArray(value) && value.every((v) => nodeShaped(field, v));
    case "blocks":
      return Array.isArray(value) && value.every((v) => blockShaped(field, v));
    case "multiselect":
      return Array.isArray(value) && value.every((v) => isOption(field, v));
    case "select":
      return isOption(field, value);
    default:
      return SHAPES[field.type]?.(value) ?? typeof value === "string";
  }
}

const isRecord = (value: unknown): value is Data =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// YAML reads an unquoted `2026` as a number.
const isText = (value: unknown) =>
  typeof value === "string" || typeof value === "number";

/** The shapes of simple fields that hold more, or other, than a string. */
const SHAPES: Partial<Record<Field["type"], (value: unknown) => boolean>> = {
  json: () => true,
  crop: isRecord,
  focalPoint: isRecord,
  number: (value) => typeof value === "number",
  boolean: (value) => typeof value === "boolean",
  text: isText,
  textarea: isText,
  slug: isText,
  reference: isText,
};

const isOption = (field: { options: SelectOption[] }, value: unknown) =>
  field.options.some((o) => o.value === value);

const fieldsShaped = (schema: Schema, value: unknown) =>
  Object.entries(schema).every(([key, field]) =>
    shaped(field, (value as Data)[key]),
  );

const nodeShaped = (field: TreeField, node: unknown): boolean =>
  typeof node === "object" &&
  node !== null &&
  fieldsShaped(field.fields, node) &&
  all((node as Data)[childrenKey(field)], (child) => nodeShaped(field, child));

function blockShaped(field: BlocksField, item: unknown): boolean {
  const type = blockTypeOf(field, item);
  return type !== null && fieldsShaped(type.fields, item);
}

/**
 * The entry moved to template `to` (undefined for none). Each of the new
 * template's fields takes the first of:
 *
 * - its latest value that fits, from the template being left or one before,
 *   other than a default nobody changed;
 * - what the file holds under its key, if the saved template has no field
 *   for it and it has the right shape;
 * - its default.
 *
 * What the file holds that neither template describes stays as it is. Going
 * back to the template of the `saved` entry with nothing edited gives its
 * data as it was, key order included, so that nothing counts as changed.
 */
export function switchTemplate({
  col,
  state,
  shelf,
  to,
  saved,
  filePath,
}: {
  col: CollectionConfig;
  state: EntryState;
  shelf: Shelf;
  to: string | undefined;
  saved: EntryState;
  /** The entry's file, which paths in it are relative to. */
  filePath: string;
}): { state: EntryState; shelf: Shelf } {
  const name = entryTemplate(col, null, state.data) ?? "";
  const left = [
    { name, state, filled: shelf.filled },
    ...shelf.left.filter((held) => held.name !== name),
  ];
  const target = entryTemplate(col, null, { [templateKey(col)]: to }) ?? "";
  const { schema } = applyTemplate(col, target);
  const stray = strayValues(col, saved.data);
  const defaults = allDefaults(schema);
  const filled: Data = {};
  const data: Data = {};
  setTemplate(col, data, to, saved.data);
  for (const [key, field] of Object.entries(schema)) {
    const from = left.find((held) => gives(col, held, schema, key));
    if (!from)
      filled[key] = adopted(key, field, stray, filePath) ?? defaults[key];
    const value = from ? from.state.data[key] : filled[key];
    if (value !== undefined) data[key] = value;
  }
  for (const key of Object.keys(stray))
    if (!schema[key]) data[key] = stray[key];
  return {
    state: {
      data: inOrder(data, saved.data),
      body: switchedBody(col, left, target, saved),
    },
    shelf: { left, filled },
  };
}

/** Whether a value is one that a switch gave and nobody has changed. */
const isUntouched = ({ state, filled }: Held, key: string) =>
  Object.hasOwn(filled, key) && deepEqual(filled[key], state.data[key]);

/** Whether what the entry held under `key` can go in `schema`'s field for it. */
const gives = (
  col: CollectionConfig,
  held: Held,
  schema: Schema,
  key: string,
) =>
  !isUntouched(held, key) &&
  carries(
    applyTemplate(col, held.name).schema,
    schema,
    key,
    held.state.data[key],
  );

/** What the file holds under `key`, as the editor reads it, if it suits `field`. */
const adopted = (key: string, field: Field, stray: Data, filePath: string) =>
  shaped(field, stray[key])
    ? toEditorValues({ [key]: field }, stray, filePath)[key]
    : undefined;

/** What the file holds that its template has no field for. */
function strayValues(col: CollectionConfig, saved: Data): Data {
  const { schema } = entryCollection(col, null, saved);
  return Object.fromEntries(
    Object.entries(saved).filter(
      ([key]) => !schema[key] && key !== templateKey(col),
    ),
  );
}

const hasBody = (col: CollectionConfig, name: string) =>
  applyTemplate(col, name).body !== false;

/**
 * The body after a switch to `target`. A template without one drops it,
 * except text that the saved entry already kept out of sight, which stays.
 */
function switchedBody(
  col: CollectionConfig,
  left: Held[],
  target: string,
  saved: EntryState,
): string {
  const hidden = hasBody(col, entryTemplate(col, null, saved.data) ?? "")
    ? ""
    : saved.body;
  if (!hasBody(col, target)) return hidden;
  return left.find(({ name }) => hasBody(col, name))?.state.body ?? hidden;
}

/**
 * Names the template in the data, unless it is the default and the saved
 * entry left that unsaid.
 */
function setTemplate(
  col: CollectionConfig,
  data: Data,
  to: string | undefined,
  saved: Data,
) {
  const key = templateKey(col);
  const unsaid = saved[key] === undefined && to === col.defaultTemplate;
  if (to === undefined || unsaid) delete data[key];
  else data[key] = String(saved[key]) === to ? saved[key] : to;
}

/** `data` with the keys `saved` has first, in its order. */
const inOrder = (data: Data, saved: Data): Data => ({
  ...Object.fromEntries(
    Object.keys(saved)
      .filter((key) => key in data)
      .map((key) => [key, data[key]]),
  ),
  ...data,
});

const isBlank = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

/** Whether a value holds anything an editor put there. */
function hasContent(value: unknown): boolean {
  if (value && typeof value === "object" && !(value instanceof Date))
    return Object.values(value).some(hasContent);
  return (
    value !== undefined && value !== null && value !== "" && value !== false
  );
}

/** Whether losing a value matters: a toggle that is off does if it starts on. */
const isWorthKeeping = (field: Field, value: unknown) =>
  hasContent(value) ||
  (value === false && field.type === "boolean" && field.default === true);

/**
 * The labels of what saving now leaves out because the entry's template
 * changed: values saved, or typed since, that the template now chosen has no
 * field for or whose field can't hold them, and the body.
 */
export function removedByTemplate(
  col: CollectionConfig,
  saved: EntryState,
  state: EntryState,
  shelf: Shelf,
): string[] {
  const after = entryCollection(col, null, state.data);
  const removed = shelf.left.flatMap((h) =>
    Object.entries(applyTemplate(col, h.name).schema)
      .filter(
        ([key, field]) =>
          isWorthKeeping(field, h.state.data[key]) &&
          !isUntouched(h, key) &&
          !gives(col, h, after.schema, key),
      )
      .map(([key, field]) => fieldLabel(key, field)),
  );
  for (const [key, value] of Object.entries(strayValues(col, saved.data)))
    if (after.schema[key] && !shaped(after.schema[key], value))
      removed.push(fieldLabel(key, after.schema[key]));
  const bodied = shelf.left.find(
    (h) =>
      hasBody(col, h.name) &&
      h.state.body.trim() &&
      h.state.body !== state.body,
  );
  if (after.body === false && bodied) {
    const { body } = applyTemplate(col, bodied.name);
    removed.push((body || undefined)?.label ?? "Content");
  }
  return [...new Set(removed)];
}

export interface TemplateOption {
  value: string;
  label: string;
}

/**
 * The template picker's choices. "No template" is one where the collection
 * has no default, and a name in the file that isn't a choice (a template
 * since renamed, say) is listed too, until another is saved.
 */
export function templateOptions(
  col: CollectionConfig,
  saved: Data,
): TemplateOption[] {
  const options = offeredTemplates(col).map(([value]) => ({
    value,
    label: templateLabel(col, value),
  }));
  if (!options.length) return [];
  if (col.defaultTemplate === undefined)
    options.unshift({ value: "", label: "No template" });
  const value = pickedTemplate(col, saved);
  if (!options.some((o) => o.value === value))
    options.push({ value, label: `Unknown template “${value}”` });
  return options;
}

/** The picker's value: the template in use, or the unknown one the data names. */
export function pickedTemplate(col: CollectionConfig, data: Data): string {
  const name = entryTemplate(col, null, data) ?? data[templateKey(col)];
  return name === undefined || name === null ? "" : String(name);
}
