import { entryTemplate, templateKey } from "../config/templates.js";
import type { CollectionConfig } from "../config/types.js";
import { isBlank } from "./schema.js";

/**
 * An entry's data with the name of its template, which the file leaves out
 * when the template is fixed to its slug or is the default.
 */
export function withTemplate(
  config: CollectionConfig,
  slug: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  if (!config.templates) return data;
  const key = templateKey(config);
  const { [key]: saved, ...rest } = data;
  const name = entryTemplate(config, slug, data);
  if (name !== undefined) return { ...rest, [key]: name };
  if (saved === undefined || isBlank(saved)) return rest;
  throw new Error(
    `[vestry] "${slug}" in ${config.path} has ${key}: ${JSON.stringify(saved)}, which is not a template it can use`,
  );
}
