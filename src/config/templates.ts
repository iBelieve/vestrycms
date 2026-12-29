/**
 * Which of a collection's `templates` an entry uses, and the collection as
 * that template shapes it. Shared by the server, the control panel and
 * sites, so nothing here may need Node or Astro.
 */
import type { CollectionConfig, EntryTemplate, Schema } from "./types.js";

/** The frontmatter key that holds an entry's template. */
export const templateKey = (col: CollectionConfig): string =>
  col.templateField ?? "template";

/** The template fixed to `slug`, ignoring case, as reserved slugs do. */
export function fixedTemplate(
  col: CollectionConfig,
  slug: string | null,
): string | undefined {
  if (slug === null) return undefined;
  const s = slug.toLowerCase();
  return Object.entries(col.templates ?? {}).find(([, template]) =>
    template.slugs?.some((fixed) => fixed.toLowerCase() === s),
  )?.[0];
}

/** The templates an editor can choose: those not fixed to slugs. */
export const offeredTemplates = (
  col: CollectionConfig,
): [string, EntryTemplate][] =>
  Object.entries(col.templates ?? {}).filter(([, t]) => !t.slugs);

/**
 * The name of the template an entry uses: the one fixed to its slug, else
 * the one its data names, else the collection's `defaultTemplate`.
 * Undefined when that leaves none, or the data names one that doesn't exist
 * (or is fixed to other entries): the entry then has the shared fields only.
 * A new entry has no slug yet (`null`).
 */
export function entryTemplate(
  col: CollectionConfig,
  slug: string | null,
  data: Record<string, unknown>,
): string | undefined {
  if (!col.templates) return undefined;
  const fixed = fixedTemplate(col, slug);
  if (fixed !== undefined) return fixed;
  const saved = data[templateKey(col)];
  if (saved === undefined || saved === null || saved === "")
    return col.defaultTemplate;
  return offeredTemplates(col).find(([name]) => name === saved)?.[0];
}

/**
 * The collection as entries of template `name` see it: the template's fields
 * added to the shared ones, and its sections and body, if it sets them, in
 * place of the collection's.
 */
export function applyTemplate(
  col: CollectionConfig,
  name: string | undefined,
): CollectionConfig {
  const template = name === undefined ? undefined : col.templates?.[name];
  if (!template) return col;
  return {
    ...col,
    schema: { ...col.schema, ...template.schema },
    sections: template.sections ?? col.sections,
    body: template.body ?? col.body,
  };
}

/** The collection as one entry sees it (see `applyTemplate`). */
export const entryCollection = (
  col: CollectionConfig,
  slug: string | null,
  data: Record<string, unknown>,
): CollectionConfig => applyTemplate(col, entryTemplate(col, slug, data));

/** Every schema of a collection: the shared one and each template's own. */
export const collectionSchemas = (col: CollectionConfig): Schema[] => [
  col.schema,
  ...Object.values(col.templates ?? {}).map((t) => t.schema ?? {}),
];
