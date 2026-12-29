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
  CollectionConfig,
  Field,
  Schema,
  SelectOption,
  TreeField,
} from "../../config/types.js";
import { toEditorValues } from "../../core/values.js";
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

/**
 * The entry as it stood when it left each template, by the template's name
 * ("" for none), latest last. Switching back brings those values back.
 */
export type Shelf = Record<string, EntryState>;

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
  if (a.type === "select" || a.type === "multiselect")
    return (
      a.type === b.type &&
      [value].flat().every((v) => b.options.some((o) => o.value === v))
    );
  if (a.type === "array")
    return a.type === b.type && all(value, (item) => fits(a.of, b.of, item));
  if (a.type === "object")
    return a.type === b.type && fieldsFit(a.fields, b.fields, value);
  if (a.type === "tree")
    return (
      a.type === b.type &&
      childrenKey(a) === childrenKey(b) &&
      all(value, (node) => nodeFits(a, b, node))
    );
  if (a.type === "reference")
    return a.type === b.type && a.collection === b.collection;
  return a.type === b.type;
}

const all = (value: unknown, test: (item: unknown) => boolean) =>
  !Array.isArray(value) || value.every(test);

const fieldsFit = (a: Schema, b: Schema, value: unknown) =>
  Object.entries(a).every(
    ([key, field]) => !b[key] || fits(field, b[key], (value as Data)?.[key]),
  );

const childrenKey = (field: TreeField) => field.childrenKey ?? "children";

const nodeFits = (a: TreeField, b: TreeField, node: unknown): boolean =>
  fieldsFit(a.fields, b.fields, node) &&
  all((node as Data)?.[childrenKey(a)], (child) => nodeFits(a, b, child));

/** Whether an entry's value of `key` can move from one schema to the other. */
const carries = (from: Schema, to: Schema, key: string, data: Data) =>
  from[key] !== undefined &&
  from[key].type === to[key]?.type &&
  fits(from[key], to[key], data[key]);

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

/**
 * The entry moved to template `to` (undefined for none). Each of the new
 * template's fields takes the first of:
 *
 * - its latest value that fits, from the template being left or one before;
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
  isNew = false,
}: {
  col: CollectionConfig;
  state: EntryState;
  shelf: Shelf;
  to: string | undefined;
  saved: EntryState;
  /** The entry's file, which paths in it are relative to. */
  filePath: string;
  /** A new entry's untouched defaults give way to the new template's. */
  isNew?: boolean;
}): { state: EntryState; shelf: Shelf } {
  const leaving = entryTemplate(col, null, state.data) ?? "";
  const { [leaving]: _, ...others } = shelf;
  const left: Shelf = { ...others, [leaving]: state };
  const target = entryTemplate(col, null, { [templateKey(col)]: to }) ?? "";
  const next = applyTemplate(col, target);
  const stray = strayValues(col, saved.data);
  const defaults = defaultValues(next.schema);
  const data: Data = {};
  setTemplate(col, data, to, saved.data);
  for (const [key, field] of Object.entries(next.schema)) {
    const held = latestValue(heldValues(col, left, key, isNew), field);
    const value = held
      ? held.value
      : (adopted(key, field, stray, filePath) ?? defaults[key]);
    if (value !== undefined) data[key] = value;
  }
  for (const key of Object.keys(stray))
    if (!next.schema[key]) data[key] = stray[key];
  return {
    state: {
      data: inOrder(data, saved.data),
      body: switchedBody(col, left, target, saved),
    },
    shelf: left,
  };
}

/** A value an entry had under a template, and that template's field for it. */
interface Held {
  field: Field;
  value: unknown;
}

/** The values of `key` under each template the entry has had, latest first. */
function heldValues(
  col: CollectionConfig,
  left: Shelf,
  key: string,
  isNew: boolean,
): Held[] {
  return Object.entries(left)
    .reverse()
    .flatMap(([name, { data }]) => {
      const { schema } = applyTemplate(col, name);
      const field = schema[key];
      if (!field) return [];
      const untouched =
        isNew && deepEqual(data[key], defaultValues({ [key]: field })[key]);
      return untouched ? [] : [{ field, value: data[key] }];
    });
}

/**
 * The latest value that fits `field`, if any. An empty one counts, unless it
 * is empty because an earlier value, which does fit, had no place there.
 */
function latestValue(held: Held[], field: Field): Held | undefined {
  const fitting = held.filter(
    (h) => h.field.type === field.type && fits(h.field, field, h.value),
  );
  const [latest] = fitting;
  if (!latest || !isBlank(latest.value)) return latest;
  const filled = fitting.find((h) => !isBlank(h.value));
  return filled && !fits(filled.field, latest.field, filled.value)
    ? filled
    : latest;
}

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
  left: Shelf,
  target: string,
  saved: EntryState,
): string {
  const hidden = hasBody(col, entryTemplate(col, null, saved.data) ?? "")
    ? ""
    : saved.body;
  if (!hasBody(col, target)) return hidden;
  const last = Object.keys(left)
    .reverse()
    .find((name) => hasBody(col, name));
  return last === undefined ? hidden : left[last].body;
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
  else data[key] = to;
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
 * The labels of what saving removes from the file because the entry's
 * template changed: values the template now chosen has no field for, or
 * whose field can't hold them, and the body.
 */
export function removedByTemplate(
  col: CollectionConfig,
  saved: EntryState,
  data: Data,
): string[] {
  const from = entryTemplate(col, null, saved.data);
  const to = entryTemplate(col, null, data);
  if (from === to) return [];
  const before = applyTemplate(col, from);
  const after = applyTemplate(col, to);
  const removed = Object.entries(before.schema)
    .filter(
      ([key, field]) =>
        isWorthKeeping(field, saved.data[key]) &&
        !carries(before.schema, after.schema, key, saved.data),
    )
    .map(([key, field]) => fieldLabel(key, field));
  for (const [key, value] of Object.entries(strayValues(col, saved.data)))
    if (after.schema[key] && !shaped(after.schema[key], value))
      removed.push(fieldLabel(key, after.schema[key]));
  if (after.body === false && before.body !== false && saved.body.trim())
    removed.push((before.body || undefined)?.label ?? "Content");
  return removed;
}

export interface TemplateOption {
  value: string;
  label: string;
}

/**
 * The template picker's choices. "No template" is one where the collection
 * has no default, and a saved name that isn't a choice (a template since
 * renamed, say) is listed too, so the picker shows what the file says.
 */
export function templateOptions(
  col: CollectionConfig,
  data: Data,
): TemplateOption[] {
  const options = offeredTemplates(col).map(([value]) => ({
    value,
    label: templateLabel(col, value),
  }));
  if (!options.length) return [];
  if (col.defaultTemplate === undefined)
    options.unshift({ value: "", label: "No template" });
  const value = pickedTemplate(col, data);
  if (!options.some((o) => o.value === value))
    options.push({ value, label: `Unknown template “${value}”` });
  return options;
}

/** The picker's value: the template in use, or the unknown one the data names. */
export function pickedTemplate(col: CollectionConfig, data: Data): string {
  const name = entryTemplate(col, null, data) ?? data[templateKey(col)];
  return name === undefined || name === null ? "" : String(name);
}
