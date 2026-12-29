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
  TreeField,
} from "../../config/types.js";
import { toEditorValues } from "../../core/values.js";
import { defaultValues, fieldLabel, titleCase } from "../lib/utils.js";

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
  if (value === undefined || value === null || value === "") return true;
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

/**
 * The entry moved to template `to` (undefined for none):
 *
 * - A value that fits the new template's field of the same key stays.
 * - Its other fields are as they were when the entry last had this template,
 *   or else take a value that fits from another template it has had, one the
 *   file holds that the saved template has no field for, or their default.
 * - What the file holds that neither template describes stays as it is.
 *
 * Going back to the template of the `saved` entry with nothing edited gives
 * its data as it was, key order included, so that nothing counts as changed.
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
  const leaving = entryTemplate(col, null, state.data) ?? "";
  const { [leaving]: _, ...others } = shelf;
  const left: Shelf = { ...others, [leaving]: state };
  const from = applyTemplate(col, leaving);
  const target = entryTemplate(col, null, { [templateKey(col)]: to }) ?? "";
  const next = applyTemplate(col, target);
  const stray = strayValues(col, saved.data);
  const defaults = defaultValues(next.schema);
  const data: Data = {};
  setTemplate(col, data, to, saved.data);
  for (const [key, field] of Object.entries(next.schema)) {
    const value = staysPut(
      from.schema,
      next.schema,
      key,
      state.data,
      left[target],
    )
      ? state.data[key]
      : left[target]
        ? left[target].data[key]
        : (shelved(col, left, key, field) ??
          toEditorValues({ [key]: field }, stray, filePath)[key] ??
          defaults[key]);
    if (value !== undefined) data[key] = value;
  }
  for (const key of Object.keys(stray))
    if (!next.schema[key]) data[key] = stray[key];
  return {
    state: {
      data: inOrder(data, saved.data),
      body: switchedBody(col, state, left, target, saved),
    },
    shelf: left,
  };
}

/**
 * Whether a switch leaves a value where it is: it fits the new template, and
 * isn't an empty field over a value set aside on leaving that template.
 */
function staysPut(
  from: Schema,
  next: Schema,
  key: string,
  data: Data,
  before: EntryState | undefined,
): boolean {
  const setAside =
    before && !hasContent(data[key]) && !carries(next, from, key, before.data);
  return !setAside && carries(from, next, key, data);
}

/** What the file holds that its template has no field for. */
function strayValues(col: CollectionConfig, saved: Data): Data {
  const { schema } = entryCollection(col, null, saved);
  return Object.fromEntries(
    Object.entries(saved).filter(
      ([key]) => !schema[key] && key !== templateKey(col),
    ),
  );
}

/** The latest value of `key` that fits `field` from a template the entry left. */
function shelved(
  col: CollectionConfig,
  left: Shelf,
  key: string,
  field: Field,
): unknown {
  return Object.entries(left)
    .reverse()
    .filter(([name, { data }]) => {
      const had = applyTemplate(col, name).schema[key];
      return had && hasContent(data[key]) && fits(had, field, data[key]);
    })
    .map(([, { data }]) => data[key])[0];
}

const hasBody = (col: CollectionConfig, name: string) =>
  applyTemplate(col, name).body !== false;

/**
 * The body after a switch to `target`. A template without one drops it,
 * except text that the saved entry already kept out of sight, which stays.
 */
function switchedBody(
  col: CollectionConfig,
  state: EntryState,
  left: Shelf,
  target: string,
  saved: EntryState,
): string {
  if (!hasBody(col, target))
    return hasBody(col, entryTemplate(col, null, saved.data) ?? "")
      ? ""
      : saved.body;
  if (hasBody(col, entryTemplate(col, null, state.data) ?? ""))
    return state.body;
  if (left[target]) return left[target].body;
  const last = Object.keys(left)
    .reverse()
    .find((name) => hasBody(col, name));
  return last === undefined ? state.body : left[last].body;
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
 * has no field for, or whose value doesn't fit it, and the body.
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
      ([key]) =>
        hasContent(saved.data[key]) &&
        !carries(before.schema, after.schema, key, saved.data),
    )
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
