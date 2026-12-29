/**
 * An entry's template in the editor, apart from React: a new entry's
 * starting values, what switching templates does to the values already
 * there, and what saving would then remove from the file.
 */
import {
  applyTemplate,
  entryTemplate,
  offeredTemplates,
  templateKey,
} from "../../config/templates.js";
import type { CollectionConfig, Field, Schema } from "../../config/types.js";
import { defaultValues, fieldLabel, titleCase } from "../lib/utils.js";

type Data = Record<string, unknown>;

interface EntryState {
  data: Data;
  body: string;
}

/**
 * What switching templates took out of an entry, so that switching back
 * (or on to a template with the same field) brings it back. A value is
 * undefined where the entry had none.
 */
export interface Shelf {
  fields: Record<string, { field: Field; value: unknown }>;
  body: string;
}

export const EMPTY_SHELF: Shelf = { fields: {}, body: "" };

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
 * Whether a value of field `a` suits field `b`: the same type of field,
 * whose nested fields in common suit each other too.
 */
function suits(a: Field, b: Field): boolean {
  if (a.type === "object" || a.type === "tree")
    return a.type === b.type && fieldsSuit(a.fields, b.fields);
  if (a.type === "array") return a.type === b.type && suits(a.of, b.of);
  if (a.type === "reference")
    return a.type === b.type && a.collection === b.collection;
  return a.type === b.type;
}

const fieldsSuit = (a: Schema, b: Schema) =>
  Object.entries(a).every(([key, field]) => !b[key] || suits(field, b[key]));

/** The fields of `from` whose values don't carry over to `to`. */
const lostFields = (from: Schema, to: Schema): [string, Field][] =>
  Object.entries(from).filter(
    ([key, field]) => !to[key] || !suits(field, to[key]),
  );

/**
 * The entry moved to template `to` (undefined for none). Values of fields
 * both templates have stay, and so does anything no field describes. The
 * other fields of the template it leaves go on the shelf, as does the body
 * if the new template has none, and the new template's fields take theirs
 * from the shelf or else their defaults. Switching back to the template of
 * the `saved` entry gives its data as it was, key order included, so that
 * nothing counts as changed.
 */
export function switchTemplate(
  col: CollectionConfig,
  state: EntryState,
  shelf: Shelf,
  to: string | undefined,
  saved: Data,
): { state: EntryState; shelf: Shelf } {
  const from = applyTemplate(col, entryTemplate(col, null, state.data));
  const next = applyTemplate(
    col,
    entryTemplate(col, null, { [templateKey(col)]: to }),
  );
  const data = { ...state.data };
  const fields = { ...shelf.fields };
  for (const [key, field] of lostFields(from.schema, next.schema)) {
    fields[key] = { field, value: data[key] };
    delete data[key];
  }
  const defaults = defaultValues(next.schema);
  for (const [key, field] of lostFields(next.schema, from.schema)) {
    // A value left in the file by an earlier template is the entry's own.
    if (key in data) continue;
    const kept = shelf.fields[key];
    const value = kept && suits(kept.field, field) ? kept.value : defaults[key];
    if (value !== undefined) data[key] = value;
  }
  setTemplate(col, data, to, saved);
  const noBody = next.body === false;
  return {
    state: {
      data: inOrder(data, saved),
      body: noBody ? "" : state.body || shelf.body,
    },
    shelf: { fields, body: noBody ? state.body || shelf.body : "" },
  };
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

/** Whether a value holds anything an editor put there. */
function hasContent(value: unknown): boolean {
  if (value && typeof value === "object" && !(value instanceof Date))
    return Object.values(value).some(hasContent);
  return (
    value !== undefined && value !== null && value !== "" && value !== false
  );
}

/**
 * The labels of what saving removes from the file because the entry's
 * template changed: the saved template's fields that the one now chosen
 * doesn't have, where they hold something, and the body.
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
  const removed = lostFields(before.schema, after.schema)
    .filter(([key]) => hasContent(saved.data[key]))
    .map(([key, field]) => fieldLabel(key, field));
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
